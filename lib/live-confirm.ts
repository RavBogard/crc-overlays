import {createCipheriv,createDecipheriv,createHash,createHmac,randomBytes} from 'node:crypto';

/**
 * The two-step for live calls that reach other people or cannot be undone (clear_now, and any live
 * call with override:true). The server enforces two calls: the first changes nothing and returns a
 * preview with a sealed, single-use confirmToken; the second, with the same arguments plus the
 * token, runs. The server cannot verify that a person said yes in between; the tool text tells the
 * agent to show the preview and wait for one.
 *
 * The token is sealed (AES-256-GCM) under a key derived, with its own purpose label and the
 * workspace id, from the deployment's relay secret (or control key), as lib/setup-output.ts and
 * lib/companion-deck/export.ts derive theirs, so no existing secret is used as-is and no new
 * environment variable is needed. Inside: a random id, the workspace, the tool, a hash of the
 * caller (actor, OAuth client, live controller), a hash of the canonical arguments, the revision
 * the preview read, the deck's last Companion press the preview saw (and whether press data was
 * readable at all), a hash of the exact command the preview computed (action, cue, ifCue, scan card,
 * logo: everything in the relay body that depends on state), and the issue and expiry times. A
 * confirmed call recomputes that command and sends nothing unless it matches, so it can only ever
 * send what was previewed. Nothing in it is a credential; it is sealed so it cannot be
 * forged or edited, and so it says nothing to whoever holds it.
 *
 * Single use is recorded in Postgres (db/mcp-confirm.sql): the second call inserts the token's
 * hashed id, and only the call whose insert lands executes, so two concurrent calls with one token
 * press once. The one exception is a retry after a lost reply: a call carrying the same commandId
 * as the spend goes on to the relay, which answers a known commandId by replaying, never pressing again. With no key or no table, every call that needs a yes is refused with nothing sent.
 */

/**
 * Three minutes. Long enough to read a preview to the person, hear "yes" and call again; short
 * enough that the picture the person agreed to (what is on screen, who last pressed the deck) is
 * still close to true during a service, where the output can change every few seconds. The second
 * call re-reads the live state and re-runs every check anyway, and reports a change since the preview.
 */
export const CONFIRM_TTL_MS=3*60_000;
const PURPOSE='crc-overlays mcp-live-confirm v1';
const VERSION='lc1';

type KeyEnvironment={RELAY_SECRET?:string;CONTROL_KEY?:string;[key:string]:string|undefined};
/** The sealing key for one workspace, or null when the deployment has no secret to derive it from. */
export function confirmKey(workspaceId:string,env:KeyEnvironment=process.env):Buffer|null{
 const base=env.RELAY_SECRET||env.CONTROL_KEY;
 if(!base)return null;
 return createHmac('sha256',base).update(`${PURPOSE}\0${workspaceId.trim().toLowerCase()}`).digest();
}

/** JSON with object keys sorted and undefined members dropped, so the same arguments hash the same. */
export function canonicalJson(value:unknown):string{
 if(Array.isArray(value))return `[${value.map(item=>item===undefined?'null':canonicalJson(item)).join(',')}]`;
 if(value&&typeof value==='object')return `{${Object.keys(value).sort().filter(key=>(value as Record<string,unknown>)[key]!==undefined).map(key=>`${JSON.stringify(key)}:${canonicalJson((value as Record<string,unknown>)[key])}`).join(',')}}`;
 return JSON.stringify(value)??'null';
}
const sha256=(text:string)=>createHash('sha256').update(text).digest('base64url');
/** Every argument except the token itself (and the workspace, which the binding carries on its own). */
export function argumentsHash(input:Record<string,unknown>){const rest={...input};delete rest.confirmToken;delete rest.workspace;return sha256(`args\0${canonicalJson(rest)}`)}
export function callerHash(caller:{actor:string;clientId:string|null;liveController:string|null}){return sha256(`caller\0${JSON.stringify([caller.actor,caller.clientId,caller.liveController])}`)}

export type ConfirmBinding={workspaceId:string;tool:string;caller:string;args:string};
/**
 * `d`: the newest Companion press the preview saw (ms on the relay's clock), null when none is on record.
 * `k`: whether the live service reported press times at all. `b`: the hash of the previewed command.
 */
type Sealed={v:1;j:string;w:string;t:string;c:string;a:string;r:number|null;d:number|null;k:boolean;b:string;i:number;e:number};
/** The relay body a call would send, minus the per-send fields (commandId, serviceRef, ifRevision), hashed canonically. */
export function commandHash(body:Record<string,unknown>){return sha256(`command\0${canonicalJson(body)}`)}
export type PreviewSeal={previewRevision:number|null;deckPressAt:number|null;pressDataKnown:boolean;command:string};
/** A token issued further in the future than this, by this server's clock, is refused. */
export const MAX_ISSUE_SKEW_MS=30_000;

export function issueConfirmToken(binding:ConfirmBinding,key:Buffer,now:number,seal:PreviewSeal){
 const expiresAt=now+CONFIRM_TTL_MS;
 const body:Sealed={v:1,j:randomBytes(16).toString('base64url'),w:binding.workspaceId,t:binding.tool,c:binding.caller,a:binding.args,r:seal.previewRevision,d:seal.deckPressAt,k:seal.pressDataKnown,b:seal.command,i:now,e:expiresAt};
 const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);cipher.setAAD(Buffer.from(PURPOSE));
 const sealed=Buffer.concat([cipher.update(JSON.stringify(body),'utf8'),cipher.final()]);
 return {token:[VERSION,iv.toString('base64url'),cipher.getAuthTag().toString('base64url'),sealed.toString('base64url')].join('.'),expiresAt};
}

export type ConfirmRefusal='unreadable'|'workspace'|'tool'|'caller'|'arguments'|'expired'|'future';
export type ConfirmCheck={ok:true;id:string;expiresAt:number;issuedAt:number;previewRevision:number|null;deckPressAt:number|null;pressDataKnown:boolean;command:string}|{ok:false;reason:ConfirmRefusal};
function open(token:string,key:Buffer):Sealed|null{
 const parts=token.split('.');
 if(parts.length!==4||parts[0]!==VERSION)return null;
 const [,iv,tag,body]=parts;
 try{
  const decipher=createDecipheriv('aes-256-gcm',key,Buffer.from(iv,'base64url'));decipher.setAAD(Buffer.from(PURPOSE));
  const ivBytes=Buffer.from(iv,'base64url'),tagBytes=Buffer.from(tag,'base64url');
  if(ivBytes.length!==12||tagBytes.length!==16)return null;
  decipher.setAuthTag(tagBytes);
  const value=JSON.parse(Buffer.concat([decipher.update(Buffer.from(body,'base64url')),decipher.final()]).toString('utf8')) as Partial<Sealed>;
  if(value.v!==1||typeof value.j!=='string'||typeof value.w!=='string'||typeof value.t!=='string'||typeof value.c!=='string'||typeof value.a!=='string'||!Number.isSafeInteger(value.e)||!Number.isSafeInteger(value.i)||(value.r!==null&&!Number.isSafeInteger(value.r))||(value.d!==null&&!Number.isSafeInteger(value.d))||typeof value.k!=='boolean'||typeof value.b!=='string')return null;
  return value as Sealed;
 }catch{return null}
}
/** Checks a token against this call. Order matters only for which sentence the caller reads. */
export function checkConfirmToken(token:string,key:Buffer,binding:ConfirmBinding,now:number):ConfirmCheck{
 const sealed=open(token,key);
 if(!sealed)return {ok:false,reason:'unreadable'};
 if(sealed.w!==binding.workspaceId)return {ok:false,reason:'workspace'};
 if(sealed.t!==binding.tool)return {ok:false,reason:'tool'};
 if(sealed.c!==binding.caller)return {ok:false,reason:'caller'};
 if(sealed.a!==binding.args)return {ok:false,reason:'arguments'};
 if(sealed.i>now+MAX_ISSUE_SKEW_MS)return {ok:false,reason:'future'};
 if(now>=sealed.e)return {ok:false,reason:'expired'};
 return {ok:true,id:sealed.j,expiresAt:sealed.e,issuedAt:sealed.i,previewRevision:sealed.r,deckPressAt:sealed.d,pressDataKnown:sealed.k,command:sealed.b};
}

/** What one spend records. `id` is the token's random id, hashed before it is stored; `commandId` the call's own, when it gave one. */
export type ConfirmSpend={id:string;workspaceId:string;tool:string;expiresAt:number;commandId:string|null};
/**
 * 'fresh': this call spent the token. 'retry': it was spent by a call with this same commandId, so
 * this one may go on to the relay, which replays a known commandId instead of pressing again.
 * 'spent': used already, refused.
 */
export type SpendOutcome='fresh'|'retry'|'spent';
export interface ConfirmStore{
 /** Throws ConfirmStoreUnavailable when it cannot tell. */
 spend(entry:ConfirmSpend,now:number):Promise<SpendOutcome>;
}
export const spentKey=(id:string)=>sha256(`spent\0${id}`);
// A spent row only has to outlive its token. An hour past expiry leaves room for clocks that
// disagree between serverless instances; the expiry check runs before the store is consulted.
const KEEP_AFTER_EXPIRY_MS=60*60_000;

export class MemoryConfirmStore implements ConfirmStore{
 readonly spent=new Map<string,{expires:number;commandId:string|null}>();
 async spend(entry:ConfirmSpend,now:number):Promise<SpendOutcome>{
  for(const [key,row] of this.spent)if(row.expires<now-KEEP_AFTER_EXPIRY_MS)this.spent.delete(key);
  const key=spentKey(entry.id),prior=this.spent.get(key);
  if(prior)return prior.commandId!==null&&prior.commandId===entry.commandId?'retry':'spent';
  this.spent.set(key,{expires:entry.expiresAt,commandId:entry.commandId});return 'fresh';
 }
}

type Queryable={query:(sql:string,params:unknown[])=>Promise<{rowCount:number|null;rows?:unknown[]}>};
/** message: 'missing_table', 'outdated_table' (the first version, without command_id), 'not_available' (the database answered and refused this server, e.g. no permission) or 'unreachable'. */
export class ConfirmStoreUnavailable extends Error{}
export class PgConfirmStore implements ConfirmStore{
 constructor(private readonly database:Queryable){}
 async spend(entry:ConfirmSpend,now:number):Promise<SpendOutcome>{
  const key=spentKey(entry.id);
  try{
   // One statement decides: the primary key admits one insert per token, whichever call gets there first.
   const inserted=await this.database.query('INSERT INTO mcp_confirm_spent(token_hash,workspace_id,tool,spent_at,expires,command_id) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT (token_hash) DO NOTHING',[key,entry.workspaceId,entry.tool,now,entry.expiresAt,entry.commandId]);
   if(inserted.rowCount===1){
    // Housekeeping only; a failure here never undoes the spend.
    try{await this.database.query('DELETE FROM mcp_confirm_spent WHERE expires<$1',[now-KEEP_AFTER_EXPIRY_MS])}catch{/* the next spend tries again */}
    return 'fresh';
   }
   if(entry.commandId===null)return 'spent';
   const prior=(await this.database.query('SELECT command_id FROM mcp_confirm_spent WHERE token_hash=$1',[key])).rows?.[0] as {command_id?:unknown}|undefined;
   return prior?.command_id===entry.commandId?'retry':'spent';
  }catch(error){
   const code=(error as {code?:unknown})?.code;
   // 42P01 undefined table: not set up. 42703 undefined column: the first version of the table.
   // Any other 42xxx or 28xxx: the database answered and refused this server (42501 is no permission).
   throw new ConfirmStoreUnavailable(code==='42P01'?'missing_table':code==='42703'?'outdated_table':typeof code==='string'&&/^(42|28)/.test(code)?'not_available':'unreachable');
  }
 }
}
