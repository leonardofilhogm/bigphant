package sqlbuilder

import "testing"

func TestBuildTruncate(t *testing.T) {
	cases := []struct {
		name string
		d    Dialect
		opts TruncateOptions
		want string
	}{
		{"mysql plain", MySQLDialect{}, TruncateOptions{}, "TRUNCATE TABLE `app`.`users`"},
		{"postgres plain", PostgresDialect{}, TruncateOptions{}, `TRUNCATE "app"."users"`},
		{"postgres restart identity", PostgresDialect{}, TruncateOptions{RestartIdentity: true}, `TRUNCATE "app"."users" RESTART IDENTITY`},
		{"postgres cascade", PostgresDialect{}, TruncateOptions{Cascade: true}, `TRUNCATE "app"."users" CASCADE`},
		{"postgres both", PostgresDialect{}, TruncateOptions{RestartIdentity: true, Cascade: true}, `TRUNCATE "app"."users" RESTART IDENTITY CASCADE`},
		{"mysql ignores opts", MySQLDialect{}, TruncateOptions{RestartIdentity: true, Cascade: true}, "TRUNCATE TABLE `app`.`users`"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got, err := BuildTruncate(c.d, "app", "users", c.opts)
			if err != nil {
				t.Fatal(err)
			}
			if got != c.want {
				t.Fatalf("got %q want %q", got, c.want)
			}
		})
	}
}

func TestBuildTruncateRejectsSQLite(t *testing.T) {
	if _, err := BuildTruncate(SQLiteDialect{}, "", "users", TruncateOptions{}); err == nil {
		t.Fatal("expected error for sqlite")
	}
}

func TestBuildTruncateRejectsInjection(t *testing.T) {
	if _, err := BuildTruncate(MySQLDialect{}, "app", "users; DROP TABLE x", TruncateOptions{}); err == nil {
		t.Fatal("expected error for invalid identifier")
	}
}

func TestBuildEmptyTable(t *testing.T) {
	stmts, err := BuildEmptyTable(MySQLDialect{}, "app", "users")
	if err != nil {
		t.Fatal(err)
	}
	if len(stmts) != 1 || stmts[0] != "DELETE FROM `app`.`users`" {
		t.Fatalf("got %v", stmts)
	}

	stmts, err = BuildEmptyTable(SQLiteDialect{}, "", "users")
	if err != nil {
		t.Fatal(err)
	}
	want := []string{`DELETE FROM "users"`, `DELETE FROM sqlite_sequence WHERE name = 'users'`}
	if len(stmts) != 2 || stmts[0] != want[0] || stmts[1] != want[1] {
		t.Fatalf("got %v want %v", stmts, want)
	}
}

func TestBuildDropTable(t *testing.T) {
	cases := []struct {
		name    string
		d       Dialect
		cascade bool
		want    string
	}{
		{"mysql", MySQLDialect{}, false, "DROP TABLE `app`.`users`"},
		{"mysql ignores cascade", MySQLDialect{}, true, "DROP TABLE `app`.`users`"},
		{"postgres plain", PostgresDialect{}, false, `DROP TABLE "app"."users"`},
		{"postgres cascade", PostgresDialect{}, true, `DROP TABLE "app"."users" CASCADE`},
		{"sqlite", SQLiteDialect{}, false, `DROP TABLE "users"`},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got, err := BuildDropTable(c.d, "app", "users", c.cascade)
			if err != nil {
				t.Fatal(err)
			}
			if got != c.want {
				t.Fatalf("got %q want %q", got, c.want)
			}
		})
	}
}

func TestBuildDuplicateTable(t *testing.T) {
	stmts, err := BuildDuplicateTable(MySQLDialect{}, "app", "users", "users_copy", false)
	if err != nil {
		t.Fatal(err)
	}
	if len(stmts) != 1 || stmts[0] != "CREATE TABLE `app`.`users_copy` LIKE `app`.`users`" {
		t.Fatalf("got %v", stmts)
	}

	stmts, err = BuildDuplicateTable(MySQLDialect{}, "app", "users", "users_copy", true)
	if err != nil {
		t.Fatal(err)
	}
	if len(stmts) != 2 || stmts[1] != "INSERT INTO `app`.`users_copy` SELECT * FROM `app`.`users`" {
		t.Fatalf("got %v", stmts)
	}

	stmts, err = BuildDuplicateTable(PostgresDialect{}, "app", "users", "users_copy", false)
	if err != nil {
		t.Fatal(err)
	}
	if stmts[0] != `CREATE TABLE "app"."users_copy" (LIKE "app"."users" INCLUDING ALL)` {
		t.Fatalf("got %v", stmts)
	}

	if _, err := BuildDuplicateTable(SQLiteDialect{}, "", "users", "users_copy", false); err == nil {
		t.Fatal("expected error for sqlite")
	}
}

func TestBuildDropDatabase(t *testing.T) {
	got, err := BuildDropDatabase(MySQLDialect{}, "app")
	if err != nil {
		t.Fatal(err)
	}
	if got != "DROP DATABASE `app`" {
		t.Fatalf("got %q", got)
	}

	got, err = BuildDropDatabase(PostgresDialect{}, "app")
	if err != nil {
		t.Fatal(err)
	}
	if got != `DROP DATABASE "app"` {
		t.Fatalf("got %q", got)
	}

	if _, err := BuildDropDatabase(SQLiteDialect{}, "app"); err == nil {
		t.Fatal("expected error for sqlite")
	}

	if _, err := BuildDropDatabase(MySQLDialect{}, "app; DROP TABLE x"); err == nil {
		t.Fatal("expected error for invalid identifier")
	}
}
