import { safeId, STORAGE_RESERVE } from './wav.js';
import { probeAudioStorage } from './worker-health.js';

let database;
function db() {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('thistake-archive-v1', 1);
    let expired = false;
    const fail = error => { clearTimeout(timer); expired = true; reject(error); };
    const timer = setTimeout(() => fail(Error('Local archive storage did not respond. Close other ThisTake tabs and retry in a normal browser window.')), 10000);
    request.onblocked = () => fail(Error('Another ThisTake tab is blocking archive storage. Close the other tab and retry.'));
    request.onupgradeneeded = () => {
      request.result.createObjectStore('sessions', { keyPath: 'id' });
      request.result.createObjectStore('settings', { keyPath: 'actor' });
    };
    request.onsuccess = () => {
      clearTimeout(timer);
      if (expired) { request.result.close(); return; }
      request.result.onversionchange = () => { request.result.close(); database = undefined; };
      resolve(request.result);
    };
    request.onerror = () => fail(request.error);
  }).catch(error => { database = undefined; throw error; });
  return database;
}
async function transaction(store, mode, apply) {
  const database = await db();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(store, mode);
    const result = apply(tx.objectStore(store));
    tx.oncomplete = () => resolve(result?.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || Error('Archive operation was interrupted.'));
  });
}
export async function sessions(actor) {
  return (await transaction('sessions', 'readonly', store => store.getAll()))
    .filter(row => row.actor === actor).sort((a, b) => b.createdAt - a.createdAt);
}
export async function session(actor, id) {
  const row = await transaction('sessions', 'readonly', store => store.get(safeId(id)));
  if (!row || row.actor !== actor) throw Error('This recording belongs to another account or is unavailable.');
  return row;
}
export async function saveSession(row) {
  safeId(row.id);
  if (!row.actor) throw Error('An account is required.');
  await transaction('sessions', 'readwrite', store => store.put(row));
  return row;
}
export async function patchSession(actor, id, changes) {
  safeId(id);
  const database = await db();
  return new Promise((resolve, reject) => {
    const tx = database.transaction('sessions', 'readwrite'), store = tx.objectStore('sessions');
    let next, failure;
    const request = store.get(id);
    request.onsuccess = () => {
      const row = request.result;
      if (!row || row.actor !== actor) {
        failure = Error('This recording belongs to another account or is unavailable.'); tx.abort(); return;
      }
      next = { ...row, ...changes, id: row.id, actor: row.actor };
      store.put(next);
    };
    tx.oncomplete = () => resolve(next);
    tx.onerror = tx.onabort = () => reject(failure || tx.error || Error('The draft update was interrupted.'));
  });
}
export async function removeSession(actor, id) {
  await session(actor, id);
  await transaction('sessions', 'readwrite', store => store.delete(id));
}
export async function settings(actor) {
  return await transaction('settings', 'readonly', store => store.get(actor)) || { actor };
}
export async function saveSettings(actor, changes) {
  return transaction('settings', 'readwrite', store => store.put({ ...changes, actor }));
}
export async function patchSettings(actor, changes) {
  const database = await db();
  return new Promise((resolve, reject) => {
    const tx = database.transaction('settings', 'readwrite'), store = tx.objectStore('settings');
    let next;
    const request = store.get(actor);
    request.onsuccess = () => { next = { ...(request.result || {}), ...changes, actor }; store.put(next); };
    tx.oncomplete = () => resolve(next);
    tx.onerror = tx.onabort = () => reject(tx.error || Error('Settings could not be saved.'));
  });
}
export async function folder(actor) {
  if (!navigator.storage?.getDirectory) throw Error('Local audio archives need a browser with private file storage.');
  let root;
  try { root = await navigator.storage.getDirectory(); }
  catch (error) {
    if (error.name === 'SecurityError' || error.name === 'NotAllowedError') {
      throw new Error('This browser blocked local audio storage. Open this page directly in a normal Chrome or Firefox window, with site storage allowed, then try again. Embedded previews and some private windows cannot store audio archives.', { cause: error });
    }
    throw error;
  }
  const name = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(actor)))]
    .map(byte => byte.toString(16).padStart(2, '0')).join('');
  return root.getDirectoryHandle('thistake-' + name, { create: true });
}
export async function fileHandle(actor, id, extension, create = false) {
  if (!['wav', 'ogg', 'clip.ogg', 'pending.ogg'].includes(extension)) throw Error('Unsupported archive file.');
  return (await folder(actor)).getFileHandle(safeId(id) + '.' + extension, { create });
}
export async function checkCaptureStorage(actor) {
  await folder(actor);
  // Some embedded browsers expose OPFS on the page but deny it in workers.
  const worker = new Worker(new URL('./storage-probe.worker.js', import.meta.url), { type: 'module' });
  await probeAudioStorage(worker, actor);
}
export async function file(actor, id, extension) {
  return (await fileHandle(actor, id, extension)).getFile();
}
export async function writeFile(actor, id, extension, data) {
  const handle = await fileHandle(actor, id, extension, true);
  const writer = await handle.createWritable();
  try { await writer.write(data); await writer.close(); }
  catch (error) { await writer.abort().catch(() => {}); throw error; }
}
export async function deleteFile(actor, id, extension) {
  try { await (await folder(actor)).removeEntry(safeId(id) + '.' + extension); }
  catch (error) { if (error.name !== 'NotFoundError') throw error; }
}
export async function requireSpace(bytes) {
  const estimate = await navigator.storage.estimate();
  if (Number.isFinite(estimate.quota) && estimate.quota - estimate.usage < bytes + STORAGE_RESERVE) {
    throw Error('Device storage is running low. Download a backup and free space before continuing.');
  }
  return estimate;
}
