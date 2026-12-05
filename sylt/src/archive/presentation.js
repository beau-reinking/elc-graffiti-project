export function sessionDurationFor(post, objects = []) {
  const value = post.value;
  if (!value.sessionId) return undefined;
  const duration = value.sessionDuration ?? objects.find(row => row.actor === post.actor &&
    row.value.type === 'practice-session' && row.value.sessionId === value.sessionId)?.value.duration;
  return Number.isFinite(duration) && duration > 0 && duration <= 3600.01 ? duration : undefined;
}

export function sessionTimeMarkup(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  const minutes = Math.floor(seconds / 60), remainder = Math.floor(seconds % 60);
  return `<div class="archive-session-time"><strong>${minutes || remainder}</strong><span>${minutes ? 'min' + (remainder ? ' ' + remainder + ' sec' : '') : 'sec'}</span></div><p class="archive-session-label">practice session</p>`;
}

export function selectedWaveform(row, selection) {
  const wave = row.waveform || [];
  if (!wave.length) return [];
  const count = Math.min(120, Math.max(1, Math.ceil(selection.end - selection.start)));
  return Array.from({ length: count }, (_, index) => wave[Math.min(wave.length - 1,
    Math.floor((selection.start + (index + .5) / count * (selection.end - selection.start)) / row.duration * wave.length))] || 0);
}
