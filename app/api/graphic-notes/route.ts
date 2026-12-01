import {authorizeRequest} from '@/lib/access';
import {authoringRepository} from '@/lib/authoring';
import {AuthoringError,publicErrorDetails} from '@/lib/authoring-model';
import {parseGraphicNoteChange,PgGraphicNotesRepository} from '@/lib/graphic-notes';
import {json} from '@/lib/server';
import {baselineCatalogForWorkspace} from '@/lib/workspace-catalog';

export const runtime='nodejs';
const notes=()=>new PgGraphicNotesRepository();
const failed=(error:unknown)=>{
 if(error instanceof AuthoringError)return json({error:error.message,code:error.code,...publicErrorDetails(error.details)},error.status);
 console.error('Graphic notes operation failed');
 return json({error:'Notes are unavailable right now',code:'notes_unavailable'},503);
};

/* Notes are read and written by anyone who can run the Live page, as well as by authors: the
   person at the board is often the one who spots what needs changing. A paired device (the
   Companion deck) also holds control, but it has no way to write a note and is refused. */
export async function GET(request:Request){
 try{
  const actor=await authorizeRequest(request,'control');if(!actor)return json({error:'Unauthorized'},401);
  return json({notes:await notes().get()});
 }catch(error){return failed(error)}
}

export async function POST(request:Request){
 try{
  const actor=await authorizeRequest(request,'control');if(!actor)return json({error:'Unauthorized'},401);
  if(actor.id.startsWith('device:'))return json({error:'A paired device cannot write notes',code:'forbidden'},403);
  const reader=request.body?.getReader(),decoder=new TextDecoder();let raw='',bytes=0;
  if(reader)for(;;){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>16384){await reader.cancel();return json({error:'Request is too large',code:'request_too_large'},413)}raw+=decoder.decode(value,{stream:true})}
  raw+=decoder.decode();
  let body:unknown;try{body=JSON.parse(raw)}catch{throw new AuthoringError('invalid_json','Body must be valid JSON')}
  const change=parseGraphicNoteChange(body);
  // A note may always be cleared; a new one must name a graphic in this workspace.
  if(change.note){
   const workspace=(process.env.WORKSPACE_ID?.trim()||'crc').toLowerCase();
   const known=baselineCatalogForWorkspace(workspace).some(cue=>cue.id===change.graphicId)||(await authoringRepository().listDrafts()).some(draft=>draft.id===change.graphicId);
   if(!known)throw new AuthoringError('unknown_graphic','Graphic is not in this workspace',404);
  }
  return json({notes:await notes().set(change,actor.id,Date.now())});
 }catch(error){return failed(error)}
}
