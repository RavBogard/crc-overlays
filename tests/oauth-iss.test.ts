import assert from 'node:assert/strict';
import test from 'node:test';
import {accessStore,type AccessSessionMember} from '../lib/access';
import {authorizationMetadata,authorizeGet,authorizePost} from '../lib/oauth-http';
import {oauthStore} from '../lib/oauth-store';

// RFC 9207: every redirect back to the client names the issuer, exactly as the authorization-server
// metadata publishes it for the origin the request arrived on, and the metadata says so.
const WORKSPACES=[
 {id:'crc',primary:'https://overlays.centralreform.org',alternate:'https://crc-overlays.vercel.app'},
 {id:'temple-bnai-israel-kalamazoo',primary:'https://overlays.templebnaiisrael.com',alternate:'https://tbi-overlays.vercel.app'},
] as const;
const HANDLE=`crc_req_${'A'.repeat(43)}`;
const SESSION='B'.repeat(43);
const CLIENT_HASH=`0123456789abcdef${'0'.repeat(48)}`;
const REDIRECT='https://claude.ai/api/mcp/auth_callback';
const editor:AccessSessionMember={id:'member-editor',email:'editor@rehearsal.invalid',name:'Ellie Editor',role:'editor',enabled:true,authMethod:'google',authenticatedAt:0};
const ENV_NAMES=['PUBLIC_BASE_URL','PUBLIC_ALTERNATE_ORIGINS','WORKSPACE_ID'] as const;

async function inWorkspace(workspace:typeof WORKSPACES[number],run:()=>Promise<void>){
 const saved=Object.fromEntries(ENV_NAMES.map(name=>[name,process.env[name]]));
 process.env.PUBLIC_BASE_URL=workspace.primary;process.env.PUBLIC_ALTERNATE_ORIGINS=workspace.alternate;process.env.WORKSPACE_ID=workspace.id;
 try{await run()}finally{for(const name of ENV_NAMES){if(saved[name]===undefined)delete process.env[name];else process.env[name]=saved[name]}}
}
async function withStubs(origin:string,run:()=>Promise<void>,session:AccessSessionMember|null=editor){
 const pending={client_id_hash:CLIENT_HASH,redirect_uri:REDIRECT,code_challenge:'challenge',scope:'crc.authoring',resource:`${origin}/api/mcp`,state:'s1',client_name:'Claude'};
 const savedStore={...oauthStore},savedSession=accessStore.memberForSession;
 Object.assign(oauthStore,{rateLimit:async()=>true,getClient:async()=>({client_id_hash:CLIENT_HASH,redirect_uris:[REDIRECT],client_name:'Claude'}),createAuthorizationRequest:async()=>HANDLE,peekAuthorizationRequest:async()=>pending,consumeAuthorizationRequest:async()=>pending,issueAuthorizationCode:async()=>'crc_code_value'});
 accessStore.memberForSession=async()=>session;
 try{await run()}finally{Object.assign(oauthStore,savedStore);accessStore.memberForSession=savedSession}
}
const post=(origin:string,decision:string,headers:Record<string,string>={})=>new Request(`${origin}/oauth/authorize`,{method:'POST',headers:{Origin:origin,'Content-Type':'application/x-www-form-urlencoded',Cookie:`crc_access=${SESSION}`,...headers},body:new URLSearchParams({request:HANDLE,decision}).toString()});
// A valid start except for the response type, so authorize refuses it after verifying the redirect.
const badStart=(origin:string)=>new URLSearchParams({client_id:'crc_client_x',redirect_uri:REDIRECT,response_type:'token',scope:'crc.authoring',resource:`${origin}/api/mcp`,state:'s1',code_challenge_method:'S256',code_challenge:'A'.repeat(43)});
const location=(response:Response)=>new URL(response.headers.get('location')!);

for(const workspace of WORKSPACES)for(const origin of [workspace.primary,workspace.alternate]){
 test(`${workspace.id} at ${origin}: the metadata advertises iss and names this origin as issuer`,async()=>{
  await inWorkspace(workspace,async()=>{
   const metadata=authorizationMetadata(new Request(`${origin}/.well-known/oauth-authorization-server`));
   assert.equal(metadata.issuer,origin);
   assert.equal(metadata.authorization_response_iss_parameter_supported,true);
  });
 });
 test(`${workspace.id} at ${origin}: an approval redirect carries the code, the state and iss`,async()=>{
  await inWorkspace(workspace,()=>withStubs(origin,async()=>{
   const response=await authorizePost(post(origin,'approve'));
   assert.equal(response.status,303);
   const url=location(response);
   assert.equal(url.searchParams.get('code'),'crc_code_value');
   assert.equal(url.searchParams.get('state'),'s1');
   assert.equal(url.searchParams.get('iss'),authorizationMetadata(new Request(`${origin}/.well-known/oauth-authorization-server`)).issuer);
   assert.equal(url.searchParams.get('iss'),origin);
  }));
 });
 test(`${workspace.id} at ${origin}: a denial redirect carries iss`,async()=>{
  await inWorkspace(workspace,()=>withStubs(origin,async()=>{
   const url=location(await authorizePost(post(origin,'deny')));
   assert.equal(url.searchParams.get('error'),'access_denied');
   assert.equal(url.searchParams.get('iss'),origin);
  }));
 });
 test(`${workspace.id} at ${origin}: an error redirect from the start of authorize carries iss`,async()=>{
  await inWorkspace(workspace,()=>withStubs(origin,async()=>{
   const response=await authorizeGet(new Request(`${origin}/oauth/authorize?${badStart(origin)}`));
   assert.equal(response.status,303);
   const url=location(response);
   assert.equal(url.origin+url.pathname,REDIRECT);
   assert.equal(url.searchParams.get('error'),'unsupported_response_type');
   assert.equal(url.searchParams.get('state'),'s1');
   assert.equal(url.searchParams.get('iss'),origin);
  }));
 });
}

test('a forged Host or X-Forwarded-Host does not change the issuer on any redirect',async()=>{
 const workspace=WORKSPACES[0],forged='https://attacker.example';
 const forgedHeaders={Host:'attacker.example','X-Forwarded-Host':'attacker.example','X-Forwarded-Proto':'https'};
 await inWorkspace(workspace,async()=>{
  // A request whose URL itself names an unconfigured host (as a framework building request.url from
  // a forwarded host would) resolves to the primary origin, never to the forged one.
  const metadata=authorizationMetadata(new Request(`${forged}/.well-known/oauth-authorization-server`,{headers:forgedHeaders}));
  assert.equal(metadata.issuer,workspace.primary);
  await withStubs(workspace.primary,async()=>{
   const error=location(await authorizeGet(new Request(`${forged}/oauth/authorize?${badStart(workspace.primary)}`,{headers:forgedHeaders})));
   assert.equal(error.searchParams.get('iss'),workspace.primary);
   // The approve and deny posts pass the same-origin check against their own URL, so only the
   // forwarded headers are forged here; the issuer still follows the configured origin.
   // The pending request was stored on the primary origin, so the flow's issuer is the primary
   // even though this post arrived on the alternate.
   const approved=location(await authorizePost(post(workspace.alternate,'approve',forgedHeaders)));
   assert.equal(approved.searchParams.get('iss'),workspace.primary);
   const denied=location(await authorizePost(post(workspace.primary,'deny',forgedHeaders)));
   assert.equal(denied.searchParams.get('iss'),workspace.primary);
   // A post whose URL names an unconfigured host still names the primary, never the forged host.
   const forgedPost=location(await authorizePost(post(forged,'approve',forgedHeaders)));
   assert.equal(forgedPost.searchParams.get('iss'),workspace.primary);
  });
 });
});

for(const workspace of WORKSPACES)for(const [created,posted] of [[workspace.primary,workspace.alternate],[workspace.alternate,workspace.primary]] as const){
 test(`${workspace.id}: a flow started at ${created} names ${created} as iss when its consent post arrives at ${posted}`,async()=>{
  await inWorkspace(workspace,()=>withStubs(created,async()=>{
   const approved=location(await authorizePost(post(posted,'approve')));
   assert.equal(approved.searchParams.get('code'),'crc_code_value');
   assert.equal(approved.searchParams.get('iss'),created);
   const denied=location(await authorizePost(post(posted,'deny')));
   assert.equal(denied.searchParams.get('error'),'access_denied');
   assert.equal(denied.searchParams.get('iss'),created);
  }));
 });
}
