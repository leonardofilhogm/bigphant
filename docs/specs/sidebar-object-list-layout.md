# Spec — Sidebar Object List: Row-Count Column & Name Truncation

**Status:** Proposed
**Owner:** TBD
**Parent contract:** `docs/prd.md` (§3 Object browsing). Frontend-only change — no Wails methods, no backend, no settings.
**Scope:** The left sidebar's object list (`frontend/src/components/Sidebar.tsx`): the table rows under **TABLES (n)** and the entity rows under Views/Functions/etc. Fixes the row-count badge overlapping/crowding long table names and makes the name/count layout structurally incapable of colliding. Does **not** touch the database/schema pickers, the filter input, `TableActionsMenu`, or how `row_count` is produced.

---

## 1. Summary

Table rows in the sidebar render `icon | name | row-count` in a flex row. With long names (`agent_conversation_messages`, `model_has_permissions`, …) the count visually collides with the name: sometimes merely jammed against it with no breathing room, sometimes literally painted over by the name's un-clipped tail. This spec turns the count into a **reserved, right-aligned, fixed-minimum-width column** and makes the name cell **hard-clipped** so no text can ever escape into it. The existing middle-truncation behavior (keep the meaningful suffix, tooltip with the full name) is preserved but hardened.

---

## 2. Motivation

- **It reads as a rendering bug.** A DB client's table list is the most-stared-at surface in the app; names running into counts (screenshot: `agent_conversation_messages 0`, `automation_executions 0`) makes the whole product feel broken.
- **Counts are unscannable.** Because the count is just "whatever is left after flex-1", short counts (`0`, `4`, `11`) float at slightly different visual weights next to wide ones (`1.9K`, `691`); a fixed right-aligned column makes the numbers a scannable rail like TablePlus/Beekeeper.
- **The current defense is incomplete by construction.** The overlap can't be fixed by tuning the truncation length — the layout allows a `shrink-0` span to overflow an un-clipped container. Only clipping + a reserved column removes the failure mode.

---

## 3. Current State

| Piece | File | State |
|---|---|---|
| Table row markup | `frontend/src/components/Sidebar.tsx:514-528` | `<button class="flex … gap-2 py-1 pl-2 pr-3 text-xs">` containing icon (`shrink-0`), `<TableLabel>` (`flex-1 min-w-0`), count `<span class="text-muted-foreground shrink-0 tabular-nums text-[10px]">`. The count has **no minimum width, no right-alignment of its own** — it's simply pushed right by the label's `flex-1`. |
| Name truncation | `Sidebar.tsx:631-648` (`TableLabel`) | Names ≤ 12 chars: single `truncate` span. Longer: middle truncation — outer `<span class="flex min-w-0 flex-1">` holding a truncating head + a **`shrink-0` tail** (last 8 chars), plus a full-name tooltip. The outer span has **no `overflow-hidden`**. |
| Entity rows | `Sidebar.tsx:564-580` | Same flex pattern: name `min-w-0 flex-1 truncate`, optional `extra` span `max-w-[40%] truncate`. No middle truncation, no tooltip for clipped names. |
| Count formatting | `frontend/src/lib/format.ts:2-6` (`formatCount`) | `≥1M → "x.xM"`, `≥1K → "x.xK"`, else raw. Widest realistic output today: `"999.9K"` (6 chars); rounding edge `999_950-999_999 → "1000.0K"` (7 chars). |
| Sidebar width | `Sidebar.tsx:308` | Fixed `w-60` (240 px), not resizable. |

### Root cause

Two mechanisms, one visible symptom:

1. **No reserved column, minimal gap.** The label is `flex-1`, so a name that (nearly) fills the row ends exactly `gap-2` (8 px) before the count. At `text-xs`, 8 px is under one character width — names that fit "exactly" look glued to the count even when nothing technically overlaps.
2. **Un-clipped tail can paint over the count.** In `TableLabel`'s long-name branch, the head truncates but the 8-char tail is `shrink-0` inside an outer span with no `overflow-hidden`. When the label box gets narrower than *ellipsis + tail* (wide count, OS font-size/zoom differences, future resizable sidebar), the tail overflows the label box and CSS paints it straight across the gap and over the count. Flex `gap` does not clip overflow.

Fixing (1) without (2) leaves the literal-overlap case; fixing (2) without (1) leaves the jammed-together look. Both are required.

---

## 4. Requirements

### 4.1 Must Have

- **M1 — Reserved count column.** The row-count span becomes a fixed-minimum-width, right-aligned column: `shrink-0 min-w-8 text-right tabular-nums text-[10px] text-muted-foreground` (min-w-8 = 32 px fits `"999.9K"` at 10 px tabular figures). Counts wider than the minimum may grow (they stay `shrink-0`); the name cell absorbs the difference. Result: all counts in a section form one right-aligned rail with a guaranteed ≥ 8 px (`gap-2`) gutter to the name.
- **M2 — Hard-clipped name cell.** The name cell (whatever `TableLabel` renders) must be incapable of painting outside its flex box: add `overflow-hidden` to `TableLabel`'s outer span in the long-name branch (the short-name branch's `truncate` already clips). After M2, the degenerate worst case is a tail clipped flat at the cell edge — never text over the count.
- **M3 — Middle truncation preserved.** Keep the current behavior and constants (`TABLE_NAME_TAIL = 8`, head ellipsizes, tail intact, tooltip with the full name on the right). This spec hardens it (M2); it does not redesign it.
- **M4 — Entity rows get the same guarantees.** In the entity row (`Sidebar.tsx:564-580`): the `extra` span gains `shrink-0 text-right` inside its existing `max-w-[40%] truncate`, and the name span keeps `min-w-0 flex-1 truncate`. Same invariant: the right-side annotation is never touched by the name.
- **M5 — No behavior changes elsewhere.** Click/context-menu targets, active-row styling, section collapse, and the filter all behave exactly as today. This is a CSS/markup-only change inside the row.

### 4.2 Should Have

- **S1 — `formatCount` rounding rollover.** `999_950…999_999` currently renders `"1000.0K"`; roll over to `"1.0M"` instead (and symmetrically, keep `"1000.0"` impossible for the K boundary — `999.5…999` stays raw `"999"`… i.e. compute the suffix *after* rounding). Keeps the column within `min-w-8` in all cases. Unit-testable pure function — add cases to a small `format.test.ts` if the frontend test harness exists, otherwise cover in the QA checklist.
- **S2 — Trim trailing `.0`.** `"2.0K" → "2K"`, `"1.0M" → "1M"`. Narrower column, less noise; matches TablePlus.
- **S3 — Exact count on hover.** The count span gets `title={row_count.toLocaleString()}` (native tooltip is enough; no Radix Tooltip per row) so `1.9K` reveals `1,912`. Zero layout cost.
- **S4 — Active-row contrast.** On the active row (`bg-sidebar-accent`), `text-muted-foreground` counts can fall below comfortable contrast in dark themes. Add `group-data-…`/conditional class so the count uses `text-sidebar-accent-foreground/70` when the row is active. Verify in both themes.

### 4.3 Could Have (deferred)

- **C1 — Hide counts below a width threshold.** Only relevant if a resizable sidebar ever lands (it is out of scope here); the reserved column makes this a one-class change later.
- **C2 — Section-level total row count** in the `TABLES (66)` header tooltip.

### 4.4 Non-Goals

- **No resizable sidebar.** `w-60` stays fixed.
- **No changes to how `row_count` is computed** (engine estimates stay estimates; freshness is a backend concern).
- **No redesign of sections, icons, or the filter.** Purely the name/count row geometry.

---

## 5. Design

Target markup for the table row (`Sidebar.tsx:514-528`), changes marked:

```tsx
<button
  onClick={() => onOpenTable(t.name)}
  className={cn(
    "flex w-full items-center gap-2 rounded py-1 pl-2 pr-3 text-left text-xs transition-colors",
    /* active/hover classes unchanged */
  )}
>
  <Table2 className="text-muted-foreground size-3.5 shrink-0" />
  <TableLabel name={t.name} />
  <span
    title={t.row_count.toLocaleString()}                       {/* S3 */}
    className="text-muted-foreground min-w-8 shrink-0 text-right tabular-nums text-[10px]"
  >                                                            {/* M1 */}
    {formatCount(t.row_count)}
  </span>
</button>
```

`TableLabel` long-name branch (`Sidebar.tsx:640`):

```tsx
<span className="flex min-w-0 flex-1 overflow-hidden">        {/* M2: + overflow-hidden */}
  <span className="min-w-0 truncate">{head}</span>
  <span className="shrink-0">{tail}</span>
</span>
```

`formatCount` after S1+S2 (semantics, not literal code): round to one decimal first, roll the unit up if rounding reached 1000, then strip a trailing `.0`.

**Why `min-w-8` and not a fixed `w-*`:** a fixed width truncates nothing today but would silently clip a future count format; `min-w` + `shrink-0` gives the aligned rail with graceful growth, and the name cell (the only shrinkable element) absorbs it — which is exactly the priority order we want (numbers always legible, names truncate).

---

## 6. Acceptance Criteria / QA Checklist

Test against a Postgres database with the names from the reporting screenshot (or any schema with ≥ 25-char names). Check in **light and dark** themes.

1. `agent_conversation_messages`, `automation_executions`, `model_has_permissions`: visible gap (≥ 8 px) between the last character (or ellipsis) of the name and the count. Zero pixel overlap at 100 % and at macOS "More Space"/"Larger Text" display scaling.
2. All counts in a section right-align to the same rail: `0`, `4`, `11`, `691`, `1.9K` share a right edge and the units column lines up (tabular-nums).
3. A name long enough to truncate shows head-ellipsis + intact 8-char tail (`agent_conv…_messages` shape) and a tooltip with the full name; the tooltip appears on hover after ~400 ms.
4. Force the degenerate case (temporarily set `TABLE_NAME_TAIL = 40` in dev): the tail clips flat at the cell edge — it must **not** paint over the count. Revert.
5. Entity sections (Views etc.): long entity name + `extra` annotation — the annotation stays intact and right-aligned, name truncates.
6. `formatCount` (S1/S2): `0→"0"`, `999→"999"`, `1000→"1K"`, `1912→"1.9K"`, `999949→"999.9K"`, `999950→"1M"`, `1_950_000→"2M"` (given S2), `1_940_000→"1.9M"`.
7. Active row: click a table — the count remains readable against `bg-sidebar-accent` in both themes (S4).
8. No regressions: row click opens the table, right-click opens `TableActionsMenu`, section collapse/expand and the filter behave as before.

---

## 7. Build Notes

- Single-file change for M1–M4 (`Sidebar.tsx`); S1/S2 touch `frontend/src/lib/format.ts` — **check other `formatCount` call sites** (`TableOverview`, workspace stats, …) before changing output shape; the `"2.0K"→"2K"` change is cosmetic-only but shows up everywhere.
- No new dependencies, no binding regeneration, no backend.
- Estimated size: ~20 line diff + tests.
