import * as storage from './store.js';
import { wavClip, sha256 } from './wav.js';
import { ArchiveEncoder } from './encoder.js';
import { selectedWaveform } from './presentation.js';

export function summaryRecord(row) {
  return {
    url: row.summaryURL || 'local-session:' + row.id, actor: row.actor,
    value: {
      type: 'practice-session', sessionId: row.id, operationId: 'session:' + row.id,
      title: row.title, duration: row.duration,
      ...(Number.isFinite(row.audioActivitySeconds) ? { audioActivitySeconds: row.audioActivitySeconds } : {}),
      createdAt: row.createdAt,
    },
  };
}
export function mergeLocalSummaries(objects, rows, actor) {
  const removed = new Set(objects.filter(o => o.actor === actor && o.value.type === 'session-removal').map(o => o.value.sessionId));
  const remote = new Set(objects.filter(o => o.actor === actor && o.value.type === 'practice-session').map(o => o.value.sessionId));
  return [...objects, ...rows.filter(row => row.state === 'archived' && !row.removed &&
    !removed.has(row.id) && !remote.has(row.id)).map(summaryRecord)];
}

export class ArchiveService {
  constructor(repo, isCurrent, { storage: localStorage = storage, encoder } = {}) {
    this.repo = repo; this.actor = repo.actor; this.isCurrent = isCurrent;
    this.storage = localStorage;
    this.encoder = encoder || new ArchiveEncoder();
  }
  assertCurrent() { if (!this.isCurrent()) throw Error('Account changed. Your recording is kept with its original account.'); }
  async selection(row, start, end, options) {
    this.assertCurrent();
    let original;
    try { original = await this.storage.file(this.actor, row.id, 'wav'); } catch (error) { if (error.name !== 'NotFoundError') throw error; }
    if (original) return wavClip(original, { ...row, start, end });
    return this.encoder.clip(await this.storage.file(this.actor, row.id, 'ogg'), row, start, end, options);
  }
  async preview(row, start, end, options) {
    this.assertCurrent();
    if (end - start <= 60) return this.selection(row, start, end, options);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || end > row.duration + .000001) throw Error('Choose a valid interval within the recording.');
    // Use the original for long previews so listening never requires re-encoding an hour of audio.
    return this.storage.file(this.actor, row.id, row.state === 'archived' ? 'ogg' : 'wav');
  }
  async save(row, { title, notes, favorite, selection, signal, onProgress }) {
    this.assertCurrent();
    if (!title.trim()) throw Error('Give your practice a name.');
    if (notes !== undefined && (typeof notes !== 'string' || notes.length > 2000)) throw Error('Keep your note to 2,000 characters.');
    const metadataChanged = row.state === 'archived' && (row.title !== title.trim() ||
      (notes !== undefined && (row.notes || '') !== notes.trim()) || (favorite !== undefined && !!row.favorite !== favorite));
    row = await this.storage.patchSession(this.actor, row.id, {
      title: title.trim(), ...(selection ? { selection, editorDraftSelection: undefined } : {}),
      ...(notes !== undefined ? { notes: notes.trim(), editorDraftNotes: undefined } : {}),
      ...(favorite !== undefined ? { favorite, editorDraftFavorite: undefined } : {}),
      editorDraftTitle: undefined, state: row.state === 'archived' ? 'archived' : 'saving',
      revision: (row.revision || 1) + (metadataChanged ? 1 : 0), updatedAt: Date.now(),
    });
    if (row.state !== 'archived') {
      const wav = await this.storage.file(this.actor, row.id, 'wav');
      await this.storage.requireSpace(40 * 1024 * 1024);
      const compressed = await this.encoder.run(wav, { seconds: row.duration, signal, onProgress, rate: row.sampleRate });
      this.assertCurrent();
      onProgress({ stage: 'Saving to local archive' });
      await this.storage.writeFile(this.actor, row.id, 'pending.ogg', compressed);
      const stored = await this.storage.file(this.actor, row.id, 'pending.ogg');
      const checksum = await sha256(stored);
      if (checksum !== await sha256(compressed)) throw Error('The archive write was incomplete. Retry saving.');
      await this.storage.writeFile(this.actor, row.id, 'ogg', stored);
      row = await this.storage.patchSession(this.actor, row.id, {
        state: 'archived', bytes: compressed.size, checksum, revision: (row.revision || 0) + 1,
        updatedAt: Date.now(), syncPending: true,
      });
      await this.storage.deleteFile(this.actor, row.id, 'pending.ogg');
    }
    if (selection) {
      const token = selection.start + ':' + selection.end;
      if (row.clipSelection !== token) {
        const clip = await this.selection(row, selection.start, selection.end, { signal, onProgress });
        const output = await this.encoder.run(clip, { seconds: selection.end - selection.start, signal, onProgress, rate: row.sampleRate });
        this.assertCurrent();
        await this.storage.writeFile(this.actor, row.id, 'clip.ogg', output);
        row = await this.storage.patchSession(this.actor, row.id, { clipSelection: token, clipId: crypto.randomUUID(), clipMedia: null });
      }
    }
    await this.storage.deleteFile(this.actor, row.id, 'wav');
    this.assertCurrent();
    try { row = await this.sync(row); }
    catch { row = await this.storage.patchSession(this.actor, row.id, { syncPending: true }); }
    return row;
  }
  async sync(row) {
    this.assertCurrent();
    const records = await this.repo.list();
    this.assertCurrent();
    if (records.some(o => o.actor === this.actor && o.value.type === 'session-removal' && o.value.sessionId === row.id)) {
      return this.storage.patchSession(this.actor, row.id, { removed: true, syncPending: false });
    }
    const existing = records.find(o => o.actor === this.actor && o.value.type === 'practice-session' && o.value.sessionId === row.id);
    const record = existing || await this.repo.post('practice-session', summaryRecord(row).value);
    this.assertCurrent();
    return this.storage.patchSession(this.actor, row.id, { summaryURL: record.url, syncPending: false });
  }
  async share(row, audience, profile) {
    if (audience === null && this.repo.demo) throw Error('Public sharing requires a real Graffiti account.');
    this.assertCurrent();
    row = await this.sync(row);
    if (row.removed) throw Error('This synced session was explicitly removed.');
    if (!row.selection || row.selection.start < 0 || !Number.isFinite(row.selection.end - row.selection.start) ||
        row.selection.end <= row.selection.start || row.selection.end - row.selection.start > 60 || row.selection.end > row.duration + .000001 ||
        !row.clipId || row.clipSelection !== row.selection.start + ':' + row.selection.end) {
      throw Error('Prepare and preview a selected clip first.');
    }
    const publicShare = audience === null;
    if (!publicShare && audience.length < 2) throw Error('Add a friend before sharing to friends.');
    const operationId = 'archive-share:' + row.clipId + ':' + (publicShare ? 'public' : 'friends');
    const records = await this.repo.list();
    const existing = records.find(o => o.actor === this.actor && o.value.operationId === operationId);
    if (existing) return existing;
    const key = publicShare ? 'publicMedia' : 'friendsMedia';
    const checkpoint = row[key];
    const media = checkpoint?.operationId === operationId ? checkpoint.url :
      await this.repo.upload(await this.storage.file(this.actor, row.id, 'clip.ogg'), audience);
    this.assertCurrent();
    const pendingMedia = [...new Set([...(row.pendingMedia || []), media])];
    await this.storage.patchSession(this.actor, row.id, { [key]: { operationId, url: media }, pendingMedia });
    const clipOperation = 'clip:' + row.clipId;
    if (!records.some(o => o.actor === this.actor && o.value.operationId === clipOperation)) {
      await this.repo.post('practice-clip', {
        operationId: clipOperation, sessionId: row.id, source: row.summaryURL, media,
        duration: row.selection.end - row.selection.start, start: row.selection.start, end: row.selection.end,
      });
    }
    this.assertCurrent();
    return this.repo.post(publicShare ? 'public' : 'shared', {
      operationId, source: row.summaryURL, sessionId: row.id, title: row.title,
      caption: row.notes || '', sessionDuration: row.duration,
      clipWaveform: selectedWaveform(row, row.selection),
      media, mediaType: 'audio/ogg', duration: row.selection.end - row.selection.start,
      displayName: profile.name, instrument: profile.instrument || '',
      ...(!publicShare ? { audience } : {}),
    }, audience);
  }
  async removeSynced(row) {
    this.assertCurrent();
    const rows = await this.repo.list();
    if (!rows.some(o => o.actor === this.actor && o.value.type === 'session-removal' && o.value.sessionId === row.id)) {
      await this.repo.post('session-removal', { sessionId: row.id, operationId: 'remove-session:' + row.id });
    }
    await this.storage.patchSession(this.actor, row.id, { removed: true, syncPending: false });
    for (const object of rows.filter(o => o.actor === this.actor && o.value.sessionId === row.id &&
      ['practice-session', 'practice-clip', 'shared', 'public'].includes(o.value.type))) {
      this.assertCurrent();
      if (object.value.media) {
        try { await this.repo.removeMedia(object.value.media); }
        catch (error) { if (error.name !== 'NotFoundError') throw error; }
      }
      try { await this.repo.remove(object.url); }
      catch (error) { if (error.name !== 'NotFoundError') throw error; }
    }
    // Publication checkpoints can exist even when posting the corresponding record failed.
    const mediaToRemove = new Set([...(row.pendingMedia || []), row.publicMedia?.url, row.friendsMedia?.url].filter(Boolean));
    for (const media of mediaToRemove) {
      this.assertCurrent();
      try { await this.repo.removeMedia(media); }
      catch (error) { if (error.name !== 'NotFoundError') throw error; }
    }
  }
  dispose() { this.encoder.dispose(); }
}
