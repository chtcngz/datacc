package main

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"

	"golang.org/x/sys/windows"
)

const (
	mbYesNo         = 0x4
	mbIconQuestion  = 0x20
	mbIconInfo      = 0x40
	mbSetForeground = 0x10000
	idYes           = 6
)

func messageBox(text string, flags uint32) int32 {
	answer, _ := windows.MessageBox(0, wide(text), wide("datacc"), flags|mbSetForeground)
	return answer
}

// tell shows a message: the program has no console.
func tell(message string) { messageBox(message, mbIconInfo) }

func ask(question string) bool { return messageBox(question, mbYesNo|mbIconQuestion) == idYes }

func openBrowser(url string) error {
	// Not through ShellExecute, which wants a thread of its own kind.
	cmd := exec.Command(filepath.Join(os.Getenv("SystemRoot"), "System32", "rundll32.exe"), "url.dll,FileProtocolHandler", url)
	if err := cmd.Start(); err != nil {
		return err
	}
	go func() { _ = cmd.Wait() }()
	return nil
}

func lock(path string) (func(), error) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, err
	}
	err = windows.LockFileEx(windows.Handle(f.Fd()), windows.LOCKFILE_EXCLUSIVE_LOCK|windows.LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0, &windows.Overlapped{})
	if err != nil {
		f.Close()
		if errors.Is(err, windows.ERROR_LOCK_VIOLATION) {
			return nil, errLocked
		}
		return nil, err
	}
	return func() { f.Close() }, nil
}

// letItComeForward passes on the right to come to the front, which the program just started has.
func letItComeForward() { procAllowSetForegroundWindow.Call(^uintptr(0)) }
