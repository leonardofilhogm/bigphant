import { useEffect, useState } from "react"
import { toast } from "sonner"
import { Check, ShieldCheck, ShieldAlert, ShieldX } from "lucide-react"

import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Separator } from "@/components/ui/separator"
import { api } from "@/lib/api"
import { cn } from "@/lib/utils"
import type { AIDataPolicy, AIModel } from "@/lib/types"

// The tiers, described by what actually crosses the network rather than by
// feature name — the whole point of the setting is that the user can tell.
const TIERS: {
  value: AIDataPolicy
  label: string
  icon: typeof ShieldCheck
  blurb: string
  sends: string
}[] = [
  {
    value: "propose",
    label: "Propose only",
    icon: ShieldCheck,
    blurb: "The assistant writes SQL for you to run yourself. It cannot execute anything.",
    sends: "Schema only — table and column names.",
  },
  {
    value: "execute_blind",
    label: "Execute, no data returned to AI",
    icon: ShieldAlert,
    blurb:
      "Queries run and the results appear here for you, but the assistant only learns which columns came back and how many rows matched.",
    sends: "Schema, the SQL it wrote, column names, and a row count.",
  },
  {
    value: "full",
    label: "Full analysis",
    icon: ShieldX,
    blurb:
      "Result rows are sent to the model so it can summarize and answer questions about the data itself.",
    sends: "Everything above, plus up to 200 result rows including every column value.",
  },
]

interface AISettingsDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

// AISettingsDialog is the single home for AI configuration: the OpenRouter
// credentials and, more importantly, the privacy controls that bound what leaves
// the machine (docs/specs/ai-privacy-controls.md).
export function AISettingsDialog({ open, onOpenChange }: AISettingsDialogProps) {
  const [hasKey, setHasKey] = useState(false)
  const [apiKey, setApiKey] = useState("")
  const [model, setModel] = useState("")
  const [models, setModels] = useState<AIModel[]>([])
  const [loadingModels, setLoadingModels] = useState(false)
  const [saving, setSaving] = useState(false)
  const [policy, setPolicy] = useState<AIDataPolicy>("execute_blind")
  const [requireApproval, setRequireApproval] = useState(true)

  useEffect(() => {
    if (!open) return
    api
      .getAIConfig()
      .then((c) => {
        setHasKey(c.has_key)
        setModel(c.model)
      })
      .catch(() => {})
    api
      .getAIPolicy()
      .then((p) => {
        setPolicy(p.data_policy)
        setRequireApproval(p.require_approval)
      })
      .catch(() => {})
  }, [open])

  // Privacy controls persist immediately — a tier the user selected but forgot
  // to save would be the worst possible failure mode for this dialog.
  async function savePolicy(next: AIDataPolicy, approval: boolean) {
    const prevPolicy = policy
    const prevApproval = requireApproval
    setPolicy(next)
    setRequireApproval(approval)
    try {
      await api.setAIPolicy(next, approval)
    } catch (e) {
      setPolicy(prevPolicy)
      setRequireApproval(prevApproval)
      toast.error(e instanceof Error ? e.message : "Could not save privacy settings")
    }
  }

  const loadModels = async () => {
    setLoadingModels(true)
    try {
      setModels(await api.listAIModels())
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not load models")
    } finally {
      setLoadingModels(false)
    }
  }

  const saveCredentials = async () => {
    setSaving(true)
    try {
      await api.setAIConfig(apiKey, model)
      setApiKey("")
      const c = await api.getAIConfig()
      setHasKey(c.has_key)
      setModel(c.model)
      toast.success("AI settings saved")
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save AI settings")
    } finally {
      setSaving(false)
    }
  }

  // Show the current model even if the full list hasn't been fetched yet.
  const modelOptions = models.length
    ? models
    : model
      ? [{ id: model, name: model, context_length: 0 }]
      : []

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>AI Settings</DialogTitle>
          <DialogDescription>
            Controls what the AI Assistant can do and what it may send to OpenRouter.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-5">
          {/* --- Privacy --------------------------------------------------- */}
          <div className="space-y-2">
            <div className="space-y-0.5">
              <Label className="text-sm">Data policy</Label>
              <p className="text-muted-foreground text-xs">
                Queries always run read-only. This setting is separate: it decides how much of
                the result is allowed to leave your machine.
              </p>
            </div>

            <div className="grid gap-2">
              {TIERS.map((tier) => {
                const selected = policy === tier.value
                const Icon = tier.icon
                return (
                  <button
                    key={tier.value}
                    type="button"
                    onClick={() => savePolicy(tier.value, requireApproval)}
                    className={cn(
                      "rounded-md border p-3 text-left transition-colors",
                      selected
                        ? "border-primary bg-primary/5"
                        : "hover:border-muted-foreground/40"
                    )}
                  >
                    <div className="flex items-center gap-2">
                      <Icon
                        className={cn(
                          "size-4 shrink-0",
                          tier.value === "full" ? "text-amber-600" : "text-emerald-600"
                        )}
                      />
                      <span className="text-sm font-medium">{tier.label}</span>
                      {selected && <Check className="text-primary ml-auto size-4" />}
                    </div>
                    <p className="text-muted-foreground mt-1 text-xs">{tier.blurb}</p>
                    <p className="mt-1.5 text-xs">
                      <span className="text-muted-foreground">Sent to OpenRouter: </span>
                      <span
                        className={cn(
                          tier.value === "full" ? "text-amber-600" : "text-muted-foreground"
                        )}
                      >
                        {tier.sends}
                      </span>
                    </p>
                  </button>
                )
              })}
            </div>
          </div>

          <Separator />

          <div className="flex items-start justify-between gap-4">
            <div className="space-y-0.5">
              <Label className="text-sm">Require approval before each query</Label>
              <p className="text-muted-foreground text-xs">
                Shows you every statement before it runs, so nothing touches the database
                without your say-so.
              </p>
            </div>
            <div className="shrink-0 pt-0.5">
              <Switch
                checked={requireApproval}
                onCheckedChange={(v) => savePolicy(policy, v)}
              />
            </div>
          </div>

          <Separator />

          {/* --- Credentials ----------------------------------------------- */}
          <div className="space-y-3">
            <div className="space-y-0.5">
              <Label className="text-sm">OpenRouter</Label>
              <p className="text-muted-foreground text-xs">
                Bring your own API key. It is encrypted on disk and never sent to the
                interface — only to OpenRouter. Note that OpenRouter routes your request on to
                the provider behind the model you pick.
              </p>
            </div>

            <div className="space-y-1">
              <Label className="text-xs">API key</Label>
              <Input
                type="password"
                autoComplete="off"
                value={apiKey}
                placeholder={hasKey ? "•••••••• (key set — leave blank to keep)" : "sk-or-..."}
                onChange={(e) => setApiKey(e.target.value)}
              />
            </div>

            <div className="space-y-1">
              <Label className="text-xs">Model</Label>
              <div className="flex items-center gap-2">
                <Select value={model} onValueChange={setModel}>
                  <SelectTrigger className="flex-1">
                    <SelectValue placeholder="Select a model" />
                  </SelectTrigger>
                  <SelectContent className="max-h-72">
                    {modelOptions.map((m) => (
                      <SelectItem key={m.id} value={m.id}>
                        {m.name || m.id}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={loadModels}
                  disabled={loadingModels}
                >
                  {loadingModels ? "Loading…" : "Load models"}
                </Button>
              </div>
            </div>

            <Button type="button" size="sm" onClick={saveCredentials} disabled={saving}>
              {saving ? "Saving…" : "Save OpenRouter settings"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
