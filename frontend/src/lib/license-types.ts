export type LicenseState =
  | "unactivated"
  | "active"
  | "grace"
  | "read_only"
  | "revoked"

export interface FeatureSet {
  max_connections: number
  export: boolean
  backup: boolean
  modify_schema: boolean
  ai: boolean
}

// Support-renewal signal from the last successful /license/validate call
// (distinct from the subscription-lifecycle `exp`/state machine above). ""
// means no support paywall to show.
//   pre_expiration      — 20-30 days before support_ends_at
//   imminent_expiration — 0-10 days before
//   post_expiration     — 1-10 days after
//   expired             — >10 days after
export type SupportPaywallStage =
  | ""
  | "pre_expiration"
  | "imminent_expiration"
  | "post_expiration"
  | "expired"

export interface LicenseInfo {
  state: LicenseState
  plan: string
  email: string
  key_masked: string
  features: FeatureSet
  last_validated_at: number
  can_write: boolean
  show_close_upsell: boolean
  checkout_url: string
  max_connections: number
  connection_count: number
  device_id: string
  support_paywall_stage: SupportPaywallStage
  support_ends_at: number
  // Set instead of silently looking "unactivated" when license.enc exists but
  // couldn't be decrypted (e.g. this machine's keychain-stored key changed).
  load_error?: string
}

export interface LicenseDevice {
  device_id: string
  name: string
  platform: string
  last_seen_at: number
}
