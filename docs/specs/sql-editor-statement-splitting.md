# Spec — SQL Editor: `;` Statement Splitting, Run One / Run All

**Status:** Proposed
**Owner:** TBD
**Parent contract:** `docs/prd.md` (§3 SQL editor, §8 `ExecuteRaw`, §9 destructive-op flow). Frontend + one small backend hardening; **no new Wails method signatures** (`ExecuteRaw` keeps its shape).
**Scope:** The SQL editor tab (`frontend/src/pages/SqlEditor.tsx`). A `;` outside strings/comments becomes a statement boundary: **Run** (⌘↵) executes the statement at the cursor, **Run All** (⌘⇧↵) executes every statement sequentially, each statement individually routed through the existing server-side safety/license/read-only gates. Includes a results switcher for multi-statement runs and a backend guard that rejects multi-statement blobs reaching `ExecuteRaw`. Does **not** touch the table-browse views, the AI assistant's read-only path, or transaction semantics.

---

## 1. Summary

Today the editor sends the whole textarea to `ExecuteRaw` as one blob. With `SELECT …; SELECT …;` the engines either error (MySQL driver without `multiStatements`, pgx extended protocol) or behave engine-dependently — and the user has no way to run one of four queries without selecting it by hand (there isn't even a run-selection). This spec makes `;` a first-class breakpoint:

- a **statement splitter** (string/comment/dollar-quote aware, per dialect) computes statement spans as the user types;
- the **statement under the cursor** is subtly highlighted; **Run** executes exactly that statement;
- **Run All** executes the statements in order, stop-on-error, pausing on the existing destructive-confirm modal per offending statement;
- the results pane gains a **per-statement result switcher** ("1 SELECT · 2 UPDATE · …") for multi-statement runs;
- `ExecuteRaw` gains a server-side **single-statement guard**, which also closes an existing classifier-evasion hole (§2).

---

## 2. Motivation

- **Table-stakes UX.** Every peer client (TablePlus, Beekeeper, DBeaver) runs the statement at the cursor and offers Run All. A 4-query scratchpad is the normal working mode of a SQL editor; forcing one-query-per-tab fights the tool.
- **Multi-statement input currently fails opaquely.** MySQL (`go-sql-driver` without `multiStatements`) returns a raw 1064-ish error; Postgres via pgx extended protocol refuses multiple commands; SQLite behavior differs again. The user gets an engine error instead of the obvious behavior.
- **Existing safety hole (real, if latent).** `sqlbuilder.Classify` / `IsReadOnly` / `IsSchemaDDL` all key off **`FirstKeyword` of the whole blob** (`internal/sqlbuilder/safety.go:19-31,41-47,65-76`). `SELECT 1; DROP TABLE users` classifies as *read-only, non-DDL, non-destructive* — every gate in `app.go:403-418` and `mysql/exec.go:94-100` waves it through. Today only driver-level multi-statement rejection saves us; that is an accident, not a design. Per-statement execution plus a server-side single-statement guard makes the PRD §9 promise ("the frontend cannot bypass it by crafting SQL") actually hold.
- **Per-statement gating is more precise.** License (`FeatModifySchema`), read-only mode, and destructive classification each apply to the statement that triggers them, not to whatever keyword happens to lead the blob.

---

## 3. Current State

| Piece | File | State |
|---|---|---|
| Run path | `frontend/src/pages/SqlEditor.tsx:109-136` (`run()`) | Trims the whole tab text, one `api.executeRaw` call, one result/affected/duration per tab. No selection-run, no splitting. |
| Tab model | `SqlEditor.tsx:37-45` (`EditorTab`) | Holds a single `result: ResultSet \| null` + `affected` + `duration`. Needs to become a list of per-statement outcomes. |
| Keymap | `SqlEditor.tsx:94-100` | `Mod-Enter` → `run()` via `runRef`. `Mod-Shift-Enter` unused. |
| Destructive flow | `SqlEditor.tsx:118-123` → `Workspace.tsx:841` `onDestructive` → `Workspace.tsx:993` `DestructiveOpModal` | Confirm re-runs **the blob** with `bypass_destructive_check: true`. There is no continuation back into the editor — fine for one statement, wrong for a sequence. `Workspace.confirmDestructive(sql, run)` (`Workspace.tsx:494-508`) already supports a resume-callback shape we can reuse. |
| Server gates | `app.go:403-418`, `internal/mysql/exec.go:94-103` (and postgres/sqlite equivalents) | License → read-only → destructive classify, all on the full blob via `FirstKeyword`. **No statement-count check anywhere.** |
| Splitter | — | Does not exist in either language. `sqlbuilder` has `Dialect` per engine and a test file precedent (`tableops_test.go`). |
| Editor | CodeMirror 6 + `@codemirror/lang-sql` | Decorations API available for current-statement highlight; document text is a JS (UTF-16) string, so a frontend splitter's offsets need no mapping layer. |
| History | `SqlEditor.tsx:70,112` | Session-only, 50 entries, stores whatever blob was run. |

---

## 4. Requirements

### 4.1 Must Have

- **M1 — Statement splitter (frontend), `frontend/src/lib/sqlSplit.ts`.** Pure function `splitStatements(text: string, driver: "mysql" | "postgres" | "sqlite"): StatementSpan[]` where `StatementSpan = { from: number; to: number; text: string }` (UTF-16 offsets, `text` trimmed). A `;` is a boundary **only** outside of:
  - single-quoted strings (`''` escape; backslash escapes for MySQL default mode);
  - double-quoted strings/identifiers; backticks (MySQL); `[...]` (SQLite);
  - line comments — `--` (all), `#` (MySQL);
  - block comments `/* … */` (nested for Postgres);
  - Postgres dollar-quoted strings `$$…$$` / `$tag$…$tag$` and `E'…'` backslash strings.

  Empty/whitespace/comment-only segments are dropped (so a trailing `;` never yields a phantom statement). Unterminated string/comment ⇒ everything to EOF is one statement (never split inside the open construct). Unit tests colocated (`sqlSplit.test.ts`) — this function is the contract.
- **M2 — Current-statement highlight.** The statement containing the cursor gets a subtle full-line background via a CodeMirror decoration (recomputed on doc/selection change; skip highlighting when the tab has ≤ 1 statement). Cursor in the gap after a `;` belongs to the **preceding** statement. This is the visual answer to "what will ⌘↵ run".
- **M3 — Run = statement at cursor.** The Run button and ⌘↵ execute only the current statement's text through the existing `api.executeRaw(stmt, { bypass_destructive_check: false, database })`. If the user has a **non-empty selection**, Run executes the statements intersecting the selection (in order, via the M5 sequencer) instead. Button label shows scope: `Run` / `Run selection`.
- **M4 — Run All.** New button `Run All (n)` (shown/enabled when `n ≥ 2`) + ⌘⇧↵. Executes all statements of the tab in document order via the sequencer (M5).
- **M5 — Sequencer semantics.** Statements run **serially, one `ExecuteRaw` per statement**:
  - **Stop on error.** First engine error aborts the rest; the error (verbatim `AppError` message, per the surface-errors constraint) is attached to that statement's result entry and surfaced with "stopped — k of n not executed".
  - **Destructive confirm pauses the run.** On `status: "destructive_confirm"`, invoke the confirm flow with a continuation: *Confirm* re-runs that one statement with `bypass_destructive_check: true` and resumes the remaining statements; *Cancel* aborts the rest (same "stopped" summary). Requires threading a resume callback through the editor's `onDestructive` prop — reuse the `Workspace.confirmDestructive(sql, run)` shape (`Workspace.tsx:494`), replacing the current fire-and-forget `onDestructive(sql)`.
  - **`destructive_blocked` aborts** the run with the existing blocked toast.
  - Each mutating statement still triggers `onMutate` refresh once **per run** (not per statement — debounce to a single refresh after the run ends).
- **M6 — Per-statement results.** `EditorTab` gains `runs: StatementOutcome[]` (`{ sql, result?, affected?, duration, error?, skipped? }`). Results pane for a multi-statement run: a slim switcher strip (pills: `1 SELECT`, `2 UPDATE`, `3 ✕ DELETE`, `4 ⊘` for skipped) above the existing `DataGrid`; auto-focus the **first errored** entry, else the **last** one. Single-statement runs render exactly as today (no strip). The row-count/duration footer reads per selected statement, plus a run summary ("4 statements · 2 result sets · 128 ms total").
- **M7 — Backend single-statement guard.** Go mirror `sqlbuilder.SplitStatements(sql string, d Dialect) []string` (same rules as M1 per dialect; conservative — when unsure, don't split). `App.ExecuteRaw` (`app.go:403`) rejects input that splits into ≥ 2 statements with a clear `AppError` (`code: "MULTI_STATEMENT"`, message: `"Multiple SQL statements in one call — run statements individually or use Run All."`) **before** the license/read-only/destructive gates. This is the server-side floor: the frontend never sends blobs, and a crafted blob can no longer slip past `FirstKeyword` classification (§2). Table-driven tests in `internal/sqlbuilder/` (semicolons in strings, comments, dollar-quotes, backticks — both split and no-split cases).
- **M8 — History per statement.** Each executed statement is pushed to session history individually (existing 50-cap), not the whole blob.
- **M9 — Dialect-correct splitting.** The editor knows the active driver (thread `driver` into `SqlEditorProps` from `Workspace.tsx:841`); both splitters take it. Postgres `DO $$ … $$;` and `CREATE FUNCTION … $$ … $$;` are **one** statement; MySQL `#` comments and backticks respected; SQLite `[ident]` respected.

### 4.2 Should Have

- **S1 — Placeholder + affordance copy.** Placeholder becomes "Write SQL — ⌘↵ runs the statement at the cursor, ⌘⇧↵ runs all". Run button tooltip mentions selection behavior.
- **S2 — Statement gutter markers.** A faint dot/rule in the gutter at each statement start when `n ≥ 2` — makes the split visible even without cursor movement.
- **S3 — Run summary toast tuning.** For Run All, replace today's per-mutation toast (`SqlEditor.tsx:129`) with one end-of-run toast ("3 statements OK · 42 row(s) affected"); errors keep the per-statement toast.
- **S4 — Large-document guard.** Skip highlight/gutter decorations (not execution) above ~200 KB of text to keep typing latency flat; splitter itself is O(n) single-pass and stays on.

### 4.3 Could Have (deferred)

- **C1 — Cancel a running sequence** (needs backend context-cancel plumbing for in-flight statements; today each statement already has `execCtx` timeouts).
- **C2 — "Run from cursor to end"** context-menu action.
- **C3 — MySQL `DELIMITER` support** for stored-procedure/trigger bodies (client-side directive, meaningful splitter complexity). Until then a proc body with internal `;` splits wrongly on MySQL — document in the error path: if a `CREATE PROCEDURE/FUNCTION/TRIGGER` statement fails after splitting, hint "…bodies with `;` need DELIMITER support (not yet available); run via a single statement per tab". Postgres is unaffected (dollar-quoting, M9).
- **C4 — Persisted per-run history** (out of PRD scope: "no persistent query history").

### 4.4 Non-Goals

- **No transactional wrapping of Run All.** Each statement participates in the existing per-connection transaction machinery exactly as a manual sequence of runs would (`mysql/exec.go:109-142` auto-tx/explicit-commit paths untouched). Users wanting atomic scripts use explicit-commit mode.
- **No auto-LIMIT change.** Editor statements remain un-limited (PRD constraint).
- **No parallel execution, no per-statement timeout UI, no EXPLAIN integration.**
- **No change to `ExecuteRaw`'s signature** or to the AI assistant's read-only path (it already sends single statements; the M7 guard applies there too and is a pure hardening).

---

## 5. Design

### 5.1 Split → run flow (frontend)

```
splitStatements(tab.sql, driver)          // M1, recomputed via useMemo on sql/driver
        │
   Run (⌘↵): span containing cursor       // M2/M3
   Run All (⌘⇧↵): all spans               // M4
        │
   for span of queue:                     // M5 sequencer (async loop, serial)
     res = api.executeRaw(span.text, { bypass_destructive_check: false, database })
     ├─ ok            → push outcome, continue
     ├─ confirm       → pause; onDestructive(span.text, resume(bypass), abort)
     ├─ blocked       → abort + toast
     └─ throw         → push { error }, mark rest skipped, abort
   afterRun: single onMutate() if any statement mutated; select result entry (M6)
```

The sequencer lives in `SqlEditor.tsx`; per-tab `loading` becomes `running: { current: number; total: number } | null` so the results pane can show "Running 2/4…".

### 5.2 Splitter (both languages, one rule set)

Single-pass state machine over the text; states: `code`, `'…'`, `"…"`, `` `…` `` (mysql), `[…]` (sqlite), `--`/`#` line comment, `/*…*/` (depth counter, >1 only for postgres), `$tag$…$tag$` (postgres). Only in `code` does `;` close a span. The Go version (`internal/sqlbuilder/split.go`) returns `[]string` (it only needs count + texts); the TS version returns offsets for decorations. The two implementations share the rule table above and each carries the same test corpus — keeping the corpora identical is the cheap insurance against drift (build note in §7).

### 5.3 Backend guard placement

In `App.ExecuteRaw` (`app.go:404`), immediately after `requireConn`:

```go
if stmts := sqlbuilder.SplitStatements(query, dialectFor(a.conn)); len(stmts) > 1 {
    return mysql.RawResult{}, &AppError{Code: "MULTI_STATEMENT", Message: …}
}
```

Placed in the app layer (not per-engine) so all three engines and any future caller get it for free; the engine-level `Classify` call stays as-is (defense in depth, now guaranteed to see single statements).

---

## 6. Acceptance Criteria / QA Checklist

Run against MySQL **and** Postgres (SQLite spot-check for `[ident]`/no-`#`).

1. Type 4 statements separated by `;`. Cursor in statement 3 → subtle highlight covers exactly statement 3; ⌘↵ runs only it; its result shows with no switcher strip regression for the other statements' stale results.
2. **Run All (4)**: statements run in order; results strip shows 4 pills; SELECT pills open their grids; mutation pills show affected counts; summary footer totals duration.
3. Stop-on-error: make statement 2 invalid → statement 1 result present, 2 shows the **verbatim engine error** with its code, 3-4 marked skipped, toast says stopped.
4. Destructive mid-run: `SELECT 1; DELETE FROM t;` (no WHERE, with the allow-setting on) → confirm modal pauses the run; Confirm resumes and completes; Cancel marks the rest skipped. With the setting off → blocked toast, run aborts.
5. Splitter correctness — none of these split: `SELECT 'a;b'`, `SELECT "a;b"` (PG), `` SELECT `a;b` `` (MySQL), `-- x; y` line, `/* a;b */`, `DO $$ BEGIN … ; END $$;` (PG, one statement), `$fn$…;…$fn$`. All of these do: `SELECT 1;SELECT 2`, statements separated by comment-only lines, trailing `;` (no phantom empty statement).
6. Guard: from devtools, call `executeRaw("SELECT 1; DROP TABLE x", …)` → `MULTI_STATEMENT` AppError; nothing executes. `sqlbuilder` tests cover the same corpus in Go.
7. Selection run: select statements 2-3 → button reads "Run selection", runs both sequentially.
8. Read-only connection: Run All with a SELECT then an UPDATE → SELECT succeeds, UPDATE fails with the read-only error at statement 2 (per-statement gating, not blob-level).
9. History dropdown shows individual statements after a Run All.
10. Explicit-commit mode: Run All with 2 DML statements → both land in the open transaction; Commit/Rollback bar behaves as with manual sequential runs.

---

## 7. Build Notes

- **Order:** M1+tests → M7+tests (locks the contract in both languages, same corpus — copy the test cases verbatim between `sqlSplit.test.ts` and `split_test.go`) → M3/M4/M5 sequencer → M6 results UI → M2/S2 decorations → S1/S3 polish.
- `SqlEditorProps` gains `driver` and the extended `onDestructive(sql, resume, abort)`; `Workspace.tsx:841` and the `DestructiveOpModal` wiring at `Workspace.tsx:993` adapt (modal itself unchanged).
- No binding regeneration (no signature changes); `wails dev` picks up the new `AppError` code transparently.
- Frontend test runner: if vitest isn't set up yet, add it dev-only for `sqlSplit.test.ts` — the splitter is the one piece that must not ship untested (mirrors the PoC guidance that `sqlbuilder` deserves tests).
- Estimated size: ~150 lines TS splitter + tests, ~120 lines Go splitter + tests, ~200 lines editor/sequencer/UI diff.
