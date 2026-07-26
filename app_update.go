package main

import (
	"context"
	"os"
	"strings"
	"time"

	"bigphant/internal/update"
	"bigphant/internal/version"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

// UpdateInfo is the update-check result surfaced to the frontend
// (docs/specs/update-check.md §4.3).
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

// startUpdateChecker wires the background update-check loop: a first check
// ~5s after launch, then every 24h. Disabled for dev builds (version
// contains "-dev") so `wails dev` doesn't nag; set
// BIGPHANT_FORCE_UPDATE_CHECK=1 to exercise the flow in dev.
func (a *App) startUpdateChecker(ctx context.Context) {
	a.updateChecker = update.NewChecker(version.Version)

	isDev := strings.Contains(version.Version, "-dev")
	if isDev && os.Getenv("BIGPHANT_FORCE_UPDATE_CHECK") != "1" {
		return
	}

	go func() {
		select {
		case <-time.After(5 * time.Second):
		case <-ctx.Done():
			return
		}
		a.runUpdateCheck(ctx)

		ticker := time.NewTicker(24 * time.Hour)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				a.runUpdateCheck(ctx)
			case <-ctx.Done():
				return
			}
		}
	}()
}

// runUpdateCheck fetches the latest release and, if it's newer than what the
// user already skipped, notifies the frontend.
func (a *App) runUpdateCheck(ctx context.Context) {
	a.updateChecker.Check()
	info := a.buildUpdateInfo(false)
	if info.Available {
		runtime.EventsEmit(ctx, "update:available", info)
	}
}

// buildUpdateInfo assembles UpdateInfo from the checker's cache and the
// persisted skip preference. ignoreSkip forces Available=true for a newer
// release even if the user previously skipped it (manual re-check).
func (a *App) buildUpdateInfo(ignoreSkip bool) UpdateInfo {
	info := UpdateInfo{CurrentVersion: version.Version}
	if a.updateChecker == nil {
		return info
	}
	rel, checkedAt := a.updateChecker.Latest()
	info.CheckedAt = checkedAt.Unix()
	if rel == nil {
		return info
	}
	info.LatestVersion = rel.Version
	info.URL = rel.URL
	info.Notes = rel.Notes
	info.PublishedAt = rel.PublishedAt

	skipped := a.settings.SkippedUpdateVersion != "" && a.settings.SkippedUpdateVersion == rel.Version
	info.Skipped = skipped
	info.Available = update.IsNewer(rel.Version, version.Version) && (ignoreSkip || !skipped)
	return info
}

// GetUpdateStatus returns the cached update-check result with no network
// call. The frontend calls this on mount so an "update:available" event
// emitted before the listener attached isn't lost.
func (a *App) GetUpdateStatus() UpdateInfo {
	return a.buildUpdateInfo(false)
}

// CheckForUpdates forces a network check. It ignores the skip preference so
// the user can always re-discover a skipped release via a manual re-check.
// Network/server failures are swallowed (never surfaced) per
// docs/specs/update-check.md §3 — the returned error is always nil.
func (a *App) CheckForUpdates() (UpdateInfo, error) {
	if a.updateChecker == nil {
		a.updateChecker = update.NewChecker(version.Version)
	}
	a.updateChecker.Check()
	return a.buildUpdateInfo(true), nil
}

// SkipUpdateVersion persists the release the user chose to skip; the pill
// stays hidden for that exact version and reappears for the next release.
func (a *App) SkipUpdateVersion(v string) error {
	a.settings.SkippedUpdateVersion = v
	if a.settingsStore != nil {
		return a.settingsStore.Save(a.settings)
	}
	return nil
}

// GetAppVersion returns the running version, for display.
func (a *App) GetAppVersion() string {
	return version.Version
}
