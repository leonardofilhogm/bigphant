import { useEffect, useState } from "react"
import { AlertTriangle, Database } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { EventsOn } from "../../wailsjs/runtime/runtime"
import { api } from "@/lib/api"
import type { AIApprovalDecision, AIApprovalRequest } from "@/lib/types"

// AIApprovalDialog is the pre-execution gate. The backend blocks the in-flight
// assistant turn on "ai:approve-request" until a decision comes back, so this
// dialog must always answer — closing it without choosing counts as a denial.
//
// Requests queue: a single model turn can ask for several statements, and each
// is approved on its own.
export function AIApprovalDialog() {
  const [queue, setQueue] = useState<AIApprovalRequest[]>([])
  const current = queue[0]

  useEffect(() => {
    const offRequest = EventsOn("ai:approve-request", (req: AIApprovalRequest) =>
      setQueue((prev) => [...prev, req])
    )
    // The backend gave up on a prompt (turn cancelled, or it timed out) — drop
    // it so the user is not answering a question nobody is listening to.
    const offResolved = EventsOn("ai:approve-resolved", (id: string) =>
      setQueue((prev) => prev.filter((r) => r.id !== id))
    )
    return () => {
      offRequest()
      offResolved()
    }
  }, [])

  async function decide(decision: AIApprovalDecision) {
    if (!current) return
    setQueue((prev) => prev.slice(1))
    try {
      await api.approveAISQL(current.id, decision)
    } catch {
      // The turn stopped waiting (timeout or cancel); nothing left to answer.
    }
  }

  if (!current) return null

  const sendsRows = current.data_policy === "full"

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        // Dismissing is a denial, never an implicit approval.
        if (!open) decide("deny")
      }}
    >
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Database className="size-4" />
            Run this query?
          </DialogTitle>
          <DialogDescription>
            The AI Assistant wants to run a read-only query against{" "}
            <span className="font-medium">{current.database || "the active database"}</span>.
          </DialogDescription>
        </DialogHeader>

        <pre className="bg-muted max-h-56 overflow-auto rounded-md p-3 font-mono text-xs whitespace-pre-wrap">
          {current.sql}
        </pre>

        {sendsRows ? (
          <div className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-600" />
            <span>
              <span className="font-medium">Full analysis is on.</span> The rows this returns
              will be sent to OpenRouter, including every column value.
            </span>
          </div>
        ) : (
          <p className="text-muted-foreground text-xs">
            Results stay on this machine — the assistant will only be told which columns came
            back and how many rows matched.
          </p>
        )}

        <DialogFooter className="gap-2 sm:justify-between">
          <Button variant="ghost" onClick={() => decide("deny")}>
            Deny
          </Button>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => decide("approve_all")}>
              Approve all this turn
            </Button>
            <Button onClick={() => decide("approve")}>Approve</Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
