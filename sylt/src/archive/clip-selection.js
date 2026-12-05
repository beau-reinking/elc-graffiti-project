const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
// Preview any interval within the session; sharing enforces its separate sixty-second limit.
export function resizeClip(selection, edge, value, duration) {
  const gap = Math.min(0.01, duration);
  return edge === 'start'
    ? { start: clamp(value, 0, selection.end - gap), end: selection.end }
    : { start: selection.start, end: clamp(value, selection.start + gap, duration) };
}

export function moveClip(selection, start, duration) {
  const width = Math.min(duration, selection.end - selection.start);
  const next = clamp(start, 0, duration - width);
  return { start: next, end: Math.min(duration, next + width) };
}
