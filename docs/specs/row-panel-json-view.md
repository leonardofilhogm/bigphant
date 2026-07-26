# Spec — JSON View in the Row Panel (Right Sidebar)

**Status:** Proposed
**Owner:** TBD
**Parent contract:** `docs/prd.md` (§3 Browsing/Editing, §8 Wails methods — none added). Frontend-only change, plus one optional `settings.json` field (S2).
**Scope:** The right-side row panel (`frontend/src/components/VerticalRowPanel.tsx`, the Sheet opened by clicking a row in the data grid). Adds a **Form | JSON** toggle: the current field list stays the default; JSON mode renders — and edits — the same row as a single JSON document. Does **not** touch the data grid itself, the SQL editor, or any backend method.

---

## 1. Summary

Add a two-state toggle to the row panel header: **Form** (the current vertical field list) and **JSON** (the selected row serialized as a pretty-printed JSON object keyed by column name, shown in a CodeMirror editor with JSON syntax highlighting). Both modes are views over the same draft state: edits carry across the toggle, and **Save** goes through the exact same `onSave` path (`UPDATE` keyed by PK, or `INSERT` when adding a row). A **Copy JSON** button copies the document to the clipboard.

This is the standard "row as JSON" affordance from TablePlus / Beekeeper, and it makes three things dramatically easier: inspecting wide rows, copying a row into an API test or bug report, and editing rows whose interesting content lives in JSON/JSONB columns.

---

## 2. Motivation

- **Wide rows read badly as forms.** A 40-column row is a scroll marathon in the field list; as JSON it's one screenful with searchable text (CodeMirror ⌘F).
- **JSON columns deserve a JSON editor.** Today an object-typed value gets a bare 4-row `Textarea` (`VerticalRowPanel.tsx:113-119`) with no highlighting or validation. In JSON mode the nested value is part of one highlighted, brace-matched document.
- **Copy-row-as-JSON is a constant need** (seeding fixtures, pasting into HTTP clients, sharing a record in a bug report). Today the only path is manual reconstruction or exporting the whole table.
- **Cheap to build.** CodeMirror is already a dependency (`@uiw/react-codemirror`, used by the SQL editor); only `@codemirror/lang-json` (~3 KB) is new. Zero backend changes.

---

## 3. Current State

| Layer | File | State |
|---|---|---|
| Row panel | `frontend/src/components/VerticalRowPanel.tsx` | Sheet, 380 px, form-only. Draft state is `Record<string, string \| null>`; `toEditable` already `JSON.stringify`s object values (`:30-34`). **The draft model is reusable as-is.** |
| Panel mount | `frontend/src/pages/TableView.tsx:803` | Panel rendered only when `!readOnly` — rows of SQL **views** / read-only connections can't be inspected in the panel at all. **Gap (S1).** |
| Save path | `TableView.tsx:324-374` `savePanel` | INSERT omits blank/null fields (column defaults apply); UPDATE sends non-PK fields. **Reused verbatim — JSON mode only changes how the draft is produced.** |
| Editor infra | `frontend/package.json:13-14` | `@uiw/react-codemirror` + `lang-sql` present; `@codemirror/lang-json` **not installed**. |
| Settings | `internal/settings/store.go:17`, `api.getSettings/saveSettings` | `theme` already persisted in `settings.json`; same mechanism carries the view-mode preference (S2). |
| Wire format of row values | `FetchRows` → `ResultSet.rows` (`unknown[][]`) | JSON columns arrive as objects (the form's `isJson` check relies on this). Exact wire form of BLOB and BIGINT values **to be verified during build** — see §7. |

**Conclusion:** everything hard already exists (draft model, save path, CodeMirror, settings). The work is one new dependency, a `JsonRowEditor` subcomponent, and a serialize/diff utility with clear value-mapping rules.

---

## 4. Requirements

### 4.1 Must Have

- **M1 — Toggle.** A segmented **Form | JSON** control in the Sheet header (visual style of `SubTabs`). Default: **Form**. The toggle state lives in the panel and survives switching rows while the panel is open.
- **M2 — JSON rendering.** JSON mode shows one object: keys are column names **in table column order**, values per the mapping in M4. Pretty-printed, 2-space indent, rendered in CodeMirror with `lang-json`, brace matching, and the same light/dark theming as the SQL editor. All columns appear regardless of the grid's Column Picker visibility set (the panel is the "full row" view — same as Form mode today).
- **M3 — JSON editing.** The document is editable. On **Save**: parse → validate → diff against the originally rendered document → produce a `Record<string, string | null>` containing **only changed fields** → hand to the existing `onSave`. Rules:
  - Parse error: Save disabled, inline error line under the editor ("Invalid JSON: …" with position). No toast spam while typing.
  - Keys must be a subset of the table's columns; unknown keys → Save disabled with a naming error. Missing keys mean "unchanged" (not "set NULL").
  - PK fields: changes ignored on UPDATE (same as the form's disabled PK inputs); editable on INSERT (`isNew`).
- **M4 — Value mapping** (symmetric with the form's `toEditable`, so both modes produce identical drafts):

  | Row value (wire) | JSON document shows | On save, JSON value → draft |
  |---|---|---|
  | `null` | `null` | `null` (NULL) |
  | string | string (as-is) | string as-is |
  | number / bool | number / bool | `String(value)` |
  | object / array (JSON column) | embedded **nested JSON**, not a quoted string | `JSON.stringify(value)` |

- **M5 — Copy JSON.** A copy button in the panel header (both modes) that copies the current document — including unsaved edits — to the clipboard, with the existing toast pattern.
- **M6 — Edits carry across the toggle.** Form ⇄ JSON both project the shared draft. Toggling from JSON with an unparseable document blocks the switch with the same inline error (no silent data loss).
- **M7 — Add-row works in JSON mode.** "Add row" (panel edit mode) pre-seeds a skeleton `{ "col": null, … }` for every column; on save, `null`/empty fields are omitted exactly as `savePanel` does today so column defaults and auto-increment apply.

### 4.2 Should Have

- **S1 — Read-only inspection.** Mount the panel when `readOnly` too (`TableView.tsx:803` condition removed): Form inputs disabled, JSON editor read-only, Save hidden, Copy JSON available. This is the biggest practical win for SQL views.
- **S2 — Persist the preferred mode.** New `settings.json` field `row_panel_view: "form" | "json"` (Go: `internal/settings/store.go` + regenerated bindings), written on toggle, read on panel mount — same lifecycle as `theme`.
- **S3 — Search parity.** Form mode keeps the field-filter input; JSON mode relies on CodeMirror's built-in search (⌘F scoped to the editor). The filter input is hidden in JSON mode rather than half-working.
- **S4 — Dirty hint.** In JSON mode, a muted "*n* fields changed" line near Save (computed from the diff), replacing the form's per-field amber highlight.

### 4.3 Could Have (deferred)

- **C1** — Multi-select → read-only **JSON array** view of all selected rows + Copy. (Needs a different entry point than row click; design later.)
- **C2** — "Copy row as JSON" in a future data-grid row context menu (pairs with the table-context-actions spec's copy family).
- **C3** — Schema-aware hints (type annotations per key as CodeMirror tooltips from `DescribeTable`).

### 4.4 Non-Goals

- **No whole-grid JSON mode.** The tab's main area stays the data grid; JSON is a per-row lens in the side panel. (If a full result-set JSON view is ever wanted, it's a separate spec on `TableView`/`SqlEditor`.)
- No backend or engine changes; no new Wails methods.
- No schema validation of JSON-column *contents* (the DB remains the validator; its error surfaces verbatim per PRD).
- No editing several rows at once through JSON.

---

## 5. Design

### 5.1 Components

```
VerticalRowPanel (owns: mode, draft, search)
├── SheetHeader: title · [Form | JSON] toggle · Copy-JSON button
├── mode === "form" → existing field list (extracted to <RowForm/>, unchanged behavior)
└── mode === "json" → <JsonRowEditor
        doc={serializeDraft(columns, draft, originalRow)}
        readOnly={readOnly}
        onChange={setJsonText}
        error={parseOrKeyError} />
```

New utility module `frontend/src/lib/rowJson.ts`:

```ts
buildRowDoc(columns: Column[], row: unknown[]): string          // canonical original document (M2/M4)
draftToDoc(columns: Column[], draft: Draft): string             // projects current edits into JSON (M6)
docToDraftDiff(doc: string, columns: Column[], original: string):
  { changed: Record<string, string | null> } | { error: string } // parse + validate + diff (M3)
```

Diffing compares parsed values (deep-equal for objects) against the parsed **original** document, not string equality — reformatting/whitespace edits produce an empty diff and a no-op Save.

### 5.2 Sheet header sketch

```
┌─ Edit row ──────────────────────────── ⧉ ── ✕ ─┐
│ Saving generates an UPDATE keyed by the PK.    │
│ ┌──────┬──────┐                                │
│ │ Form │ JSON │   ← segmented toggle           │
│ └──────┴──────┘                                │
│ {                                              │
│   "id": 42,                       ← PK, locked │
│   "email": "ada@example.com",                  │
│   "prefs": { "theme": "dark" },   ← nested     │
│   "deleted_at": null                           │
│ }                                              │
│ ⚠ 2 fields changed (S4)                        │
│                         [ Cancel ] [ Save ]    │
└────────────────────────────────────────────────┘
```

### 5.3 Persistence (S2)

`internal/settings/store.go`: add `RowPanelView string \`json:"row_panel_view"\`` (empty = "form"). No migration needed — zero value falls back to the default. Frontend reads it once in `TableView`/panel mount and writes on toggle via the existing `saveSettings`.

---

## 6. Edge cases

- **Big integers.** JS `JSON.parse` loses precision beyond 2^53. Rule: values that arrive from the wire as **strings stay strings** in the document (never coerced to numbers), and the diff never rewrites an unchanged field — so a lossy value can only be sent if the user actually edits that field. Verify during build how the Go layer marshals BIGINT/DECIMAL (see §7); if they arrive as JS numbers, render them via the raw wire token if feasible, else document the 2^53 caveat in the panel's description line.
- **BLOB/binary columns.** Go `[]byte` marshals to base64 — displayed as an opaque string; editing it writes the string back exactly like the form's `Input` would today. No special handling; not worse than the status quo.
- **Duplicate keys in the edited document.** `JSON.parse` keeps the last occurrence — acceptable; the diff operates on the parsed result.
- **String values that look like JSON.** Only values that are *objects on the wire* are embedded as nested JSON (same `typeof === "object"` test the form uses); a `TEXT` column containing `"{…}"` stays a quoted string and round-trips unchanged.
- **NULL vs `"null"`.** JSON `null` → SQL NULL; the string `"null"` stays a string. The form's NULL-pill semantics map 1:1.
- **No primary key.** Same restriction as the form: Save on UPDATE errors with the existing "No primary key" toast; JSON mode adds nothing new.
- **Row changes under the panel** (refresh/pagination): panel already resets draft on `row` change (`VerticalRowPanel.tsx:49-56`); JSON mode re-serializes on the same effect — unsaved JSON edits are discarded exactly like unsaved form edits are today.

---

## 7. Build sequence

1. Add `@codemirror/lang-json`; verify wire formats (BIGINT, DECIMAL, BLOB, DATE) with a probe table on all three engines — this pins down M4's mapping table before any code depends on it.
2. `frontend/src/lib/rowJson.ts` (`buildRowDoc` / `draftToDoc` / `docToDraftDiff`) — pure functions, unit-testable if a frontend test rig ever lands; until then covered by the manual matrix in step 5.
3. `JsonRowEditor` + header toggle + Copy JSON in `VerticalRowPanel`; extract `RowForm` unchanged.
4. S1 (read-only mount) and S2 (settings field + bindings regen via `wails dev`).
5. Manual verification matrix: nested JSON edit, NULL round-trip, PK lock, add-row skeleton with defaults, big-int no-touch round-trip, read-only view row, light/dark themes.

---

## 8. Open questions

1. **Default mode** — this spec says Form (matches current behavior, least surprise). Flip the default to JSON only if usage says otherwise; S2 makes it sticky either way.
2. **Should the Column Picker's visibility set filter the JSON document?** Spec says no (panel = full row). Revisit if wide-table users ask for it.
3. **Multi-row JSON array view (C1)** — worth pulling forward if Copy JSON sees heavy use; needs its own entry point (e.g. a "View selection as JSON" action next to Duplicate/Delete in the bottom bar).
