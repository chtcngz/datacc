package main

import (
	"log"
	"runtime"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	wmTray = wmApp + 1

	nimAdd, nimModify, nimDelete = 0, 1, 2
	nifMessage, nifIcon, nifTip  = 1, 2, 4

	mfString, mfSeparator = 0x0, 0x800

	tpmReturnCmd, tpmRightButton, tpmNoNotify = 0x100, 0x2, 0x80

	menuBrowser, menuWindow, menuQuit = 1, 2, 3
)

type notifyIconData struct {
	Size            uint32
	Window          uintptr
	ID              uint32
	Flags           uint32
	CallbackMessage uint32
	Icon            uintptr
	Tip             [128]uint16
	State           uint32
	StateMask       uint32
	Info            [256]uint16
	Version         uint32
	InfoTitle       [64]uint16
	InfoFlags       uint32
	GUID            [16]byte
	BalloonIcon     uintptr
}

type windowClass struct {
	Size       uint32
	Style      uint32
	WndProc    uintptr
	ClsExtra   int32
	WndExtra   int32
	Instance   uintptr
	Icon       uintptr
	Cursor     uintptr
	Background uintptr
	MenuName   *uint16
	ClassName  *uint16
	IconSm     uintptr
}

type message struct {
	Window  uintptr
	Message uint32
	WParam  uintptr
	LParam  uintptr
	Time    uint32
	X, Y    int32
	_       uint32
}

// tray is the icon next to the clock: how datacc is reached and ended while only a browser shows it.
type tray struct {
	app            *app
	window         uintptr
	icon           notifyIconData
	taskbarCreated uint32 // sent when Explorer starts again, which has forgotten the icon
	done           chan struct{}
}

var theTray *tray // there is one at most

func startTray(a *app) {
	t := &tray{app: a, done: make(chan struct{})}
	ready := make(chan bool, 1)
	go t.run(ready)
	if !<-ready {
		return
	}
	a.atEnd(func() {
		procPostMessage.Call(t.window, wmClose, 0, 0)
		select {
		case <-t.done:
		case <-time.After(2 * time.Second):
		}
	})
}

func (t *tray) run(ready chan<- bool) {
	runtime.LockOSThread()
	defer close(t.done)
	instance, _, _ := procGetModuleHandle.Call(0)
	class := windowClass{WndProc: windows.NewCallback(trayProc), Instance: instance, ClassName: wide("dataccTray")}
	class.Size = uint32(unsafe.Sizeof(class))
	if r, _, err := procRegisterClassEx.Call(uintptr(unsafe.Pointer(&class))); r == 0 {
		log.Printf("tray: %v", err)
		ready <- false
		return
	}
	theTray = t
	var err error
	t.window, _, err = procCreateWindowEx.Call(0, uintptr(unsafe.Pointer(class.ClassName)), uintptr(unsafe.Pointer(wide("datacc tray"))),
		0, 0, 0, 0, 0, 0, 0, instance, 0)
	if t.window == 0 {
		log.Printf("tray: %v", err)
		ready <- false
		return
	}
	created, _, _ := procRegisterWindowMessage.Call(uintptr(unsafe.Pointer(wide("TaskbarCreated"))))
	t.taskbarCreated = uint32(created)

	width, _, _ := procGetSystemMetrics.Call(49) // SM_CXSMICON
	height, _, _ := procGetSystemMetrics.Call(50)
	icon, _, _ := procLoadImage.Call(instance, 1, 1 /* IMAGE_ICON */, width, height, 0)
	t.icon = notifyIconData{Window: t.window, ID: 1, Flags: nifMessage | nifIcon | nifTip, CallbackMessage: wmTray, Icon: icon}
	t.icon.Size = uint32(unsafe.Sizeof(t.icon))
	tip, _ := windows.UTF16FromString("datacc")
	copy(t.icon.Tip[:], tip)
	t.add()
	ready <- true

	var m message
	for {
		if r, _, _ := procGetMessage.Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0); int32(r) <= 0 {
			return
		}
		procDispatchMessage.Call(uintptr(unsafe.Pointer(&m)))
	}
}

func (t *tray) add() {
	if r, _, _ := procShellNotifyIcon.Call(nimAdd, uintptr(unsafe.Pointer(&t.icon))); r == 0 {
		if r, _, _ = procShellNotifyIcon.Call(nimModify, uintptr(unsafe.Pointer(&t.icon))); r == 0 {
			log.Print("tray: the icon could not be added")
		}
	}
}

func trayProc(hwnd, msg, wparam, lparam uintptr) uintptr {
	t := theTray
	switch {
	case t.taskbarCreated != 0 && uint32(msg) == t.taskbarCreated:
		t.add()
		return 0
	case msg == wmTray:
		switch lparam & 0xFFFF {
		case wmLButtonUp:
			go t.open(t.usual())
		case wmRButtonUp:
			t.menu()
		}
		return 0
	case msg == wmClose:
		procDestroyWindow.Call(hwnd)
		return 0
	case msg == wmDestroy:
		procShellNotifyIcon.Call(nimDelete, uintptr(unsafe.Pointer(&t.icon)))
		procPostQuitMessage.Call(0)
		return 0
	}
	r, _, _ := procDefWindowProc.Call(hwnd, msg, wparam, lparam)
	return r
}

// usual is where this program shows datacc by itself.
func (t *tray) usual() string {
	if Show == showWindow && hasWindow() {
		return showWindow
	}
	return showBrowser
}

func (t *tray) open(where string) {
	if err := t.app.show(where); err != nil {
		log.Printf("tray: %v", err)
	}
}

func (t *tray) menu() {
	menu, _, _ := procCreatePopupMenu.Call()
	if menu == 0 {
		return
	}
	defer procDestroyMenu.Call(menu)
	add := func(kind, id uintptr, text string) {
		procAppendMenu.Call(menu, kind, id, uintptr(unsafe.Pointer(wide(text))))
	}
	add(mfString, menuBrowser, "Open in the browser")
	if hasWindow() {
		add(mfString, menuWindow, "Open in a window")
	}
	add(mfSeparator, 0, "")
	add(mfString, menuQuit, "Quit datacc")
	usual := uintptr(menuBrowser)
	if t.usual() == showWindow {
		usual = menuWindow
	}
	procSetMenuDefaultItem.Call(menu, usual, 0)

	var at struct{ X, Y int32 }
	procGetCursorPos.Call(uintptr(unsafe.Pointer(&at)))
	procSetForegroundWindow.Call(t.window) // or a click elsewhere would not close the menu
	chosen, _, _ := procTrackPopupMenu.Call(menu, tpmReturnCmd|tpmRightButton|tpmNoNotify, uintptr(at.X), uintptr(at.Y), 0, t.window, 0)
	procPostMessage.Call(t.window, wmNull, 0, 0)
	switch chosen {
	case menuBrowser:
		go t.open(showBrowser)
	case menuWindow:
		go t.open(showWindow)
	case menuQuit:
		t.app.quit()
	}
}
