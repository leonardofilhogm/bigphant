package sqlbuilder

import "fmt"

// TruncateOptions are Postgres-only modifiers for TRUNCATE.
type TruncateOptions struct {
	RestartIdentity bool `json:"restart_identity"`
	Cascade         bool `json:"cascade"`
}

// BuildTruncate builds a TRUNCATE statement. Postgres accepts optional
// RESTART IDENTITY / CASCADE modifiers (S1); MySQL ignores opts (TRUNCATE
// TABLE has no such modifiers). Never called for SQLite — Truncate is hidden
// there in favor of Empty (§5.3 engine matrix).
func BuildTruncate(d Dialect, database, table string, opts TruncateOptions) (string, error) {
	if err := validateTableIdents(database, table); err != nil {
		return "", err
	}
	if _, ok := d.(SQLiteDialect); ok {
		return "", fmt.Errorf("SQLite has no TRUNCATE statement; use Empty instead")
	}
	qtable := d.Qualified(database, table)
	if _, ok := d.(PostgresDialect); ok {
		stmt := "TRUNCATE " + qtable
		if opts.RestartIdentity {
			stmt += " RESTART IDENTITY"
		}
		if opts.Cascade {
			stmt += " CASCADE"
		}
		return stmt, nil
	}
	return "TRUNCATE TABLE " + qtable, nil
}

// BuildEmptyTable builds statement(s) that delete all rows without the
// implicit-commit/DDL semantics of TRUNCATE. For SQLite, a second statement
// resets the autoincrement sequence (S5), matching TRUNCATE semantics
// elsewhere — safe to run unconditionally even when the table has no
// AUTOINCREMENT column, since the DELETE simply matches zero rows.
func BuildEmptyTable(d Dialect, database, table string) ([]string, error) {
	if err := validateTableIdents(database, table); err != nil {
		return nil, err
	}
	qtable := d.Qualified(database, table)
	stmts := []string{"DELETE FROM " + qtable}
	if _, ok := d.(SQLiteDialect); ok {
		stmts = append(stmts, "DELETE FROM sqlite_sequence WHERE name = "+QuoteStringLiteral(table))
	}
	return stmts, nil
}

// BuildDropTable builds a DROP TABLE statement. cascade is Postgres-only
// (S2); other dialects ignore it since they have no such option.
func BuildDropTable(d Dialect, database, table string, cascade bool) (string, error) {
	if err := validateTableIdents(database, table); err != nil {
		return "", err
	}
	stmt := "DROP TABLE " + d.Qualified(database, table)
	if cascade {
		if _, ok := d.(PostgresDialect); ok {
			stmt += " CASCADE"
		}
	}
	return stmt, nil
}

// BuildDuplicateTable builds statements to copy a table's structure (and
// optionally its data) under a new name (S3). MySQL and Postgres have native
// syntax for structure-only copies; SQLite has none, so callers must rewrite
// sqlite_master.sql themselves (see app_tableops.go's DuplicateTable) — this
// function errors for SQLiteDialect rather than silently doing the wrong
// thing.
func BuildDuplicateTable(d Dialect, database, table, newName string, withData bool) ([]string, error) {
	if err := validateTableIdents(database, table); err != nil {
		return nil, err
	}
	if err := ValidateIdentifier(newName); err != nil {
		return nil, err
	}
	qtable := d.Qualified(database, table)
	qnew := d.Qualified(database, newName)
	var stmts []string
	switch d.(type) {
	case MySQLDialect:
		stmts = append(stmts, fmt.Sprintf("CREATE TABLE %s LIKE %s", qnew, qtable))
	case PostgresDialect:
		stmts = append(stmts, fmt.Sprintf("CREATE TABLE %s (LIKE %s INCLUDING ALL)", qnew, qtable))
	default:
		return nil, fmt.Errorf("duplicate table is not supported for this dialect")
	}
	if withData {
		stmts = append(stmts, fmt.Sprintf("INSERT INTO %s SELECT * FROM %s", qnew, qtable))
	}
	return stmts, nil
}

// BuildDropDatabase builds a DROP DATABASE statement. SQLite has no database
// namespace (one file = one database) so this always errors for it; callers
// must hide the menu item entirely rather than relying on this error.
func BuildDropDatabase(d Dialect, name string) (string, error) {
	if err := ValidateIdentifier(name); err != nil {
		return "", err
	}
	if _, ok := d.(SQLiteDialect); ok {
		return "", fmt.Errorf("SQLite has no databases to drop")
	}
	return "DROP DATABASE " + d.QuoteIdent(name), nil
}

func validateTableIdents(database, table string) error {
	if database != "" {
		if err := ValidateIdentifier(database); err != nil {
			return err
		}
	}
	return ValidateIdentifier(table)
}
