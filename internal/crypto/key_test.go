package crypto

import (
	"encoding/base64"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/zalando/go-keyring"
)

type fakeKeyring struct {
	getVal   string
	getErr   error
	setErr   error
	setCalls []string
}

func (f *fakeKeyring) Get(service, user string) (string, error) { return f.getVal, f.getErr }

func (f *fakeKeyring) Set(service, user, value string) error {
	f.setCalls = append(f.setCalls, value)
	return f.setErr
}

// withTestEnv swaps the keyring backend and fallback keyfile dir for the
// duration of fn, then restores them.
func withTestEnv(t *testing.T, fake *fakeKeyring, keyDir string) {
	t.Helper()
	prevBackend := backend
	prevDir := keyFileDirOverride
	backend = fake
	keyFileDirOverride = keyDir
	t.Cleanup(func() {
		backend = prevBackend
		keyFileDirOverride = prevDir
	})
}

func b64Key(b byte) string {
	var k [32]byte
	for i := range k {
		k[i] = b
	}
	return base64.StdEncoding.EncodeToString(k[:])
}

func TestResolveMasterKey_KeyringAvailable(t *testing.T) {
	fake := &fakeKeyring{getVal: b64Key(0x01)}
	withTestEnv(t, fake, t.TempDir())

	key, err := resolveMasterKey()
	if err != nil {
		t.Fatalf("resolveMasterKey: %v", err)
	}
	want := b64Key(0x01)
	if got := base64.StdEncoding.EncodeToString(key[:]); got != want {
		t.Fatalf("key = %s, want %s", got, want)
	}
	if len(fake.setCalls) != 0 {
		t.Fatalf("expected no keyring.Set when Get already succeeded, got %v", fake.setCalls)
	}
}

func TestResolveMasterKey_EntryNotFound_FirstLaunch(t *testing.T) {
	fake := &fakeKeyring{getErr: keyring.ErrNotFound}
	dir := t.TempDir()
	withTestEnv(t, fake, dir)

	key, err := resolveMasterKey()
	if err != nil {
		t.Fatalf("resolveMasterKey: %v", err)
	}
	if len(fake.setCalls) != 1 {
		t.Fatalf("expected exactly one keyring.Set, got %v", fake.setCalls)
	}
	decoded, err := base64.StdEncoding.DecodeString(fake.setCalls[0])
	if err != nil || len(decoded) != 32 {
		t.Fatalf("stored value is not a valid 32-byte key: %v (err=%v)", fake.setCalls[0], err)
	}
	if base64.StdEncoding.EncodeToString(key[:]) != fake.setCalls[0] {
		t.Fatalf("returned key does not match the value persisted to the keyring")
	}
	if _, err := os.Stat(filepath.Join(dir, "master.key")); !os.IsNotExist(err) {
		t.Fatalf("expected no fallback keyfile to be written, stat err = %v", err)
	}
}

func TestResolveMasterKey_KeyringUnavailable_NoFallback_Generates(t *testing.T) {
	unavailable := errors.New("no secret service daemon")
	fake := &fakeKeyring{getErr: unavailable, setErr: unavailable}
	dir := t.TempDir()
	withTestEnv(t, fake, dir)

	key, err := resolveMasterKey()
	if err != nil {
		t.Fatalf("resolveMasterKey: %v", err)
	}
	if key == ([32]byte{}) {
		t.Fatalf("expected a non-zero generated key")
	}
	raw, err := os.ReadFile(filepath.Join(dir, "master.key"))
	if err != nil {
		t.Fatalf("expected fallback keyfile to be written: %v", err)
	}
	decoded, err := base64.StdEncoding.DecodeString(string(raw))
	if err != nil || len(decoded) != 32 {
		t.Fatalf("fallback keyfile does not contain a valid key: %v", err)
	}
}

func TestResolveMasterKey_KeyringUnavailable_ExistingFallback_Used(t *testing.T) {
	dir := t.TempDir()
	want := b64Key(0x02)
	if err := os.WriteFile(filepath.Join(dir, "master.key"), []byte(want), 0o600); err != nil {
		t.Fatalf("seed fallback keyfile: %v", err)
	}
	fake := &fakeKeyring{getErr: errors.New("keyring locked")}
	withTestEnv(t, fake, dir)

	key, err := resolveMasterKey()
	if err != nil {
		t.Fatalf("resolveMasterKey: %v", err)
	}
	if got := base64.StdEncoding.EncodeToString(key[:]); got != want {
		t.Fatalf("key = %s, want %s", got, want)
	}
	// Backend unavailable (not merely "not found"): no promotion should be
	// attempted, and the keyfile should remain in place.
	if len(fake.setCalls) != 0 {
		t.Fatalf("expected no promote attempt when the backend is unavailable, got %v", fake.setCalls)
	}
	if _, err := os.Stat(filepath.Join(dir, "master.key")); err != nil {
		t.Fatalf("expected fallback keyfile to remain: %v", err)
	}
}

func TestResolveMasterKey_EntryNotFound_PromotesExistingFallback(t *testing.T) {
	dir := t.TempDir()
	want := b64Key(0x03)
	keyfilePath := filepath.Join(dir, "master.key")
	if err := os.WriteFile(keyfilePath, []byte(want), 0o600); err != nil {
		t.Fatalf("seed fallback keyfile: %v", err)
	}
	fake := &fakeKeyring{getErr: keyring.ErrNotFound}
	withTestEnv(t, fake, dir)

	key, err := resolveMasterKey()
	if err != nil {
		t.Fatalf("resolveMasterKey: %v", err)
	}
	if got := base64.StdEncoding.EncodeToString(key[:]); got != want {
		t.Fatalf("key = %s, want %s", got, want)
	}
	if len(fake.setCalls) != 1 || fake.setCalls[0] != want {
		t.Fatalf("expected the fallback key to be promoted into the keyring, got %v", fake.setCalls)
	}
	if _, err := os.Stat(keyfilePath); !os.IsNotExist(err) {
		t.Fatalf("expected fallback keyfile to be deleted after promotion, stat err = %v", err)
	}
}

func TestResolveMasterKey_CorruptBase64_FallsBackToRegeneration(t *testing.T) {
	fake := &fakeKeyring{getVal: "not-valid-base64!!!"}
	dir := t.TempDir()
	withTestEnv(t, fake, dir)

	key, err := resolveMasterKey()
	if err != nil {
		t.Fatalf("resolveMasterKey: %v", err)
	}
	if key == ([32]byte{}) {
		t.Fatalf("expected a non-zero regenerated key")
	}
	if len(fake.setCalls) != 1 {
		t.Fatalf("expected the regenerated key to be persisted, got %v", fake.setCalls)
	}
}

func TestResolveMasterKey_WrongLength_FallsBackToRegeneration(t *testing.T) {
	shortKey := base64.StdEncoding.EncodeToString([]byte("too-short"))
	fake := &fakeKeyring{getVal: shortKey}
	dir := t.TempDir()
	withTestEnv(t, fake, dir)

	key, err := resolveMasterKey()
	if err != nil {
		t.Fatalf("resolveMasterKey: %v", err)
	}
	if key == ([32]byte{}) {
		t.Fatalf("expected a non-zero regenerated key")
	}
	if len(fake.setCalls) != 1 {
		t.Fatalf("expected the regenerated key to be persisted, got %v", fake.setCalls)
	}
}

func TestResolveMasterKey_EverythingFails(t *testing.T) {
	fake := &fakeKeyring{getErr: errors.New("keyring locked"), setErr: errors.New("keyring locked")}
	// Point the fallback keyfile at a path that can never be created: a
	// regular file standing in for what should be a directory.
	dir := t.TempDir()
	blocker := filepath.Join(dir, "Bigphant")
	if err := os.WriteFile(blocker, []byte("x"), 0o600); err != nil {
		t.Fatalf("seed blocker file: %v", err)
	}
	withTestEnv(t, fake, blocker)

	if _, err := resolveMasterKey(); err == nil {
		t.Fatalf("expected an error when both the keyring and the fallback keyfile are unusable")
	}
}
