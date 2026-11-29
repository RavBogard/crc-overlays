import assert from 'node:assert/strict';
import test from 'node:test';
import type {AuthInfo} from '@modelcontextprotocol/server';
import {TOOLS_LIST_CACHE_HINT,createAuthoringMcpHandler} from '../lib/mcp';
import {MAX_MCP_BODY} from '../lib/mcp-http';

// The endpoint serves the 2026-07-28 revision (a per-request _meta envelope, server/discover, the
// Mcp-Method and Mcp-Name headers) and, from the same handler, 2025-era clients statelessly.
const authInfo={token:'test',clientId:'client',scopes:['crc.authoring'],expiresAt:Math.floor(Date.now()/1000)+60,resource:new URL('https://crc.example/api/mcp'),extra:{actor:'mcp:test-actor'}} satisfies AuthInfo;
const MODERN='2026-07-28',LEGACY='2025-06-18';
const envelope=(version=MODERN)=>({'io.modelcontextprotocol/protocolVersion':version,'io.modelcontextprotocol/clientCapabilities':{},'io.modelcontextprotocol/clientInfo':{name:'wire-test',version:'1'}});
type Rpc={jsonrpc:'2.0';id:number;method:string;params?:Record<string,unknown>};
type Reply={status:number;body:{result?:Record<string,unknown>;error?:{code:number;message:string;data?:Record<string,unknown>}}};
function calls(){const seen:{operation:string;input:unknown}[]=[];return {seen,handler:createAuthoringMcpHandler(async(operation,input)=>{seen.push({operation,input});return {templates:[{id:'template-bottom'}]}})}}
async function send(handler:ReturnType<typeof createAuthoringMcpHandler>,rpc:Rpc,headers:Record<string,string>):Promise<Reply>{
 const response=await handler.fetch(new Request('https://crc.example/api/mcp',{method:'POST',headers:{'content-type':'application/json',accept:'application/json, text/event-stream',...headers},body:JSON.stringify(rpc)}),{authInfo});
 // The stateless 2025-era leg may answer as a one-event SSE stream; the modern leg answers JSON.
 const text=await response.text(),json=response.headers.get('content-type')?.includes('application/json')?text:text.split(/\r?\n/).find(line=>line.startsWith('data: '))?.slice(6);
 assert.ok(json,'the response carries one JSON-RPC message');
 return {status:response.status,body:JSON.parse(json)};
}
/** A 2026-07-28 request: the version header, Mcp-Method, Mcp-Name where the method names a target, and the envelope. */
function modern(id:number,method:string,params:Record<string,unknown>={},version=MODERN):[Rpc,Record<string,string>]{
 const headers:Record<string,string>={'mcp-protocol-version':version,'mcp-method':method};if(typeof params.name==='string')headers['mcp-name']=params.name;
 return [{jsonrpc:'2.0',id,method,params:{...params,_meta:envelope(version)}},headers];
}
const listTemplates={name:'list_templates',arguments:{workspace:'crc'}};

test('a 2026-07-28 client discovers the server without a handshake',async()=>{
 const {handler}=calls();const reply=await send(handler,...modern(1,'server/discover'));
 assert.equal(reply.status,200);
 const result=reply.body.result!;
 assert.equal(result.resultType,'complete');
 assert.ok((result.supportedVersions as string[]).includes(MODERN));
 assert.ok((result.capabilities as {tools?:unknown}).tools);
 // No tool-list change notices are ever sent, so none are offered.
 assert.equal((result.capabilities as {tools:{listChanged?:unknown}}).tools.listChanged,false);
 assert.match(String(result.instructions),/workspace 'crc'/);
 assert.equal((result._meta as Record<string,{name:string}>)['io.modelcontextprotocol/serverInfo'].name,'CRC Overlay Authoring');
});

test('a 2026-07-28 subscriptions/listen is acknowledged with nothing honoured and closed at once',async()=>{
 const {handler}=calls();const [rpc,headers]=modern(8,'subscriptions/listen',{notifications:{toolsListChanged:true,promptsListChanged:true,resourcesListChanged:true}});
 const response=await handler.fetch(new Request('https://crc.example/api/mcp',{method:'POST',headers:{'content-type':'application/json',accept:'application/json, text/event-stream',...headers},body:JSON.stringify(rpc)}),{authInfo});
 assert.equal(response.status,200);
 // text() resolves only when the stream ends: a held stream would hang here until the test times out.
 const text=await Promise.race([response.text(),new Promise<never>((_,reject)=>setTimeout(()=>reject(Error('the listen stream was held open')),2000))]);
 const messages=text.split(/\r?\n/).filter(line=>line.startsWith('data: ')).map(line=>JSON.parse(line.slice(6)) as {method?:string;params?:{notifications?:unknown};id?:number;result?:{resultType?:string}});
 assert.equal(messages[0].method,'notifications/subscriptions/acknowledged');
 assert.deepEqual(messages[0].params?.notifications,{});
 assert.equal(messages.at(-1)?.id,8);
 assert.equal(messages.at(-1)?.result?.resultType,'complete');
});

test('a 2026-07-28 tools/list carries a private cache hint',async()=>{
 const {handler}=calls();const reply=await send(handler,...modern(2,'tools/list'));
 assert.equal(reply.status,200);
 const result=reply.body.result!;
 assert.ok((result.tools as {name:string}[]).some(tool=>tool.name==='list_templates'));
 // The list depends on the deployment and its published layouts: never shared across tokens.
 assert.equal(result.cacheScope,'private');
 assert.equal(result.ttlMs,TOOLS_LIST_CACHE_HINT.ttlMs);
 assert.ok(Number.isInteger(result.ttlMs)&&(result.ttlMs as number)>0);
});

test('a 2026-07-28 tools/call with the envelope and both headers reaches the tool',async()=>{
 const {handler,seen}=calls();const reply=await send(handler,...modern(3,'tools/call',listTemplates));
 assert.equal(reply.status,200);
 const result=reply.body.result!;
 assert.equal(result.resultType,'complete');
 assert.notEqual(result.isError,true);
 assert.match((result.content as {text:string}[])[0].text,/template-bottom/);
 assert.deepEqual(seen,[{operation:'list_templates',input:{}}]);
});

test('a 2026-07-28 request whose Mcp-Name disagrees with its body is refused before any tool runs',async()=>{
 const {handler,seen}=calls();const [rpc,headers]=modern(4,'tools/call',listTemplates);
 const reply=await send(handler,rpc,{...headers,'mcp-name':'publish_draft'});
 assert.equal(reply.status,400);
 assert.equal(reply.body.error?.code,-32020);
 assert.deepEqual(seen,[]);
});

test('a 2026-07-28 request whose Mcp-Method disagrees with its body, or is missing, is refused',async()=>{
 const {handler,seen}=calls();const [rpc,headers]=modern(5,'tools/call',listTemplates);
 const mismatched=await send(handler,rpc,{...headers,'mcp-method':'tools/list'});
 assert.equal(mismatched.status,400);assert.equal(mismatched.body.error?.code,-32020);
 const {'mcp-method':_dropped,...withoutMethod}=headers;void _dropped;
 const missing=await send(handler,rpc,withoutMethod);
 assert.equal(missing.status,400);assert.equal(missing.body.error?.code,-32020);
 assert.deepEqual(seen,[]);
});

test('an unsupported protocol version is refused with the versions the server supports',async()=>{
 const {handler}=calls();const reply=await send(handler,...modern(6,'tools/list',{},'1900-01-01'));
 assert.equal(reply.status,400);
 assert.equal(reply.body.error?.code,-32022);
 assert.equal(reply.body.error?.data?.requested,'1900-01-01');
 assert.ok((reply.body.error?.data?.supported as string[]).includes(MODERN));
});

test('a body over the route limit is refused by the handler too',async()=>{
 const {handler,seen}=calls();const [rpc,headers]=modern(7,'tools/call',{name:'list_templates',arguments:{workspace:'crc',padding:'x'.repeat(MAX_MCP_BODY)}});
 const reply=await handler.fetch(new Request('https://crc.example/api/mcp',{method:'POST',headers:{'content-type':'application/json',accept:'application/json, text/event-stream',...headers},body:JSON.stringify(rpc)}),{authInfo});
 assert.equal(reply.status,413);
 assert.deepEqual(seen,[]);
});

test('a 2025-06-18 client still initializes, lists and calls on the same handler',async()=>{
 const {handler,seen}=calls();const headers={'mcp-protocol-version':LEGACY};
 const initialized=await send(handler,{jsonrpc:'2.0',id:11,method:'initialize',params:{protocolVersion:LEGACY,capabilities:{},clientInfo:{name:'wire-test',version:'1'}}},{});
 assert.equal(initialized.status,200);
 assert.equal((initialized.body.result?.serverInfo as {name:string}).name,'CRC Overlay Authoring');
 const listed=await send(handler,{jsonrpc:'2.0',id:12,method:'tools/list',params:{}},headers);
 assert.equal(listed.status,200);
 assert.ok((listed.body.result?.tools as {name:string}[]).some(tool=>tool.name==='list_templates'));
 // 2025-era responses never carry the 2026 cache fields.
 assert.equal(listed.body.result?.ttlMs,undefined);assert.equal(listed.body.result?.cacheScope,undefined);
 const called=await send(handler,{jsonrpc:'2.0',id:13,method:'tools/call',params:listTemplates},headers);
 assert.equal(called.status,200);
 assert.match((called.body.result?.content as {text:string}[])[0].text,/template-bottom/);
 assert.deepEqual(seen,[{operation:'list_templates',input:{}}]);
});

test('the endpoint lets a browser send the 2026-07-28 headers and offers no session header',async()=>{
 const saved=process.env.PUBLIC_BASE_URL;process.env.PUBLIC_BASE_URL='https://overlays.centralreform.org';
 try{
  const route=await import('../app/api/mcp/route');
  const preflight=await route.OPTIONS(new Request('https://overlays.centralreform.org/api/mcp',{method:'OPTIONS',headers:{Origin:'https://overlays.centralreform.org','Access-Control-Request-Method':'POST'}}));
  assert.equal(preflight.status,204);
  const allowed=(preflight.headers.get('access-control-allow-headers')??'').toLowerCase().split(',');
  for(const header of ['authorization','content-type','mcp-protocol-version','mcp-method','mcp-name'])assert.ok(allowed.includes(header),header);
  assert.ok(!allowed.includes('mcp-session-id'));
  // Unauthenticated, the gate answers 401 with its challenge; what a browser may read of it.
  const challenged=await route.POST(new Request('https://overlays.centralreform.org/api/mcp',{method:'POST',headers:{'content-type':'application/json'},body:'{}'}));
  assert.equal(challenged.status,401);
  const exposed=(challenged.headers.get('access-control-expose-headers')??'').toLowerCase().split(',');
  assert.ok(exposed.includes('www-authenticate'));
  assert.ok(!exposed.includes('mcp-session-id'));
 }finally{if(saved===undefined)delete process.env.PUBLIC_BASE_URL;else process.env.PUBLIC_BASE_URL=saved}
});
