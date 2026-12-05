export const MAX_SESSION_SECONDS = 3600;
export const MAX_CLIP_SECONDS = 60;
export const STORAGE_RESERVE = 64 * 1024 * 1024;

export function wavHeader(frames, rate) {
  if (!Number.isSafeInteger(frames) || frames < 0 || frames * 2 > 0xffffffff - 36 ||
      !Number.isInteger(rate) || rate < 8000 || rate > 192000) throw Error('Invalid audio format.');
  const header = new Uint8Array(44);
  const view = new DataView(header.buffer);
  const text = (offset, value) => [...value].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
  text(0, 'RIFF'); view.setUint32(4, 36 + frames * 2, true); text(8, 'WAVE');
  text(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
  view.setUint16(22, 1, true); view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, 'data'); view.setUint32(40, frames * 2, true);
  return header;
}

export function clipFrames(start, end, rate, frames) {
  if (![start, end].every(Number.isFinite) || start < 0 || end <= start ||
      end - start > MAX_CLIP_SECONDS || end > frames / rate + 0.000001) {
    throw Error('Choose an interval greater than zero and up to 60 seconds within this session.');
  }
  return [Math.floor(start * rate), Math.min(frames, Math.ceil(end * rate))];
}

export function wavClip(file, { start, end, sampleRate, frames }) {
  const [first, last] = clipFrames(start, end, sampleRate, frames);
  return new Blob([wavHeader(last - first, sampleRate), file.slice(44 + first * 2, 44 + last * 2)], { type: 'audio/wav' });
}

export async function sha256(file) {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export function safeId(id) {
  if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) throw Error('Invalid archive identifier.');
  return id;
}

export function reminderDue(sessions, settings = {}, now = Date.now()) {
  const pending = sessions.filter(s => s.state === 'archived' && !s.fileRemoved && s.backedUpRevision !== s.revision);
  const baseline = settings.snoozedAt || settings.lastBackupAt || Math.min(now, ...pending.map(s => s.createdAt));
  const added = pending.filter(s => s.createdAt > (settings.snoozedAt || 0)).length;
  return pending.length > 0 && (added >= 3 || now - baseline >= 7 * 86400000);
}
