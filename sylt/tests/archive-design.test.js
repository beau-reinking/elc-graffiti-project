import test from 'node:test';
import assert from 'node:assert/strict';
import { resizeClip, moveClip } from '../src/archive/clip-selection.js';
import { sessionDurationFor, sessionTimeMarkup, selectedWaveform } from '../src/archive/presentation.js';
import { backupRow, validateManifest } from '../src/archive/backup-contract.js';
import { sharedCopyValue } from '../src/practice-view.js';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

test('waveform handles cannot cross or leave the session while allowing full-session listening', () => {
  for (const duration of [.005, 2.00125, 70, 3600]) {
    const selection = { start: 0, end: Math.min(30, duration) };
    for (const edge of ['start', 'end']) for (const position of [-100, 0, .123, 10, 60, duration, 9000]) {
      const result = resizeClip(selection, edge, position, duration);
      assert.ok(result.start >= 0 && result.end <= duration);
      assert.ok(result.end > result.start && result.end - result.start <= duration);
    }
  }
});
test('moving a highlight preserves its length and clamps at either end of an hour-long recording', () => {
  for (const position of [-20, 0, .123, 62.357, 3540, 3600, 4000]) {
    const result = moveClip({ start: 10, end: 70 }, position, 3600);
    assert.ok(result.start >= 0 && result.end <= 3600);
    assert.ok(Math.abs(result.end - result.start - 60) < .000001);
    assert.ok(result.end - result.start <= 60.000001);
  }
});
test('post time uses full-session metadata and never mistakes clip length for session length', () => {
  const post = { actor: 'owner', value: { sessionId: 's', duration: 30 } };
  assert.equal(sessionDurationFor(post), undefined);
  assert.equal(sessionDurationFor({ ...post, value: { ...post.value, sessionDuration: 1800 } }), 1800);
  assert.equal(sessionDurationFor(post, [{ actor: 'owner', value: { type: 'practice-session', sessionId: 's', duration: 200 } }]), 200);
  assert.equal(sessionDurationFor(post, [{ actor: 'other', value: { type: 'practice-session', sessionId: 's', duration: 200 } }]), undefined);
  assert.equal(sessionTimeMarkup(undefined), '');
  assert.match(sessionTimeMarkup(1800), /<strong>30<\/strong><span>min/);
});
test('a highlight waveform represents the selected part of the recording', () => {
  assert.deepEqual(selectedWaveform({ duration: 4, waveform: [.1,.2,.3,.4] }, { start: 2, end: 4 }), [.3,.4]);
  assert.deepEqual(selectedWaveform({ duration: 4 }, { start: 2, end: 4 }), []);
});
test('public copies retain the caption, session duration and selected waveform', () => {
  const value = sharedCopyValue({ value: { sessionId: 's', source: 'summary', duration: 20, sessionDuration: 1800,
    caption: 'A small breakthrough', clipWaveform: [.1,.2] } }, 'media', { name: 'Player' }, 'operation');
  assert.equal(value.caption, 'A small breakthrough');
  assert.equal(value.duration, 20); assert.equal(value.sessionDuration, 1800);
  assert.deepEqual(value.clipWaveform, [.1,.2]);
  assert.equal(value.favorite, undefined);
});
test('backup metadata round-trips notes and personal favorites while accepting older manifests', () => {
  const actor = 'owner', row = { id: crypto.randomUUID(), actor, title: 'Practice', duration: 2, frames: 16000,
    sampleRate: 8000, createdAt: 1, updatedAt: 2, bytes: 2000, checksum: 'a'.repeat(64), revision: 1,
    waveform: [.1], notes: 'Keep this phrase', favorite: true };
  const manifest = { format: 'thistake-audio-backup', version: 1, actor, id: crypto.randomUUID(), sessions: [backupRow(row, 'folder')] };
  assert.equal(validateManifest(manifest, actor).sessions[0].notes, row.notes);
  assert.equal(manifest.sessions[0].favorite, true);
  delete manifest.sessions[0].notes; delete manifest.sessions[0].favorite;
  assert.doesNotThrow(() => validateManifest(manifest, actor));
  manifest.sessions[0].notes = 'x'.repeat(2001);
  assert.throws(() => validateManifest(manifest, actor), /invalid recording metadata/);
});

const mainSource = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
const sharedPost = { actor: 'player', url: 'post', allowed: null, value: { type: 'public', title: 'Saved phrase',
  sessionId: 'session', sessionDuration: 1800, duration: 30, caption: 'Remember this ending.',
  media: 'clip', mediaType: 'audio/ogg', displayName: 'Player', createdAt: 1 } };
test('the feed places audio to the left of session time, followed by notes', () => {
  const source = mainSource.split('\n').find(line => line.startsWith('function postCard('));
  const render = vm.runInNewContext('(' + source + ')', {
    profile: () => ({ name: 'Player' }), me: () => 'viewer', avatar: () => '', e: String, icon: () => '',
    date: () => 'Today', duration: () => '0:30', archiveWave: () => '<span>Selected waveform</span>',
    commentsFor: () => [], likeButton: () => '', workspace: false, state: { objects: [] },
    sessionDurationFor, sessionTimeMarkup,
  });
  const html = render(sharedPost), positions = ['<h3>Saved phrase', 'class="player"', 'archive-session-time', 'archive-post-note'].map(text => html.indexOf(text));
  assert.ok(positions.every((value, i) => value >= 0 && (!i || value > positions[i - 1])));
  assert.match(html, /<strong>30<\/strong><span>min/); assert.match(html, /class="duration">0:30/);
});
test('public pages keep the post hierarchy and omit unknown full-session times on older posts', async () => {
  const source = mainSource.split('\n').find(line => line.startsWith('async function publicPage('));
  const app = { innerHTML: '' }, player = { innerHTML: '' };
  const render = vm.runInNewContext('(' + source + ')', {
    app, e: String, icon: () => '', brand: () => 'ThisTake', refreshIcons() {}, date: () => 'Today',
    readPublic: async () => sharedPost, readPublicMedia: async () => new Blob(['audio']),
    archiveWave: () => '<span>Selected waveform</span>', document: { querySelector: () => player }, location: { pathname: '/' }, URL: { createObjectURL: () => 'blob:preview' },
    sessionDurationFor, sessionTimeMarkup,
  });
  await render('post');
  const positions = ['<h1>Saved phrase', 'archive-session-time', 'id="public-player"', 'archive-post-note'].map(text => app.innerHTML.indexOf(text));
  assert.ok(positions.every((value, i) => value >= 0 && (!i || value > positions[i - 1])));
  const duration = sharedPost.value.sessionDuration; delete sharedPost.value.sessionDuration;
  try { await render('post'); assert.ok(!app.innerHTML.includes('archive-session-time')); }
  finally { sharedPost.value.sessionDuration = duration; }
});
