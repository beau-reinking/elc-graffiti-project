import { Zip, ZipPassThrough, Unzip, UnzipPassThrough } from 'fflate';
import { PART_LIMIT } from './backup-contract.js';

self.onmessage = async ({ data }) => {
  const open = new Set();
  try {
    const root = await navigator.storage.getDirectory();
    const directory = await root.getDirectoryHandle('thistake-backup-staging', { create: true });
    if (data.type === 'zip') {
      const output = await directory.getFileHandle(data.name, { create: true });
      const handle = await output.createSyncAccessHandle(); open.add(handle);
      handle.truncate(0);
      let bytes = 0;
      const zip = new Zip((error, chunk) => {
        if (error) throw error;
        if (bytes + chunk.length > PART_LIMIT) throw Error('The ZIP part exceeds 250 MiB.');
        if (handle.write(chunk, { at: bytes }) !== chunk.length) throw Error('Backup storage write failed.');
        bytes += chunk.length;
      });
      for (const entry of data.entries) {
        const item = new ZipPassThrough(entry.name);
        zip.add(item);
        const reader = entry.file.stream().getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          item.push(value);
        }
        item.push(new Uint8Array(), true);
      }
      zip.end(); handle.flush(); handle.close(); open.delete(handle);
      postMessage({ name: data.name, size: bytes });
    } else if (data.type === 'unzip') {
      const output = [], pending = [];
      let failure, bytes = 0, count = 0;
      const seen = new Set();
      const unzip = new Unzip(entry => {
        if (!/^(manifest\.json|[a-f0-9-]{36}\.ogg)$/.test(entry.name) ||
            ++count > 10002 || seen.has(entry.name)) {
          failure = Error('The ZIP contains unsupported or duplicate paths.'); return;
        }
        seen.add(entry.name);
        if (entry.compression !== 0) { failure = Error('Expected a ThisTake backup with stored audio files.'); return; }
        pending.push((async () => {
          const name = data.prefix + '-' + entry.name;
          const file = await directory.getFileHandle(name, { create: true });
          const handle = await file.createSyncAccessHandle(); open.add(handle); handle.truncate(0);
          let entryBytes = 0;
          entry.ondata = (error, chunk, final) => {
            if (error) { failure = error; return; }
            bytes += chunk.length;
            if (entryBytes + chunk.length > (entry.name === 'manifest.json' ? 8 : 40) * 1024 * 1024 ||
                bytes > PART_LIMIT) { failure = Error('The ZIP contains oversized data.'); return; }
            if (handle.write(chunk, { at: entryBytes }) !== chunk.length) {
              failure = Error('Restore storage write failed.'); return;
            }
            entryBytes += chunk.length;
            if (final) {
              handle.flush(); handle.close(); open.delete(handle);
              output.push({ name: entry.name, staged: name });
            }
          };
          entry.start();
        })());
      });
      unzip.register(UnzipPassThrough);
      const reader = data.file.stream().getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        unzip.push(value);
        await Promise.all(pending.splice(0));
        if (failure) throw failure;
      }
      unzip.push(new Uint8Array(), true);
      await Promise.all(pending);
      if (failure) throw failure;
      postMessage({ entries: output });
    }
  } catch (error) { postMessage({ error: error.message }); }
  finally { for (const handle of open) try { handle.close(); } catch {} }
};
