package ai

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// The tests in this file guard the privacy contract described in
// docs/specs/ai-privacy-controls.md. They assert on what is actually serialized
// for transmission, not on prompt wording — a policy the model could talk its
// way past would be no policy at all.

var (
	testColumns = []string{"id", "email", "password_hash"}
	testRows    = [][]any{
		{1, "ada@example.com", "$2y$10$abcdefghijklmnop"},
		{2, "grace@example.com", "$2y$10$qrstuvwxyz012345"},
	}
	// Every sensitive substring that must never appear under a blind policy.
	testSecrets = []string{
		"ada@example.com",
		"grace@example.com",
		"$2y$10$abcdefghijklmnop",
		"$2y$10$qrstuvwxyz012345",
	}
)

func TestFormatRowsExecuteBlindOmitsValues(t *testing.T) {
	out := formatRows(testColumns, testRows, PolicyExecuteBlind)

	// Shape must survive so the model can still reason about the result.
	var payload map[string]any
	if err := json.Unmarshal([]byte(out), &payload); err != nil {
		t.Fatalf("payload is not valid JSON: %v", err)
	}
	if _, ok := payload["columns"]; !ok {
		t.Error("expected column names to be present under execute_blind")
	}
	if got, ok := payload["row_count"].(float64); !ok || int(got) != len(testRows) {
		t.Errorf("row_count = %v, want %d", payload["row_count"], len(testRows))
	}

	// The rows key must be absent outright, not merely empty — an empty slice
	// would still be a channel a future change could refill.
	if _, ok := payload["rows"]; ok {
		t.Error("execute_blind payload must not carry a \"rows\" key at all")
	}

	// Belt and braces: no cell value anywhere in the serialized text.
	for _, secret := range testSecrets {
		if strings.Contains(out, secret) {
			t.Errorf("execute_blind payload leaked %q; full payload: %s", secret, out)
		}
	}
}

// Guards against over-correction: full analysis is a legitimate, explicitly
// chosen tier and must keep working.
func TestFormatRowsFullIncludesValues(t *testing.T) {
	out := formatRows(testColumns, testRows, PolicyFull)
	for _, want := range testSecrets {
		if !strings.Contains(out, want) {
			t.Errorf("full-analysis payload is missing %q; full payload: %s", want, out)
		}
	}
}

func TestFormatRowsFullCapsRowCount(t *testing.T) {
	rows := make([][]any, maxToolRows+50)
	for i := range rows {
		rows[i] = []any{i}
	}
	var payload map[string]any
	if err := json.Unmarshal([]byte(formatRows([]string{"n"}, rows, PolicyFull)), &payload); err != nil {
		t.Fatalf("payload is not valid JSON: %v", err)
	}
	if got := len(payload["rows"].([]any)); got != maxToolRows {
		t.Errorf("sent %d rows, want the %d cap", got, maxToolRows)
	}
	if payload["truncated"] != true {
		t.Error("expected the payload to flag truncation")
	}
}

// newStubClient returns a Client pointed at a test server, along with a pointer
// to the decoded body of the most recent chat request.
func newStubClient(t *testing.T, reply Message) (*Client, *chatRequest) {
	t.Helper()
	var got chatRequest
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		if err := json.Unmarshal(body, &got); err != nil {
			t.Errorf("could not decode outgoing request: %v", err)
		}
		resp := chatResponse{Choices: []struct {
			Message Message `json:"message"`
		}{{Message: reply}}}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(resp)
	}))
	t.Cleanup(srv.Close)
	return &Client{apiKey: "test", http: srv.Client(), baseURL: srv.URL}, &got
}

// Under propose-only the tool must be absent from the wire payload entirely, and
// the SQL runner must never be reachable.
func TestRunProposeSendsNoToolAndNeverQueries(t *testing.T) {
	client, got := newStubClient(t, Message{Role: "assistant", Content: "Run: SELECT 1"})
	assistant := NewAssistant(client, "test/model", PolicyPropose)

	queried := false
	runSQL := func(string) ([]string, [][]any, error) {
		queried = true
		return nil, nil, nil
	}

	answer, _, err := assistant.Run(context.Background(),
		[]Message{{Role: "user", Content: "how many users?"}}, "", "shop", runSQL, nil)
	if err != nil {
		t.Fatalf("Run returned an error: %v", err)
	}
	if answer == "" {
		t.Error("expected a final answer")
	}
	if queried {
		t.Error("propose-only must never invoke the SQL runner")
	}
	if len(got.Tools) != 0 {
		t.Errorf("propose-only request carried %d tool(s); want none", len(got.Tools))
	}
}

// The other tiers must still advertise the tool, or the assistant cannot work.
func TestRunNonProposeSendsTool(t *testing.T) {
	for _, policy := range []DataPolicy{PolicyExecuteBlind, PolicyFull} {
		t.Run(string(policy), func(t *testing.T) {
			client, got := newStubClient(t, Message{Role: "assistant", Content: "done"})
			assistant := NewAssistant(client, "test/model", policy)
			if _, _, err := assistant.Run(context.Background(),
				[]Message{{Role: "user", Content: "hi"}}, "", "shop",
				func(string) ([]string, [][]any, error) { return nil, nil, nil }, nil); err != nil {
				t.Fatalf("Run returned an error: %v", err)
			}
			if len(got.Tools) != 1 || got.Tools[0].Function.Name != "run_readonly_sql" {
				t.Errorf("expected the run_readonly_sql tool to be offered, got %+v", got.Tools)
			}
		})
	}
}

// An unrecognized policy must fall back to the safer tier, never to full.
func TestNewAssistantRejectsUnknownPolicy(t *testing.T) {
	if got := NewAssistant(nil, "m", DataPolicy("nonsense")).policy; got != PolicyExecuteBlind {
		t.Errorf("unknown policy resolved to %q, want %q", got, PolicyExecuteBlind)
	}
}
