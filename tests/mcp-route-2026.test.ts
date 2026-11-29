import assert from 'node:assert/strict';
import test from 'node:test';
import {accessStore,type AccessMember,type AccessRole} from '../lib/access';
import {db} from '../lib/database';

// The 2026-07-28 wire through the real exported route (app/api/mcp/route.ts), not the SDK handler
// with a hand-made authInfo: the origin check, the bearer gate, the resource binding, the per-tool
// scope check and the workspace check all run. Only the store boundary is stubbed: db.query answers
// the oauth_tokens lookup with the row a test names, and accessStore.memberById names the member.
const PRIMARY='https://overlays.centralreform.org',ALTERNATE='https://crc-overlays.vercel.app';
const RESOURCE=`${PRIMARY}/api/mcp`;
process.env.PUBLIC_BASE_URL=PRIMARY;process.env.PUBLIC_ALTERNATE_ORIGINS=ALTERNATE;process.env.WORKSPACE_ID='crc';
const route=await import('../app/api/mcp/route');

const MODERN='2026-07-28';
const ACTOR='mcp:0123456789abcdef:member:member-x';
const member=(role:AccessRole):AccessMember=>({id:'member-x',email:`${role}@rehearsal.invalid`,name:`A ${role}`,role,enabled:true} as AccessMember);
type TokenRow={client_id_hash:string;family_hash:string;scope:string;resource:string;actor:string;expires:number};
const tokenRow=(scope:string,resource=RESOURCE):TokenRow=>({client_id_hash:`0123456789abcdef${'0'.repeat(48)}`,family_hash:'family-one',scope,resource,actor:ACTOR,expires:Date.now()+60_000});
/** Runs `run` with the store answering every token lookup with `row` (or nothing) and the member as `role`. */
async function withStore(row:TokenRow|null,role:AccessRole|null,run:()=>Promise<void>){
 const savedQuery=db.query,savedConnect=db.connect,savedMember=accessStore.memberById;
 const query=async(sql:string)=>({rows:/FROM oauth_tokens/.test(sql)&&row?[row]:[],rowCount:0});
 Object.assign(db,{query,connect:async()=>({query,release(){}})});
 accessStore.memberById=async()=>role?member(role):null;
 try{await run()}finally{Object.assign(db,{query:savedQuery,connect:savedConnect});accessStore.memberById=savedMember}
}
const envelope={'io.modelcontextprotocol/protocolVersion':MODERN,'io.modelcontextprotocol/clientCapabilities':{},'io.modelcontextprotocol/clientInfo':{name:'route-test',version:'1'}};
/** A 2026-07-28 POST to the route at `origin`: version header, Mcp-Method, Mcp-Name where a target is named, the _meta envelope. */
function modern(method:string,params:Record<string,unknown>={},headers:Record<string,string>={},origin=PRIMARY){
 const wire:Record<string,string>={'content-type':'application/json',accept:'application/json, text/event-stream','mcp-protocol-version':MODERN,'mcp-method':method};
 if(typeof params.name==='string')wire['mcp-name']=params.name;
 return new Request(`${origin}/api/mcp`,{method:'POST',headers:{...wire,...headers},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params:{...params,_meta:envelope}})});
}
const bearer={Authorization:'Bearer crc_at_route_test'};
async function rpc(response:Response){return JSON.parse(await response.text()) as {result?:Record<string,unknown>;error?:{code:number}}}
async function toolText(response:Response){const result=(await rpc(response)).result as {isError?:boolean;content:{text:string}[]};return {isError:result.isError===true,text:result.content[0].text}}

test('server/discover with no token is challenged with 401 and WWW-Authenticate',async()=>{
 await withStore(null,null,async()=>{
  const response=await route.POST(modern('server/discover'));
  assert.equal(response.status,401);
  const challenge=response.headers.get('www-authenticate')??'';
  assert.match(challenge,/^Bearer error="invalid_token"/);
  assert.match(challenge,/scope="crc\.authoring"/);
  assert.ok(challenge.includes(`resource_metadata="${PRIMARY}/.well-known/oauth-protected-resource"`));
  assert.equal(response.headers.get('cache-control'),'no-store');
 });
});

test('a valid token bound to the other origin is refused on this one',async()=>{
 await withStore(tokenRow('crc.authoring',`${ALTERNATE}/api/mcp`),'editor',async()=>{
  const response=await route.POST(modern('tools/list',{},bearer));
  assert.equal(response.status,401);
  assert.deepEqual(await response.json(),{error:'invalid_token'});
 });
 // The same token on the origin it names gets in.
 await withStore(tokenRow('crc.authoring',`${ALTERNATE}/api/mcp`),'editor',async()=>{
  assert.equal((await route.POST(modern('tools/list',{},bearer,ALTERNATE))).status,200);
 });
});

test('a token without crc.live calling a live tool on the 2026 wire is refused by the scope check',async()=>{
 await withStore(tokenRow('crc.authoring'),'editor',async()=>{
  const response=await route.POST(modern('tools/call',{name:'get_live_state',arguments:{target:'live'}},bearer));
  assert.equal(response.status,200);
  const {isError,text}=await toolText(response);
  assert.equal(isError,true);
  assert.match(text,/insufficient_scope: needs crc\.live/);
 });
});

test('a call naming another congregation is refused on the 2026 wire',async()=>{
 await withStore(tokenRow('crc.authoring'),'editor',async()=>{
  const response=await route.POST(modern('tools/call',{name:'list_templates',arguments:{workspace:'temple-bnai-israel-kalamazoo'}},bearer));
  assert.equal(response.status,200);
  const {isError,text}=await toolText(response);
  assert.equal(isError,true);
  assert.match(text,/^This connection serves CRC \(workspace 'crc'.*not 'temple-bnai-israel-kalamazoo'\. Nothing was changed\./);
 });
});

test('a preflight from an untrusted Origin asking for Mcp-Method is refused with 403',async()=>{
 const response=await route.OPTIONS(new Request(`${PRIMARY}/api/mcp`,{method:'OPTIONS',headers:{Origin:'https://attacker.example','Access-Control-Request-Method':'POST','Access-Control-Request-Headers':'mcp-method'}}));
 assert.equal(response.status,403);
 assert.equal(response.headers.get('access-control-allow-origin'),null);
 assert.equal(response.headers.get('access-control-allow-headers'),null);
});

test('tools/list on the 2026 wire with a good token answers 200, no-store, with the private cache hint',async()=>{
 await withStore(tokenRow('crc.authoring'),'editor',async()=>{
  const response=await route.POST(modern('tools/list',{},bearer));
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'no-store');
  const result=(await rpc(response)).result!;
  assert.ok((result.tools as {name:string}[]).some(tool=>tool.name==='list_templates'));
  assert.equal(result.cacheScope,'private');
 });
});
