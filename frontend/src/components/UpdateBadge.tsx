import { useState } from "react"
import { ArrowDownToLine } from "lucide-react"

import { BrowserOpenURL } from "../../wailsjs/runtime/runtime"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { useUpdate } from "@/hooks/useUpdate"

// Top-bar "new version" pill (docs/specs/update-check.md §4.5). Renders
// nothing when there's no newer release (or it was skipped). Self-contained:
// owns its own update-status state so it can be dropped into any header.
export function UpdateBadge() {
  const { update, skip } = useUpdate()
  const [open, setOpen] = useState(false)

  if (!update?.available) return null

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className="h-7 gap-1.5 border-amber-500/40 bg-amber-500/10 text-xs text-amber-600 hover:bg-amber-500/20 hover:text-amber-700 dark:text-amber-400 dark:hover:text-amber-300"
        onClick={() => setOpen(true)}
        title={`Update available: v${update.latest_version}`}
      >
        <ArrowDownToLine className="size-3.5" />
        Update v{update.latest_version}
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>A new version of Bigphant is available</DialogTitle>
            <DialogDescription>
              v{update.current_version} → v{update.latest_version}
            </DialogDescription>
          </DialogHeader>

          {update.notes && (
            <div className="bg-muted/50 max-h-64 overflow-y-auto rounded-md border p-3 text-sm whitespace-pre-wrap">
              {update.notes}
            </div>
          )}

          <DialogFooter className="gap-2 sm:justify-end">
            <Button
              variant="ghost"
              onClick={() => {
                skip(update.latest_version)
                setOpen(false)
              }}
            >
              Skip this version
            </Button>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Later
            </Button>
            <Button
              onClick={() => {
                if (update.url) BrowserOpenURL(update.url)
              }}
            >
              <ArrowDownToLine className="size-4" />
              Download
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
