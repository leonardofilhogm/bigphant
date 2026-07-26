import { Check, Eraser } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"

interface FilterSqlBarProps {
  value: string
  onChange: (value: string) => void
  onApply: () => void
  onClear: () => void
}

// "Plain SQL" mode of the filter bar (see FilterBar for "Grid" mode): a
// single raw WHERE-clause expression, sent to the Go backend verbatim
// (internal/sqlbuilder.BuildSelectDialect parenthesizes it) instead of the
// structured Filter[] list.
export function FilterSqlBar({ value, onChange, onApply, onClear }: FilterSqlBarProps) {
  return (
    <div className="bg-muted/30 flex items-center gap-2 border-b px-2 py-1.5">
      <span className="text-muted-foreground shrink-0 text-xs font-medium">WHERE</span>
      <Input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter") return
          e.preventDefault()
          onApply()
        }}
        placeholder="id > 100 AND status = 'active'"
        title="Enter or ⌘/Ctrl+Enter: apply"
        className="h-8 min-w-0 flex-1 font-mono text-xs"
      />
      <Button
        variant="ghost"
        size="icon"
        className="text-muted-foreground size-7 shrink-0"
        onClick={onClear}
        disabled={value.trim() === ""}
        title="Clear"
      >
        <Eraser className="size-3.5" />
      </Button>
      <Button
        size="icon"
        className="size-7 shrink-0"
        onClick={onApply}
        disabled={value.trim() === ""}
        title="Apply (Enter)"
      >
        <Check className="size-3.5" />
      </Button>
    </div>
  )
}
