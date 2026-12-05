// This entry is bundled only with the opt-in local/preview QA document.
import * as storage from './store.js';
import { ArchiveRecorder } from './recorder.js';

const button = document.querySelector('#run-recorder');
const results = document.querySelector('#recorder-results');
const log = text => { const line=document.createElement('div');line.textContent=text;results.append(line); };
const wait = async (fn, message, ms=15000) => {
  const deadline=performance.now()+ms;
  while(performance.now()<deadline){const result=fn();if(result)return result;await new Promise(resolve=>setTimeout(resolve,30));}
  throw Error(message);
};
const assert=(value,message)=>{if(!value)throw Error(message);};
button.onclick=async()=>{
  button.disabled=true;results.replaceChildren();log('Browser: '+navigator.userAgent);
  const toneContext=new AudioContext({sampleRate:48000}), toneReady=toneContext.resume();toneReady.catch(()=>{});
  const frame=document.querySelector('#recorder-app');
  const actor='demo:you'; let baseline;
  const sources=[], streams=[];
  let cancelled=false, doc;
  const stop=()=>{cancelled=true;frame.contentWindow?.gtAppLifecycle?.dispose();};
  document.querySelector('#cancel-recorder').onclick=stop;
  try{
    baseline=new Set((await storage.sessions(actor)).map(row=>row.id));
    frame.src='/?demo=1';
    doc=await wait(()=>frame.contentDocument?.querySelector('#app h1')&&frame.contentDocument,'App did not render');
    await wait(()=>!doc.querySelector('.loading'),'Demo account did not finish loading');
    const media=frame.contentWindow.navigator.mediaDevices;
    const originalMedia=media.getUserMedia.bind(media);
    const originalEnumerate=media.enumerateDevices.bind(media);
    const synthetic=async()=>{
      const context=toneContext;await toneReady;
      const oscillator=context.createOscillator(), volume=context.createGain(), destination=context.createMediaStreamDestination();
      volume.gain.value=.02;oscillator.frequency.value=440;oscillator.connect(volume).connect(destination);oscillator.start();
      sources.push({context,oscillator});streams.push(destination.stream);return destination.stream;
    };
    const click=selector=>{assert(!cancelled,'Cancelled');const el=doc.querySelector(selector);assert(el,'Missing control '+selector);el.click();};
    // The main app uses new-practice in some layouts and record in others.
    const startButton=()=>[...doc.querySelectorAll('button')].find(el=>el.textContent.trim()==='Log practice');
    const openSetup=async()=>{const el=startButton();assert(el,'Log practice missing');el.click();await wait(()=>doc.querySelector('[data-capture="audio"]'),'Audio choice missing');click('[data-capture="audio"]');await wait(()=>doc.querySelector('[data-archive-action="begin"]'),'Record setup did not open');};
    const report=message=>{const error=doc.querySelector('#archive-error:not([hidden])');return error?.textContent||message;};
    try{
      let enabled = false;
      let inputs = [{kind:'audioinput',deviceId:'qa-built-in',label:'QA Built-in microphone'}];
      media.enumerateDevices=async()=>enabled ? inputs : [{kind:'audioinput',deviceId:'default',label:''}];
      media.getUserMedia=async()=>{ enabled=true; return synthetic(); };
      await openSetup();
      assert(doc.querySelector('#archive-microphone').options.length===1,'Initial permission-gated device list should show default only');
      click('[data-archive-action="microphone-access"]');
      await wait(()=>doc.querySelector('#archive-microphone option[value="qa-built-in"]'),'Permission did not refresh microphone choices');
      const micSelect=doc.querySelector('#archive-microphone');micSelect.value='qa-built-in';
      inputs.push({kind:'audioinput',deviceId:'qa-bluetooth',label:'QA Bluetooth microphone'});
      media.dispatchEvent(new frame.contentWindow.Event('devicechange'));
      await wait(()=>micSelect.querySelector('[value="qa-bluetooth"]'),'Connected microphone was not added');
      assert(micSelect.value==='qa-built-in','Device refresh silently changed the selected microphone');
      inputs=inputs.filter(device=>device.deviceId!=='qa-built-in');
      media.dispatchEvent(new frame.contentWindow.Event('devicechange'));
      await wait(()=>micSelect.value==='','Disconnected input was not cleared');
      assert(streams.every(stream=>stream.getTracks().every(track=>track.readyState==='ended')),'Device discovery left microphone active');
      click('[data-action="close"]');media.enumerateDevices=originalEnumerate;
      log('PASS permission-gated microphones, connection/disconnection updates and temporary microphone cleanup');
      for(let run=1;run<=3;run++){
        media.getUserMedia=synthetic;
        await openSetup();click('[data-archive-action="begin"]');
        await wait(()=>doc.querySelector('#archive-timer')?.textContent==='0:02', 'Timer did not advance from captured samples');
        const began=performance.now();click('[data-archive-action="finish"]');
        await wait(()=>doc.querySelector('#archive-edit'),'Finish did not open editor');
        const form=doc.querySelector('#archive-edit');form.elements.title.value='Synthetic UI QA '+run;
        assert(form.checkValidity(),'Default fractional clip time fails native form validation');
        assert((doc.querySelector('#archive-share').getAttribute('aria-disabled')==='true'),'Sharing must require preview');
        if (run===1) {
          const prototype=frame.contentWindow.FileSystemFileHandle.prototype;
          const originalGetFile=prototype.getFile;
          let releaseFile;
          prototype.getFile=function(...args){
            if (this.name.endsWith('.wav')) return new Promise(resolve=>{releaseFile=()=>resolve(originalGetFile.apply(this,args));});
            return originalGetFile.apply(this,args);
          };
          try {
            click('[data-archive-action="preview-selection"]');
            await wait(()=>releaseFile && !doc.querySelector('#clip-preparation').hidden,'Preparation progress did not become visible');
            await wait(()=>doc.querySelector('#clip-preparation-stage').textContent.includes('1s elapsed'),'Preparation elapsed time not shown');
            click('[data-archive-action="cancel-preview"]');
            await wait(()=>!doc.querySelector('[data-archive-action="preview-selection"]').disabled,'Cancel did not restore preparation controls');
            assert(doc.querySelector('#clip-share-status').textContent.includes('cancelled'),'Cancellation hint missing');
            releaseFile();
          } finally { prototype.getFile=originalGetFile; }
          log('PASS slow clip preparation shows elapsed progress, cancels and retains selection for retry');
        }
        const mediaPrototype=frame.contentWindow.HTMLMediaElement.prototype, originalPlay=mediaPrototype.play;
        let automaticPlay=0;
        mediaPrototype.play=function(...args){automaticPlay++;return originalPlay.apply(this,args);};
        try {
          click('[data-archive-action="preview-selection"]');
          await wait(()=>!doc.querySelector('[data-archive-action="preview-selection"]').disabled && doc.querySelector('audio[aria-label="Selected clip preview"]'),'Preparation did not finish independently of playback');
          assert(automaticPlay===0,'Preparing a clip unexpectedly requested autoplay');
          assert(doc.querySelector('#clip-share-status').textContent.includes('Press Play'),'Explicit playback instructions missing');
          assert((doc.querySelector('#archive-share').getAttribute('aria-disabled')==='true'),'Sharing enabled before playback');
        } finally { mediaPrototype.play=originalPlay; }
        const preview=await wait(()=>doc.querySelector('audio[aria-label="Selected clip preview"]'),'Preview missing');
        await wait(()=>preview.readyState>=1,'Preview metadata did not load');
        await preview.play();preview.pause();
        assert(!(doc.querySelector('#archive-share').getAttribute('aria-disabled')==='true'),'Preview did not unlock sharing');
        // Selection changes must invalidate a previous preview.
        form.elements.start.value='0.1';form.elements.start.dispatchEvent(new frame.contentWindow.Event('input'));
        assert((doc.querySelector('#archive-share').getAttribute('aria-disabled')==='true'),'Changing the selection kept stale preview consent');
        assert(form.checkValidity(),'Fractional seconds invalid after editing');
        form.requestSubmit(form.querySelector('[value="private"]'));
        await wait(()=>doc.querySelector('#dialog-title')?.textContent==='05 / Practice saved',report('Archive save failed'),45000);
        click('[data-archive-action="play"]');
        const player=await wait(()=>doc.querySelector('audio'),'Archive playback missing');
        await wait(()=>player.readyState>=1,'Archive metadata failed');await player.play();player.pause();
        assert(streams.every(stream=>stream.getTracks().every(track=>track.readyState==='ended')),'Microphone track left live');
        log('PASS visible app recording '+run+': timer, Finish, fractional duration, preview consent, save, archive playback; finish-to-save '+((performance.now()-began)/1000).toFixed(2)+' s');
        click('[data-action="close"]');
      }
      let grant;
      media.getUserMedia=()=>new Promise(resolve=>{grant=resolve;});
      await openSetup();click('[data-archive-action="begin"]');
      await wait(()=>doc.querySelector('#archive-capture-status')?.textContent.includes('Allow microphone'),'Permission wait not shown');
      click('[data-archive-action="finish"]');
      await wait(()=>doc.querySelector('#dialog-title')?.textContent==='02 / Recording cancelled','Cancel while permission pending failed');
      const late=await synthetic();grant(late);
      await wait(()=>late.getTracks().every(track=>track.readyState==='ended'),'Late-granted microphone left running');
      click('[data-action="close"]');log('PASS ignored permission, immediate cancellation, and late permission cleanup');
      media.getUserMedia=async()=>{throw new DOMException('QA denial','NotAllowedError');};
      await openSetup();click('[data-archive-action="begin"]');
      await wait(()=>doc.querySelector('#dialog-title')?.textContent==='02 / Recording unavailable','Denied microphone hung');
      assert(doc.querySelector('#archive-error')?.textContent.includes('declined'),'Denial explanation missing');
      click('[data-action="close"]');log('PASS denied permission produces an actionable retry');
      media.getUserMedia=synthetic;
      await openSetup();click('[data-archive-action="begin"]');
      await wait(()=>doc.querySelector('#archive-timer')?.textContent==='0:01','Recording not started');
      click('[data-action="close"]');
      await wait(()=>streams.every(stream=>stream.getTracks().every(track=>track.readyState==='ended')),'Dismissal left capture running');
      await new Promise(resolve=>setTimeout(resolve,200));
      assert(!doc.querySelector('[role="dialog"]'),'Late callback reopened dismissed editor');log('PASS closing recording releases capture and keeps the dialog dismissed');
      const previousPicker=frame.contentWindow.showDirectoryPicker;
      frame.contentWindow.showDirectoryPicker=async()=>{throw new frame.contentWindow.DOMException('QA picker closed','AbortError');};
      try {
        doc.querySelector('[data-page="practice"]').click();
        click('[data-archive-action="backups"]');
        await wait(()=>doc.querySelector('[data-archive-action="folder-restore"]'),'Backup controls missing');
        for (const action of ['auto-folder-connect','folder-restore']) {
          if(action==='auto-folder-connect' && (await storage.settings(actor)).backupFolder) { log('SKIP existing backup folder retained');continue; }
          click('[data-archive-action="'+action+'"]');
          await new Promise(resolve=>setTimeout(resolve,100));
          assert(doc.querySelector('#archive-error').hidden,'Cancelled picker displayed an error');
          assert(!doc.querySelector('[data-archive-action="'+action+'"]').disabled,'Cancelled picker left a disabled control');
        }
        click('[data-action="close"]');log('PASS backup and restore picker dismissal leaves the backup screen usable');
      } finally { frame.contentWindow.showDirectoryPicker=previousPicker; }
      log('COMPLETE visible recorder workflow');
    }finally{media.getUserMedia=originalMedia;media.enumerateDevices=originalEnumerate;}
  }catch(error){log('FAIL '+error.message+'\n'+error.stack);}
  finally{
    stop();
    for(const {oscillator}of sources){try{oscillator.stop();}catch{}}
    await toneContext.close().catch(()=>{});
    // Remove only synthetic rows created by this run. Never touch pre-existing recordings.
    const created=baseline ? (await storage.sessions(actor)).filter(row=>!baseline.has(row.id)) : [];
    const ids=new Set(created.map(row=>row.id));
    for(const row of created){for(const ext of ['wav','ogg','clip.ogg','pending.ogg'])await storage.deleteFile(actor,row.id,ext).catch(()=>{});await storage.removeSession(actor,row.id);}
    await new Promise((resolve,reject)=>{const open=indexedDB.open('encore-demo-v1',1);open.onerror=()=>reject(open.error);open.onsuccess=()=>{
      const database=open.result,tx=database.transaction('objects','readwrite'),store=tx.objectStore('objects'),rows=store.getAll();
      rows.onsuccess=()=>{for(const row of rows.result)if(row.actor===actor&&ids.has(row.value.sessionId))store.delete(row.url);};
      tx.oncomplete=()=>{database.close();resolve();};tx.onerror=()=>reject(tx.error);
    }});
    button.disabled=false;log('Cleaned synthetic sessions created by this run');
  }
};

const faultButton=document.querySelector('#run-recorder-faults');
faultButton.onclick=async()=>{
  faultButton.disabled=true;
  const toneContext=new AudioContext(), toneReady=toneContext.resume();toneReady.catch(()=>{});
  const output=document.querySelector('#recorder-fault-results');output.replaceChildren();
  const report=text=>{const line=document.createElement('div');line.textContent=text;output.append(line);};
  const actor='did:example:recorder-fault-qa';
  const baseline=new Set((await storage.sessions(actor)).map(row=>row.id));
  report('Browser: '+navigator.userAgent);
  try{
    await storage.checkCaptureStorage(actor);
    for(const scenario of ['blocked-storage','denied-microphone','ignored-permission','worker-failure','worklet-failure','no-buffers','missing-stop','storage-exhaustion']){
      const updates=[],streams=[];let sourceContext,oscillator;
      const runtime={startupMs:3000,silenceMs:scenario==='no-buffers'?300:3000,finishMs:300,
        getMedia:async()=>{
          if(scenario==='denied-microphone')throw new DOMException('Test denial','NotAllowedError');
          if(scenario==='ignored-permission')return new Promise(()=>{});
          sourceContext=toneContext;await toneReady;
          oscillator=sourceContext.createOscillator();const destination=sourceContext.createMediaStreamDestination();
          oscillator.connect(destination);oscillator.start();streams.push(destination.stream);return destination.stream;
        },
      };
      if(scenario==='blocked-storage')runtime.checkStorage=async()=>{throw new DOMException('Test storage rejection','SecurityError');};
      if(scenario==='worker-failure')runtime.createWriter=()=>{throw Error('Test worker startup failure');};
      if(scenario==='worklet-failure')runtime.loadWorklet=async()=>{throw Error('Test worklet load failure');};
      if(scenario==='no-buffers')runtime.createNode=context=>{const node=context.createGain();node.port={postMessage(){}};return node;};
      if(scenario==='missing-stop')runtime.createNode=context=>{
        const node=new AudioWorkletNode(context,'practice-capture');const post=node.port.postMessage.bind(node.port);
        node.port.postMessage=(data,...rest)=>{if(data!=='stop')post(data,...rest);};return node;
      };
      if(scenario==='storage-exhaustion')runtime.requireSpace=async()=>{throw new DOMException('Test storage exhaustion','QuotaExceededError');};
      const recorder=new ArchiveRecorder(actor,update=>updates.push(update),runtime);
      try{
        const start=recorder.start();
        if(scenario==='ignored-permission'){
          await wait(()=>recorder.state==='awaiting-permission','Permission stage not reached');
          await recorder.finish();
        }else if(scenario==='missing-stop'){
          // Worklet publishes approximately one second at a time.
          recorder.runtime.silenceMs=3000;
          await start;assert(recorder.state==='recording','Capture never started');await recorder.finish();
        }
        await start;
        assert(recorder.state==='failed'||(scenario==='ignored-permission'&&recorder.state==='stopped'),'Unexpected terminal state '+recorder.state);
        const expected = { 'blocked-storage':'Test storage rejection', 'denied-microphone':'declined',
          'worker-failure':'Test worker startup failure', 'worklet-failure':'Test worklet load failure',
          'no-buffers':'No audio arrived', 'missing-stop':'Finishing timed out', 'storage-exhaustion':'Test storage exhaustion' }[scenario];
        if (expected) assert(updates.some(update=>update.error?.includes(expected)), 'Wrong failure path for '+scenario);
        assert(streams.every(stream=>stream.getTracks().every(track=>track.readyState==='ended')),'Microphone left running');
        assert(!recorder.writer,'Worker left running');
        report('PASS '+scenario+': bounded completion and resources released');
      }finally{await recorder.finish();try{oscillator?.stop();}catch{}}
    }
    report('COMPLETE recorder failure checks');
  }catch(error){report('FAIL '+error.message+'\n'+error.stack);}
  finally{
    for(const row of (await storage.sessions(actor)).filter(row=>!baseline.has(row.id))){
      for(const ext of ['wav','ogg','clip.ogg','pending.ogg'])await storage.deleteFile(actor,row.id,ext).catch(()=>{});
      await storage.removeSession(actor,row.id);
    }
    await toneContext.close().catch(()=>{});
    faultButton.disabled=false;
  }
};
