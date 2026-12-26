package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"time"
)

const (
	runningFile = "running.json"
	lockFile    = "datacc.lock"
)

var errLocked = errors.New("datacc is already running")

// running is how a second start of the program finds the first. Only the user can read the file.
type running struct {
	URL     string `json:"url"`
	Version string `json:"version"`
}

func writeRunning(home string, r running) error {
	data, err := json.Marshal(r)
	if err != nil {
		return err
	}
	path := filepath.Join(home, runningFile)
	_ = os.Remove(path) // one left by a crash, whatever its permissions
	return os.WriteFile(path, data, 0o600)
}

func readRunning(home string) (r running, err error) {
	data, err := os.ReadFile(filepath.Join(home, runningFile))
	if err == nil {
		err = json.Unmarshal(data, &r)
	}
	return r, err
}

// takeOver makes this the running datacc, and returns how to give that up. Where there is one already, that
// one shows itself, and release is nil.
func takeOver(home, show string) (release func(), err error) {
	path := filepath.Join(home, lockFile)
	asked := false
	for end := time.Now().Add(10 * time.Second); ; time.Sleep(100 * time.Millisecond) {
		release, err = lock(path)
		if !errors.Is(err, errLocked) {
			return release, err
		}
		if time.Now().After(end) {
			return nil, errors.New("another datacc is starting or ending, but does not answer. End it in the task list and try again")
		}
		first, err := readRunning(home)
		if err != nil || asked {
			continue // it is just starting, or just ending
		}
		if first.Version != Version && ask(fmt.Sprintf("datacc %s is still running. Close it and open datacc %s?\n\nWhat runs there ends, and open transactions are rolled back.", first.Version, Version)) {
			if post(first.URL+"api/app/quit") == nil {
				asked = true
				end = time.Now().Add(10 * time.Second)
			}
			continue
		}
		letItComeForward()
		if post(first.URL+"app/show?where="+url.QueryEscape(show)) == nil {
			return nil, nil
		}
	}
}

func post(address string) error {
	client := http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{}} // no proxy
	resp, err := client.Post(address, "application/json", nil)
	if err != nil {
		return err
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusNoContent {
		return errors.New(resp.Status)
	}
	return nil
}
