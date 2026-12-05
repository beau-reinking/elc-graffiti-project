import test from 'node:test';
import assert from 'node:assert/strict';
import { indexedDB as memoryDB } from 'fake-indexeddb';

test('a blocked archive database reports the problem and can retry without reloading',async()=>{
  const previous=Object.getOwnPropertyDescriptor(globalThis,'indexedDB');let request;
  Object.defineProperty(globalThis,'indexedDB',{configurable:true,writable:true,value:{open(){request={};queueMicrotask(()=>request.onblocked());return request;}}});
  try{
    const store=await import('../src/archive/store.js?blocked-test');
    await assert.rejects(store.sessions('test'),/Another ThisTake tab/);
    globalThis.indexedDB=memoryDB;
    assert.deepEqual(await store.sessions('test'),[]);
  }finally{if(previous)Object.defineProperty(globalThis,'indexedDB',previous);else delete globalThis.indexedDB;}
});

test('a stalled database open times out and closes a connection that arrives after cancellation',async context=>{
  const previous=Object.getOwnPropertyDescriptor(globalThis,'indexedDB');let request,closed=false;
  Object.defineProperty(globalThis,'indexedDB',{configurable:true,writable:true,value:{open(){request={};return request;}}});
  context.mock.timers.enable({apis:['setTimeout']});
  try{
    const store=await import('../src/archive/store.js?timeout-test');
    const pending=store.sessions('test'),rejection=assert.rejects(pending,/storage did not respond/);
    context.mock.timers.tick(10000);await rejection;
    request.result={close(){closed=true;}};request.onsuccess();assert.equal(closed,true);
  }finally{context.mock.timers.reset();if(previous)Object.defineProperty(globalThis,'indexedDB',previous);else delete globalThis.indexedDB;}
});
