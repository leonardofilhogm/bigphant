// Package settings persists the single app-wide settings.json file
// (docs/prd.md §7.2).
package settings

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
)

// AppSettings is the persisted preferences blob.
type AppSettings struct {
	AllowDestructiveWithoutWhere bool   `json:"allow_destructive_without_where"`
	DefaultTransactionMode       string `json:"default_transaction_mode"` // "auto_commit" | "explicit_commit"
	Theme                        string `json:"theme"`                    // "light" | "dark" | "system"
	OnboardingCompleted          bool   `json:"onboarding_completed"`
	// RowPanelView is the row panel's Form/JSON toggle preference
	// (docs/specs/row-panel-json-view.md S2). Empty falls back to "form".
	RowPanelView string `json:"row_panel_view"` // "form" | "json"
	// SkippedUpdateVersion is the release the user chose to skip
	// (docs/specs/update-check.md §4.4). Empty means nothing is skipped.
	SkippedUpdateVersion string `json:"skipped_update_version"`

	// AIDataPolicy controls how much of a query result reaches the AI provider
	// (docs/specs/ai-privacy-controls.md). Empty resolves to AIPolicyExecuteBlind
	// via ResolvedAIDataPolicy — settings.json files written before this field
	// existed must not silently fall through to the most permissive tier.
	AIDataPolicy string `json:"ai_data_policy"` // "propose" | "execute_blind" | "full"
	// AIAutoApprove skips the per-query approval prompt. Deliberately phrased as
	// the permissive direction so the Go zero value — the value an older
	// settings.json unmarshals to — means "approval required".
	AIAutoApprove bool `json:"ai_auto_approve"`
	// FilterModeByTable remembers the table-view filter bar's Grid/Plain SQL
	// choice per table, keyed by "<connectionID>:<database>:<table>" (built
	// frontend-side in Workspace.tsx). Missing key falls back to "grid".
	FilterModeByTable map[string]string `json:"filter_mode_by_table,omitempty"`
}

// AI data-policy tiers. Each names exactly what leaves the machine:
//   - propose:       the model gets no SQL tool at all and only writes SQL for
//     the user to run themselves. No query executes.
//   - execute_blind: queries run and the rows render locally, but the model
//     receives only column names and a row count — never cell values.
//   - full:          result rows are sent to the AI provider so it can
//     summarize and answer about the data itself.
const (
	AIPolicyPropose      = "propose"
	AIPolicyExecuteBlind = "execute_blind"
	AIPolicyFull         = "full"
)

// ValidAIDataPolicy reports whether s names a known tier.
func ValidAIDataPolicy(s string) bool {
	switch s {
	case AIPolicyPropose, AIPolicyExecuteBlind, AIPolicyFull:
		return true
	}
	return false
}

// ResolvedAIDataPolicy returns the effective tier, defaulting an empty or
// unrecognized value to the privacy-preserving middle tier rather than to the
// tier that sends the most data.
func (a AppSettings) ResolvedAIDataPolicy() string {
	if ValidAIDataPolicy(a.AIDataPolicy) {
		return a.AIDataPolicy
	}
	return AIPolicyExecuteBlind
}

// Defaults returns the safe baseline used when no file exists yet.
func Defaults() AppSettings {
	return AppSettings{
		AllowDestructiveWithoutWhere: false,
		DefaultTransactionMode:       "auto_commit",
		Theme:                        "system",
		OnboardingCompleted:          false,
		RowPanelView:                 "form",
		AIDataPolicy:                 AIPolicyExecuteBlind,
		AIAutoApprove:                false,
	}
}

// Store reads/writes settings.json.
type Store struct {
	path string
}

func NewStore() (*Store, error) {
	base, err := os.UserConfigDir()
	if err != nil {
		return nil, err
	}
	dir := filepath.Join(base, "Bigphant")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	return &Store{path: filepath.Join(dir, "settings.json")}, nil
}

// Load returns the stored settings, or defaults if the file does not exist.
func (s *Store) Load() (AppSettings, error) {
	data, err := os.ReadFile(s.path)
	if errors.Is(err, fs.ErrNotExist) {
		return Defaults(), nil
	}
	if err != nil {
		return Defaults(), err
	}
	out := Defaults()
	if err := json.Unmarshal(data, &out); err != nil {
		return Defaults(), err
	}
	return out, nil
}

// Save writes the settings to disk.
func (s *Store) Save(settings AppSettings) error {
	data, err := json.MarshalIndent(settings, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(s.path, data, 0o600)
}
