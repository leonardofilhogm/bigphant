import { useEffect, useMemo, useState } from "react"
import { Copy } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { SubTabs } from "@/components/SubTabs"
import { RowForm } from "@/components/RowForm"
import { JsonRowEditor } from "@/components/JsonRowEditor"
import { buildRowDoc, draftToDoc, docToDraftDiff, type Draft } from "@/lib/rowJson"
import type { Column } from "@/lib/types"

type RowPanelMode = "form" | "json"

interface VerticalRowPanelProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  columns: Column[]
  primaryKey: string[]
  row: unknown[] | null
  isNew?: boolean
  onSave: (values: Record<string, string | null>) => void
  dirtyColumns?: Set<string>
  /** Views / read-only connections: Form disabled, JSON read-only, Save hidden. */
  readOnly?: boolean
  /** Persisted Form/JSON preference (settings.json's row_panel_view — S2). */
  mode?: RowPanelMode
  onModeChange?: (mode: RowPanelMode) => void
}

function toEditable(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (typeof value === "object") return JSON.stringify(value, null, 2)
  return String(value)
}

export function VerticalRowPanel({
  open,
  onOpenChange,
  columns,
  primaryKey,
  row,
  isNew = false,
  onSave,
  dirtyColumns,
  readOnly = false,
  mode: modeProp,
  onModeChange,
}: VerticalRowPanelProps) {
  const [draft, setDraft] = useState<Draft>({})
  const [search, setSearch] = useState("")
  const [localMode, setLocalMode] = useState<RowPanelMode>("form")
  const [jsonText, setJsonText] = useState("")
  const mode = modeProp ?? localMode

  // A brand-new (add-row) draft has no original wire values to key off, so
  // the JSON utilities treat it as an all-null skeleton (M7) via this row.
  const effectiveRow = useMemo(
    () => (isNew ? columns.map(() => null) : (row ?? [])),
    [isNew, columns, row]
  )
  const original = useMemo(() => buildRowDoc(columns, effectiveRow), [columns, effectiveRow])

  useEffect(() => {
    if (!row) return
    const next: Draft = {}
    columns.forEach((c, i) => (next[c.name] = toEditable(row[i])))
    setDraft(next)
    setSearch("")
    setJsonText(buildRowDoc(columns, isNew ? columns.map(() => null) : row))
  }, [row, columns, isNew])

  const jsonResult = useMemo(
    () => docToDraftDiff(jsonText, columns, original, primaryKey, isNew),
    [jsonText, columns, original, primaryKey, isNew]
  )
  const jsonError = "error" in jsonResult ? jsonResult.error : null
  const changedCount = "changed" in jsonResult ? Object.keys(jsonResult.changed).length : 0

  function setMode(next: RowPanelMode) {
    if (onModeChange) onModeChange(next)
    else setLocalMode(next)
  }

  // Form ⇄ JSON both project the shared draft (M6); switching away from an
  // unparseable JSON document is blocked, with the same inline error.
  function handleModeChange(next: string) {
    const target = next as RowPanelMode
    if (target === mode) return
    if (mode === "json" && target === "form") {
      if (!("changed" in jsonResult)) return
      setDraft((prev) => ({ ...prev, ...jsonResult.changed }))
      setMode("form")
      return
    }
    if (mode === "form" && target === "json") {
      setJsonText(draftToDoc(columns, draft, effectiveRow, isNew))
    }
    setMode(target)
  }

  function handleSave() {
    if (mode === "json") {
      if (!("changed" in jsonResult)) return
      setDraft((prev) => ({ ...prev, ...jsonResult.changed }))
      onSave(jsonResult.changed)
      return
    }
    onSave(draft)
  }

  async function copyJson() {
    const doc = mode === "json" ? jsonText : draftToDoc(columns, draft, effectiveRow, isNew)
    try {
      await navigator.clipboard.writeText(doc)
      toast.success("Copied to clipboard")
    } catch {
      toast.error("Failed to copy")
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="flex w-[380px] flex-col gap-0 p-0 sm:max-w-[380px]">
        <SheetHeader className="gap-2 border-b">
          <div className="flex items-center justify-between gap-2">
            <SheetTitle className="text-sm">
              {readOnly ? "View row" : isNew ? "Add row" : "Edit row"}
            </SheetTitle>
            <div className="flex items-center gap-1">
              <SubTabs value={mode} options={["form", "json"]} onChange={handleModeChange} />
              <Button
                variant="ghost"
                size="icon"
                className="size-7"
                onClick={copyJson}
                title="Copy JSON"
              >
                <Copy className="size-3.5" />
              </Button>
            </div>
          </div>
          <SheetDescription className="text-xs">
            {readOnly
              ? "Read-only — this connection or view can't be edited."
              : isNew
                ? "Saving generates an INSERT."
                : "Saving generates an UPDATE keyed by the primary key."}
          </SheetDescription>
        </SheetHeader>

        {mode === "form" ? (
          <RowForm
            columns={columns}
            primaryKey={primaryKey}
            row={row}
            isNew={isNew}
            draft={draft}
            setDraft={setDraft}
            dirtyColumns={dirtyColumns}
            readOnly={readOnly}
            search={search}
            onSearchChange={setSearch}
          />
        ) : (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="min-h-0 flex-1 py-2">
              <JsonRowEditor value={jsonText} onChange={setJsonText} readOnly={readOnly} />
            </div>
            <div className="border-t px-4 py-1.5 text-xs">
              {jsonError ? (
                <span className="text-destructive">{jsonError}</span>
              ) : !readOnly ? (
                <span className="text-muted-foreground">
                  {changedCount === 0
                    ? "No changes"
                    : `${changedCount} field${changedCount !== 1 ? "s" : ""} changed`}
                </span>
              ) : null}
            </div>
          </div>
        )}

        {!readOnly && (
          <SheetFooter className="flex-row justify-end gap-2 border-t">
            <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button size="sm" onClick={handleSave} disabled={mode === "json" && jsonError !== null}>
              Save
            </Button>
          </SheetFooter>
        )}
      </SheetContent>
    </Sheet>
  )
}
