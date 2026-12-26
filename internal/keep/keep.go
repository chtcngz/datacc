// Package keep stores what a datacc on somebody's own computer remembers: connections with their
// passwords, open tabs, requests. All of it is one encrypted file, whose key is in the system's own key
// store (Windows Credential Manager, macOS Keychain, Secret Service on Linux).
package keep

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"sync"
	"time"
)

const (
	fileName  = "datacc.data"
	saveAfter = 500 * time.Millisecond
	keyLength = 32
)

// ErrNoKey is what a Keys returns for a key it does not have, as opposed to one it cannot get at now.
var ErrNoKey = errors.New("no such key")

// Keys is the system's key store.
type Keys interface {
	Get(id string) (string, error)
	Set(id, key string) error
}

type file struct {
	Version int    `json:"version"`
	KeyID   string `json:"keyId"`
	Box     []byte `json:"box"` // nonce and AES-256-GCM of the values as JSON
}

// Store is safe for use by several goroutines.
type Store struct {
	path    string
	keyID   string
	seal    cipher.AEAD // nil: only in memory
	problem string

	mu     sync.Mutex
	values map[string]json.RawMessage
	timer  *time.Timer
	dirty  bool
}

// Open reads the store in dir, or begins one. It always returns a store that works: where the file or the
// key store cannot be used, one that is in memory only, and Problem says so.
func Open(dir string, keys Keys) *Store {
	s := &Store{path: filepath.Join(dir, fileName), values: map[string]json.RawMessage{}}
	if err := s.open(keys); err != nil {
		log.Printf("keep: %v", err)
		s.seal, s.values = nil, map[string]json.RawMessage{}
		s.problem = err.Error()
	}
	return s
}

func (s *Store) open(keys Keys) error {
	data, err := os.ReadFile(s.path)
	if errors.Is(err, fs.ErrNotExist) {
		return s.begin(keys)
	}
	if err != nil {
		return fmt.Errorf("the saved data cannot be read: %w", err)
	}
	var f file
	if json.Unmarshal(data, &f) != nil || f.KeyID == "" {
		return s.setAside(keys, "is damaged")
	}
	if f.Version != 1 {
		// Never to be overwritten by an older program.
		return errors.New("the saved data is from a newer datacc")
	}
	key, err := keys.Get(f.KeyID)
	if errors.Is(err, ErrNoKey) {
		return s.setAside(keys, "is from another computer or user")
	}
	if err != nil {
		return fmt.Errorf("the system's key store cannot be used: %w", err)
	}
	if s.seal, err = sealWith(key); err != nil {
		return s.setAside(keys, "has a damaged key")
	}
	s.keyID = f.KeyID
	n := s.seal.NonceSize()
	if len(f.Box) < n {
		return s.setAside(keys, "is damaged")
	}
	plain, err := s.seal.Open(nil, f.Box[:n], f.Box[n:], []byte(f.KeyID))
	if err != nil || json.Unmarshal(plain, &s.values) != nil || s.values == nil {
		return s.setAside(keys, "is damaged")
	}
	return nil
}

// begin starts an empty store with a key of its own.
func (s *Store) begin(keys Keys) error {
	raw := make([]byte, keyLength+8)
	if _, err := rand.Read(raw); err != nil {
		return err
	}
	key := base64.StdEncoding.EncodeToString(raw[:keyLength])
	id := fmt.Sprintf("data-%x", raw[keyLength:])
	if err := keys.Set(id, key); err != nil {
		return fmt.Errorf("the system's key store cannot be used: %w", err)
	}
	// One that forgets would make the file unreadable at the next start.
	if back, err := keys.Get(id); err != nil || back != key {
		return errors.New("the system's key store does not keep what it is given")
	}
	seal, err := sealWith(key)
	if err != nil {
		return err
	}
	s.values = map[string]json.RawMessage{}
	s.seal, s.keyID = seal, id
	return nil
}

// setAside begins anew where the file cannot be opened any more. It stays next to the new one.
func (s *Store) setAside(keys Keys, why string) error {
	aside := fmt.Sprintf("%s.%s.old", s.path, time.Now().Format("20060102-150405"))
	log.Printf("keep: %s %s, moved to %s", s.path, why, aside)
	if err := os.Rename(s.path, aside); err != nil {
		return fmt.Errorf("the saved data %s and cannot be moved away: %w", why, err)
	}
	return s.begin(keys)
}

func sealWith(key string) (cipher.AEAD, error) {
	raw, err := base64.StdEncoding.DecodeString(key)
	if err != nil {
		return nil, err
	}
	if len(raw) != keyLength {
		return nil, errors.New("wrong key length")
	}
	block, err := aes.NewCipher(raw)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

// Problem says why nothing outlives this run; "" if all is well.
func (s *Store) Problem() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.problem
}

// Get is what was last put under name, or nil.
func (s *Store) Get(name string) json.RawMessage {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.values[name]
}

// Put is written to the disk a moment later, together with what else changes until then.
func (s *Store) Put(name string, data json.RawMessage) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.values[name] = append(json.RawMessage(nil), data...)
	if s.seal == nil {
		return
	}
	s.dirty = true
	if s.timer == nil {
		s.timer = time.AfterFunc(saveAfter, s.Flush)
	}
}

// Flush writes what has changed.
func (s *Store) Flush() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.timer != nil {
		s.timer.Stop()
		s.timer = nil
	}
	if !s.dirty || s.seal == nil {
		return
	}
	if err := s.write(); err != nil {
		// It stays dirty: the next change, or the end, tries again.
		log.Printf("keep: cannot save: %v", err)
		s.problem = "the last changes could not be saved: " + err.Error()
		return
	}
	s.dirty, s.problem = false, ""
}

func (s *Store) write() error {
	plain, err := json.Marshal(s.values)
	if err != nil {
		return err
	}
	nonce := make([]byte, s.seal.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return err
	}
	data, err := json.Marshal(file{Version: 1, KeyID: s.keyID, Box: s.seal.Seal(nonce, nonce, plain, []byte(s.keyID))})
	if err != nil {
		return err
	}
	// Written beside it first, so that a crash leaves the old or the new one, never half of one.
	tmp, err := os.CreateTemp(filepath.Dir(s.path), fileName+".*.tmp") // only its owner may read it
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err = tmp.Write(data); err == nil {
		err = tmp.Sync()
	}
	if closeErr := tmp.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(tmp.Name(), s.path)
}
