// `;` statement splitter — docs/specs/sql-editor-statement-splitting.md (M1).
// Single-pass state machine over the raw doc text; offsets are UTF-16 (JS
// string) indices, so CodeMirror decorations need no translation layer.
// Keep this file's rule set in sync with internal/sqlbuilder/split.go (M7) —
// the two implementations share the same test corpus by design.

export type SqlDriver = "mysql" | "postgres" | "sqlite"

export interface StatementSpan {
  from: number
  to: number
  text: string
}

type State =
  | "code"
  | "squote"
  | "dquote"
  | "backtick"
  | "bracket"
  | "line_comment"
  | "block_comment"
  | "dollar_quote"

// Matches a Postgres dollar-quote opening delimiter ($$ or $tag$) starting at
// `start` (text[start] === "$"). Returns the delimiter or null if `$` isn't
// followed by a valid tag and a closing `$` (e.g. a `$1` placeholder).
function matchDollarTag(text: string, start: number): string | null {
  let j = start + 1
  while (j < text.length && /[A-Za-z0-9_]/.test(text[j])) j++
  if (j < text.length && text[j] === "$") return text.slice(start, j + 1)
  return null
}

export function splitStatements(text: string, driver: SqlDriver): StatementSpan[] {
  const spans: StatementSpan[] = []
  const n = text.length

  let state: State = "code"
  let blockDepth = 0
  let dollarTag: string | null = null
  // Forces backslash-escaping inside a '...' string: always for MySQL's
  // default sql_mode, and for a Postgres E'...' string regardless of
  // standard_conforming_strings.
  let squoteBackslash = false
  let chunkStart = 0
  let hasContent = false

  function pushChunk(end: number) {
    if (hasContent) {
      const raw = text.slice(chunkStart, end)
      const from = chunkStart + (raw.length - raw.trimStart().length)
      const trimmed = raw.trim()
      if (trimmed.length > 0) spans.push({ from, to: from + trimmed.length, text: trimmed })
    }
    chunkStart = end + 1
    hasContent = false
  }

  let i = 0
  while (i < n) {
    const c = text[i]
    const c2 = i + 1 < n ? text[i + 1] : ""

    switch (state) {
      case "code":
        if (c === ";") {
          pushChunk(i)
          i++
        } else if (c === "'") {
          state = "squote"
          squoteBackslash = driver === "mysql"
          hasContent = true
          i++
        } else if (driver === "postgres" && (c === "e" || c === "E") && c2 === "'") {
          state = "squote"
          squoteBackslash = true
          hasContent = true
          i += 2
        } else if (c === '"') {
          state = "dquote"
          hasContent = true
          i++
        } else if (driver === "mysql" && c === "`") {
          state = "backtick"
          hasContent = true
          i++
        } else if (driver === "sqlite" && c === "[") {
          state = "bracket"
          hasContent = true
          i++
        } else if (c === "-" && c2 === "-") {
          state = "line_comment"
          i += 2
        } else if (driver === "mysql" && c === "#") {
          state = "line_comment"
          i++
        } else if (c === "/" && c2 === "*") {
          state = "block_comment"
          blockDepth = 1
          i += 2
        } else if (driver === "postgres" && c === "$" && matchDollarTag(text, i)) {
          const tag = matchDollarTag(text, i)!
          state = "dollar_quote"
          dollarTag = tag
          hasContent = true
          i += tag.length
        } else {
          if (!/\s/.test(c)) hasContent = true
          i++
        }
        break

      case "squote":
        if (squoteBackslash && c === "\\") {
          i += 2
        } else if (c === "'") {
          if (c2 === "'") {
            i += 2
          } else {
            state = "code"
            i++
          }
        } else {
          i++
        }
        break

      case "dquote":
        if (driver === "mysql" && c === "\\") {
          i += 2
        } else if (c === '"') {
          if (c2 === '"') {
            i += 2
          } else {
            state = "code"
            i++
          }
        } else {
          i++
        }
        break

      case "backtick":
        if (c === "`") {
          if (c2 === "`") {
            i += 2
          } else {
            state = "code"
            i++
          }
        } else {
          i++
        }
        break

      case "bracket":
        if (c === "]") {
          state = "code"
          i++
        } else {
          i++
        }
        break

      case "line_comment":
        if (c === "\n") state = "code"
        i++
        break

      case "block_comment":
        if (driver === "postgres" && c === "/" && c2 === "*") {
          blockDepth++
          i += 2
        } else if (c === "*" && c2 === "/") {
          blockDepth--
          i += 2
          if (blockDepth <= 0) state = "code"
        } else {
          i++
        }
        break

      case "dollar_quote":
        if (dollarTag && text.startsWith(dollarTag, i)) {
          i += dollarTag.length
          state = "code"
          dollarTag = null
        } else {
          i++
        }
        break
    }
  }

  // Unterminated string/comment/dollar-quote: state never returns to "code",
  // so any trailing ";" inside it was never treated as a boundary — the rest
  // of the doc is folded into one final statement, per spec.
  pushChunk(n)

  return spans
}
