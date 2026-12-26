package api

import (
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"slices"
	"strings"
)

// Without an AUTH_TOKEN, only datacc's own page may use its API. A browser says with each request where it
// comes from (Sec-Fetch-Site, Origin) and which name it was sent to (Host). What is no browser, such as
// curl, says nothing of the kind and is let through. With a token, the token decides.

// hostName is the name in a Host header or an ALLOWED_HOSTS entry, without its port.
func hostName(host string) string {
	host = strings.TrimSpace(host)
	if name, _, err := net.SplitHostPort(host); err == nil {
		host = name
	}
	return strings.TrimSuffix(strings.ToLower(strings.Trim(host, "[]")), ".")
}

// ownName tells a name that nobody can register and point at this address: an IP address, localhost, a name
// without a dot (a service of a Docker network) or one below .internal (host.docker.internal).
func ownName(name string) bool {
	if name == "" {
		return false
	}
	if _, err := netip.ParseAddr(name); err == nil {
		return true
	}
	return !strings.Contains(name, ".") || strings.HasSuffix(name, ".localhost") || strings.HasSuffix(name, ".internal")
}

// askedHosts are the names the request was sent to: the Host, and the one a reverse proxy had before.
func askedHosts(r *http.Request) []string {
	hosts := []string{r.Host}
	if first, _, _ := strings.Cut(r.Header.Get("X-Forwarded-Host"), ","); strings.TrimSpace(first) != "" {
		hosts = append(hosts, strings.TrimSpace(first))
	}
	return hosts
}

func (s *Server) hostAllowed(r *http.Request) bool {
	for _, host := range askedHosts(r) {
		if name := hostName(host); !ownName(name) && !slices.Contains(s.allowedHosts, name) {
			return false
		}
	}
	return true
}

func (s *Server) fromOwnPage(r *http.Request) bool {
	switch r.Header.Get("Sec-Fetch-Site") {
	case "same-origin", "none": // none: typed into the address bar
		return true
	case "":
	default:
		return false
	}
	// Browsers leave Sec-Fetch-Site out where the page is neither https nor localhost.
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true
	}
	from, err := url.Parse(origin)
	if err != nil || from.Host == "" { // "null" too
		return false
	}
	if slices.Contains(s.allowedHosts, hostName(from.Host)) {
		return true
	}
	return slices.ContainsFunc(askedHosts(r), func(host string) bool {
		if strings.EqualFold(host, from.Host) {
			return true
		}
		// nginx's $host has lost the port.
		_, _, err := net.SplitHostPort(host)
		return err != nil && hostName(host) == hostName(from.Host)
	})
}

// framing says which pages may show datacc in a frame, where there is no token.
func (s *Server) framing() string {
	policy := "frame-ancestors 'self'"
	for _, name := range s.allowedHosts {
		policy += " http://" + name + ":* https://" + name + ":*"
	}
	return policy
}

// allowedNames cleans the ALLOWED_HOSTS entries. What is no host name is left out, as it goes into a header.
func allowedNames(hosts []string) []string {
	var names []string
	for _, h := range hosts {
		if name := hostName(h); name != "" && !strings.ContainsAny(name, " \t\r\n;,/'\"*:") {
			names = append(names, name)
		}
	}
	return names
}
