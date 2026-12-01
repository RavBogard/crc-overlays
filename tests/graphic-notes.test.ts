import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {Pool} from 'pg';
import {MemoryGraphicNotesRepository,NOTE_MAX_LENGTH,parseGraphicNoteChange,PgGraphicNotesRepository} from '../lib/graphic-notes.ts';
import {applyFolderOperation,parseFolderOperation,PgLibraryFoldersRepository} from '../lib/library-folders.ts';

test('a note change keeps line breaks and Hebrew direction marks and refuses bad input',()=>{
 assert.deepEqual(parseGraphicNoteChange({graphicId:'draft_1',note:'  Fix line 2\r\nבְּ‏\u0007  '}),{graphicId:'draft_1',note:'Fix line 2\nבְּ‏'});
 assert.deepEqual(parseGraphicNoteChange({graphicId:'draft_1',note:'   '}),{graphicId:'draft_1',note:''});
 assert.throws(()=>parseGraphicNoteChange({graphicId:'../x',note:'a'}),{code:'invalid_input'});
 assert.throws(()=>parseGraphicNoteChange({graphicId:'draft_1',note:7}),{code:'invalid_input'});
 assert.throws(()=>parseGraphicNoteChange({graphicId:'draft_1',note:'a',extra:true}),{code:'invalid_input'});
 assert.throws(()=>parseGraphicNoteChange({graphicId:'draft_1',note:'x'.repeat(NOTE_MAX_LENGTH+1)}),{code:'invalid_input'});
});

test('an empty note removes the note, and other graphics keep theirs',async()=>{
 const store=new MemoryGraphicNotesRepository();
 await store.set({graphicId:'one',note:'Change the title'});
 assert.deepEqual(await store.set({graphicId:'two',note:'Check the spelling'}),{one:'Change the title',two:'Check the spelling'});
 assert.deepEqual(await store.set({graphicId:'one',note:''}),{two:'Check the spelling'});
});

test('PostgreSQL notes share the folder document without disturbing folders or their version',{skip:!process.env.TEST_DATABASE_URL},async()=>{
 const pool=new Pool({connectionString:process.env.TEST_DATABASE_URL}),client=await pool.connect();
 try{
  await client.query('BEGIN');
  await client.query(fs.readFileSync(new URL('../db/library-folders.sql',import.meta.url),'utf8'));
  await client.query("DELETE FROM workspace_library_folders WHERE workspace_id='notes-test'");
  const notes=new PgGraphicNotesRepository('notes-test',client),folders=new PgLibraryFoldersRepository('notes-test',client);
  assert.deepEqual(await notes.get(),{});
  // A note can be the first thing stored, and the folder tree then starts from it.
  assert.deepEqual(await notes.set({graphicId:'cue-a',note:'First'},'member-1',1),{'cue-a':'First'});
  const start=await folders.get();
  assert.deepEqual(start,{version:1,folders:[],assignments:{}});
  const created=await folders.put(applyFolderOperation(start,parseFolderOperation({operation:'create',expectedVersion:1,name:'Evening'}),new Set(['cue-a']),()=> 'f1'),1,'member-1',2);
  assert.equal(created.version,2);
  assert.deepEqual(await notes.get(),{'cue-a':'First'},'a folder change keeps the notes');
  await notes.set({graphicId:'cue-b',note:'Second'},'member-2',3);
  assert.deepEqual(await notes.set({graphicId:'cue-a',note:''},'member-2',4),{'cue-b':'Second'});
  assert.deepEqual(await folders.get(),{version:2,folders:[{id:'f1',name:'Evening'}],assignments:{}},'a note change neither drops folders nor bumps their version');
 }finally{await client.query('ROLLBACK');client.release();await pool.end()}
});
