import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseDirectory, microphoneOptions, allowMicrophoneChoices, prepareSelection } from '../src/archive/interactions.js';
const deferred=()=>{let resolve;const promise=new Promise(done=>resolve=done);return{promise,resolve};};

test('closing either directory picker is a normal cancellation; real failures propagate',async()=>{
 for(const mode of ['read','readwrite']) {
  let passed;
  assert.equal(await chooseDirectory(options=>{passed=options;return Promise.reject(new DOMException('User aborted','AbortError'));},{mode}),null);
  assert.deepEqual(passed,{mode});
 }
 const denied=new DOMException('Blocked by policy','SecurityError');
 await assert.rejects(chooseDirectory(()=>Promise.reject(denied),{mode:'readwrite'}),error=>error===denied);
 const folder={name:'backup'};assert.equal(await chooseDirectory(()=>Promise.resolve(folder),{}),folder);
});
test('microphone choices include newly exposed inputs, omit outputs and duplicate/default aliases',()=>{
 const input=(deviceId,label)=>({kind:'audioinput',deviceId,label});
 assert.deepEqual(microphoneOptions([input('default','Default'),input('',''),{kind:'audiooutput',deviceId:'speaker'},input('built-in','Mac microphone'),input('bluetooth','Headset microphone'),input('bluetooth','Duplicate')]),[
  {id:'built-in',label:'Mac microphone'},{id:'bluetooth',label:'Headset microphone'},
 ]);
});
test('enabling device choices enumerates while permission is active and always stops the temporary stream',async()=>{
 let stopped=false;
 const media={getUserMedia:async()=>({getTracks:()=>[{stop(){stopped=true;}}]}),enumerateDevices:async()=>{assert.equal(stopped,false);return[{kind:'audioinput',deviceId:'built-in',label:'Built-in'}];}};
 const result=await allowMicrophoneChoices(media,new AbortController().signal);assert.equal(result[0].label,'Built-in');assert.equal(stopped,true);
});
test('closing microphone setup while permission is pending stops late-granted capture and skips enumeration',async()=>{
 const gate=deferred(),controller=new AbortController();let stopped=false,enumerated=false;
 const work=allowMicrophoneChoices({getUserMedia:()=>gate.promise,enumerateDevices:async()=>{enumerated=true;}},controller.signal);
 controller.abort();gate.resolve({getTracks:()=>[{stop(){stopped=true;}}]});
 assert.equal(await work,null);assert.equal(stopped,true);assert.equal(enumerated,false);
});
test('device-enumeration failure releases the temporary microphone',async()=>{
 let stopped=false;
 await assert.rejects(allowMicrophoneChoices({getUserMedia:async()=>({getTracks:()=>[{stop(){stopped=true;}}]}),enumerateDevices:async()=>{throw Error('Devices unavailable');}},new AbortController().signal),/Devices unavailable/);
 assert.equal(stopped,true);
});
test('clip preparation completes without waiting for any playback promise',async()=>{
 const blob=new Blob(['selected audio']);const controller=new AbortController();
 assert.equal(await prepareSelection(async signal=>{assert.equal(signal,controller.signal);return blob;},controller),blob);
});
test('slow and unresponsive clip preparation is cancellable without waiting for its underlying operation',async()=>{
 const controller=new AbortController(),gate=deferred();
 const result=prepareSelection(()=>gate.promise,controller);controller.abort();
 await assert.rejects(result,{name:'AbortError'});gate.resolve(new Blob(['late']));
});
test('clip timeout aborts processing and leaves a recoverable retry message',async()=>{
 const controller=new AbortController();
 await assert.rejects(prepareSelection(()=>new Promise(()=>{}),controller,5),/recording and selection are kept/);assert.equal(controller.signal.aborted,true);
 const retried=new Blob(['retry']);assert.equal(await prepareSelection(async()=>retried,new AbortController()),retried);
});
