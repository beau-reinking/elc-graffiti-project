import test from 'node:test';
import assert from 'node:assert/strict';
import { wavHeader, wavClip, clipFrames, reminderDue } from '../src/archive/wav.js';
import { backupRow, validateManifest, zipGroups, PART_LIMIT, validateBackupAudio } from '../src/archive/backup-contract.js';
import { mergeLocalSummaries } from '../src/archive/service.js';
import { practicePoints } from '../src/practice-points.js';
import { validRecord, APP } from '../src/domain.js';

const actor = 'did:example:archive-owner';
const id = '01234567-0123-4123-8123-0123456789ab';
const row = {
  id, actor, title: 'Private practice', frames: 48000 * 3600, duration: 3600, sampleRate: 48000,
  createdAt: Date.UTC(2026, 10, 17), updatedAt: Date.UTC(2026, 10, 17), revision: 1, bytes: 29077525,
  checksum: 'a'.repeat(64), waveform: [0, 0.2, 0.1], audioActivitySeconds: 1800, state: 'archived',
};
const manifest = () => ({
  format: 'thistake-audio-backup', version: 1, id: crypto.randomUUID(), actor, createdAt: Date.now(),
  sessions: [backupRow(row, 'folder')],
});
test('WAV clipping copies exactly the requested samples and keeps the source unchanged', async () => {
  const pcm = new Int16Array(8000 * 3);
  for (let i = 0; i < pcm.length; i++) pcm[i] = i % 32767;
  const original = new Blob([wavHeader(pcm.length, 8000), pcm], { type: 'audio/wav' });
  const clip = wavClip(original, { start: 1, end: 2, sampleRate: 8000, frames: pcm.length });
  assert.equal(clip.size, 16044);
  const bytes = await clip.arrayBuffer(), header = new DataView(bytes);
  assert.equal(header.getUint32(40, true), 16000);
  assert.equal(header.getUint32(24, true), 8000);
  assert.deepEqual(new Int16Array(bytes, 44), pcm.slice(8000, 16000));
  assert.equal(original.size, 48044);
  assert.deepEqual(clipFrames(0, 60, 48000, row.frames), [0, 2880000]);
  for (const [start, end] of [[0, 61], [-1, 1], [4, 4], [3590, 3601], [NaN, 2]]) {
    assert.throws(() => clipFrames(start, end, 48000, row.frames));
  }
});
test('backup contracts reject foreign ownership, unsafe paths, corruption metadata and oversized parts', () => {
  assert.equal(validateManifest(manifest(), actor).sessions[0].id, id);
  assert.throws(() => validateManifest(manifest(), 'different-actor'));
  for (const patch of [{ path: '../secret.ogg' }, { checksum: 'wrong' }, { duration: 90000 }, { frames: -1 }, { actor: 'foreign' }]) {
    const invalid = manifest(); Object.assign(invalid.sessions[0], patch);
    assert.throws(() => validateManifest(invalid, actor));
  }
  const batches = zipGroups(Array.from({ length: 20 }, () => ({ bytes: 28 * 1024 * 1024 })), 2000);
  assert.ok(batches.length > 1);
  for (const batch of batches) assert.ok(batch.reduce((sum, entry) => sum + entry.bytes + 1024, 67536) <= PART_LIMIT);
});
test('snoozing waits for three additional sessions or seven more days', () => {
  const now = Date.UTC(2026, 10, 17);
  const older = { ...row, createdAt: now - 86400000 };
  assert.equal(reminderDue([older], {}, now), false);
  assert.equal(reminderDue([older, { ...older }, { ...older }], {}, now), true);
  assert.equal(reminderDue([older, { ...older }, { ...older }], { snoozedAt: now }, now), false);
  assert.equal(reminderDue([older], { snoozedAt: now }, now + 7 * 86400000), true);
  const newer = Array.from({ length: 3 }, (_, index) => ({ ...row, createdAt: now + 1 + index }));
  assert.equal(reminderDue(newer, { snoozedAt: now }, now + 5), true);
});
test('local, synced and restored sessions count once and removal markers suppress their points', () => {
  const local = mergeLocalSummaries([], [row], actor);
  assert.equal(practicePoints(local, actor).total, 1500);
  const remote = { ...local[0], url: 'graffiti:summary' };
  const merged = mergeLocalSummaries([remote], [row], actor);
  assert.equal(merged.length, 1);
  const share = { actor, url: 'graffiti:clip', value: { type: 'shared', createdAt: row.createdAt, sessionId: id, source: remote.url, audience: [actor, 'bob'] } };
  const like = { actor: 'bob', url: 'graffiti:like', value: { type: 'like', post: share.url, createdAt: row.createdAt } };
  assert.equal(practicePoints([remote, share, like], actor).total, 1503);
  const duplicate = { ...remote, url: 'graffiti:retried-summary' };
  assert.equal(practicePoints([remote, duplicate, share, like], actor).total, 1503);
  const removal = { actor, url: 'graffiti:removal', value: { type: 'session-removal', sessionId: id } };
  assert.equal(practicePoints([remote, share, like, removal], actor).total, 0);
  assert.equal(mergeLocalSummaries([removal], [row], actor).length, 1);
});
test('new session schemas retain the existing namespace and enforce their durations', () => {
  const session = mergeLocalSummaries([], [row], actor)[0];
  session.value.app = APP; session.value.version = 1;
  assert.equal(validRecord(session), true);
  session.value.duration = 4000;
  assert.equal(validRecord(session), false);
});

test('blocked archive storage gives recovery guidance before requesting a microphone', async () => {
  const { folder } = await import('../src/archive/store.js');
  const { ArchiveRecorder } = await import('../src/archive/recorder.js');
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const originalWorker = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  let microphoneRequests = 0;
  const denied = new DOMException('Security error when calling GetDirectory', 'SecurityError');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
    storage: { getDirectory: async () => { throw denied; } },
    mediaDevices: { getUserMedia: () => { microphoneRequests++; } },
  } });
  try {
    await assert.rejects(folder(actor), error => error.cause === denied && /Chrome or Firefox/.test(error.message));
    const updates = [];
    await new ArchiveRecorder(actor, update => updates.push(update)).start();
    assert.ok(updates.some(update => /blocked local audio storage/.test(update.error || '')));
    assert.equal(microphoneRequests, 0);
    navigator.storage.getDirectory = async () => ({ getDirectoryHandle: async () => ({}) });
    let terminated = false;
    Object.defineProperty(globalThis, 'Worker', { configurable: true, value: class {
      postMessage() { queueMicrotask(() => this.onmessage({ data: { error: 'Local file access was blocked' } })); }
      terminate() { terminated = true; }
    } });
    updates.length = 0;
    await new ArchiveRecorder(actor, update => updates.push(update)).start();
    assert.ok(updates.some(update => /cannot write the local audio archive/.test(update.error || '')));
    assert.equal(microphoneRequests, 0);
    assert.equal(terminated, true);
    const diskError = new DOMException('Storage exhausted', 'QuotaExceededError');
    navigator.storage.getDirectory = async () => { throw diskError; };
    await assert.rejects(folder(actor), error => error === diskError);
  } finally {
    if (originalWorker) Object.defineProperty(globalThis, 'Worker', originalWorker);
    else delete globalThis.Worker;
    if (original) Object.defineProperty(globalThis, 'navigator', original);
    else delete globalThis.navigator;
  }
});

test('present but corrupted ZIP audio is rejected rather than misreported as a missing package', () => {
  const index = manifest();
  assert.equal(validateBackupAudio(index, row.id + '.ogg', row.bytes, row.checksum).id, row.id);
  assert.throws(() => validateBackupAudio(index, row.id + '.ogg', row.bytes, 'b'.repeat(64)), /Checksum/);
  assert.throws(() => validateBackupAudio(index, row.id + '.ogg', row.bytes - 1, row.checksum), /Checksum/);
  assert.throws(() => validateBackupAudio(index, crypto.randomUUID() + '.ogg', row.bytes, row.checksum), /Checksum/);
});
