import { useEffect, useState, type ReactNode } from "react"
import { AlertTriangle } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"

interface TypeNameConfirmModalProps {
  open: boolean
  title: string
  objectName: string
  sql: string | null
  confirming?: boolean
  /** Extra controls rendered below the SQL preview — e.g. Postgres CASCADE
   *  checkbox for Drop table (S2). */
  extra?: ReactNode
  onConfirm: () => void
  onClose: () => void
}

// Generic type-the-name confirmation, used for Drop table and Drop database
// (M4) — the destructive button stays disabled until the typed input exactly
// matches the object name. Backend still requires confirmed=true regardless;
// this is a UI convenience, never the gate.
export function TypeNameConfirmModal({
  open,
  title,
  objectName,
  sql,
  confirming = false,
  extra,
  onConfirm,
  onClose,
}: TypeNameConfirmModalProps) {
  const [typed, setTyped] = useState("")

  useEffect(() => {
    if (!open) setTyped("")
  }, [open])

  const matches = typed === objectName

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <AlertTriangle className="size-4 text-destructive" />
            {title}
          </DialogTitle>
          <DialogDescription>
            This cannot be undone. Type{" "}
            <span className="text-foreground font-mono font-medium">{objectName}</span> to confirm.
          </DialogDescription>
        </DialogHeader>

        {sql && (
          <pre className="bg-muted text-foreground max-h-48 overflow-auto rounded-md border p-3 font-mono text-xs whitespace-pre-wrap">
            {sql}
          </pre>
        )}

        {extra}

        <Input
          autoFocus
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          placeholder={objectName}
          className="font-mono text-xs"
        />

        <DialogFooter className="gap-2">
          <Button variant="outline" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            size="sm"
            disabled={!matches || confirming}
            onClick={onConfirm}
          >
            {title}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
