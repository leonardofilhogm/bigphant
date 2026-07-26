function round1(v: number): number {
  return Math.round(v * 10) / 10
}

function trimTrailingZero(v: number): string {
  return v.toFixed(1).replace(/\.0$/, "")
}

/** Human-readable row count (e.g. 1.2M, trailing ".0" trimmed to "1M"). */
export function formatCount(n: number): string {
  if (n >= 1_000_000) return `${trimTrailingZero(round1(n / 1_000_000))}M`
  if (n >= 1_000) {
    const v = round1(n / 1_000)
    // Rounding can roll a value like 999_950 up to "1000.0K" — bump to the M unit instead.
    if (v >= 1000) return `${trimTrailingZero(round1(n / 1_000_000))}M`
    return `${trimTrailingZero(v)}K`
  }
  return String(n)
}

/** Human-readable byte size (binary units). */
export function formatBytes(n: number): string {
  if (n === 0) return "0 B"
  const units = ["B", "KB", "MB", "GB", "TB"] as const
  let i = 0
  let v = n
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  const digits = i === 0 ? 0 : 1
  return `${v.toFixed(digits)} ${units[i]}`
}

// Display-only identifier quoting, matching each dialect's QuoteIdent rules
// (internal/sqlbuilder/dialect.go). Used only for copy-to-clipboard strings —
// never for SQL that gets executed, which the backend always builds itself.
export function quoteIdentDisplay(name: string, driver: string): string {
  const q = driver === "postgres" || driver === "sqlite" ? '"' : "`"
  return `${q}${name.replaceAll(q, q + q)}${q}`
}

export function qualifiedNameDisplay(database: string, table: string, driver: string): string {
  if (driver === "sqlite" || !database) return quoteIdentDisplay(table, driver)
  return `${quoteIdentDisplay(database, driver)}.${quoteIdentDisplay(table, driver)}`
}
