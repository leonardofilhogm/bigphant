// Package version holds the single source of truth for the app version
// (docs/specs/update-check.md §4.1).
package version

// Version is overridden at build time via
// -ldflags "-X bigphant/internal/version.Version=X.Y.Z" (scripts/build.sh).
// The "-dev" suffix marks unversioned builds (wails dev / plain go build);
// the update checker skips auto-checks for them.
var Version = "0.0.0-dev"
