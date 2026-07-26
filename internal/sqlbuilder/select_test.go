package sqlbuilder

import (
	"strings"
	"testing"
)

func TestBuildSelectFiltersDefaultToAnd(t *testing.T) {
	req := FetchRowsRequest{
		Table: "users",
		Filters: []Filter{
			{Column: "age", Comparator: ">", Value: "18"},
			{Column: "name", Comparator: "=", Value: "bob"},
		},
	}
	sql, _, err := BuildSelect(req)
	if err != nil {
		t.Fatal(err)
	}
	want := "WHERE `age` > ? AND `name` = ?"
	if !strings.Contains(sql, want) {
		t.Fatalf("expected %q in %q", want, sql)
	}
}

func TestBuildSelectFiltersHonorOrOperator(t *testing.T) {
	req := FetchRowsRequest{
		Table: "users",
		Filters: []Filter{
			{Column: "age", Comparator: ">", Value: "18"},
			{Column: "name", Comparator: "=", Value: "bob", Operator: "OR"},
		},
	}
	sql, _, err := BuildSelect(req)
	if err != nil {
		t.Fatal(err)
	}
	want := "WHERE `age` > ? OR `name` = ?"
	if !strings.Contains(sql, want) {
		t.Fatalf("expected %q in %q", want, sql)
	}
}

func TestBuildSelectFiltersOperatorIgnoredOnFirstFilter(t *testing.T) {
	req := FetchRowsRequest{
		Table:   "users",
		Filters: []Filter{{Column: "age", Comparator: ">", Value: "18", Operator: "OR"}},
	}
	sql, _, err := BuildSelect(req)
	if err != nil {
		t.Fatal(err)
	}
	want := "WHERE `age` > ?"
	if !strings.Contains(sql, want) {
		t.Fatalf("expected %q in %q", want, sql)
	}
}

func TestBuildSelectFiltersOperatorAppliesAfterSkippedFilter(t *testing.T) {
	// A blank-column filter in the middle is skipped entirely, so the next
	// filter's own operator applies against whatever clause preceded it.
	req := FetchRowsRequest{
		Table: "users",
		Filters: []Filter{
			{Column: "age", Comparator: ">", Value: "18"},
			{Column: "", Comparator: "=", Value: "ignored", Operator: "OR"},
			{Column: "name", Comparator: "=", Value: "bob", Operator: "OR"},
		},
	}
	sql, _, err := BuildSelect(req)
	if err != nil {
		t.Fatal(err)
	}
	want := "WHERE `age` > ? OR `name` = ?"
	if !strings.Contains(sql, want) {
		t.Fatalf("expected %q in %q", want, sql)
	}
}

func TestBuildSelectRawWhereOverridesFilters(t *testing.T) {
	req := FetchRowsRequest{
		Table:    "users",
		Filters:  []Filter{{Column: "age", Comparator: ">", Value: "18"}},
		RawWhere: "age > 18 OR name LIKE 'bob%'",
	}
	sql, args, err := BuildSelect(req)
	if err != nil {
		t.Fatal(err)
	}
	want := "WHERE (age > 18 OR name LIKE 'bob%')"
	if !strings.Contains(sql, want) {
		t.Fatalf("expected %q in %q", want, sql)
	}
	if len(args) != 0 {
		t.Fatalf("expected no bound args for a raw WHERE clause, got %v", args)
	}
}

func TestBuildSelectRawWhereBlankFallsBackToFilters(t *testing.T) {
	req := FetchRowsRequest{
		Table:    "users",
		Filters:  []Filter{{Column: "age", Comparator: ">", Value: "18"}},
		RawWhere: "   ",
	}
	sql, _, err := BuildSelect(req)
	if err != nil {
		t.Fatal(err)
	}
	want := "WHERE `age` > ?"
	if !strings.Contains(sql, want) {
		t.Fatalf("expected %q in %q", want, sql)
	}
}

