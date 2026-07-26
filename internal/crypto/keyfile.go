package crypto

import (
	"encoding/base64"
	"errors"
	"os"
	"path/filepath"
	"strings"
)

// keyFileDirOverride lets tests point the fallback keyfile at a temp
// directory instead of the real per-user config dir.
var keyFileDirOverride string

func keyFileDir() (string, error) {
	if keyFileDirOverride != "" {
		return keyFileDirOverride, nil
	}
	base, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(base, "Bigphant"), nil
}

func keyFilePath() (string, error) {
	dir, err := keyFileDir()
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	return filepath.Join(dir, "master.key"), nil
}

// readKeyFile loads the fallback keyfile written by writeKeyFile (§5).
func readKeyFile() ([32]byte, error) {
	var key [32]byte
	path, err := keyFilePath()
	if err != nil {
		return key, err
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return key, err
	}
	decoded, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(raw)))
	if err != nil {
		return key, err
	}
	if len(decoded) != 32 {
		return key, errors.New("crypto: fallback keyfile has wrong key length")
	}
	copy(key[:], decoded)
	return key, nil
}

// writeKeyFile persists key as base64 with 0600 permissions.
func writeKeyFile(key [32]byte) error {
	path, err := keyFilePath()
	if err != nil {
		return err
	}
	return os.WriteFile(path, []byte(base64.StdEncoding.EncodeToString(key[:])), 0o600)
}

// deleteKeyFile removes the fallback keyfile once its key has been promoted
// into the keyring (§4 step 2). Missing file is not an error.
func deleteKeyFile() error {
	path, err := keyFilePath()
	if err != nil {
		return err
	}
	err = os.Remove(path)
	if os.IsNotExist(err) {
		return nil
	}
	return err
}
