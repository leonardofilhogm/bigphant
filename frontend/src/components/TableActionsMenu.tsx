import { useEffect, useState, type ReactNode } from "react"
import { toast } from "sonner"

import { Checkbox } from "@/components/ui/checkbox"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import { DestructiveOpModal } from "@/components/DestructiveOpModal"
import { DuplicateTableDialog } from "@/components/DuplicateTableDialog"
import { RenameTableDialog } from "@/components/RenameTableDialog"
import { TypeNameConfirmModal } from "@/components/TypeNameConfirmModal"
import { api } from "@/lib/api"
import { isPlanRequired, parseAppError } from "@/lib/errors"
import { formatCount, qualifiedNameDisplay, quoteIdentDisplay } from "@/lib/format"
import type { TruncateOptions } from "@/lib/types"

interface TableActionsMenuProps {
  database: string
  table: string
  driver: string
  rowCount?: number
  canModifySchema: boolean
  canExport: boolean
  /** Blocks Truncate on MySQL/SQLite while an explicit transaction is open —
   *  TRUNCATE implicit-commits and would silently commit pending edits.
   *  Postgres TRUNCATE is transactional and is never blocked. */
  isExplicit?: boolean
  onOpenTable: (table: string, sub?: "data" | "structure") => void
  onPlanRequired?: (message: string) => void
  /** Fired after Empty/Truncate/Duplicate — data or table list changed. */
  onMutated?: () => void
  /** Fired after a successful rename so the caller can retarget open tabs. */
  onRenamed?: (newName: string) => void
  /** Fired after a successful drop so the caller can close open tabs. */
  onDropped?: () => void
  /** Fired after Rename/Duplicate/Drop — the AI schema context may be stale. */
  onSchemaChanged?: () => void
  className?: string
  children: ReactNode
}

type PendingKind = "truncate" | "empty" | null

// Shared table-lifecycle context menu for the sidebar Tables section and the
// Table Overview rows (§6 of docs/specs/table-context-actions.md). Wraps its
// `children` as the ContextMenuTrigger; the dialogs render as siblings of
// ContextMenuContent (not inside it) so their state survives the menu closing
// when an item is clicked — Radix unmounts ContextMenuContent on close.
export function TableActionsMenu({
  database,
  table,
  driver,
  rowCount,
  canModifySchema,
  canExport,
  isExplicit = false,
  onOpenTable,
  onPlanRequired,
  onMutated,
  onRenamed,
  onDropped,
  onSchemaChanged,
  className,
  children,
}: TableActionsMenuProps) {
  const isPostgres = driver === "postgres"
  const isSqlite = driver === "sqlite"

  const [renameOpen, setRenameOpen] = useState(false)
  const [renaming, setRenaming] = useState(false)

  const [duplicateOpen, setDuplicateOpen] = useState(false)
  const [duplicating, setDuplicating] = useState(false)

  const [pendingKind, setPendingKind] = useState<PendingKind>(null)
  const [pendingSql, setPendingSql] = useState<string | null>(null)
  const [confirmingOp, setConfirmingOp] = useState(false)
  const [truncateOpts, setTruncateOpts] = useState<TruncateOptions>({
    restart_identity: false,
    cascade: false,
  })

  const [dropOpen, setDropOpen] = useState(false)
  const [dropSql, setDropSql] = useState<string | null>(null)
  const [dropCascade, setDropCascade] = useState(false)
  const [dropConfirming, setDropConfirming] = useState(false)

  // Re-preview whenever the Postgres RESTART IDENTITY/CASCADE checkboxes change.
  useEffect(() => {
    if (pendingKind !== "truncate") return
    let cancelled = false
    api
      .previewTruncateTable(database, table, truncateOpts)
      .then((sql) => !cancelled && setPendingSql(sql))
      .catch((e) => toast.error("Preview failed", { description: parseAppError(e).message }))
    return () => {
      cancelled = true
    }
  }, [pendingKind, truncateOpts, database, table])

  // Re-preview whenever the Postgres CASCADE checkbox changes.
  useEffect(() => {
    if (!dropOpen) return
    let cancelled = false
    api
      .previewDropTable(database, table, dropCascade)
      .then((sql) => !cancelled && setDropSql(sql))
      .catch((e) => toast.error("Preview failed", { description: parseAppError(e).message }))
    return () => {
      cancelled = true
    }
  }, [dropOpen, dropCascade, database, table])

  async function copy(text: string, label = "Copied to clipboard") {
    try {
      await navigator.clipboard.writeText(text)
      toast.success(label)
    } catch (e) {
      toast.error("Failed to copy", { description: String(e) })
    }
  }

  async function copyCreate() {
    try {
      const ddl = await api.tableDDL(database, table)
      await copy(ddl)
    } catch (e) {
      toast.error("Failed to fetch CREATE statement", { description: parseAppError(e).message })
    }
  }

  async function copySelect() {
    try {
      const structure = await api.describeTable(database, table)
      const cols = structure.columns.map((c) => quoteIdentDisplay(c.name, driver)).join(", ")
      await copy(`SELECT ${cols} FROM ${qualifiedNameDisplay(database, table, driver)} LIMIT 300;`)
    } catch (e) {
      toast.error("Failed to build SELECT", { description: parseAppError(e).message })
    }
  }

  function handleExport(format: "csv" | "json") {
    if (!canExport) {
      onPlanRequired?.("Upgrade to Pro to export data")
      return
    }
    api
      .exportRows(database, table, format)
      .then(() => toast.success("Export complete"))
      .catch((e) => {
        if (isPlanRequired(e)) {
          onPlanRequired?.(parseAppError(e).message)
          return
        }
        toast.error("Export failed", { description: parseAppError(e).message })
      })
  }

  function requireSchema(action: () => void) {
    if (!canModifySchema) {
      onPlanRequired?.("Upgrade to Pro to modify table structure")
      return
    }
    action()
  }

  async function submitRename(newName: string) {
    setRenaming(true)
    try {
      await api.renameTable(database, table, newName)
      setRenameOpen(false)
      toast.success(`Renamed to ${newName}`)
      onRenamed?.(newName)
      onSchemaChanged?.()
    } catch (e) {
      if (isPlanRequired(e)) {
        onPlanRequired?.(parseAppError(e).message)
      } else {
        toast.error("Rename failed", { description: parseAppError(e).message })
      }
    } finally {
      setRenaming(false)
    }
  }

  async function submitDuplicate(newName: string, withData: boolean) {
    setDuplicating(true)
    try {
      await api.duplicateTable(database, table, newName, withData)
      setDuplicateOpen(false)
      toast.success(`Duplicated as ${newName}`)
      onMutated?.()
      onSchemaChanged?.()
    } catch (e) {
      if (isPlanRequired(e)) {
        onPlanRequired?.(parseAppError(e).message)
      } else {
        toast.error("Duplicate failed", { description: parseAppError(e).message })
      }
    } finally {
      setDuplicating(false)
    }
  }

  function openEmpty() {
    api
      .previewEmptyTable(database, table)
      .then((stmts) => {
        setPendingSql(stmts.join(";\n"))
        setPendingKind("empty")
      })
      .catch((e) => toast.error("Preview failed", { description: parseAppError(e).message }))
  }

  function openTruncate() {
    if (!isPostgres && isExplicit) {
      toast.error("Commit or roll back the open transaction first", {
        description: "TRUNCATE implicitly commits and would end the open transaction.",
      })
      return
    }
    setTruncateOpts({ restart_identity: false, cascade: false })
    setPendingKind("truncate")
  }

  function closePendingOp() {
    setPendingKind(null)
    setPendingSql(null)
  }

  async function confirmPendingOp() {
    setConfirmingOp(true)
    try {
      if (pendingKind === "truncate") {
        await api.truncateTable(database, table, truncateOpts, true)
        toast.success("Table truncated")
      } else if (pendingKind === "empty") {
        await api.emptyTable(database, table, true)
        toast.success("Table emptied")
      }
      onMutated?.()
      closePendingOp()
    } catch (e) {
      toast.error("Operation failed", { description: parseAppError(e).message })
    } finally {
      setConfirmingOp(false)
    }
  }

  function openDrop() {
    requireSchema(() => {
      setDropCascade(false)
      setDropOpen(true)
    })
  }

  async function confirmDrop() {
    setDropConfirming(true)
    try {
      await api.dropTable(database, table, dropCascade, true)
      toast.success(`Dropped ${table}`)
      setDropOpen(false)
      onDropped?.()
      onSchemaChanged?.()
    } catch (e) {
      if (isPlanRequired(e)) {
        onPlanRequired?.(parseAppError(e).message)
      } else {
        toast.error("Drop failed", { description: parseAppError(e).message })
      }
    } finally {
      setDropConfirming(false)
    }
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent className={className ?? "w-48"}>
        <ContextMenuItem onClick={() => onOpenTable(table)}>Open</ContextMenuItem>
        <ContextMenuItem onClick={() => onOpenTable(table, "structure")}>
          Open Structure
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onClick={() => copy(quoteIdentDisplay(table, driver))}>
          Copy name
        </ContextMenuItem>
        <ContextMenuItem onClick={() => copy(qualifiedNameDisplay(database, table, driver))}>
          Copy qualified name
        </ContextMenuItem>
        <ContextMenuItem onClick={copyCreate}>Copy CREATE statement</ContextMenuItem>
        <ContextMenuItem onClick={copySelect}>Copy SELECT statement</ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuSub>
          <ContextMenuSubTrigger>Export</ContextMenuSubTrigger>
          <ContextMenuSubContent>
            <ContextMenuItem onClick={() => handleExport("csv")}>CSV</ContextMenuItem>
            <ContextMenuItem onClick={() => handleExport("json")}>JSON</ContextMenuItem>
          </ContextMenuSubContent>
        </ContextMenuSub>
        <ContextMenuSeparator />
        <ContextMenuItem onClick={() => requireSchema(() => setRenameOpen(true))}>
          Rename…
        </ContextMenuItem>
        <ContextMenuItem onClick={() => requireSchema(() => setDuplicateOpen(true))}>
          Duplicate…
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem variant="destructive" onClick={openEmpty}>
          Empty
        </ContextMenuItem>
        {!isSqlite && (
          <ContextMenuItem variant="destructive" onClick={openTruncate}>
            Truncate
          </ContextMenuItem>
        )}
        <ContextMenuItem variant="destructive" onClick={openDrop}>
          Drop…
        </ContextMenuItem>
      </ContextMenuContent>

      <RenameTableDialog
        open={renameOpen}
        currentName={table}
        submitting={renaming}
        onClose={() => setRenameOpen(false)}
        onSubmit={submitRename}
      />
      <DuplicateTableDialog
        open={duplicateOpen}
        sourceName={table}
        submitting={duplicating}
        onClose={() => setDuplicateOpen(false)}
        onSubmit={submitDuplicate}
      />
      <DestructiveOpModal
        sql={pendingSql}
        blocked={false}
        confirming={confirmingOp}
        rowCountHint={
          rowCount !== undefined ? `~${formatCount(rowCount)} rows will be deleted` : undefined
        }
        extra={
          pendingKind === "truncate" && isPostgres ? (
            <div className="grid gap-1.5">
              <label className="flex items-center gap-2 text-xs">
                <Checkbox
                  checked={truncateOpts.restart_identity}
                  onCheckedChange={(v) =>
                    setTruncateOpts((o) => ({ ...o, restart_identity: v === true }))
                  }
                />
                RESTART IDENTITY
              </label>
              <label className="flex items-center gap-2 text-xs">
                <Checkbox
                  checked={truncateOpts.cascade}
                  onCheckedChange={(v) => setTruncateOpts((o) => ({ ...o, cascade: v === true }))}
                />
                CASCADE
              </label>
            </div>
          ) : undefined
        }
        onConfirm={confirmPendingOp}
        onClose={closePendingOp}
      />
      <TypeNameConfirmModal
        open={dropOpen}
        title="Drop table"
        objectName={table}
        sql={dropSql}
        confirming={dropConfirming}
        extra={
          isPostgres ? (
            <label className="flex items-center gap-2 text-xs">
              <Checkbox
                checked={dropCascade}
                onCheckedChange={(v) => setDropCascade(v === true)}
              />
              CASCADE
            </label>
          ) : undefined
        }
        onConfirm={confirmDrop}
        onClose={() => setDropOpen(false)}
      />
    </ContextMenu>
  )
}
