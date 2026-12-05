import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtemp} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {GraffitiRepository} from '../src/repository.js';
const require=createRequire(import.meta.url);
const {GraffitiLocal}=require('@graffiti-garden/implementation-local');
test('private recording, friend snapshot, public copy and deletion enforce access independently',async()=>{
 const folder=await mkdtemp(path.join(os.tmpdir(),'encore-test-'));
 const api=new GraffitiLocal({pouchDBOptions:{name:path.join(folder,'records')}});
 const alice=new GraffitiRepository({actor:'did:example:alice'},api),bob=new GraffitiRepository({actor:'did:example:bob'},api),stranger=new GraffitiRepository({actor:'did:example:stranger'},api);
 const blob=new Blob(['sample audio bytes'],{type:'audio/wav'});
 const privateMedia=await alice.upload(blob);
 const entry=await alice.post('practice',{media:privateMedia,title:'Private practice',mediaType:'audio/wav',duration:1});
 assert.deepEqual(entry.allowed,['did:example:alice']);
 await assert.rejects(()=>bob.get(entry.url));
 await assert.rejects(()=>bob.media(privateMedia));
 assert.equal((await bob.list()).some(o=>o.url===entry.url),false);
 assert.equal(await (await alice.media(privateMedia)).text(),'sample audio bytes');
 const sharedMedia=await alice.upload(blob,['did:example:alice','did:example:bob']);
 const shared=await alice.post('shared',{media:sharedMedia,title:'Shared practice',mediaType:'audio/wav',duration:1,source:entry.url,audience:['did:example:alice','did:example:bob']},['did:example:alice','did:example:bob']);
 assert.equal((await bob.get(shared.url)).actor,'did:example:alice');
 assert.equal((await bob.media(sharedMedia)).type,'audio/wav');
 await assert.rejects(()=>stranger.get(shared.url));
 await assert.rejects(()=>stranger.media(sharedMedia));
 await assert.rejects(()=>bob.remove(shared.url));
 const publicMedia=await alice.upload(blob,null);
 const publicPost=await alice.post('public',{media:publicMedia,title:'Public take',mediaType:'audio/wav',duration:1},null);
 assert.equal((await api.get(publicPost.url,{})).value.title,'Public take');
 assert.equal((await api.getMedia(publicMedia,{})).data.size,blob.size);
 await assert.rejects(()=>api.get(entry.url,{}));
 await assert.rejects(()=>api.getMedia(privateMedia,{}));
 const comment=await bob.post('comment',{post:shared.url,text:'Keep going!'},['did:example:alice','did:example:bob']);
 await assert.rejects(()=>api.get(comment.url,{}));
 const like=await bob.post('like',{post:shared.url},['did:example:bob','did:example:alice']);
 assert.equal((await alice.get(like.url)).value.post,shared.url);
 assert.equal((await bob.get(like.url)).actor,'did:example:bob');
 await assert.rejects(()=>stranger.get(like.url));
 await assert.rejects(()=>api.get(like.url,{}));

 await alice.remove(publicPost.url);await alice.removeMedia(publicMedia);
 await assert.rejects(()=>api.get(publicPost.url,{}));await assert.rejects(()=>api.getMedia(publicMedia,{}));
 assert.equal((await alice.get(entry.url)).url,entry.url);
});

test('archive session summaries and clip lineage stay owner-only', async () => {
 const folder=await mkdtemp(path.join(os.tmpdir(),'thistake-archive-access-'));
 const api=new GraffitiLocal({pouchDBOptions:{name:path.join(folder,'records')}});
 const alice=new GraffitiRepository({actor:'did:example:alice'},api);
 const bob=new GraffitiRepository({actor:'did:example:bob'},api);
 const session=await alice.post('practice-session',{
  sessionId:'test-session',operationId:'session:test-session',title:'Long private session',duration:3600,audioActivitySeconds:3000,
 });
 const clip=await alice.post('practice-clip',{
  sessionId:'test-session',source:session.url,media:'private:clip',duration:60,start:1500,end:1560,
 });
 const marker=await alice.post('session-removal',{sessionId:'test-session',operationId:'remove-session:test-session'});
 for(const object of [session,clip,marker]){
  assert.deepEqual(object.allowed,['did:example:alice']);
  await assert.rejects(()=>bob.get(object.url));
  await assert.rejects(()=>api.get(object.url,{}));
 }
 assert.equal((await alice.list()).filter(object=>object.value.sessionId==='test-session').length,3);
});
