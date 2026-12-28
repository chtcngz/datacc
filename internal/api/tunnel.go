package api

import (
	"encoding/json"
	"errors"
	"net/http"

	"datacc/internal/sshtunnel"
)

// openTunnel opens the SSH tunnel of a connect request, if it has one, and answers the request if that fails.
func openTunnel(w http.ResponseWriter, r *http.Request, c *sshtunnel.Config) bool {
	err := c.Prepare(r.Context())
	if err == nil {
		return true
	}
	detail := ErrorDetail{Code: "SSH_ERROR", Message: err.Error()}
	if errors.As(err, &detail.HostKey) {
		detail.Code = "SSH_HOST_KEY"
	}
	writeError(w, http.StatusBadRequest, detail)
	return false
}

// keepHostKeys makes the SSH servers the user has accepted known in the next run too.
func keepHostKeys(k Keeper) {
	var known map[string]string
	_ = json.Unmarshal(k.Get(keptHostKeys), &known)
	sshtunnel.KeepHostKeys(known, func(all map[string]string) {
		if data, err := json.Marshal(all); err == nil {
			k.Put(keptHostKeys, data)
		}
	})
}
