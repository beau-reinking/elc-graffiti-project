import * as storage from './store.js';
import { wavHeader, wavClip } from './wav.js';
import { ArchiveService } from './service.js';
import { BackupService, staging } from './backups.js';
import { recoverRecording } from './recorder.js';
import { practicePoints } from '../practice-points.js';

const results = document.querySelector('#results');
let controller;
const log = line => { const entry = document.createElement('div'); entry.textContent = line; results.append(entry); };
const assert = (condition, message) => { if (!condition) throw Error(message); };
document.querySelector('#cancel').onclick = () => controller?.abort();
document.querySelector('#run').onclick = async event => {
  event.target.disabled = true; controller = new AbortController(); results.textContent = 'Running';
  const audioContext = new AudioContext({ sampleRate: 48000 });
  const audioReady = audioContext.resume(); audioReady.catch(() => {});
  const actor = 'did:example:thistake-archive-qa';
  const records = [], media = new Map();
  const repo = {
    actor, async list() { return records.slice(); },
    async post(type, fields, allowed = [actor]) {
      const object = { actor, url: 'qa:' + crypto.randomUUID(),
        value: { ...fields, type, createdAt: fields.createdAt || Date.now() }, ...(allowed === null ? {} : { allowed }) };
      records.push(object); return object;
    },
    async upload(blob, allowed = [actor]) { const url = 'qa-media:' + crypto.randomUUID(); media.set(url, { blob, allowed }); return url; },
    async remove(url) { const index = records.findIndex(row => row.url === url); if (index >= 0) records.splice(index, 1); },
    async removeMedia(url) { media.delete(url); },
  };
  const service = new ArchiveService(repo, () => !controller.signal.aborted);
  const backup = new BackupService(actor, () => !controller.signal.aborted);
  const made = [];
  const cleanup = async () => {
    for (const row of made) {
      for (const extension of ['wav', 'ogg', 'clip.ogg', 'pending.ogg']) await storage.deleteFile(actor, row.id, extension).catch(() => {});
      await storage.removeSession(actor, row.id).catch(() => {});
    }
  };
  try {

    const frame = document.createElement('iframe');
    frame.title = 'Main application startup check';
    frame.hidden = true;
    frame.src = '/?demo=1';
    document.body.append(frame);
    try {
      const deadline = performance.now() + 10000;
      while (!frame.contentDocument?.querySelector('#app h1')?.textContent.includes('practice room')) {
        if (performance.now() > deadline) throw Error('Main app failed to render its demo practice room');
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      log('PASS real main application starts and renders its demo practice room');
    } finally { frame.contentWindow.gtAppLifecycle?.dispose(); frame.remove(); }
    await storage.requireSpace(450 * 1024 * 1024);
    await audioReady;
    await audioContext.audioWorklet.addModule(new URL('./capture.worklet.js', import.meta.url));
    const captureNode = new AudioWorkletNode(audioContext, 'practice-capture');
    const oscillator = audioContext.createOscillator(), mute = audioContext.createGain();
    mute.gain.value = 0;
    let capturedFrames = 0;
    const captureDone = new Promise(resolve => {
      captureNode.port.onmessage = ({ data }) => {
        if (data.pcm) capturedFrames += data.pcm.length;
        if (data.stopped) resolve();
      };
    });
    oscillator.connect(captureNode).connect(mute).connect(audioContext.destination);
    oscillator.start();
    await new Promise(resolve => setTimeout(resolve, 2200));
    captureNode.port.postMessage('stop'); await captureDone;
    oscillator.stop(); await audioContext.close();
    assert(capturedFrames >= 48000 && capturedFrames <= 48000 * 4, 'Worklet capture did not emit expected PCM');
    log('PASS AudioWorklet captures and flushes live PCM without microphone access');

    const id = crypto.randomUUID(), rate = 48000;
    let row = { id, actor, title: 'Synthetic hour', frames: 0, duration: 0, sampleRate: rate, createdAt: Date.now(), revision: 1 };
    made.push(row);
    const worker = new Worker(new URL('./writer.worker.js', import.meta.url), { type: 'module' });
    const messages = [], waiting = [];
    worker.onmessage = ({ data }) => { if (waiting.length) waiting.shift()(data); else messages.push(data); };
    worker.onerror = event => waiting.splice(0).forEach(resolve => resolve({ error: event.message }));
    const next = () => messages.length ? Promise.resolve(messages.shift()) : new Promise(resolve => waiting.push(resolve));
    const until = async check => {
      while (true) { const data = await next(); if (data.error) throw Error(data.error); if (check(data)) return data; }
    };
    worker.postMessage({ type: 'start', row }); await until(data => data.ready);
    const pcm = new Int16Array(rate);
    for (let i = 0; i < pcm.length; i++) pcm[i] = Math.round(Math.sin(i / rate * Math.PI * 440) * 6000);
    const began = performance.now();
    for (let second = 0; second < 3600; second++) {
      if (controller.signal.aborted) throw Error('Cancelled');
      worker.postMessage({ type: 'append', pcm: pcm.slice(), levels: Array(20).fill(0.12) });
      await until(data => data.acknowledged);
      if (second % 600 === 0) log('Wrote ' + second + ' seconds');
    }
    worker.postMessage({ type: 'stop' }); row = (await until(data => data.stopped)).row; worker.terminate();
    assert(row.frames === 3600 * rate, 'One-hour capture sample count mismatch');
    log('PASS one-hour incremental writer: ' + ((performance.now() - began) / 1000).toFixed(2) + ' s');
    const original = await storage.file(actor, id, 'wav');
    assert(original.size === 44 + row.frames * 2, 'WAV file size mismatch');
    const clipStart = performance.now();
    const clip = wavClip(original, { ...row, start: 3540, end: 3600 });
    assert(clip.size === 5760044, 'Selected clip size mismatch');
    log('PASS exact 60-second WAV clip: ' + (performance.now() - clipStart).toFixed(2) + ' ms');
    const recovered = await recoverRecording({ ...row, frames: row.frames - 48000, duration: 3599 });
    assert((await storage.file(actor, id, 'wav')).size === 44 + recovered.frames * 2, 'Recovery retained uncommitted bytes');
    row = recovered;
    log('PASS recovery truncates to committed audio');
    const saveStart = performance.now();
    row = await service.save(row, {
      title: 'Synthetic hour', selection: { start: 3500, end: 3560 }, signal: controller.signal,
      onProgress: update => { if (update.stage !== window.lastStage) { window.lastStage = update.stage; log(update.stage); } },
    });
    assert(row.state === 'archived' && row.summaryURL, 'Archive did not commit and sync');
    assert(records.filter(o => o.value.type === 'practice-session').length === 1, 'Summary duplicated');
    log('PASS compress, validate, local commit and sync: ' + ((performance.now() - saveStart) / 1000).toFixed(2) + ' s');
    const archivedClipStart = performance.now();
    const decoded = await service.selection(row, 3000, 3060, { signal: controller.signal, onProgress: () => {} });
    assert(decoded.type === 'audio/wav', 'Compressed archive clipping returned wrong format');
    log('PASS archived clip preparation: ' + ((performance.now() - archivedClipStart) / 1000).toFixed(2) + ' s (includes encoder load)');
    const shared = await service.share(row, [actor, 'did:example:friend'], { name: 'Synthetic test', instrument: 'Tone' });
    assert(shared.value.duration === 60, 'Shared full source instead of selected clip');
    assert(media.get(shared.value.media).blob.size < 600000, 'Shared clip exceeds expected short-clip size');
    await service.share(row, [actor, 'did:example:friend'], { name: 'Synthetic test' });
    assert(records.filter(o => o.value.type === 'shared').length === 1, 'Retried share duplicated');
    assert(practicePoints(records, actor).total === 3000, 'Full-session points mismatch');
    log('PASS sharing uploads only selected clip, deduplicates retries, and scores full session');
    const snapshot = await backup.zipBackup({ full: true, signal: controller.signal, onProgress: update => log(update.stage) });
    const directory = await staging();
    const packages = await Promise.all(snapshot.parts.map(async name => {
      const stored = await (await directory.getFileHandle(name)).getFile();
      return new File([await stored.arrayBuffer()], name, { type: 'application/zip' });
    }));
    assert(packages.every(file => file.size <= 250 * 1024 * 1024), 'Oversized ZIP part');
    await backup.confirmExport();
    assert((await backup.pending()).pending.length === 0, 'Confirmed backup checkpoint missing');
    row = await service.save(row, { title: 'Renamed synthetic hour', signal: controller.signal, onProgress: () => {} });
    const incremental = await backup.zipBackup({ signal: controller.signal, onProgress: () => {} });
    const emptyPart = await (await directory.getFileHandle(incremental.parts[0])).getFile();
    assert(emptyPart.size < 100000, 'Unchanged audio downloaded again');
    const metadataPackage = new File([await emptyPart.arrayBuffer()], incremental.parts[0], { type: 'application/zip' });
    await backup.confirmExport();
    assert((await backup.pending()).pending.length === 0, 'Metadata-only backup was not confirmed');
    log('PASS incremental ZIP omits unchanged audio, updates metadata and waits for confirmation');
    const backupRoot = await (await navigator.storage.getDirectory()).getDirectoryHandle('qa-folder-' + id, { create: true });
    const folderHandle = {
      requestPermission: async () => 'granted',
      getDirectoryHandle: (...args) => backupRoot.getDirectoryHandle(...args),
    };
    await backup.folderBackup(folderHandle, () => {}, controller.signal);
    const folderCopy = await backupRoot.getDirectoryHandle((await storage.folder(actor)).name);
    const before = await (await folderCopy.getFileHandle(id + '.ogg')).getFile();
    await backup.folderBackup(folderHandle, () => {}, controller.signal);
    const after = await (await folderCopy.getFileHandle(id + '.ogg')).getFile();
    assert(before.lastModified === after.lastModified, 'Folder backup rewrote unchanged media');
    await (await navigator.storage.getDirectory()).removeEntry('qa-folder-' + id, { recursive: true });
    log('PASS folder backup verifies writes and skips unchanged audio (OPFS test folder)');
    const corrupt = new Uint8Array(await packages[0].arrayBuffer()); corrupt[100000] ^= 1;
    let corruptionRejected = false;
    try { await backup.inspectRestore({ files: [new File([corrupt], 'damaged.zip')], signal: controller.signal,
      onProgress: () => {}, reconcile: () => repo.list() }); }
    catch (error) { corruptionRejected = /Checksum/.test(error.message); }
    assert(corruptionRejected, 'Corrupted backup was accepted');
    log('PASS corrupt backup is rejected even when original is still present');
    packages.push(metadataPackage);
    await storage.deleteFile(actor, id, 'ogg'); await storage.removeSession(actor, id);
    const restore = await backup.inspectRestore({
      files: packages, signal: controller.signal, onProgress: update => log(update.stage), reconcile: () => repo.list(),
    });
    assert(restore.imported === 1 && restore.verified, 'Archive did not restore from ZIP');
    assert((await storage.session(actor, id)).title === 'Renamed synthetic hour', 'Updated backup metadata was lost');
    const repeated = await backup.inspectRestore({ files: packages, signal: controller.signal, onProgress: () => {}, reconcile: () => repo.list() });
    assert(repeated.imported === 0 && repeated.duplicates === 1, 'Restore duplicated an existing session');
    log('PASS restore verifies checksums, restores missing audio and skips duplicates');
    await service.removeSynced(await storage.session(actor, id));
    await storage.deleteFile(actor, id, 'ogg'); await storage.removeSession(actor, id);
    const removedRestore = await backup.inspectRestore({ files: packages, signal: controller.signal, onProgress: () => {}, reconcile: () => repo.list() });
    assert(removedRestore.imported === 0, 'Restore resurrected explicitly removed session');
    log('PASS removal marker prevents resurrection');
    log('COMPLETE');
  } catch (error) { log('FAIL ' + error.message + '\n' + error.stack); }
  finally { await audioContext.close().catch(() => {}); service.dispose(); backup.dispose(); await cleanup(); event.target.disabled = false; }
};
