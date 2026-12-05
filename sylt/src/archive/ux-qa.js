import * as storage from './store.js';
import { wavHeader, sha256 } from './wav.js';

const frame=document.querySelector('#app-under-test'),results=document.querySelector('#results'),summary=document.querySelector('#summary');
const actor='demo:you',created=new Set(),outcomes=[];
let doc,stopped=false,restores=[],uncaught=[];
const assert=(condition,message)=>{if(!condition)throw Error(message);};
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const wait=async(fn,message,timeout=8000)=>{const until=performance.now()+timeout;while(performance.now()<until){if(stopped)throw Error('Stopped');const result=fn();if(result)return result;await delay(20);}throw Error(message);};
const report=(name,error)=>{const line=document.createElement('div');line.className=error?'fail':'pass';line.textContent=(error?'FAIL ':'PASS ')+name+(error?' — '+error.message:'');results.append(line);outcomes.push({name,pass:!error});};
const find=selector=>{const el=doc.querySelector(selector);assert(el,'Missing control '+selector);return el;};
const click=selector=>{const el=find(selector);assert(!el.disabled,'Control disabled '+selector);el.click();};
const input=(name,value)=>{const el=find('#archive-edit').elements[name];el.value=value;el.dispatchEvent(new frame.contentWindow.Event('input',{bubbles:true}));return el;};
function replace(object,key,value){const original=object[key];object[key]=value;restores.push(()=>object[key]=original);return original;}
async function cleanupView(){for(const restore of restores.splice(0).reverse())restore();frame.contentWindow?.gtAppLifecycle?.dispose();await delay(20);}
async function fixture(seconds=70){
 await cleanupView();
 const id=crypto.randomUUID(),rate=8000,frames=seconds*rate,pcm=new Int16Array(frames);
 for(let i=0;i<frames;i++)pcm[i]=Math.round(Math.sin(i/rate*2*Math.PI*440)*1500);
 const row={id,actor,title:'UX generated '+id.slice(0,6),createdAt:Date.now(),updatedAt:Date.now(),sampleRate:rate,frames,duration:seconds,audioActivitySeconds:seconds/2,state:'draft',revision:1,waveform:[.1,.2,.15]};
 await storage.writeFile(actor,id,'wav',new Blob([wavHeader(frames,rate),pcm],{type:'audio/wav'}));await storage.saveSession(row);created.add(id);
 frame.src='/?demo=1&ux='+id;
 doc=await wait(()=>frame.contentDocument?.URL.includes('ux='+id)&&frame.contentDocument?.querySelector('#app h1')?.textContent==='Your practice room'&&frame.contentDocument,'Application did not render');
 await wait(()=>!doc.querySelector('.loading'),'Practice room did not finish loading');
 uncaught=[];
 frame.contentWindow.addEventListener('error',event=>{if(event.message)uncaught.push(event.message);});
 frame.contentWindow.addEventListener('unhandledrejection',event=>uncaught.push(event.reason?.message || String(event.reason)));
 click('[data-page="practice"]');
 await wait(()=>doc.querySelector('[data-archive-action="edit"][data-session="'+id+'"]'),'Draft did not appear in My Practice');
 return row;
}
async function editor(row){click('[data-archive-action="edit"][data-session="'+row.id+'"]');await wait(()=>doc.querySelector('#archive-edit'),'Editor did not open');return find('#archive-edit');}
const close=()=>click('[data-action="close"]');
async function prepare(){click('[data-archive-action="preview-selection"]');return wait(()=>doc.querySelector('#archive-clip-preview audio')&&!doc.querySelector('[data-archive-action="preview-selection"]').disabled&&doc.querySelector('#archive-clip-preview audio'),'Clip preview did not finish');}
async function playPreview(){const f=find('#archive-edit');if(Number(f.elements.end.value)-Number(f.elements.start.value)>60)input('end',String(Number(f.elements.start.value)+30));const audio=await prepare();await audio.play();audio.pause();await wait(()=>!(find('#archive-share').getAttribute('aria-disabled')==='true'),'Playing the clip did not enable sharing');return audio;}
function deferWavRead(){let release;const prototype=frame.contentWindow.FileSystemFileHandle.prototype;
 const original=replace(prototype,'getFile',function(...args){if(this.name.endsWith('.wav'))return new Promise(resolve=>{release=()=>resolve(original.apply(this,args));});return original.apply(this,args);});
 return {release:()=>release?.(),ready:()=>!!release};}
async function test(name,body){if(stopped)return;const began=performance.now();try{const row=await fixture();await body(row);await delay(30);assert(!uncaught.length,'Unhandled browser error: '+uncaught.join('; '));report(name);}catch(error){report(name,error);}finally{await cleanupView();summary.textContent=outcomes.filter(o=>o.pass).length+' passed / '+outcomes.length+' completed · last '+((performance.now()-began)/1000).toFixed(1)+'s';}}
const cases=[
 ['full-session audio loads automatically and blocked sharing explains each missing action',async row=>{
  const form=await editor(row),full=await wait(()=>doc.querySelector('#archive-session-player')?.readyState>=1&&doc.querySelector('#archive-session-player'),'Full-session player did not load automatically');
  assert(Math.abs(full.duration-row.duration)<.1,'Full-session player has the wrong duration');
  await full.play();full.pause();click('#archive-share');
  assert(!find('#archive-share-help').hidden,'Share guidance did not open on click');
  assert(find('#archive-share-help').textContent.includes('Drag')&&find('#archive-share-help').textContent.includes('60 seconds')&&find('#archive-share-help').textContent.includes('Preview highlight'),'Missing-action guidance is incomplete');
  assert(!doc.querySelector('#archive-share-form'),'Full-session playback bypassed sharing eligibility');
  doc.dispatchEvent(new frame.contentWindow.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  assert(find('#archive-share-help').hidden&&form.isConnected,'Escape should dismiss guidance before closing the editor');
  input('end','15');assert(full.src&&full.readyState>=1,'Trimming removed the full-session player');await prepare();click('#archive-share');
  assert(find('#archive-share-help').textContent.includes('Press Play')&&!find('#archive-share-help').textContent.includes('Click Preview highlight'),'Guidance did not update after preparing the highlight');
  await playPreview();click('#archive-share');await wait(()=>doc.querySelector('#archive-share-form'),'A valid highlight did not advance to sharing');
 }],

 ['full-session playback never unlocks sharing until a highlight within sixty seconds is selected and played',async row=>{
  const form=await editor(row);assert(form.elements.start.value==='0'&&form.elements.end.value==='70','The default is not the whole session');
  let audio=await prepare();await audio.play();audio.pause();assert((find('#archive-share').getAttribute('aria-disabled')==='true'),'Full-session playback enabled sharing');
  assert(find('[data-archive-action="preview-selection"]').textContent==='Preview highlight','Preview label changed after use');
  input('end','65');audio=await prepare();await audio.play();audio.pause();assert((find('#archive-share').getAttribute('aria-disabled')==='true'),'An overlong selection enabled sharing');
  input('end','30');await playPreview();assert(!(find('#archive-share').getAttribute('aria-disabled')==='true'),'A selected, played highlight did not enable sharing');
  const short=await fixture(20);await editor(short);audio=await prepare();await audio.play();audio.pause();assert((find('#archive-share').getAttribute('aria-disabled')==='true'),'A short full-session preview bypassed explicit selection');
  input('end','15');await playPreview();assert(!(find('#archive-share').getAttribute('aria-disabled')==='true'),'A short explicit highlight did not enable sharing');
 }],

 ['window 3 has only editing controls; window 4 previews the title, session time, clip, then note',async row=>{
  let form=await editor(row);assert(find('#dialog-title').textContent==='03 / Make it yours','Editor stage is not numbered');
  assert(!doc.querySelector('.archive-post-preview'),'Window 3 unexpectedly contains a sample post');
  assert(!form.querySelector('input[type="number"]'),'Clipping still requires numeric entry');
  input('title','A phrase worth keeping');input('notes','The ending felt more relaxed.');click('[data-archive-action="favorite"]');
  input('start','2.25');input('end','12.75');await playPreview();click('#archive-share');
  await wait(()=>doc.querySelector('#archive-share-form'),'Window 4 did not open');
  assert(find('#dialog-title').textContent==='04 / Share your highlight','Sharing stage is not numbered');
  const post=find('.archive-post-preview'),title=post.querySelector('h3'),time=post.querySelector('.archive-session-time'),audio=post.querySelector('audio'),note=post.querySelector('.archive-post-note');
  assert(title.textContent==='A phrase worth keeping'&&note.textContent==='The ending felt more relaxed.','Post content differs from edits');
  assert(time.textContent.includes('1')&&time.textContent.includes('10 sec'),'Post shows clip duration instead of full session duration');
  for(const [before,after]of [[title,time],[time,audio],[audio,note]])assert(before.compareDocumentPosition(after)&4,'Post hierarchy is incorrect');
  assert(find('#archive-audience-friends').checked&&!find('.archive-public-option').open,'Friends should be the prominent default');
  click('[data-archive-action="share-back"]');await wait(()=>doc.querySelector('#archive-edit'),'Back did not return to clipping');form=find('#archive-edit');
  assert(form.elements.notes.value==='The ending felt more relaxed.'&&form.elements.favorite.value==='true','Back lost notes or Favorite');
  assert(form.elements.start.value==='2.25'&&form.elements.end.value==='12.75','Back lost clip boundaries');
 }],
 ['waveform handles support keyboard-sized changes, invalidate playback, zoom and retain drafts',async row=>{
  await editor(row);await playPreview();const end=find('#archive-trim-end');
  end.value='15';end.dispatchEvent(new frame.contentWindow.Event('input',{bubbles:true}));
  assert((find('#archive-share').getAttribute('aria-disabled')==='true')&&!doc.querySelector('#archive-clip-preview audio'),'Moving a handle left the earlier preview valid');
  assert(find('#archive-edit').elements.end.value==='15','Waveform handle did not update the clip');
  click('#archive-zoom');assert(find('#archive-zoom').getAttribute('aria-pressed')==='true','Zoom did not activate');
  click('#archive-zoom');assert(find('#archive-trim-end').max==='70','Full-session view was not restored');
  await wait(()=>find('#archive-draft-status').textContent.includes('Draft saved'),'Draft did not finish');close();await editor(row);
  assert(find('#archive-edit').elements.end.value==='15','Waveform edit did not recover');
 }],
 ['private saving marks sharing skipped and retains notes and Favorite without publishing them',async row=>{
  const form=await editor(row);input('notes','Personal practice note');click('[data-archive-action="favorite"]');
  form.requestSubmit(form.querySelector('[value="private"]'));
  await wait(()=>doc.querySelector('#dialog-title')?.textContent==='05 / Practice saved','Private save did not finish',30000);
  assert(find('.archive-steps .is-skipped').textContent.includes('Share'),'Private save falsely marks sharing complete');
  await wait(()=>frame.contentWindow.getComputedStyle(find('.archive-points-burst')).opacity==='0'||frame.contentWindow.getComputedStyle(find('.archive-points-burst')).display==='none','Points celebration did not fade');
  const saved=await storage.session(actor,row.id);assert(saved.notes==='Personal practice note'&&saved.favorite===true,'Private metadata was lost');
  close();await editor(row);find('#archive-edit').requestSubmit(find('#archive-edit [value="private"]'));
  await wait(()=>!doc.querySelector('[role="dialog"]'),'Repeat save did not return to My Practice',30000);
  assert(!doc.querySelector('.archive-earned'),'Editing showed the points screen again');
 }],
 ['folder setup copies automatically, later Save updates it, revoked access reconnects, and progress settles',async row=>{
  const root=await navigator.storage.getDirectory(),name='ux-folder-'+crypto.randomUUID();
  const target=await root.getDirectoryHandle(name,{create:true});let permission='granted',pickers=0,requests=0;
  for(const prototype of new Set([FileSystemDirectoryHandle.prototype,frame.contentWindow.FileSystemDirectoryHandle.prototype])){
   replace(prototype,'queryPermission',async()=>permission);
   replace(prototype,'requestPermission',async()=>{requests++;permission='granted';return permission;});
  }
  replace(frame.contentWindow,'showDirectoryPicker',async()=>{pickers++;return target;});
  try{
   click('[data-archive-action="backups"]');await wait(()=>doc.querySelector('[data-archive-action="auto-folder-connect"]'),'Folder setup missing');
   click('[data-archive-action="auto-folder-connect"]');await wait(()=>doc.querySelector('[data-auto-folder-status]')?.textContent.includes('Automatically saved'),'Folder setup did not finish');close();
   let form=await editor(row);form.requestSubmit(form.querySelector('[value="private"]'));
   await wait(()=>doc.querySelector('#dialog-title')?.textContent==='05 / Practice saved','Automatic folder save did not finish',30000);
   const saved=await storage.session(actor,row.id),folder=await target.getDirectoryHandle((await storage.folder(actor)).name);
   const copy=await(await folder.getFileHandle(row.id+'.ogg')).getFile();assert(await sha256(copy)===saved.checksum,'Automatic audio copy is invalid');assert(saved.folderBackedUpRevision===saved.revision,'Automatic copy marker missing');
   assert(pickers===1&&requests===0,'Saving unexpectedly requested a picker or permission');close();click('[data-archive-action="backups"]');await wait(()=>doc.querySelector('#archive-progress'),'Backup view missing');
   assert(find('#archive-progress').hidden,'Completed folder saving kept the progress bar running');assert(find('[data-archive-action="cancel-job"]').hidden,'Completed folder saving kept Cancel visible');assert(find('[data-backup-count]').textContent==='0','Backup count remained stale');close();
   permission='prompt';form=await editor(row);input('title','Automatic folder rename');form.requestSubmit(form.querySelector('[value="private"]'));
   await wait(()=>!doc.querySelector('[role="dialog"]'),'Permission denial blocked local save',30000);click('[data-archive-action="backups"]');await wait(()=>doc.querySelector('#archive-progress'),'Backup view missing');
   assert(find('[data-auto-folder-status]').textContent.includes('reconnected'),'Missing reconnect explanation');assert(requests===0,'Background operation requested permission');
   click('[data-archive-action="auto-folder-connect"]');await wait(()=>doc.querySelector('[data-auto-folder-status]')?.textContent.includes('Automatically saved'),'Reconnect did not finish');
   const manifest=JSON.parse(await(await(await folder.getFileHandle('manifest.json')).getFile()).text());assert(manifest.sessions.find(r=>r.id===row.id).title==='Automatic folder rename','Metadata edit was not copied');assert(requests===1,'Reconnect did not use explicit permission');
   click('[data-archive-action="auto-folder-off"]');await wait(()=>doc.querySelector('[data-auto-folder-status]')?.textContent.includes('is off'),'Off state missing');assert((await folder.getFileHandle(row.id+'.ogg')),'Turning off removed earlier copies');
  }finally{
   await cleanupView();await storage.patchSettings(actor,{backupFolder:null,automaticFolderSaving:false,autoFolderId:null});await root.removeEntry(name,{recursive:true});
  }
 }],
 ['private Save preserves selected boundaries for both new and archived sessions',async row=>{
  let form=await editor(row);input('start','68.5');input('end','70');
  form.requestSubmit(form.querySelector('[value="private"]'));
  await wait(()=>doc.querySelector('#dialog-title')?.textContent==='05 / Practice saved','Private save failed',30000);close();
  form=await editor(row);assert(form.elements.start.value==='68.5'&&form.elements.end.value==='70','Initial private Save lost the selection');
  input('start','2.25');input('end','12.75');form.requestSubmit(form.querySelector('[value="private"]'));
  await wait(()=>!doc.querySelector('[role="dialog"]'),'Archived private save failed',30000);
  form=await editor(row);assert(form.elements.start.value==='2.25'&&form.elements.end.value==='12.75','Archived private Save lost the selection');
 }],
 ['archive practice appears on Home and feed sharing retains the selected clip source',async row=>{
  const form=await editor(row);input('title','Archive journey');input('start','1');input('end','2.5');await playPreview();
  form.requestSubmit(form.querySelector('[value="share"]'));
  await wait(()=>doc.querySelector('#archive-share-form'),'Sharing review did not open');click('#archive-confirm-share');
  await wait(()=>doc.querySelector('#dialog-title')?.textContent==='05 / Practice saved','Clip share failed',30000);close();
  assert(!doc.body.textContent.includes('Your journey starts with one take'),'Library still shows first-practice prompt');
  assert(doc.body.textContent.includes('Uploaded and video recordings'),'Legacy recordings are not labeled');
  click('[data-page="home"]');assert(!doc.body.textContent.includes('Save your first take'),'Home ignores the archived practice');
  assert(doc.querySelector('.right-column h3')?.textContent==='Archive journey','Home latest practice title is incorrect');
  const post=[...doc.querySelectorAll('.post')].find(el=>el.querySelector('h3')?.textContent==='Archive journey');
  assert(post,'Shared clip missing');const share=post.querySelector('[data-share]');share.click();
  assert(find('[data-publish-public]').dataset.publishPublic===share.dataset.share,'Feed Share resolved a metadata summary instead of the clip');
 }],
 ['editor has one prepare control, meaningful labels and no busy cursor on disabled Share',async row=>{
  await editor(row);assert(doc.querySelectorAll('[data-archive-action="preview-selection"]').length===1,'Ambiguous duplicate prepare controls');
  assert(find('#archive-share').getAttribute('aria-describedby')==='clip-share-status','Share reason is not accessible');
  assert(frame.contentWindow.getComputedStyle(find('#archive-share')).cursor!=='wait','Disabled Share misleadingly looks busy');
  for(const name of ['title','notes']){const field=find('#archive-edit').elements[name];assert(field.labels?.length,'Unlabelled '+name);}
  for(const id of ['archive-trim-start','archive-trim-end'])assert(find('#'+id).getAttribute('aria-label'),'Unlabelled waveform handle');
 }],
 ['blank and whitespace-only names do not save, and focus returns to the name field',async row=>{
  const form=await editor(row);input('title','   ');form.requestSubmit(form.querySelector('[value="private"]'));
  await wait(()=>doc.querySelector('#archive-error:not([hidden])'),'Blank name error missing');
  assert(doc.activeElement===form.elements.title,'Name validation did not move focus to the name');
  assert((await storage.session(actor,row.id)).state==='draft','Blank title saved the recording');
 }],
 ['typed name survives closing and reopening a private draft',async row=>{
  await editor(row);input('title','My unfinished practice');await delay(50);close();assert(find('[data-session="'+row.id+'"]').closest('.archive-row').querySelector('strong').textContent==='My unfinished practice','The practice list kept a stale draft name');await editor(row);
  assert(find('#archive-edit').elements.title.value==='My unfinished practice','Typed draft name was lost');
 }],
 ['typed name and trim selection survive a full page refresh',async row=>{
  await editor(row);input('title','Refresh preserved');input('start','2.25');input('end','12.75');await delay(60);
  const saved=await storage.session(actor,row.id);assert(saved.title==='Refresh preserved','Title was not persisted');
  frame.src='/?demo=1&ux-refresh='+row.id;await delay(50);doc=await wait(()=>frame.contentDocument?.URL.includes('ux-refresh='+row.id)&&frame.contentDocument?.querySelector('#app h1')?.textContent==='Your practice room'&&frame.contentDocument,'Refresh failed');await wait(()=>!doc.querySelector('.loading'),'Refresh did not settle');click('[data-page="practice"]');await editor(row);
  const form=find('#archive-edit');assert(form.elements.title.value==='Refresh preserved'&&form.elements.start.value==='2.25'&&form.elements.end.value==='12.75','Refresh discarded private editor state');
 }],
 ['rapid mixed title and interval edits keep the latest values together',async row=>{
  await editor(row);for(let i=1;i<=12;i++){input('title','Latest '+i);input('start',String(i/10));input('end',String(20+i/10));}
  await delay(120);const saved=await storage.session(actor,row.id);
  assert(saved.title==='Latest 12'&&saved.selection.start===1.2&&saved.selection.end===21.2,'Rapid edits overwrote another draft field');
 }],
 ['invalid ranges explain the problem and recovering the input removes stale errors',async row=>{
  await editor(row);input('start','10');input('end','5');click('[data-archive-action="preview-selection"]');await wait(()=>doc.querySelector('#archive-error:not([hidden])'),'Invalid range error missing');
  input('start','0');input('end','10');await prepare();assert(find('#archive-error').hidden,'A successful retry retained a stale red error');assert((find('#archive-share').getAttribute('aria-disabled')==='true'),'Invalid/unclicked preview enabled sharing');
 }],
 ['exactly 60 seconds is accepted, while zero, negative and outside-source ranges are rejected',async row=>{
  await editor(row);
  for(const [start,end] of [['0','0'],['-1','1'],['69','71']]){
    input('start',start);input('end',end);click('[data-archive-action="preview-selection"]');await wait(()=>!find('#archive-error').hidden,'Invalid range was not explained');assert(!doc.querySelector('#archive-clip-preview audio'),'Invalid selection produced a player');
  }
  input('start','10');input('end','70');await prepare();assert(find('#archive-duration').textContent.includes('60.00'),'Exact sixty-second interval failed');
 }],
 ['editing the interval during slow preparation cannot install a stale clip',async row=>{
  await editor(row);const read=deferWavRead();click('[data-archive-action="preview-selection"]');await wait(read.ready,'WAV read did not begin');
  input('start','2');input('end','9');read.release();await wait(()=>!find('[data-archive-action="preview-selection"]').disabled,'Preparing controls did not recover');await delay(60);
  assert(!doc.querySelector('#archive-clip-preview audio'),'Old clip arrived after its selection changed');assert((find('#archive-share').getAttribute('aria-disabled')==='true'),'Stale clip enabled sharing');
 }],
 ['closing the editor during preparation does not reopen it or show late errors',async row=>{
  await editor(row);const read=deferWavRead();click('[data-archive-action="preview-selection"]');await wait(read.ready,'WAV read did not begin');close();read.release();await delay(150);
  assert(!doc.querySelector('[role="dialog"]'),'Late preparation reopened a dismissed editor');assert((await storage.session(actor,row.id)).frames===row.frames,'Cancelling lost original samples');
 }],
 ['Cancel is repeatable and prepare/preview can immediately be retried',async row=>{
  await editor(row);const read=deferWavRead();click('[data-archive-action="preview-selection"]');await wait(read.ready,'Read did not begin');
  const cancel=find('[data-archive-action="cancel-preview"]');cancel.click();cancel.click();await wait(()=>!find('[data-archive-action="preview-selection"]').disabled,'Cancel left controls disabled');read.release();
  for(const restore of restores.splice(0).reverse())restore();await playPreview();assert(find('#clip-share-status').textContent.includes('previewed'),'Retry did not recover share controls');
 }],
 ['preview consent is invalidated by a later edit and restored only by playing the new clip',async row=>{
  await editor(row);await playPreview();input('end','4');assert((find('#archive-share').getAttribute('aria-disabled')==='true'),'Editing reused old playback consent');await prepare();assert((find('#archive-share').getAttribute('aria-disabled')==='true'),'Preparation alone granted preview consent');
  const audio=find('#archive-clip-preview audio');await audio.play();audio.pause();await wait(()=>!(find('#archive-share').getAttribute('aria-disabled')==='true'),'New playback did not re-enable Share');
 }],
 ['private saving works without a valid optional sharing interval',async row=>{
  const form=await editor(row);input('title','Private, no clip');input('start','-1');input('end','');form.requestSubmit(form.querySelector('[value="private"]'));
  await wait(()=>doc.querySelector('#dialog-title')?.textContent==='05 / Practice saved','An optional clip prevented private saving',30000);
  assert((await storage.session(actor,row.id)).state==='archived','Private session did not commit');
 }],
 ['double-clicking Save creates one archive and one points summary',async row=>{
  const form=await editor(row);input('title','Double save');const save=form.querySelector('[value="private"]');save.click();save.click();
  await wait(()=>doc.querySelector('#dialog-title')?.textContent==='05 / Practice saved','Double save did not settle',30000);
  const database=await new Promise((resolve,reject)=>{const r=indexedDB.open('encore-demo-v1',1);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
  const records=await new Promise(resolve=>{const tx=database.transaction('objects');const r=tx.objectStore('objects').getAll();r.onsuccess=()=>resolve(r.result);});database.close();
  assert(records.filter(record=>record.value.type==='practice-session'&&record.value.sessionId===row.id).length===1,'Repeated Save duplicated the points summary');
 }],
 ['a failed archive write keeps the original and offers a working retry',async row=>{
  const form=await editor(row);input('title','Retry local write');
  const prototype=frame.contentWindow.FileSystemFileHandle.prototype;
  const original=replace(prototype,'createWritable',function(...args){if(this.name.endsWith('.pending.ogg'))return Promise.reject(Error('UX simulated disk failure'));return original.apply(this,args);});
  form.requestSubmit(form.querySelector('[value="private"]'));await wait(()=>doc.querySelector('#dialog-title')?.textContent==='05 / Your recording is kept','Write failure did not offer recovery',30000);
  assert((await storage.file(actor,row.id,'wav')).size>44,'Write failure discarded the original WAV');
  for(const restore of restores.splice(0).reverse())restore();click('[data-archive-action="edit"]');await wait(()=>doc.querySelector('#archive-edit'),'Retry editor did not appear');
  find('#archive-edit').requestSubmit(find('#archive-edit [value="private"]'));await wait(()=>doc.querySelector('#dialog-title')?.textContent==='05 / Practice saved','Retry could not save',30000);
 }],
 ['closing Save progress cancels work without reopening a late failure modal',async row=>{
  const form=await editor(row);input('title','Close during save');let requested=false;
  const original=replace(frame.contentWindow,'fetch',function(url,options){if(String(url).includes('/encoder/manifest')){requested=true;return new Promise((_,reject)=>{options.signal.addEventListener('abort',()=>reject(new frame.contentWindow.DOMException('UX cancel','AbortError')),{once:true});});}return original.call(this,url,options);});
  form.requestSubmit(form.querySelector('[value="private"]'));await wait(()=>requested,'Encoder download did not start');close();await delay(250);
  assert(!doc.querySelector('[role="dialog"]'),'Cancelled Save reopened a late error dialog');assert((await storage.file(actor,row.id,'wav')).size>44,'Closing Save discarded the recording');
 }],
 ['a delayed microphone list cannot overwrite a newer device list',async()=>{
  click('[data-action="record"]');await wait(()=>doc.querySelector('[data-capture="audio"]'),'Format chooser missing');click('[data-capture="audio"]');await wait(()=>doc.querySelector('#archive-microphone'),'Microphone setup missing');
  const media=frame.contentWindow.navigator.mediaDevices;let resolveOld,requests=0;
  replace(media,'enumerateDevices',()=>{requests++;return requests===1?new Promise(resolve=>resolveOld=resolve):Promise.resolve([{kind:'audioinput',deviceId:'new-device',label:'New device'}]);});
  click('[data-archive-action="microphone-refresh"]');click('[data-archive-action="microphone-refresh"]');await wait(()=>doc.querySelector('#archive-microphone [value="new-device"]'),'New list did not arrive');
  find('#archive-microphone').value='new-device';resolveOld([{kind:'audioinput',deviceId:'old-device',label:'Old device'}]);await delay(100);
  assert(find('#archive-microphone').value==='new-device','An older list replaced the newer selected input');
 }],
 ['dismissing Audio setup while device discovery is pending prevents a late reopening',async()=>{
  let resolveDevices;
  replace(frame.contentWindow.navigator.mediaDevices,'enumerateDevices',()=>new Promise(resolve=>resolveDevices=resolve));
  click('[data-action="record"]');await wait(()=>doc.querySelector('[data-capture="audio"]'),'Format chooser missing');click('[data-capture="audio"]');await wait(()=>resolveDevices,'Device discovery did not start');close();resolveDevices([]);await delay(100);
  assert(!doc.querySelector('[role="dialog"]'),'Cancelled setup reopened after device enumeration');
 }],
 ['closing pending microphone permission cannot update a newly opened dialog',async()=>{
  click('[data-action="record"]');await wait(()=>doc.querySelector('[data-capture="audio"]'),'Format chooser missing');click('[data-capture="audio"]');await wait(()=>doc.querySelector('#archive-microphone'),'Microphone setup missing');
  let rejectPermission;replace(frame.contentWindow.navigator.mediaDevices,'getUserMedia',()=>new Promise((_,reject)=>rejectPermission=reject));click('[data-archive-action="microphone-access"]');await wait(()=>rejectPermission,'Permission request did not start');close();
  click('[data-archive-action="backups"]');await wait(()=>doc.querySelector('#archive-restore-files'),'Backup screen missing');rejectPermission(new frame.contentWindow.DOMException('Denied late','NotAllowedError'));await delay(100);
  assert(find('#archive-error').hidden,'Late permission rejection polluted another dialog');
 }],
 ['repeated folder-backup clicks open only one picker, and cancellation restores the button',async()=>{
  click('[data-archive-action="backups"]');await wait(()=>doc.querySelector('[data-archive-action="auto-folder-connect"]'),'Folder controls missing');let release,calls=0;
  replace(frame.contentWindow,'showDirectoryPicker',()=>{calls++;return new Promise((_,reject)=>release=()=>reject(new frame.contentWindow.DOMException('UX cancel','AbortError')));});
  const button=find('[data-archive-action="auto-folder-connect"]');button.click();button.click();await delay(30);assert(calls===1,'Double click opened multiple pickers');release();await wait(()=>!find('[data-archive-action="auto-folder-connect"]').disabled,'Picker cancellation left button disabled');assert(find('#archive-error').hidden,'Normal picker dismissal displayed an error');
 }],
 ['empty ZIP selection behaves like cancellation instead of a restore error',async()=>{
  click('[data-archive-action="backups"]');await wait(()=>doc.querySelector('#archive-restore-files'),'Backup screen missing');find('#archive-restore-files').dispatchEvent(new frame.contentWindow.Event('change'));await delay(100);
  assert(find('#archive-error').hidden,'Empty file selection was treated as a corrupt restore');
 }],
 ['archived title edits stay private drafts until Save, then update the backup revision without re-encoding',async row=>{
  let form=await editor(row);input('title','Archived original');form.requestSubmit(form.querySelector('[value="private"]'));
  await wait(()=>doc.querySelector('#dialog-title')?.textContent==='05 / Practice saved','Initial archive save failed',30000);
  const original=await storage.session(actor,row.id);close();click('[data-page="practice"]');
  form=await editor(row);input('title','Archived revised');await delay(60);const draft=await storage.session(actor,row.id);
  assert(draft.title==='Archived original'&&draft.revision===original.revision,'Editing silently changed the committed archive before Save');
  close();form=await editor(row);assert(form.elements.title.value==='Archived revised','Archived editor draft did not resume');
  form.requestSubmit(form.querySelector('[value="private"]'));await wait(()=>!doc.querySelector('[role="dialog"]'),'Renamed archive save failed',30000);
  const saved=await storage.session(actor,row.id);assert(saved.title==='Archived revised'&&saved.revision===original.revision+1,'Renaming did not update backup revision');assert(saved.checksum===original.checksum,'Renaming needlessly changed compressed audio');
 }],
 ['long and multilingual names are rendered as text and remain readable after draft recovery',async row=>{
  const form=await editor(row);const name='練習 🎵 <img src=x onerror=alert(1)> Café';input('title',name);await delay(60);close();await editor(row);
  assert(find('#archive-edit').elements.title.value===name,'Unicode or literal markup was altered');assert(!doc.querySelector('[onerror]'),'Draft name was interpreted as executable markup');
 }],
 ['Escape closes an editor and restores focus to an available navigation control',async row=>{
  await editor(row);doc.dispatchEvent(new frame.contentWindow.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));await wait(()=>!doc.querySelector('[role="dialog"]'),'Escape did not dismiss editor');
  assert(doc.activeElement && doc.activeElement!==doc.body && !doc.activeElement.closest('[inert]'),'Focus was lost after closing the editor');
 }],
 ['a narrow viewport keeps waveform handles, preparation and Save controls reachable',async row=>{
  frame.style.width='360px';await editor(row);const form=find('#archive-edit');
  assert(form.scrollWidth<=frame.contentWindow.innerWidth+2,'Editor overflows the viewport horizontally');
  for(const name of ['title','notes'])assert(form.elements[name].getBoundingClientRect().width>0,'Hidden input '+name);
  for(const id of ['archive-trim-start','archive-trim-end','archive-share'])assert(find('#'+id).getBoundingClientRect().width>0,'Hidden control '+id);
  frame.style.width='100%';
 }],
];
async function cleanupFixtures(){await cleanupView();for(const id of created){for(const ext of ['wav','ogg','pending.ogg','clip.ogg'])await storage.deleteFile(actor,id,ext).catch(()=>{});await storage.removeSession(actor,id).catch(()=>{});} 
 const database=await new Promise((resolve,reject)=>{const r=indexedDB.open('encore-demo-v1',1);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
 await new Promise((resolve,reject)=>{const tx=database.transaction('objects','readwrite'),store=tx.objectStore('objects'),r=store.getAll();r.onsuccess=()=>{for(const row of r.result)if(created.has(row.value.sessionId))store.delete(row.url);};tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});database.close();created.clear();}
document.querySelector('#stop-ux').onclick=()=>{stopped=true;frame.contentWindow?.gtAppLifecycle?.dispose();};
document.querySelector('#run-ux').onclick=async event=>{
 if(!['4200','4201'].includes(location.port)){summary.textContent='Run this disposable UX suite on port 4200 or 4201 so preview recordings on port 4198 remain isolated.';return;}
 event.target.disabled=true;stopped=false;results.replaceChildren();outcomes.length=0;
 try{for(const [name,body]of cases)await test(name,body);}finally{await cleanupFixtures();event.target.disabled=false;summary.textContent='COMPLETE: '+outcomes.filter(o=>o.pass).length+' passed, '+outcomes.filter(o=>!o.pass).length+' failed; synthetic fixtures cleaned up.';}
};
document.querySelector('#manual-ux').onclick=async()=>{if(!['4200','4201'].includes(location.port)){summary.textContent='Use port 4200 or 4201 for isolated manual tests.';return;}stopped=false;const row=await fixture();await editor(row);summary.textContent='Manual keyboard fixture ready. Use Tab, Shift+Tab and Escape in the test application. No microphone is used.';};

document.querySelector('#cleanup-ux').onclick=async()=>{await cleanupFixtures();summary.textContent='Manual test fixtures cleaned up.';};
