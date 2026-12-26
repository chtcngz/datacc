package keep

import (
	"errors"

	"github.com/zalando/go-keyring"
)

const keyService = "datacc"

// SystemKeys is the key store of the operating system.
type SystemKeys struct{}

func (SystemKeys) Get(id string) (string, error) {
	key, err := keyring.Get(keyService, id)
	if errors.Is(err, keyring.ErrNotFound) {
		return "", ErrNoKey
	}
	return key, err
}

func (SystemKeys) Set(id, key string) error { return keyring.Set(keyService, id, key) }
