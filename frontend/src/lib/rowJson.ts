// Pure functions backing the row panel's JSON view (docs/specs/row-panel-json-view.md).
// Draft values are always string | null (the shared model the Form already
// uses); these functions translate between that draft and a pretty-printed
// JSON document per the M4 value-mapping table.
import type { Column } from "@/lib/types"

export type Draft = Record<string, string | null>

function toDocValue(wireValue: unknown): unknown {
  return wireValue === undefined ? null : wireValue
}

/** The row as it canonically looks on the wire, one key per column in table
 * order — the diff baseline (M3) and the JSON view's initial document (M2). */
export function buildRowDoc(columns: Column[], row: unknown[]): string {
  const obj: Record<string, unknown> = {}
  columns.forEach((c, i) => {
    obj[c.name] = toDocValue(row[i])
  })
  return JSON.stringify(obj, null, 2)
}

/**
 * Projects the current draft (possibly edited via the Form) into a JSON
 * document, so toggling Form → JSON carries edits across (M6). `row` supplies
 * the original wire type per column so numbers/booleans/JSON objects render
 * unquoted/nested instead of as opaque strings. For a brand-new row (isNew),
 * there's no original wire type to key off — an untouched ("") field renders
 * as the M7 `null` skeleton and anything typed round-trips as a plain string.
 */
export function draftToDoc(columns: Column[], draft: Draft, row: unknown[], isNew = false): string {
  const obj: Record<string, unknown> = {}
  columns.forEach((c, i) => {
    const draftVal = draft[c.name] ?? null
    if (draftVal === null) {
      obj[c.name] = null
      return
    }
    if (isNew) {
      obj[c.name] = draftVal === "" ? null : draftVal
      return
    }
    const wireVal = row[i]
    if (wireVal !== null && wireVal !== undefined && typeof wireVal === "object") {
      try {
        obj[c.name] = JSON.parse(draftVal)
      } catch {
        obj[c.name] = draftVal
      }
    } else if (typeof wireVal === "number") {
      const n = Number(draftVal)
      obj[c.name] = Number.isNaN(n) ? draftVal : n
    } else if (typeof wireVal === "boolean") {
      obj[c.name] = draftVal === "true" ? true : draftVal === "false" ? false : draftVal
    } else {
      obj[c.name] = draftVal
    }
  })
  return JSON.stringify(obj, null, 2)
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((v, i) => deepEqual(v, b[i]))
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const ak = Object.keys(a as Record<string, unknown>)
    const bk = Object.keys(b as Record<string, unknown>)
    if (ak.length !== bk.length) return false
    return ak.every((k) => deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
  }
  return false
}

// M4's "on save" column: JSON value → draft string, independent of the
// original wire type (the parsed value's own type is authoritative here).
function valueToDraft(v: unknown): string | null {
  if (v === null || v === undefined) return null
  if (typeof v === "string") return v
  if (typeof v === "number" || typeof v === "boolean") return String(v)
  return JSON.stringify(v)
}

type ParsedDoc = { value: Record<string, unknown> } | { error: string }

function parseDoc(doc: string, columns: Column[]): ParsedDoc {
  let parsed: unknown
  try {
    parsed = JSON.parse(doc)
  } catch (e) {
    return { error: `Invalid JSON: ${e instanceof Error ? e.message : String(e)}` }
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { error: "Document must be a JSON object" }
  }
  const columnNames = new Set(columns.map((c) => c.name))
  const unknownKeys = Object.keys(parsed as Record<string, unknown>).filter((k) => !columnNames.has(k))
  if (unknownKeys.length > 0) {
    return { error: `Unknown column${unknownKeys.length > 1 ? "s" : ""}: ${unknownKeys.join(", ")}` }
  }
  return { value: parsed as Record<string, unknown> }
}

/**
 * Parses `doc`, validates it (M3: parse errors, unknown-key naming errors),
 * and diffs it against `original` (buildRowDoc's canonical/skeleton
 * document) to produce only the changed fields. Keys absent from `doc` mean
 * "unchanged", not "set NULL". PK columns are excluded from the diff on
 * UPDATE (!isNew) — same rule as the form's disabled PK inputs; they stay
 * editable (and diffable) on INSERT.
 */
export function docToDraftDiff(
  doc: string,
  columns: Column[],
  original: string,
  primaryKey: string[],
  isNew: boolean
): { changed: Draft } | { error: string } {
  const parsed = parseDoc(doc, columns)
  if ("error" in parsed) return parsed
  const originalParsed = JSON.parse(original) as Record<string, unknown>
  const changed: Draft = {}
  for (const [k, v] of Object.entries(parsed.value)) {
    if (!isNew && primaryKey.includes(k)) continue
    if (!(k in originalParsed) || !deepEqual(v, originalParsed[k])) {
      changed[k] = valueToDraft(v)
    }
  }
  return { changed }
}
