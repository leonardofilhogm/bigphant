import { useEffect, useMemo, useRef, useState } from "react"
import {
  Calendar,
  ChevronDown,
  ChevronRight,
  Database,
  Eye,
  FunctionSquare,
  Hash,
  Layers,
  ListTree,
  PlaySquare,
  Plus,
  Search,
  Table2,
  Zap,
} from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import { cn } from "@/lib/utils"
import { api } from "@/lib/api"
import { formatCount, quoteIdentDisplay } from "@/lib/format"
import { isPlanRequired, parseAppError } from "@/lib/errors"
import { entityTabId } from "@/components/EntityDefinition"
import { TableActionsMenu } from "@/components/TableActionsMenu"
import { TypeNameConfirmModal } from "@/components/TypeNameConfirmModal"
import type { Entity, TableSummary } from "@/lib/types"
import type { LucideIcon } from "lucide-react"

const ENTITY_SECTIONS: { kind: string; label: string; icon: LucideIcon }[] = [
  { kind: "view", label: "Views", icon: Eye },
  { kind: "materialized_view", label: "Materialized Views", icon: Layers },
  { kind: "function", label: "Functions", icon: FunctionSquare },
  { kind: "procedure", label: "Procedures", icon: PlaySquare },
  { kind: "trigger", label: "Triggers", icon: Zap },
  { kind: "sequence", label: "Sequences", icon: Hash },
  { kind: "event", label: "Events", icon: Calendar },
  { kind: "enum", label: "Enums", icon: ListTree },
]

interface SidebarProps {
  driver?: string
  namespace: string
  databases: string[]
  database: string
  onDatabaseChange: (db: string) => void
  /** Bump (any change) to open the "Switch database" picker imperatively,
   *  e.g. from the native menu's ⇧⌘K accelerator. */
  openPickerSignal?: number
  onCreateDatabase: (name: string) => Promise<void>
  onRefreshDatabases?: () => void
  onDatabaseDropped?: (name: string) => void
  schemas?: string[]
  schema?: string
  onSchemaChange?: (schema: string) => void
  tables: TableSummary[]
  entities: Entity[]
  loadingTables: boolean
  loadingEntities: boolean
  activeTable: string | null
  activeEntityId: string | null
  onOpenTable: (table: string, sub?: "data" | "structure") => void
  onOpenEntity: (entity: Entity, sub?: "data" | "definition") => void
  canModifySchema: boolean
  canExport: boolean
  isExplicit?: boolean
  onPlanRequired?: (message: string) => void
  onMutated?: () => void
  onRenamed?: (oldName: string, newName: string) => void
  onDropped?: (table: string) => void
  onSchemaChanged?: () => void
}

export function Sidebar({
  driver,
  namespace,
  databases,
  database,
  onDatabaseChange,
  openPickerSignal,
  onCreateDatabase,
  onRefreshDatabases,
  onDatabaseDropped,
  schemas,
  schema,
  onSchemaChange,
  tables,
  entities,
  loadingTables,
  loadingEntities,
  activeTable,
  activeEntityId,
  onOpenTable,
  onOpenEntity,
  canModifySchema,
  canExport,
  isExplicit,
  onPlanRequired,
  onMutated,
  onRenamed,
  onDropped,
  onSchemaChanged,
}: SidebarProps) {
  const [query, setQuery] = useState("")
  const q = query.toLowerCase()
  const filtered = (tables ?? []).filter((t) => t.name.toLowerCase().includes(q))
  const filteredEntities = (entities ?? []).filter((e) => e.name.toLowerCase().includes(q))

  const entitiesByKind = useMemo(() => {
    const map = new Map<string, Entity[]>()
    for (const e of filteredEntities) {
      const list = map.get(e.kind) ?? []
      list.push(e)
      map.set(e.kind, list)
    }
    return map
  }, [filteredEntities])

  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({
    tables: false,
    view: true,
    materialized_view: true,
    function: true,
    procedure: true,
    trigger: true,
    sequence: true,
    event: true,
    enum: true,
  })

  function toggleSection(key: string) {
    setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }))
  }

  async function copyCreate(entity: Entity) {
    try {
      const text = await api.entityDefinition(namespace, entity.schema, entity.kind, entity.name)
      await navigator.clipboard.writeText(text)
      toast.success("Copied to clipboard")
    } catch (e) {
      toast.error("Failed to copy", { description: String(e) })
    }
  }

  const loading = loadingTables || loadingEntities

  const [pickerOpen, setPickerOpen] = useState(false)
  const [pickerSearch, setPickerSearch] = useState("")
  const [newDbName, setNewDbName] = useState("")
  const [creating, setCreating] = useState(false)
  const createInputRef = useRef<HTMLInputElement>(null)

  const filteredDbs = (databases ?? []).filter((db) =>
    db.toLowerCase().includes(pickerSearch.toLowerCase())
  )

  const [schemaPickerOpen, setSchemaPickerOpen] = useState(false)
  const [schemaSearch, setSchemaSearch] = useState("")
  const filteredSchemas = (schemas ?? []).filter((s) =>
    s.toLowerCase().includes(schemaSearch.toLowerCase())
  )

  function selectDb(db: string) {
    onDatabaseChange(db)
    setPickerOpen(false)
    setPickerSearch("")
  }

  const hasSchemas = (schemas?.length ?? 0) > 0 && onSchemaChange

  const canCreateDatabase = driver !== "postgres"

  const [dropDbTarget, setDropDbTarget] = useState<string | null>(null)
  const [dropDbSql, setDropDbSql] = useState<string | null>(null)
  const [dropDbConfirming, setDropDbConfirming] = useState(false)

  useEffect(() => {
    if (!dropDbTarget) return
    let cancelled = false
    api
      .previewDropDatabase(dropDbTarget)
      .then((sql) => !cancelled && setDropDbSql(sql))
      .catch((e) => toast.error("Preview failed", { description: parseAppError(e).message }))
    return () => {
      cancelled = true
    }
  }, [dropDbTarget])

  async function copyDbName(name: string) {
    try {
      await navigator.clipboard.writeText(quoteIdentDisplay(name, driver ?? "mysql"))
      toast.success("Copied to clipboard")
    } catch (e) {
      toast.error("Failed to copy", { description: String(e) })
    }
  }

  function focusNewDatabase() {
    setPickerOpen(true)
    requestAnimationFrame(() => createInputRef.current?.focus())
  }

  function openDropDatabase(name: string) {
    if (driver === "postgres" && name === database) return // disabled item, defense in depth
    setDropDbTarget(name)
  }

  function closeDropDatabase() {
    setDropDbTarget(null)
    setDropDbSql(null)
  }

  async function confirmDropDatabase() {
    if (!dropDbTarget) return
    setDropDbConfirming(true)
    try {
      await api.dropDatabase(dropDbTarget, true)
      toast.success(`Dropped database ${dropDbTarget}`)
      onDatabaseDropped?.(dropDbTarget)
      closeDropDatabase()
    } catch (e) {
      if (isPlanRequired(e)) {
        onPlanRequired?.(parseAppError(e).message)
      } else {
        toast.error("Drop failed", { description: parseAppError(e).message })
      }
    } finally {
      setDropDbConfirming(false)
    }
  }

  // Shared context-menu content for the database button and each row in the
  // "Switch database" picker — Copy name / Refresh / New database… / Drop
  // database… (M7). Drop is hidden entirely for SQLite (one file = one
  // database) and disabled for Postgres' own currently-connected database
  // (the server refuses to drop it).
  function dbContextMenuItems(name: string) {
    const isCurrent = name === database
    return (
      <ContextMenuContent className="w-44">
        <ContextMenuItem onClick={() => copyDbName(name)}>Copy name</ContextMenuItem>
        <ContextMenuItem onClick={() => onRefreshDatabases?.()}>Refresh</ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onClick={focusNewDatabase}>New database…</ContextMenuItem>
        {driver !== "sqlite" && (
          <ContextMenuItem
            variant="destructive"
            disabled={driver === "postgres" && isCurrent}
            title={
              driver === "postgres" && isCurrent
                ? "Connect to another database to drop this one"
                : undefined
            }
            onClick={() => openDropDatabase(name)}
          >
            Drop database…
          </ContextMenuItem>
        )}
      </ContextMenuContent>
    )
  }

  async function handleCreate() {
    const name = newDbName.trim()
    if (!name) return
    setCreating(true)
    try {
      await onCreateDatabase(name)
      setNewDbName("")
      selectDb(name)
    } finally {
      setCreating(false)
    }
  }

  useEffect(() => {
    if (!pickerOpen) {
      setPickerSearch("")
      setNewDbName("")
    }
  }, [pickerOpen])

  // Opened via the native menu (⇧⌘K / Connections > Switch Database…), which
  // has no direct handle on this internal dialog state.
  const isFirstOpenSignal = useRef(true)
  useEffect(() => {
    if (isFirstOpenSignal.current) {
      isFirstOpenSignal.current = false
      return
    }
    setPickerOpen(true)
  }, [openPickerSignal])

  useEffect(() => {
    if (!schemaPickerOpen) {
      setSchemaSearch("")
    }
  }, [schemaPickerOpen])

  return (
    <div className="bg-sidebar text-sidebar-foreground flex h-full w-60 shrink-0 flex-col border-r">
      <div className="p-2">
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <button
              onClick={() => setPickerOpen(true)}
              className="flex h-8 w-full items-center gap-1.5 rounded-md border bg-transparent px-2.5 text-xs transition-colors hover:bg-accent"
            >
              <Database className="text-muted-foreground size-3.5 shrink-0" />
              <span className="flex-1 truncate text-left">{database || "Select database"}</span>
              <ChevronDown className="text-muted-foreground size-3.5 shrink-0" />
            </button>
          </ContextMenuTrigger>
          {database && dbContextMenuItems(database)}
        </ContextMenu>
      </div>

      <Dialog open={pickerOpen} onOpenChange={setPickerOpen}>
        <DialogContent className="gap-0 p-0 sm:max-w-sm">
          <DialogHeader className="border-b px-4 py-3">
            <DialogTitle className="text-sm">Switch database</DialogTitle>
          </DialogHeader>

          <div className="border-b px-3 py-2">
            <div className="relative">
              <Search className="text-muted-foreground absolute left-2 top-1/2 size-3.5 -translate-y-1/2" />
              <Input
                autoFocus
                value={pickerSearch}
                onChange={(e) => setPickerSearch(e.target.value)}
                placeholder="Search databases…"
                className="h-8 pl-7 text-xs"
              />
            </div>
          </div>

          <ScrollArea className="max-h-64">
            <ul className="p-1">
              {filteredDbs.length === 0 && (
                <li className="text-muted-foreground px-3 py-2 text-xs">No results.</li>
              )}
              {filteredDbs.map((db) => (
                <ContextMenu key={db}>
                  <ContextMenuTrigger asChild>
                    <li>
                      <button
                        onClick={() => selectDb(db)}
                        className={cn(
                          "flex w-full items-center gap-2 rounded px-3 py-1.5 text-left text-xs transition-colors",
                          db === database
                            ? "bg-accent text-accent-foreground font-medium"
                            : "hover:bg-accent/50"
                        )}
                      >
                        <Database className="text-muted-foreground size-3.5 shrink-0" />
                        {db}
                      </button>
                    </li>
                  </ContextMenuTrigger>
                  {dbContextMenuItems(db)}
                </ContextMenu>
              ))}
            </ul>
          </ScrollArea>

          {canCreateDatabase && (
            <div className="border-t px-3 py-2">
              <p className="text-muted-foreground mb-1.5 text-[10px] font-medium uppercase tracking-wide">
                New database
              </p>
              <div className="flex gap-2">
                <Input
                  ref={createInputRef}
                  value={newDbName}
                  onChange={(e) => setNewDbName(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleCreate()}
                  placeholder="database_name"
                  className="h-7 flex-1 font-mono text-xs"
                />
                <Button
                  size="sm"
                  className="h-7 gap-1 px-2 text-xs"
                  disabled={!newDbName.trim() || creating}
                  onClick={handleCreate}
                >
                  <Plus className="size-3" />
                  Create
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {hasSchemas && (
        <div className="px-2 pb-2">
          <button
            onClick={() => setSchemaPickerOpen(true)}
            className="flex h-8 w-full items-center gap-1.5 rounded-md border bg-transparent px-2.5 text-xs transition-colors hover:bg-accent"
          >
            <Database className="text-muted-foreground size-3.5 shrink-0" />
            <span className="flex-1 truncate text-left">{schema || "Select schema"}</span>
            <ChevronDown className="text-muted-foreground size-3.5 shrink-0" />
          </button>
        </div>
      )}

      {hasSchemas && (
        <Dialog open={schemaPickerOpen} onOpenChange={setSchemaPickerOpen}>
          <DialogContent className="gap-0 p-0 sm:max-w-sm">
            <DialogHeader className="border-b px-4 py-3">
              <DialogTitle className="text-sm">Switch schema</DialogTitle>
            </DialogHeader>

            <div className="border-b px-3 py-2">
              <div className="relative">
                <Search className="text-muted-foreground absolute left-2 top-1/2 size-3.5 -translate-y-1/2" />
                <Input
                  autoFocus
                  value={schemaSearch}
                  onChange={(e) => setSchemaSearch(e.target.value)}
                  placeholder="Search schemas…"
                  className="h-8 pl-7 text-xs"
                />
              </div>
            </div>

            <ScrollArea className="max-h-64">
              <ul className="p-1">
                {filteredSchemas.length === 0 && (
                  <li className="text-muted-foreground px-3 py-2 text-xs">No results.</li>
                )}
                {filteredSchemas.map((s) => (
                  <li key={s}>
                    <button
                      onClick={() => { onSchemaChange?.(s); setSchemaPickerOpen(false) }}
                      className={cn(
                        "flex w-full items-center gap-2 rounded px-3 py-1.5 text-left text-xs transition-colors",
                        s === schema
                          ? "bg-accent text-accent-foreground font-medium"
                          : "hover:bg-accent/50"
                      )}
                    >
                      <Database className="text-muted-foreground size-3.5 shrink-0" />
                      {s}
                    </button>
                  </li>
                ))}
              </ul>
            </ScrollArea>
          </DialogContent>
        </Dialog>
      )}

      <div className="px-2 pb-2">
        <div className="relative">
          <Search className="text-muted-foreground absolute left-2 top-1/2 size-3.5 -translate-y-1/2" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter objects"
            className="h-7 pl-7 text-xs"
          />
        </div>
      </div>

      <ScrollArea className="min-h-0 flex-1">
        {loading ? (
          <div className="text-muted-foreground px-3 py-2 text-xs">Loading…</div>
        ) : (
          <div className="pb-2">
            {filtered.length > 0 && (
              <section className="px-1">
                <button
                  type="button"
                  onClick={() => toggleSection("tables")}
                  className="text-muted-foreground hover:text-foreground flex w-full items-center gap-1 px-2 py-1 text-[10px] font-medium uppercase tracking-wide"
                >
                  {collapsed.tables ? (
                    <ChevronRight className="size-3 shrink-0" />
                  ) : (
                    <ChevronDown className="size-3 shrink-0" />
                  )}
                  Tables ({filtered.length})
                </button>
                {!collapsed.tables && (
                  <TooltipProvider delayDuration={400}>
                  <ul>
                    {filtered.map((t) => (
                      <TableActionsMenu
                        key={t.name}
                        database={namespace}
                        table={t.name}
                        driver={driver ?? "mysql"}
                        rowCount={t.row_count}
                        canModifySchema={canModifySchema}
                        canExport={canExport}
                        isExplicit={isExplicit}
                        onOpenTable={onOpenTable}
                        onPlanRequired={onPlanRequired}
                        onMutated={onMutated}
                        onRenamed={(newName) => onRenamed?.(t.name, newName)}
                        onDropped={() => onDropped?.(t.name)}
                        onSchemaChanged={onSchemaChanged}
                      >
                        <li>
                          <button
                            onClick={() => onOpenTable(t.name)}
                            className={cn(
                              "flex w-full items-center gap-2 rounded py-1 pl-2 pr-3 text-left text-xs transition-colors",
                              activeTable === t.name
                                ? "bg-sidebar-accent text-sidebar-accent-foreground"
                                : "hover:bg-sidebar-accent/50"
                            )}
                          >
                            <Table2 className="text-muted-foreground size-3.5 shrink-0" />
                            <TableLabel name={t.name} />
                            <span
                              title={t.row_count.toLocaleString()}
                              className={cn(
                                "min-w-8 shrink-0 text-right tabular-nums text-[10px]",
                                activeTable === t.name
                                  ? "text-sidebar-accent-foreground/70"
                                  : "text-muted-foreground"
                              )}
                            >
                              {formatCount(t.row_count)}
                            </span>
                          </button>
                        </li>
                      </TableActionsMenu>
                    ))}
                  </ul>
                  </TooltipProvider>
                )}
              </section>
            )}

            {ENTITY_SECTIONS.map(({ kind, label, icon: Icon }) => {
              const items = entitiesByKind.get(kind)
              if (!items?.length) return null
              const isCollapsed = collapsed[kind] ?? true
              return (
                <section key={kind} className="px-1">
                  <button
                    type="button"
                    onClick={() => toggleSection(kind)}
                    className="text-muted-foreground hover:text-foreground flex w-full items-center gap-1 px-2 py-1 text-[10px] font-medium uppercase tracking-wide"
                  >
                    {isCollapsed ? (
                      <ChevronRight className="size-3 shrink-0" />
                    ) : (
                      <ChevronDown className="size-3 shrink-0" />
                    )}
                    {label} ({items.length})
                  </button>
                  {!isCollapsed && (
                    <ul>
                      {items.map((entity) => {
                        const id = entityTabId(entity)
                        return (
                          <ContextMenu key={id}>
                            <ContextMenuTrigger asChild>
                              <li>
                                <button
                                  onClick={() => onOpenEntity(entity)}
                                  className={cn(
                                    "flex w-full items-center gap-2 rounded px-2 py-1 text-left text-xs transition-colors",
                                    activeEntityId === id
                                      ? "bg-sidebar-accent text-sidebar-accent-foreground"
                                      : "hover:bg-sidebar-accent/50"
                                  )}
                                >
                                  <Icon className="text-muted-foreground size-3.5 shrink-0" />
                                  <span className="min-w-0 flex-1 truncate">{entity.name}</span>
                                  {entity.extra && (
                                    <span className="text-muted-foreground max-w-[40%] shrink-0 truncate text-right text-[10px]">
                                      {entity.extra}
                                    </span>
                                  )}
                                </button>
                              </li>
                            </ContextMenuTrigger>
                            <ContextMenuContent className="w-48">
                              <ContextMenuItem onClick={() => onOpenEntity(entity)}>
                                Open
                              </ContextMenuItem>
                              <ContextMenuItem
                                onClick={() => onOpenEntity(entity, "definition")}
                              >
                                Open Definition
                              </ContextMenuItem>
                              <ContextMenuSeparator />
                              <ContextMenuItem onClick={() => copyCreate(entity)}>
                                Copy CREATE statement
                              </ContextMenuItem>
                            </ContextMenuContent>
                          </ContextMenu>
                        )
                      })}
                    </ul>
                  )}
                </section>
              )
            })}
          </div>
        )}
      </ScrollArea>

      <TypeNameConfirmModal
        open={dropDbTarget !== null}
        title="Drop database"
        objectName={dropDbTarget ?? ""}
        sql={dropDbSql}
        confirming={dropDbConfirming}
        onConfirm={confirmDropDatabase}
        onClose={closeDropDatabase}
      />
    </div>
  )
}

// Number of trailing characters kept intact when a table name is long enough to
// need middle truncation (so e.g. "agent_conversation_messages" renders as
// "agent_conv…_messages" instead of dropping the meaningful suffix).
const TABLE_NAME_TAIL = 8

// TableLabel renders a table name that fits the available width. Short names
// render plainly; long names are middle-truncated (head ellipsizes, tail stays)
// and get a tooltip with the full name. Wrapped in min-w-0 so it shrinks inside
// the flex row and never pushes the row count off the right edge.
function TableLabel({ name }: { name: string }) {
  if (name.length <= TABLE_NAME_TAIL + 4) {
    return <span className="min-w-0 flex-1 truncate">{name}</span>
  }
  const head = name.slice(0, name.length - TABLE_NAME_TAIL)
  const tail = name.slice(name.length - TABLE_NAME_TAIL)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="flex min-w-0 flex-1 overflow-hidden">
          <span className="min-w-0 truncate">{head}</span>
          <span className="shrink-0">{tail}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="right">{name}</TooltipContent>
    </Tooltip>
  )
}
