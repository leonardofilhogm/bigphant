import { useEffect, useState } from "react"

import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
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

interface DuplicateTableDialogProps {
  open: boolean
  sourceName: string
  submitting?: boolean
  onClose: () => void
  onSubmit: (newName: string, withData: boolean) => void
}

// S3 — offers "structure only" (default) vs "structure + data".
export function DuplicateTableDialog({
  open,
  sourceName,
  submitting = false,
  onClose,
  onSubmit,
}: DuplicateTableDialogProps) {
  const [name, setName] = useState("")
  const [withData, setWithData] = useState(false)

  useEffect(() => {
    if (open) {
      setName(`${sourceName}_copy`)
      setWithData(false)
    }
  }, [open, sourceName])

  const trimmed = name.trim()
  const valid = IDENT_RE.test(trimmed)

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Duplicate table</DialogTitle>
        </DialogHeader>
        <div className="grid gap-3 py-1">
          <div className="grid gap-1.5">
            <Label htmlFor="dup-table-name">New name</Label>
            <Input
              id="dup-table-name"
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && valid && onSubmit(trimmed, withData)}
              className="font-mono text-xs"
            />
            {trimmed !== "" && !IDENT_RE.test(trimmed) && (
              <p className="text-destructive text-xs">
                Only letters, numbers, and underscores are allowed.
              </p>
            )}
          </div>
          <label className="flex items-center gap-2 text-xs">
            <Checkbox checked={withData} onCheckedChange={(v) => setWithData(v === true)} />
            Copy data too (structure only if unchecked)
          </label>
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button
            size="sm"
            disabled={!valid || submitting}
            onClick={() => onSubmit(trimmed, withData)}
          >
            Duplicate
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
