// Package crypto provides AES-256-GCM helpers for encrypting connection
// profile files, the AI config, and the license blob on disk.
//
// The key is a random 256-bit value generated once per OS user account per
// machine, stored in the platform's native secret store (macOS Keychain,
// Windows Credential Manager, Linux Secret Service) via key.go/keyring.go,
// falling back to a 0600 keyfile when no such backend exists (keyfile.go).
// It is never compiled into the binary and never shared across machines —
// see docs/specs/keychain-master-key.md for the full design, including the
// documented limitation that .enc files are not portable between machines.
package crypto

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"errors"
	"io"
)

func gcmWithKey(key [32]byte) (cipher.AEAD, error) {
	block, err := aes.NewCipher(key[:])
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

// Encrypt seals plaintext with AES-256-GCM under the master key and returns
// nonce||ciphertext.
func Encrypt(plaintext []byte) ([]byte, error) {
	key, err := loadMasterKey()
	if err != nil {
		return nil, err
	}
	aead, err := gcmWithKey(key)
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, aead.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return nil, err
	}
	// Seal appends ciphertext to nonce so the nonce is stored alongside it.
	return aead.Seal(nonce, nonce, plaintext, nil), nil
}

// Decrypt reverses Encrypt using the master key, expecting nonce||ciphertext.
func Decrypt(data []byte) ([]byte, error) {
	key, err := loadMasterKey()
	if err != nil {
		return nil, err
	}
	return decryptWithKey(data, key)
}

func decryptWithKey(data []byte, key [32]byte) ([]byte, error) {
	aead, err := gcmWithKey(key)
	if err != nil {
		return nil, err
	}
	ns := aead.NonceSize()
	if len(data) < ns {
		return nil, errors.New("ciphertext too short")
	}
	nonce, ciphertext := data[:ns], data[ns:]
	return aead.Open(nil, nonce, ciphertext, nil)
}

// ErrKeyMismatch means ciphertext that neither the current master key nor the
// legacy static keys can open — the file was written on another machine, or
// this machine's key material changed after the file was encrypted (deleted
// keychain entry, etc). Callers should surface this distinctly rather than
// treating it as "file missing" or silently dropping the entry.
var ErrKeyMismatch = errors.New("crypto: data cannot be decrypted with the master key or any legacy key")

// DecryptMigrating decrypts data with the master key, falling back to the
// legacy static keys used before the per-machine keychain migration (§6).
// migrated reports whether a legacy key was needed; callers should then
// immediately re-encrypt the plaintext with Encrypt and rewrite the file so
// it upgrades to the master key on next use — this is what makes migration
// lazy, idempotent, and crash-safe.
func DecryptMigrating(data []byte) (plain []byte, migrated bool, err error) {
	key, kerr := loadMasterKey()
	return decryptMigratingCore(data, key, kerr)
}

// decryptMigratingCore holds DecryptMigrating's actual logic, parameterized
// over the resolved master key so it can be unit-tested without depending on
// the process-wide sync.Once cache in key.go.
func decryptMigratingCore(data []byte, key [32]byte, keyErr error) (plain []byte, migrated bool, err error) {
	if keyErr == nil {
		if plain, err := decryptWithKey(data, key); err == nil {
			return plain, false, nil
		}
	}

	for _, legacy := range [][32]byte{legacyPocKey, legacyLicenseKey} {
		if plain, err := decryptWithKey(data, legacy); err == nil {
			return plain, true, nil
		}
	}

	if keyErr != nil {
		return nil, false, keyErr
	}
	return nil, false, ErrKeyMismatch
}
