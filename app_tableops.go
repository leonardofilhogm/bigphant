package main

import (
	"fmt"
	"regexp"
	"strings"

	"bigphant/internal/apperror"
	"bigphant/internal/dbtypes"
	"bigphant/internal/license"
	"bigphant/internal/sqlbuilder"
)

// --- Copy CREATE (read-only) -------------------------------------------------

// TableDDL returns the canonical CREATE statement for a table. database is
// actually the active namespace (schema for Postgres, database for
// MySQL/SQLite — same convention DescribeTable already uses), passed as both
// the database and schema arguments so each engine picks the one it needs.
func (a *App) TableDDL(database, table string) (string, error) {
	if err := a.requireConn(); err != nil {
		return "", err
	}
	return a.conn.EntityDefinition(database, database, "table", table)
}

// --- Preview endpoints (read-only; no license/write gate) -------------------
//
// Confirm dialogs need to show the exact SQL that will run, but a Go error's
// .Error() string only carries "Code: Message" across the Wails bridge (see
// apperror.Error.Error()) — the SQL never reaches the frontend that way. These
// mirror PreviewAlterTable/AlterTable's split for the same reason.

func (a *App) PreviewTruncateTable(database, table string, opts sqlbuilder.TruncateOptions) (string, error) {
	if err := a.requireConn(); err != nil {
		return "", err
	}
	return sqlbuilder.BuildTruncate(a.alterDialect(), database, table, opts)
}

func (a *App) PreviewEmptyTable(database, table string) ([]string, error) {
	if err := a.requireConn(); err != nil {
		return nil, err
	}
	return sqlbuilder.BuildEmptyTable(a.alterDialect(), database, table)
}

func (a *App) PreviewDropTable(database, table string, cascade bool) (string, error) {
	if err := a.requireConn(); err != nil {
		return "", err
	}
	return sqlbuilder.BuildDropTable(a.alterDialect(), database, table, cascade)
}

func (a *App) PreviewDropDatabase(name string) (string, error) {
	if err := a.requireConn(); err != nil {
		return "", err
	}
	return sqlbuilder.BuildDropDatabase(a.alterDialect(), name)
}

// --- Data destructives — requireWrite only (like DeleteRows) ----------------

// TruncateTable is unconditionally destructive (like DROP, per
// sqlbuilder.Classify), so confirmed gates every call — no need to re-derive
// destructiveness.
func (a *App) TruncateTable(database, table string, opts sqlbuilder.TruncateOptions, confirmed bool) (dbtypes.RawResult, error) {
	if err := a.requireConn(); err != nil {
		return dbtypes.RawResult{}, err
	}
	if err := a.requireWrite(); err != nil {
		return dbtypes.RawResult{}, err
	}
	stmt, err := sqlbuilder.BuildTruncate(a.alterDialect(), database, table, opts)
	if err != nil {
		return dbtypes.RawResult{}, err
	}
	if !confirmed {
		return dbtypes.RawResult{}, apperror.ConfirmationRequired(stmt)
	}
	return a.conn.ExecuteRaw(stmt, database, true, true)
}

func (a *App) EmptyTable(database, table string, confirmed bool) (dbtypes.RawResult, error) {
	if err := a.requireConn(); err != nil {
		return dbtypes.RawResult{}, err
	}
	if err := a.requireWrite(); err != nil {
		return dbtypes.RawResult{}, err
	}
	stmts, err := sqlbuilder.BuildEmptyTable(a.alterDialect(), database, table)
	if err != nil {
		return dbtypes.RawResult{}, err
	}
	if !confirmed {
		return dbtypes.RawResult{}, apperror.ConfirmationRequired(strings.Join(stmts, ";\n"))
	}
	return a.execStatements(database, stmts)
}

// --- Schema ops — FeatModifySchema + requireWrite ---------------------------

// RenameTable is a thin wrapper over AlterTable's existing rename_table op —
// reuses all of its gating, dialect, and execution. Rename is never
// destructive (sqlbuilder.ClassifyAlter), so confirmed is always safe here.
func (a *App) RenameTable(database, table, newName string) (dbtypes.RawResult, error) {
	req := sqlbuilder.AlterTableRequest{
		Database: database,
		Table:    table,
		Ops:      []sqlbuilder.AlterOp{{Kind: "rename_table", NewName: newName}},
	}
	return a.AlterTable(req, true)
}

func (a *App) DuplicateTable(database, table, newName string, withData bool) (dbtypes.RawResult, error) {
	if err := a.requireConn(); err != nil {
		return dbtypes.RawResult{}, err
	}
	if a.licenseSvc != nil {
		if err := a.gateLicense(a.licenseSvc.Require(license.FeatModifySchema)); err != nil {
			return dbtypes.RawResult{}, err
		}
	}
	if err := a.requireWrite(); err != nil {
		return dbtypes.RawResult{}, err
	}

	if _, ok := a.alterDialect().(sqlbuilder.SQLiteDialect); ok {
		return a.duplicateSQLiteTable(database, table, newName, withData)
	}

	stmts, err := sqlbuilder.BuildDuplicateTable(a.alterDialect(), database, table, newName, withData)
	if err != nil {
		return dbtypes.RawResult{}, err
	}
	return a.execStatements(database, stmts)
}

func (a *App) DropTable(database, table string, cascade, confirmed bool) (dbtypes.RawResult, error) {
	if err := a.requireConn(); err != nil {
		return dbtypes.RawResult{}, err
	}
	if a.licenseSvc != nil {
		if err := a.gateLicense(a.licenseSvc.Require(license.FeatModifySchema)); err != nil {
			return dbtypes.RawResult{}, err
		}
	}
	if err := a.requireWrite(); err != nil {
		return dbtypes.RawResult{}, err
	}
	stmt, err := sqlbuilder.BuildDropTable(a.alterDialect(), database, table, cascade)
	if err != nil {
		return dbtypes.RawResult{}, err
	}
	if !confirmed {
		return dbtypes.RawResult{}, apperror.ConfirmationRequired(stmt)
	}
	return a.conn.ExecuteRaw(stmt, database, true, true)
}

// DropDatabase amends PRD §4 (docs/specs/table-context-actions.md, M8): the
// executed statement targets no particular namespace, matching how
// createDatabase already calls ExecuteRaw with database="" for DB-level DDL.
func (a *App) DropDatabase(name string, confirmed bool) (dbtypes.RawResult, error) {
	if err := a.requireConn(); err != nil {
		return dbtypes.RawResult{}, err
	}
	if a.licenseSvc != nil {
		if err := a.gateLicense(a.licenseSvc.Require(license.FeatModifySchema)); err != nil {
			return dbtypes.RawResult{}, err
		}
	}
	if err := a.requireWrite(); err != nil {
		return dbtypes.RawResult{}, err
	}
	stmt, err := sqlbuilder.BuildDropDatabase(a.alterDialect(), name)
	if err != nil {
		return dbtypes.RawResult{}, err
	}
	if !confirmed {
		return dbtypes.RawResult{}, apperror.ConfirmationRequired(stmt)
	}
	return a.conn.ExecuteRaw(stmt, "", true, true)
}

// --- helpers -----------------------------------------------------------------

// execStatements runs one or more server-built statements sequentially
// through the engine's raw-execute path (bypass=true — the app layer has
// already gated and, where relevant, confirmed). On a mid-sequence failure
// the caller sees the engine's verbatim error; there is no partial-rollback
// promise for DDL, since engines differ (e.g. MySQL DDL is non-transactional).
func (a *App) execStatements(database string, stmts []string) (dbtypes.RawResult, error) {
	var last dbtypes.RawResult
	for _, stmt := range stmts {
		res, err := a.conn.ExecuteRaw(stmt, database, true, true)
		if err != nil {
			return dbtypes.RawResult{}, err
		}
		last = res
	}
	return last, nil
}

var reSQLiteCreateTableName = regexp.MustCompile(
	`(?is)^(CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?)("[^"]+"|` + "`[^`]+`" + `|\[[^\]]+\]|\w+)`,
)

// duplicateSQLiteTable rewrites sqlite_master.sql with the new name — SQLite
// has no CREATE TABLE ... LIKE equivalent (BuildDuplicateTable errors for it).
func (a *App) duplicateSQLiteTable(database, table, newName string, withData bool) (dbtypes.RawResult, error) {
	if err := sqlbuilder.ValidateIdentifier(newName); err != nil {
		return dbtypes.RawResult{}, err
	}
	ddl, err := a.conn.EntityDefinition(database, database, "table", table)
	if err != nil {
		return dbtypes.RawResult{}, err
	}
	if !reSQLiteCreateTableName.MatchString(ddl) {
		return dbtypes.RawResult{}, fmt.Errorf("could not parse table definition to duplicate")
	}
	d := sqlbuilder.SQLiteDialect{}
	newDDL := reSQLiteCreateTableName.ReplaceAllString(ddl, "${1}"+d.QuoteIdent(newName))

	stmts := []string{newDDL}
	if withData {
		stmts = append(stmts, fmt.Sprintf("INSERT INTO %s SELECT * FROM %s", d.QuoteIdent(newName), d.QuoteIdent(table)))
	}
	return a.execStatements(database, stmts)
}
