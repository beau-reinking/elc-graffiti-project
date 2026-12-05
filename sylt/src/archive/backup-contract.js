import { safeId } from './wav.js';

export const PART_LIMIT = 250 * 1024 * 1024;
export const BACKUP_VERSION = 1;
export function backupRow(row, packageId) {
  return {
    id: row.id, actor: row.actor, title: row.title, createdAt: row.createdAt, updatedAt: row.updatedAt,
    ...(row.notes !== undefined ? { notes: row.notes } : {}),
    ...(row.favorite !== undefined ? { favorite: row.favorite } : {}),
    frames: row.frames, duration: row.duration, sampleRate: row.sampleRate,
    ...(Number.isFinite(row.audioActivitySeconds) ? { audioActivitySeconds: row.audioActivitySeconds } : {}),
    waveform: row.waveform || [], revision: row.revision, bytes: row.bytes, checksum: row.checksum,
    packageId, path: row.id + '.ogg',
  };
}
export function validateManifest(manifest, actor) {
  if (manifest?.format !== 'thistake-audio-backup' || manifest.version !== BACKUP_VERSION ||
      manifest.actor !== actor || !Array.isArray(manifest.sessions) || manifest.sessions.length > 10000) {
    throw Error('This backup is unsupported or belongs to a different Graffiti account.');
  }
  safeId(manifest.id);
  const ids = new Set();
  for (const row of manifest.sessions) {
    safeId(row.id);
    if (ids.has(row.id) || row.actor !== actor || row.path !== row.id + '.ogg' ||
        typeof row.title !== 'string' || !row.title.trim() || row.title.length > 120 ||
        (row.notes !== undefined && (typeof row.notes !== 'string' || row.notes.length > 2000)) ||
        (row.favorite !== undefined && typeof row.favorite !== 'boolean') ||
        !Number.isFinite(row.createdAt) || !Number.isFinite(row.updatedAt) ||
        !Number.isSafeInteger(row.frames) || row.frames <= 0 ||
        !Number.isInteger(row.sampleRate) || row.sampleRate < 8000 || row.sampleRate > 192000 ||
        !Number.isFinite(row.duration) || row.duration <= 0 || row.duration > 3600.01 ||
        Math.abs(row.frames / row.sampleRate - row.duration) > 0.01 ||
        !Number.isSafeInteger(row.bytes) || row.bytes <= 0 || row.bytes > 40 * 1024 * 1024 ||
        !Number.isSafeInteger(row.revision) || row.revision < 1 || !/^[a-f0-9]{64}$/.test(row.checksum) ||
        !Array.isArray(row.waveform) || row.waveform.length > 3601 ||
        !row.waveform.every(n => Number.isFinite(n) && n >= 0 && n <= 1) ||
        (row.audioActivitySeconds !== undefined && (!Number.isFinite(row.audioActivitySeconds) ||
          row.audioActivitySeconds < 0 || row.audioActivitySeconds > row.duration))) {
      throw Error('The backup contains invalid recording metadata.');
    }
    if (row.packageId !== 'folder') safeId(row.packageId);
    ids.add(row.id);
  }
  return manifest;
}

export function zipGroups(rows, manifestBytes) {
  const groups = [[]];
  let size = manifestBytes + 65536;
  for (const row of rows) {
    if (row.bytes + manifestBytes + 65536 > PART_LIMIT) throw Error('A recording is too large for this backup format.');
    if (size + row.bytes + 1024 > PART_LIMIT) { groups.push([]); size = manifestBytes + 65536; }
    groups.at(-1).push(row);
    size += row.bytes + 1024;
  }
  return groups;
}

export function validateBackupAudio(manifest, name, bytes, checksum) {
  const row = manifest.sessions.find(row => row.path === name);
  if (!row || row.bytes !== bytes || row.checksum !== checksum) {
    throw Error('Checksum failed for ' + (row?.title || name));
  }
  return row;
}
