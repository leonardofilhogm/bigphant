package sqlbuilder

import (
	"reflect"
	"testing"
)

// Shared corpus with frontend/src/lib/sqlSplit.test.ts (M1/M7) — keep the two
// lists in sync; see docs/specs/sql-editor-statement-splitting.md §7.

func TestSplitStatementsNoSplit(t *testing.T) {
	cases := []struct {
		name string
		d    Dialect
		sql  string
	}{
		{"single-quote string", MySQLDialect{}, "SELECT 'a;b'"},
		{"double-quote string (pg)", PostgresDialect{}, `SELECT "a;b"`},
		{"backtick ident (mysql)", MySQLDialect{}, "SELECT `a;b`"},
		{"double-quote bracket ident (sqlite)", SQLiteDialect{}, `SELECT "a;b"`},
		{"bracket ident (sqlite)", SQLiteDialect{}, "SELECT [a;b]"},
		{"line comment --", MySQLDialect{}, "SELECT 1 -- x; y"},
		{"line comment #", MySQLDialect{}, "SELECT 1 # x; y"},
		{"block comment", PostgresDialect{}, "SELECT 1 /* a;b */"},
		{"dollar-quoted function body (pg)", PostgresDialect{}, "DO $$ BEGIN SELECT 1; END $$;"},
		{"tagged dollar-quote (pg)", PostgresDialect{}, "SELECT $fn$a;b$fn$;"},
		{"escaped single-quote doubling", PostgresDialect{}, "SELECT 'it''s; fine'"},
		{"mysql backslash escape in string", MySQLDialect{}, `SELECT 'a\';b'`},
		{"nested block comment (pg)", PostgresDialect{}, "SELECT /* a /* b */ c;d */ 1"},
		{"trailing semicolon, no phantom", MySQLDialect{}, "SELECT 1;"},
		{"unterminated string folds to EOF", MySQLDialect{}, "SELECT 'a;b"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got := SplitStatements(c.sql, c.d)
			if len(got) != 1 {
				t.Fatalf("got %d statements %v, want 1", len(got), got)
			}
		})
	}
}

func TestSplitStatementsSplit(t *testing.T) {
	cases := []struct {
		name string
		d    Dialect
		sql  string
		want []string
	}{
		{"two selects", MySQLDialect{}, "SELECT 1;SELECT 2", []string{"SELECT 1", "SELECT 2"}},
		{
			"comment-only line between statements dropped",
			MySQLDialect{},
			"SELECT 1;\n-- noop\n;SELECT 2;",
			[]string{"SELECT 1", "SELECT 2"},
		},
		{
			"no phantom trailing statement",
			PostgresDialect{},
			"SELECT 1; SELECT 2;   ",
			[]string{"SELECT 1", "SELECT 2"},
		},
		{
			"three statements",
			MySQLDialect{},
			"SELECT 1; UPDATE t SET a=1; DELETE FROM t",
			[]string{"SELECT 1", "UPDATE t SET a=1", "DELETE FROM t"},
		},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got := SplitStatements(c.sql, c.d)
			if !reflect.DeepEqual(got, c.want) {
				t.Fatalf("got %v want %v", got, c.want)
			}
		})
	}
}

func TestSplitStatementsEmpty(t *testing.T) {
	for _, sql := range []string{"", "   \n  ", ";;;"} {
		if got := SplitStatements(sql, MySQLDialect{}); len(got) != 0 {
			t.Fatalf("SplitStatements(%q) = %v, want empty", sql, got)
		}
	}
}

// The classifier-evasion hole this guard closes (§2): a multi-statement blob
// must never classify as a single innocuous statement.
func TestSplitStatementsGuardsClassifierEvasion(t *testing.T) {
	got := SplitStatements("SELECT 1; DROP TABLE users", MySQLDialect{})
	if len(got) != 2 {
		t.Fatalf("got %v, want 2 statements", got)
	}
	if got[1] != "DROP TABLE users" {
		t.Fatalf("got %q, want %q", got[1], "DROP TABLE users")
	}
}
