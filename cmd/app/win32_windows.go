package main

import "golang.org/x/sys/windows"

var (
	user32   = windows.NewLazySystemDLL("user32.dll")
	shell32  = windows.NewLazySystemDLL("shell32.dll")
	dwmapi   = windows.NewLazySystemDLL("dwmapi.dll")
	kernel32 = windows.NewLazySystemDLL("kernel32.dll")

	procAllowSetForegroundWindow = user32.NewProc("AllowSetForegroundWindow")
	procAppendMenu               = user32.NewProc("AppendMenuW")
	procCallWindowProc           = user32.NewProc("CallWindowProcW")
	procCreatePopupMenu          = user32.NewProc("CreatePopupMenu")
	procCreateWindowEx           = user32.NewProc("CreateWindowExW")
	procDefWindowProc            = user32.NewProc("DefWindowProcW")
	procDestroyMenu              = user32.NewProc("DestroyMenu")
	procDestroyWindow            = user32.NewProc("DestroyWindow")
	procDispatchMessage          = user32.NewProc("DispatchMessageW")
	procGetCursorPos             = user32.NewProc("GetCursorPos")
	procGetDpiForWindow          = user32.NewProc("GetDpiForWindow") // Windows 10 1607
	procGetMessage               = user32.NewProc("GetMessageW")
	procGetMonitorInfo           = user32.NewProc("GetMonitorInfoW")
	procGetSystemMetrics         = user32.NewProc("GetSystemMetrics")
	procGetWindowPlacement       = user32.NewProc("GetWindowPlacement")
	procGetWindowRect            = user32.NewProc("GetWindowRect")
	procIsIconic                 = user32.NewProc("IsIconic")
	procLoadImage                = user32.NewProc("LoadImageW")
	procMonitorFromRect          = user32.NewProc("MonitorFromRect")
	procMonitorFromWindow        = user32.NewProc("MonitorFromWindow")
	procMoveWindow               = user32.NewProc("MoveWindow")
	procPostMessage              = user32.NewProc("PostMessageW")
	procPostQuitMessage          = user32.NewProc("PostQuitMessage")
	procRegisterClassEx          = user32.NewProc("RegisterClassExW")
	procRegisterWindowMessage    = user32.NewProc("RegisterWindowMessageW")
	procSetForegroundWindow      = user32.NewProc("SetForegroundWindow")
	procSetMenuDefaultItem       = user32.NewProc("SetMenuDefaultItem")
	procSetWindowLongPtr         = user32.NewProc("SetWindowLongPtrW")
	procSetWindowPlacement       = user32.NewProc("SetWindowPlacement")
	procShowWindow               = user32.NewProc("ShowWindow")
	procTrackPopupMenu           = user32.NewProc("TrackPopupMenu")

	procShellNotifyIcon       = shell32.NewProc("Shell_NotifyIconW")
	procDwmSetWindowAttribute = dwmapi.NewProc("DwmSetWindowAttribute")
	procGetModuleHandle       = kernel32.NewProc("GetModuleHandleW")
)

const (
	wmNull      = 0x0000
	wmDestroy   = 0x0002
	wmClose     = 0x0010
	wmLButtonUp = 0x0202
	wmRButtonUp = 0x0205
	wmApp       = 0x8000
)

func wide(s string) *uint16 {
	p, _ := windows.UTF16PtrFromString(s) // only our own texts, which hold no NUL
	return p
}
