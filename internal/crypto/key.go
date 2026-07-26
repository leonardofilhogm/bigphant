package crypto

import (
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"sync"
)

var (
	keyOnce   sync.Once
	masterKey [32]byte
	keyErr    error
)

// EnsureMasterKey resolves (generating and persisting it on first launch, if
// needed) the per-machine master key. Resolution runs at most once per
// process; call this explicitly at startup, before any window-dependent UI
// needs the key, so a fatal failure (§4 step 4) can be shown as a dialog
// instead of surfacing deep inside some unrelated store call.
func EnsureMasterKey() error {
	_, err := loadMasterKey()
	return err
}

// loadMasterKey returns the cached master key, resolving it on first call.
// The first error is sticky: once resolution has failed, every subsequent
// Encrypt/Decrypt call fails the same way rather than silently retrying with
// an ephemeral key.
func loadMasterKey() ([32]byte, error) {
	keyOnce.Do(func() {
		masterKey, keyErr = resolveMasterKey()
	})
	return masterKey, keyErr
}

// SetTestMasterKey pins the master key for the rest of the process, bypassing
// keyring/keyfile resolution entirely. It exists so tests in other packages
// (connections, ai, license) can exercise Encrypt/Decrypt/DecryptMigrating
// deterministically without touching the developer's real OS keychain.
// Production code must never call this.
func SetTestMasterKey(key [32]byte) {
	keyOnce.Do(func() {})
	masterKey = key
	keyErr = nil
}

// resolveMasterKey implements the algorithm in docs/specs/keychain-master-key.md §4.
func resolveMasterKey() ([32]byte, error) {
	var key [32]byte

	val, kerr := keyringGet()
	if kerr == nil {
		decoded, derr := base64.StdEncoding.DecodeString(val)
		if derr == nil && len(decoded) == 32 {
			copy(key[:], decoded)
			return key, nil
		}
		// Entry exists but isn't a valid key: treat like "not usable" and fall
		// through to the fallback/regeneration path below.
		kerr = errors.New("crypto: keyring entry is not a valid 32-byte key")
	}

	notFound := keyringEntryNotFound(kerr)

	if fileKey, ferr := readKeyFile(); ferr == nil {
		if notFound {
			// The backend works but had no entry yet (e.g. headless install
			// that later gained a desktop session): promote the keyfile's key
			// into the keyring instead of leaving two keys around.
			if serr := keyringSet(base64.StdEncoding.EncodeToString(fileKey[:])); serr == nil {
				_ = deleteKeyFile()
			}
		}
		return fileKey, nil
	}

	// Neither source has a key: first launch on this machine.
	if _, err := rand.Read(key[:]); err != nil {
		return [32]byte{}, fmt.Errorf("crypto: generating master key: %w", err)
	}
	if serr := keyringSet(base64.StdEncoding.EncodeToString(key[:])); serr == nil {
		return key, nil
	}
	if werr := writeKeyFile(key); werr == nil {
		return key, nil
	}
	return [32]byte{}, errors.New("bigphant: could not store the encryption key in the system keychain or a local keyfile")
}
