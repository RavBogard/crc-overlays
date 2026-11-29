import {McpServer,createMcpHandler,type AuthInfo} from '@modelcontextprotocol/server';
import {z} from 'zod/v4';
import {AUTHORING_SCOPE,LIVE_SCOPE,canonicalOrigin,type ResourceScope} from './oauth-core';
import {getPublicWorkspace} from './workspace';
import {MAX_MCP_BODY} from './mcp-http';
import {registerAssetsTools} from './mcp/assets';
import {registerAuthoringTools} from './mcp/authoring';
import {registerBrandingTools} from './mcp/branding';
import {registerCatalogTools} from './mcp/catalog';
import {registerDeckTools} from './mcp/deck';
import {registerImportsTools} from './mcp/imports';
import {registerLayoutsTools} from './mcp/layouts';
import {registerLiveTools,type LiveOperation} from './mcp/live';
import {registerReviewTools} from './mcp/review';
import {registerServicesTools} from './mcp/services';
import type {McpIdentity,RegisterArea,RegisterTool} from './mcp/shared';

export type AuthoringOperation=(operation:string,input:unknown,actor:string)=>Promise<unknown>;
export type {McpIdentity} from './mcp/shared';
export type {LiveOperation} from './mcp/live';

/**
 * A tool group and the scope every tool in it needs: an area declares its scope once, here.
 * `operation:'live'` sends its calls to the live operation (V3) instead of the authoring one.
 */
export type ScopedArea={register:RegisterArea;scope:ResourceScope;operation?:'live'};
const AREAS:ScopedArea[]=[{register:registerCatalogTools,scope:AUTHORING_SCOPE},{register:registerAuthoringTools,scope:AUTHORING_SCOPE},{register:registerServicesTools,scope:AUTHORING_SCOPE},{register:registerLiveTools,scope:LIVE_SCOPE,operation:'live'},{register:registerLayoutsTools,scope:AUTHORING_SCOPE},{register:registerAssetsTools,scope:AUTHORING_SCOPE},{register:registerBrandingTools,scope:AUTHORING_SCOPE},{register:registerDeckTools,scope:AUTHORING_SCOPE},{register:registerReviewTools,scope:AUTHORING_SCOPE},{register:registerImportsTools,scope:AUTHORING_SCOPE}];
// Saying which congregation this is needs no grant beyond reaching the server at all.
const ANY_SCOPE_TOOLS=new Set(['get_workspace']);
const SCOPE_NAMES:Record<ResourceScope,string>={[AUTHORING_SCOPE]:'authoring',[LIVE_SCOPE]:'live control'};
// Every tool is listed whatever the token holds, so an agent can see what a wider grant would add;
// a call without the scope is refused in words before anything runs.
function scopeRefusal(tool:string,scope:ResourceScope,identity:McpIdentity){return {isError:true,content:[{type:'text' as const,text:`This ${identity.shortName} connection wasn’t granted ${SCOPE_NAMES[scope]}, so ${tool} can’t run. Nothing was changed. To use it, reconnect the ${identity.shortName} connector and allow ${SCOPE_NAMES[scope]} when you approve. (insufficient_scope: needs ${scope})`}]}}
export function workspaceIdentity(env:Parameters<typeof getPublicWorkspace>[0]=process.env):McpIdentity{const workspace=getPublicWorkspace(env);return {workspaceId:workspace.id,shortName:workspace.shortName,organizationName:workspace.organizationName,host:new URL(canonicalOrigin()).host}}
// The house rules an agent otherwise has no way to learn. Sent once, at initialize.
function instructions(identity:McpIdentity){return [
 `This connection serves ${identity.organizationName} (${identity.shortName}, workspace '${identity.workspaceId}', ${identity.host}) and no other congregation. Every change takes workspace:'${identity.workspaceId}'; a call naming another congregation is refused, so use that congregation's own connector.`,
 'Make a graphic: search_sources with includeBlocks:true, then create_draft with those block ids (or content mode custom for free text such as an announcement; compose_custom_draft fills a named form). templateCueId is optional: each layout defaults to its look. Then ship_draft with the draftId and expectedVersion: it previews, fit-checks in a browser on the server (you get the frame), records the review and publishes, or stops with the reason and publishes nothing. The single steps (preview_draft, fit_check_draft, review_draft, publish_draft) remain for a person who wants to look before publishing. Every agent publication is listed with its frame on Recent publications, where it can be rolled back.',
 'Layouts: bottom is a lower third, left and right are panels, and corner is a small bottom-right card for a line or two that takes a bottom template. Text that would need more than two lower thirds becomes a left panel sequence instead. A congregation can add its own card layouts: list_layouts, then create_layout (copy corner), preview_layout and publish_layout; once published, create_draft takes its id as layout.',
 'House defaults (get_authoring_defaults) fill in typography, row order, translation and arrangement on create_draft and on shared-library copies (customize_shared_batch copies many at once); pass applyDefaults:false to skip them. Congregations add their own readings as sources too: add_local_source once with book and page, then find them with search_sources.',
 'To show a long prayer in parts, use create_source_draft_set from its source; do not use split_draft_into_set for that.',
 `Only the live tools (get_live_state, show_graphic, take_out, animate_out, clear_now, next_panel, previous_panel, set_scan_card, set_resting_logo) touch the output, and only with live control granted. They take target:'live'. While a Companion deck has pressed a button recently they are refused: the person at the deck has the output; ask them, or pass override:true with a reason. Nothing else on this connection puts anything on screen.`,
 'Two steps for clear_now, and for any live call with override:true: the first call changes nothing and returns a preview (what is on screen now, what the call would do, and for an override when the deck last pressed) and a confirmToken. Show the person; call again with exactly the same arguments plus confirmToken only after they say yes. The token works once, for this connection and that call, for a few minutes. If they say no, do nothing.',
].join('\n')}
// Every change names its congregation, so a call meant for the other connector is refused here
// rather than landing in the wrong database; a read may name it too, and is checked when it does. The web needs no equivalent: a browser is on one host.
function workspaceField(identity:McpIdentity){return z.string({error:`Name the congregation: pass workspace:'${identity.workspaceId}' (${identity.shortName}). Call get_workspace to confirm which one this connection serves.`}).min(1).max(80).describe(`Which congregation this call is for. This connection serves '${identity.workspaceId}' (${identity.shortName}) only.`)}
function namesWorkspace(value:unknown,identity:McpIdentity){return typeof value==='string'&&[identity.workspaceId,identity.shortName.toLowerCase()].includes(value.trim().toLowerCase())}
function workspaceRefusal(value:unknown,identity:McpIdentity){return {isError:true,content:[{type:'text' as const,text:`This connection serves ${identity.shortName} (workspace '${identity.workspaceId}' at ${identity.host}), not '${String(value)}'. Nothing was changed. Use the connector for '${String(value)}', or pass workspace:'${identity.workspaceId}' if you meant ${identity.shortName}.`}]}}

function actor(authInfo:AuthInfo|undefined){const stored=authInfo?.extra?.actor;return typeof stored==='string'?stored:`mcp:${authInfo?.clientId??'unknown'}`}
// Reads return the full record. Every other result drops what an agent never acts on - embedded
// source snapshots, animation tracks and per-block pin hashes - which made one publish ~25 KB.
// Ids, versions, cue hashes, texts, content rows, validation and review receipts stay.
const FULL_RECORD_OPERATIONS=new Set(['get_draft','get_source','search_sources','list_drafts','list_archived_drafts','list_templates','list_revisions','get_service_history','list_wording_changes',
 // G3 - each item's blockSha256 list is the receipt the caller checks, not a pin map to fold away.
 'import_local_sources']);
const OMITTED_RESULT_KEYS=new Set(['sourceSnapshots','animations','openingWords']);
function compactResult(value:unknown):unknown{
 if(Array.isArray(value))return value.map(compactResult);
 if(!value||typeof value!=='object')return value;
 const output:Record<string,unknown>={};
 for(const [key,item] of Object.entries(value as Record<string,unknown>)){
  if(OMITTED_RESULT_KEYS.has(key))continue;
  if(key==='blockSha256'&&item&&typeof item==='object'){output.pinnedBlockCount=Object.keys(item).length;continue}
  if(key==='draftSetManifest'&&item&&typeof item==='object'){const manifest=item as {version?:unknown;selections?:unknown};output[key]={version:manifest.version,selectionCount:Array.isArray(manifest.selections)?manifest.selections.length:0};continue}
  output[key]=compactResult(item);
 }
 // publish_draft returns the published cue twice, inside the revision and beside it.
 const revision=output.revision as {cue?:unknown}|undefined;
 if(output.cue&&revision?.cue&&JSON.stringify(output.cue)===JSON.stringify(revision.cue))output.cue='same as revision.cue';
 return output;
}
// L3 - preview_layout returns one frame per sample: each leaves as an MCP image, in sample order, and
// the sample keeps its size and its frame number in place of the base64.
type Frame={mimeType:'image/jpeg'|'image/png';dataBase64:string};
function layoutFrames(operation:string,output:unknown):{output:unknown;images:Frame[]}{
 const images:Frame[]=[],samples=(output as {samples?:unknown}|null)?.samples;
 if(operation!=='preview_layout'||!Array.isArray(samples))return {output,images};
 return {images,output:{...(output as Record<string,unknown>),samples:samples.map(item=>{const image=(item as {previewImage?:{mimeType?:unknown;dataBase64?:unknown;width?:unknown;height?:unknown}|null}|null)?.previewImage;if(!image||typeof image.dataBase64!=='string'||(image.mimeType!=='image/jpeg'&&image.mimeType!=='image/png'))return item;images.push({mimeType:image.mimeType,dataBase64:image.dataBase64});return {...(item as Record<string,unknown>),previewImage:{mimeType:image.mimeType,width:image.width,height:image.height,frame:images.length}}})}};
}
// Every server-browser tool may carry a frame; it leaves JSON as an MCP image, never base64 text.
function result(operation:string,value:unknown,identity:McpIdentity){let output=value,previewImage:undefined|{mimeType:'image/jpeg'|'image/png';dataBase64:string;width:number;height:number};if(operation==='preview_draft'&&value&&typeof value==='object'&&typeof (value as {previewPath?:unknown}).previewPath==='string')output={...(value as Record<string,unknown>),previewUrl:new URL((value as {previewPath:string}).previewPath,canonicalOrigin()).toString()};if((operation==='fit_check_draft'||operation==='preview_content'||operation==='ship_draft')&&output&&typeof output==='object'){const record=output as Record<string,unknown>,candidate=record.previewImage;if(candidate&&typeof candidate==='object'&&typeof (candidate as {dataBase64?:unknown}).dataBase64==='string'&&((candidate as {mimeType?:unknown}).mimeType==='image/jpeg'||(candidate as {mimeType?:unknown}).mimeType==='image/png')){const image=candidate as {mimeType:'image/jpeg'|'image/png';dataBase64:string;width:number;height:number};previewImage=image;output={...record,previewImage:{mimeType:image.mimeType,width:image.width,height:image.height}}}}const frames=layoutFrames(operation,output);output=frames.output;/* L4: preview_branding returns one frame per graphic drawn; each leaves as its own image, in order. */const brandingFrames:NonNullable<typeof previewImage>[]=[];if(operation==='preview_branding'&&output&&typeof output==='object'&&Array.isArray((output as {previews?:unknown}).previews)){const record=output as Record<string,unknown>;output={...record,previews:(record.previews as Record<string,unknown>[]).map(item=>{const image=item?.previewImage as {mimeType?:unknown;dataBase64?:unknown;width:number;height:number}|null|undefined;if(!image||typeof image.dataBase64!=='string'||(image.mimeType!=='image/jpeg'&&image.mimeType!=='image/png'))return item;brandingFrames.push(image as NonNullable<typeof previewImage>);return {...item,previewImage:{mimeType:image.mimeType,width:image.width,height:image.height,frame:brandingFrames.length}}})}}if(!FULL_RECORD_OPERATIONS.has(operation)&&output&&typeof output==='object'&&!Array.isArray(output)){const compact=compactResult(output) as Record<string,unknown>;if(JSON.stringify(compact).length<JSON.stringify(output).length)output={...compact,compacted:{omitted:[...OMITTED_RESULT_KEYS,'blockSha256'],fullRecord:'get_draft'}}}if(operation==='get_workspace'){const workspace=(value as {workspace?:{rehearsal?:unknown;label?:unknown}}|undefined)?.workspace;output={organizationName:identity.organizationName,rehearsal:workspace?.rehearsal===true,rehearsalLabel:typeof workspace?.label==='string'?workspace.label:null}}const echo={workspaceId:identity.workspaceId,shortName:identity.shortName,host:identity.host};output=output&&typeof output==='object'&&!Array.isArray(output)?{...echo,...output}:{...echo,result:output};return {content:[{type:'text' as const,text:JSON.stringify(output)},...(previewImage?[{type:'image' as const,data:previewImage.dataBase64,mimeType:previewImage.mimeType}]:[]),...frames.images.map(image=>({type:'image' as const,data:image.dataBase64,mimeType:image.mimeType})),...brandingFrames.map(frame=>({type:'image' as const,data:frame.dataBase64,mimeType:frame.mimeType}))]}}
function ensureCoverage(input:Record<string,unknown>){const patch=input.patch as Record<string,unknown>|undefined;const candidate=(patch?.content??input.content) as {mode?:string;hebrewGroups?:{sourceId:string;blockIds:string[]}[];transliterationGroups?:{sourceId:string;blockIds:string[]}[]}|undefined;if(candidate?.mode!=='bilingual')return;const sequence=(groups:typeof candidate.hebrewGroups)=>groups?.flatMap(group=>group.blockIds.map(blockId=>`${group.sourceId}\0${blockId}`));if(JSON.stringify(sequence(candidate.hebrewGroups))!==JSON.stringify(sequence(candidate.transliterationGroups)))throw Error('Hebrew and transliteration must use the same ordered source blocks')}

// A server built without a live operation (tests that only list tools) answers live calls in words.
/**
 * 2026-07-28 cache hints. The tool list differs per deployment (its congregation) and changes when a
 * layout is published, because create_draft and friends list the layout ids, so it is never shared
 * across authorization contexts: `private`. Layouts are published rarely, by hand, and the server
 * itself re-reads them at most every 30 s (REGISTRY_REFRESH_MS); five minutes keeps a client that
 * honours the hint within a few minutes of a new layout without re-listing 133 tools on every turn.
 * The server validates every call against the fresh list, so a client holding an older list (Claude
 * may keep one for hours whatever this says) is refused nothing it should be allowed.
 */
export const TOOLS_LIST_CACHE_HINT={ttlMs:5*60_000,cacheScope:'private'} as const;
const NO_LIVE_OPERATION:LiveOperation=async()=>({ok:false,refused:'Live control is not available on this server. Nothing was sent.'});
// listChanged is false, never the SDK's default true: nothing here ever calls the handler's notify, each
// request builds a fresh server on a serverless function, and a subscriptions/listen stream would be
// held to the 60 s limit and reopened forever. With nothing to honour, a listen is acknowledged and
// closed at once.
/** `extraAreas` exists for tests: a fixture area proves the gate before a real live tool is registered. */
export function createAuthoringMcpHandler(authoringOperation:AuthoringOperation,identify:()=>McpIdentity=workspaceIdentity,extraAreas:ScopedArea[]=[],liveOperation:LiveOperation=NO_LIVE_OPERATION){
 return createMcpHandler(({authInfo})=>{
  const identity=identify(),granted=new Set(authInfo?.scopes??[]);
  const server=new McpServer({name:`${identity.shortName} Overlay Authoring`,version:'1.0.0'},{instructions:instructions(identity),capabilities:{tools:{listChanged:false}},cacheHints:{'tools/list':TOOLS_LIST_CACHE_HINT}});
  const registerFor=({scope,operation}:ScopedArea):RegisterTool=>(name:string,description:string,inputSchema:z.ZodObject,annotations)=>{
   const writes=annotations.readOnlyHint===false,schema=inputSchema.extend({workspace:writes?workspaceField(identity):workspaceField(identity).optional()});
   const {title,...hints}=annotations;
   server.registerTool(name,{title,description,inputSchema:schema.shape,annotations:hints},async (input:Record<string,unknown>)=>{
    if(!ANY_SCOPE_TOOLS.has(name)&&!granted.has(scope))return scopeRefusal(name,scope,identity);
    if((writes||input.workspace!==undefined)&&!namesWorkspace(input.workspace,identity))return workspaceRefusal(input.workspace,identity);
    const {workspace:named,...parsed}=schema.parse(input) as Record<string,unknown>;void named;ensureCoverage(parsed);
    if(operation!=='live')return result(name,await authoringOperation(name,parsed,actor(authInfo)),identity);
    // A live refusal is an ordinary answer ({ok:false, refused}) marked as an error, so the agent reads the sentence.
    const value=await liveOperation(name,parsed,{actor:actor(authInfo),clientId:authInfo?.clientId??null,extra:authInfo?.extra,identity});
    const shaped=result(name,value,identity);
    return (value as {ok?:unknown}|null)?.ok===false?{...shaped,isError:true}:shaped;
   });
  };
  for(const area of [...AREAS,...extraAreas])area.register(registerFor(area),identity);
  return server;
 },{responseMode:'json',maxRequestBodySize:MAX_MCP_BODY});
}
