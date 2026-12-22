package api

import (
	"net/http"
	"sync/atomic"
	"time"
)

// exportStall is how long a client may take none of the export before it is given up. The export
// holds a connection to the database while it waits.
var exportStall = 30 * time.Second

// exportWriter writes an export to a client that may be slow, stop reading, or be cut off.
type exportWriter struct {
	http.ResponseWriter
	control *http.ResponseController
	aborted atomic.Bool
}

func newExportWriter(w http.ResponseWriter) *exportWriter {
	return &exportWriter{ResponseWriter: w, control: http.NewResponseController(w)}
}

func (w *exportWriter) Write(p []byte) (int, error) {
	if !w.aborted.Load() {
		_ = w.control.SetWriteDeadline(time.Now().Add(exportStall))
		if w.aborted.Load() { // meanwhile
			w.Abort()
		}
	}
	return w.ResponseWriter.Write(p)
}

// Abort ends a write that is waiting for the client, and all later ones.
func (w *exportWriter) Abort() {
	w.aborted.Store(true)
	_ = w.control.SetWriteDeadline(time.Unix(1, 0))
}
