import * as store from './store.js';

// All queued work stays with its original actor. Background runs only query
// permission; renewing access is reserved for the user's explicit button click.
export class AutomaticFolderSaving {
  constructor(actor, backups, isCurrent, { storage = store, onStatus = () => {}, now = Date.now,
    withLock = (name, signal, work) => globalThis.navigator?.locks
      ? navigator.locks.request(name, { signal }, work) : work() } = {}) {
    Object.assign(this, { actor, backups, isCurrent, storage, onStatus, now, withLock });
    this.controller = new AbortController(); this.tail = Promise.resolve(); this.lastVerified = 0;
    this.status = { kind: 'unconfigured' };
  }
  current() { return !this.controller.signal.aborted && this.isCurrent(); }
  publish(status) { if (this.current()) { this.status = status; this.onStatus(status); } return status; }
  run({ signal, onProgress = () => {}, verify = false } = {}) {
    const operation = async () => {
      if (!this.current() || signal?.aborted) return { kind: 'cancelled' };
      const controller = new AbortController();
      const cancel = () => controller.abort();
      this.controller.signal.addEventListener('abort', cancel, { once: true });
      signal?.addEventListener('abort', cancel, { once: true });
      try {
        return await this.withLock('thistake-folder-saving:' + this.actor, controller.signal,
          () => this.perform(controller.signal, onProgress, verify));
      } catch (error) {
        if (!this.current()) return { kind: 'cancelled' };
        if (controller.signal.aborted || error.name === 'AbortError') return this.publish({ kind: 'pending', message: 'Folder copying was paused. It can be retried.' });
        return this.publish({ kind: error.code === 'FOLDER_ACCESS_REQUIRED' || error.name === 'NotAllowedError' || error.name === 'SecurityError' ? 'access-needed' : 'pending',
          message: error.message || 'Folder saving could not finish. Your recording is kept on this browser.' });
      } finally {
        this.controller.signal.removeEventListener('abort', cancel); signal?.removeEventListener('abort', cancel);
      }
    };
    const result = this.tail.then(operation, operation);
    this.tail = result.catch(() => {}); return result;
  }
  async perform(signal, onProgress, verify) {
    const config = await this.storage.settings(this.actor);
    if (!this.current() || signal.aborted) return { kind: 'cancelled' };
    if (!config.backupFolder) return this.publish({ kind: 'unconfigured' });
    if (config.automaticFolderSaving === false) return this.publish({ kind: 'off', folder: config.backupFolder.name });
    const folder = config.backupFolder, destinationKey = config.autoFolderId || crypto.randomUUID();
    if (!config.autoFolderId) await this.storage.patchSettings(this.actor, { autoFolderId: destinationKey });
    const permission = await folder.queryPermission({ mode: 'readwrite' });
    if (!this.current() || signal.aborted) return { kind: 'cancelled' };
    if (permission !== 'granted') return this.publish({ kind: 'access-needed', folder: folder.name });
    const rows = (await this.storage.sessions(this.actor)).filter(row => row.state === 'archived' && !row.fileRemoved);
    const pending = rows.filter(row => row.folderBackupKey !== destinationKey || row.folderBackedUpRevision !== row.revision);
    const audit = verify || !this.lastVerified || this.now() - this.lastVerified > 300000;
    if (pending.length || (audit && rows.length)) {
      this.publish({ kind: 'saving', folder: folder.name, pending: pending.length });
      await this.backups.folderBackup(folder, update => {
        if (this.current() && !signal.aborted) { onProgress(update); this.publish({ kind: 'saving', folder: folder.name, stage: update.stage }); }
      }, signal, { requestPermission: false, destinationKey, onlyPending: !audit });
    }
    if (!this.current() || signal.aborted) return { kind: 'cancelled' };
    const latest = await this.storage.settings(this.actor);
    if (latest.autoFolderId !== destinationKey || latest.automaticFolderSaving === false) return this.publish({ kind: 'pending', message: 'Folder settings changed. New copies will use your selected folder.' });
    if (audit) this.lastVerified = this.now();
    return this.publish({ kind: 'saved', folder: folder.name });
  }
  dispose() { this.controller.abort(); }
}
