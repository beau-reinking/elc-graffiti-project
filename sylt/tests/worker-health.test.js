import test from 'node:test';
import assert from 'node:assert/strict';
import { probeAudioStorage } from '../src/archive/worker-health.js';
function worker(reply) {
  return { terminated: false, postMessage(value) { this.sent=value; queueMicrotask(()=>reply(this)); }, terminate() { this.terminated=true; } };
}
test('worker-load failure on localhost explains the preview server rather than blaming Chrome', async()=>{
  const target=worker(target=>target.onerror());
  await assert.rejects(probeAudioStorage(target,'test',{local:true}),error=>error.code==='AUDIO_WORKER_LOAD'&&/preview server is running/.test(error.message)&&!/Open this page directly in Chrome/.test(error.message));
  assert.equal(target.terminated,true);
});
test('hosted worker-load failure offers connection/reload recovery without localhost instructions', async()=>{
  const target=worker(target=>target.onerror());
  await assert.rejects(probeAudioStorage(target,'test',{local:false}),error=>error.code==='AUDIO_WORKER_LOAD'&&/Check your connection/.test(error.message)&&!/preview server/.test(error.message));
  assert.equal(target.terminated,true);
});
test('storage rejection stays distinct from worker bootstrap failure',async()=>{
  const target=worker(target=>target.onmessage({data:{error:'Local file access was blocked'}}));
  await assert.rejects(probeAudioStorage(target,'test'),error=>/cannot write/.test(error.message)&&!error.code);
  assert.equal(target.terminated,true);
});
test('a healthy worker handshake succeeds and terminates the probe',async()=>{
  const target=worker(target=>target.onmessage({data:{ready:true}}));await probeAudioStorage(target,'test');
  assert.deepEqual(target.sent,{actor:'test'});assert.equal(target.terminated,true);
});
test('an unresponsive probe times out and is terminated',async()=>{
  const target=worker(()=>{});await assert.rejects(probeAudioStorage(target,'test',{timeout:5}),/timed out/);assert.equal(target.terminated,true);
});
