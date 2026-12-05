import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AutomaticFolderSaving } from '../src/archive/automatic-folder.js';
import { BackupService } from '../src/archive/backups.js';
import { ArchiveUI } from '../src/archive/ui.js';
import { sha256 } from '../src/archive/wav.js';

function setup(permission='granted') {
 const config={backupFolder:{name:'Music',queryPermission:async()=>permission,requestPermission:()=>{throw Error('Background permission prompt');}},autoFolderId:'folder-1'};
 const rows=[{id:'one',state:'archived',revision:1,backedUpRevision:1}]; let calls=0,active=true;
 const storage={settings:async()=>({...config}),patchSettings:async(a,p)=>Object.assign(config,p),sessions:async()=>rows};
 const backups={folderBackup:async(h,p,s,o)=>{calls++;assert.equal(o.requestPermission,false);for(const r of rows)Object.assign(r,{folderBackupKey:o.destinationKey,folderBackedUpRevision:r.revision});}};
 const engine=new AutomaticFolderSaving('actor',backups,()=>active,{storage,withLock:(n,s,work)=>work()});
 return {config,rows,storage,backups,engine,calls:()=>calls,deactivate:()=>{active=false;}};
}
test('saved ZIP markers do not suppress first automatic folder copy; unchanged saves do not recopy',async()=>{
 const f=setup();assert.equal((await f.engine.run()).kind,'saved');assert.equal(f.calls(),1);await f.engine.run();assert.equal(f.calls(),1);
 f.rows[0].revision++;await f.engine.run();assert.equal(f.calls(),2);
});
test('background permission denial waits for explicit reconnect without prompting',async()=>{
 const f=setup('prompt');assert.equal((await f.engine.run()).kind,'access-needed');assert.equal(f.calls(),0);
});
test('unconfigured and disabled folders never write',async()=>{
 const f=setup();f.config.automaticFolderSaving=false;assert.equal((await f.engine.run()).kind,'off');delete f.config.backupFolder;assert.equal((await f.engine.run()).kind,'unconfigured');assert.equal(f.calls(),0);
});
test('failed automatic copies preserve pending state and can retry',async()=>{
 const f=setup();const save=f.backups.folderBackup;f.backups.folderBackup=async()=>{throw Error('Disk unavailable');};
 assert.equal((await f.engine.run()).kind,'pending');assert.equal(f.rows[0].folderBackedUpRevision,undefined);f.backups.folderBackup=save;assert.equal((await f.engine.run()).kind,'saved');
});
test('queued run sees sessions added during earlier copy',async()=>{
 const f=setup();let release;const save=f.backups.folderBackup;f.backups.folderBackup=async(...args)=>{await new Promise(r=>release=r);return save(...args);};
 const first=f.engine.run();while(!release)await new Promise(r=>setTimeout(r,0));
 const second=f.engine.run();release();await first;f.rows.push({id:'two',state:'archived',revision:1});f.backups.folderBackup=save;await second;assert.equal(f.rows[1].folderBackedUpRevision,1);
});
test('account change suppresses late status and disposed jobs cannot restart',async()=>{
 const f=setup();let release;f.config.backupFolder.queryPermission=()=>new Promise(r=>release=r);const pending=f.engine.run();while(!release)await new Promise(r=>setTimeout(r,0));f.deactivate();f.engine.dispose();release('granted');assert.equal((await pending).kind,'cancelled');assert.equal((await f.engine.run()).kind,'cancelled');assert.equal(f.calls(),0);
});
test('folder audits run again even when revision markers were already saved',async()=>{
 const f=setup();await f.engine.run();await f.engine.run({verify:true});assert.equal(f.calls(),2);
});

function directory() {
 const files=new Map(),directories=new Map();let writes=[];
 return {files,directories,writes,name:'folder',queryPermission:async()=> 'granted',
 async getDirectoryHandle(name){if(!directories.has(name))directories.set(name,directory());return directories.get(name);},
 async getFileHandle(name,{create=false}={}){if(!files.has(name)){if(!create)throw new DOMException('Missing','NotFoundError');files.set(name,new Blob());}
 return {getFile:async()=>files.get(name),createWritable:async()=>{let blob;return {write:async data=>{blob=data instanceof Blob?data:new Blob([data]);},close:async()=>{if(this.failManifest&&name==='manifest.json')throw Error('Disk full');files.set(name,blob);writes.push(name);},abort:async()=>{}};}};}};
}
test('folder backup verifies audio, commits manifest last, skips unchanged files and keeps earlier copies',async()=>{
 const blob=new Blob(['test audio']),actor='actor',row={id:crypto.randomUUID(),actor,title:'Test',state:'archived',revision:1,bytes:blob.size,checksum:await sha256(blob),createdAt:1,updatedAt:1,frames:48000,sampleRate:48000,duration:1};
 const rows=[row],config={};const storage={sessions:async()=>rows,folder:async()=>({name:'actor-folder'}),file:async()=>blob,patchSession:async(a,id,p)=>Object.assign(rows.find(r=>r.id===id),p),patchSettings:async(a,p)=>Object.assign(config,p)};
 const root=directory(),service=new BackupService(actor,()=>true,{storage});const opts={requestPermission:false,destinationKey:'destination'};
 await service.folderBackup(root,()=>{},undefined,opts);const child=root.directories.get('actor-folder');assert.deepEqual(child.writes,[row.id+'.ogg','manifest.json']);assert.equal(row.folderBackedUpRevision,1);
 row.revision=2;row.title='Renamed';await service.folderBackup(root,()=>{},undefined,opts);assert.deepEqual(child.writes.slice(2),['manifest.json']);
 row.fileRemoved=true;await service.folderBackup(root,()=>{},undefined,opts);assert(child.files.has(row.id+'.ogg'));assert.equal(JSON.parse(await child.files.get('manifest.json').text()).sessions.length,1);
 row.fileRemoved=false;row.revision=3;child.failManifest=true;await assert.rejects(service.folderBackup(root,()=>{},undefined,opts),/Disk full/);assert.equal(row.folderBackedUpRevision,2);
});

for(const outcome of ['success','error','cancel'])test('backup '+outcome+' stops progress and hides Cancel without erasing the result',async()=>{
 const previous=globalThis.document;const bar={hidden:true,removeAttribute(){}},cancel={hidden:true},button={disabled:false},view={isConnected:true},stage={textContent:''};
 globalThis.document={querySelector:s=>s==='#archive-progress'?bar:s.includes('cancel-job')?cancel:s.includes('dialog')?view:s==='#archive-stage'?stage:null};
 const repo={},ui=Object.create(ArchiveUI.prototype);Object.assign(ui,{repo,host:{setModalCleanup(){}},releaseURLs(){}});
 try{const job=ui.backupJob(button,async()=>{assert.equal(bar.hidden,false);assert.equal(cancel.hidden,false);stage.textContent='Files checked';if(outcome!=='success')throw outcome==='cancel'?new DOMException('Cancelled','AbortError'):Error('Failed');});
 if(outcome==='error')await assert.rejects(job,/Failed/);else await job;
 assert.equal(bar.hidden,true);assert.equal(bar.value,1);assert.equal(cancel.hidden,true);assert.equal(button.disabled,false);assert.equal(ui.busy,false);assert.equal(ui.controller,null);
 assert.match(stage.textContent,outcome==='cancel'?/cancelled/:/Files checked/);
 }finally{globalThis.document=previous;}
});
