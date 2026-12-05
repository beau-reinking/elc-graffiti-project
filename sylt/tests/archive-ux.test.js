import test from 'node:test';
import assert from 'node:assert/strict';
import { indexedDB } from 'fake-indexeddb';
import { prepareSelection, allowMicrophoneChoices } from '../src/archive/interactions.js';

test('rapid independent draft edits preserve title and selection instead of overwriting each other',async()=>{
 const previous=Object.getOwnPropertyDescriptor(globalThis,'indexedDB');
 Object.defineProperty(globalThis,'indexedDB',{configurable:true,value:indexedDB});
 try {
  const store=await import('../src/archive/store.js?ux-concurrent-draft');
  const row={id:crypto.randomUUID(),actor:'did:example:ux',title:'Before',frames:1};await store.saveSession(row);
  await Promise.all([store.patchSession(row.actor,row.id,{title:'After'}),store.patchSession(row.actor,row.id,{selection:{start:1,end:2}})]);
  const saved=await store.session(row.actor,row.id);assert.equal(saved.title,'After');assert.deepEqual(saved.selection,{start:1,end:2});
  await store.removeSession(row.actor,row.id);
 } finally {if(previous)Object.defineProperty(globalThis,'indexedDB',previous);else delete globalThis.indexedDB;}
});
test('pre-cancelled microphone discovery never opens a microphone permission prompt',async()=>{
 const controller=new AbortController();controller.abort();let opened=0;
 const result=await allowMicrophoneChoices({getUserMedia:async()=>{opened++;return{getTracks:()=>[]};},enumerateDevices:async()=>[]},controller.signal);
 assert.equal(result,null);assert.equal(opened,0);
});
test('a synchronous abort inside clip preparation cannot miss cancellation',async context=>{
 context.mock.timers.enable({apis:['setTimeout']});
 try {
  const controller=new AbortController();
  const promise=prepareSelection(()=>{controller.abort();return new Promise(()=>{});},controller);
  // No deadline advance: cancellation must settle on its own.
  let settled=false;const checked=assert.rejects(promise,{name:'AbortError'}).then(()=>{settled=true;});
  for(let i=0;i<6;i++)await Promise.resolve();
  assert.equal(settled,true,'cancellation was missed until the timeout');await checked;
 }finally{context.mock.timers.reset();}
});
test('a late rejected clip operation after cancellation is consumed rather than unhandled',async()=>{
 let rejectWork;const controller=new AbortController();
 const pending=prepareSelection(()=>new Promise((_,reject)=>rejectWork=reject),controller);
 await Promise.resolve();assert.equal(typeof rejectWork,'function');controller.abort();await assert.rejects(pending,{name:'AbortError'});rejectWork(Error('Late decoder failure'));await Promise.resolve();
});

test('concurrent draft patches are serialized and preserve ownership even if changes contain IDs',async()=>{
 const previous=Object.getOwnPropertyDescriptor(globalThis,'indexedDB');
 Object.defineProperty(globalThis,'indexedDB',{configurable:true,value:indexedDB});
 try{
  const store=await import('../src/archive/store.js?ux-patch-owner');const actor='did:example:owner',id=crypto.randomUUID();
  await store.saveSession({id,actor,title:'Original',frames:8,revision:4});
  const updates=[];for(let i=0;i<30;i++){updates.push(store.patchSession(actor,id,{title:'Title '+i,id:'foreign',actor:'foreign'}));updates.push(store.patchSession(actor,id,{selection:{start:i,end:i+1}}));}
  await Promise.all(updates);const row=await store.session(actor,id);assert.equal(row.id,id);assert.equal(row.actor,actor);assert.equal(row.title,'Title 29');assert.deepEqual(row.selection,{start:29,end:30});assert.equal(row.revision,4);
  await assert.rejects(store.patchSession('foreign',id,{title:'Stolen'}),/another account/);assert.equal((await store.session(actor,id)).title,'Title 29');await store.removeSession(actor,id);
 }finally{if(previous)Object.defineProperty(globalThis,'indexedDB',previous);else delete globalThis.indexedDB;}
});
