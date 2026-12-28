// Package sshtunnel reaches servers through an SSH server, like ssh -L but without a local port: whatever
// dials through a Config with an SSHHost is connected from there. Connections with the same Config share one
// SSH connection, which is opened when it is needed and ends a little after its last user.
package sshtunnel

import (
	"context"
	"errors"
	"fmt"
	"net"
	"strconv"
	"strings"

	"golang.org/x/crypto/ssh"
)

const (
	authPassword = "password"
	authKey      = "key"
)

// Config is the SSH part of a connect request; it is embedded there, so its fields say what they are of. The
// zero value is no tunnel. It holds secrets: never put it into an answer or a log.
type Config struct {
	SSHHost string `json:"sshHost,omitempty"`
	SSHPort int    `json:"sshPort,omitempty"`
	SSHUser string `json:"sshUser,omitempty"`
	SSHAuth string `json:"sshAuth,omitempty"` // password or key

	SSHPassword   string `json:"sshPassword,omitempty"`
	SSHKey        string `json:"sshKey,omitempty"` // the text of a private key file
	SSHPassphrase string `json:"sshPassphrase,omitempty"`

	// SSHHostKey is the server's key that the user has just accepted, as a HostKeyError named it.
	SSHHostKey string `json:"sshHostKey,omitempty"`
	// UseCurrentSSH fills in the secrets that are missing from an earlier connection to the same SSH server
	// with the same user.
	UseCurrentSSH bool `json:"useCurrentSsh,omitempty"`
}

// Info is what the page may know of a Config.
type Info struct {
	SSHHost string `json:"sshHost,omitempty"`
	SSHPort int    `json:"sshPort,omitempty"`
	SSHUser string `json:"sshUser,omitempty"`
	SSHAuth string `json:"sshAuth,omitempty"`
}

// SSHInfo describes the tunnel without its secrets.
func (c Config) SSHInfo() Info { return Info{c.SSHHost, c.SSHPort, c.SSHUser, c.SSHAuth} }

// Tunneled tells whether there is an SSH server to go through.
func (c Config) Tunneled() bool { return c.SSHHost != "" }

// SSHPlace names the SSH server; "" without one. An address behind it is another server than the same address
// without it, so whoever remembers a password for an address has to add this.
func (c Config) SSHPlace() string {
	if !c.Tunneled() {
		return ""
	}
	return net.JoinHostPort(strings.ToLower(c.SSHHost), strconv.Itoa(c.SSHPort))
}

// secretsFor names whom the secrets are for.
func (c Config) secretsFor() string { return c.SSHPlace() + "\n" + c.SSHUser + "\n" + c.SSHAuth }

func (c Config) normalized() (Config, error) {
	c.SSHHost = strings.TrimSpace(c.SSHHost)
	if c.SSHHost == "" {
		return Config{}, nil
	}
	c.SSHUser = strings.TrimSpace(c.SSHUser)
	if c.SSHPort == 0 {
		c.SSHPort = 22
	}
	if c.SSHAuth == "" {
		c.SSHAuth = authPassword
		if strings.TrimSpace(c.SSHKey) != "" {
			c.SSHAuth = authKey
		}
	}
	switch {
	case strings.ContainsAny(c.SSHHost, "@/ \t\r\n"):
		return c, errors.New("the SSH host is a name or an address only: the user has a field of its own")
	case c.SSHPort < 1 || c.SSHPort > 65535:
		return c, errors.New("the SSH port must be between 1 and 65535")
	case c.SSHUser == "":
		return c, errors.New("the SSH user is required")
	case c.SSHAuth != authPassword && c.SSHAuth != authKey:
		return c, fmt.Errorf("unknown SSH login %q", c.SSHAuth)
	}
	if c.SSHAuth == authKey {
		c.SSHPassword = ""
	} else {
		c.SSHKey, c.SSHPassphrase = "", ""
	}
	return c, nil
}

// login is how to sign in.
func (c Config) login() ([]ssh.AuthMethod, error) {
	if c.SSHAuth == authPassword {
		if c.SSHPassword == "" {
			return nil, errors.New("the SSH password is required")
		}
		// Many servers ask for the password as a question instead.
		answer := func(_, _ string, questions []string, echo []bool) ([]string, error) {
			answers := make([]string, len(questions))
			for i := range questions {
				if !echo[i] {
					answers[i] = c.SSHPassword
				}
			}
			return answers, nil
		}
		return []ssh.AuthMethod{ssh.Password(c.SSHPassword), ssh.KeyboardInteractive(answer)}, nil
	}
	key, err := parseKey(c.SSHKey, c.SSHPassphrase)
	if err != nil {
		return nil, err
	}
	return []ssh.AuthMethod{ssh.PublicKeys(key)}, nil
}

func parseKey(text, passphrase string) (ssh.Signer, error) {
	text = strings.TrimSpace(text) + "\n"
	switch {
	case text == "\n":
		return nil, errors.New("the SSH private key is required")
	case strings.HasPrefix(text, "PuTTY-User-Key-File"):
		return nil, errors.New("this is a PuTTY key (.ppk). Open it in PuTTYgen and use Conversions > Export OpenSSH key")
	case strings.HasPrefix(text, "ssh-") || strings.HasPrefix(text, "ecdsa-"):
		return nil, errors.New("this is the public key. The private one is in the file of the same name without .pub")
	}
	key, err := ssh.ParsePrivateKey([]byte(text))
	var locked *ssh.PassphraseMissingError
	if errors.As(err, &locked) {
		if passphrase == "" {
			return nil, errors.New("the SSH private key is protected: enter its passphrase")
		}
		if key, err = ssh.ParsePrivateKeyWithPassphrase([]byte(text), []byte(passphrase)); err != nil {
			return nil, errors.New("the passphrase does not open the SSH private key")
		}
	}
	if err != nil {
		return nil, errors.New("the SSH private key cannot be read: it must be the whole text of an OpenSSH or PEM key file")
	}
	return key, nil
}

// HostKeyError means that the user has to say whether this is the right SSH server. Nothing secret was sent.
type HostKeyError struct {
	Host string `json:"host"` // host:port
	Key  string `json:"key"`  // its type and SHA-256 fingerprint
	// Before is the key it had until now; "" if it is not known yet.
	Before string `json:"before,omitempty"`
}

func (e *HostKeyError) Error() string {
	if e.Before != "" {
		return fmt.Sprintf("the SSH server %s has another key than before (%s, before: %s)", e.Host, e.Key, e.Before)
	}
	return fmt.Sprintf("the SSH server %s is not known yet (%s)", e.Host, e.Key)
}

// DialError is a server that could not be reached from the SSH server.
type DialError struct {
	Via, Address, Reason string
}

func (e *DialError) Error() string {
	return fmt.Sprintf("the SSH server %s cannot connect to %s: %s", e.Via, e.Address, e.Reason)
}

// Prepare checks the Config, fills in what UseCurrentSSH asks for and opens the SSH connection, so that what is
// wrong with it is told apart from what is wrong behind it. It does nothing without a tunnel.
func (c *Config) Prepare(ctx context.Context) error { return shared.prepare(ctx, c) }

// Dial connects to addr, through the SSH server if there is one. Names are then looked up over there.
func (c Config) Dial(ctx context.Context, network, addr string) (net.Conn, error) {
	if !c.Tunneled() {
		return (&net.Dialer{}).DialContext(ctx, network, addr)
	}
	return shared.dial(ctx, c, addr)
}

// KeepHostKeys begins with the keys that were accepted in an earlier run, by host:port, and calls save with all
// of them after each new one.
func KeepHostKeys(known map[string]string, save func(map[string]string)) {
	shared.keepHostKeys(known, save)
}
