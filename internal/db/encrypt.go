package db

import (
	"context"
	"net"
	"net/netip"
	"slices"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
)

// sharedSpace is what carriers and VPNs such as Tailscale use inside.
var sharedSpace = netip.MustParsePrefix("100.64.0.0/10")

func onInternet(ip netip.Addr) bool {
	ip = ip.Unmap()
	return ip.IsGlobalUnicast() && !ip.IsPrivate() && !sharedSpace.Contains(ip)
}

// keepEncrypted takes the unencrypted second try of sslmode=prefer away where the server is on the internet:
// whoever is on the way could ask for it, and read along. disable and allow are left as they were chosen.
func keepEncrypted(ctx context.Context, cfg *pgconn.Config) {
	if cfg.TLSConfig == nil || !slices.ContainsFunc(cfg.Fallbacks, plain) {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	ips, err := net.DefaultResolver.LookupNetIP(ctx, "ip", cfg.Host)
	if err != nil || !slices.ContainsFunc(ips, onInternet) {
		return
	}
	cfg.Fallbacks = slices.DeleteFunc(slices.Clone(cfg.Fallbacks), plain)
}

func plain(f *pgconn.FallbackConfig) bool { return f.TLSConfig == nil }
