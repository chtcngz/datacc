package keep

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

type fakeKeys struct {
	keys map[string]string
	err  error
}

func (f *fakeKeys) Get(id string) (string, error) {
	if f.err != nil {
		return "", f.err
	}
	if key, ok := f.keys[id]; ok {
		return key, nil
	}
	return "", ErrNoKey
}

func (f *fakeKeys) Set(id, key string) error {
	if f.err != nil {
		return f.err
	}
	if f.keys == nil {
		f.keys = map[string]string{}
	}
	f.keys[id] = key
	return nil
}

func put(t *testing.T, dir string, keys Keys, value string) {
	t.Helper()
	s := Open(dir, keys)
	if p := s.Problem(); p != "" {
		t.Fatal(p)
	}
	s.Put("a", json.RawMessage(value))
	s.Flush()
	if p := s.Problem(); p != "" {
		t.Fatal(p)
	}
}

func asides(t *testing.T, dir string) int {
	t.Helper()
	found, err := filepath.Glob(filepath.Join(dir, "*.old"))
	if err != nil {
		t.Fatal(err)
	}
	return len(found)
}

func TestKeepsEncrypted(t *testing.T) {
	dir, keys := t.TempDir(), &fakeKeys{}
	put(t, dir, keys, `"hunter2-first"`)
	put(t, dir, keys, `"hunter2-second"`)

	if got := string(Open(dir, keys).Get("a")); got != `"hunter2-second"` {
		t.Errorf("after a restart: %s", got)
	}
	data, err := os.ReadFile(filepath.Join(dir, fileName))
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(data, []byte("hunter2")) {
		t.Error("the file holds the value in the clear")
	}
	for _, key := range keys.keys {
		if bytes.Contains(data, []byte(key)) {
			t.Error("the file holds its own key")
		}
	}
	if left, _ := filepath.Glob(filepath.Join(dir, "*.tmp")); len(left) > 0 {
		t.Errorf("left behind: %v", left)
	}
}

func TestSavesByItself(t *testing.T) {
	dir, keys := t.TempDir(), &fakeKeys{}
	s := Open(dir, keys)
	s.Put("a", json.RawMessage(`1`))
	s.mu.Lock()
	planned := s.timer != nil
	s.mu.Unlock()
	if !planned {
		t.Error("a change plans no write")
	}
	s.Flush()
	if string(Open(dir, keys).Get("a")) != "1" {
		t.Error("not written")
	}
}

// What cannot be opened is never lost: it is moved away, or left where it is.
func TestUnreadable(t *testing.T) {
	t.Run("another computer", func(t *testing.T) {
		dir := t.TempDir()
		put(t, dir, &fakeKeys{}, `1`)
		s := Open(dir, &fakeKeys{})
		if s.Problem() != "" || s.Get("a") != nil || asides(t, dir) != 1 {
			t.Errorf("problem %q, value %s, %d set aside", s.Problem(), s.Get("a"), asides(t, dir))
		}
	})
	t.Run("damaged", func(t *testing.T) {
		dir, keys := t.TempDir(), &fakeKeys{}
		put(t, dir, keys, `1`)
		if err := os.WriteFile(filepath.Join(dir, fileName), []byte("{"), 0o600); err != nil {
			t.Fatal(err)
		}
		if s := Open(dir, keys); s.Problem() != "" || asides(t, dir) != 1 {
			t.Errorf("problem %q, %d set aside", s.Problem(), asides(t, dir))
		}
	})
	t.Run("changed by somebody", func(t *testing.T) {
		dir, keys := t.TempDir(), &fakeKeys{}
		put(t, dir, keys, `1`)
		path := filepath.Join(dir, fileName)
		data, _ := os.ReadFile(path)
		var f file
		if err := json.Unmarshal(data, &f); err != nil {
			t.Fatal(err)
		}
		f.Box[len(f.Box)-1] ^= 1
		data, _ = json.Marshal(f)
		if err := os.WriteFile(path, data, 0o600); err != nil {
			t.Fatal(err)
		}
		if s := Open(dir, keys); s.Get("a") != nil || asides(t, dir) != 1 {
			t.Errorf("value %s, %d set aside", s.Get("a"), asides(t, dir))
		}
	})
	t.Run("key store locked", func(t *testing.T) {
		dir, keys := t.TempDir(), &fakeKeys{}
		put(t, dir, keys, `1`)
		keys.err = errors.New("locked")
		s := Open(dir, keys)
		s.Put("a", json.RawMessage(`2`))
		s.Flush()
		if s.Problem() == "" || string(s.Get("a")) != "2" {
			t.Errorf("problem %q, value %s", s.Problem(), s.Get("a"))
		}
		keys.err = nil
		if got := string(Open(dir, keys).Get("a")); got != "1" || asides(t, dir) != 0 {
			t.Errorf("the file did not stay as it was: %s", got)
		}
	})
	t.Run("newer datacc", func(t *testing.T) {
		dir := t.TempDir()
		path := filepath.Join(dir, fileName)
		want := []byte(`{"version":2,"keyId":"x"}`)
		if err := os.WriteFile(path, want, 0o600); err != nil {
			t.Fatal(err)
		}
		s := Open(dir, &fakeKeys{})
		s.Put("a", json.RawMessage(`1`))
		s.Flush()
		if got, _ := os.ReadFile(path); s.Problem() == "" || !bytes.Equal(got, want) {
			t.Errorf("problem %q, file %s", s.Problem(), got)
		}
	})
}

func TestNoKeyStore(t *testing.T) {
	dir := t.TempDir()
	s := Open(dir, &fakeKeys{err: errors.New("none")})
	s.Put("a", json.RawMessage(`1`))
	s.Flush()
	if s.Problem() == "" || string(s.Get("a")) != "1" {
		t.Error("it should work in memory and say so")
	}
	if left, _ := os.ReadDir(dir); len(left) > 0 {
		t.Errorf("written without a key: %v", left)
	}
}
