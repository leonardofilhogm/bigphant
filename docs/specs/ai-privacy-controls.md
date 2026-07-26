# AI privacy controls — data policy tiers & per-query approval

**Status:** implemented (v0.5.x). Extends the AI Assistant epic (PRD §14).

## 1. Problem

The AI Assistant was widely assumed to "only generate queries." It did not. Every tool
result was serialized with real cell values and POSTed to OpenRouter:

```go
// internal/ai/assistant.go — before
toolMsg.Content = formatRows(columns, rows)   // actual values
messages = append(messages, result)           // re-sent in full every round
```

Exposure ceiling was 200 rows per call (`maxToolRows`) × 8 rounds (`maxToolRounds`), with
multiple calls permitted per round, **no column limit and no redaction anywhere**. A
`SELECT *` sent every column — password hashes, emails, tokens — and the growing message
array retransmitted them on each subsequent round.

Separately, the user could not intervene: `runSQL` executed *first* and the `ai:tool`
event fired *after*, making the UI a post-hoc log rather than a gate.

**The existing read-only enforcement did not address this.** A SELECT-only DB user
prevents *writes*. It has no bearing on reads leaving the machine. Read-only is a
write-prevention control, not a privacy control, and the two must be presented separately.

## 2. Data policy tiers

Stored as `settings.AIDataPolicy` in the plaintext `settings.json` (it is a preference,
not a secret). Mirrored for enforcement as `ai.DataPolicy`.

| Tier | Executes SQL? | Sent to OpenRouter |
|---|---|---|
| `propose` | No | Schema context only |
| `execute_blind` *(default)* | Yes | Schema, the SQL, column names, row count |
| `full` | Yes | The above **plus up to 200 result rows, all columns** |

**Enforcement is structural, never advisory:**

- `propose` — `Assistant.Run` omits the tool from the request entirely. The model has no
  mechanism to reach the database regardless of prompt content. `AIChat` also skips
  `ensureAIConn`, so no read-only pool is even opened.
- `execute_blind` — `formatRows` omits the `rows` key **outright** rather than emptying or
  masking it. There is no code path by which a value enters the payload.
- Unknown/blank policy values resolve to `execute_blind`, in both
  `AppSettings.ResolvedAIDataPolicy` and `NewAssistant`. A bad value can never widen
  transmission.

Under `execute_blind` the rows still reach the *user*: `AIChat` emits them on `ai:result`,
which `AIAssistant.tsx` renders as a local table. Without this the tier would be useless,
so that table is **not** gated on the turn still being in flight — it persists after `busy`
clears, and is expanded by default.

Each result also offers **Open in SQL editor**, which hands the statement to `SqlEditor` via
the `openRequest={sql, seq}` prop and opens it in a *new* editor tab (preserving any draft).
The `seq` counter matters: workspace tabs stay mounted behind a `hidden` class, so a prop
change is the editor's only signal, and repeat sends of identical SQL must still register.

### Migration note

`settings.json` files written before this feature lack both keys. That is handled
deliberately:

- `AIDataPolicy` is blank → resolves to `execute_blind`.
- The approval flag is stored as **`AIAutoApprove`** (the permissive direction) so the Go
  zero value `false` means *approval required*. Had it been `AIRequireApproval`, every
  existing install would have silently upgraded into the unprotected state.

Existing users were effectively on `full`; they land on `execute_blind` with approval on.
**This is an intentional behavior change** and belongs in the release notes.

## 3. Per-query approval

`AIChat` gates each statement **before** `ExecuteRaw`. Because Wails dispatches every bound
call on its own goroutine, a channel handshake works without restructuring `assistant.Run`:

1. `requestApproval` registers a buffered channel under a random hex id and emits
   `ai:approve-request` `{id, sql, data_policy, database}`.
2. It blocks on `select` over the channel, `a.ctx.Done()`, and a 5-minute timeout — so a
   closed window can never strand the turn holding the read-only pool.
3. `ApproveAISQL(id, decision)` arrives on its own goroutine and delivers the decision.
4. On timeout/cancel the backend emits `ai:approve-resolved` so the UI drops a prompt
   nobody is listening for.

Decisions: `approve`, `approve_all`, `deny`.

- **`approve_all`** sets a local `bool` inside `AIChat`, so it covers the remainder of that
  one turn and dies with it. It is never persisted — there is no on-disk bypass.
- **`deny`** returns a normal `error` from `runSQL`, which reaches the model as a tool-result
  error string. The model is *told* it was denied and can adapt, instead of the turn failing.
- **Dismissing the dialog counts as denial**, never as implicit approval.

Requests queue in the frontend, since one turn may ask for several statements.

## 4. Menu & UI

A top-level **AI** menu (`menu.go`), alongside Maintenance:

```
AI Settings…                        ⌘⇧A     → menu:ai-settings
Require approval before each query   ✓      → menu:ai-approval
Data policy ▸ ◉ Propose only — never runs SQL
              ○ Execute, no data returned to AI
              ○ Full analysis — sends rows to AI   → menu:ai-policy
Edit Database Context…                      → menu:ai-context
```

Checked state is read from `a.settings` at build time. Two consequences:

- `startup` already rebuilds the menu after the settings store loads (the existing fix for
  the theme radios), so persisted state shows correctly on launch.
- `SetAIPolicy` calls `refreshMenu()` so changing a tier from the dialog resyncs the native
  radio. The menu checkbox emits **the value the click should produce**, not the current
  one.

`AISettingsDialog.tsx` is now the single home for AI config — OpenRouter key and model
(moved out of `Settings.tsx`) plus the privacy controls, which persist immediately on
change rather than behind a Save button. `AIAssistant.tsx` carries a second header badge
naming what the active tier transmits, deliberately distinct from the read-only badge.

## 5. What this does not do

- **No column-level redaction.** Under `full`, every column of a returned row is sent. A
  per-column denylist is future scope.
- **No control over OpenRouter's downstream providers.** OpenRouter is a router: data
  reaches it *and* the provider behind the chosen model slug. Retention and training policy
  are theirs. No ZDR/no-collection request parameters are set — also future scope.
- **Approval does not inspect intent**, only the statement text.

## 6. Tests

`internal/ai/assistant_test.go` asserts on the serialized payload, not prompt wording:

- `execute_blind` omits the `rows` key and contains none of the seeded secret values.
- `full` still includes values (guards against over-correction) and honors the 200-row cap.
- `propose` sends **zero tools** over the wire and never invokes the SQL runner.
- An unknown policy resolves to `execute_blind`.
