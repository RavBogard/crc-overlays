-- The two-step yes for live MCP calls (lib/live-confirm.ts). One row per confirmToken that has been
-- used: the second call inserts the token's hashed id, and the primary key lets exactly one call
-- through, so a token presses once however many calls race with it. Rows are deleted an hour after
-- their token expires. No token or credential is stored, only a SHA-256 of the token's random id.
-- Additive; nothing else reads it.
CREATE TABLE IF NOT EXISTS mcp_confirm_spent (
  token_hash text PRIMARY KEY,
  workspace_id text NOT NULL,
  tool text NOT NULL,
  spent_at bigint NOT NULL,
  expires bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS mcp_confirm_spent_expiry ON mcp_confirm_spent(expires);
