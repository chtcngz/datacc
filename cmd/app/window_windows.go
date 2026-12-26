package main

import (
	"encoding/json"
	"log"
	"path/filepath"
	"runtime"
	"time"
	"unsafe"

	webview2 "github.com/jchv/go-webview2"
	"github.com/jchv/go-webview2/webviewloader"
	"golang.org/x/sys/windows"
)

const (
	keptWindow = "window"

	// How long a page may take to say that it heard that its window is to close.
	pageAnswers = 3 * time.Second

	gwlpWndProc = ^uintptr(3) // -4
	swRestore   = 9
	swShow      = 5
	swMaximize  = 3

	dwmDarkMode     = 20
	dwmCaptionColor = 35 // Windows 11
)

// A window belongs to one thread: the program's first, on which main runs.
func init() { runtime.LockOSThread() }

type rect struct{ Left, Top, Right, Bottom int32 }

type placement struct {
	Length, Flags, ShowCmd uint32
	MinX, MinY, MaxX, MaxY int32
	Normal                 rect
}

type window struct {
	app     *app
	view    webview2.WebView
	hwnd    uintptr
	proc    uintptr // webview2's own
	closing bool    // the page agreed, or does not answer
	heard   bool    // the page answered
}

// Only main's thread touches it: messages come to where the window was made.
var openWindow *window

func hasWindow() bool {
	version, err := webviewloader.GetInstalledVersion()
	return err == nil && version != ""
}

func (w *window) front() {
	w.view.Dispatch(func() {
		if minimized, _, _ := procIsIconic.Call(w.hwnd); minimized != 0 {
			procShowWindow.Call(w.hwnd, swRestore)
		} else {
			procShowWindow.Call(w.hwnd, swShow)
		}
		procSetForegroundWindow.Call(w.hwnd)
	})
}

// runWindow shows the window until it is closed, or datacc ends.
func (a *app) runWindow() {
	view := webview2.NewWithOptions(webview2.WebViewOptions{
		AutoFocus:     true,
		DataPath:      filepath.Join(a.home, "webview"),
		WindowOptions: webview2.WindowOptions{Title: "datacc", Width: 1440, Height: 900, IconId: 1, Center: true},
	})
	if view == nil {
		log.Print("window: WebView2 did not start")
		tell("The window could not be opened. datacc opens in your browser instead.")
		_ = a.show(showBrowser)
		return
	}
	w := &window{app: a, view: view, hwnd: uintptr(view.Window())}
	openWindow = w
	view.SetSize(900, 600, webview2.HintMin)
	w.place()
	procSetForegroundWindow.Call(w.hwnd) // the one who started a second datacc looks at another program
	w.titleBar(true)
	w.proc, _, _ = procSetWindowLongPtr.Call(w.hwnd, gwlpWndProc, windowProc)

	_ = view.Bind("dataccTheme", func(dark bool) { w.titleBar(dark) })
	// What the page says of closing: asking (its user), stay, or close.
	_ = view.Bind("dataccClose", func(answer string) {
		w.heard = true
		if answer == "close" {
			w.close()
		}
	})
	view.Navigate(a.address.base())
	a.setWindow(w)

	closed := make(chan struct{})
	go func() {
		select {
		case <-a.quitting:
			view.Dispatch(w.close)
		case <-closed:
		}
	}()
	view.Run()
	a.setWindow(nil)
	close(closed)
	openWindow = nil
}

func (w *window) close() {
	w.closing = true
	procPostMessage.Call(w.hwnd, wmClose, 0, 0)
}

var windowProc = windows.NewCallback(func(hwnd, msg, wparam, lparam uintptr) uintptr {
	w := openWindow
	if w == nil || w.hwnd != hwnd {
		r, _, _ := procDefWindowProc.Call(hwnd, msg, wparam, lparam)
		return r
	}
	if msg == wmClose {
		if !w.closing {
			w.askPage()
			return 0
		}
		w.remember()
	}
	r, _, _ := procCallWindowProc.Call(w.proc, hwnd, msg, wparam, lparam)
	return r
})

// askPage lets the page save its tabs, and ask about what would be lost. One that does not answer, as it
// failed to load, does not hold the window.
func (w *window) askPage() {
	w.heard = false
	w.view.Eval("window.dataccClosing ? window.dataccClosing() : window.dataccClose('close')")
	time.AfterFunc(pageAnswers, func() {
		w.view.Dispatch(func() {
			if !w.heard && openWindow == w {
				w.close()
			}
		})
	})
}

// place puts the window where it was, or in the middle of its screen, and always wholly on a screen: with
// its title bar outside it could not be moved.
func (w *window) place() {
	if w.placeAsKept() {
		var now placement
		now.Length = uint32(unsafe.Sizeof(now))
		procGetWindowPlacement.Call(w.hwnd, uintptr(unsafe.Pointer(&now)))
		if now.ShowCmd == swMaximize {
			return
		}
		var at rect
		if ok, _, _ := procGetWindowRect.Call(w.hwnd, uintptr(unsafe.Pointer(&at))); ok != 0 {
			w.move(at, at.fit(w.workArea()))
		}
		return
	}
	dpi := uintptr(96)
	if procGetDpiForWindow.Find() == nil {
		dpi, _, _ = procGetDpiForWindow.Call(w.hwnd)
	}
	work := w.workArea()
	w.move(rect{}, middle(work, int32(1440*dpi/96), int32(900*dpi/96)).fit(work))
}

// placeAsKept is false if nothing is kept, or its screen is gone.
func (w *window) placeAsKept() bool {
	var p placement
	if json.Unmarshal(w.app.store.Get(keptWindow), &p) != nil || p.Normal.Right-p.Normal.Left < 200 {
		return false
	}
	if monitor, _, _ := procMonitorFromRect.Call(uintptr(unsafe.Pointer(&p.Normal)), 0); monitor == 0 {
		return false
	}
	p.Length = uint32(unsafe.Sizeof(p))
	if p.ShowCmd != swMaximize {
		p.ShowCmd = swShow
	}
	ok, _, _ := procSetWindowPlacement.Call(w.hwnd, uintptr(unsafe.Pointer(&p)))
	return ok != 0
}

// workArea is the window's screen without the taskbar; empty if Windows does not say.
func (w *window) workArea() rect {
	info := struct {
		Size          uint32
		Monitor, Work rect
		Flags         uint32
	}{}
	info.Size = uint32(unsafe.Sizeof(info))
	monitor, _, _ := procMonitorFromWindow.Call(w.hwnd, 2) // the nearest
	procGetMonitorInfo.Call(monitor, uintptr(unsafe.Pointer(&info)))
	return info.Work
}

func (w *window) move(from, to rect) {
	if from != to {
		procMoveWindow.Call(w.hwnd, uintptr(to.Left), uintptr(to.Top), uintptr(to.Right-to.Left), uintptr(to.Bottom-to.Top), 1)
	}
}

func middle(of rect, width, height int32) rect {
	left, top := of.Left+(of.Right-of.Left-width)/2, of.Top+(of.Bottom-of.Top-height)/2
	return rect{left, top, left + width, top + height}
}

// fit is r moved into area, and made smaller where it is larger.
func (r rect) fit(area rect) rect {
	if area.Right <= area.Left || area.Bottom <= area.Top {
		return r
	}
	width, height := min(r.Right-r.Left, area.Right-area.Left), min(r.Bottom-r.Top, area.Bottom-area.Top)
	left := max(area.Left, min(r.Left, area.Right-width))
	top := max(area.Top, min(r.Top, area.Bottom-height))
	return rect{left, top, left + width, top + height}
}

func (w *window) remember() {
	p := placement{}
	p.Length = uint32(unsafe.Sizeof(p))
	if ok, _, _ := procGetWindowPlacement.Call(w.hwnd, uintptr(unsafe.Pointer(&p))); ok == 0 {
		return
	}
	if data, err := json.Marshal(p); err == nil {
		w.app.store.Put(keptWindow, data)
	}
}

// titleBar gives it the color of the page. Where Windows is too old for that, nothing happens.
func (w *window) titleBar(dark bool) {
	var on uint32
	color := uint32(0x00F8F5F3) // --bg-canvas #f3f5f8, as BGR
	if dark {
		on, color = 1, 0x00140F0B // #0b0f14
	}
	if procDwmSetWindowAttribute.Find() != nil {
		return
	}
	procDwmSetWindowAttribute.Call(w.hwnd, dwmDarkMode, uintptr(unsafe.Pointer(&on)), 4)
	procDwmSetWindowAttribute.Call(w.hwnd, dwmCaptionColor, uintptr(unsafe.Pointer(&color)), 4)
}
