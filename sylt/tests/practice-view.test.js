import test from 'node:test';
import assert from 'node:assert/strict';
import { sharingSource, sharingVersions, shareOperationId, sharedCopyValue, latestPractice } from '../src/practice-view.js';
const actor='owner';
const summary={actor,url:'summary',value:{type:'practice-session',sessionId:'s',title:'Old title',createdAt:2}};
const clip={actor,url:'friends-clip',value:{type:'shared',sessionId:'s',source:'summary',operationId:'archive-share:clip1:friends',media:'clip-media',mediaType:'audio/ogg',title:'Renamed clip',duration:1.5,createdAt:3}};
test('feed sharing uses selected clip media and duration while retaining session lineage',()=>{
  const source=sharingSource(clip,[summary,clip]);assert.equal(source,clip);
  const operation=shareOperationId(source,true,'random');assert.equal(operation,'archive-share:clip1:public');
  const value=sharedCopyValue(source,'public-media',{name:'Musician'},operation);
  assert.equal(source.value.media,'clip-media');assert.equal(value.duration,1.5);assert.equal(value.title,'Renamed clip');assert.equal(value.sessionId,'s');assert.equal(value.source,'summary');
  const publicClip={actor,url:'public',value:{...value,type:'public'}};
  const otherClip={...clip,url:'other',value:{...clip.value,operationId:'archive-share:clip2:friends'}};
  assert.deepEqual(sharingVersions(source,[clip,publicClip,otherClip],actor),[clip,publicClip]);
});
test('legacy sharing still resolves the private original and its versions',()=>{
  const original={actor,url:'original',value:{type:'practice',media:'full',duration:42}};
  const post={actor,url:'post',value:{type:'shared',source:'original'}};
  assert.equal(sharingSource(post,[original,post]),original);
  assert.deepEqual(sharingVersions(original,[original,post],actor),[post]);
  assert.equal(sharedCopyValue(original,'copy',{name:'Player'},'op').source,'original');
});
test('latest practice includes archived sessions, committed local names, and removal markers',()=>{
  const legacy={actor,url:'old',value:{type:'practice',title:'Upload',createdAt:1}};
  assert.equal(latestPractice([summary,legacy],[{id:'s',title:'Local rename'}],actor).value.title,'Local rename');
  assert.equal(latestPractice([summary,legacy,{actor,value:{type:'session-removal',sessionId:'s'}}],[],actor),legacy);
  assert.equal(latestPractice([summary],[],'someone else'),undefined);
});

test('the feed publisher copies archive clip media to public once and preserves its operation identity',async()=>{
  const {readFileSync}=await import('node:fs');const vm=await import('node:vm');
  const fn=readFileSync(new URL('../src/main.js',import.meta.url),'utf8').split('\n').find(line=>line.startsWith('async function publish('));
  const rows=[summary,clip],uploads=[],posts=[];let reads=0,copies=0;
  const repo={media:async url=>{assert.equal(url,'clip-media');reads++;return new Blob(['selected audio']);},
    upload:async(blob,audience)=>{assert.equal(audience,null);uploads.push(blob);return 'public-copy';},list:async()=>rows,
    post:async(type,value,audience)=>{assert.equal(type,'public');assert.equal(audience,null);const row={actor,url:'new-public',value:{...value,type}};posts.push(row);return row;}};
  const context={state:{demo:false,objects:rows,repo},me:()=>actor,friends:()=>['friend'],publishing:new Map(),crypto,
    sharingVersions,shareOperationId,sharedCopyValue,document:{querySelector:()=>({textContent:''})},
    overlays:{querySelector:()=>null},e:String,errorText:e=>e.message,toast(){},ownProfile:()=>({name:'Player'}),
    render(){},openSharing(){},copy:async()=>{copies++;},linkTo:()=> 'public-link'};
  vm.createContext(context);vm.runInContext(fn+'\nthis.run=publish;',context);
  await context.run(clip,true,{});await context.run(clip,true,{});
  assert.equal(reads,1);assert.equal(uploads.length,1);assert.equal(posts.length,1);assert.equal(copies,2);
  assert.equal(posts[0].value.source,'summary');assert.equal(posts[0].value.sessionId,'s');
  assert.equal(posts[0].value.duration,1.5);assert.equal(posts[0].value.operationId,'archive-share:clip1:public');
});
