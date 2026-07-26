import { describe, expect, it } from "vitest"

import { splitStatements, type SqlDriver } from "./sqlSplit"

// Shared corpus with internal/sqlbuilder/split_test.go (M1/M7) — keep the
// two lists in sync; see docs/specs/sql-editor-statement-splitting.md §7.
const noSplitCases: { name: string; driver: SqlDriver; sql: string }[] = [
  { name: "single-quote string", driver: "mysql", sql: "SELECT 'a;b'" },
  { name: "double-quote string (pg)", driver: "postgres", sql: 'SELECT "a;b"' },
  { name: "backtick ident (mysql)", driver: "mysql", sql: "SELECT `a;b`" },
  { name: "double-quote bracket ident (sqlite)", driver: "sqlite", sql: 'SELECT "a;b"' },
  { name: "bracket ident (sqlite)", driver: "sqlite", sql: "SELECT [a;b]" },
  { name: "line comment --", driver: "mysql", sql: "SELECT 1 -- x; y" },
  { name: "line comment #", driver: "mysql", sql: "SELECT 1 # x; y" },
  { name: "block comment", driver: "postgres", sql: "SELECT 1 /* a;b */" },
  {
    name: "dollar-quoted function body (pg)",
    driver: "postgres",
    sql: "DO $$ BEGIN SELECT 1; END $$;",
  },
  { name: "tagged dollar-quote (pg)", driver: "postgres", sql: "SELECT $fn$a;b$fn$;" },
  { name: "escaped single-quote doubling", driver: "postgres", sql: "SELECT 'it''s; fine'" },
  { name: "mysql backslash escape in string", driver: "mysql", sql: "SELECT 'a\\';b'" },
  { name: "nested block comment (pg)", driver: "postgres", sql: "SELECT /* a /* b */ c;d */ 1" },
  { name: "trailing semicolon, no phantom", driver: "mysql", sql: "SELECT 1;" },
  { name: "unterminated string folds to EOF", driver: "mysql", sql: "SELECT 'a;b" },
]

const splitCases: {
  name: string
  driver: SqlDriver
  sql: string
  want: string[]
}[] = [
  {
    name: "two selects",
    driver: "mysql",
    sql: "SELECT 1;SELECT 2",
    want: ["SELECT 1", "SELECT 2"],
  },
  {
    name: "comment-only line between statements dropped",
    driver: "mysql",
    sql: "SELECT 1;\n-- noop\n;SELECT 2;",
    want: ["SELECT 1", "SELECT 2"],
  },
  {
    name: "no phantom trailing statement",
    driver: "postgres",
    sql: "SELECT 1; SELECT 2;   ",
    want: ["SELECT 1", "SELECT 2"],
  },
  {
    name: "three statements",
    driver: "mysql",
    sql: "SELECT 1; UPDATE t SET a=1; DELETE FROM t",
    want: ["SELECT 1", "UPDATE t SET a=1", "DELETE FROM t"],
  },
]

describe("splitStatements — does not split", () => {
  for (const c of noSplitCases) {
    it(c.name, () => {
      const spans = splitStatements(c.sql, c.driver)
      expect(spans.length).toBe(1)
    })
  }
})

describe("splitStatements — splits", () => {
  for (const c of splitCases) {
    it(c.name, () => {
      const spans = splitStatements(c.sql, c.driver)
      expect(spans.map((s) => s.text)).toEqual(c.want)
    })
  }
})

describe("splitStatements — offsets", () => {
  it("from/to slice back to text", () => {
    const sql = "  SELECT 1 ;\n  SELECT 2  "
    const spans = splitStatements(sql, "mysql")
    expect(spans).toHaveLength(2)
    for (const s of spans) {
      expect(sql.slice(s.from, s.to)).toBe(s.text)
    }
  })

  it("empty input yields no spans", () => {
    expect(splitStatements("", "mysql")).toEqual([])
    expect(splitStatements("   \n  ", "mysql")).toEqual([])
    expect(splitStatements(";;;", "mysql")).toEqual([])
  })
})
