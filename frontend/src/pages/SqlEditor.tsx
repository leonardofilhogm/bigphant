import { useEffect, useMemo, useRef, useState } from "react"
import { History, Loader2, Maximize2, Minimize2, Play, Plus, X } from "lucide-react"
import { toast } from "sonner"
import { useTheme } from "next-themes"
import CodeMirror, {
  Decoration,
  EditorView,
  GutterMarker,
  RangeSetBuilder,
  ViewPlugin,
  gutter,
  keymap,
  Prec,
  type ViewUpdate,
} from "@uiw/react-codemirror"
import {
  MySQL,
  sql,
  schemaCompletionSource,
  keywordCompletionSource,
} from "@codemirror/lang-sql"
import { acceptCompletion, autocompletion } from "@codemirror/autocomplete"
import { indentWithTab } from "@codemirror/commands"

import { fromColumnSource } from "@/lib/sqlCompletion"
import { splitStatements, type SqlDriver, type StatementSpan } from "@/lib/sqlSplit"

import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable"
import { DataGrid } from "@/components/DataGrid"
import { cn } from "@/lib/utils"
import { api } from "@/lib/api"
import type { RawResult, ResultSet } from "@/lib/types"

// Above this doc size, skip highlight/gutter decorations (not execution) to
// keep typing latency flat (S4). The splitter itself stays O(n) and cheap.
const MAX_DECORATION_LEN = 200_000

interface StatementOutcome {
  sql: string
  result?: ResultSet | null
  affected?: number | null
  duration?: number | null
  error?: string
  skipped?: boolean
}

interface EditorTab {
  id: number
  name: string
  sql: string
  runs: StatementOutcome[]
  selected: number
  running: { current: number; total: number } | null
}

interface SqlEditorProps {
  database: string
  driver: string
  // table → column names, drives table/column autocomplete. Empty until loaded.
  schema?: Record<string, string[]>
  onMutate: (label?: string) => void
  // Pauses a run on a destructive statement. `resume` re-runs it with the
  // bypass flag and continues the sequence; `abort` cancels the rest.
  onDestructive: (sql: string, resume: () => Promise<void>, abort: () => void) => void
  // A request from elsewhere in the workspace (currently the AI Assistant) to
  // open SQL in a new editor tab. `seq` increments per request so repeat sends
  // of the same text still register; the editor stays mounted behind a `hidden`
  // class, so a prop change is the only signal it gets.
  openRequest?: { sql: string; seq: number }
}

let tabSeq = 2

function toSqlDriver(driver: string): SqlDriver {
  if (driver === "postgres") return "postgres"
  if (driver === "sqlite") return "sqlite"
  return "mysql"
}

function keywordOf(stmt: string): string {
  return stmt.trim().split(/\s+/)[0]?.toUpperCase() ?? ""
}

// Statement containing `pos`; a cursor in the gap after a `;` belongs to the
// preceding statement, per docs/specs/sql-editor-statement-splitting.md M2/M3.
function statementAtCursor(spans: StatementSpan[], pos: number): StatementSpan | null {
  if (spans.length === 0) return null
  for (const s of spans) {
    if (pos >= s.from && pos <= s.to) return s
  }
  let preceding: StatementSpan | null = null
  for (const s of spans) {
    if (s.to <= pos) preceding = s
    else break
  }
  return preceding ?? spans[0]
}

// Subtle full-line background on the statement under the cursor. Recomputed
// on doc/selection change; a no-op for single-statement tabs or documents
// above the decoration size cap.
function statementHighlightPlugin(driver: SqlDriver) {
  function build(view: EditorView) {
    const text = view.state.doc.toString()
    if (text.length > MAX_DECORATION_LEN) return Decoration.none
    const spans = splitStatements(text, driver)
    if (spans.length < 2) return Decoration.none
    const stmt = statementAtCursor(spans, view.state.selection.main.head)
    if (!stmt) return Decoration.none
    const startLine = view.state.doc.lineAt(stmt.from).number
    const endLine = view.state.doc.lineAt(stmt.to).number
    const builder = new RangeSetBuilder<Decoration>()
    for (let ln = startLine; ln <= endLine; ln++) {
      const line = view.state.doc.line(ln)
      builder.add(line.from, line.from, Decoration.line({ class: "cm-current-statement" }))
    }
    return builder.finish()
  }

  return ViewPlugin.fromClass(
    class {
      decorations: ReturnType<typeof build>
      constructor(view: EditorView) {
        this.decorations = build(view)
      }
      update(update: ViewUpdate) {
        if (update.docChanged || update.selectionSet) {
          this.decorations = build(update.view)
        }
      }
    },
    { decorations: (v) => v.decorations }
  )
}

class StatementDotMarker extends GutterMarker {
  eq() {
    return true
  }
  toDOM() {
    const dot = document.createElement("div")
    dot.className = "cm-statement-dot"
    return dot
  }
}
const statementDot = new StatementDotMarker()

// Faint gutter dot at each statement's first line when a tab has >=2
// statements (S2) — makes the split visible without moving the cursor.
function statementGutter(driver: SqlDriver) {
  return gutter({
    class: "cm-statement-gutter",
    markers(view) {
      const builder = new RangeSetBuilder<GutterMarker>()
      const text = view.state.doc.toString()
      if (text.length > MAX_DECORATION_LEN) return builder.finish()
      const spans = splitStatements(text, driver)
      if (spans.length < 2) return builder.finish()
      for (const s of spans) {
        const line = view.state.doc.lineAt(s.from)
        builder.add(line.from, line.from, statementDot)
      }
      return builder.finish()
    },
  })
}

const statementDecorationTheme = EditorView.baseTheme({
  ".cm-current-statement": { backgroundColor: "color-mix(in srgb, currentColor 6%, transparent)" },
  ".cm-statement-gutter": { width: "10px" },
  ".cm-statement-gutter .cm-statement-dot": {
    width: "4px",
    height: "4px",
    borderRadius: "50%",
    background: "currentColor",
    opacity: 0.35,
    margin: "8px auto 0",
  },
})

type ExecResult =
  | { status: "ok"; entry: StatementOutcome; mutated: boolean }
  | { status: "blocked" }
  | { status: "confirm" }
  | { status: "error"; message: string }

function toOutcome(stmt: string, raw: RawResult): { entry: StatementOutcome; mutated: boolean } {
  if (raw.is_query && raw.result_set) {
    return { entry: { sql: stmt, result: raw.result_set, duration: raw.duration_ms }, mutated: false }
  }
  return { entry: { sql: stmt, affected: raw.affected_rows, duration: raw.duration_ms }, mutated: true }
}

export function SqlEditor({
  database,
  driver,
  schema,
  onMutate,
  onDestructive,
  openRequest,
}: SqlEditorProps) {
  const sqlDriver = toSqlDriver(driver)

  const [tabs, setTabs] = useState<EditorTab[]>([
    { id: 1, name: "Query 1", sql: "", runs: [], selected: 0, running: null },
  ])
  const [activeId, setActiveId] = useState(1)
  const [history, setHistory] = useState<string[]>([])
  const [editorFullscreen, setEditorFullscreen] = useState(false)
  const [selection, setSelection] = useState({ head: 0, from: 0, to: 0 })
  const { resolvedTheme } = useTheme()

  const active = tabs.find((t) => t.id === activeId)!

  // Open incoming SQL in its own tab so whatever the user was drafting survives.
  useEffect(() => {
    if (!openRequest?.sql) return
    const id = tabSeq++
    setTabs((prev) => [
      ...prev,
      { id, name: `Query ${id}`, sql: openRequest.sql, runs: [], selected: 0, running: null },
    ])
    setActiveId(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRequest?.seq])

  const spans = useMemo(() => splitStatements(active.sql, sqlDriver), [active.sql, sqlDriver])

  async function execOne(stmt: string): Promise<ExecResult> {
    try {
      const raw = await api.executeRaw(stmt, { bypass_destructive_check: false, database })
      if (raw.status === "destructive_blocked") return { status: "blocked" }
      if (raw.status === "destructive_confirm") return { status: "confirm" }
      const { entry, mutated } = toOutcome(stmt, raw)
      return { status: "ok", entry, mutated }
    } catch (e) {
      return { status: "error", message: String(e) }
    }
  }

  async function execBypass(
    stmt: string
  ): Promise<{ status: "ok"; entry: StatementOutcome; mutated: boolean } | { status: "error"; message: string }> {
    try {
      const raw = await api.executeRaw(stmt, { bypass_destructive_check: true, database })
      const { entry, mutated } = toOutcome(stmt, raw)
      return { status: "ok", entry, mutated }
    } catch (e) {
      return { status: "error", message: String(e) }
    }
  }

  // Sequencer (M5): runs `list` serially through the existing per-statement
  // gates, stopping on the first error or a cancelled destructive confirm.
  async function runStatements(tabId: number, list: StatementSpan[]) {
    if (list.length === 0) return

    setTabs((prev) =>
      prev.map((t) =>
        t.id === tabId ? { ...t, runs: [], selected: 0, running: { current: 0, total: list.length } } : t
      )
    )

    const collected: StatementOutcome[] = []
    function appendOutcome(entry: StatementOutcome) {
      collected.push(entry)
      setTabs((prev) => prev.map((t) => (t.id === tabId ? { ...t, runs: [...t.runs, entry] } : t)))
    }

    let mutated = false
    let totalAffected = 0
    let stoppedAt = -1

    for (let idx = 0; idx < list.length; idx++) {
      const stmt = list[idx].text
      setTabs((prev) =>
        prev.map((t) => (t.id === tabId ? { ...t, running: { current: idx + 1, total: list.length } } : t))
      )
      setHistory((h) => [stmt, ...h].slice(0, 50))

      const outcome = await execOne(stmt)

      if (outcome.status === "ok") {
        appendOutcome(outcome.entry)
        if (outcome.mutated) {
          mutated = true
          totalAffected += outcome.entry.affected ?? 0
        }
        continue
      }

      if (outcome.status === "error") {
        toast.error("Query failed", { description: outcome.message })
        appendOutcome({ sql: stmt, error: outcome.message })
        stoppedAt = idx
        break
      }

      if (outcome.status === "blocked") {
        toast.error("Blocked: destructive statement without WHERE clause")
        appendOutcome({ sql: stmt, error: "Blocked — destructive statement without WHERE clause" })
        stoppedAt = idx
        break
      }

      // outcome.status === "confirm": pause the sequence for the modal.
      const cancelled = await new Promise<boolean>((resolve) => {
        onDestructive(
          stmt,
          async () => {
            const r = await execBypass(stmt)
            if (r.status === "error") {
              toast.error("Query failed", { description: r.message })
              appendOutcome({ sql: stmt, error: r.message })
              resolve(true)
              return
            }
            appendOutcome(r.entry)
            if (r.mutated) {
              mutated = true
              totalAffected += r.entry.affected ?? 0
            }
            resolve(false)
          },
          () => resolve(true)
        )
      })
      if (cancelled) {
        stoppedAt = idx
        break
      }
    }

    if (stoppedAt >= 0 && stoppedAt + 1 < list.length) {
      const skipped = list.slice(stoppedAt + 1).map((s) => ({ sql: s.text, skipped: true }))
      collected.push(...skipped)
      setTabs((prev) => prev.map((t) => (t.id === tabId ? { ...t, runs: [...t.runs, ...skipped] } : t)))
    }

    const errIdx = collected.findIndex((r) => r.error)
    setTabs((prev) =>
      prev.map((t) =>
        t.id === tabId
          ? { ...t, running: null, selected: errIdx >= 0 ? errIdx : Math.max(collected.length - 1, 0) }
          : t
      )
    )

    if (mutated) {
      const label =
        list.length === 1
          ? `${keywordOf(list[0].text)} — ${totalAffected} row(s) affected`
          : `${list.length} statements — ${totalAffected} row(s) affected`
      onMutate(label)
    }

    if (list.length > 1) {
      if (stoppedAt >= 0) {
        toast.error(`Stopped — ${stoppedAt} of ${list.length} statement${list.length !== 1 ? "s" : ""} executed`)
      } else {
        toast.success(`${list.length} statements OK${totalAffected > 0 ? ` · ${totalAffected} row(s) affected` : ""}`)
      }
    } else if (stoppedAt < 0) {
      const only = collected[0]
      if (only?.affected != null) toast.success(`${only.affected} row(s) affected`)
    }
  }

  function handleRun() {
    if (active.running || spans.length === 0) return
    const hasSelection = selection.from !== selection.to
    const list = hasSelection
      ? spans.filter((s) => s.from < selection.to && s.to > selection.from)
      : (() => {
          const stmt = statementAtCursor(spans, selection.head)
          return stmt ? [stmt] : []
        })()
    if (list.length > 0) runStatements(activeId, list)
  }

  function handleRunAll() {
    if (active.running || spans.length === 0) return
    runStatements(activeId, spans)
  }

  // CodeMirror reconfigures when `extensions` identity changes, so build it
  // once per (schema, driver) and reach the latest run handlers through refs
  // to avoid stale closures in the ⌘↵ / ⌘⇧↵ keymap.
  const runRef = useRef<() => void>(() => {})
  const runAllRef = useRef<() => void>(() => {})
  const extensions = useMemo(
    () => [
      sql({ dialect: MySQL, upperCaseKeywords: true }),
      // Order matters: FROM-clause columns first, then table/schema names,
      // then keywords. `override` replaces lang-sql's default source so the
      // three run together at one position.
      autocompletion({
        override: [
          fromColumnSource(schema ?? {}),
          schemaCompletionSource({ dialect: MySQL, schema }),
          keywordCompletionSource(MySQL, true),
        ],
      }),
      statementHighlightPlugin(sqlDriver),
      statementGutter(sqlDriver),
      statementDecorationTheme,
      EditorView.updateListener.of((update) => {
        if (update.selectionSet || update.docChanged) {
          const sel = update.state.selection.main
          setSelection({ head: sel.head, from: sel.from, to: sel.to })
        }
      }),
      // Tab accepts an open completion, otherwise indents (Shift-Tab dedents).
      Prec.highest(
        keymap.of([
          { key: "Mod-Enter", run: () => (runRef.current(), true) },
          { key: "Mod-Shift-Enter", run: () => (runAllRef.current(), true) },
          { key: "Tab", run: acceptCompletion },
          indentWithTab,
        ])
      ),
    ],
    [schema, sqlDriver]
  )

  function patch(patch: Partial<EditorTab>) {
    setTabs((prev) => prev.map((t) => (t.id === activeId ? { ...t, ...patch } : t)))
  }

  function addTab() {
    const id = tabSeq++
    setTabs((prev) => [...prev, { id, name: `Query ${id}`, sql: "", runs: [], selected: 0, running: null }])
    setActiveId(id)
  }

  function closeTab(id: number) {
    setTabs((prev) => {
      const next = prev.filter((t) => t.id !== id)
      if (next.length === 0) return prev
      if (id === activeId) setActiveId(next[next.length - 1].id)
      return next
    })
  }

  runRef.current = handleRun
  runAllRef.current = handleRunAll

  const hasSelection = selection.from !== selection.to
  const runLabel = hasSelection ? "Run selection" : "Run"

  const editor = (
    <div className="h-full overflow-auto text-xs [&_.cm-editor]:h-full [&_.cm-editor]:bg-transparent [&_.cm-gutters]:bg-transparent">
      <CodeMirror
        value={active.sql}
        height="100%"
        theme={resolvedTheme === "dark" ? "dark" : "light"}
        extensions={extensions}
        onChange={(value) => patch({ sql: value })}
        placeholder="Write SQL — ⌘↵ runs the statement at the cursor, ⌘⇧↵ runs all"
        basicSetup={{ foldGutter: false }}
      />
    </div>
  )

  const runs = active.runs
  const selectedRun = runs[active.selected] ?? null
  const showSwitcher = runs.length > 1
  const totalDuration = runs.reduce((sum, r) => sum + (r.duration ?? 0), 0)
  const resultSetCount = runs.filter((r) => r.result).length

  const results = (
    <div className="flex h-full min-h-0 flex-col">
      {active.running ? (
        <div className="text-muted-foreground flex h-full items-center justify-center gap-2 text-xs">
          <Loader2 className="size-4 animate-spin" /> Running {active.running.current}/{active.running.total}…
        </div>
      ) : runs.length === 0 ? (
        <div className="text-muted-foreground flex h-full items-center justify-center text-xs">
          Results appear here.
        </div>
      ) : (
        <>
          {showSwitcher && (
            <div className="flex items-center gap-1 overflow-x-auto border-b px-2 py-1">
              {runs.map((r, i) => (
                <button
                  key={i}
                  onClick={() => patch({ selected: i })}
                  className={cn(
                    "shrink-0 rounded px-2 py-0.5 font-mono text-[11px]",
                    i === active.selected
                      ? "bg-muted text-foreground"
                      : "text-muted-foreground hover:bg-muted/50",
                    r.error && "text-destructive"
                  )}
                >
                  {i + 1} {r.skipped ? "⊘" : r.error ? "✕ " : ""}
                  {keywordOf(r.sql)}
                </button>
              ))}
            </div>
          )}
          <div className="min-h-0 flex-1">
            {selectedRun?.error ? (
              <pre className="text-destructive h-full overflow-auto p-3 font-mono text-xs whitespace-pre-wrap">
                {selectedRun.error}
              </pre>
            ) : selectedRun?.skipped ? (
              <div className="text-muted-foreground flex h-full items-center justify-center text-xs">
                Skipped — run stopped before this statement.
              </div>
            ) : selectedRun?.result ? (
              <DataGrid
                columns={selectedRun.result.columns}
                visible={new Set(selectedRun.result.columns.map((c) => c.name))}
                rows={selectedRun.result.rows}
                selected={new Set()}
                activeRow={null}
                onToggleRow={() => {}}
                onToggleAll={() => {}}
                onRowClick={() => {}}
                onCellCommit={() => {}}
                editMode="side_panel"
              />
            ) : (
              <div className="text-muted-foreground flex h-full items-center justify-center text-xs">
                {selectedRun?.affected != null
                  ? `${selectedRun.affected} row(s) affected${selectedRun.duration != null ? ` · ${selectedRun.duration}ms` : ""}`
                  : "No result."}
              </div>
            )}
          </div>
          {(selectedRun?.result || showSwitcher) && (
            <div className="text-muted-foreground border-t px-3 py-1 text-[11px]">
              {selectedRun?.result &&
                `${selectedRun.result.row_count} row${selectedRun.result.row_count !== 1 ? "s" : ""}${
                  selectedRun.duration != null ? ` · ${selectedRun.duration}ms` : ""
                }`}
              {showSwitcher &&
                ` ${selectedRun?.result ? "· " : ""}${runs.length} statements · ${resultSetCount} result set${
                  resultSetCount !== 1 ? "s" : ""
                } · ${totalDuration}ms total`}
            </div>
          )}
        </>
      )}
    </div>
  )

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-1 border-b px-1.5 pt-1">
        {tabs.map((t) => (
          <div
            key={t.id}
            onClick={() => setActiveId(t.id)}
            className={cn(
              "group flex cursor-pointer items-center gap-1.5 rounded-t border border-b-0 px-2.5 py-1 text-xs",
              t.id === activeId ? "bg-background" : "bg-muted/40 text-muted-foreground"
            )}
          >
            {t.name}
            <button
              onClick={(e) => {
                e.stopPropagation()
                closeTab(t.id)
              }}
              className="opacity-0 group-hover:opacity-100"
            >
              <X className="size-3" />
            </button>
          </div>
        ))}
        <Button variant="ghost" size="icon" className="size-6" onClick={addTab}>
          <Plus className="size-3.5" />
        </Button>
      </div>

      <div className="flex items-center gap-1 border-b px-2 py-1.5">
        <Button
          size="sm"
          className="h-7 gap-1 text-xs"
          onClick={handleRun}
          disabled={!!active.running}
          title="Runs the statement at the cursor — or the selected statements, if you have a selection"
        >
          <Play className="size-3.5" /> {runLabel}
          <span className="ml-1 opacity-60">⌘↵</span>
        </Button>
        {spans.length >= 2 && (
          <Button
            variant="outline"
            size="sm"
            className="h-7 gap-1 text-xs"
            onClick={handleRunAll}
            disabled={!!active.running}
            title="Runs every statement in this tab, in order"
          >
            <Play className="size-3.5" /> Run All ({spans.length})
            <span className="ml-1 opacity-60">⌘⇧↵</span>
          </Button>
        )}
        <Separator orientation="vertical" className="mx-1 h-5" />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm" className="h-7 gap-1 text-xs">
              <History className="size-3.5" /> History
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-w-sm">
            <DropdownMenuLabel className="text-xs">Session history</DropdownMenuLabel>
            <DropdownMenuSeparator />
            {history.length === 0 && (
              <div className="text-muted-foreground px-2 py-1.5 text-xs">No queries yet.</div>
            )}
            {history.map((h, i) => (
              <DropdownMenuItem
                key={i}
                className="font-mono text-[11px]"
                onClick={() => patch({ sql: h })}
              >
                <span className="truncate">{h.replace(/\s+/g, " ")}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <div className="ml-auto">
          <Button
            variant="ghost"
            size="icon"
            className="size-7"
            title={editorFullscreen ? "Exit full screen" : "Full screen editor"}
            onClick={() => setEditorFullscreen((v) => !v)}
          >
            {editorFullscreen ? (
              <Minimize2 className="size-3.5" />
            ) : (
              <Maximize2 className="size-3.5" />
            )}
          </Button>
        </div>
      </div>

      {editorFullscreen ? (
        <div className="min-h-0 flex-1">{editor}</div>
      ) : (
        <ResizablePanelGroup orientation="vertical" className="min-h-0 flex-1">
          <ResizablePanel defaultSize="30%" minSize="10%">
            {editor}
          </ResizablePanel>
          <ResizableHandle withHandle />
          <ResizablePanel defaultSize="70%" minSize="10%">
            {results}
          </ResizablePanel>
        </ResizablePanelGroup>
      )}
    </div>
  )
}
