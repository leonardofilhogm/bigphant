import { useCallback, useEffect, useState } from "react"

import { EventsOn } from "../../wailsjs/runtime/runtime"
import { api } from "@/lib/api"
import type { UpdateInfo } from "@/lib/update-types"

// Backs the top-bar update pill (docs/specs/update-check.md §4.5). Fetches
// the cached status on mount (so an "update:available" event emitted before
// this listener attached isn't lost) and subscribes to live notifications
// from the background checker.
export function useUpdate() {
  const [update, setUpdate] = useState<UpdateInfo | null>(null)

  useEffect(() => {
    api
      .getUpdateStatus()
      .then(setUpdate)
      .catch(() => {})
  }, [])

  useEffect(() => {
    return EventsOn("update:available", (info: UpdateInfo) => setUpdate(info))
  }, [])

  const skip = useCallback(async (version: string) => {
    await api.skipUpdateVersion(version).catch(() => {})
    setUpdate((prev) => (prev ? { ...prev, available: false, skipped: true } : prev))
  }, [])

  const check = useCallback(async () => {
    try {
      const info = await api.checkForUpdates()
      setUpdate(info)
      return info
    } catch {
      return null
    }
  }, [])

  return { update, skip, check }
}
