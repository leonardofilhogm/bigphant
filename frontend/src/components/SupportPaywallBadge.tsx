import { useState } from "react"
import { AlertTriangle, Clock, type LucideIcon } from "lucide-react"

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
import type { LicenseInfo, SupportPaywallStage } from "@/lib/license-types"

interface SupportPaywallBadgeProps {
  license: LicenseInfo | null
}

interface StageStyle {
  badge: string
  icon: LucideIcon
  label: string
  title: string
}

const STAGE_STYLE: Partial<Record<SupportPaywallStage, StageStyle>> = {
  pre_expiration: {
    badge: "border-muted-foreground/30 bg-muted/40 text-muted-foreground hover:bg-muted/60",
    icon: Clock,
    label: "Support renewal",
    title: "Your updates & support period is ending soon",
  },
  imminent_expiration: {
    badge:
      "border-amber-500/40 bg-amber-500/10 text-amber-600 hover:bg-amber-500/20 hover:text-amber-700 dark:text-amber-400 dark:hover:text-amber-300",
    icon: AlertTriangle,
    label: "Support ending",
    title: "Your updates & support period ends soon",
  },
  post_expiration: {
    badge:
      "border-orange-500/40 bg-orange-500/10 text-orange-600 hover:bg-orange-500/20 hover:text-orange-700 dark:text-orange-400 dark:hover:text-orange-300",
    icon: AlertTriangle,
    label: "Support expired",
    title: "Your updates & support period has expired",
  },
  expired: {
    badge:
      "border-red-500/40 bg-red-500/10 text-red-600 hover:bg-red-500/20 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300",
    icon: AlertTriangle,
    label: "Support expired",
    title: "Your updates & support period has expired",
  },
}

function daysFromNow(unixSeconds: number): number {
  return Math.round((unixSeconds * 1000 - Date.now()) / 86_400_000)
}

// Top-bar renewal nudge driven by license.support_paywall_stage, which comes
// back on every /license/validate call (internal/license/client.go). This is
// separate from CloseUpsellModal/PaywallModal (which gate Free-plan feature
// limits): it warns about a lapsing updates/support window well before the
// harder subscription `exp` cutoff would take the app read-only
// (docs/specs/license-api-production.md §5.2-5.3).
export function SupportPaywallBadge({ license }: SupportPaywallBadgeProps) {
  const [open, setOpen] = useState(false)
  const stage = license?.support_paywall_stage
  const style = stage ? STAGE_STYLE[stage] : undefined
  if (!license || !style) return null

  const days = license.support_ends_at ? daysFromNow(license.support_ends_at) : null
  let description: string
  if (days === null) {
    description = "Renew to keep receiving updates and support for Bigphant."
  } else if (days > 0) {
    description = `Your updates & support window ends in ${days} day${days === 1 ? "" : "s"}. Renew now to avoid any interruption.`
  } else if (days === 0) {
    description = "Your updates & support window ends today. Renew now to avoid any interruption."
  } else {
    const since = Math.abs(days)
    description = `Your updates & support window ended ${since} day${since === 1 ? "" : "s"} ago. Renew to restore access to updates and support.`
  }

  const Icon = style.icon

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className={`h-7 gap-1.5 text-xs ${style.badge}`}
        onClick={() => setOpen(true)}
        title={style.title}
      >
        <Icon className="size-3.5" />
        {style.label}
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{style.title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:justify-end">
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Later
            </Button>
            <Button
              onClick={() => {
                if (license.checkout_url) BrowserOpenURL(license.checkout_url)
              }}
            >
              Renew
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
