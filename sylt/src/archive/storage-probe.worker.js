import { folder } from './store.js';

self.onmessage = async ({ data }) => {
  let directory, handle;
  const name = 'storage-check-' + crypto.randomUUID();
  try {
    directory = await folder(data.actor);
    handle = await (await directory.getFileHandle(name, { create: true })).createSyncAccessHandle();
    if (handle.write(new Uint8Array([1])) !== 1) throw Error('Storage write failed');
    handle.flush();
    handle.close(); handle = null;
    await directory.removeEntry(name);
    postMessage({ ready: true });
  } catch (error) {
    try { handle?.close(); await directory?.removeEntry(name); } catch {}
    postMessage({ error: error.name === 'SecurityError' ? 'Local file access was blocked' : error.message });
  }
};
