import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { ArchiveRecorder } from '../src/archive/recorder.js';

const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const deferred = () => { let resolve, reject; const promise = new Promise((a,b) => { resolve=a; reject=b; }); return {promise,resolve,reject}; };
function harness(options = {}) {
  const updates = [], saved = new Map(); let lockHeld = false;
  const track = { stopped: false, stop() { this.stopped = true; } }, stream = { getTracks: () => [track] };
  const graph = { connect() { return this; }, disconnect() {} };
  const context = { sampleRate: options.rate || 44100, state: 'running', destination: {},
    resume: async () => { if (options.suspended) context.state = 'suspended'; },
    close: async () => { context.state = 'closed'; }, createGain: () => ({ ...graph, gain: {} }), createMediaStreamSource: () => graph };
  let row, frames = 0, stopMessages = 0;
  const writer = { terminated: false, terminate() { this.terminated = true; },
    postMessage(data) {
      if (data.type === 'start') { row = { ...data.row, state: 'draft' }; if (!options.writerStall) queueMicrotask(() => options.writerError
        ? this.onerror({message:'Worker failed'}) : this.onmessage({data:{ready:true,row}})); }
      if (data.type === 'append') {
        frames += data.pcm.length;
        if (options.storageError) { queueMicrotask(() => this.onmessage({data:{error:'Device storage is running low.',stopped:true,row}})); return; }
        if (!options.slowWriter) queueMicrotask(() => this.onmessage({data:{acknowledged:true}}));
        if (frames >= context.sampleRate * 5) { row = {...row,frames,duration:frames/context.sampleRate}; queueMicrotask(() => this.onmessage({data:{row}})); }
      }
      if (data.type === 'stop') { stopMessages++; if (!options.stopStall) queueMicrotask(() => this.onmessage({data:{stopped:true,row:{...row,frames,duration:frames/context.sampleRate}}})); }
    } };
  const node = { ...graph, port: { postMessage() { if (!options.workletStopStall) queueMicrotask(() => node.port.onmessage({data:{stopped:true}})); } } };
  const runtime = {
    checkStorage: options.checkStorage || (async () => {}), requireSpace: async () => {},
    saveSession: async value => saved.set(value.id,value), removeSession: async (actor,id) => saved.delete(id),
    getMedia: options.getMedia || (async () => stream), createContext: () => context,
    createWriter: () => writer, createNode: () => node,
    loadWorklet: async () => { if (options.workletError) throw Error('Worklet failed'); },
    lock: async callback => { lockHeld = !options.lockBusy; await callback(options.lockBusy ? null : {}); lockHeld=false; },
    startupMs: 60, silenceMs: options.silenceMs || 80, finishMs: 35,
  };
  const recorder = new ArchiveRecorder('did:example:recorder-test', value => updates.push(value), runtime);
  const feed = (length = context.sampleRate) => node.port.onmessage({data:{pcm:new Int16Array(length),levels:[0]}});
  const ready = async () => { const start = recorder.start(); for (let i=0; i<15 && !node.port.onmessage; i++) await tick(); assert.ok(node.port.onmessage,'pipeline must start'); return {start}; };
  const clean = async () => { await tick(); assert.equal(track.stopped,true); assert.equal(context.state,'closed'); assert.equal(writer.terminated,true); assert.equal(lockHeld,false); };
  return {recorder,updates,track,stream,context,writer,node,feed,ready,clean,saved,get stopMessages(){return stopMessages;},get lockHeld(){return lockHeld;}};
}

test('recording starts only on PCM; elapsed time uses actual samples and final partial buffer flushes once', async () => {
  const h=harness(),{start}=await h.ready();
  assert.equal(h.updates.some(x=>x.state==='recording'),false);
  h.feed(); await start; h.feed(11025);
  const finish=h.recorder.finish(); assert.equal(finish,h.recorder.finish());
  const row=await finish;
  assert.equal(row.frames,55125); assert.equal(row.duration,1.25); assert.equal(row.sampleRate,44100);
  assert.deepEqual(h.updates.filter(x=>x.duration).map(x=>x.duration),[1,1.25]);
  assert.equal(h.updates.filter(x=>x.complete).length,1); assert.equal(h.stopMessages,1); await h.clean();
});
for (const phase of ['storage','permission','writer','worklet']) test('Finish safely cancels during '+phase,async()=>{
  const gate=deferred();
  const h=harness(phase==='storage'?{checkStorage:()=>gate.promise}:phase==='permission'?{getMedia:()=>gate.promise}:phase==='writer'?{writerStall:true}:{});
  if(phase==='worklet') h.recorder.runtime.loadWorklet=()=>gate.promise;
  const starting=h.recorder.start();
  for(let i=0;i<8;i++)await tick();
  const ending=h.recorder.finish(); assert.equal(ending,h.recorder.finish());
  assert.equal(await ending,null); assert.equal(await starting,null);
  gate.resolve(h.stream); await tick();
  if(phase==='permission') assert.equal(h.track.stopped,true,'late permission stream must stop');
  assert.equal(h.lockHeld,false); assert.equal(h.updates.some(x=>x.state==='recording'),false);
});
test('an ignored permission request remains cancellable without a timeout error',async()=>{
  const h=harness({getMedia:()=>new Promise(()=>{})});const start=h.recorder.start();
  await new Promise(resolve=>setTimeout(resolve,90));assert.equal(h.recorder.state,'awaiting-permission');
  await h.recorder.finish();await start;assert.equal(h.updates.some(x=>x.error),false);
});
for (const name of ['NotAllowedError','NotFoundError','NotReadableError']) test('microphone '+name+' returns a recoverable failure',async()=>{
  const h=harness({getMedia:async()=>{throw new DOMException('input error',name);}});
  assert.equal(await h.recorder.start(),null);assert.equal(h.recorder.state,'failed');assert.equal(h.lockHeld,false);
  assert.ok(h.updates.some(x=>x.error));assert.equal(h.saved.size,0);
});
for (const options of [{suspended:true},{writerError:true},{writerStall:true},{workletError:true}]) test('startup failure cleans up '+JSON.stringify(options),async()=>{
  const h=harness(options);await h.recorder.start();assert.equal(h.recorder.state,'failed');assert.equal(h.track.stopped,true);assert.equal(h.context.state,'closed');await tick();assert.equal(h.lockHeld,false);
});
test('a competing tab does not open the microphone',async()=>{
  let requests=0;const h=harness({lockBusy:true,getMedia:async()=>{requests++;}});await h.recorder.start();assert.equal(requests,0);assert.equal(h.recorder.state,'failed');
});
test('no incoming buffers fails instead of announcing recording',async()=>{
  const h=harness({silenceMs:25});await h.recorder.start();assert.equal(h.recorder.state,'failed');assert.equal(h.updates.some(x=>x.state==='recording'),false);await h.clean();
});
test('capture stopping unexpectedly preserves the committed checkpoint',async()=>{
  const h=harness({silenceMs:25}),{start}=await h.ready();h.feed(h.context.sampleRate*5);await start;
  await new Promise(resolve=>setTimeout(resolve,40));await h.recorder.finish();assert.equal(h.recorder.state,'failed');assert.ok(h.updates.at(-1).stopped.frames>0);await h.clean();
});
for(const option of ['stopStall','workletStopStall'])test('missing stop acknowledgement is bounded and recovers only checkpoints: '+option,async()=>{
  const h=harness({[option]:true}),{start}=await h.ready();h.feed(h.context.sampleRate*5);await start;await tick();h.feed();
  const began=Date.now(),finished=h.recorder.finish();assert.equal(h.track.stopped,true,'microphone stops before waiting for disk acknowledgement');const row=await finished;assert.ok(Date.now()-began<500);assert.equal(row.frames,h.context.sampleRate*5);assert.equal(h.recorder.state,'failed');await h.clean();
});
test('storage exhaustion stops capture and surfaces a recovery state',async()=>{
  const h=harness({storageError:true}),{start}=await h.ready();h.feed();await start;await h.recorder.finish();assert.equal(h.recorder.state,'failed');await h.clean();
});
test('pending buffers remain bounded when storage cannot keep up',async()=>{
  const h=harness({slowWriter:true}),{start}=await h.ready();h.feed();await start;for(let i=0;i<6;i++)h.feed();await h.recorder.finish();assert.equal(h.recorder.state,'failed');await h.clean();
});
test('device selection is explicit and late messages cannot restart a finished recorder',async()=>{
  let constraints;const h=harness();h.recorder.runtime.getMedia=async value=>{constraints=value;return h.stream;};
  const start=h.recorder.start({deviceId:'built-in'});for(let i=0;i<8;i++)await tick();h.feed();await start;await h.recorder.finish();
  assert.deepEqual(constraints.audio.deviceId,{exact:'built-in'});const count=h.updates.length;h.feed();assert.equal(h.updates.length,count);await h.clean();
});
test('suspension and disconnected microphones release all capture resources',async()=>{
  for(const cause of ['suspend','disconnect']){const h=harness(),{start}=await h.ready();h.feed();await start;
    if(cause==='suspend'){h.context.state='suspended';h.context.onstatechange();}else h.track.onended();
    await h.recorder.finish();assert.equal(h.recorder.state,'failed');await h.clean();}
});
test('a new recorder works after the previous attempt fails',async()=>{
  const failed=harness({workletError:true});await failed.recorder.start();const next=harness(),{start}=await next.ready();next.feed();await start;assert.ok(await next.recorder.finish());await next.clean();
});
test('real worklet code downmixes, handles silence, flushes partial buffers and stops at exactly one hour',async()=>{
  const source=await readFile(new URL('../src/archive/capture.worklet.js',import.meta.url),'utf8');let Capture;
  const messages=[];class Processor{constructor(){this.port={postMessage:data=>messages.push(data)};}}
  vm.runInNewContext(source,{AudioWorkletProcessor:Processor,sampleRate:20,registerProcessor:(name,type)=>{Capture=type;},Int16Array,Math});
  const node=new Capture();node.process([[new Float32Array(13).fill(.75),new Float32Array(13).fill(-.25)]]);
  node.port.onmessage({data:'stop'});assert.equal(messages[0].pcm.length,13);assert.equal(messages[0].pcm[0],8192);assert.equal(messages.at(-1).stopped,true);
  messages.length=0;const silent=new Capture();silent.process([[new Float32Array(20)]]);assert.ok(messages[0].pcm.every(x=>x===0));assert.ok(messages[0].levels.every(x=>x===0));
  messages.length=0;const long=new Capture();for(let i=0;i<3601;i++)long.process([[new Float32Array(20)]]);
  assert.equal(messages.filter(x=>x.pcm).reduce((sum,x)=>sum+x.pcm.length,0),72000);assert.equal(messages.filter(x=>x.limit).length,1);
});

test('Web Audio resumes synchronously in the Record click, before any storage or permission await',async()=>{
  const gate=deferred(),h=harness({checkStorage:()=>gate.promise});let resumed=false;
  h.context.resume=()=>{resumed=true;return Promise.resolve();};
  const start=h.recorder.start();assert.equal(resumed,true);
  await h.recorder.finish();await start;gate.resolve();assert.equal(h.context.state,'closed');
});
