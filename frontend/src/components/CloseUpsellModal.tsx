import { BrowserOpenURL, Quit } from "../../wailsjs/runtime/runtime"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { api } from "@/lib/api"

interface CloseUpsellModalProps {
  open: boolean
  checkoutUrl: string
  onDismiss: () => void
}

export function CloseUpsellModal({ open, checkoutUrl, onDismiss }: CloseUpsellModalProps) {
  // Only "Quit Bigphant" is allowed to actually close the app. Every other
  // dismissal (this button, Escape, outside click, a repeated Cmd+Q while
  // the modal is open) just hides the modal locally — the backend's pending
  // flag is untouched, so the next close attempt shows the upsell again
  // instead of quitting.
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onDismiss()}>
      <DialogContent
        className="sm:max-w-md"
        onPointerDownOutside={(e) => {
          e.preventDefault()
          onDismiss()
        }}
        onEscapeKeyDown={(e) => {
          e.preventDefault()
          onDismiss()
        }}
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle>Enjoying Bigphant?</DialogTitle>
          <DialogDescription>
            You&apos;re on the Free plan. Upgrade to Pro to unlock unlimited connections, export,
            and schema editing.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2 sm:justify-between">
          <Button variant="ghost" onClick={onDismiss}>
            Not now
          </Button>
          <div className="flex gap-2">
            <Button
              variant="outline"
              onClick={async () => {
                // Marks the upcoming Quit() call as confirmed so its
                // OnBeforeClose re-check lets the window actually close
                // instead of re-showing the upsell.
                await api.confirmQuitClose()
                Quit()
              }}
            >
              Quit Bigphant
            </Button>
            <Button
              onClick={() => {
                if (checkoutUrl) BrowserOpenURL(checkoutUrl)
              }}
            >
              Upgrade
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
