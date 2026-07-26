import type { Dispatch, SetStateAction } from "react"
import { KeyRound, Search } from "lucide-react"

import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { cn } from "@/lib/utils"
import type { Draft } from "@/lib/rowJson"
import type { Column } from "@/lib/types"

interface RowFormProps {
  columns: Column[]
  primaryKey: string[]
  row: unknown[] | null
  isNew: boolean
  draft: Draft
  setDraft: Dispatch<SetStateAction<Draft>>
  dirtyColumns?: Set<string>
  readOnly?: boolean
  search: string
  onSearchChange: (value: string) => void
}

// The row panel's default view: one labeled input per column. Extracted
// unchanged from the pre-JSON-view VerticalRowPanel (row-panel-json-view spec
// §5.1) — search/draft state now live in the parent so they survive the
// Form ⇄ JSON toggle.
export function RowForm({
  columns,
  primaryKey,
  row,
  isNew,
  draft,
  setDraft,
  dirtyColumns,
  readOnly = false,
  search,
  onSearchChange,
}: RowFormProps) {
  return (
    <>
      <div className="border-b px-4 py-2">
        <div className="relative">
          <Search className="text-muted-foreground absolute left-2 top-1/2 size-3 -translate-y-1/2" />
          <Input
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Filter fields…"
            className="h-7 pl-6 text-xs"
          />
        </div>
      </div>

      <div className="flex-1 space-y-3 overflow-auto px-4 py-4">
        {columns.filter((c) => c.name.toLowerCase().includes(search.toLowerCase())).map((c) => {
          const i = columns.indexOf(c)
          const isPk = primaryKey.includes(c.name)
          const isJson = typeof row?.[i] === "object" && row?.[i] !== null
          const isNull = draft[c.name] === null
          const isDisabled = readOnly || (isPk && !isNew) || isNull
          const isDirty = dirtyColumns?.has(c.name) ?? false
          return (
            <div key={c.name} className="grid gap-1.5">
              <Label className={cn("flex items-center gap-1.5 text-xs", isDirty && "text-amber-600 dark:text-amber-400")}>
                {isPk && <KeyRound className="size-3 text-amber-500" />}
                <span className={cn(isPk && "font-semibold")}>{c.name}</span>
                <span className="text-muted-foreground font-normal">{c.type}</span>
                {!isPk && !readOnly && (
                  <button
                    type="button"
                    onClick={() =>
                      setDraft({ ...draft, [c.name]: isNull ? "" : null })
                    }
                    className={cn(
                      "ml-auto rounded px-1 py-0.5 font-mono text-[10px] transition-colors",
                      isNull
                        ? "bg-muted text-foreground"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    NULL
                  </button>
                )}
              </Label>
              {isJson && !isNull ? (
                <Textarea
                  rows={4}
                  value={draft[c.name] ?? ""}
                  onChange={(e) => setDraft({ ...draft, [c.name]: e.target.value })}
                  className="font-mono text-xs"
                  disabled={readOnly}
                />
              ) : (
                <Input
                  value={isNull ? "" : (draft[c.name] ?? "")}
                  onChange={(e) => setDraft({ ...draft, [c.name]: e.target.value })}
                  placeholder={isNull ? "NULL" : (isPk && isNew ? "auto" : undefined)}
                  className={cn(
                    "h-8 font-mono text-xs",
                    isNull && "text-muted-foreground italic",
                    isPk && isNew && !draft[c.name] && "text-muted-foreground",
                    isDirty && !isNull && "bg-amber-500/10 italic"
                  )}
                  disabled={isDisabled}
                />
              )}
            </div>
          )
        })}
      </div>
    </>
  )
}
