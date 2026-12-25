package natsstudio

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"strconv"
	"strings"
	"sync/atomic"

	"github.com/nats-io/nats.go"
	js "github.com/nats-io/nats.go/jetstream"
)

// archive is a snapshot in memory: the container datacc runs in has no disk to write to.
type archive struct {
	ref   string
	data  []byte
	saved atomic.Bool // the user has it
}

// Archive returns the snapshot taken last. saved is to be called once the user has all of it.
func (m *Manager) Archive(id, ref string) (data []byte, saved func(), err error) {
	s, err := m.with(id)
	if err != nil {
		return nil, nil, err
	}
	s.files.Lock()
	defer s.files.Unlock()
	if s.backup == nil || ref == "" || s.backup.file.ref != ref {
		return nil, nil, changed
	}
	file := s.backup.file
	return file.data, func() { file.saved.Store(true) }, nil
}

// Upload keeps an archive for a restore, in place of the one before. It returns the name for Command.File.
func (m *Manager) Upload(id string, data []byte) (string, error) {
	s, err := m.with(id)
	if err != nil {
		return "", err
	}
	if len(data) > maxArchive {
		return "", limit
	}
	s.files.Lock()
	defer s.files.Unlock()
	s.upload = &archive{ref: rand.Text(), data: data}
	return s.upload.ref, nil
}

func (m *Manager) with(id string) (*session, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.current == nil || m.current.ID != id {
		return nil, closed
	}
	return m.current, nil
}

func (s *session) uploaded(ref string) (*archive, error) {
	s.files.Lock()
	defer s.files.Unlock()
	if s.upload == nil || ref == "" || s.upload.ref != ref {
		return nil, changed
	}
	return s.upload, nil
}

func (s *session) keep(b *backupReceipt) {
	s.files.Lock()
	s.backup = b
	s.files.Unlock()
}

const archiveMagic = "RIHTIM-NATS-1\n"
const maxArchive = 64 << 20

// Snapshots are compressed, so a larger stream can still fit.
var maxSnapshot uint64 = 4 * maxArchive

type archiveMeta struct {
	Config json.RawMessage `json:"config"`
	State  json.RawMessage `json:"state"`
}

func (a archiveMeta) valid(name string) bool {
	var conf struct{ Name string }
	var state struct {
		Msgs *uint64 `json:"messages"`
	}
	return json.Unmarshal(a.Config, &conf) == nil && conf.Name == name && json.Unmarshal(a.State, &state) == nil && state.Msgs != nil
}

func (s *session) snapshot(ctx context.Context, c Command) (Result, error) {
	if !token.MatchString(c.Stream) {
		return Result{}, invalid
	}
	before, e := s.streamStamp(ctx, c.Stream)
	if e != nil {
		return Result{}, e
	}
	// The server reads the whole stream before it sends the first byte. Do not
	// put it through that for a snapshot that cannot fit.
	var stored struct{ Bytes uint64 }
	if json.Unmarshal([]byte(before.State), &stored) != nil {
		return Result{}, invalid
	}
	if stored.Bytes > maxSnapshot {
		return Result{}, limit
	}
	consumers, e := s.positions(ctx, c.Stream)
	if e != nil {
		return Result{}, e
	}
	var file bytes.Buffer
	inbox := nats.NewInbox()
	sub, e := s.nc.SubscribeSync(inbox)
	if e != nil {
		return Result{}, e
	}
	defer sub.Unsubscribe()
	if e = sub.SetPendingLimits(1024, 16<<20); e != nil {
		return Result{}, e
	}
	raw, e := s.api(ctx, "STREAM.SNAPSHOT."+c.Stream, map[string]any{"deliver_subject": inbox, "jsck": true, "chunk_size": 65536})
	if e != nil {
		return Result{}, e
	}
	var meta archiveMeta
	if json.Unmarshal(raw, &meta) != nil || !meta.valid(c.Stream) {
		return Result{}, invalid
	}
	b, e := json.Marshal(meta)
	if e != nil {
		return Result{}, e
	}
	hash := sha256.New()
	out := io.MultiWriter(&file, hash)
	if _, e = io.WriteString(out, archiveMagic); e != nil {
		return Result{}, e
	}
	if e = binary.Write(out, binary.BigEndian, uint32(len(b))); e != nil {
		return Result{}, e
	}
	if _, e = out.Write(b); e != nil {
		return Result{}, e
	}
	size := 0
	for index := 1; ; index++ {
		m, e := sub.NextMsgWithContext(ctx)
		if e != nil {
			return Result{}, e
		}
		status := m.Header.Get("Status")
		if status != "" && status != "204" {
			return Result{}, invalid
		}
		if len(m.Data) == 0 {
			break
		}
		size += len(m.Data)
		if size+len(b)+128 > maxArchive {
			return Result{}, limit
		}
		if _, e = out.Write(m.Data); e != nil {
			return Result{}, e
		}
		if m.Reply != "" {
			if !strings.HasPrefix(m.Reply, "$JS.SNAPSHOT.ACK."+c.Stream+".") || !strings.HasSuffix(m.Reply, "."+strconv.Itoa(len(m.Data))+"."+strconv.Itoa(index)) {
				return Result{}, invalid
			}
			if e = m.Respond(nil); e != nil {
				return Result{}, e
			}
		}
	}
	dropped, e := sub.Dropped()
	if size == 0 || dropped != 0 || e != nil {
		return Result{}, invalid
	}
	sum := hash.Sum(nil)
	file.Write(sum)
	after, e := s.streamStamp(ctx, c.Stream)
	if e != nil || before != after {
		return Result{}, changed
	}
	still, e := s.positions(ctx, c.Stream)
	if e != nil {
		return Result{}, e
	}
	for name, pos := range still {
		if consumers[name] != pos {
			delete(still, name)
		}
	}
	old := s.backup
	taken := &archive{ref: rand.Text(), data: file.Bytes()}
	s.keep(&backupReceipt{taken, hex.EncodeToString(sum), before, still})
	if _, e = s.compareBackup(ctx, c.Stream); e != nil {
		s.keep(old)
		if e == needBackup {
			// Written to since the comparison above.
			e = changed
		}
		return Result{}, e
	}
	r, e := result(map[string]any{"snapshot_bytes": size, "sha256": hex.EncodeToString(sum), "stream": c.Stream, "state": meta.State})
	r.File = taken.ref
	return r, e
}

// open checks the archive and returns the stream's data, its header, its checksum and the data's size.
func (a *archive) open(stream string) (*bytes.Reader, archiveMeta, string, int64, error) {
	var meta archiveMeta
	f := bytes.NewReader(a.data)
	if f.Size() > maxArchive {
		return nil, meta, "", 0, limit
	}
	end := f.Size() - sha256.Size
	header := int64(len(archiveMagic) + 4)
	if end <= header {
		return nil, meta, "", 0, invalid
	}
	hash := sha256.New()
	if _, e := io.CopyN(hash, f, end); e != nil {
		return nil, meta, "", 0, invalid
	}
	sum := make([]byte, sha256.Size)
	if _, e := io.ReadFull(f, sum); e != nil || !bytes.Equal(hash.Sum(nil), sum) {
		return nil, meta, "", 0, invalid
	}
	if _, e := f.Seek(0, 0); e != nil {
		return nil, meta, "", 0, invalid
	}
	buf := make([]byte, header)
	if _, e := io.ReadFull(f, buf); e != nil || string(buf[:len(archiveMagic)]) != archiveMagic {
		return nil, meta, "", 0, invalid
	}
	length := int64(binary.BigEndian.Uint32(buf[len(archiveMagic):]))
	if length > 4<<20 || length+header >= end {
		return nil, meta, "", 0, invalid
	}
	b := make([]byte, length)
	if _, e := io.ReadFull(f, b); e != nil || json.Unmarshal(b, &meta) != nil || !meta.valid(stream) {
		return nil, meta, "", 0, invalid
	}
	return f, meta, hex.EncodeToString(sum), end - length - header, nil
}

func (s *session) restoreProof(ctx context.Context, c Command) (string, error) {
	if _, e := s.api(ctx, "STREAM.INFO."+c.Stream, struct{}{}); !errors.Is(e, js.ErrStreamNotFound) {
		return "", changed
	}
	file, e := s.uploaded(c.File)
	if e != nil {
		return "", e
	}
	_, meta, sum, _, e := file.open(c.Stream)
	if e != nil {
		return "", e
	}
	b, e := json.Marshal(map[string]any{"snapshot": meta, "sha256": sum})
	return string(b), e
}

func (s *session) restore(ctx context.Context, c Command) (Result, error) {
	file, e := s.uploaded(c.File)
	if e != nil {
		return Result{}, e
	}
	f, meta, sum, size, e := file.open(c.Stream)
	if e != nil {
		return Result{}, e
	}
	if sum != c.Body {
		return Result{}, changed
	}
	raw, e := s.api(ctx, "STREAM.RESTORE."+c.Stream, meta)
	if e != nil {
		return Result{}, e
	}
	var answer struct {
		Delivery string `json:"deliver_subject"`
	}
	if json.Unmarshal(raw, &answer) != nil || !strings.HasPrefix(answer.Delivery, "$JS.SNAPSHOT.RESTORE."+c.Stream+".") || !subject(answer.Delivery, false) {
		return Result{}, invalid
	}
	buf := make([]byte, 65536)
	for size > 0 {
		n := min(size, int64(len(buf)))
		if _, e = io.ReadFull(f, buf[:n]); e != nil {
			return Result{}, e
		}
		ack, e := s.nc.RequestWithContext(ctx, answer.Delivery, buf[:n])
		if e != nil {
			return Result{}, e
		}
		if len(ack.Data) != 0 {
			return Result{}, invalid
		}
		size -= n
	}
	end, e := s.nc.RequestWithContext(ctx, answer.Delivery, nil)
	if e != nil {
		return Result{}, e
	}
	var final struct {
		Type  string
		Error json.RawMessage
	}
	if json.Unmarshal(end.Data, &final) != nil || final.Error != nil || final.Type != "io.nats.jetstream.api.v1.stream_create_response" {
		return Result{}, invalid
	}
	d, e := s.api(ctx, "STREAM.INFO."+c.Stream, struct{}{})
	if e != nil {
		return Result{}, e
	}
	var actual archiveMeta
	if json.Unmarshal(d, &actual) != nil || !actual.valid(c.Stream) {
		return Result{}, invalid
	}
	type state struct {
		Messages uint64 `json:"messages"`
		First    uint64 `json:"first_seq"`
		Last     uint64 `json:"last_seq"`
	}
	var before, after state
	if json.Unmarshal(meta.State, &before) != nil || json.Unmarshal(actual.State, &after) != nil || before != after {
		return Result{}, changed
	}
	return result(d)
}
