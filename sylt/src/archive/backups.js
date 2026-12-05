import { chooseDirectory } from './interactions.js';
import { validateBackupAudio } from './backup-contract.js';
import * as store from './store.js';
import { sha256, reminderDue } from './wav.js';
import { backupRow, validateManifest, zipGroups, PART_LIMIT } from './backup-contract.js';
import { validatePlayback } from './encoder.js';

export async function staging() {
  return (await navigator.storage.getDirectory()).getDirectoryHandle('thistake-backup-staging', { create: true });
}
export function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a'); anchor.href = url; anchor.download = name; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
export class BackupService {
  constructor(actor, isCurrent, { storage = store } = {}) { this.actor = actor; this.isCurrent = isCurrent; this.storage = storage; this.worker = null; }
  check() { if (!this.isCurrent()) throw Error('Account changed. Backup stopped.'); }
  async run(data, signal) {
    this.check();
    if (this.worker) throw Error('A backup job is already running.');
    const worker = new Worker(new URL('./backup.worker.js', import.meta.url), { type: 'module' });
    this.worker = worker;
    const abort = () => worker.terminate();
    try {
      return await new Promise((resolve, reject) => {
        const cancelled = () => { abort(); reject(new DOMException('Backup cancelled.', 'AbortError')); };
        signal?.addEventListener('abort', cancelled, { once: true });
        if (signal?.aborted) { cancelled(); return; }
        worker.onmessage = ({ data }) => {
          signal?.removeEventListener('abort', cancelled);
          data.error ? reject(Error(data.error)) : resolve(data);
        };
        worker.onerror = error => { signal?.removeEventListener('abort', cancelled); reject(Error(error.message)); };
        worker.postMessage(data);
      });
    } catch (error) {
      worker.terminate();
      const directory = await staging();
      if (data.type === 'zip') await directory.removeEntry(data.name).catch(() => {});
      if (data.type === 'unzip') {
        for await (const [name] of directory.entries()) {
          if (name.startsWith(data.prefix + '-')) await directory.removeEntry(name).catch(() => {});
        }
      }
      throw error;
    } finally { worker.terminate(); this.worker = null; }
  }
  async pending() {
    const rows = await this.storage.sessions(this.actor);
    const settings = await this.storage.settings(this.actor);
    const pending = rows.filter(row => row.state === 'archived' && !row.fileRemoved && row.backedUpRevision !== row.revision);
    return { rows, pending, settings, due: reminderDue(rows, settings) };
  }
  async snooze() { await this.storage.saveSettings(this.actor, { ...await this.storage.settings(this.actor), snoozedAt: Date.now() }); }
  async chooseFolder() {
    const handle = await chooseDirectory(options => window.showDirectoryPicker(options), { mode: 'readwrite' });
    if (!handle) return null;
    this.check();
    await this.storage.patchSettings(this.actor, { backupFolder: handle, automaticFolderSaving: true, autoFolderId: crypto.randomUUID() });
    return handle;
  }
  async folderBackup(handle, onProgress = () => {}, signal, { requestPermission = true, destinationKey, onlyPending = false } = {}) {
    const check = () => { this.check(); if (signal?.aborted) throw new DOMException('Folder saving cancelled.', 'AbortError'); };
    check();
    const permission = requestPermission ? await handle.requestPermission({ mode: 'readwrite' }) : await handle.queryPermission({ mode: 'readwrite' });
    if (permission !== 'granted') { const error = Error('Reconnect your recording folder to resume automatic saving.'); error.code = 'FOLDER_ACCESS_REQUIRED'; throw error; }
    check();
    const name = (await this.storage.folder(this.actor)).name;
    const directory = await handle.getDirectoryHandle(name, { create: true });
    let previous;
    try { previous = validateManifest(JSON.parse(await (await (await directory.getFileHandle('manifest.json')).getFile()).text()), this.actor); }
    catch (error) { if (error.name !== 'NotFoundError') throw error; }
    const rows = (await this.storage.sessions(this.actor)).filter(row => row.state === 'archived' && !row.fileRemoved &&
      (!onlyPending || row.folderBackupKey !== destinationKey || row.folderBackedUpRevision !== row.revision));
    const inventory = new Map((previous?.sessions || []).map(row => [row.id, row]));
    for (const row of rows) {
      check();
      const metadata = backupRow(row, 'folder');
      const destination = await directory.getFileHandle(metadata.path, { create: true });
      const existing = await destination.getFile();
      if (existing.size !== row.bytes || await sha256(existing) !== row.checksum) {
        onProgress({ stage: 'Backing up ' + row.title });
        const writer = await destination.createWritable();
        const abort = () => writer.abort().catch(() => {});
        signal?.addEventListener('abort', abort, { once: true });
        try { check(); await writer.write(await this.storage.file(this.actor, row.id, 'ogg')); check(); await writer.close(); }
        catch (error) { await writer.abort().catch(() => {}); throw error; }
        finally { signal?.removeEventListener('abort', abort); }
        if (await sha256(await destination.getFile()) !== row.checksum) throw Error('Backup verification failed for ' + row.title);
      }
      check(); inventory.set(row.id, metadata);
    }
    check();
    const manifest = { format: 'thistake-audio-backup', version: 1, actor: this.actor, id: crypto.randomUUID(),
      createdAt: Date.now(), sessions: [...inventory.values()] };
    const writer = await (await directory.getFileHandle('manifest.json', { create: true })).createWritable();
    try { check(); await writer.write(JSON.stringify(manifest)); check(); await writer.close(); }
    catch (error) { await writer.abort().catch(() => {}); throw error; }
    check();
    for (const row of rows) {
      check();
      await this.storage.patchSession(this.actor, row.id, { backedUpRevision: row.revision,
        ...(destinationKey ? { folderBackupKey: destinationKey, folderBackedUpRevision: row.revision } : {}) });
    }
    await this.storage.patchSettings(this.actor, { lastBackupAt: Date.now() });
    return rows.length;
  }
  async zipBackup({ full = false, signal, onProgress }) {
    const { rows, settings } = await this.pending();
    const prior = full ? [] : settings.backupInventory || [];
    const known = new Map(prior.map(row => [row.id, row]));
    const archived = rows.filter(row => row.state === 'archived' && !row.fileRemoved);
    const changed = archived.filter(row => full || known.get(row.id)?.revision !== row.revision ||
      known.get(row.id)?.checksum !== row.checksum);
    const selected = archived.filter(row => full || known.get(row.id)?.checksum !== row.checksum);
    const id = crypto.randomUUID();
    const inventory = new Map(prior.map(row => [row.id, row]));
    for (const row of archived) {
      const previous = known.get(row.id);
      inventory.set(row.id, backupRow(row, !full && previous?.checksum === row.checksum ? previous.packageId : id));
    }
    const manifest = {
      format: 'thistake-audio-backup', version: 1, id, actor: this.actor, createdAt: Date.now(),
      sessions: [...inventory.values()],
    };
    const text = JSON.stringify(manifest);
    if (new Blob([text]).size > 8 * 1024 * 1024) throw Error('The archive index is too large to export.');
    const groups = zipGroups(selected, new Blob([text]).size);
    await this.storage.requireSpace(groups.reduce((sum, group) => sum + group.reduce((n, row) => n + row.bytes, 0), 0) + text.length * groups.length + 65536);
    const parts = [];
    try {
    for (let index = 0; index < groups.length; index++) {
      this.check();
      onProgress({ stage: 'Preparing backup part ' + (index + 1) + ' of ' + groups.length });
      const entries = [{ name: 'manifest.json', file: new Blob([text], { type: 'application/json' }) }];
      for (const row of groups[index]) entries.push({ name: row.id + '.ogg', file: await this.storage.file(this.actor, row.id, 'ogg') });
      const name = id + '-part-' + (index + 1) + '.zip';
      await this.run({ type: 'zip', name, entries }, signal);
      parts.push(name);
    }
    } catch (error) {
      const directory = await staging();
      for (const name of parts) await directory.removeEntry(name).catch(() => {});
      throw error;
    }
    this.check();
    const directory = await staging();
    const obsolete = [...(settings.pendingExport?.parts || []), ...(settings.confirmedExport?.parts || [])];
    const pendingExport = { manifest, parts, revisions: changed.map(row => ({ id: row.id, revision: row.revision })) };
    await this.storage.saveSettings(this.actor, { ...settings, pendingExport, confirmedExport: null });
    for (const name of obsolete) await directory.removeEntry(name).catch(() => {});
    return pendingExport;
  }
  async confirmExport() {
    this.check();
    const settings = await this.storage.settings(this.actor);
    const pending = settings.pendingExport;
    if (!pending) throw Error('No backup export awaits confirmation.');
    for (const row of pending.revisions) {
      try { await this.storage.patchSession(this.actor, row.id, { backedUpRevision: row.revision }); }
      catch (error) { if (!/unavailable/.test(error.message)) throw error; }
    }
    await this.storage.saveSettings(this.actor, {
      ...settings, backupInventory: pending.manifest.sessions, lastBackupAt: Date.now(),
      confirmedExport: pending, pendingExport: null,
    });
  }
  async inspectRestore({ files, directory, signal, onProgress, reconcile }) {
    this.check();
    const manifests = [], available = new Map(), temporary = [];
    let imported = 0, duplicates = 0;
    try {
      if (directory) {
        let target = directory;
        try { await target.getFileHandle('manifest.json'); }
        catch (error) { if (error.name !== 'NotFoundError') throw error; target = await directory.getDirectoryHandle((await this.storage.folder(this.actor)).name); }
        manifests.push(validateManifest(JSON.parse(await (await (await target.getFileHandle('manifest.json')).getFile()).text()), this.actor));
        for (const row of manifests[0].sessions) {
          try { available.set(row.id, await (await target.getFileHandle(row.path)).getFile()); }
          catch (error) { if (error.name !== 'NotFoundError') throw error; }
        }
      } else {
        for (const file of files) {
          if (file.size > PART_LIMIT) throw Error('Choose ThisTake backup parts of at most 250 MiB.');
          await this.storage.requireSpace(file.size);
          const result = await this.run({ type: 'unzip', file, prefix: crypto.randomUUID() }, signal);
          let packageManifest; const packageAudio = [];
          for (const entry of result.entries) {
            temporary.push(entry.staged);
            const blob = await (await (await staging()).getFileHandle(entry.staged)).getFile();
            if (entry.name === 'manifest.json') { packageManifest = validateManifest(JSON.parse(await blob.text()), this.actor); manifests.push(packageManifest); }
            else {
              const id = entry.name.slice(0, -4);
              // Match available files by checksum below so repeated revisions cannot overwrite each other.
              const checksum = await sha256(blob);
              packageAudio.push({ name: entry.name, bytes: blob.size, checksum });
              const key = id + ':' + checksum;
              available.set(key, blob);
            }
          }
          if (!packageManifest) throw Error('No supported archive index was found in this package.');
          for (const audio of packageAudio) validateBackupAudio(packageManifest, audio.name, audio.bytes, audio.checksum);
        }
      }
      if (!manifests.length) throw Error('No supported archive index was found.');
      const inventory = new Map();
      for (const manifest of manifests.sort((a, b) => a.createdAt - b.createdAt)) {
        for (const row of manifest.sessions) inventory.set(row.id, row);
      }
      const records = await reconcile();
      this.check();
      const removed = new Set(records.filter(o => o.actor === this.actor && o.value.type === 'session-removal').map(o => o.value.sessionId));
      const missing = [];
      for (const row of inventory.values()) {
        this.check();
        if (signal?.aborted) throw new DOMException('Restore cancelled.', 'AbortError');
        if (removed.has(row.id)) continue;
        let existing;
        try { existing = await this.storage.session(this.actor, row.id); } catch {}
        const audio = directory ? available.get(row.id) : available.get(row.id + ':' + row.checksum);
        if (!audio) { missing.push(row.packageId); continue; }
        if (audio.size !== row.bytes || await sha256(audio) !== row.checksum) throw Error('Checksum failed for ' + row.title);
        await validatePlayback(new Blob([audio], { type: 'audio/ogg' }), row.duration);
        if (existing?.state === 'archived' && !existing.fileRemoved) {
          await this.storage.patchSession(this.actor, row.id, { backupVerified: true, backedUpRevision: existing.revision });
          duplicates++; continue;
        }
        await this.storage.requireSpace(audio.size);
        onProgress({ stage: 'Restoring ' + row.title });
        await this.storage.writeFile(this.actor, row.id, 'ogg', audio);
        this.check();
        const remote = records.find(o => o.actor === this.actor && o.value.type === 'practice-session' && o.value.sessionId === row.id);
        await this.storage.saveSession({
          ...backupRow(row, row.packageId), state: 'archived', backedUpRevision: row.revision,
          backupVerified: true, summaryURL: remote?.url, syncPending: !remote,
        });
        imported++;
      }
      return { imported, duplicates, missing: [...new Set(missing)], verified: missing.length === 0 };
    } finally {
      for (const name of temporary) await (await staging()).removeEntry(name).catch(() => {});
    }
  }
  dispose() { this.worker?.terminate(); this.worker = null; }
}
