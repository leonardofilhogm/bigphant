package crypto

import (
	"errors"

	"github.com/zalando/go-keyring"
)

const (
	keyringService = "Bigphant"
	keyringAccount = "master-key"
)

// keyringBackend abstracts the OS secret store so the resolution algorithm in
// key.go can be unit-tested against a fake instead of a real macOS
// Keychain/Credential Manager/Secret Service.
type keyringBackend interface {
	Get(service, user string) (string, error)
	Set(service, user, value string) error
}

type osKeyring struct{}

func (osKeyring) Get(service, user string) (string, error) { return keyring.Get(service, user) }
func (osKeyring) Set(service, user, value string) error    { return keyring.Set(service, user, value) }

// backend is swapped out in tests.
var backend keyringBackend = osKeyring{}

func keyringGet() (string, error) {
	return backend.Get(keyringService, keyringAccount)
}

func keyringSet(value string) error {
	return backend.Set(keyringService, keyringAccount, value)
}

// keyringEntryNotFound reports whether err means the backend works but has no
// stored entry yet, as opposed to the backend itself being unavailable
// (locked session, no Secret Service daemon, denied prompt, etc).
func keyringEntryNotFound(err error) bool {
	return err != nil && errors.Is(err, keyring.ErrNotFound)
}
