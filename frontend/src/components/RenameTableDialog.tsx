import { useEffect, useState } from "react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"

const IDENT_RE = /^\w+$/

interface RenameTableDialogProps {
  open: boolean
  currentName: string
  submitting?: boolean
  onClose: () => void
  onSubmit: (newName: string) => void
}

export function RenameTableDialog({
  open,
  currentName,
  submitting = false,
  onClose,
  onSubmit,
}: RenameTableDialogProps) {
  const [name, setName] = useState(currentName)

  useEffect(() => {
    if (open) setName(currentName)
  }, [open, currentName])

  const trimmed = name.trim()
  // Client-side hint only — the server remains authoritative via
  // sqlbuilder.ValidateIdentifier.
  const valid = IDENT_RE.test(trimmed) && trimmed !== currentName

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Rename table</DialogTitle>
        </DialogHeader>
        <div className="grid gap-1.5 py-1">
          <Label htmlFor="rename-table-name">New name</Label>
          <Input
            id="rename-table-name"
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && valid && onSubmit(trimmed)}
            className="font-mono text-xs"
          />
          {trimmed !== "" && !IDENT_RE.test(trimmed) && (
            <p className="text-destructive text-xs">
              Only letters, numbers, and underscores are allowed.
            </p>
          )}
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button size="sm" disabled={!valid || submitting} onClick={() => onSubmit(trimmed)}>
            Rename
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
