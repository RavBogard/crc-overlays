# Live two-step yes: state

**Goal.** The owner ruled that actions that reach other people or cannot be undone need a server-enforced yes. For the live MCP tools that means: `clear_now` always, and any live call with `override:true` (taking the output from the person at the Companion deck). Built as a tool-level two-step that works on every MCP client (no reliance on `input_required`). `ship_draft`, `batch_ship` and publishing are out of scope, awaiting the owner.

**Decisions.**
- First call previews (every check runs, nothing is sent) and returns a `confirmToken`; the second call, same arguments plus the token, runs. Details: `docs/MCP.md`, "The two-step yes".
- Key derived from `RELAY_SECRET` (else `CONTROL_KEY`) with its own label and the workspace id. No new environment variable.
- Token lifetime 3 minutes. Single use recorded in Postgres (`db/mcp-confirm.sql`).
- A stray token on a call that needs none is refused rather than ignored, so an agent learns the call was not the one it previewed.
- The second call does not refuse when the output changed since the preview; it says so (`changedSincePreview`). `ifRevision` is there for a caller that wants a refusal.

**Release needs (not done in this branch).**
- Apply `db/mcp-confirm.sql` to each workspace's database (CRC, then TBI) before the web release that carries this code: `node scripts/migrate-authoring.mjs` with that workspace's `DATABASE_URL` (idempotent, additive), or the one file alone. Until it is applied, `clear_now` and overrides from an agent are refused with nothing sent; one-step live calls, the deck and the console are unaffected.
- No new environment variables: both deployments already set `RELAY_SECRET`.
- A push to `main` releases CRC; TBI needs the paired deploy command.

**Evidence.** `tests/mcp-live-confirm.test.ts` (both workspaces; the Postgres case runs with `TEST_DATABASE_URL`), `tests/mcp-live.test.ts` updated, tool snapshot regenerated.
