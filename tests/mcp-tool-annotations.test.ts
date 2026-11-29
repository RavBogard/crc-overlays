import assert from 'node:assert/strict';
import test from 'node:test';
import type {AuthInfo} from '@modelcontextprotocol/server';
import {createAuthoringMcpHandler,type McpIdentity} from '../lib/mcp';

// Claude decides from a tool's annotations whether to ask the person before calling it. Every tool
// therefore names itself and states each decision explicitly, instead of falling back on the spec's
// defaults (an unmarked write counts as destructive, every tool as open-world).
type Listed={name:string;title?:unknown;inputSchema:{required?:string[]};annotations?:{readOnlyHint?:unknown;destructiveHint?:unknown;idempotentHint?:unknown;openWorldHint?:unknown}};
const authInfo={token:'test',clientId:'client',scopes:['crc.authoring','crc.live'],expiresAt:Math.floor(Date.now()/1000)+60,resource:new URL('https://crc.example/api/mcp'),extra:{actor:'mcp:test-actor'}} satisfies AuthInfo;
const CRC:McpIdentity={workspaceId:'crc',shortName:'CRC',organizationName:'Central Reform Congregation',host:'overlays.centralreform.org'};
const TBI:McpIdentity={workspaceId:'temple-bnai-israel-kalamazoo',shortName:'TBI',organizationName:"Temple B'nai Israel",host:'overlays.templebnaiisrael.com'};
async function listTools(identity:McpIdentity):Promise<Listed[]>{
 const handler=createAuthoringMcpHandler(async()=>({}),()=>identity);
 const response=await handler.fetch(new Request('https://crc.example/api/mcp',{method:'POST',headers:{'content-type':'application/json',accept:'application/json, text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list',params:{}})}),{authInfo});
 const raw=await response.text(),data=response.headers.get('content-type')?.includes('application/json')?raw:raw.split(/\r?\n/).find(line=>line.startsWith('data: '))?.slice(6);
 return (JSON.parse(data??'') as {result:{tools:Listed[]}}).result.tools;
}
// Live output, publication and the retirements a person must see coming.
const MUST_BE_DESTRUCTIVE=['show_graphic','take_out','animate_out','clear_now','next_panel','previous_panel','set_scan_card','set_resting_logo','publish_draft','ship_draft','batch_ship','publish_layout','retire_cue','batch_retire','supersede_cue','rollback_draft','delete_page','remove_button','remove_entry','clear_names','seed_deck_from_export','update_branding'];
// Rewriting stored work in place, with no revision to go back to: the local source row and the deck document.
const OVERWRITES_IN_PLACE=['update_local_source','import_local_sources','bind_cue','attach_camera_gesture','layout_column'];
const MUST_BE_OPEN_WORLD=['list_live_setlists','prepare_service_from_setlist','refresh_from_setlist','upload_asset'];

test('every tool has a title and an explicit read-only, destructive and open-world decision',async()=>{
 const tools=await listTools(CRC);
 assert.ok(tools.length>=130,`expected the whole surface, got ${tools.length} tools`);
 const missing:string[]=[];
 for(const tool of tools){
  const a=tool.annotations??{};
  if(typeof tool.title!=='string'||!tool.title.trim())missing.push(`${tool.name}: no title`);
  if(typeof a.readOnlyHint!=='boolean')missing.push(`${tool.name}: readOnlyHint not stated`);
  if(a.readOnlyHint===false&&typeof a.destructiveHint!=='boolean')missing.push(`${tool.name}: a write with no destructiveHint`);
  if(a.readOnlyHint===true&&a.destructiveHint!==undefined)missing.push(`${tool.name}: a read with a destructiveHint`);
  if(typeof a.openWorldHint!=='boolean')missing.push(`${tool.name}: openWorldHint not stated`);
  if(a.idempotentHint!==undefined&&a.idempotentHint!==true)missing.push(`${tool.name}: idempotentHint is only stated when true`);
 }
 assert.deepEqual(missing,[]);
});

test('titles are short, sentence case, plain and the same in every workspace',async()=>{
 const crc=await listTools(CRC),tbi=await listTools(TBI);
 assert.deepEqual(crc.map(tool=>[tool.name,tool.title]),tbi.map(tool=>[tool.name,tool.title]));
 const titles=new Map<string,string>();
 for(const tool of crc){
  const title=String(tool.title);
  assert.ok(title.length<=48,`${tool.name}: title too long`);
  assert.match(title,/^[A-Z][^A-Z]*(Companion|Singular)?[^A-Z]*$/,`${tool.name}: sentence case`);
  assert.doesNotMatch(title,/[!.]$|!/,`${tool.name}: no exclamation point or closing period`);
  assert.doesNotMatch(title,/\b(CRC|TBI|Central Reform|Temple|B'nai)\b/,`${tool.name}: names a congregation`);
  assert.ok(!titles.has(title),`${tool.name} and ${titles.get(title)} share the title "${title}"`);titles.set(title,tool.name);
 }
});

test('the live, publishing and retiring tools are marked destructive, and outside reads open-world',async()=>{
 const tools=new Map((await listTools(CRC)).map(tool=>[tool.name,tool]));
 for(const name of MUST_BE_DESTRUCTIVE){const tool=tools.get(name);assert.ok(tool,name);assert.equal(tool.annotations?.readOnlyHint,false,name);assert.equal(tool.annotations?.destructiveHint,true,name)}
 for(const name of OVERWRITES_IN_PLACE){const tool=tools.get(name);assert.ok(tool,name);assert.equal(tool.annotations?.readOnlyHint,false,name);assert.equal(tool.annotations?.destructiveHint,true,name)}
 for(const name of MUST_BE_OPEN_WORLD)assert.equal(tools.get(name)?.annotations?.openWorldHint,true,name);
 assert.equal(tools.get('get_live_state')?.annotations?.readOnlyHint,true);
});

test('readOnlyHint still decides whether a tool requires the workspace argument',async()=>{
 for(const tool of await listTools(CRC)){
  const required=(tool.inputSchema.required??[]).includes('workspace');
  assert.equal(required,tool.annotations?.readOnlyHint===false,`${tool.name}: workspace required iff it writes`);
 }
});
