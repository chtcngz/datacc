package redis

import (
	"crypto/tls"
	"crypto/x509"
	"encoding/pem"
	"errors"
	"fmt"
	"net"
	"strconv"
	"strings"
)

// secrets is what a caller can leave out of a connect request because an earlier one had it.
type secrets struct {
	password               string
	tlsCA, tlsCert, tlsKey string
}

func secretsOf(p ConnectParams) secrets {
	return secrets{password: p.Password, tlsCA: p.TLSCA, tlsCert: p.TLSCert, tlsKey: p.TLSKey}
}

// serverKey names the server and the user that secrets are for.
func serverKey(p ConnectParams) string {
	return net.JoinHostPort(p.Host, strconv.Itoa(p.Port)) + "\n" + p.Username + "\n" + p.SSHPlace()
}

// explainMissing says that the secrets were left out, where that may be why it failed.
func explainMissing(err error, missing bool) error {
	if !missing {
		return err
	}
	return fmt.Errorf("%w. The saved password and certificates are for another server or user: enter them for this one", err)
}

// tlsConfig returns the TLS settings of a connection. With a CA of its own, only that one is trusted.
func tlsConfig(p ConnectParams) (*tls.Config, error) {
	cfg := &tls.Config{ServerName: p.Host, MinVersion: tls.VersionTLS12}
	if p.TLSServerName != "" {
		cfg.ServerName = p.TLSServerName
	}
	if p.TLSCA != "" {
		cfg.RootCAs = x509.NewCertPool()
		if !cfg.RootCAs.AppendCertsFromPEM([]byte(p.TLSCA)) {
			return nil, &BadRequestError{Message: "the CA certificate is not a PEM certificate (-----BEGIN CERTIFICATE-----)"}
		}
	}
	switch {
	case p.TLSCert == "" && p.TLSKey == "":
		return cfg, nil
	case p.TLSKey == "":
		return nil, &BadRequestError{Message: "the client certificate needs its private key"}
	case p.TLSCert == "":
		return nil, &BadRequestError{Message: "the private key needs its client certificate"}
	case hasPassphrase(p.TLSKey):
		return nil, &BadRequestError{Message: "the private key is protected by a passphrase. Use one without, for example from: openssl pkey -in key.pem -out plain.pem"}
	}
	cert, err := tls.X509KeyPair([]byte(p.TLSCert), []byte(p.TLSKey))
	if err != nil {
		return nil, &BadRequestError{Message: "the client certificate or its key cannot be used: " + strings.TrimPrefix(err.Error(), "tls: ")}
	}
	cfg.Certificates = []tls.Certificate{cert}
	return cfg, nil
}

func hasPassphrase(key string) bool {
	for rest := []byte(key); ; {
		var block *pem.Block
		if block, rest = pem.Decode(rest); block == nil {
			return false
		}
		if block.Type == "ENCRYPTED PRIVATE KEY" || strings.Contains(block.Headers["Proc-Type"], "ENCRYPTED") {
			return true
		}
	}
}

// explainTLS says what to do about a certificate that does not fit.
func explainTLS(err error) error {
	var name x509.HostnameError
	var unknown x509.UnknownAuthorityError
	switch {
	case errors.As(err, &name):
		return fmt.Errorf("%w. If it is the right server, enter a name from its certificate as the server name", err)
	case errors.As(err, &unknown):
		return fmt.Errorf("%w. Add the CA certificate that signed it", err)
	case strings.Contains(err.Error(), "certificate required"):
		return fmt.Errorf("%w. The server asks for a client certificate", err)
	}
	return err
}
