# Live two-step: state

**Goal.** The owner ruled that actions that reach other people or cannot be undone need a server-enforced yes. For the live MCP tools that means: `clear_now` always, and any live call with `override:true` (taking the output from the person at the Companion deck). Built as a tool-level two-step that works on every MCP client (no reliance on `input_required`). `ship_draft`, `batch_ship` and publishing are out of scope, awaiting the owner.

**What the server enforces, and what it cannot.** It enforces two calls: the first changes nothing and returns a preview with a sealed, single-use token bound to the caller, the workspace, the tool and the arguments; the second must carry that token. It cannot verify that a person said yes in between. The tool descriptions and server instructions tell the agent to show the preview and call again only after the person agrees.

**Decisions.**
- Details: `docs/MCP.md`, "The two-step".
- Key derived from `RELAY_SECRET` (else `CONTROL_KEY`) with its own label and the workspace id. No new environment variable.
- Token lifetime 3 minutes; a token issued more than 30 seconds ahead of the server's clock is refused.
- An override's token seals the deck's newest Companion press the preview saw; any newer press refuses the second call (nothing sent, preview again). `clear_now` without override reports `changedSincePreview` instead.
- Single use recorded in Postgres (`db/mcp-confirm.sql`). A retry with the same token and the same `commandId` goes on to the relay, which replays by `commandId` (receipt checked first in `decideCommand`; the legacy Postgres path skips a known command id). Tested against the rehearsal relay: two identical confirmed calls, one cue-log row. `clear_now` keeps `idempotentHint:true`.
- The token seals a hash of the command the preview computed (action, cue, ifCue, scan card, logo). A confirmed call recomputes it from current state and refuses (`command_changed`) before spending or sending if it differs, on a first use and on a retry, so it can only send what was previewed.
- A confirmed override without its own `ifRevision` is sent with the revision read at confirm; the relay checks receipts before preconditions, so a genuine retry still replays (tested against the rehearsal relay).
- Press times readable at the preview but not at confirm refuse an override (`deck_unknown`).
- A stray token on a call that needs none is refused rather than ignored.
- The console's WebMCP tool `set_overlay_cue` no longer offers `cut`; the console's own CLEAR NOW button for a person is unchanged, as is `/api/command`.

**Documented limits.**
- Deck presses are compared by millisecond timestamp: a second press in the same millisecond as the sealed one is not seen as newer.
- Only Companion presses count as the deck; a console press does not trigger `deck_pressed` (it can still make the command differ, which is refused, and the confirm-time `ifRevision` catches a change right before the send).
- Relay receipts are capped at 2048; a retry whose receipt was evicted inside the 3-minute token life would press again rather than replay.

**Open items (not fixed here).**
- The console's WebMCP tool (`set_overlay_cue`, `app/console.tsx`) does not go through the deck guard: a browser agent on the console can still `in` and `clear` while the deck is in use, through `/api/command`.

**Release needs (not done in this branch).**
- Apply `db/mcp-confirm.sql` to each workspace's database (CRC, then TBI) before the web release that carries this code: `node scripts/migrate-authoring.mjs` with that workspace's `DATABASE_URL`, or the one file alone. It is idempotent: it creates the table with `command_id` on a fresh database, and adds `command_id` to a table made by the first version of the file. Until it is applied, `clear_now` and overrides from an agent are refused with nothing sent; one-step live calls, the deck and the console are unaffected.
- No new environment variables: both deployments already set `RELAY_SECRET`.
- A push to `main` releases CRC; TBI needs the paired deploy command.

**Evidence.** `tests/mcp-live-confirm.test.ts` (both workspaces; the Postgres case runs with `TEST_DATABASE_URL`), `tests/mcp-live.test.ts` (including the retry through the rehearsal relay), `tests/live-command.test.ts` (the WebMCP tool cannot cut), tool snapshot regenerated.
