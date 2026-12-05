import { byNewest } from './domain.js';

// Archive posts carry the selected media; their source is a metadata-only summary.
export function sharingSource(post, objects) {
  if (post.value.sessionId && ['shared', 'public'].includes(post.value.type)) return post;
  return post.value.type === 'practice' ? post : objects.find(row => row.url === post.value.source);
}
export function shareOperationId(source, isPublic, fallback) {
  const operation = source.value.operationId;
  return source.value.sessionId && /^archive-share:.+:(friends|public)$/.test(operation || '')
    ? operation.replace(/:(friends|public)$/, isPublic ? ':public' : ':friends') : fallback;
}
export function sharingVersions(source, objects, actor) {
  return objects.filter(row => row.actor === actor && ['shared', 'public'].includes(row.value.type) &&
    (source.value.sessionId
      ? row.value.operationId === shareOperationId(source, row.value.type === 'public', source.value.operationId)
      : row.value.source === source.url));
}
export function sharedCopyValue(source, media, profile, operationId) {
  const value = source.value;
  return {
    source: value.sessionId ? value.source : source.url,
    ...(value.sessionId ? { sessionId: value.sessionId } : {}),
    title: value.title, caption: value.caption, media, mediaType: value.mediaType,
    ...(Number.isFinite(value.sessionDuration) ? { sessionDuration: value.sessionDuration } : {}),
    ...(Array.isArray(value.clipWaveform) ? { clipWaveform: value.clipWaveform } : {}),
    duration: value.duration, displayName: profile.name, instrument: profile.instrument || '', operationId,
  };
}
export function latestPractice(objects, localRows, actor) {
  const removed = new Set(objects.filter(row => row.actor === actor && row.value.type === 'session-removal').map(row => row.value.sessionId));
  return objects.filter(row => row.actor === actor &&
    (row.value.type === 'practice' || (row.value.type === 'practice-session' && !removed.has(row.value.sessionId))))
    .map(row => {
      const local = localRows.find(entry => entry.id === row.value.sessionId);
      return local ? { ...row, value: { ...row.value, title: local.title } } : row;
    }).sort(byNewest)[0];
}
