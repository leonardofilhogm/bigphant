# Spec — Table & Database Context Actions

**Status:** Proposed
**Owner:** TBD
**Parent contract:** `docs/prd.md` (§8 Wails methods, §9 destructive-op flow, §7 data model). **Amends PRD §4:** database *deletion* from UI moves in scope (see M8 and §9 of this spec), following the precedent of the v0.5.0 amendment that brought *create database* in scope.
**Scope:** Right-click context menus on (a) the sidebar **Tables** section, (b) **Table Overview** rows, and (c) the **database selector** — plus the server-side Wails methods that back them. Does **not** touch entity menus (views/functions/…), the data grid, the SQL editor, or the Maintenance menu.

---

## 1. Summary

Grow the existing two-item destructive context menu (Truncate / Drop) into a full table-lifecycle menu covering the operations every DB client ships: **copy name / qualified name / CREATE statement, export, rename, duplicate, empty, truncate, drop** — identical on the sidebar and the Table Overview. Add a matching **database** menu (copy name, refresh, create, drop) on the database selector.

At the same time, fix an architectural debt: today the frontend **builds the `TRUNCATE`/`DROP` SQL strings itself** (a local `quoteIdent` duplicated in `Sidebar.tsx` and `TableOverview.tsx`) and pushes them through `ExecuteRaw`. That bends the core constraint *"the frontend constructs SQL only in the raw SQL-editor textarea."* This spec replaces that path with dedicated Wails methods whose SQL is built server-side in `internal/sqlbuilder` with `ValidateIdentifier` + dialect quoting — same pattern as `AlterTable`.

---

## 2. Motivation

- **Table ops are the daily bread of a DB client.** TablePlus, Beekeeper, and DBeaver all put rename/duplicate/truncate/drop/copy-DDL one right-click away. Bigphant has only truncate/drop, and only as raw-SQL passthrough.
- **Two duplicated menus already drifted apart** (`Sidebar.tsx:402-420` vs `TableOverview.tsx:219-243` — same items, two copies of `quoteIdent`). A shared component stops the drift before more items land.
- **Client-built SQL is a contract violation waiting to grow.** It currently survives because `ExecuteRaw`'s server-side classifier still gates it, but every new menu item would deepen the pattern. Moving construction server-side now keeps the invariant enforceable.
- **Drop database** is a common admin need already half-acknowledged by the Maintenance menu (create database, users, activity). Guarded by a type-the-name confirmation it is safer than the workaround users employ today: typing `DROP DATABASE` into the SQL editor, which only gets the generic confirm modal.

---

## 3. Current State

| Layer | File | State |
|---|---|---|
| Sidebar table menu | `frontend/src/components/Sidebar.tsx:402-420` | Open / Open Structure / Truncate / Drop. SQL built client-side via local `quoteIdent` (`Sidebar.tsx:170-174`). **Gap + debt.** |
| Overview table menu | `frontend/src/components/TableOverview.tsx:219-243` | Same four items; second copy of `quoteIdent` (`TableOverview.tsx:50-53`). **Duplicated.** |
| Destructive flow | `frontend/src/pages/Workspace.tsx:385-396` `runRawSQL` | `ExecuteRaw(bypass=false)` → `destructive_confirm`/`destructive_blocked` → `DestructiveOpModal` → re-run with `bypass_destructive_check: true`. **Works, but generic — no row-count hint, no type-name confirm, no per-engine options.** |
| Create database | `frontend/src/pages/Workspace.tsx:235` **and** `app_maint.go:95` | Two paths exist: Workspace builds `CREATE DATABASE` client-side through `ExecuteRaw`; `App.CreateDatabase` (MaintenanceEngine) also exists. **Consolidate on the backend method.** |
| Backend table ops | — | No `TruncateTable`/`DropTable`/`RenameTable`/`DuplicateTable`/`DropDatabase` methods. Rename is expressible today via `AlterTable` (`sqlbuilder/ddl.go:96` emits `RENAME TO`). **Gap.** |
| Copy CREATE | `Sidebar.tsx:132-140` (entities only) | Entities have "Copy CREATE statement" via `EntityDefinition`; tables don't. `engine.Engine.EntityDefinition(database, schema, kind, name)` exists — table support per engine to be verified/added. **Gap.** |
| Export | `app_license.go:157` `ExportRows` | Exists, license-gated. Just needs a menu entry. |
| Safety classifier | `internal/sqlbuilder/safety.go` | `Classify` already treats TRUNCATE/DROP as destructive; `IsSchemaDDL` covers the gate. **Reused as-is.** |
| Confirmation error | `internal/apperror/apperror.go:23` `ConfirmationRequired` | Established `confirmed bool` pattern in `AlterTable` (`app_ddl.go:68`). **Reused.** |

**Conclusion:** the frontend surfaces exist and already have `ContextMenu` scaffolding; the work is (1) a set of small server-side op methods following the `AlterTable` template, (2) one shared menu component replacing two inline copies, (3) two new confirm dialogs (type-name; truncate options).

---

## 4. Requirements

### 4.1 Must Have

- **M1 — Shared menu component.** One `TableActionsMenu` (`frontend/src/components/TableActionsMenu.tsx`) renders the context-menu content for both the sidebar rows and the Table Overview rows. The two inline copies and both local `quoteIdent` helpers are deleted.
- **M2 — Table menu items** (in order, separators as shown in §6):
  1. **Open** · **Open Structure** (existing behavior)
  2. **Copy name** · **Copy qualified name** (`db.table` / `schema.table`, quoted per dialect — string comes from the backend response or a display-only helper, never executed) · **Copy CREATE statement**
  3. **Export → CSV / JSON** (calls existing `ExportRows`)
  4. **Rename…** · **Duplicate…**
  5. **Empty** (DELETE all rows) · **Truncate** · **Drop…**
- **M3 — Server-side SQL only.** Every mutating menu action calls a dedicated Wails method (§5.1). The methods build SQL in `internal/sqlbuilder/tableops.go` using the dialect returned by `alterDialect()` and `ValidateIdentifier` on every identifier. The frontend passes names, never SQL. `runRawSQL` remains only for the SQL editor.
- **M4 — Confirmation tiers.**
  - *Empty / Truncate:* existing `DestructiveOpModal` flow, driven by the `ConfirmationRequired` error carrying the built SQL (same as `AlterTable`), plus a row-count hint (S5).
  - *Drop table / Drop database:* a new **type-the-name** modal — the destructive button stays disabled until the user types the exact object name. Backend still requires `confirmed=true` (defense in depth; UI convenience is never the gate).
- **M5 — Copy CREATE for tables.** `TableDDL(database, table string) (string, error)` returns the canonical CREATE statement: MySQL `SHOW CREATE TABLE`; Postgres assembled from catalog introspection (columns, PK, indexes — same fidelity as the structure view needs, not pg_dump-perfect); SQLite `sqlite_master.sql`.
- **M6 — Post-action bookkeeping.** After drop/rename/truncate/empty/duplicate: refresh the table list (`ListTables`); on **drop**, close any open tabs for that table; on **rename**, retarget or close-and-reopen the table's tabs; toast success/failure with the verbatim engine error on failure (PRD error rule).
- **M7 — Database selector menu.** Right-click on the sidebar database button and on rows inside the "Switch database" dialog: **Copy name**, **Refresh** (reload databases + tables), **New database…** (opens the existing create UI, now routed through `App.CreateDatabase` — the client-built `CREATE DATABASE` in `Workspace.tsx:235` is removed), **Drop database…**.
- **M8 — Drop database (PRD §4 amendment).** `DropDatabase(name, confirmed)` behind the type-the-name modal. Engine rules: MySQL `DROP DATABASE`; Postgres `DROP DATABASE` **only for a database other than the one currently connected** (server restriction — surface a clear error, see §7); SQLite: item hidden entirely (one file = one database).
- **M9 — Gating.** Schema-shape ops (**rename, duplicate, drop table, drop database**) require `license.FeatModifySchema` (Pro) — same gate as `AlterTable`. Data-only destructives (**empty, truncate**) require `requireWrite()` only, consistent with `DeleteRows`. All ops require `requireConn()` and run through the connection's edit-mode check.
- **M10 — Engine matrix respected** (§5.3): SQLite shows **Empty** instead of **Truncate**; menu items that an engine can't do are hidden, not disabled-with-mystery.

### 4.2 Should Have

- **S1 — Postgres truncate options.** Checkboxes in the confirm modal: `RESTART IDENTITY`, `CASCADE`. Passed as flags to `TruncateTable`, appended by the Postgres dialect builder only.
- **S2 — Drop table CASCADE (Postgres).** Checkbox in the type-name modal; Postgres-only.
- **S3 — Duplicate with/without data.** Duplicate dialog offers "structure only" (default) vs "structure + data". MySQL: `CREATE TABLE new LIKE old` (+ `INSERT INTO new SELECT * FROM old`); Postgres: `CREATE TABLE new (LIKE old INCLUDING ALL)` (+ `INSERT … SELECT`); SQLite: rewrite `sqlite_master.sql` with the new name (+ `INSERT … SELECT`).
- **S4 — Row-count hint in destructive modals.** "~1.2M rows will be deleted" from the already-loaded `TableSummary.row_count` (approximate — reuse the existing disclaimer wording).
- **S5 — SQLite Empty resets autoincrement.** After `DELETE FROM t`, also `DELETE FROM sqlite_sequence WHERE name = ?` when the table uses AUTOINCREMENT, matching TRUNCATE semantics elsewhere.
- **S6 — Copy SELECT statement.** "Copy SELECT" menu item producing `SELECT <all columns> FROM <qualified table> LIMIT 300;` for pasting into the editor. Display-only string; built from `DescribeTable` data.

### 4.3 Could Have (deferred)

- **C1** — Postgres `DROP DATABASE … WITH (FORCE)` (PG 13+) to kick active sessions.
- **C2** — Multi-select in the Table Overview for bulk truncate/drop.
- **C3** — "Copy as INSERT template" snippet.
- **C4** — Entity (view/function/…) drop actions — separate spec; entity menus are untouched here.

### 4.4 Non-Goals

- No FK-dependency preview / impact analysis before drop (surface the engine's own FK error verbatim instead).
- No undo/recycle bin; drops are final, which is exactly why the confirm is type-name.
- No changes to the data-grid or SQL-editor context menus.
- No `DROP DATABASE` for the currently connected Postgres database via connect-elsewhere gymnastics — out of scope; error verbatim.
- No new engine-interface methods beyond `TableDDL` support (§5.2); ops execute through the existing `ExecuteRaw` engine path with server-built SQL.

---

## 5. Design

### 5.1 Wails methods (new file `app_tableops.go`)

All follow the `AlterTable` template: `requireConn` → license gate → `requireWrite` → build via `sqlbuilder` → `ConfirmationRequired` if destructive and `!confirmed` → execute via `a.conn.ExecuteRaw(sql, database, bypass=true, allowDestructive=true)`.

```go
// Copy CREATE (read-only; no gates beyond requireConn)
func (a *App) TableDDL(database, table string) (string, error)

// Data destructives — requireWrite only
func (a *App) TruncateTable(database, table string, opts sqlbuilder.TruncateOptions, confirmed bool) (dbtypes.RawResult, error)
func (a *App) EmptyTable(database, table string, confirmed bool) (dbtypes.RawResult, error)

// Schema ops — FeatModifySchema + requireWrite
func (a *App) RenameTable(database, table, newName string) (dbtypes.RawResult, error) // thin wrapper over AlterTable rename op
func (a *App) DuplicateTable(database, table, newName string, withData bool) (dbtypes.RawResult, error)
func (a *App) DropTable(database, table string, cascade bool, confirmed bool) (dbtypes.RawResult, error)
func (a *App) DropDatabase(name string, confirmed bool) (dbtypes.RawResult, error)
```

```go
// internal/sqlbuilder/tableops.go
type TruncateOptions struct {
    RestartIdentity bool `json:"restart_identity"` // Postgres only
    Cascade         bool `json:"cascade"`          // Postgres only
}
func BuildTruncate(d Dialect, database, table string, opts TruncateOptions) (string, error)
func BuildEmptyTable(d Dialect, database, table string) ([]string, error) // DELETE FROM (+ sqlite_sequence reset)
func BuildDropTable(d Dialect, database, table string, cascade bool) (string, error)
func BuildDuplicateTable(d Dialect, database, table, newName string, withData bool) ([]string, error)
func BuildDropDatabase(d Dialect, name string) (string, error)
```

Every identifier passes `ValidateIdentifier` before quoting. Multi-statement builders (duplicate, empty+sequence-reset) execute statements sequentially through the same path; on mid-sequence failure, surface the engine error verbatim and refresh (no partial-rollback promise for DDL — engines differ; note in dialog copy for duplicate-with-data on MySQL, where DDL is non-transactional).

### 5.2 Engine touch points

- **No `engine.Engine` interface change for ops** — execution rides `ExecuteRaw` with `bypass=true` after the app layer has classified and confirmed (mirrors how `AlterTable` DDL already executes).
- **`TableDDL`**: prefer reusing `EntityDefinition(database, schema, "table", name)`. Audit the three engines; where `kind == "table"` is unsupported, add it (MySQL: `SHOW CREATE TABLE`; SQLite: `SELECT sql FROM sqlite_master WHERE type='table' AND name=?`; Postgres: assemble from the same introspection used by `DescribeTable`).
- **SQLite duplicate (S3)** needs `sqlite_master.sql` rewrite — implemented in the app layer using `TableDDL` output + a name substitution on the first identifier, executed as `CREATE …; INSERT … SELECT`.

### 5.3 Engine matrix

| Action | MySQL/MariaDB | PostgreSQL | SQLite |
|---|---|---|---|
| Truncate | `TRUNCATE TABLE` (implicit commit — warn if a grid transaction is open) | `TRUNCATE` + optional `RESTART IDENTITY`/`CASCADE` | **Hidden** — use Empty |
| Empty | `DELETE FROM` | `DELETE FROM` | `DELETE FROM` (+ `sqlite_sequence` reset, S5) |
| Drop table | `DROP TABLE` | `DROP TABLE` + optional `CASCADE` | `DROP TABLE` |
| Rename | via `AlterTable` rename op (`RENAME TO`) | same | same |
| Duplicate | `CREATE TABLE … LIKE` (+ `INSERT…SELECT`) | `CREATE TABLE (LIKE … INCLUDING ALL)` (+ `INSERT…SELECT`) | schema-sql rewrite (+ `INSERT…SELECT`) |
| Copy CREATE | `SHOW CREATE TABLE` | assembled from catalogs | `sqlite_master.sql` |
| Drop database | `DROP DATABASE` | `DROP DATABASE` (non-current DB only) | **Hidden** |

### 5.4 Interaction with open state

- **Drop table:** close its data/structure tabs; if it was `activeTable`, fall back to the overview.
- **Rename:** update tab identity in place if cheap; otherwise close + reopen at the new name (preserving the data/structure sub-tab).
- **Truncate/Empty:** if the table's data tab is open, refetch rows; reset the grid's pagination.
- **Open transaction** (`TransactionBar`): block Truncate on MySQL with a "commit or roll back first" message (implicit commit would silently commit the user's pending edits); Postgres truncate is transactional and may proceed.
- **AI schema context:** row counts changed by truncate don't matter, but **drop/rename/duplicate** make `~/Library/Application Support/Bigphant/context/<connID>/<db>.md` stale — after a schema op, if AI is enabled for this database, toast a one-click "Regenerate AI context" action (calls existing `GenerateDBContext`).

---

## 6. Menu layout

```
┌ table row (sidebar / overview) ─────┐        ┌ database selector ──────────┐
│ Open                                │        │ Copy name                   │
│ Open Structure                      │        │ Refresh                     │
│ ─────────────────────────────       │        │ ──────────────────────────  │
│ Copy name                           │        │ New database…               │
│ Copy qualified name                 │        │ Drop database…         🔴   │
│ Copy CREATE statement               │        └─────────────────────────────┘
│ Copy SELECT statement          (S6) │
│ ─────────────────────────────       │        Confirm tiers:
│ Export            ▸  CSV / JSON     │        • Empty/Truncate → DestructiveOpModal
│ ─────────────────────────────       │          (+ row-count hint, + PG options)
│ Rename…                             │        • Drop table / Drop database →
│ Duplicate…                          │          TypeNameConfirmModal (input must
│ ─────────────────────────────       │          equal object name to enable button)
│ Empty                          🔴   │
│ Truncate                       🔴   │  ← hidden on SQLite
│ Drop…                          🔴   │
└─────────────────────────────────────┘
```

New dialogs, in `frontend/src/components/`:
- `TypeNameConfirmModal.tsx` — generic (used for drop table + drop database); shows the server-built SQL (from the `ConfirmationRequired` payload), the typed-name input, and the optional CASCADE checkbox (S2).
- `RenameTableDialog.tsx` / `DuplicateTableDialog.tsx` — name input with live `ValidateIdentifier`-equivalent client hint (server remains authoritative); duplicate adds the with-data toggle (S3).

License-gated items behave like elsewhere: the backend returns the license error, the frontend maps it to the existing `PaywallModal`.

---

## 7. Edge cases

- **Postgres drop-current-database:** the server refuses. Detect up front (name == connected database) and disable the item with a tooltip ("Connect to another database to drop this one") rather than round-tripping to fail.
- **FK-protected drop/truncate:** engine error surfaces verbatim in the toast (with `AppError.Code`), per PRD; no pre-flight dependency scan.
- **Name collisions on rename/duplicate:** let the engine reject; show verbatim error; keep the dialog open with the input preserved.
- **Read-only edit mode / AI read-only pool:** all methods hit `requireWrite`; menu items stay visible but the action errors with the standard read-only message (consistent with grid edits today).
- **Identifiers with quotes/backticks:** covered by `ValidateIdentifier` + dialect quoting server-side; the frontend copy-name helpers must use the same escaping rules for display strings only.
- **Overview and sidebar simultaneously visible:** both consume the same `tables` state in `Workspace`; a single `ListTables` refresh after any op updates both.

---

## 8. Build sequence

1. `internal/sqlbuilder/tableops.go` + tests (dialect matrix, identifier validation, options). Tests required — this is `sqlbuilder`, the PoC's designated test surface.
2. `app_tableops.go` methods with gates + `ConfirmationRequired` wiring; `TableDDL` engine audit/support for `kind == "table"`.
3. `TableActionsMenu` shared component; replace both inline menus; delete client `quoteIdent`s; route create-database through `App.CreateDatabase`.
4. `TypeNameConfirmModal`, `RenameTableDialog`, `DuplicateTableDialog`; truncate-options in `DestructiveOpModal` (PG only).
5. Database selector menu + `DropDatabase`.
6. Post-op bookkeeping: tab close/retarget, refresh, AI-context regenerate toast.
7. Should-haves (S1–S6) as they fit.

---

## 9. Open questions

1. **PRD §4 amendment sign-off** — this spec assumes drop-database moves in scope like create-database did in v0.5.0. Confirm before step 5; steps 1–4 don't depend on it.
2. **Rename via `AlterTable` vs dedicated builder** — the thin-wrapper approach reuses the existing rename op and its dialect handling; only revisit if the wrapper's request-shaping gets awkward.
3. **Should `Empty` also appear on MySQL/Postgres** (as the transaction-safe alternative to Truncate), or only on SQLite? This spec says **show it everywhere** (M2) — it's genuinely useful when a transaction is open — but cutting it to SQLite-only is a one-line change if the menu feels crowded.
