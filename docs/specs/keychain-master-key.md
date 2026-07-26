# Per-user master key in the OS keychain (with install-time fallback)

**Status:** spec — not yet implemented. Replaces the static, binary-compiled AES keys
(`internal/crypto/aes.go` `pocKey`, `internal/license/blob.go` `licenseKey`) with a
single random master key generated **once per OS user account per machine** and stored
in the platform's native secret store. This is the pre-launch hardening pass the code
comments have called "the Keychain migration" since the PoC.

## 1. Goal

Today anyone who obtains the Bigphant binary can decrypt every user's local secrets,
because the AES-256-GCM keys are constants compiled into the binary. Three assets are
affected:

| File | Encrypted by | Contents |
|---|---|---|
| `connections/<uuid>.enc` | `internal/crypto` (`pocKey`) | DB password, SSH password/private key/passphrase, AI RO-user credentials |
| `ai.enc` | `internal/crypto` (`pocKey`) | OpenRouter API key |
| `license.enc` | `internal/license/blob.go` (`licenseKey`) | Signed license JWT |

After this change, all three are encrypted under **one** 32-byte master key that:

- is generated with `crypto/rand` on first launch (256 bits of entropy — no KDF/Argon2
  involved, there is no low-entropy input to stretch);
- is unique per OS user account per machine;
- lives in the OS-native secret store (macOS Keychain, Windows Credential Manager,
  Linux Secret Service), never inside the binary and never in a world-readable file;
- falls back to a `0600` keyfile when no secret-store backend exists (headless Linux),
  mirroring the `device_fallback.id` pattern in `internal/license/device.go`.

The on-disk `.enc` format (nonce-prepended AES-256-GCM) is **unchanged** — only the key
source changes.

## 2. Scope

**In scope**

- New key manager in `internal/crypto` (key provisioning, keyring access, fallback file).
- Consolidation: `internal/license/blob.go` drops its private `encrypt`/`decrypt` and
  `licenseKey`, and uses `internal/crypto` like everyone else.
- One-time, idempotent migration of existing `.enc` files from the legacy static keys
  to the master key.
- Clear failure behavior when the key exists but no longer decrypts the files
  (keychain entry deleted, files copied from another machine).

**Out of scope (explicit decisions, not oversights)**

- **No cross-machine export/import.** The static key accidentally made `.enc` files
  portable between machines; the per-machine key deliberately breaks that. The user
  chose to ship the hardening without a portability feature and document the
  limitation. Do not build passphrase export/import or raw-key transfer here.
- **No master password / passphrase-derived key.** PRD §4 keeps master password out of
  scope. (If a human-supplied secret ever enters this design — e.g. a future
  passphrase-protected export — Argon2id is the KDF to use *there*; it has no role in
  generating the random master key.)
- **No re-keying / key-rotation UI.**

## 3. Dependency and platform backends

Use **`github.com/zalando/go-keyring`** — pure Go, no cgo on any of the three targets,
which matters because `scripts/build.sh` cross-compiles the Windows `.exe` from macOS
without a C toolchain (same reason the SQLite driver is `modernc.org/sqlite`).

| OS | Backend | Mechanism | Protection boundary |
|---|---|---|---|
| macOS | login Keychain via `/usr/bin/security` CLI | item unlocked with the user session | OS user account (not app-identity-bound — we ship unsigned, so signature-tied ACLs aren't available anyway) |
| Windows | Credential Manager (`wincred`) | DPAPI, keyed to the Windows user | OS user account |
| Linux (desktop) | Secret Service D-Bus API | gnome-keyring / KWallet daemon | OS user session |
| Linux (headless / no daemon) | **fallback keyfile** (§5) | filesystem permissions | `0600` + `0700` parent dir |

Keyring coordinates:

- **service:** `Bigphant`
- **account/user:** `master-key`
- **value:** the 32-byte key, **base64-encoded** (keyring values are strings; base64
  keeps every backend happy).

## 4. Key resolution algorithm (runs once per process)

`internal/crypto` gains a `sync.Once`-guarded loader; `Encrypt`/`Decrypt` keep their
current signatures and call it lazily (first error is sticky and returned by both).

```
loadMasterKey():
  1. keyring.Get("Bigphant", "master-key")
       ok  → decode base64, length must be 32 → use it. DONE.
  2. keyring unavailable OR entry not found:
       read fallback keyfile (§5)
       ok  → use it.
             If step 1 failed only because the entry was *not found* (backend works),
             promote: keyring.Set(key); on success, delete the keyfile.  DONE.
  3. neither source has a key → first launch on this machine:
       key = 32 bytes from crypto/rand
       try keyring.Set("Bigphant", "master-key", base64(key))
         ok  → DONE.
       keyring unavailable → write fallback keyfile 0600 → DONE.
  4. everything failed (keychain denied AND keyfile unwritable):
       return error → app shows a native error dialog and exits.
       Bigphant must not silently run with an ephemeral or hardcoded key.
```

The promote step in (2) covers the machine whose keyring daemon appears *after* first
launch (e.g. headless install later gets a desktop session): the key follows into the
keyring instead of a second key being generated, which would have made the existing
`.enc` files undecryptable.

Concurrency: Bigphant is a single-instance desktop app; a race between two first
launches is not worth locking for. If it ever happens, the loser's key overwrites in
the keyring and the winner's files fail GCM auth — handled by the same error path as §7.

## 5. Fallback keyfile

- **Path:** `<UserConfigDir>/Bigphant/master.key` (same base dir as `settings.json`,
  `license.enc`, `ai.enc` — resolved via `os.UserConfigDir()` like the existing stores).
- **Contents:** base64 of the 32-byte key, single line, trailing newline tolerated
  (`strings.TrimSpace` on read, matching `loadOrCreateFallback` in
  `internal/license/device.go`).
- **Permissions:** file `0o600`, parent dir already `0o700`.
- **Lifecycle:** one per machine per OS user, created once, never rotated — identical
  lifecycle to the keychain-stored variant. Deleted only by the promote step in §4(2).

Honest framing for the docs: the fallback protects against *other users* on the same
machine and against the binary-extraction attack we're fixing; it does **not** protect
against malware running as the same user. That is the same boundary the Secret Service
backend gives an unlocked session, so it is an acceptable floor, not a regression.

## 6. Migration from the static keys

Legacy keys move to `internal/crypto/legacy.go` as unexported constants used **only**
by the migration path (`legacyPocKey`, `legacyLicenseKey`), with a comment forbidding
new callers.

Strategy: **lazy, per-file, idempotent — no marker file, no version flag.**

On any `Decrypt` failure with the master key, retry with the legacy keys
(`legacyPocKey` first, then `legacyLicenseKey`); on success, return the plaintext *and*
signal the caller (or handle inside the store) to immediately re-encrypt and rewrite
the file under the master key. Concretely:

- `internal/crypto` exports `DecryptMigrating(data []byte) (plain []byte, migrated bool, err error)`.
- `connections.Store.Get`, `ai` config load, and `license.Store.Load` call it; when
  `migrated == true` they re-`save` with the (already master-keyed) `Encrypt` before
  returning. `connections.Store.List` therefore migrates every profile on the first
  listing after upgrade — i.e. effectively at first launch.

Why lazy instead of an eager startup sweep: it is idempotent by construction, needs no
"migration completed" state, survives a crash mid-migration (each file is independently
either old-key or new-key), and reuses the stores' existing save paths.

`license/blob.go` after this change: `encrypt`/`decrypt`/`licenseKey` deleted,
`Load`/`Save` call `crypto.DecryptMigrating`/`crypto.Encrypt`.

## 7. Failure modes and UX

| Situation | Behavior |
|---|---|
| Keychain prompt denied / keyring locked | Key load error → native dialog ("Bigphant can't access the system keychain…") → quit. No degraded mode. |
| Keyring entry deleted after files were encrypted | Master key regenerates (§4 step 3), old files fail GCM auth. Every store must surface a **distinct** error ("saved connection can't be decrypted — the encryption key for this machine has changed") instead of the current silent skip in `connections.Store.List`, which would make connections vanish with no explanation. Frontend shows the message with the affected file names; user re-creates connections / re-pastes API key / re-activates license. |
| `.enc` files copied from another machine | Same GCM-auth failure, same message. This is the documented "no cross-machine migration" limitation. |
| Downgrade to a pre-migration build | Old build's static key can't read re-encrypted files → connections appear unreadable. Accept and note in release notes; don't engineer around it. |

The "key changed" detection is simply: master key loaded fine, legacy keys also fail →
GCM auth error is *not* a migration case → raise the distinct error.

## 8. Code layout

```
internal/crypto/
  aes.go        # Encrypt/Decrypt/DecryptMigrating — key comes from keyManager, pocKey deleted
  key.go        # loadMasterKey(), sync.Once, resolution algorithm (§4)
  keyring.go    # thin wrapper over zalando/go-keyring (service/account consts)
  keyfile.go    # fallback read/write (§5)
  legacy.go     # legacyPocKey, legacyLicenseKey — migration only
```

No build-tag files needed: `go-keyring` handles platform dispatch internally. The
package doc comment in `aes.go` (the "KNOWN POC WEAKNESS" block) is rewritten to
describe the new model and its actual boundary (per-OS-user, per-machine, no
portability). The matching CLAUDE.md "static-AES-key weakness" language is updated in
the separate CLAUDE.md review pass, not here.

## 9. Testing

- Unit-test the resolution algorithm with a mocked keyring interface (available /
  unavailable / entry-missing / corrupt-base64 / wrong-length) and a temp-dir keyfile —
  cover all four branches of §4 including promote.
- Unit-test `DecryptMigrating`: master-key ciphertext, legacy-poc ciphertext,
  legacy-license ciphertext, garbage → (plain,false) / (plain,true) ×2 / error.
- Migration round-trip: write a connection file with the legacy key, `Store.Get` it,
  assert plaintext correct **and** the file on disk is now master-keyed.
- Manual per-OS pass: macOS (item visible in Keychain Access under service
  "Bigphant"), Windows (Credential Manager entry), Ubuntu desktop (seahorse /
  secret-tool lookup), Ubuntu headless container (keyfile created `0600`, promote path
  by then starting a dbus session).

## 10. Acceptance criteria

1. No AES key material remains reachable from the shipped binary except the legacy
   constants in `legacy.go`, which can decrypt only files that a migration immediately
   rewrites.
2. Fresh install: first launch creates exactly one keyring entry (or one `master.key`
   keyfile when no backend exists) and the app works normally.
3. Upgrade install: existing connections, AI key, and license all load without user
   action, and after first use their files are re-encrypted under the master key
   (verifiable: legacy-key decryption of the files now fails).
4. Copying `~/Library/Application Support/Bigphant` to another machine yields the
   distinct "encryption key for this machine has changed" error, not a crash and not
   silently empty lists.
5. `go build ./...` still cross-compiles the Windows target from macOS with
   `CGO_ENABLED=0` (guards the pure-Go requirement).
6. Killing the app mid-migration corrupts nothing: every file is independently
   readable by `DecryptMigrating` on next launch.
