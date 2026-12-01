import {AuthoringError} from './authoring-model';

/* Working notes on a graphic ("change the second line before Purim"), keyed by cue ID. They are
   reminders for the people running and editing graphics, never part of what is drawn, so they
   sit beside the folder tree in the same per-workspace document rather than in a draft or a
   publication. Each note is written on its own key, so two people noting different graphics
   never conflict, and a note save never bumps the folder version. */

export type GraphicNotes=Record<string,string>;
export type GraphicNoteChange={graphicId:string;note:string};

export const NOTE_MAX_LENGTH=2000;
const invalid=(message:string)=>new AuthoringError('invalid_input',message);

export function parseGraphicNoteChange(body:unknown):GraphicNoteChange{
 if(!body||typeof body!=='object'||Array.isArray(body))throw invalid('Body must be an object');
 const input=body as Record<string,unknown>;
 const extra=Object.keys(input).filter(key=>key!=='graphicId'&&key!=='note');
 if(extra.length)throw invalid(`Body contains unsupported fields: ${extra.join(', ')}`);
 const graphicId=input.graphicId;
 if(typeof graphicId!=='string'||!graphicId||graphicId.length>200||!/^[A-Za-z0-9_:-]+$/.test(graphicId))throw invalid('graphicId must be a valid ID');
 if(typeof input.note!=='string')throw invalid('note must be text');
 // Line breaks and tabs are kept; other control characters are not. Direction marks stay, for Hebrew.
 const note=input.note.replace(/\r\n?/g,'\n').replace(/\p{Cc}/gu,character=>character==='\n'||character==='\t'?character:'').trim();
 if(note.length>NOTE_MAX_LENGTH)throw invalid(`A note can be at most ${NOTE_MAX_LENGTH} characters`);
 return {graphicId,note};
}

export interface GraphicNotesRepository{
 get():Promise<GraphicNotes>;
 /** An empty note removes the graphic's note. Returns every note after the change. */
 set(change:GraphicNoteChange,actor:string,now:number):Promise<GraphicNotes>;
}

export class MemoryGraphicNotesRepository implements GraphicNotesRepository{
 private notes:GraphicNotes={};
 async get(){return {...this.notes}}
 async set({graphicId,note}:GraphicNoteChange){
  if(note)this.notes[graphicId]=note;else delete this.notes[graphicId];
  return {...this.notes};
 }
}

type Queryable={query(text:string,values?:unknown[]):Promise<{rows:unknown[]}>};
const missingTable=(error:unknown)=>(error as {code?:unknown})?.code==='42P01';
const notesOf=(row:unknown):GraphicNotes=>{
 const notes=(row as {notes?:unknown}|undefined)?.notes;
 return notes&&typeof notes==='object'&&!Array.isArray(notes)?Object.fromEntries(Object.entries(notes).filter((entry):entry is [string,string]=>typeof entry[1]==='string')):{};
};

export class PgGraphicNotesRepository implements GraphicNotesRepository{
 constructor(private workspaceId=(process.env.WORKSPACE_ID?.trim()||'crc').toLowerCase(),private database?:Queryable){}
 private async db():Promise<Queryable>{return this.database??(await import('./database')).db}
 async get(){
  try{return notesOf((await (await this.db()).query("SELECT document->'notes' AS notes FROM workspace_library_folders WHERE workspace_id=$1",[this.workspaceId])).rows[0])}
  catch(error){if(missingTable(error))return {};throw error}
 }
 async set({graphicId,note}:GraphicNoteChange,actor:string,now:number){
  try{
   const db=await this.db();
   const result=note
    ?await db.query(`INSERT INTO workspace_library_folders(workspace_id,document,version,created_at,updated_at,created_by,updated_by)
      VALUES($1,jsonb_build_object('folders','[]'::jsonb,'assignments','{}'::jsonb,'notes',jsonb_build_object($2::text,$3::text)),1,$4,$4,$5,$5)
      ON CONFLICT(workspace_id) DO UPDATE SET document=jsonb_set(workspace_library_folders.document,'{notes}',COALESCE(workspace_library_folders.document->'notes','{}'::jsonb)||jsonb_build_object($2::text,$3::text)),updated_at=$4,updated_by=$5
      RETURNING document->'notes' AS notes`,[this.workspaceId,graphicId,note,now,actor])
    :await db.query("UPDATE workspace_library_folders SET document=document #- ARRAY['notes',$2::text],updated_at=$3,updated_by=$4 WHERE workspace_id=$1 RETURNING document->'notes' AS notes",[this.workspaceId,graphicId,now,actor]);
   return notesOf(result.rows[0]);
  }catch(error){
   if(missingTable(error))throw new AuthoringError('notes_unavailable','Note storage is not available yet (db/library-folders.sql). Nothing was changed.',503);
   throw error;
  }
 }
}
