package crypto

import (
	"errors"
	"testing"
)

func testKey(b byte) [32]byte {
	var k [32]byte
	for i := range k {
		k[i] = b
	}
	return k
}

func encryptWithKeyForTest(key [32]byte, plaintext []byte) ([]byte, error) {
	aead, err := gcmWithKey(key)
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, aead.NonceSize())
	return aead.Seal(nonce, nonce, plaintext, nil), nil
}

func TestDecryptMigrating_MasterKeyCiphertext(t *testing.T) {
	key := testKey(0x10)
	ct, err := encryptWithKeyForTest(key, []byte("hello"))
	if err != nil {
		t.Fatalf("encrypt: %v", err)
	}

	plain, migrated, err := decryptMigratingCore(ct, key, nil)
	if err != nil {
		t.Fatalf("decryptMigratingCore: %v", err)
	}
	if migrated {
		t.Fatalf("expected migrated=false for master-key ciphertext")
	}
	if string(plain) != "hello" {
		t.Fatalf("plain = %q, want %q", plain, "hello")
	}
}

func TestDecryptMigrating_LegacyPocCiphertext(t *testing.T) {
	ct, err := encryptWithKeyForTest(legacyPocKey, []byte("legacy-conn"))
	if err != nil {
		t.Fatalf("encrypt: %v", err)
	}

	plain, migrated, err := decryptMigratingCore(ct, testKey(0x10), nil)
	if err != nil {
		t.Fatalf("decryptMigratingCore: %v", err)
	}
	if !migrated {
		t.Fatalf("expected migrated=true for legacy-poc ciphertext")
	}
	if string(plain) != "legacy-conn" {
		t.Fatalf("plain = %q, want %q", plain, "legacy-conn")
	}
}

func TestDecryptMigrating_LegacyLicenseCiphertext(t *testing.T) {
	ct, err := encryptWithKeyForTest(legacyLicenseKey, []byte("legacy-license"))
	if err != nil {
		t.Fatalf("encrypt: %v", err)
	}

	plain, migrated, err := decryptMigratingCore(ct, testKey(0x10), nil)
	if err != nil {
		t.Fatalf("decryptMigratingCore: %v", err)
	}
	if !migrated {
		t.Fatalf("expected migrated=true for legacy-license ciphertext")
	}
	if string(plain) != "legacy-license" {
		t.Fatalf("plain = %q, want %q", plain, "legacy-license")
	}
}

func TestDecryptMigrating_Garbage(t *testing.T) {
	_, migrated, err := decryptMigratingCore([]byte("not-a-valid-ciphertext-at-all"), testKey(0x10), nil)
	if !errors.Is(err, ErrKeyMismatch) {
		t.Fatalf("expected ErrKeyMismatch for garbage ciphertext, got %v", err)
	}
	if migrated {
		t.Fatalf("expected migrated=false on failure")
	}
}

func TestDecryptMigrating_MasterKeyLoadFailed_PropagatesKeyErr(t *testing.T) {
	loadErr := errors.New("keychain denied")
	_, migrated, err := decryptMigratingCore([]byte("irrelevant"), [32]byte{}, loadErr)
	if !errors.Is(err, loadErr) {
		t.Fatalf("expected the master key load error to propagate, got %v", err)
	}
	if migrated {
		t.Fatalf("expected migrated=false on failure")
	}
}
