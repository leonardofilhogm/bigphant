# Bigphant License API — Production Build (developer handoff)

**Audience:** the backend developer building the real license service that replaces the
mock (`tools/mock-license-api`) and the n8n webhooks (`docs/specs/n8n-license-api.md`).

**Goal:** a paid **Pro** plan with **2 device seats per license**, a **checkout/payment
page**, and a **customer web portal** where the user can **release a seat** from a device.
The free plan stays free.

> ⚠️ **The desktop app is the fixed contract, not this API.** The macOS client
> (`internal/license/client.go`) is already shipped and calls specific paths with specific
> JSON shapes and reads a specific signed JWT. **You must match these exactly** — request
> fields, response envelope, error codes, and JWT claims. Anything you add (Stripe, portal,
> DB schema) is free to design, but the wire contract below is frozen. Do not rename fields.

---

## 0. TL;DR / build order

1. **Keypair** — generate a fresh Ed25519 keypair. Private key lives only on the server.
   Give the base64 **public** key to the app team for `internal/license/config.go`.
2. **Persistence** — 3 tables: `licenses`, `devices`, `activations` (§4).
3. **5 endpoints** — `activate`, `validate`, `revoke`, `devices`, `register` (§3).
   These match the mock 1:1 so the existing app + mock stay reusable.
4. **JWT** — every `activate`/`validate` success returns a signed EdDSA JWT with the
   claims in §5. The app trusts the JWT, not your HTTP status.
5. **Payments** — Stripe (or equivalent) checkout → webhook flips a license to `pro`
   and sets its subscription expiry (§6).
6. **Web portal** — login by license key/email, list devices, **release seat** button
   (calls the same `revoke` logic) (§7).

---

## 1. How the desktop app talks to you

Base URL is compiled into the app as `APIBase` (`internal/license/config.go`), currently
`https://automate.trato.site/webhook`. Point it at your service (the app team sets this via
`-ldflags -X bigphant/internal/license.APIBase=https://api.bigphant.app`).

The app POSTs JSON to `APIBase + <path>`. **Success/failure is carried by the HTTP status
code, not a body field** — there is no `ok` flag:

```jsonc
// success — any 2xx
{ "data": { /* endpoint-specific */ } }
// failure — any non-2xx
{ "error": { "code": "InvalidKey", "message": "human text" } }
```

**Status codes the client actually branches on** (`internal/license/client.go`, `post()`):
- **2xx** → success; body's `data` is parsed for that endpoint.
- **≥ 500** → always mapped to `error.code = "ServerError"` regardless of body (app enters
  offline grace, does not revoke). A raw error body/HTML page is fine here — the client
  doesn't try to parse it.
- **409** with `error.code == "DeviceLimitReached"` → app reads `data.devices` (present
  *alongside* `error` in the same response) and shows the "release a seat" picker.
- **Any other non-2xx** → app reads `error.code`/`error.message` from the body. The
  specific 4xx number doesn't change client behavior (only `error.code` does), but use
  correct, conventional codes anyway — see the table below.

### Error codes the app understands

| `error.code` | Suggested HTTP status | Where the app reacts | App behavior |
| --- | --- | --- | --- |
| `InvalidKey` | 404 | activate | shows "unknown/invalid key" |
| `DeviceLimitReached` | **409** (required) | activate | shows device picker from `data.devices` so user can release a seat |
| `Revoked` | 403 | validate | wipes local license, state → `revoked` (hard lock) |
| `Expired` | 402 | validate | state → `read_only` (app usable read-only, upsell to renew) |
| `ServerError` | **≥500** (required) | any | transient; app keeps working in offline grace |
| `NetworkError` | (client-generated, no HTTP response) | any | transient; offline grace |
| (bad input, e.g. missing email) | 400 | register | surfaces `message` as-is |

Any other/unknown `error.code` surfaces its `message` to the user without changing state.
`tools/mock-license-api/main.go` (`writeJSON`/`writeError`) is the reference implementation
of this envelope — copy its status-code choices.

---

## 2. Device identity (the "serial unique id per device")

The app already computes a stable per-device id and sends it as `device_id`
(`internal/license/device.go`):

- On macOS it hashes the hardware `IOPlatformUUID` + OS + user with SHA-256 →
  a 64-char hex string. Falls back to a persisted random UUID if the hardware id is
  unavailable.
- It is **opaque and stable per machine**. Treat it as the seat key: **one `device_id` =
  one seat**. Do **not** try to parse or re-derive it server-side — just store it.

On `activate` the app also sends `device_meta` (display info for the portal/picker):

```jsonc
"device_meta": {
  "name": "Leonardo-MBP",   // hostname
  "platform": "darwin",
  "arch": "arm64",
  "app_version": "0.4.2",
  "fingerprint_kind": "hardware"  // or "fallback"
}
```

**Seat rule you implement:** a **Pro** license allows **2 active devices**. Re-activating
an *already-active* `device_id` must **not** consume a second seat — return a fresh token
(idempotent). Free licenses also allow 2 (`max_devices: 2`) but have no paid features.

---

## 3. Endpoints (frozen contract)

All are `POST`, `Content-Type: application/json`. Paths below are appended to `APIBase`.
Keys are compared **case-insensitively, trimmed** (the mock uppercases them).

### 3.1 `POST /v1/bigphant/activate`

Bind a device to a license and issue a token.

**Request**
```jsonc
{ "key": "BP-PRO-...", "device_id": "<64hex>", "device_meta": { ...see §2 } }
```

**Logic**
1. Look up license by `key`. Unknown → **HTTP 404**, `error.code = "InvalidKey"`.
2. If this `device_id` is already an **active** device on this license → issue token, return.
   (idempotent, no new seat.)
3. Count active devices. If `>= max_devices` → **HTTP 409** with:
   ```jsonc
   { "error": { "code": "DeviceLimitReached", "message": "device limit reached" },
     "data": { "devices": [ { "device_id": "...", "name": "...", "platform": "...", "last_seen_at": 1751400000 }, ... ] } }
   ```
4. Otherwise insert the device (active), then issue token.

**Success** — HTTP 200
```jsonc
{ "data": { "token": "<signed JWT>", "devices": [ ...optional... ] } }
```
The app only requires `data.token`.

### 3.2 `POST /v1/bigphant/validate`

Periodic re-check (app calls on launch and daily). Re-issue a fresh token so `exp` and
`last_validated_at` advance.

**Request**
```jsonc
{ "token": "<current JWT>", "device_id": "<64hex>" }
```

**This endpoint is the authority — not the cached token.** It must re-check *live* state
on every call (query your DB / Stripe), never blindly re-sign the incoming token. This is
the mechanism that stops a canceled/refunded user from coasting on a still-valid JWT.

**Logic**
- Decode the token to find its `license_key` (verify its signature — you signed it).
- **Re-read the license's current status from your DB** (do not trust the token's claims):
  - License revoked/refunded/deleted → **HTTP 403**, `error.code = "Revoked"` (hard kill on
    the client).
  - Pro subscription lapsed (canceled/past-due and dunning over) → **HTTP 402**,
    `error.code = "Expired"` (client goes read-only, prompts renewal → checkout).
  - `device_id` no longer an active seat (released from the portal, §3.3) → **HTTP 403**,
    `error.code = "Revoked"` so that machine unbinds on its next check. **(required, not
    optional — this is how a released seat is actually reclaimed.)**
- Otherwise re-sign a **fresh** token (advancing `exp`, `last_validated_at`, and the
  lifecycle claims) and return HTTP 200:
  ```jsonc
  {
    "data": {
      "token": "<fresh JWT>",
      "support_paywall_stage": "imminent_expiration",  // see below, or null
      "support_ends_at": 1782936000                    // unix seconds, or null
    }
  }
  ```

Update the device's `last_seen_at = now` on every successful validate. See §5.3 for why
the client is *forced* through this endpoint and can't live on the cached token.

**`support_paywall_stage` / `support_ends_at`** are additive fields in the `validate`
response `data` (not JWT claims — the app reads them straight off the HTTP body each call,
so they never persist across an offline restart, unlike `exp`). They drive a renewal nudge
for the updates/support window, which is a **separate concept from the subscription
lifecycle** in §5.2 (`subscription_status`/`exp`/`Expired`): a device can be mid-`stage`
here while still fully `active` on the subscription side. `support_ends_at` is the raw unix
timestamp (or `null`); the API computes `support_paywall_stage` from `now` vs.
`support_ends_at`:

| `support_paywall_stage` | window relative to `support_ends_at` |
| --- | --- |
| `null` | `null`/unset entirely, **or** > 30 days remaining, **or** 11-19 days remaining (deliberate gap — no nudge) |
| `pre_expiration` | 20-30 days before |
| `imminent_expiration` | 0-10 days before |
| `post_expiration` | 1-10 days after |
| `expired` | > 10 days after |

The client-side handling lives in `internal/license/client.go` (`SupportPaywallStage`,
`ValidateResult`) → `internal/license/service.go` (`Service.supportPaywallStage`/
`supportEndsAt`, threaded into `Info`) → the frontend's `SupportPaywallBadge` component,
which shows an escalating top-bar badge for anything other than `null`/`""`.

### 3.3 `POST /v1/bigphant/revoke`  (this is "release a seat")

Free a seat. Used by the app's own "sign out this device" **and** the web portal's
"release" button — same handler.

**Request**
```jsonc
{ "licenseKey": "BP-...", "deviceId": "<seat to free>" }
```
No separate "target" field — `deviceId` is whichever device's seat is being freed, whether
that's the caller itself (self sign-out) or another device (portal/device-picker release).
The API rejects unknown properties, so do not add a `targetDeviceId` field.

**Logic:** mark the matching `(license, deviceId)` device inactive (or delete the
row). Idempotent — freeing an already-free seat is still a 200.

**Success:** HTTP 200, `{ "data": null }`

### 3.4 `POST /v1/bigphant/devices`

List active devices for a license (portal + app device manager).

**Request:** `{ "key": "BP-..." }`
**Success:** HTTP 200
```jsonc
{ "data": [ { "device_id": "...", "name": "...", "platform": "...", "last_seen_at": 1751400000 } ] }
```
`data` is a **bare array** here (not wrapped in `{devices:...}`) — match this exactly.

### 3.5 `POST /v1/bigphant/register`  (free-key request)

Free onboarding: user submits email, gets a Free key (email it, or return it in `message`
for dev). Keep it a light stub for launch if free keys are issued another way. Missing/bad
email → **HTTP 400**, `error.code = "InvalidKey"`.

**Request:** `{ "email": "user@x.com" }`
**Success:** HTTP 200, `{ "data": { "message": "check your email" } }`

---

## 4. Persistence (suggested schema — your call)

```sql
-- one row per purchased/issued license
licenses (
  license_key      text primary key,      -- "BP-PRO-XXXXX-XXXXX-XXXXX-XXXXX"
  plan             text not null,          -- 'free' | 'pro'
  email            text not null,
  max_devices      int  not null default 2,
  status           text not null default 'active', -- 'active' | 'revoked'
  stripe_customer  text,                   -- link to payments
  stripe_sub       text,
  expires_at       timestamptz,            -- pro subscription end; null/far-future for free
  created_at       timestamptz default now()
)

-- one row per active seat (device_id is the "serial unique id")
devices (
  license_key   text references licenses,
  device_id     text not null,            -- opaque 64-hex from the app
  name          text,
  platform      text,
  arch          text,
  app_version   text,
  active        bool not null default true,
  last_seen_at  timestamptz default now(),
  activated_at  timestamptz default now(),
  primary key (license_key, device_id)
)

-- optional audit trail
activations (id, license_key, device_id, action, at)  -- action: activate|validate|revoke
```

**Seat enforcement = `count(devices where license_key=? and active) < max_devices`.**

---

## 5. The JWT (what actually gates features)

The app **ignores your HTTP body's plan/features** and reads everything from the signed
token (`internal/license/blob.go`). Sign with **EdDSA (Ed25519)**. Header
`{"alg":"EdDSA","typ":"JWT"}`. Claims:

```jsonc
{
  "sub": "lic_pro",
  "plan": "pro",                        // 'free' | 'pro'  → drives feature matrix
  "email": "user@x.com",
  "device_id": "<the activating device>",
  "issued_at": 1751400000,
  "iat": 1751400000,
  "exp": 1782936000,                    // Pro: +1yr (or sub end). Free: +10yr (far future)
  "features": {                         // must match the matrix below exactly
    "max_connections": -1,              // pro: -1 (unlimited). free: 2
    "export": true, "backup": true, "modify_schema": true, "ai": true   // free: all false
  },
  "max_devices": 2,
  "last_validated_at": 1751400000,
  "license_key": "BP-PRO-...",          // validate reads this back to re-issue

  // ---- subscription-lifecycle hints (NEW, see §5.2) ----
  "subscription_status": "active",      // 'active' | 'canceling' | 'past_due' | 'expired'
  "renews_at": 1782936000,              // next billing date (usually == exp for Pro)
  "renewal_url": "https://bigphant.app/account"  // where the app sends the user to renew
}
```

> `subscription_status`, `renews_at`, `renewal_url` are **additive** claims. Older app
> builds ignore unknown claims safely; the near-expiry banner needs the small app change
> in §5.2. `exp` remains the single source of truth for the hard read-only cutoff.

**Feature matrix (frozen — `internal/license/features.go`):**

| plan | max_connections | export | backup | modify_schema | ai |
| --- | --- | --- | --- | --- | --- |
| free | `2` | false | false | false | false |
| pro | `-1` | true | true | true | true |

**Expiry / state semantics the app derives from `exp` + `last_validated_at`:**
- App goes **read-only** when the Pro subscription is expired (`exp` in the past).
- Free keys must use a **far-future `exp`** (e.g. +10y) so they never look expired.
- Offline **grace** is 3 days: if the app can't reach you (`ServerError`/`NetworkError`),
  it keeps working for up to 3 days off the last token, then drops to read-only. So brief
  outages on your side are safe.

### 5.2 Subscription lifecycle & "near expiry" warnings

Now that Pro is a paid subscription, the API owns the expiry clock and must give the app
enough to **warn the user before the subscription lapses** (not just after). Design:

**API responsibilities**
- On every `validate` success, set `exp = renews_at =` the current Stripe period end, and
  set `subscription_status`:
  - `active` — paid, renewing normally.
  - `canceling` — user canceled but still in a paid period (access until `exp`, then it ends).
  - `past_due` — payment failed; still in a short dunning window (keep serving a token so
    Stripe retries can recover it — don't hard-kill on the first failed charge).
  - `expired` — period fully lapsed → return **HTTP 402**, code **`Expired`** (client goes
    read-only). Don't put `expired` in a live token; it's the failure path instead.
- Keep `exp` accurate so the app can compute "N days left" itself even while **offline**
  (the warning must work off the cached token during the 3-day grace).

**App responsibilities (small change — assign to the app team)**
The shipped `license.Info` (`internal/license/service.go`) does **not** expose expiry yet.
To show a banner, add to `Info`:
```go
ExpiresAt          int64  `json:"expires_at"`           // from claims.ExpiresUnix()
SubscriptionStatus string `json:"subscription_status"`  // from the new claim
RenewalURL         string `json:"renewal_url"`
```
then in the UI show a renewal banner when `plan == "pro"` and
`expires_at - now <= 7 days` (or `subscription_status ∈ {canceling, past_due}`), linking to
`renewal_url` / `CheckoutURL`. Suggested escalation: **info** ≤7d, **warning** ≤3d,
**urgent** ≤1d, then read-only once `exp` passes.

**Recommended warn window:** start warning **7 days** before `exp`. Because the app
validates on launch + daily, a 7-day window guarantees the user sees it several times
before losing write access.

> Optional (heavier) alternative: put a `warning` object in the `validate` response `data`
> (e.g. `{ "code": "SubscriptionEnding", "days_left": 5, "message": "..." }`). It still
> requires an app change to render, and it won't show while offline, so the **JWT-claim
> approach above is preferred**. Email reminders from your Stripe/dunning side are a good
> independent backup channel and need no app change at all.

### 5.3 Trust model — the JWT is a cache, `validate` is the authority

A signed JWT is a **bearer token**: once issued it verifies as valid until its `exp`, no
matter what happens to the subscription afterward (cancel, refund, chargeback, failed
payment, seat released). **Entitlement must therefore be gated on the last successful
`validate`, not on the mere presence of a signed token.** The token is a signed *cache* of
a server decision, leashed two ways so it can't outlive the subscription:

1. **Authoritative re-validation.** The app calls `validate` on launch and ~daily. That
   handler (§3.2) re-reads live status and can flip the client to `Expired`/`Revoked`.
   Online exposure to a stale entitlement is therefore ≤ ~24h.
2. **Offline grace = 3 days (hard).** If the app can't reach `validate`, it keeps working
   off the cached token for **at most 72h**, then drops to read-only *regardless* of the
   token's `exp` (`internal/license/service.go` grace logic). So a user who cancels and
   goes offline loses write access within 3 days no matter how far out `exp` is.

**What this requires of you (do not skip):**
- `validate` must query **live** state every call — never re-sign the incoming token's
  claims verbatim (the mock does this; production must not, §3.2).
- Set token **`exp` = the true Stripe period end** so the claim is honest, but **do not
  rely on a long `exp` for security** — the 72h grace, not `exp`, is the real leash. If you
  want a tighter paid-tier leash than 3 days, that's an app-side change (shorten the grace
  constant in `service.go`); flag it to the app team.
- Keep tokens short-ish anyway. A shorter `exp` (e.g. period end, and for long annual
  plans consider re-issuing with a rolling ~14–30d `exp` on each validate) means a stolen
  or stale token self-expires sooner without waiting on grace.

**Email reminders** (backend, via Stripe/dunning) are the *independent* channel: they don't
touch the token or the app at all, so they still reach the user if the app is closed. Use
them as the primary "renew" nudge; the in-app banner (§5.2) is the secondary one. The two
are complementary — neither is a substitute for the authoritative `validate` check.

### Ed25519 signing (Node reference, matches n8n doc §4.1)

```js
const crypto = require('crypto');
const b64url = b => Buffer.from(b).toString('base64')
  .replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');

function privKey(PRIV_B64) {                 // PRIV_B64 = 64-byte (seed+pub) or 32-byte (seed)
  const raw = Buffer.from(PRIV_B64, 'base64');
  const seed = raw.subarray(0, 32);
  const der = Buffer.concat([Buffer.from('302e020100300506032b657004220420','hex'), seed]);
  return crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
}
function sign(payload, PRIV_B64) {
  const head = b64url(JSON.stringify({ alg:'EdDSA', typ:'JWT' }));
  const body = b64url(JSON.stringify(payload));
  const sig  = crypto.sign(null, Buffer.from(head+'.'+body), privKey(PRIV_B64));
  return head+'.'+body+'.'+b64url(sig);
}
```

Any language works (Go `crypto/ed25519`, Python `pynacl`) as long as the app can verify it
with the shipped public key.

### Keypair handoff

Generate once, keep the private key server-side only:

```go
// go run gen.go
pub, priv, _ := ed25519.GenerateKey(rand.Reader)
fmt.Println("PUBLIC (-> app config.go):", base64.StdEncoding.EncodeToString(pub))
fmt.Println("PRIVATE (-> server env):  ", base64.StdEncoding.EncodeToString(priv))
```

Send only the **public** base64 to the app team; they set `PublicKeyB64` in
`internal/license/config.go` and rebuild. **Do not reuse the repo's dev keypair for
production** — its private key is committed, so anyone could forge Pro licenses.

---

## 6. Payments (Pro is now paid)

The app has a `CheckoutURL` (`internal/license/config.go`, currently
`https://bigphant.app/checkout`) which it opens in the browser for upgrade/renewal. Wire
that page to your checkout.

**Flow**
1. **Checkout page** (`CheckoutURL`): user picks Pro, pays via Stripe Checkout. Collect
   their email. Optionally accept `?device_id=` / `?key=` query params if the app appends
   them, so you can associate the purchase.
2. **Stripe webhook** (`checkout.session.completed` / `customer.subscription.*`):
   - Create or upgrade a `licenses` row: `plan='pro'`, `max_devices=2`,
     `expires_at = subscription current_period_end`, store `stripe_customer`/`stripe_sub`.
   - Generate a `BP-PRO-XXXXX-XXXXX-XXXXX-XXXXX` key (5 groups, matches the app's mask/
     format; uppercase A–Z/0–9). Email it to the buyer.
3. **Renewal/cancel:** on `invoice.paid` push `expires_at` forward. On cancel/past-due,
   let it lapse → next `validate` returns `Expired` → app goes read-only and prompts the
   user back to `CheckoutURL` to renew.
4. **Refund/chargeback:** set license `status='revoked'` → next `validate` returns
   `Revoked` → app hard-locks.

**Key format:** `BP-<PLAN>-<5>-<5>-<5>-<5>` e.g. `BP-PRO-7H2KQ-9MZRX-4PNCV-8TJBW`. The app
masks the middle groups for display (`internal/license/blob.go`), so keep 5 dash-separated
groups.

---

## 7. Customer web portal (release a seat)

A small authenticated page (login by license key, or magic-link to the license email).
It reuses the same endpoints — no new device logic:

- **List devices** → call §3.4 `devices` with the user's key. Show `name`, `platform`,
  `last_seen_at`, and mark which is *this* browser can't tell — that's fine, list all.
- **Release a seat** → call §3.3 `revoke` with `{ licenseKey, deviceId }` (the device
  being released). This frees
  the seat immediately; the released machine unbinds on its next `validate` (if you
  implemented the `Revoked`-on-released-seat check in §3.2).
- **Seat counter** → "2 of 2 devices in use". Once a seat is released, the user can
  activate a new machine in the app.
- **Manage subscription** → link to the Stripe customer portal for card/cancel/invoices.

Because the portal and the desktop app hit the *same* `revoke`/`devices` handlers,
you implement seat management **once**.

---

## 8. Reusing the existing mocks

Nothing here breaks the current mock stack — it *is* the reference implementation:

- `tools/mock-license-api/main.go` already implements all 5 endpoints, the 409 device-limit
  path, idempotent re-activation, and EdDSA signing. **Read it as the canonical behavior
  spec**, then back it with a real DB + Stripe instead of in-memory maps.
- `docs/specs/n8n-license-api.md` has copy-pasteable Node signing code for each endpoint.
- Dev keys `BP-FREE-DEV00-DEV01-DEV02-DEV03` and `BP-PRO-DEV00-DEV01-DEV02-DEV03` should
  keep working in non-production so `wails dev` and local QA don't need Stripe.

**One real gap to close vs. the mock:** the mock's note §7 says "no device tracking — every
activation returns a token." Production **must** actually enforce the 2-seat limit and
return the 409 `DeviceLimitReached` payload, since that's the whole point of paid seats.

---

## 9. Acceptance checklist

- [ ] Fresh Ed25519 keypair; public key shipped to app, private key server-only.
- [ ] `activate` returns a verifiable EdDSA JWT with the exact claims/feature matrix (§5).
- [ ] Activating a 3rd device on a Pro license returns **HTTP 409** + `DeviceLimitReached`
      + `data.devices` list.
- [ ] Re-activating an existing device does **not** consume a seat.
- [ ] `deactivate` frees a seat; a freed seat can be re-used by a new device.
- [ ] `validate` re-reads **live** status every call (does not blindly re-sign the token);
      advances `exp`/`last_seen_at`; returns `Revoked` for revoked/refunded/seat-released
      and `Expired` for lapsed subscriptions.
- [ ] Cancel-then-go-offline: user loses write access within the 3-day grace even though the
      cached token's `exp` is further out (verify by disabling the license, then blocking
      network on the client).
- [ ] Stripe checkout upgrades a license to Pro and emails a `BP-PRO-...` key.
- [ ] Token carries `subscription_status` + `renews_at`; `exp` == Stripe period end.
- [ ] `past_due` keeps serving a token (dunning window); full lapse → `Expired`.
- [ ] Subscription cancel → `canceling` until `exp`, then `Expired`; refund → `Revoked`.
- [ ] App team: `Info` exposes `expires_at`/`subscription_status`/`renewal_url` + a renewal
      banner fires ≤7 days before expiry (works offline off the cached token).
- [ ] Portal lists devices and releases seats via the same endpoints.
- [ ] Dev keys still activate against the non-prod environment.

curl smoke test:
```bash
curl -s https://api.bigphant.app/v1/bigphant/activate \
  -H 'Content-Type: application/json' \
  -d '{"key":"BP-PRO-...","device_id":"testdev","device_meta":{"name":"mac"}}'
# → 200 {"data":{"token":"eyJ..."}}   # paste token into jwt.io, header alg=EdDSA
```
```
