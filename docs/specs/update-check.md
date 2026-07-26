# Update check & "new version" notification

**Status:** spec — not yet implemented. The server endpoint is a handoff to the
license-API developer (same service as `docs/specs/license-api-production.md`); the app
side is to be built per §4.

## 1. Goal

Tell the user, inside the app, when a newer Bigphant version exists. A small pill appears
on the workspace top bar (next to the **License: Pro** button) and on the connection-list
top bar. Clicking it opens a dialog with the new version, release notes, and a
**Download** button that opens the download page in the default browser.

**This is an update *notification*, not a self-updating installer.** Bigphant ships as an
unsigned `.app` / portable `.exe` / `.deb` with no installer framework, so in-place binary
replacement (Sparkle/Squirrel-style) is not possible safely:

- macOS: replacing the running `.app` without a code signature breaks Gatekeeper
  quarantine and would re-trigger the "unidentified developer" flow anyway.
- Windows: the portable `.exe` has no install location the app can assume it owns.

So v1 is: **check → notify → open browser → user downloads and replaces the app
manually.** A true auto-updater becomes feasible once code signing lands (PRD lists code
signing as out of scope for the PoC) and should be a separate spec.

## 2. Scope amendment

PRD §4 lists "auto-update" as out of scope. This spec **amends scope** the same way the
AI Assistant (v0.4.0) and Maintenance menu (v0.5.0) did: the **update check +
notification + manual download** described here is in scope; a **self-replacing
auto-updater remains out of scope**.

Network policy: the check calls the **existing license API host** (`license.APIBase`) —
no new external endpoint is introduced, keeping the "no external network calls except
DB connections, the license API, and OpenRouter" constraint intact.

## 3. Server contract (handoff to the license-API developer)

One new endpoint on the license service, same envelope as the other five
(`{ok, data, error}`), same base URL.

### `POST /v1/bigphant/latest-version`

**Request**

```jsonc
{
  "platform": "darwin",       // runtime.GOOS: darwin | windows | linux
  "arch": "arm64",            // runtime.GOARCH: arm64 | amd64
  "app_version": "0.5.0"      // the caller's current version (analytics + future targeting)
}
```

**Success**

```jsonc
{
  "ok": true,
  "data": {
    "version": "0.6.0",                          // latest released version (semver)
    "url": "https://bigphant.app/download",      // where the user gets it (may be platform-specific)
    "notes": "- New maintenance menu\n- Bug fixes", // plain text / markdown-ish, shown verbatim
    "published_at": 1751400000                   // unix seconds (optional, 0 if unknown)
  }
}
```

**Rules**

- The endpoint is **unauthenticated** (no license key required) — an unactivated or Free
  user still deserves to know about updates. Do not leak anything sensitive in it.
- `version` is a plain semver string (`X.Y.Z`, optional `-prerelease` suffix, optional
  leading `v` tolerated). The **client does the comparison**; the server just reports the
  latest release. The server MAY use `platform`/`arch` to return a platform-specific
  `url`, and MAY use `app_version` to stage rollouts later — both optional.
- Errors: HTTP ≥ 500 or a network failure is treated as "no update info" by the client —
  it never surfaces an error to the user for this. There is no required `error.code`.
- The client polls at most once per 24h per running instance plus once at launch;
  responses may be cached/CDN'd freely.

The dev mock (`tools/mock-license-api`) serves this endpoint; `LATEST_VERSION`,
`LATEST_URL`, and `LATEST_NOTES` env vars override the canned response for QA.

## 4. App-side design

### 4.1 Version plumbing (`internal/version`)

The app previously had **no real version source** — `internal/license/device.go`
hardcodes `"0.2.0-dev"` into `device_meta.app_version`. Fix this with a single source of
truth:

- `internal/version/version.go`: `var Version = "0.0.0-dev"`, overridden at build time
  with `-ldflags "-X bigphant/internal/version.Version=$VERSION"`.
- `scripts/build.sh` passes that ldflag using the same `$VERSION` it already writes into
  `wails.json` (`info.productVersion`), so bundle metadata and the in-app version can't
  drift. `build/linux/build-deb.sh` should do the same when touched.
- `internal/license.appVersion()` must return `version.Version` (so license activations
  report the true version).

### 4.2 Checker (`internal/update`)

- `update.Checker` posts to `license.APIBase + "/v1/bigphant/latest-version"` with a 15s
  timeout, parses the envelope, and caches the last `Release` + check time in memory.
- `update.IsNewer(latest, current)` — semver comparison: numeric major/minor/patch;
  a release outranks a prerelease of the same triple; anything unparseable is **not
  newer** (fail closed — never nag on garbage). Unit-tested (`semver_test.go`).
- All failures (network, 5xx, bad JSON, `ok:false`) are logged and swallowed — the update
  check must never degrade the app.

### 4.3 App wiring (`app_update.go`)

- `App.startup` starts a background loop: first check ~5s after launch (off the critical
  path), then every 24h. When a check finds a newer version whose value differs from the
  user's "skipped" version, it emits the Wails event **`update:available`** with an
  `UpdateInfo` payload.
- Auto-checking is **disabled for dev builds** (version contains `-dev`) so `wails dev`
  doesn't nag; set `BIGPHANT_FORCE_UPDATE_CHECK=1` to test the flow in dev.
- Bound methods:
  - `GetUpdateStatus() UpdateInfo` — cached result, no network. The frontend calls it on
    mount so an event emitted before the listener attached is not lost.
  - `CheckForUpdates() (UpdateInfo, error)` — forces a network check (manual re-check;
    ignores the skip preference so the user can always re-discover a skipped release).
  - `SkipUpdateVersion(version string) error` — persists the choice.
  - `GetAppVersion() string` — the running version, for display.

```go
type UpdateInfo struct {
    Available      bool   `json:"available"`
    CurrentVersion string `json:"current_version"`
    LatestVersion  string `json:"latest_version"`
    URL            string `json:"url"`
    Notes          string `json:"notes"`
    PublishedAt    int64  `json:"published_at"`
    CheckedAt      int64  `json:"checked_at"`
    Skipped        bool   `json:"skipped"`
}
```

### 4.4 Persistence

One new field in `settings.json` (PRD §7.2 file — no new state files):
`skipped_update_version` — the version string the user chose to skip. The pill stays
hidden for that exact version and reappears for the next release.

### 4.5 UI

- `frontend/src/hooks/useUpdate.ts` — fetches `GetUpdateStatus()` on mount, subscribes to
  `update:available`, exposes `{update, skip}`.
- `frontend/src/components/UpdateBadge.tsx` — the top-bar pill (`ArrowDownToLine` icon +
  `Update vX.Y.Z`, amber accent so it reads as informational, not an error). Clicking
  opens a dialog:
  - current → new version, release notes (verbatim, scrollable),
  - **Download** → `BrowserOpenURL(update.url)` (primary),
  - **Skip this version** → `SkipUpdateVersion` (pill disappears until a newer release),
  - **Later** → closes; pill stays.
- Rendered on both top bars, immediately left of the **License** button:
  `frontend/src/pages/Workspace.tsx` (header) and `frontend/src/pages/ConnectionList.tsx`
  (header). Hidden when there's nothing newer.

## 5. Out of scope (this spec)

- Self-replacing binary update / installer integration (blocked on code signing).
- Delta updates, release channels (beta/stable), rollout percentages — the endpoint's
  request shape already carries enough (`platform`, `arch`, `app_version`) to add these
  server-side later without an app change.
- Checking from the menu bar ("Bigphant → Check for Updates…") — `CheckForUpdates()` is
  already bound, so this is a menu item + toast away if wanted.

## 6. Acceptance

- [ ] Release build (`scripts/build.sh mac 0.5.0`) reports `0.5.0` from `GetAppVersion`
      and in `device_meta.app_version` on activation.
- [ ] With the mock serving `LATEST_VERSION=9.9.9`, the pill appears on both top bars
      within ~5s of launch; dialog shows notes; Download opens the browser.
- [ ] "Skip this version" hides the pill, survives restart, and a higher
      `LATEST_VERSION` makes it reappear.
- [ ] Server unreachable / 500 / garbage response → no pill, no error surfaced, app
      unaffected.
- [ ] `wails dev` (version `0.0.0-dev`) does not auto-check;
      `BIGPHANT_FORCE_UPDATE_CHECK=1 wails dev` does.
