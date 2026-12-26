// Command app is datacc on somebody's own computer: one program without an installation, which shows
// itself in the browser or in a window of its own. The server's datacc, and the one in the Docker image,
// is cmd/server.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"sync"
	"syscall"
	"time"

	"datacc/internal/api"
	"datacc/internal/db"
	"datacc/internal/kafka"
	"datacc/internal/keep"
	"datacc/internal/natsstudio"
	"datacc/internal/redis"
)

var (
	// Version is injected at build time via -ldflags "-X main.Version=<semver>".
	Version = "dev"
	// Show is how a start without a flag shows datacc: browser or window. Injected like Version.
	Show = showBrowser
)

const (
	showBrowser = "browser"
	showWindow  = "window"

	webViewLink = "https://developer.microsoft.com/microsoft-edge/webview2/"
)

// app is the one running datacc of this user.
type app struct {
	home     string
	address  *address
	store    *keep.Store
	windows  chan struct{} // asks for the window, or for it to come to the front
	quitting chan struct{}
	quitOnce sync.Once

	mu   sync.Mutex
	win  *window // nil: none is open
	stay bool    // a browser shows datacc too, so it goes on when the window is closed
	tray bool
	end  []func()
}

// atEnd has something done once datacc ends.
func (a *app) atEnd(f func()) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.end = append(a.end, f)
}

func (a *app) setWindow(w *window) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.win = w
}

func main() {
	show := flag.String("show", Show, "where to show datacc: browser, window or none")
	showVersion := flag.Bool("version", false, "print datacc version and exit")
	flag.Parse()
	if *showVersion {
		fmt.Printf("datacc %s\n", Version)
		return
	}
	home, err := homeDir()
	if err == nil {
		err = run(home, *show)
	}
	if err != nil {
		log.Print(err)
		tell("datacc cannot start: " + err.Error())
		os.Exit(1)
	}
}

// homeDir is where datacc keeps its files: DATACC_HOME, or the user's folder for such data.
func homeDir() (string, error) {
	home := os.Getenv("DATACC_HOME")
	if home == "" {
		base, err := os.UserConfigDir()
		if runtime.GOOS == "windows" {
			// Not the one that roams: the key does not go along to another computer.
			base, err = os.UserCacheDir()
		}
		if err != nil {
			return "", err
		}
		home = filepath.Join(base, "datacc")
	}
	home, err := filepath.Abs(home)
	if err != nil {
		return "", err
	}
	return home, os.MkdirAll(home, 0o700)
}

func run(home, show string) error {
	if show == showWindow && !hasWindow() {
		tell("datacc needs Microsoft's WebView2 Runtime for its own window, and opens in your browser instead.\n\n" + webViewLink)
		show = showBrowser
	}
	release, err := takeOver(home, show)
	if err != nil || release == nil {
		return err
	}
	defer release()

	if logFile, err := os.Create(filepath.Join(home, "datacc.log")); err == nil {
		defer logFile.Close()
		log.SetOutput(io.MultiWriter(logFile, os.Stderr)) // the file first: a window has no stderr
	}

	ctx := context.Background()
	store := keep.Open(home, keep.SystemKeys{})
	defer store.Flush()
	listener, addr, err := listen(store)
	if err != nil {
		return err
	}
	a := &app{home: home, address: addr, store: store, windows: make(chan struct{}, 1), quitting: make(chan struct{})}

	dbMgr := db.NewManager(ctx, db.ConnectParams{})
	redisMgr := redis.NewManager(ctx, redis.ConnectParams{})
	kafkaMgr, err := kafka.NewManager(kafka.Params{})
	if err != nil {
		return err
	}
	natsSvc := natsstudio.NewService(ctx, natsstudio.Profile{}, nil)
	defer func() {
		dbMgr.Close()
		redisMgr.Close()
		kafkaMgr.Close()
		natsSvc.Close()
	}()
	apiSrv, err := api.NewServer(dbMgr, api.Config{
		Version: Version, Redis: redisMgr, Kafka: kafkaMgr, NATS: natsSvc, Keep: store, Quit: a.quit,
	})
	if err != nil {
		return err
	}

	srv := &http.Server{Handler: a.guard(apiSrv.Handler()), ReadHeaderTimeout: 10 * time.Second}
	failed := make(chan error, 1)
	go func() {
		if err := srv.Serve(listener); !errors.Is(err, http.ErrServerClosed) {
			failed <- err
			a.quit()
		}
	}()
	if err := writeRunning(home, running{URL: addr.base(), Version: Version}); err != nil {
		return err
	}
	defer os.Remove(filepath.Join(home, runningFile))
	log.Printf("datacc %s runs on %s", Version, addr.host())

	signals := make(chan os.Signal, 1)
	signal.Notify(signals, os.Interrupt, syscall.SIGTERM)
	go func() {
		<-signals
		a.quit()
	}()

	if err := a.show(show); err != nil {
		return err
	}
	a.loop()

	a.mu.Lock()
	ends := a.end
	a.mu.Unlock()
	for _, f := range ends {
		f()
	}
	dbMgr.CancelAll()
	redisMgr.EndSubscriptions()
	end, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	if err := srv.Shutdown(end); err != nil {
		log.Printf("shutdown: %v", err)
	}
	select {
	case err := <-failed:
		return err
	default:
		return nil
	}
}

// loop shows the window whenever it is asked for, until datacc ends. A window belongs to the program's
// main thread, so this is called from main.
func (a *app) loop() {
	for {
		select {
		case <-a.quitting:
			return
		case <-a.windows:
		}
		a.runWindow() // returns once it is closed
		a.mu.Lock()
		stay := a.stay
		a.mu.Unlock()
		if !stay {
			a.quit()
		}
	}
}

func (a *app) quit() { a.quitOnce.Do(func() { close(a.quitting) }) }

// show opens datacc where it is asked for. Also called for a second start of the program.
func (a *app) show(where string) error {
	switch where {
	case showWindow:
		if !hasWindow() {
			return errors.New("there is no window on this system")
		}
		a.mu.Lock()
		win := a.win
		a.mu.Unlock()
		if win != nil {
			win.front()
			return nil
		}
		select {
		case a.windows <- struct{}{}:
		default: // it is about to open
		}
		return nil
	case showBrowser:
		a.goOn()
		url := a.address.ticketURL()
		fmt.Printf("datacc is open in your browser. If it is not, open %s within a minute.\nQuit it there, or with Ctrl+C here.\n", url)
		if err := openBrowser(url); err != nil {
			log.Printf("browser: %v", err)
			tell("datacc runs, but your browser could not be opened. Open this address within a minute:\n\n" + url)
		}
		return nil
	case "none":
		a.goOn()
		fmt.Printf("datacc runs on %s\n", a.address.base())
		return nil
	}
	return fmt.Errorf("unknown place to show datacc: %q", where)
}

// goOn keeps datacc running without a window, with an icon to reach it by.
func (a *app) goOn() {
	a.mu.Lock()
	first := !a.tray
	a.stay, a.tray = true, true
	a.mu.Unlock()
	if first {
		startTray(a)
	}
}
