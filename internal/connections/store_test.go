package connections

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"bigphant/internal/crypto"
)

func init() {
	// Deterministic key for this test binary — never touches the real OS
	// keychain (see crypto.SetTestMasterKey's doc comment).
	crypto.SetTestMasterKey([32]byte{
		0xaa, 0xbb, 0xcc, 0xdd, 0x01, 0x02, 0x03, 0x04,
		0xaa, 0xbb, 0xcc, 0xdd, 0x01, 0x02, 0x03, 0x04,
		0xaa, 0xbb, 0xcc, 0xdd, 0x01, 0x02, 0x03, 0x04,
		0xaa, 0xbb, 0xcc, 0xdd, 0x01, 0x02, 0x03, 0x04,
	})
}

// legacyEncrypt writes ciphertext under the retired static pre-keychain-migration
// key, standing in for a connection file saved before this machine ever had a
// master key.
func legacyEncrypt(t *testing.T, plaintext []byte) []byte {
	t.Helper()
	// legacyPocKey is unexported; reproduce it in-package via the same bytes
	// documented in internal/crypto/legacy.go so this test doesn't need an
	// export just for itself.
	legacyPocKeyBytes := [32]byte{
		0x42, 0x69, 0x67, 0x70, 0x68, 0x61, 0x6e, 0x74,
		0x2d, 0x70, 0x6f, 0x63, 0x2d, 0x73, 0x74, 0x61,
		0x74, 0x69, 0x63, 0x2d, 0x6b, 0x65, 0x79, 0x2d,
		0x76, 0x30, 0x31, 0x2d, 0x61, 0x65, 0x73, 0x32,
	}
	crypto.SetTestMasterKey(legacyPocKeyBytes)
	ct, err := crypto.Encrypt(plaintext)
	if err != nil {
		t.Fatalf("legacyEncrypt: %v", err)
	}
	// Restore the real test master key so the rest of the test exercises the
	// migration path (current key differs from the one the file was written
	// under).
	crypto.SetTestMasterKey([32]byte{
		0xaa, 0xbb, 0xcc, 0xdd, 0x01, 0x02, 0x03, 0x04,
		0xaa, 0xbb, 0xcc, 0xdd, 0x01, 0x02, 0x03, 0x04,
		0xaa, 0xbb, 0xcc, 0xdd, 0x01, 0x02, 0x03, 0x04,
		0xaa, 0xbb, 0xcc, 0xdd, 0x01, 0x02, 0x03, 0x04,
	})
	return ct
}

func TestStore_Get_MigratesLegacyEncryptedConnection(t *testing.T) {
	dir := t.TempDir()
	s := &Store{dir: dir}

	c := Connection{ID: "legacy-conn", Name: "Legacy", Driver: "postgres", Host: "db.example.com", Port: 5432}
	plain, err := json.Marshal(c)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	legacyCT := legacyEncrypt(t, plain)
	path := filepath.Join(dir, c.ID+".enc")
	if err := os.WriteFile(path, legacyCT, 0o600); err != nil {
		t.Fatalf("write legacy file: %v", err)
	}

	got, err := s.Get(c.ID)
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	if got.Name != "Legacy" || got.Host != "db.example.com" {
		t.Fatalf("got %+v, want fields to match the legacy-encrypted connection", got)
	}

	// The file on disk must now be master-keyed: decrypting it with the
	// legacy key alone (no migration fallback) must fail.
	rewritten, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read rewritten file: %v", err)
	}
	if string(rewritten) == string(legacyCT) {
		t.Fatalf("expected Get to rewrite the file under the master key, but it is unchanged")
	}

	plainAgain, err := crypto.Decrypt(rewritten)
	if err != nil {
		t.Fatalf("expected the rewritten file to decrypt directly with the master key: %v", err)
	}
	var roundTripped Connection
	if err := json.Unmarshal(plainAgain, &roundTripped); err != nil {
		t.Fatalf("unmarshal round-tripped connection: %v", err)
	}
	if roundTripped.Name != "Legacy" {
		t.Fatalf("round-tripped connection = %+v, want Name=Legacy", roundTripped)
	}
}

func TestStore_List_SurfacesUndecryptableConnection(t *testing.T) {
	dir := t.TempDir()
	s := &Store{dir: dir}

	// A connection encrypted under a key this store can neither use directly
	// nor recognize as a legacy key — simulating "keychain entry deleted" or
	// "file copied from another machine".
	foreignKey := [32]byte{9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9}
	crypto.SetTestMasterKey(foreignKey)
	ct, err := crypto.Encrypt([]byte(`{"id":"broken","name":"Broken"}`))
	if err != nil {
		t.Fatalf("encrypt with foreign key: %v", err)
	}
	// Restore this test binary's key so List() below can't decrypt it either.
	crypto.SetTestMasterKey([32]byte{
		0xaa, 0xbb, 0xcc, 0xdd, 0x01, 0x02, 0x03, 0x04,
		0xaa, 0xbb, 0xcc, 0xdd, 0x01, 0x02, 0x03, 0x04,
		0xaa, 0xbb, 0xcc, 0xdd, 0x01, 0x02, 0x03, 0x04,
		0xaa, 0xbb, 0xcc, 0xdd, 0x01, 0x02, 0x03, 0x04,
	})
	if err := os.WriteFile(filepath.Join(dir, "broken.enc"), ct, 0o600); err != nil {
		t.Fatalf("write broken file: %v", err)
	}

	metas, err := s.List()
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(metas) != 1 {
		t.Fatalf("expected the broken connection to still appear in the list, got %d entries", len(metas))
	}
	if metas[0].ID != "broken" || metas[0].DecryptError == "" {
		t.Fatalf("expected a DecryptError on the broken entry, got %+v", metas[0])
	}
}
