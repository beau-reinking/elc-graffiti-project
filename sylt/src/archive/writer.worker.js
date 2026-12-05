import { fileHandle, saveSession, requireSpace } from './store.js';
import { wavHeader } from './wav.js';
import { audibleSeconds } from '../audio-activity.js';

let handle, row, frames = 0, checkpoint = 0, levels = [], queue = Promise.resolve(), failed = false, committed;
function checkpointRow() {
  return {
    ...row, frames, duration: frames / row.sampleRate, state: 'draft',
    audioActivitySeconds: audibleSeconds(levels, frames / row.sampleRate),
    waveform: levels.filter((_, i) => i % 20 === 0),
    updatedAt: Date.now(),
  };
}
function write(bytes, at) {
  if (handle.write(bytes, { at }) !== bytes.byteLength) throw Error('The local audio file could not be fully written.');
}
async function commit() {
  write(wavHeader(frames, row.sampleRate), 0);
  handle.flush();
  const next = checkpointRow();
  await saveSession(next);
  row = committed = next;
  checkpoint = frames;
  postMessage({ saved: frames, row });
}
self.onmessage = ({ data }) => {
  queue = queue.then(async () => {
    if (data.type === 'start') {
      row = data.row;
      handle = await (await fileHandle(row.actor, row.id, 'wav', true)).createSyncAccessHandle();
      write(wavHeader(0, row.sampleRate), 0);
      await commit();
      postMessage({ ready: true });
    } else if (data.type === 'append' && !failed) {
      await requireSpace(data.pcm.byteLength);
      write(data.pcm, 44 + frames * 2);
      frames += data.pcm.length;
      levels.push(...data.levels);
      if (frames - checkpoint >= row.sampleRate * 5) await commit();
      postMessage({ acknowledged: true });
    } else if (data.type === 'stop') {
      if (handle) { if (!failed) await commit(); handle.close(); handle = null; }
      postMessage({ stopped: true, row: committed });
    }
  }).catch(async error => {
    failed = true;
    try { handle?.close(); } catch {}
    handle = null;
    postMessage({ error: error.message, row: committed, stopped: true });
  });
};
