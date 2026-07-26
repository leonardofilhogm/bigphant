package sqlbuilder

import "strings"

type splitState int

const (
	stCode splitState = iota
	stSquote
	stDquote
	stBacktick
	stBracket
	stLineComment
	stBlockComment
	stDollarQuote
)

// SplitStatements splits sql into individual statements on `;` boundaries
// that fall outside strings, identifiers, comments, and (Postgres)
// dollar-quoted bodies. Mirrors frontend/src/lib/sqlSplit.ts (M1) — keep the
// two implementations and their test corpora in sync; see
// docs/specs/sql-editor-statement-splitting.md §7. Conservative: an
// unterminated string/comment/dollar-quote folds everything to EOF into one
// statement rather than guessing a split. Empty/whitespace/comment-only
// segments are dropped.
func SplitStatements(sql string, d Dialect) []string {
	isMySQL, isPostgres, isSQLite := dialectKind(d)

	var stmts []string
	state := stCode
	blockDepth := 0
	dollarTag := ""
	squoteBackslash := false

	n := len(sql)
	chunkStart := 0
	hasContent := false

	pushChunk := func(end int) {
		if hasContent {
			if trimmed := strings.TrimSpace(sql[chunkStart:end]); trimmed != "" {
				stmts = append(stmts, trimmed)
			}
		}
		chunkStart = end + 1
		hasContent = false
	}

	for i := 0; i < n; {
		c := sql[i]
		var c2 byte
		if i+1 < n {
			c2 = sql[i+1]
		}

		switch state {
		case stCode:
			switch {
			case c == ';':
				pushChunk(i)
				i++
			case c == '\'':
				state = stSquote
				squoteBackslash = isMySQL
				hasContent = true
				i++
			case isPostgres && (c == 'e' || c == 'E') && c2 == '\'':
				state = stSquote
				squoteBackslash = true
				hasContent = true
				i += 2
			case c == '"':
				state = stDquote
				hasContent = true
				i++
			case isMySQL && c == '`':
				state = stBacktick
				hasContent = true
				i++
			case isSQLite && c == '[':
				state = stBracket
				hasContent = true
				i++
			case c == '-' && c2 == '-':
				state = stLineComment
				i += 2
			case isMySQL && c == '#':
				state = stLineComment
				i++
			case c == '/' && c2 == '*':
				state = stBlockComment
				blockDepth = 1
				i += 2
			case isPostgres && c == '$':
				if tag, ok := matchDollarTag(sql, i); ok {
					state = stDollarQuote
					dollarTag = tag
					hasContent = true
					i += len(tag)
				} else {
					hasContent = true
					i++
				}
			default:
				if !isSQLSpace(c) {
					hasContent = true
				}
				i++
			}

		case stSquote:
			switch {
			case squoteBackslash && c == '\\':
				i += 2
			case c == '\'':
				if c2 == '\'' {
					i += 2
				} else {
					state = stCode
					i++
				}
			default:
				i++
			}

		case stDquote:
			switch {
			case isMySQL && c == '\\':
				i += 2
			case c == '"':
				if c2 == '"' {
					i += 2
				} else {
					state = stCode
					i++
				}
			default:
				i++
			}

		case stBacktick:
			if c == '`' {
				if c2 == '`' {
					i += 2
				} else {
					state = stCode
					i++
				}
			} else {
				i++
			}

		case stBracket:
			if c == ']' {
				state = stCode
				i++
			} else {
				i++
			}

		case stLineComment:
			if c == '\n' {
				state = stCode
			}
			i++

		case stBlockComment:
			switch {
			case isPostgres && c == '/' && c2 == '*':
				blockDepth++
				i += 2
			case c == '*' && c2 == '/':
				blockDepth--
				i += 2
				if blockDepth <= 0 {
					state = stCode
				}
			default:
				i++
			}

		case stDollarQuote:
			if dollarTag != "" && strings.HasPrefix(sql[i:], dollarTag) {
				i += len(dollarTag)
				state = stCode
				dollarTag = ""
			} else {
				i++
			}
		}
	}

	pushChunk(n)
	return stmts
}

// matchDollarTag matches a Postgres dollar-quote opening delimiter ($$ or
// $tag$) at sql[start] (sql[start] == '$').
func matchDollarTag(sql string, start int) (string, bool) {
	j := start + 1
	for j < len(sql) && isTagByte(sql[j]) {
		j++
	}
	if j < len(sql) && sql[j] == '$' {
		return sql[start : j+1], true
	}
	return "", false
}

func isTagByte(b byte) bool {
	return (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z') || (b >= '0' && b <= '9') || b == '_'
}

func isSQLSpace(b byte) bool {
	switch b {
	case ' ', '\t', '\n', '\r', '\v', '\f':
		return true
	}
	return false
}

func dialectKind(d Dialect) (isMySQL, isPostgres, isSQLite bool) {
	switch d.(type) {
	case MySQLDialect:
		return true, false, false
	case PostgresDialect:
		return false, true, false
	case SQLiteDialect:
		return false, false, true
	default:
		return false, false, false
	}
}
