import { useEffect, useRef, useState } from "react"
import {
  Loader2,
  Send,
  Sparkles,
  FileText,
  ShieldCheck,
  ShieldAlert,
  ChevronRight,
  SquareArrowOutUpRight,
  SquarePen,
  Terminal,
} from "lucide-react"
import ReactMarkdown from "react-markdown"
import remarkGfm from "remark-gfm"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { Badge } from "@/components/ui/badge"
import { AIConsentDialog } from "@/components/AIConsentDialog"
import { DBContextEditor } from "@/components/DBContextEditor"
import { EventsOn } from "../../wailsjs/runtime/runtime"
import { api } from "@/lib/api"
import { cn } from "@/lib/utils"
import type {
  AIChatMessage,
  AIDataPolicy,
  AIResultEvent,
  AIStatus,
  AIToolEvent,
} from "@/lib/types"

// What each tier sends, for the header badge.
const POLICY_BADGE: Record<AIDataPolicy, { label: string; title: string }> = {
  propose: {
    label: "proposes SQL only",
    title: "The assistant cannot run queries. Only your schema is sent to OpenRouter.",
  },
  execute_blind: {
    label: "no data sent",
    title:
      "Queries run and results are shown here, but only column names and a row count are sent to OpenRouter.",
  },
  full: {
    label: "sends rows to AI",
    title: "Result rows — including every column value — are sent to OpenRouter.",
  },
}

interface AIAssistantProps {
  database: string
  active: boolean
  // Opens a statement in a new SQL editor tab, so a result can be explored in
  // the real DataGrid instead of this panel's read-only preview.
  onOpenInEditor?: (sql: string) => void
}

// AIAssistant is the per-connection agentic chat. The model answers questions
// about the active database by running read-only SQL through the backend; each
// query it runs surfaces here via the "ai:tool" event.
export function AIAssistant({ database, active, onOpenInEditor }: AIAssistantProps) {
  const [status, setStatus] = useState<AIStatus | null>(null)
  const [messages, setMessages] = useState<AIChatMessage[]>([])
  const [input, setInput] = useState("")
  const [busy, setBusy] = useState(false)
  const [toolLog, setToolLog] = useState<AIToolEvent[]>([])
  const [results, setResults] = useState<Record<string, AIResultEvent>>({})
  const [policy, setPolicy] = useState<AIDataPolicy>("execute_blind")
  const [consentOpen, setConsentOpen] = useState(false)
  const [contextOpen, setContextOpen] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)

  function refreshStatus() {
    api
      .aiAssistantStatus(database)
      .then(setStatus)
      .catch(() => setStatus(null))
  }

  useEffect(() => {
    refreshStatus()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [database])

  // Surface each read-only query the assistant runs while a turn is in flight.
  useEffect(() => {
    const off = EventsOn("ai:tool", (ev: AIToolEvent) => setToolLog((prev) => [...prev, ev]))
    return () => off()
  }, [])

  // Result sets arrive separately from the tool log because under the
  // execute_blind policy the model never receives these rows — this panel is
  // the only place they are shown at all.
  useEffect(() => {
    const off = EventsOn("ai:result", (ev: AIResultEvent) =>
      setResults((prev) => ({ ...prev, [ev.sql]: ev }))
    )
    return () => off()
  }, [])

  // Keep the header badge honest about what the current tier transmits.
  useEffect(() => {
    if (!active) return
    api
      .getAIPolicy()
      .then((p) => setPolicy(p.data_policy))
      .catch(() => {})
  }, [active, busy])

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight })
  }, [messages, toolLog])

  async function send() {
    const text = input.trim()
    if (!text || busy) return
    const next = [...messages, { role: "user", content: text }]
    setMessages(next)
    setInput("")
    setToolLog([])
    setResults({})
    setBusy(true)
    try {
      const res = await api.aiChat({ database, messages: next })
      setMessages((prev) => [...prev, { role: "assistant", content: res.answer }])
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "AI request failed")
      setMessages((prev) => [
        ...prev,
        { role: "assistant", content: "⚠️ " + (e instanceof Error ? e.message : "Request failed") },
      ])
    } finally {
      setBusy(false)
    }
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      send()
    }
  }

  // Clear the thread so the next request starts with no prior turns. Each turn
  // re-sends the whole conversation to OpenRouter, so a fresh chat keeps token
  // costs (and latency) bounded.
  function newChat() {
    if (busy) return
    setMessages([])
    setToolLog([])
    setResults({})
    setInput("")
  }

  if (!status) {
    return (
      <div className="text-muted-foreground flex h-full items-center justify-center text-sm">
        <Loader2 className="mr-2 size-4 animate-spin" /> Loading assistant…
      </div>
    )
  }

  if (!status.has_key) {
    return (
      <Empty
        title="Add your OpenRouter API key"
        body="Open the AI menu (⌘⇧A) and paste your OpenRouter key, then pick a model. Your key is encrypted on disk and only ever sent to OpenRouter. The same dialog controls how much of your data the assistant may transmit."
      />
    )
  }

  if (!status.enabled) {
    return (
      <>
        <div className="flex h-full flex-col items-center justify-center gap-4 p-8 text-center">
          <Sparkles className="text-muted-foreground size-8" />
          <div className="max-w-sm space-y-1">
            <p className="text-sm font-medium">AI Assistant is not enabled for {database}</p>
            <p className="text-muted-foreground text-xs">
              Enabling maps the schema into an editable context file and provisions a read-only
              database user so every AI query is SELECT-only.
            </p>
          </div>
          <Button onClick={() => setConsentOpen(true)}>
            <Sparkles className="size-4" /> Enable AI Assistant
          </Button>
        </div>
        <AIConsentDialog
          open={consentOpen}
          onOpenChange={setConsentOpen}
          database={database}
          onEnabled={(r) => {
            toast.success(
              r.mode === "db_user"
                ? "AI Assistant enabled with a read-only database user"
                : "AI Assistant enabled (app-layer read-only enforcement)"
            )
            refreshStatus()
          }}
        />
      </>
    )
  }

  return (
    <div className="flex h-full flex-col">
      {/* Header */}
      <div className="flex items-center gap-2 border-b px-3 py-1.5">
        <Sparkles className="size-4" />
        <span className="text-sm font-medium">AI Assistant</span>
        <Badge variant="secondary" className="h-4 gap-1 px-1.5 text-[10px]">
          <ShieldCheck className="size-2.5" />
          {status.mode === "db_user" ? "read-only user" : "read-only"}
        </Badge>
        {/* Read-only prevents writes; this badge is the separate question of
            what gets transmitted. */}
        <Badge
          variant={policy === "full" ? "outline" : "secondary"}
          className={cn(
            "h-4 gap-1 px-1.5 text-[10px]",
            policy === "full" && "border-amber-500/50 text-amber-600"
          )}
          title={POLICY_BADGE[policy].title}
        >
          {policy === "full" ? (
            <ShieldAlert className="size-2.5" />
          ) : (
            <ShieldCheck className="size-2.5" />
          )}
          {POLICY_BADGE[policy].label}
        </Badge>
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto h-7 gap-1 text-xs"
          onClick={newChat}
          disabled={busy || messages.length === 0}
          title="Start a new chat (clears context to save tokens)"
        >
          <SquarePen className="size-3.5" /> New chat
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="h-7 gap-1 text-xs"
          onClick={() => setContextOpen(true)}
        >
          <FileText className="size-3.5" /> Context
        </Button>
      </div>

      {/* Thread */}
      <div ref={scrollRef} className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        {messages.length === 0 && (
          <div className="text-muted-foreground mx-auto max-w-md pt-8 text-center text-sm">
            Ask anything about <span className="font-medium">{database}</span> — for example,
            "how many orders were placed last month?" or "which customers have no email?"
          </div>
        )}
        {messages.map((m, i) => (
          <div key={i} className={cn("flex", m.role === "user" ? "justify-end" : "justify-start")}>
            <div
              className={cn(
                "max-w-[85%] rounded-lg px-3 py-2 text-sm",
                m.role === "user" ? "bg-primary text-primary-foreground" : "bg-muted"
              )}
            >
              {m.role === "assistant" ? (
                <div className="ai-markdown space-y-2 [&_code]:rounded [&_code]:bg-black/10 [&_code]:px-1 [&_table]:w-full [&_table]:text-xs [&_td]:border [&_td]:px-1.5 [&_th]:border [&_th]:px-1.5">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{m.content}</ReactMarkdown>
                </div>
              ) : (
                <span className="whitespace-pre-wrap">{m.content}</span>
              )}
            </div>
          </div>
        ))}

        {/* The tool log outlives the turn on purpose: under execute_blind these
            result tables are the only place the rows are ever shown, so they
            must not disappear when `busy` clears. */}
        {(busy || toolLog.length > 0) && (
          <div className="text-muted-foreground space-y-1.5 text-xs">
            {busy ? (
              <div className="flex items-center gap-2">
                <Loader2 className="size-3.5 animate-spin" /> Thinking…
              </div>
            ) : (
              // Labelled explicitly: this is the record of what actually ran,
              // which is the user's check against an answer that describes a
              // query it never executed.
              <div className="flex items-center gap-1.5 font-medium">
                <Terminal className="size-3" />
                {toolLog.length === 1 ? "Query run" : `${toolLog.length} queries run`} this turn
              </div>
            )}
            {toolLog.map((ev, i) => (
              <div key={i} className="ml-5 space-y-1">
                <div className="font-mono">
                  <span className={ev.error ? "text-destructive" : "text-emerald-600"}>
                    {ev.error ? "✗" : "✓"}
                  </span>{" "}
                  <span className="opacity-80">{ev.sql}</span>
                  {!ev.error && <span className="opacity-50"> → {ev.row_count} row(s)</span>}
                </div>
                {results[ev.sql] && (
                  <ResultPreview result={results[ev.sql]} onOpenInEditor={onOpenInEditor} />
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Composer */}
      <div className="border-t p-2">
        <div className="flex items-end gap-2">
          <Textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Ask about your data… (⌘↵ to send)"
            className="max-h-40 min-h-[2.5rem] flex-1 resize-none"
            disabled={busy || !active}
          />
          <Button size="icon" onClick={send} disabled={busy || !input.trim()} title="Send (⌘↵)">
            {busy ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
          </Button>
        </div>
      </div>

      <DBContextEditor open={contextOpen} onOpenChange={setContextOpen} database={database} />
    </div>
  )
}

// ResultPreview renders a query's rows locally. Collapsed by default so a long
// tool log stays readable; capped so a wide result cannot blow up the panel.
function ResultPreview({
  result,
  onOpenInEditor,
}: {
  result: AIResultEvent
  onOpenInEditor?: (sql: string) => void
}) {
  // Open by default — under execute_blind this table is the answer, not an
  // appendix to it.
  const [open, setOpen] = useState(true)
  if (result.rows.length === 0) return null

  const shown = result.rows.slice(0, 20)
  return (
    <div className="ml-3">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="text-muted-foreground hover:text-foreground flex items-center gap-1 text-[11px]"
        >
          <ChevronRight className={cn("size-3 transition-transform", open && "rotate-90")} />
          {open ? "Hide" : "Show"} {result.rows.length} row(s)
        </button>
        {onOpenInEditor && (
          <button
            type="button"
            onClick={() => onOpenInEditor(result.sql)}
            className="text-muted-foreground hover:text-foreground flex items-center gap-1 text-[11px]"
            title="Open this query in a new SQL editor tab"
          >
            <SquareArrowOutUpRight className="size-3" />
            Open in SQL editor
          </button>
        )}
      </div>
      {open && (
        <div className="mt-1 max-h-56 overflow-auto rounded border">
          <table className="w-full text-[11px]">
            <thead className="bg-muted sticky top-0">
              <tr>
                {result.columns.map((c) => (
                  <th key={c} className="border-b px-1.5 py-1 text-left font-medium">
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shown.map((row, i) => (
                <tr key={i} className="even:bg-muted/40">
                  {row.map((cell, j) => (
                    <td key={j} className="max-w-[16rem] truncate px-1.5 py-1 font-mono">
                      {cell === null ? (
                        <span className="opacity-40">NULL</span>
                      ) : (
                        String(cell)
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {result.rows.length > shown.length && (
            <div className="text-muted-foreground border-t px-1.5 py-1 text-[10px]">
              Showing the first {shown.length} of {result.rows.length} rows.
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function Empty({ title, body }: { title: string; body: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center">
      <Sparkles className="text-muted-foreground size-8" />
      <p className="text-sm font-medium">{title}</p>
      <p className="text-muted-foreground max-w-sm text-xs">{body}</p>
    </div>
  )
}
