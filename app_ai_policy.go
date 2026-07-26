package main

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"time"

	"bigphant/internal/ai"
	"bigphant/internal/settings"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

// This file holds the v0.5.x AI privacy controls (docs/specs/ai-privacy-controls.md):
// the data-policy tier that bounds what leaves the machine, and the per-query
// approval gate that puts the user in front of every statement the model runs.

// approvalTimeout bounds how long a turn waits on the approval dialog. A window
// closed mid-prompt must not strand the AIChat goroutine holding the read-only
// pool forever.
const approvalTimeout = 5 * time.Minute

// AIPolicySettings is the frontend-facing view of the AI privacy controls.
// RequireApproval is the inverse of the stored AIAutoApprove flag — the UI
// speaks in terms of the protection being on, the file stores the permissive
// direction so an absent key means "protected".
type AIPolicySettings struct {
	DataPolicy      string `json:"data_policy"` // "propose" | "execute_blind" | "full"
	RequireApproval bool   `json:"require_approval"`
}

// AIApprovalRequest is emitted as "ai:approve-request" when the model wants to
// run a statement and approval is required.
type AIApprovalRequest struct {
	ID         string `json:"id"`
	SQL        string `json:"sql"`
	DataPolicy string `json:"data_policy"`
	Database   string `json:"database"`
}

// AIResultEvent is emitted as "ai:result" with the full local result set. Under
// execute_blind the model never sees these values — this event is what keeps the
// rows visible to the user, which is the whole point of that tier.
type AIResultEvent struct {
	SQL     string   `json:"sql"`
	Columns []string `json:"columns"`
	Rows    [][]any  `json:"rows"`
}

// GetAIPolicy returns the current privacy controls.
func (a *App) GetAIPolicy() (AIPolicySettings, error) {
	return AIPolicySettings{
		DataPolicy:      a.settings.ResolvedAIDataPolicy(),
		RequireApproval: !a.settings.AIAutoApprove,
	}, nil
}

// SetAIPolicy persists the data policy and approval requirement, leaving every
// other setting untouched — the same narrow-write pattern as SetTheme. It then
// rebuilds the native menu so the AI submenu's radio and checkbox stay in sync
// when the change came from the settings dialog rather than the menu itself.
func (a *App) SetAIPolicy(dataPolicy string, requireApproval bool) error {
	if !settings.ValidAIDataPolicy(dataPolicy) {
		return fmt.Errorf("invalid AI data policy %q", dataPolicy)
	}
	a.settings.AIDataPolicy = dataPolicy
	a.settings.AIAutoApprove = !requireApproval
	if a.settingsStore != nil {
		if err := a.settingsStore.Save(a.settings); err != nil {
			return err
		}
	}
	a.refreshMenu()
	return nil
}

// refreshMenu re-applies the native menu so checkbox/radio state reflects the
// current settings. Mirrors the rebuild done in startup once settings load.
func (a *App) refreshMenu() {
	if a.ctx == nil {
		return
	}
	runtime.MenuSetApplicationMenu(a.ctx, a.buildMenu())
	runtime.MenuUpdateApplicationMenu(a.ctx)
}

// aiPolicy returns the active tier as the enforcement-side type.
func (a *App) aiPolicy() ai.DataPolicy {
	return ai.DataPolicy(a.settings.ResolvedAIDataPolicy())
}

// --- Approval broker -------------------------------------------------------

// Approval decisions sent from the frontend.
const (
	approveOnce = "approve"
	approveAll  = "approve_all"
	approveDeny = "deny"
)

// ApproveAISQL delivers the user's decision for a pending approval prompt. It
// runs on its own Wails goroutine while the AIChat goroutine blocks in
// requestApproval.
func (a *App) ApproveAISQL(id, decision string) error {
	switch decision {
	case approveOnce, approveAll, approveDeny:
	default:
		return fmt.Errorf("invalid approval decision %q", decision)
	}

	a.aiApprovalMu.Lock()
	ch, ok := a.aiApprovals[id]
	a.aiApprovalMu.Unlock()
	if !ok {
		// The turn already gave up (timeout, cancel, or window closed).
		return errors.New("this approval request is no longer pending")
	}

	// requestApproval always drains exactly one value, and the channel is
	// buffered, so this cannot block even if that side has just timed out.
	select {
	case ch <- decision:
	default:
	}
	return nil
}

// requestApproval prompts the user for one statement and blocks until they
// answer, the turn's context is cancelled, or approvalTimeout elapses. It
// returns the decision string.
func (a *App) requestApproval(sql, database string) (string, error) {
	var idBytes [12]byte
	if _, err := rand.Read(idBytes[:]); err != nil {
		return "", fmt.Errorf("could not create approval request: %w", err)
	}
	id := hex.EncodeToString(idBytes[:])

	ch := make(chan string, 1)
	a.aiApprovalMu.Lock()
	if a.aiApprovals == nil {
		a.aiApprovals = make(map[string]chan string)
	}
	a.aiApprovals[id] = ch
	a.aiApprovalMu.Unlock()

	defer func() {
		a.aiApprovalMu.Lock()
		delete(a.aiApprovals, id)
		a.aiApprovalMu.Unlock()
	}()

	runtime.EventsEmit(a.ctx, "ai:approve-request", AIApprovalRequest{
		ID:         id,
		SQL:        sql,
		DataPolicy: a.settings.ResolvedAIDataPolicy(),
		Database:   database,
	})

	timer := time.NewTimer(approvalTimeout)
	defer timer.Stop()

	select {
	case decision := <-ch:
		return decision, nil
	case <-a.ctx.Done():
		runtime.EventsEmit(a.ctx, "ai:approve-resolved", id)
		return approveDeny, errors.New("cancelled")
	case <-timer.C:
		// Tell the UI to dismiss the now-dead prompt.
		runtime.EventsEmit(a.ctx, "ai:approve-resolved", id)
		return approveDeny, errors.New("approval request timed out")
	}
}
