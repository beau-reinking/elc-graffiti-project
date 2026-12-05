import test from 'node:test';
import assert from 'node:assert/strict';
import { ArchiveService } from '../src/archive/service.js';
import { wavHeader } from '../src/archive/wav.js';

function harness(){
  let row={id:crypto.randomUUID(),actor:'did:example:save-test',title:'',state:'draft',duration:2.00125,sampleRate:8000,frames:16010,createdAt:Date.now(),revision:1};
  const wav=new Blob([wavHeader(row.frames,8000),new Int16Array(row.frames)],{type:'audio/wav'});
  const files=new Map([['wav',wav]]),records=[],media=new Map();let encodes=0,current=true;
  const storage={
    patchSession:async(actor,id,patch)=>(row={...row,...patch}),requireSpace:async()=>{},
    file:async(actor,id,ext)=>{if(!files.has(ext))throw new DOMException('Missing','NotFoundError');return files.get(ext);},
    writeFile:async(actor,id,ext,data)=>{files.set(ext,data);},deleteFile:async(actor,id,ext)=>{files.delete(ext);},
  };
  const encoder={run:async(input,options)=>{encodes++;if(options.signal?.aborted)throw new DOMException('Cancelled','AbortError');return new Blob([new Uint8Array(2000)],{type:'audio/ogg'});},dispose(){}};
  const repo={actor:row.actor,list:async()=>records.slice(),post:async(type,value)=>{const record={actor:row.actor,url:'test:'+crypto.randomUUID(),value:{...value,type}};records.push(record);return record;},upload:async(blob)=>{const id=crypto.randomUUID();media.set(id,blob);return id;}};
  const service=new ArchiveService(repo,()=>current,{storage,encoder});
  const save=(options={})=>service.save(row,{title:'Practice QA',signal:new AbortController().signal,onProgress:()=>{},...options});
  return {service,storage,encoder,repo,files,records,media,save,get row(){return row;},get encodes(){return encodes;},switchAccount(){current=false;}};
}
test('saving commits compressed audio before removing WAV and counts one stable summary across retries',async()=>{
  const h=harness();await h.save();assert.equal(h.row.state,'archived');assert.equal(h.files.has('ogg'),true);assert.equal(h.files.has('wav'),false);assert.equal(h.records.length,1);
  await h.save();assert.equal(h.records.length,1);assert.equal(h.encodes,1);assert.equal(h.records[0].value.sessionId,h.row.id);
});
test('compression cancellation retains the WAV and selection for retry',async()=>{
  const h=harness(),controller=new AbortController();controller.abort();
  await assert.rejects(h.save({signal:controller.signal,selection:{start:0,end:1}}),{name:'AbortError'});
  assert.equal(h.files.has('wav'),true);assert.equal(h.row.state,'saving');assert.deepEqual(h.row.selection,{start:0,end:1});assert.equal(h.records.length,0);
  await h.save();assert.equal(h.row.state,'archived');
});
test('failed local commit retains the source rather than showing success',async()=>{
  const h=harness();const write=h.storage.writeFile;h.storage.writeFile=async(...args)=>{if(args[2]==='ogg')throw Error('disk full');return write(...args);};
  await assert.rejects(h.save(),/disk full/);assert.equal(h.files.has('wav'),true);assert.notEqual(h.row.state,'archived');assert.equal(h.records.length,0);
});
test('failed sync keeps an archived session with stable pending-sync identity',async()=>{
  const h=harness(),post=h.repo.post;h.repo.post=async()=>{throw Error('offline');};await h.save();
  assert.equal(h.row.state,'archived');assert.equal(h.row.syncPending,true);assert.equal(h.files.has('ogg'),true);const id=h.row.id;
  h.repo.post=post;await h.save();assert.equal(h.row.id,id);assert.equal(h.row.syncPending,false);assert.equal(h.records.length,1);
});
test('sharing failure never discards the archived session or prepared clip',async()=>{
  const h=harness();await h.save({selection:{start:0,end:1}});h.repo.upload=async()=>{throw Error('upload failed');};
  await assert.rejects(h.service.share(h.row,[h.repo.actor,'friend'],{name:'QA'}),/upload failed/);
  assert.equal(h.row.state,'archived');assert.equal(h.files.has('ogg'),true);assert.equal(h.files.has('clip.ogg'),true);assert.equal(h.records.filter(row=>row.value.type==='shared').length,0);
});
test('an account switch after encoding prevents committing or syncing another account’s result',async()=>{
  const h=harness();h.encoder.run=async()=>{h.switchAccount();return new Blob(['audio']);};await assert.rejects(h.save(),/Account changed/);
  assert.equal(h.files.has('wav'),true);assert.equal(h.files.has('ogg'),false);assert.equal(h.records.length,0);
});

test('private Save preserves valid selection for a new draft without encoding an optional clip',async()=>{
  const h=harness();await h.storage.patchSession(h.row.actor,h.row.id,{selection:{start:.5,end:1.5}});
  await h.save();assert.deepEqual(h.row.selection,{start:.5,end:1.5});assert.equal(h.files.has('clip.ogg'),false);assert.equal(h.encodes,1);
});
test('private Save preserves the latest archived editor interval even with a stale editor row',async()=>{
  const h=harness();await h.save();const stale=h.row;
  await h.storage.patchSession(h.row.actor,h.row.id,{editorDraftSelection:{start:.25,end:1.75}});
  await h.service.save(stale,{title:'Renamed',onProgress:()=>{}});
  assert.deepEqual(h.row.editorDraftSelection,{start:.25,end:1.75});assert.equal(h.encodes,1);
});

test('notes and favorites save locally, trigger metadata backups without re-encoding, and notes publish after the clip',async()=>{
  const h=harness();await h.save({notes:'First phrase',favorite:true,selection:{start:0,end:1}});
  const revision=h.row.revision,encodes=h.encodes;
  await h.save({notes:'Second phrase',favorite:false});
  assert.equal(h.row.revision,revision+1);assert.equal(h.encodes,encodes);
  assert.equal(h.row.notes,'Second phrase');assert.equal(h.row.favorite,false);
  const shared=await h.service.share(h.row,[h.repo.actor,'friend'],{name:'Player'});
  assert.equal(shared.value.caption,'Second phrase');assert.equal(shared.value.sessionDuration,h.row.duration);
  assert.equal(shared.value.duration,1);assert.equal(shared.value.favorite,undefined);
});

test('full-session listening uses the original WAV or Ogg without encoding a shareable clip',async()=>{
  const h=harness();await h.storage.patchSession(h.row.actor,h.row.id,{duration:120,frames:960000});
  assert.equal(await h.service.preview(h.row,0,120),h.files.get('wav'));assert.equal(h.encodes,0);
  await h.save();const encodes=h.encodes;
  assert.equal(await h.service.preview(h.row,0,120),h.files.get('ogg'));assert.equal(h.encodes,encodes);
  assert.equal(h.files.has('clip.ogg'),false);
});
test('publication rejects an overlong interval even if matching clip checkpoints are present',async()=>{
  const h=harness();await h.save({selection:{start:0,end:1}});
  await h.storage.patchSession(h.row.actor,h.row.id,{duration:120,selection:{start:0,end:70},clipSelection:'0:70'});
  await assert.rejects(h.service.share(h.row,[h.repo.actor,'friend'],{name:'QA'}),/selected clip/);
  assert.equal(h.media.size,0);assert.equal(h.records.filter(row=>row.value.type==='shared').length,0);
});
