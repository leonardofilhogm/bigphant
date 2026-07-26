import { Check, Eraser, Plus, X } from "lucide-react"
import { Fragment, useEffect, useRef, useState } from "react"

import { ColumnSelect } from "@/components/ColumnSelect"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import type { Column, Comparator, Filter } from "@/lib/types"
import { cn } from "@/lib/utils"

// Comparator menu, grouped to mirror TablePlus (with separators between groups).
// The case-sensitive LIKE variants are intentionally collapsed into one option.
const comparatorGroups: Comparator[][] = [
  ["=", "<>", "<", ">", "<=", ">="],
  ["IN", "NOT IN"],
  ["IS NULL", "IS NOT NULL"],
  ["BETWEEN", "NOT BETWEEN"],
  ["LIKE"],
  ["Contains", "Not contains"],
  ["Starts with", "Ends with"],
]

const valueless = (c: Comparator) => c === "IS NULL" || c === "IS NOT NULL"

// Comparators whose value is a comma-separated list rather than a single scalar.
const listComparator = (c: Comparator) =>
  c === "IN" || c === "NOT IN" || c === "BETWEEN" || c === "NOT BETWEEN"

function valuePlaceholder(c: Comparator): string {
  if (c === "IN" || c === "NOT IN") return "a, b, c"
  if (c === "BETWEEN" || c === "NOT BETWEEN") return "min, max"
  if (c === "Contains" || c === "Not contains") return "substring"
  if (c === "Starts with") return "prefix"
  if (c === "Ends with") return "suffix"
  return "value"
}

interface FilterBarProps {
  columns: Column[]
  filters: Filter[]
  onChange: (filters: Filter[]) => void
  onApply: () => void
  onClear: () => void
}

export function FilterBar({ columns, filters, onChange, onApply, onClear }: FilterBarProps) {
  // The AND/OR toggle for a row only makes sense when both it and the row
  // right before it are enabled — a disabled filter is dropped on Apply, so
  // "OR" against a filter that won't run is meaningless.
  function pairEnabled(list: Filter[], i: number) {
    return i > 0 && list[i - 1]?.enabled !== false && list[i]?.enabled !== false
  }
  // Drop any "OR" whose pair is no longer both enabled, so toggling a
  // checkbox off silently reverts that row back to "AND".
  function commit(next: Filter[]) {
    onChange(
      next.map((f, i) => (f.operator === "OR" && !pairEnabled(next, i) ? { ...f, operator: "AND" } : f))
    )
  }
  function update(i: number, patch: Partial<Filter>) {
    commit(filters.map((f, idx) => (idx === i ? { ...f, ...patch } : f)))
  }

  // Focus the value input of a newly added row once it mounts (ref only
  // exists after the next render, so this can't happen synchronously in add()).
  const valueRefs = useRef<(HTMLInputElement | null)[]>([])
  const [focusIndex, setFocusIndex] = useState<number | null>(null)
  useEffect(() => {
    if (focusIndex === null) return
    valueRefs.current[focusIndex]?.focus()
    setFocusIndex(null)
  }, [focusIndex])

  function add() {
    const newIndex = filters.length
    commit([...filters, { column: columns[0]?.name ?? "", comparator: "=", value: "", enabled: true }])
    setFocusIndex(newIndex)
  }
  function remove(i: number) {
    commit(filters.filter((_, idx) => idx !== i))
  }

  return (
    <div className="bg-muted/30 flex items-start gap-2 border-b px-2 py-1.5">
      {/* Filter rows: this column flexes so each value input fills the width. */}
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        {filters.length === 0 && (
          <span className="text-muted-foreground py-1.5 text-xs">No filters.</span>
        )}

        {filters.map((f, i) => (
          <div key={i} className="flex items-center gap-1.5">
            <Checkbox
              checked={f.enabled !== false}
              onCheckedChange={(v) => update(i, { enabled: v === true })}
              className="ml-0.5 shrink-0"
              title={f.enabled !== false ? "Filter enabled" : "Filter disabled"}
            />
            {i > 0 && pairEnabled(filters, i) ? (
              <button
                type="button"
                onClick={() => update(i, { operator: f.operator === "OR" ? "AND" : "OR" })}
                className="text-muted-foreground hover:text-foreground w-7 shrink-0 text-left text-[10px] font-medium underline decoration-dotted underline-offset-2"
                title="Click to switch between AND / OR"
              >
                {f.operator === "OR" ? "OR" : "AND"}
              </button>
            ) : (
              <span className="text-muted-foreground w-7 shrink-0 text-[10px] font-medium">
                {i > 0 ? "AND" : ""}
              </span>
            )}
            <ColumnSelect
              columns={columns}
              value={f.column}
              onChange={(v) => update(i, { column: v })}
              className="w-44 shrink-0"
            />
            <Select value={f.comparator} onValueChange={(v) => update(i, { comparator: v as Comparator })}>
              <SelectTrigger size="sm" className="w-32 shrink-0 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {comparatorGroups.map((group, gi) => (
                  <Fragment key={gi}>
                    {gi > 0 && <SelectSeparator />}
                    {group.map((c) => (
                      <SelectItem key={c} value={c} className="font-mono text-xs">
                        {c}
                      </SelectItem>
                    ))}
                  </Fragment>
                ))}
              </SelectContent>
            </Select>
            <Input
              ref={(el) => {
                valueRefs.current[i] = el
              }}
              value={f.value}
              disabled={valueless(f.comparator)}
              onChange={(e) => update(i, { value: e.target.value })}
              onKeyDown={(e) => {
                if (e.key !== "Enter") return
                if (e.metaKey || e.ctrlKey) {
                  onApply()
                  return
                }
                if (i === filters.length - 1) {
                  e.preventDefault()
                  add()
                }
              }}
              placeholder={valuePlaceholder(f.comparator)}
              title="Enter: add filter (on last row) — ⌘/Ctrl+Enter: apply"
              className={cn(
                "h-8 min-w-0 flex-1 text-xs",
                listComparator(f.comparator) && "font-mono"
              )}
            />
            <Button
              variant="ghost"
              size="icon"
              className="text-muted-foreground size-7 shrink-0"
              onClick={() => remove(i)}
              title="Remove filter"
            >
              <X className="size-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="text-muted-foreground size-7 shrink-0"
              onClick={onApply}
              disabled={filters.length === 0}
              title="Apply filters (⌘/Ctrl+Enter)"
            >
              <Check className="size-3.5" />
            </Button>
          </div>
        ))}
      </div>

      {/* Actions pinned to the top-right, aligned with the first row. */}
      <div className="flex shrink-0 items-center gap-1">
        <Button
          variant="ghost"
          size="icon"
          className="text-muted-foreground size-7"
          onClick={onClear}
          disabled={filters.length === 0}
          title="Clear filters"
        >
          <Eraser className="size-3.5" />
        </Button>
        <Button
          variant="outline"
          size="icon"
          className="size-7"
          onClick={add}
          title="Add filter"
        >
          <Plus className="size-3.5" />
        </Button>
        <Button
          size="icon"
          className="size-7"
          onClick={onApply}
          disabled={filters.length === 0}
          title="Apply filters"
        >
          <Check className="size-3.5" />
        </Button>
      </div>
    </div>
  )
}
