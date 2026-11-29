import {canonicalOrigin,readLimitedBody} from './oauth-core';

export const MAX_MCP_BODY=1024*1024;
// The SDK serves 2025-era clients statelessly (createMcpHandler's default legacy fallback) and the
// 2026-07-28 wire has no sessions, so no response ever carries Mcp-Session-Id and no request needs
// one: it is neither exposed nor allowed. A 2026-07-28 browser client sends Mcp-Method and Mcp-Name.
export const MCP_ALLOWED_HEADERS='Authorization,Content-Type,Mcp-Protocol-Version,Mcp-Method,Mcp-Name';
export const MCP_EXPOSED_HEADERS='WWW-Authenticate';
export function hasTrustedOrigin(request:Request){const origin=request.headers.get('origin');return !origin||origin===canonicalOrigin(request)}
export async function boundedMcpRequest(request:Request){if(request.method!=='POST')return request;const body=await readLimitedBody(request,MAX_MCP_BODY);return new Request(request.url,{method:'POST',headers:request.headers,body,signal:request.signal})}
