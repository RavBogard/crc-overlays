import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {Pool} from 'pg';
import type {AuthInfo} from '@modelcontextprotocol/server';
import {createAuthoringMcpHandler,type McpIdentity} from '../lib/mcp.ts';
import {createLiveOperation,type LiveDeps} from '../lib/mcp/live.ts';
import type {LiveCommandAnswer,LiveCommandBody} from '../lib/live-command.ts';
import {CONFIRM_TTL_MS,ConfirmStoreUnavailable,MemoryConfirmStore,PgConfirmStore,argumentsHash,callerHash,canonicalJson,checkConfirmToken,confirmKey,issueConfirmToken,type ConfirmStore} from '../lib/live-confirm.ts';

// The two-step yes for live calls that reach other people or cannot be undone: clear_now always,
// and any live call with override:true. Every case runs for both congregations. The command core
// is a stub that records what reached it; "nothing happened" means it received nothing and the
// stubbed live state did not move.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose=any;
const CRC:McpIdentity={workspaceId:'crc',shortName:'CRC',organizationName:'Central Reform Congregation',host:'overlays.centralreform.org'};
const TBI:McpIdentity={workspaceId:'temple-bnai-israel-kalamazoo',shortName:'TBI',organizationName:"Temple B'nai Israel",host:'overlays.templebnaiisrael.com'};
const WORKSPACES=[CRC,TBI];
const ENV={RELAY_SECRET:'relay-secret-for-tests-only-0123456789'};
const CONTROLLER='mcp-0123456789abcdef0123456789abcdef01234567',OTHER_CONTROLLER='mcp-fedcba9876543210fedcba9876543210fedcba98';
const auth=(over:{actor?:string;clientId?:string;controller?:string|null;scopes?:string[]}={})=>({token:'test',clientId:over.clientId??'client-a',scopes:over.scopes??['crc.live'],expiresAt:Math.floor(Date.now()/1000)+600,resource:new URL('https://overlays.example/api/mcp'),extra:{actor:over.actor??'mcp:0123:member:m',...(over.controller===null?{}:{liveController:over.controller??CONTROLLER})}}) satisfies AuthInfo;
const ME=auth();
const CUES=[{id:'barechu',name:'Barechu'},{id:'shema-1',name:'Shema — 01 of 03'},{id:'shema-2',name:'Shema — 02 of 03'},{id:'shema-3',name:'Shema — 03 of 03'}];

type Rig={sent:Omit<LiveCommandBody,'clientId'|'sequence'>[];state:Record<string,Loose>;logs:string[];clock:{now:number};store:ConfirmStore;deps:LiveDeps;handler:ReturnType<typeof createAuthoringMcpHandler>;identity:McpIdentity};
function rig(identity:McpIdentity,options:{deckPressedAgoMs?:number|null;store?:ConfirmStore;key?:(workspaceId:string)=>Buffer|null;command?:LiveDeps['command']}={}):Rig{
 const clock={now:50_000_000};
 const state:Record<string,Loose>={revision:9,cue:'shema-1',mode:'animate',updated:1,cuePayload:CUES[1],catalogVersion:'v1',renderers:[],controllers:[{client:'companion'}],bug:{on:true,page:'42'},logo:{on:true},lastPress:{control:null,companion:options.deckPressedAgoMs===null||options.deckPressedAgoMs===undefined?null:clock.now-options.deckPressedAgoMs,mcp:null}};
 const sent:Rig['sent']=[],logs:string[]=[],store=options.store??new MemoryConfirmStore();
 const deps:LiveDeps={
  command:options.command??(async body=>{sent.push(body);state.revision+=1;if(body.action==='in'){state.cue=body.cue;state.cuePayload=CUES.find(cue=>cue.id===body.cue)??null}else if(body.action==='clear'||body.action==='cut'||(body.action==='out'&&body.cue===state.cue)){state.cue=null;state.cuePayload=null}if(body.action==='cut'){delete state.bug;delete state.logo}if(body.action==='bug')state.bug=body.bug;if(body.action==='logo')state.logo=(body.logo as {on:boolean}).on?{on:true}:undefined;state.renderers=[{id:'o',revision:state.revision,cue:state.cue,phase:'settled'}];return {status:200,body:{commandId:body.commandId,...state,serverTime:clock.now},outcome:'applied',originalOutcome:null,lastPress:state.lastPress} satisfies LiveCommandAnswer}),
  state:async()=>structuredClone({...state,serverTime:clock.now}),
  catalog:async()=>({cues:CUES}),
  guardMinutes:()=>5,
  now:()=>clock.now,
  sleep:async ms=>{clock.now+=ms},
  log:line=>logs.push(line),
  confirm:{key:options.key??(workspaceId=>confirmKey(workspaceId,ENV)),store},
 };
 return {sent,state,logs,clock,store,deps,identity,handler:createAuthoringMcpHandler(async()=>{throw Error('authoring must not run')},()=>identity,[],createLiveOperation(deps))};
}
const request=(identity:McpIdentity,name:string,args:Record<string,unknown>)=>new Request('https://overlays.example/api/mcp',{method:'POST',headers:{'content-type':'application/json',accept:'application/json, text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:{workspace:identity.workspaceId,target:'live',...args}}})});
type Answer={isError:boolean;text:string;value:Record<string,Loose>};
async function call(r:Pick<Rig,'handler'|'identity'>,name:string,args:Record<string,unknown>={},info:AuthInfo=ME):Promise<Answer>{
 const response=await r.handler.fetch(request(r.identity,name,args),{authInfo:info});
 const text=await response.text(),data=response.headers.get('content-type')?.includes('application/json')?text:text.split(/\r?\n/).find(line=>line.startsWith('data: '))?.slice(6);
 const body=JSON.parse(data??'') as {result?:{isError?:boolean;content:{text:string}[]};error?:{message:string}};
 if(!body.result)return {isError:true,text:body.error?.message??'',value:{}};
 const content=body.result.content[0].text;let value:Record<string,Loose>={};try{value=JSON.parse(content)}catch{/* a sentence */}
 return {isError:body.result.isError===true,text:content,value};
}
function assertPreview(answer:Answer,tool:string){
 assert.equal(answer.isError,false,answer.text);
 assert.equal(answer.value.ok,true);assert.equal(answer.value.executed,false);assert.equal(answer.value.status,'awaiting_confirmation');assert.equal(answer.value.tool,tool);
 assert.match(answer.value.nothingHappened,/^Nothing has happened yet/);
 assert.match(answer.value.confirmToken,/^lc1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
 assert.equal(answer.value.expiresInSeconds,CONFIRM_TTL_MS/1000);
 assert.ok(CONFIRM_TTL_MS>=2*60_000&&CONFIRM_TTL_MS<=5*60_000,'a live token lasts 2 to 5 minutes');
 assert.match(answer.value.nextStep,/Only after they say yes/);
 return answer.value.confirmToken as string;
}
const snapshotOf=(r:Rig)=>JSON.stringify({revision:r.state.revision,cue:r.state.cue,bug:r.state.bug,logo:r.state.logo});

// The calls that need a yes, each with arguments that pass every other check on the rig's starting state.
const TWO_STEP_CALLS:{tool:string;args:Record<string,unknown>;action:string}[]=[
 {tool:'clear_now',args:{immediate:true},action:'cut'},
 {tool:'clear_now',args:{immediate:true,override:true,reason:'The deck froze; Michael asked for a clear'},action:'cut'},
 {tool:'show_graphic',args:{cueId:'barechu',override:true,reason:'Rabbi asked for Barechu now'},action:'in'},
 {tool:'take_out',args:{cueId:'shema-1',override:true,reason:'Wrong graphic is up'},action:'out'},
 {tool:'animate_out',args:{override:true,reason:'Wrong graphic is up'},action:'clear'},
 {tool:'next_panel',args:{override:true,reason:'Deck operator stepped away'},action:'in'},
 {tool:'previous_panel',args:{override:true,reason:'Deck operator stepped away'},action:'in'},
 {tool:'set_scan_card',args:{on:false,override:true,reason:'Scan card covers the reader'},action:'bug'},
 {tool:'set_resting_logo',args:{on:false,override:true,reason:'Logo over the speaker'},action:'logo'},
];

for(const identity of WORKSPACES){
 const ws=identity.shortName;

 test(`${ws}: the first call previews every two-step tool and changes nothing; the token then executes once`,async()=>{
  for(const {tool,args,action} of TWO_STEP_CALLS){
   // An override is previewed while the deck holds the output; a plain clear_now while it does not (the guard refuses it otherwise).
   const r=rig(identity,{deckPressedAgoMs:args.override?30_000:null}),before=snapshotOf(r);
   const preview=await call(r,tool,args);
   const token=assertPreview(preview,tool);
   assert.equal(r.sent.length,0,`${tool}: a preview sends nothing`);assert.equal(snapshotOf(r),before,`${tool}: the output is unchanged`);assert.equal(r.logs.length,0,`${tool}: no override is logged for a preview`);
   assert.equal(preview.value.workspaceId,identity.workspaceId);
   assert.equal(preview.value.onScreenNow.revision,9);assert.deepEqual(preview.value.onScreenNow.cue,{id:'shema-1',name:'Shema — 01 of 03'});
   assert.equal(typeof preview.value.wouldDo,'string');assert.ok(preview.value.wouldDo.length>10);
   if(args.override){
    assert.equal(preview.value.deck.active,true);assert.ok(preview.value.deck.lastPress.companion);assert.match(preview.value.deck.sentence,new RegExp(`${ws} Companion deck last pressed 30 seconds ago, inside the 5-minute deck guard`));
    assert.deepEqual(preview.value.override,{reason:args.reason});
   }else assert.equal(preview.value.deck,undefined);
   assert.doesNotMatch(preview.text,/relay-secret/);
   const done=await call(r,tool,{...args,confirmToken:token});
   assert.equal(done.isError,false,`${tool}: ${done.text}`);assert.equal(done.value.ok,true);assert.equal(done.value.confirmation.confirmed,true);
   assert.equal(r.sent.length,1,`${tool}: the confirmed call sends once`);assert.equal(r.sent[0].action,action);
   assert.equal(r.sent[0].commandId!==undefined,true);
   assert.equal('confirmToken' in r.sent[0],false,'the token never reaches the command core');
   // Replay: the same token again is refused and sends nothing more.
   const again=await call(r,tool,{...args,confirmToken:token});
   assert.equal(again.isError,true);
   // take_out's graphic is gone after the first call, so its own check refuses the replay before the token is read.
   if(tool==='take_out')assert.match(again.value.refused,/not the graphic on screen now/);
   else{assert.equal(again.value.confirmation,'spent',`${tool}: ${again.text}`);assert.match(again.value.refused,/already been used.*Nothing was changed/)}
   assert.equal(r.sent.length,1,`${tool}: a replay sends nothing`);
   for(const line of r.logs)for(const part of token.split('.').slice(1))assert.ok(!line.includes(part),'the token is never logged');
  }
 });

 test(`${ws}: clear_now previews what is on screen and says it removes the scan card and the logo`,async()=>{
  const r=rig(identity);
  const preview=await call(r,'clear_now',{immediate:true});
  assertPreview(preview,'clear_now');
  assert.match(preview.value.wouldDo,/^Clear the output at once, with no animation: 'Shema — 01 of 03' goes, the scan card is removed and the resting-logo preference is turned off/);
  assert.deepEqual(preview.value.onScreenNow.scanCard,{on:true,page:'42'});assert.equal(preview.value.onScreenNow.restingLogoPreference,'on');
  assert.match(preview.value.why,/clear_now cuts the output at once/);
  // Still needs immediate:true, as before.
  assert.equal((await call(r,'clear_now',{})).isError,true);
  assert.deepEqual(r.sent,[]);
 });

 test(`${ws}: expiry, wrong caller, wrong tool, changed arguments and tampering are refused with nothing sent`,async()=>{
  const r=rig(identity);
  const args={immediate:true};
  const fresh=async()=>assertPreview(await call(r,'clear_now',args),'clear_now');
  const refused=(answer:Answer,reason:string,pattern:RegExp)=>{assert.equal(answer.isError,true,answer.text);assert.equal(answer.value.confirmation,reason,answer.text);assert.match(answer.value.refused,pattern);assert.match(answer.value.refused,/Nothing was sent\. Call (clear_now|animate_out) again without confirmToken/)};

  // Expired: one millisecond past the window.
  let token=await fresh();r.clock.now+=CONFIRM_TTL_MS;
  refused(await call(r,'clear_now',{...args,confirmToken:token}),'expired',/has expired/);
  // Wrong caller: another person, another OAuth client, another live controller.
  token=await fresh();
  refused(await call(r,'clear_now',{...args,confirmToken:token},auth({actor:'mcp:0123:member:someone-else'})),'caller',/different connection or person/);
  refused(await call(r,'clear_now',{...args,confirmToken:token},auth({clientId:'client-b'})),'caller',/different connection or person/);
  refused(await call(r,'clear_now',{...args,confirmToken:token},auth({controller:OTHER_CONTROLLER})),'caller',/different connection or person/);
  // Wrong tool: a clear_now token offered to an override of animate_out.
  refused(await call(r,'animate_out',{override:true,reason:'x',confirmToken:token}),'tool',/different live tool/);
  // Changed arguments: the same tool, a different reason or an added field.
  const overrideArgs={immediate:true,override:true,reason:'Michael asked'};
  const overrideToken=assertPreview(await call(r,'clear_now',overrideArgs),'clear_now');
  refused(await call(r,'clear_now',{...overrideArgs,reason:'Someone else asked',confirmToken:overrideToken}),'arguments',/not the ones the preview was made for/);
  refused(await call(r,'clear_now',{...overrideArgs,ifRevision:9,confirmToken:overrideToken}),'arguments',/not the ones the preview was made for/);
  refused(await call(r,'clear_now',{...overrideArgs,commandId:'agent-press-0001',confirmToken:overrideToken}),'arguments',/not the ones the preview was made for/);
  // Tampering: any edited character, a forged token sealed under another key, junk.
  const parts=token.split('.');
  for(const index of [1,2,3]){const edited=[...parts];const chars=edited[index].split('');chars[3]=chars[3]==='A'?'B':'A';edited[index]=chars.join('');refused(await call(r,'clear_now',{...args,confirmToken:edited.join('.')}),'unreadable',/altered/)}
  const forged=issueConfirmToken({workspaceId:identity.workspaceId,tool:'clear_now',caller:callerHash({actor:'mcp:0123:member:m',clientId:'client-a',liveController:CONTROLLER}),args:argumentsHash(args)},Buffer.alloc(32,1),r.clock.now,9).token;
  refused(await call(r,'clear_now',{...args,confirmToken:forged}),'unreadable',/altered/);
  refused(await call(r,'clear_now',{...args,confirmToken:'lc1.a.b.c'}),'unreadable',/altered/);
  assert.equal((await call(r,'clear_now',{...args,confirmToken:'not a token!'})).isError,true,'a malformed token is refused by the schema');
  assert.deepEqual(r.sent,[],'nothing refused reached the command core');
  // The untouched token from above is still good after all that, and works once.
  const done=await call(r,'clear_now',{...args,confirmToken:token});
  assert.equal(done.isError,false,done.text);assert.equal(r.sent.length,1);
  // The token's arguments are canonical: the same arguments in another order are the same call.
  const ordered=assertPreview(await call(r,'clear_now',{reason:'Michael asked',override:true,immediate:true}),'clear_now');
  assert.equal((await call(r,'clear_now',{...overrideArgs,confirmToken:ordered})).isError,false);
  assert.equal(r.sent.length,2);
 });

 test(`${ws}: a token from the other congregation is refused`,async()=>{
  const other=WORKSPACES.find(item=>item!==identity)!;
  const here=rig(identity),there=rig(other);
  const token=assertPreview(await call(there,'clear_now',{immediate:true}),'clear_now');
  const answer=await call(here,'clear_now',{immediate:true,confirmToken:token});
  assert.equal(answer.isError,true);assert.equal(answer.value.confirmation,'unreadable');assert.match(answer.value.refused,/not issued by this connection for this congregation/);
  assert.deepEqual(here.sent,[]);assert.deepEqual(there.sent,[]);
  // Even under one shared secret and one shared store, the workspace inside the seal is checked.
  const sharedKey=()=>Buffer.alloc(32,9),store=new MemoryConfirmStore();
  const a=rig(identity,{key:sharedKey,store}),b=rig(other,{key:sharedKey,store});
  const crossToken=assertPreview(await call(b,'clear_now',{immediate:true}),'clear_now');
  const cross=await call(a,'clear_now',{immediate:true,confirmToken:crossToken});
  assert.equal(cross.value.confirmation,'workspace');assert.match(cross.value.refused,/another congregation/);
  assert.deepEqual(a.sent,[]);
 });

 test(`${ws}: two concurrent calls with one token press once`,async()=>{
  const r=rig(identity,{deckPressedAgoMs:10_000});
  const args={cueId:'barechu',override:true,reason:'Rabbi asked'};
  const token=assertPreview(await call(r,'show_graphic',args),'show_graphic');
  const answers=await Promise.all(Array.from({length:6},()=>call(r,'show_graphic',{...args,confirmToken:token})));
  assert.equal(answers.filter(answer=>!answer.isError).length,1,answers.map(answer=>answer.text).join('\n'));
  assert.equal(answers.filter(answer=>answer.value.confirmation==='spent').length,5);
  assert.equal(r.sent.length,1);
 });

 test(`${ws}: live calls without override stay one step, and a stray token is refused`,async()=>{
  const r=rig(identity);
  const shown=await call(r,'show_graphic',{cueId:'shema-1'});
  assert.equal(shown.isError,false,shown.text);assert.equal(shown.value.executed,undefined);assert.equal(shown.value.confirmToken,undefined);assert.equal(shown.value.confirmation,undefined);
  assert.equal(r.sent.length,1);
  for(const [tool,args] of [['next_panel',{}],['take_out',{cueId:'shema-2'}],['animate_out',{}],['set_scan_card',{on:true,page:'7'}],['set_resting_logo',{on:true}]] as const){
   const answer=await call(r,tool,args);assert.equal(answer.isError,false,`${tool}: ${answer.text}`);assert.equal(answer.value.confirmToken,undefined,tool);
  }
  assert.equal(r.sent.length,6);
  const stray=assertPreview(await call(r,'clear_now',{immediate:true}),'clear_now');
  const answer=await call(r,'show_graphic',{cueId:'barechu',confirmToken:stray});
  assert.equal(answer.isError,true);assert.match(answer.value.refused,/needs no confirmation.*Nothing was sent/);
  assert.equal(r.sent.length,6);
  // The deck guard still refuses a call without override, before any preview.
  const guarded=rig(identity,{deckPressedAgoMs:5_000});
  const refused=await call(guarded,'clear_now',{immediate:true});
  assert.equal(refused.isError,true);assert.match(refused.value.refused,/inside the 5-minute deck guard/);assert.equal(refused.value.confirmToken,undefined);
  assert.deepEqual(guarded.sent,[]);
 });

 test(`${ws}: a preview runs every check the real call would`,async()=>{
  const r=rig(identity,{deckPressedAgoMs:5_000});
  const override={override:true,reason:'Rabbi asked'};
  assert.match((await call(r,'show_graphic',{cueId:'nope',...override})).value.refused,/No graphic with id 'nope'/);
  assert.match((await call(r,'take_out',{cueId:'barechu',...override})).value.refused,/not the graphic on screen now/);
  assert.match((await call(r,'show_graphic',{cueId:'barechu',override:true})).value.refused,/needs a reason/);
  assert.match((await call(r,'clear_now',{immediate:true,target:'rehearsal'})).value.refused,/no rehearsal output/);
  assert.match((await call(r,'clear_now',{immediate:true},auth({scopes:['crc.authoring']}))).text,/insufficient_scope: needs crc\.live/);
  assert.match((await call(r,'clear_now',{immediate:true,workspace:'somewhere-else'})).text,/not 'somewhere-else'/);
  assert.match((await call(r,'clear_now',{immediate:true,...override},auth({controller:null}))).value.refused,/no live controller identity/);
  r.state.cue=null;r.state.cuePayload=null;
  assert.match((await call(r,'next_panel',override)).value.refused,/Nothing is on screen/);
  assert.deepEqual(r.sent,[]);
 });

 test(`${ws}: with no key, or no record of spent tokens, a yes cannot be given and nothing is sent`,async()=>{
  const keyless=rig(identity,{key:()=>null});
  assert.match((await call(keyless,'clear_now',{immediate:true})).value.refused,/cannot seal one.*Nothing was sent/);
  assert.equal((await call(keyless,'show_graphic',{cueId:'barechu'})).isError,false,'one-step calls do not need the key');
  assert.equal(confirmKey(identity.workspaceId,{}),null,'no relay secret and no control key: no key');
  assert.notDeepEqual(confirmKey(identity.workspaceId,{RELAY_SECRET:'s'}),confirmKey(identity.workspaceId,{CONTROL_KEY:'s',RELAY_SECRET:'t'}));
  const missing=rig(identity,{store:{spend:async()=>{throw new ConfirmStoreUnavailable('missing_table')}}});
  const token=assertPreview(await call(missing,'clear_now',{immediate:true}),'clear_now');
  assert.match((await call(missing,'clear_now',{immediate:true,confirmToken:token})).value.refused,/not set up in this congregation's database yet \(db\/mcp-confirm\.sql\).*Nothing was sent/);
  const down=rig(identity,{store:{spend:async()=>{throw Error('connection refused')}}});
  const downToken=assertPreview(await call(down,'clear_now',{immediate:true}),'clear_now');
  assert.match((await call(down,'clear_now',{immediate:true,confirmToken:downToken})).value.refused,/could not be reached.*was not sent/);
  assert.deepEqual([...missing.sent,...down.sent],[]);
 });

 test(`${ws}: a confirmed call reports when the output moved after the preview, and a relay refusal says the token is used`,async()=>{
  const r=rig(identity);
  const token=assertPreview(await call(r,'clear_now',{immediate:true}),'clear_now');
  r.state.revision=12;// the deck pressed in between
  const done=await call(r,'clear_now',{immediate:true,confirmToken:token});
  assert.equal(done.isError,false,done.text);assert.match(done.value.confirmation.changedSincePreview,/revision 9 then, 12 when this ran/);
  const failing=rig(identity,{command:async()=>({status:503,body:{error:'Command could not be confirmed. Check state before retrying with the same command ID.'},outcome:null,originalOutcome:null,lastPress:null})});
  const failingToken=assertPreview(await call(failing,'clear_now',{immediate:true}),'clear_now');
  const failed=await call(failing,'clear_now',{immediate:true,confirmToken:failingToken});
  assert.equal(failed.isError,true);assert.match(failed.value.refused,/The confirmToken is used up/);
 });
}

test('canonical arguments ignore key order, the token and the workspace, and nothing else',()=>{
 assert.equal(canonicalJson({b:1,a:{d:[1,{z:1,y:2}],c:undefined}}),'{"a":{"d":[1,{"y":2,"z":1}]},"b":1}');
 assert.equal(argumentsHash({immediate:true,reason:'r',override:true}),argumentsHash({override:true,immediate:true,reason:'r',confirmToken:'x',workspace:'crc'}));
 assert.notEqual(argumentsHash({immediate:true}),argumentsHash({immediate:true,commandId:'abcdefgh'}));
 const key=confirmKey('crc',ENV)!,binding={workspaceId:'crc',tool:'clear_now',caller:'c',args:'a'};
 const {token,expiresAt}=issueConfirmToken(binding,key,1000,3);
 assert.equal(expiresAt,1000+CONFIRM_TTL_MS);
 assert.deepEqual(checkConfirmToken(token,key,binding,expiresAt-1).ok,true);
 assert.deepEqual(checkConfirmToken(token,key,binding,expiresAt),{ok:false,reason:'expired'});
 assert.deepEqual(checkConfirmToken(token,confirmKey('temple-bnai-israel-kalamazoo',ENV)!,binding,1000),{ok:false,reason:'unreadable'},'the key is per workspace');
 assert.doesNotMatch(Buffer.from(token.split('.')[3],'base64url').toString('latin1'),/clear_now|crc/,'the token is sealed, not just signed');
});

// The real store, against PostgreSQL, when a test database is configured (as the other *-postgres tests).
test('PostgreSQL: one insert per token wins, even when many race, and expired rows are cleaned up',{skip:!process.env.TEST_DATABASE_URL},async()=>{
 const pool=new Pool({connectionString:process.env.TEST_DATABASE_URL,max:8});
 const schema=`confirm_test_${process.pid}_${Date.now()}`;
 try{
  await pool.query(`CREATE SCHEMA ${schema}`);
  const scoped=new Pool({connectionString:process.env.TEST_DATABASE_URL,max:8,options:`-c search_path=${schema}`});
  try{
   const missing=new PgConfirmStore(scoped);
   await assert.rejects(missing.spend({id:'x',workspaceId:'crc',tool:'clear_now',expiresAt:1},0),/missing_table/,'no table: refused, not allowed');
   const sql=fs.readFileSync(new URL('../db/mcp-confirm.sql',import.meta.url),'utf8');
   await scoped.query(sql);await scoped.query(sql);// idempotent
   const store=new PgConfirmStore(scoped);
   const now=Date.now();
   const results=await Promise.all(Array.from({length:8},()=>store.spend({id:'race-1',workspaceId:'crc',tool:'clear_now',expiresAt:now+CONFIRM_TTL_MS},now)));
   assert.equal(results.filter(Boolean).length,1);
   assert.equal(await store.spend({id:'race-2',workspaceId:'temple-bnai-israel-kalamazoo',tool:'show_graphic',expiresAt:now+1000},now),true);
   const rows=(await scoped.query('SELECT token_hash,workspace_id,tool FROM mcp_confirm_spent ORDER BY workspace_id')).rows;
   assert.equal(rows.length,2);assert.ok(rows.every(row=>!/race/.test(row.token_hash)),'only a hash of the id is stored');
   // An hour past expiry a row is deleted on the next spend.
   await store.spend({id:'race-3',workspaceId:'crc',tool:'clear_now',expiresAt:now+2*60*60_000+CONFIRM_TTL_MS},now+2*60*60_000);
   assert.equal((await scoped.query('SELECT count(*)::int AS n FROM mcp_confirm_spent')).rows[0].n,1);
   // End to end through the handler with the real store: concurrent second calls press once, in each workspace.
   for(const identity of WORKSPACES){
    const r=rig(identity,{store});
    const token=assertPreview(await call(r,'clear_now',{immediate:true}),'clear_now');
    const answers=await Promise.all(Array.from({length:5},()=>call(r,'clear_now',{immediate:true,confirmToken:token})));
    assert.equal(answers.filter(answer=>!answer.isError).length,1,answers.map(answer=>answer.text).join('\n'));
    assert.equal(r.sent.length,1);
   }
  }finally{await scoped.end()}
 }finally{await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);await pool.end()}
});

test('the server instructions and the live tool descriptions say the first call previews and the token comes after a yes',async()=>{
 for(const identity of WORKSPACES){
  const r=rig(identity);
  const rpc=async(method:string,params:Record<string,unknown>)=>{const response=await r.handler.fetch(new Request('https://overlays.example/api/mcp',{method:'POST',headers:{'content-type':'application/json',accept:'application/json, text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})}),{authInfo:ME});const text=await response.text();return JSON.parse(response.headers.get('content-type')?.includes('application/json')?text:text.split(/\r?\n/).find(line=>line.startsWith('data: '))!.slice(6)).result};
  const init=await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'test',version:'1'}});
  assert.match(init.instructions,/Two steps for clear_now, and for any live call with override:true: the first call changes nothing and returns a preview.*Show the person; call again with exactly the same arguments plus confirmToken only after they say yes/);
  const tools=new Map((await rpc('tools/list',{})).tools.map((tool:Loose)=>[tool.name,tool]));
  assert.match((tools.get('clear_now') as Loose).description,/Two steps: the first call changes nothing and returns a preview with a confirmToken; show the person, and call again with the same arguments and the token only after they say yes\./);
  for(const name of ['show_graphic','take_out','animate_out','clear_now','next_panel','previous_panel','set_scan_card','set_resting_logo']){
   const tool=tools.get(name) as Loose;
   assert.ok(tool.inputSchema.properties.confirmToken,`${name} takes confirmToken`);assert.ok(!(tool.inputSchema.required??[]).includes('confirmToken'),`${name}: confirmToken is optional`);
   assert.match(tool.inputSchema.properties.override.description,/two calls/);
   assert.equal(tool.annotations.destructiveHint,true,name);assert.equal(tool.annotations.readOnlyHint,false,name);
   if(name!=='clear_now')assert.match(tool.description,/an override takes two calls/,name);
  }
  assert.equal((tools.get('get_live_state') as Loose).inputSchema.properties.confirmToken,undefined,'a read takes no token');
 }
});
