import { AutomaticFolderSaving } from './automatic-folder.js';
import { chooseDirectory, microphoneOptions, allowMicrophoneChoices, prepareSelection } from './interactions.js';
import * as store from './store.js';
import { ArchiveRecorder, requestPersistence, recoverRecording } from './recorder.js';
import { ArchiveService, mergeLocalSummaries } from './service.js';
import { BackupService, downloadBlob, staging } from './backups.js';
import { reminderDue } from './wav.js';
import { practicePoints } from '../practice-points.js';
import { resizeClip, moveClip } from './clip-selection.js';
import { sessionTimeMarkup } from './presentation.js';

const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const size = bytes => (bytes / 1048576).toFixed(1) + ' MiB';
const length = seconds => Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
const symbol = name => `<i data-lucide="${name}" class="icon" aria-hidden="true"></i>`;
const preciseTime = seconds => length(Math.round(seconds * 100) / 100) + '.' + String(Math.round(seconds * 100) % 100).padStart(2, '0');
function drawWave(canvas, wave, start = 0, end = 1, normalize = false) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d'), { width, height } = canvas;
  ctx.clearRect(0, 0, width, height); ctx.fillStyle = '#73865b';
  const peak = normalize ? Math.max(.001, ...wave.slice(Math.floor(start * wave.length), Math.max(1, Math.ceil(end * wave.length)))) : 1;
  for (let x = 3; x < width; x += 6) {
    const index = Math.min(wave.length - 1, Math.floor((start + x / width * (end - start)) * wave.length));
    const amplitude = Math.max(1, Math.min(height * .42, (wave[index] || 0) / peak * height * (normalize ? .42 : 1.5)));
    ctx.beginPath(); ctx.roundRect(x, height / 2 - amplitude, 3, amplitude * 2, 1.5); ctx.fill();
  }
}
const flow = (step, skipShare = false) => `<ol class="archive-steps" aria-label="Recording progress">${['Get ready', 'Record', 'Clip', 'Share', 'Finish'].map((label, index) => {
  const skipped = skipShare && index === 3;
  return `<li${index === step ? ' aria-current="step"' : ''} class="${skipped ? 'is-skipped' : index < step ? 'is-complete' : ''}"><span aria-hidden="true">${skipped ? '–' : index < step ? '✓' : index + 1}</span>${label}${skipped ? '<span class="visually-hidden"> skipped</span>' : ''}</li>`;
}).join('')}</ol>`;

export class ArchiveUI {
  constructor(host) {
    this.host = host; this.rows = []; this.preferences = {}; this.urls = []; this.busy = false;
    document.addEventListener('click', event => {
      const button = event.target.closest('[data-archive-action]');
      if (!button || button.disabled) return;
      const repo = this.repo;
      this.action(button).catch(error => { if (this.repo === repo) this.error(error); });
    });
    document.addEventListener('submit', event => {
      if (!['archive-edit', 'archive-share-form'].includes(event.target.id)) return;
      event.preventDefault();
      const repo = this.repo;
      const task = event.target.id === 'archive-edit' && event.submitter?.value === 'share'
        ? this.reviewShare(event.target) : this.save(event.target, event.target.id === 'archive-share-form' && event.submitter?.value !== 'private');
      task.catch(error => { if (this.repo === repo) this.error(error); });
    });
    document.addEventListener('click', event => { if (!event.target.closest('.archive-share-anchor')) this.hideShareHelp(); });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && document.querySelector('#archive-share-help:not([hidden])')) {
        event.preventDefault(); event.stopImmediatePropagation(); this.hideShareHelp();
      }
    }, true);
    window.addEventListener('focus', () => this.flushAutomaticFolder({ verify: true }).catch(() => {}));
    window.addEventListener('beforeunload', event => {
      if (this.busy || this.recorder) { event.preventDefault(); event.returnValue = ''; }
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.recorder) this.host.toast('Keep the recording tab open. Device sleep can interrupt capture.');
    });
  }
  current() { return !!this.repo && this.host.state().repo === this.repo; }
  async refresh(objects) {
    const repo = this.host.state().repo;
    if (!repo) return objects;
    if (this.repo !== repo) {
      this.dispose();
      this.repo = repo;
      const currentRepo = repo;
      this.service = new ArchiveService(repo, () => this.host.state().repo === currentRepo);
      this.backups = new BackupService(repo.actor, () => this.host.state().repo === currentRepo);
      this.resetAutomaticFolder();
    }
    try {
      const rows = await store.sessions(repo.actor);
      const preferences = await store.settings(repo.actor);
      if (!this.current()) return objects;
      this.rows = rows; this.preferences = preferences;
      queueMicrotask(() => this.flushAutomaticFolder().catch(() => {}));
      return mergeLocalSummaries(objects, rows, repo.actor);
    } catch (error) {
      if (this.current()) this.storageError = error.message;
      return objects;
    }
  }
  resetAutomaticFolder() {
    this.automaticFolder?.dispose();
    const repo = this.repo;
    if (!repo) return;
    const automatic = new AutomaticFolderSaving(repo.actor, this.backups,
      () => this.host.state().repo === repo && this.automaticFolder === automatic,
      { onStatus: () => this.updateAutomaticFolderDisplay() });
    this.automaticFolder = automatic;
  }
  folderStatusContents() {
    const state = this.automaticFolder?.status || { kind: 'unconfigured' }, configured = !!this.preferences.backupFolder;
    const enabled = configured && this.preferences.automaticFolderSaving !== false;
    let message = 'Choose a recording folder once. Future saves will also be written there automatically while ThisTake is open.';
    if (configured) message = enabled ? 'Automatic folder saving is ready.' : 'Automatic folder saving is off. Existing folder copies are kept.';
    if (state.kind === 'saving') message = 'Saving automatically to ' + (state.folder || this.preferences.backupFolder?.name || 'your folder') + '…';
    if (state.kind === 'saved') message = 'Automatically saved to ' + state.folder + '. File copies checked.';
    if (state.kind === 'access-needed') message = 'Folder access needs to be reconnected. Your recordings are saved on this browser and waiting for their folder copies.';
    if (state.kind === 'pending') message = 'Folder copy pending. Your recordings are saved on this browser. ' + (state.message || 'Reconnect or retry when the folder is available.');
    if (state.kind === 'off') message = 'Automatic folder saving is off. Existing folder copies are kept.';
    return `<p role="status" data-auto-folder-status>${escape(message)}</p>
      <div class="actions"><button type="button" class="outline" data-archive-action="auto-folder-connect">${configured ? 'Reconnect recording folder' : 'Choose recording folder'}</button>
      ${configured ? '<button type="button" class="text-btn" data-archive-action="auto-folder-change">Change folder</button>' : ''}
      ${enabled ? '<button type="button" class="text-btn" data-archive-action="auto-folder-off">Turn off automatic folder saving</button>' : ''}
      ${enabled && state.kind === 'pending' ? '<button type="button" class="outline" data-archive-action="auto-folder-retry">Retry folder saving</button>' : ''}</div>`;
  }
  folderStatusMarkup() {
    return typeof window.showDirectoryPicker === 'function' ? `<section class="automatic-folder" aria-label="Automatic folder saving" data-auto-folder-panel>${this.folderStatusContents()}</section>` : '';
  }
  updateAutomaticFolderDisplay() {
    if (!this.pickingFolder) {
      const markup = this.folderStatusContents();
      for (const panel of document.querySelectorAll('[data-auto-folder-panel]')) {
        if (panel.dataset.statusMarkup !== markup) { panel.innerHTML = markup; panel.dataset.statusMarkup = markup; }
      }
    }
    const pending = this.rows.filter(row => row.state === 'archived' && !row.fileRemoved && row.backedUpRevision !== row.revision);
    for (const count of document.querySelectorAll('[data-backup-count]')) count.textContent = pending.length;
    for (const bytes of document.querySelectorAll('[data-backup-bytes]')) bytes.textContent = size(pending.reduce((sum, row) => sum + row.bytes, 0));
  }
  async flushAutomaticFolder({ force = false, signal, onProgress, verify = false } = {}) {
    const automatic = this.automaticFolder, repo = this.repo;
    if (!automatic || !this.current() || (!force && (this.busy || this.recorder || this.previewJob || this.pickingFolder || this.autoChecking))) return automatic?.status;
    this.autoChecking = (this.autoChecking || 0) + 1;
    try {
      const result = await automatic.run({ signal, onProgress, verify });
      if (this.automaticFolder === automatic && this.repo === repo) {
        const rows = await store.sessions(repo.actor), preferences = await store.settings(repo.actor);
        if (this.automaticFolder === automatic && this.current()) { this.rows = rows; this.preferences = preferences; this.updateAutomaticFolderDisplay(); }
      }
      return result;
    } finally { if (this.automaticFolder === automatic) this.autoChecking = Math.max(0, this.autoChecking - 1); }
  }
  async connectAutomaticFolder(button, change = false) {
    if (this.pickingFolder || this.busy || !this.current()) return;
    const repo = this.repo, view = document.querySelector('[role="dialog"]');
    this.pickingFolder = true; button.disabled = true;
    try {
      let handle = !change && this.preferences.backupFolder;
      if (handle) {
        // Invoke directly in this click; background copying never requests access.
        const permission = await handle.requestPermission({ mode: 'readwrite' });
        if (permission !== 'granted') { this.automaticFolder.publish({ kind: 'access-needed' }); return; }
        if (this.repo !== repo) return;
        await store.patchSettings(repo.actor, { automaticFolderSaving: true, autoFolderId: crypto.randomUUID() });
      } else {
        handle = await this.backups.chooseFolder();
        if (!handle || this.repo !== repo) return;
      }
      const preferences = await store.settings(repo.actor);
      if (this.repo !== repo) return;
      this.preferences = preferences;
      this.resetAutomaticFolder(); this.pickingFolder = false;
      await this.flushAutomaticFolder({ force: true, verify: true });
      if (this.repo === repo && (!view || view.isConnected)) this.updateAutomaticFolderDisplay();
    } finally { this.pickingFolder = false; if (button.isConnected) button.disabled = false; if (this.repo === repo) this.updateAutomaticFolderDisplay(); }
  }
  releaseURLs() { for (const url of this.urls) URL.revokeObjectURL(url); this.urls = []; }
  url(blob) { const url = URL.createObjectURL(blob); this.urls.push(url); return url; }
  cancelPreview() { this.previewJob?.controller.abort(); }
  modal(title, markup, view = '') {
    this.cancelPreview();
    this.host.showModal(title, markup + '<p id="archive-error" class="error" role="alert" hidden></p>', {
      cleanup: () => { this.cancelPreview(); this.microphoneSetup?.dispose(); this.microphoneSetup = null; this.releaseURLs(); this.releaseSessionPlayback(); },
    });
    const dialog = document.querySelector('[role="dialog"]');
    dialog?.classList.add('archive-dialog');
    if (view) dialog?.classList.add('archive-' + view);
  }
  error(error) {
    if (!this.current()) return;
    const holder = document.querySelector('#archive-error');
    if (holder) { holder.hidden = false; holder.textContent = error.message; }
    else this.host.toast(error.message || 'The local archive is unavailable.');
  }
  libraryMarkup() {
    const saved = this.rows.filter(row => row.state === 'archived' && !row.fileRemoved);
    const drafts = this.rows.filter(row => row.state !== 'archived' && row.frames > 0);
    const pending = saved.filter(row => row.backedUpRevision !== row.revision);
    return `<section class="local-archive" aria-label="Local audio archive">
      <div class="section-head"><h2>Audio archive</h2><button class="outline" data-archive-action="backups">Back up / restore</button></div>
      ${this.folderStatusMarkup()}
      <p class="form-note">Saved on this browser · ${size(saved.reduce((sum, row) => sum + (row.bytes || 0), 0))} · <span data-backup-count>${pending.length}</span> awaiting backup.
      Clearing site data removes local recordings. Download backups to keep copies.</p>
      ${this.storageError ? `<p class="error">${escape(this.storageError)}</p>` : ''}
      ${drafts.map(row => `<article class="archive-row"><div><strong>${escape(row.title || 'Interrupted practice')}</strong>
        <p>${length(row.duration)} retained · ${row.recovered ? 'Recovered' : 'Ready to resume saving'}</p></div>
        <button class="outline" data-archive-action="edit" data-session="${row.id}">Resume saving</button>
        <button class="text-btn" data-archive-action="delete" data-session="${row.id}">Delete local</button></article>`).join('')}
      ${saved.map(row => `<article class="archive-row"><div><strong>${row.favorite ? '<span class="archive-favorite-mark" aria-label="Favorite">★ </span>' : ''}${escape(row.title)}</strong>
        <p>${length(row.duration)} · ${size(row.bytes)} · ${row.syncPending ? 'Points pending sync' : 'Session synced'} ·
        ${row.backedUpRevision === row.revision ? (row.backupVerified ? 'Verified backup' : 'Backed up') : 'Awaiting backup'}</p></div>
        <div class="actions"><button class="outline" data-archive-action="play" data-session="${row.id}">Play</button>
        <button class="outline" data-archive-action="edit" data-session="${row.id}">Edit / share clip</button>
        <button class="text-btn" data-archive-action="download" data-session="${row.id}">Download</button>
        <button class="text-btn" data-archive-action="delete" data-session="${row.id}">Delete local</button>
        <button class="text-btn" data-archive-action="remove-synced" data-session="${row.id}">Remove synced session</button>
        ${row.removed ? '<span>Synced session removed</span>' : ''}</div></article>`).join('')}
      ${!saved.length && !drafts.length ? '<p>Your longer audio practices will appear here.</p>' : ''}
    </section>`;
  }
  reminderMarkup() {
    if (!reminderDue(this.rows, this.preferences)) return '';
    const pending = this.rows.filter(row => row.state === 'archived' && row.backedUpRevision !== row.revision);
    return `<aside class="archive-reminder" role="status"><span>${pending.length} recordings awaiting backup ·
      ${size(pending.reduce((sum, row) => sum + row.bytes, 0))}</span>
      <button class="outline" data-archive-action="backups">Back up</button>
      <button class="text-btn" data-archive-action="snooze">Remind me later</button></aside>`;
  }
  async start() {
    if (!this.current()) throw Error('Sign in before recording.');
    if (this.busy || this.recorder) throw Error('Finish the current audio session first.');
    const repo = this.repo, originView = document.querySelector('[role="dialog"]');
    const active = () => this.repo === repo && this.current() && (!originView || originView.isConnected);
    // Fail before offering microphone capture when the browsing context blocks OPFS.
    await store.checkCaptureStorage(repo.actor);
    if (!active()) return;
    const persisted = await navigator.storage.persisted();
    const devices = await navigator.mediaDevices?.enumerateDevices().catch(() => []) || [];
    if (!active()) return;
    this.modal('01 / Get ready', `${flow(0)}
      <div class="archive-intro">${symbol('mic')}<p>A few chords or a whole rehearsal.<br><strong>Record up to one hour.</strong></p></div>
      <p class="archive-lead">Keep your full session privately. Choose a highlight to share when you’re ready.</p>
      <label for="archive-microphone">Microphone</label><select id="archive-microphone"><option value="">Browser default</option>
      ${microphoneOptions(devices).map(device => `<option value="${escape(device.id)}">${escape(device.label)}</option>`).join('')}</select>
      <div class="actions"><button class="outline" data-archive-action="microphone-access">Enable microphone choices</button><button class="text-btn" data-archive-action="microphone-refresh">Refresh microphones</button></div>
      <p id="microphone-choice-status" role="status">If only Browser default appears, enable microphone access to reveal available inputs.</p>
      <details class="archive-settings"><summary>Storage & recording tips</summary>
      ${this.folderStatusMarkup()}
      <p class="form-note">Bluetooth headphones can change playback quality when their microphone opens. Choose your built-in microphone to keep listening through your headphones.</p>
      <p id="persistence-status">${persisted ? 'Archive storage protection is enabled.' :
        'Storage protection reduces automatic cleanup. Clearing site data still deletes local recordings.'}</p>
      ${!persisted ? '<button class="outline" data-archive-action="persistence">Protect archive storage</button>' : ''}
      </details><p class="archive-local-note">${symbol('lock-keyhole')}Only you can access your full recording. Keep this tab open while recording.</p>
      <div class="archive-footer"><button class="text-btn" data-action="close">Cancel</button>
      <button class="primary" data-archive-action="begin">${symbol('mic')}Start recording</button></div>`, 'setup');
    const setup = { controller: new AbortController() };
    const refresh = () => this.refreshMicrophones().catch(error => this.error(error));
    setup.dispose = () => { setup.controller.abort(); navigator.mediaDevices?.removeEventListener('devicechange', refresh); };
    this.microphoneSetup = setup;
    navigator.mediaDevices?.addEventListener('devicechange', refresh);
  }
  async refreshMicrophones(devices) {
    const setup = this.microphoneSetup, select = document.querySelector('#archive-microphone');
    if (!setup || !select) return;
    const revision = setup.refreshRevision = (setup.refreshRevision || 0) + 1;
    let available;
    try { available = devices || await navigator.mediaDevices.enumerateDevices(); }
    catch (error) { if (this.microphoneSetup === setup && setup.refreshRevision === revision) throw error; return; }
    if (this.microphoneSetup !== setup || setup.refreshRevision !== revision || setup.controller.signal.aborted || !select.isConnected) return;
    const previous = select.value, options = microphoneOptions(available);
    select.innerHTML = '<option value="">Browser default</option>' + options.map(device => `<option value="${escape(device.id)}">${escape(device.label)}</option>`).join('');
    select.value = options.some(device => device.id === previous) ? previous : '';
    const status = document.querySelector('#microphone-choice-status');
    status.textContent = previous && !select.value ? 'The selected microphone disconnected. Choose another input before recording.' :
      options.length ? 'Microphone list updated. Choose an input, then start recording.' : 'No additional microphones are exposed yet. Enable microphone choices, or check your system’s audio input devices.';
  }
  async enableMicrophoneChoices(button) {
    const setup = this.microphoneSetup;
    if (!setup) return;
    button.disabled = true;
    document.querySelector('#microphone-choice-status').textContent = 'Allow microphone access in the browser prompt. The microphone will stop immediately after checking devices.';
    try {
      const devices = await allowMicrophoneChoices(navigator.mediaDevices, setup.controller.signal);
      if (devices && this.microphoneSetup === setup) await this.refreshMicrophones(devices);
    } catch (error) {
      if (this.microphoneSetup !== setup || setup.controller.signal.aborted) return;
      if (error.name === 'NotAllowedError') throw Error('Microphone access was declined. Allow access in the browser site settings, then refresh microphones.');
      throw error;
    } finally { if (button.isConnected) button.disabled = false; }
  }
  async begin() {
    if (this.recorder) throw Error('A recording is already active.');
    const repository = this.repo;
    const deviceId = document.querySelector('#archive-microphone')?.value;
    this.captureError = null;
    let dismissed = false;
    const recorder = new ArchiveRecorder(repository.actor, update => {
      if (this.repo !== repository || !this.current() || dismissed || this.recorder !== recorder) return;
      if (update.error) { this.captureError = update.error; this.error(Error(update.error)); }
      const stage = document.querySelector('#archive-capture-status');
      const finish = document.querySelector('[data-archive-action="finish"]');
      if (update.state) {
        const labels = { preparing: 'Preparing audio capture…', 'awaiting-permission': 'Allow microphone access in your browser to continue. You can cancel while waiting.',
          recording: 'Microphone active · Up to one hour · Keep this tab open.', finishing: 'Finishing your recording…' };
        if (stage && labels[update.state]) stage.textContent = labels[update.state];
        document.querySelector('.archive-capture-display')?.setAttribute('data-state', update.state);
        const stateLabel = document.querySelector('#archive-recording-label');
        if (stateLabel) stateLabel.textContent = update.state === 'recording' ? 'Recording' : update.state === 'finishing' ? 'Finishing' : 'Getting ready';
        if (finish) {
          finish.textContent = update.state === 'recording' ? 'Finish recording' : update.state === 'finishing' ? 'Finishing…' : 'Cancel recording';
          finish.disabled = update.state === 'finishing';
        }
        const title = document.querySelector('#dialog-title');
        if (title) title.textContent = update.state === 'recording' ? '02 / Record your practice' : update.state === 'finishing' ? '02 / Finishing your practice' : '02 / Starting your practice';
      }
      if (Number.isFinite(update.duration)) {
        const timer = document.querySelector('#archive-timer');
        if (timer) timer.textContent = length(update.duration);
      }
      if (update.complete) {
        this.recorder = null;
        if (update.stopped) this.edit(update.stopped).catch(error => this.error(error));
        else {
          const body = document.querySelector('#archive-capture-controls');
          if (body) body.innerHTML = '<button class="primary" data-archive-action="begin">Try recording again</button><button class="text-btn" data-action="close">Close</button>';
          if (stage) stage.textContent = update.error ? 'Recording could not be completed.' : 'Recording cancelled. No audio was saved.';
          const title = document.querySelector('#dialog-title');
          if (title) title.textContent = update.error ? '02 / Recording unavailable' : '02 / Recording cancelled';
        }
      }
    });
    this.recorder = recorder;
    this.host.stopPlayback();
    this.modal('02 / Starting your practice', `${flow(1)}
      <div class="archive-capture-display" data-state="preparing"><div class="archive-recording-label" id="archive-recording-label">Getting ready</div>
      <p id="archive-timer" class="archive-timer" aria-label="Recording duration">0:00</p><span class="archive-capture-line" aria-hidden="true"></span></div>
      <p id="archive-capture-status" class="archive-lead" role="status">Preparing audio capture…</p>
      <div id="archive-capture-controls" class="archive-capture-controls"><button class="primary" data-archive-action="finish">Cancel recording</button></div>
      <p class="archive-local-note">${symbol('lock-keyhole')}Closing this window stops recording and keeps the captured audio as a draft.</p>`, 'capture');
    this.host.setModalCleanup(() => {
      dismissed = true;
      if (this.recorder === recorder) { this.recorder = null; recorder.finish(); }
      this.releaseURLs();
    });
    await recorder.start({ deviceId });
    if (this.repo !== repository) await recorder.finish();
  }
  async edit(row) {
    if (!this.current()) return;
    if (this.busy) throw Error('Wait for the current save to finish.');
    const repo = this.repo;
    if (row.state === 'recording' || row.state === 'draft') row = await recoverRecording(row);
    if (this.repo !== repo || !this.current()) return;
    this.editing = row;
    this.previewed = false; this.prepared = null;
    const draftSelection = row.editorDraftSelection || row.selection;
    const end = draftSelection?.end ?? row.duration;
    const start = draftSelection?.start ?? 0;
    this.highlightSelected = row.editorDraftHighlightSelected ?? row.highlightSelected ?? !!draftSelection;
    this.modal('03 / Make it yours', `${flow(2)}
      ${this.captureError ? `<p class="error">${escape(this.captureError)}</p>` : ''}
      <form id="archive-edit"><section class="archive-edit-controls" aria-label="Edit your practice">
        <div class="archive-field-heading"><label for="archive-title">Title</label><button type="button" class="archive-favorite" data-archive-action="favorite" aria-pressed="${row.editorDraftFavorite ?? row.favorite ?? false}" aria-label="Favorite this practice"><span aria-hidden="true">☆</span> Favorite</button></div>
        <input id="archive-title" name="title" maxlength="120" value="${escape(row.editorDraftTitle ?? row.title)}" placeholder="What are you working on?">
        <input type="hidden" name="favorite" value="${row.editorDraftFavorite ?? row.favorite ?? false}">
        <label for="archive-notes">Note <span class="archive-optional">Optional · included in your post</span></label>
        <textarea id="archive-notes" name="notes" maxlength="2000" placeholder="A small breakthrough, something to try next time…">${escape(row.editorDraftNotes ?? row.notes ?? '')}</textarea>
        <label for="archive-session-player">Listen to your full session</label>
        <audio id="archive-session-player" controls preload="metadata" aria-label="Full session playback"></audio>
        <p id="archive-session-status" class="archive-help" role="status">Loading your recording…</p>
        <div class="archive-highlight-heading"><h3>Choose a highlight</h3><span>${length(row.duration)} full session</span></div>
        <p class="archive-help" id="archive-trim-help">Drag the handles to choose up to 60 seconds. Drag inside the selection to move it. Click elsewhere to jump.</p>
        <div class="archive-trimmer" id="archive-trimmer">
          <canvas id="archive-wave" width="720" height="120" role="img" aria-label="Full recording waveform"></canvas>
          <div class="archive-selection-window" aria-hidden="true"></div>
          <input id="archive-trim-start" class="archive-trim-range" type="range" min="0" max="${row.duration}" step="0.01" value="${start}" aria-label="Clip start" aria-describedby="archive-trim-help">
          <input id="archive-trim-end" class="archive-trim-range" type="range" min="0" max="${row.duration}" step="0.01" value="${end}" aria-label="Clip end" aria-describedby="archive-trim-help">
        </div>
        <input name="start" type="hidden" value="${start}"><input name="end" type="hidden" value="${end}">
        <div class="archive-trim-times"><span>Start <output id="archive-start-time">${length(start)}</output></span><strong id="archive-duration" role="status"></strong><span>End <output id="archive-end-time">${length(end)}</output></span></div>
        <div class="archive-preview-tools"><button class="text-btn archive-zoom" type="button" id="archive-zoom" aria-pressed="false">Zoom in on highlight</button>
        <button class="outline" type="button" data-archive-action="preview-selection">${symbol('play')}Preview highlight</button></div>
        <div id="clip-preparation" hidden aria-busy="false"><p id="clip-preparation-stage" role="status" aria-live="polite"></p><progress id="clip-preparation-progress" max="1" aria-label="Clip preparation progress"></progress><button class="outline" type="button" data-archive-action="cancel-preview">Cancel preparation</button></div>
        <p id="clip-share-status" class="archive-help" role="status">Preview and play your highlight to continue to sharing.</p>
        <div id="archive-clip-preview"></div>
        <p id="archive-draft-status" class="form-note" role="status"></p>
        </section>
        <div class="archive-footer"><button type="button" class="archive-discard" data-archive-action="${row.state === 'archived' ? 'delete' : 'discard-draft'}" data-session="${row.id}">${symbol('trash-2')}${row.state === 'archived' ? 'Delete local recording' : 'Discard recording'}</button>
        <div class="archive-footer-actions"><button class="outline" type="submit" value="private" formnovalidate>${symbol('lock-keyhole')}Save privately</button>
        <div class="archive-share-anchor"><button class="primary" type="submit" value="share" id="archive-share" aria-describedby="clip-share-status" aria-disabled="true" aria-expanded="false" aria-controls="archive-share-help">Continue to sharing</button>
        <div id="archive-share-help" class="archive-share-help" role="status" aria-live="polite" hidden></div></div></div></div>
      </form>`, 'editor');
    this.captureError = null;
    const form = document.querySelector('#archive-edit');
    const clearError = () => { const holder = document.querySelector('#archive-error'); if (holder && form.isConnected) { holder.hidden = true; holder.textContent = ''; } };
    let pendingDraft = Promise.resolve();
    const persistDraft = () => {
      const metadata = { title: form.elements.title.value, notes: form.elements.notes.value, favorite: form.elements.favorite.value === 'true' };
      const changes = row.state === 'archived' ? { editorDraftTitle: metadata.title, editorDraftNotes: metadata.notes, editorDraftFavorite: metadata.favorite, editorDraftHighlightSelected: this.highlightSelected } : { ...metadata, highlightSelected: this.highlightSelected };
      try { const selection = this.interval(form); changes[row.state === 'archived' ? 'editorDraftSelection' : 'selection'] = selection; } catch {}
      const status = document.querySelector('#archive-draft-status'); if (status && form.isConnected) status.textContent = 'Saving draft…';
      pendingDraft = pendingDraft.then(async () => {
        const saved = await store.patchSession(repo.actor, row.id, { ...changes, updatedAt: Date.now() });
        if (this.repo === repo) {
          this.rows = this.rows.map(entry => entry.id === saved.id ? saved : entry);
          if (row.state !== 'archived') {
            const title = document.querySelector('.archive-row [data-session="' + row.id + '"]')?.closest('.archive-row')?.querySelector('strong');
            if (title) title.textContent = saved.title || 'Interrupted practice';
          }
        }
        if (this.repo === repo && form.isConnected && status) status.textContent = 'Draft saved on this browser.';
      }).catch(error => { if (this.repo === repo && form.isConnected) this.error(error); });
      this.draftWrites = pendingDraft;
      return pendingDraft;
    };
    const changed = async ({ selectionEdited = true } = {}) => {
      if (selectionEdited) this.highlightSelected = true;
      clearError(); this.cancelPreview();
      document.querySelector('#archive-clip-preview')?.querySelector('audio')?.pause();
      document.querySelector('#archive-clip-preview')?.replaceChildren();
      this.releaseURLs(); this.previewed = false; this.prepared = null;
      document.querySelector('#archive-share').setAttribute('aria-disabled', 'true'); this.hideShareHelp();
      document.querySelector('#clip-share-status').textContent = this.highlightSelected ? 'Choose up to 60 seconds, then preview and play your highlight to continue to sharing.' : 'Listen to the full session, then select a highlight of up to 60 seconds to share.';
      try {
        const selection = this.interval(form);
        document.querySelector('#archive-duration').textContent = (selection.end - selection.start).toFixed(2) + ' seconds selected';
      } catch (error) { document.querySelector('#archive-duration').textContent = error.message; }
      updateSelection();
      await persistDraft();
    };
    const updateSelection = () => {
      const selection = { start: Number(form.elements.start.value), end: Number(form.elements.end.value) };
      document.querySelector('#archive-start-time').textContent = preciseTime(selection.start);
      document.querySelector('#archive-end-time').textContent = preciseTime(selection.end);
      syncTrimmer(selection);
    };
    form.elements.title.oninput = form.elements.notes.oninput = () => { clearError(); persistDraft(); };
    const favorite = form.querySelector('[data-archive-action="favorite"]');
    favorite.onclick = () => {
      const pressed = favorite.getAttribute('aria-pressed') !== 'true';
      favorite.setAttribute('aria-pressed', pressed); favorite.querySelector('span').textContent = pressed ? '★' : '☆';
      form.elements.favorite.value = String(pressed); persistDraft();
    };
    favorite.querySelector('span').textContent = form.elements.favorite.value === 'true' ? '★' : '☆';
    form.elements.start.oninput = changed; form.elements.end.oninput = changed;
    const trimmer = document.querySelector('#archive-trimmer'), zoom = document.querySelector('#archive-zoom');
    const ranges = { start: document.querySelector('#archive-trim-start'), end: document.querySelector('#archive-trim-end') };
    let viewport = { start: 0, end: row.duration }, drag;
    const syncTrimmer = selection => {
      const width = viewport.end - viewport.start;
      trimmer.style.setProperty('--trim-start', Math.max(0, Math.min(100, (selection.start - viewport.start) / width * 100)) + '%');
      trimmer.style.setProperty('--trim-end', Math.max(0, Math.min(100, (selection.end - viewport.start) / width * 100)) + '%');
      for (const edge of ['start', 'end']) {
        ranges[edge].min = viewport.start; ranges[edge].max = viewport.end; ranges[edge].value = selection[edge];
        ranges[edge].setAttribute('aria-valuetext', preciseTime(selection[edge]) + ' into the session');
      }
      drawWave(document.querySelector('#archive-wave'), row.waveform || [], viewport.start / row.duration, viewport.end / row.duration);
    };
    const setSelection = selection => {
      form.elements.start.value = String(selection.start); form.elements.end.value = String(selection.end); changed();
    };
    for (const edge of ['start', 'end']) ranges[edge].oninput = () => {
      const selection = { start: Number(form.elements.start.value), end: Number(form.elements.end.value) };
      setSelection(resizeClip(selection, edge, Number(ranges[edge].value), row.duration));
    };
    const point = event => viewport.start + Math.max(0, Math.min(1, (event.clientX - trimmer.getBoundingClientRect().left) / trimmer.clientWidth)) * (viewport.end - viewport.start);
    trimmer.onpointerdown = event => {
      if (event.target.matches('input') || (event.pointerType === 'mouse' && event.button !== 0)) return;
      event.preventDefault();
      const selection = this.interval(form), time = point(event);
      const inside = time >= selection.start && time <= selection.end;
      const base = inside ? selection : moveClip(selection, time - (selection.end - selection.start) / 2, row.duration);
      drag = { time, selection: base }; trimmer.setPointerCapture(event.pointerId); setSelection(base);
    };
    trimmer.onpointermove = event => { if (drag) setSelection(moveClip(drag.selection, drag.selection.start + point(event) - drag.time, row.duration)); };
    trimmer.onpointerup = trimmer.onpointercancel = () => { drag = null; };
    zoom.onclick = () => {
      const selection = this.interval(form), isZoomed = zoom.getAttribute('aria-pressed') !== 'true';
      if (isZoomed) {
        const width = Math.min(row.duration, Math.max(15, (selection.end - selection.start) * 2));
        const start = Math.max(0, Math.min(row.duration - width, (selection.start + selection.end - width) / 2));
        viewport = { start, end: start + width };
      } else viewport = { start: 0, end: row.duration };
      zoom.setAttribute('aria-pressed', isZoomed); zoom.textContent = isZoomed ? 'Show full session' : 'Zoom in on highlight'; syncTrimmer(selection);
    };
    await changed({ selectionEdited: false });
    if (form.isConnected) form.elements.title.focus();
    try {
      const blob = await store.file(repo.actor, row.id, row.state === 'archived' ? 'ogg' : 'wav');
      if (!form.isConnected || this.repo !== repo) return;
      const player = form.querySelector('#archive-session-player');
      this.sessionPlayback = { player, url: URL.createObjectURL(blob) }; player.src = this.sessionPlayback.url;
      player.onplay = () => form.querySelector('#archive-clip-preview audio')?.pause();
      player.onerror = () => { if (form.isConnected) form.querySelector('#archive-session-status').textContent = 'Recording could not play. Close and reopen this practice to retry.'; };
      form.querySelector('#archive-session-status').textContent = 'Play or scrub through the session to find your favorite part.';
    } catch (error) { if (form.isConnected && this.repo === repo) form.querySelector('#archive-session-status').textContent = 'Could not load recording: ' + error.message; }
  }
  releaseSessionPlayback() {
    if (!this.sessionPlayback) return;
    this.sessionPlayback.player.pause(); this.sessionPlayback.player.removeAttribute('src'); this.sessionPlayback.player.load();
    URL.revokeObjectURL(this.sessionPlayback.url); this.sessionPlayback = null;
  }
  hideShareHelp() {
    const popup = document.querySelector('#archive-share-help'); if (popup) popup.hidden = true;
    document.querySelector('#archive-share')?.setAttribute('aria-expanded', 'false');
  }
  showShareHelp(form) {
    const actions = [], start = Number(form.elements.start.value), end = Number(form.elements.end.value);
    if (!form.elements.title.value.trim()) actions.push('Give your practice a title.');
    if (!this.highlightSelected) actions.push('Drag the waveform handles to select a highlight.');
    if (!Number.isFinite(end - start) || start < 0 || end <= start || end > this.editing.duration) actions.push('Choose a valid section within the recording.');
    else if (end - start > 60) actions.push(`Shorten the selection to 60 seconds or less (currently ${(end - start).toFixed(1)} seconds).`);
    if (this.previewJob) actions.push('Wait for highlight preparation to finish, or cancel it.');
    else if (!this.prepared) actions.push('Click Preview highlight to prepare your selection.');
    if (!this.previewed) actions.push('Press Play in the highlight preview to check what you’ll share.');
    if (!actions.length) { this.hideShareHelp(); return false; }
    const popup = document.querySelector('#archive-share-help');
    popup.innerHTML = '<strong>Before you share</strong><ol>' + actions.map(action => `<li>${escape(action)}</li>`).join('') + '</ol>';
    popup.hidden = false; document.querySelector('#archive-share').setAttribute('aria-expanded', 'true'); return true;
  }
  interval(form, sharing = false) {
    const start = Number(form.elements.start.value), end = Number(form.elements.end.value);
    if (!form.elements.start.value || !form.elements.end.value || !Number.isFinite(start) || !Number.isFinite(end) ||
        start < 0 || end <= start || (sharing && (!this.highlightSelected || end - start > 60)) || end > this.editing.duration + 0.000001) {
      throw Error(sharing ? 'Select a highlight of up to 60 seconds before sharing.' : 'Choose a valid interval within the recording.');
    }
    return { start, end };
  }
  async reviewShare(form) {
    if (this.showShareHelp(form)) return;
    const title = form.elements.title.value.trim();
    if (!title) { form.elements.title.focus(); throw Error('Give your practice a name.'); }
    if (!this.previewed || !this.prepared) throw Error('Preview and play your highlight before continuing to sharing.');
    const selection = this.interval(form, true), row = this.editing, profile = this.host.profile();
    const draft = { title, notes: form.elements.notes.value.trim(), favorite: form.elements.favorite.value === 'true', ...selection };
    await this.draftWrites;
    if (!this.current() || !form.isConnected) return;
    this.modal('04 / Share your highlight', `${flow(3)}
      <p class="archive-lead">One last look. Only your selected highlight will be shared.</p>
      <div class="archive-share-grid"><article class="archive-post-preview" aria-label="Post ready to share">
        <div class="archive-preview-person"><span class="avatar">${escape((profile.name || 'You').slice(0, 1))}</span><div><strong>${escape(profile.name || 'You')}</strong><span id="archive-review-audience">Friends</span></div></div>
        <h3>${escape(title)}</h3><div class="archive-media-row">
        <div class="archive-review-wave"><canvas id="archive-review-wave" width="480" height="160" role="img" aria-label="Selected highlight waveform"></canvas><span>${length(selection.end - selection.start)} highlight</span></div>
        <div class="archive-time-column">${sessionTimeMarkup(row.duration)}</div></div>
        <audio id="archive-share-preview" controls aria-label="Your selected highlight"></audio>
        ${draft.notes ? `<p class="archive-post-note">${escape(draft.notes)}</p>` : ''}
      </article><form id="archive-share-form" class="archive-share-options">
        ${Object.entries(draft).map(([key, value]) => `<input type="hidden" name="${key}" value="${escape(value)}">`).join('')}
        <fieldset class="archive-audiences"><legend>Who can listen?</legend>
        <label class="archive-audience-card" for="archive-audience-friends"><input id="archive-audience-friends" type="radio" name="audience" value="friends" checked><span><strong>Current friends</strong><span>${this.host.friends().length} ${this.host.friends().length === 1 ? 'friend' : 'friends'} · Default audience</span></span>${symbol('users-round')}</label>
        <details class="archive-public-option"><summary>Other sharing options</summary>
        <label for="archive-audience-public"><input id="archive-audience-public" type="radio" name="audience" value="public"${this.repo.demo ? ' disabled' : ''}><span>Anyone with a public link</span></label>
        <p class="archive-help">People outside ThisTake can listen and pass the link along.</p></details></fieldset>
        <p id="archive-share-description" class="archive-help" role="status"></p>
        ${this.repo.demo ? '<p class="archive-help">Public links are available when you sign in with a Graffiti account.</p>' : ''}
        <p class="archive-local-note">${symbol('lock-keyhole')}Your full recording stays on this browser. Your note is included with the highlight.</p>
        <button class="outline" type="submit" value="private" id="archive-review-private" formnovalidate>${symbol('lock-keyhole')}Save privately instead</button>
      </form></div>
      <div class="archive-footer"><button class="outline" data-archive-action="share-back">Back to clipping</button>
      <button class="primary" type="submit" form="archive-share-form" id="archive-confirm-share" aria-describedby="archive-share-description">${symbol('share-2')}Share with friends</button></div>`, 'share');
    const audio = document.querySelector('#archive-share-preview'); audio.src = this.url(this.prepared.blob);
    drawWave(document.querySelector('#archive-review-wave'), row.waveform || [], selection.start / row.duration, selection.end / row.duration, true);
    const shareForm = document.querySelector('#archive-share-form'), audience = shareForm.elements.audience, button = document.querySelector('#archive-confirm-share');
    const updateAudience = () => {
      const isPublic = audience.value === 'public';
      document.querySelector('#archive-review-audience').textContent = isPublic ? 'Public link' : 'Friends';
      button.textContent = isPublic ? 'Create public link' : 'Share with friends';
      button.disabled = !isPublic && !this.host.friends().length;
      document.querySelector('#archive-share-description').textContent = isPublic
        ? 'Anyone with the link can listen, including people outside ThisTake.'
        : this.host.friends().length ? 'Only your current friends can listen. Adding friends later won’t share this post with them.' : 'You have no friends to share with yet. Save privately, then add a friend.';
    };
    shareForm.addEventListener('change', updateAudience); updateAudience();
  }
  async previewSelection(button) {
    this.cancelPreview();
    const form = document.querySelector('#archive-edit');
    const row = this.editing, selection = this.interval(form), repo = this.repo;
    const job = { controller: new AbortController() }; this.previewJob = job;
    const current = () => this.previewJob === job && this.repo === repo && this.current() && this.editing === row && form.isConnected;
    const panel = document.querySelector('#clip-preparation'), stage = document.querySelector('#clip-preparation-stage');
    const bar = document.querySelector('#clip-preparation-progress'), hint = document.querySelector('#clip-share-status');
    const privateSave = form.querySelector('[value="private"]');
    const began = Date.now(); let label = row.state === 'archived' ? 'Loading the audio decoder' : 'Preparing selected WAV samples';
    const display = update => {
      if (!current()) return;
      if (update?.stage) label = update.stage;
      const seconds = Math.floor((Date.now() - began) / 1000);
      stage.textContent = label + ' · ' + seconds + 's elapsed' + (seconds >= 15 ? ' · Still working. First use may need to download the decoder; you can cancel and retry.' : '');
      if (Number.isFinite(update?.fraction)) bar.value = update.fraction;
      else if (update) bar.removeAttribute('value');
    };
    button.disabled = true; button.textContent = 'Preparing clip…'; privateSave.disabled = true;
    this.previewed = false; this.prepared = null; document.querySelector('#archive-share').setAttribute('aria-disabled', 'true'); this.hideShareHelp();
    document.querySelector('#archive-clip-preview').querySelector('audio')?.pause();
    document.querySelector('#archive-clip-preview').replaceChildren(); this.releaseURLs();
    panel.hidden = false; button.setAttribute('aria-busy', 'true'); bar.removeAttribute('value');
    hint.textContent = 'Sharing is unavailable while the selected clip is being prepared.';
    display(); const clock = setInterval(() => display(), 1000);
    try {
      const blob = await prepareSelection(signal => this.service.preview(row, selection.start, selection.end, { signal, onProgress: display }), job.controller);
      if (!current() || JSON.stringify(this.interval(form)) !== JSON.stringify(selection)) return;
      this.prepared = { blob, selection };
      const audio = document.createElement('audio'); audio.controls = true; audio.preload = 'metadata';
      audio.setAttribute('aria-label', 'Selected clip preview'); audio.src = this.url(blob);
      audio.onplaying = () => {
        if (this.prepared?.blob !== blob || !form.isConnected) return;
        this.previewed = true;
        const canShare = this.highlightSelected && selection.end - selection.start <= 60;
        document.querySelector('#archive-share').setAttribute('aria-disabled', String(!canShare)); this.hideShareHelp();
        hint.textContent = canShare ? 'Highlight previewed. Continue to sharing when you’re ready.' : 'Select a highlight of up to 60 seconds, then preview it before sharing.';
      };
      if (selection.end - selection.start > 60) audio.onloadedmetadata = () => { if (form.isConnected) audio.currentTime = selection.start; };
      audio.onplay = () => form.querySelector('#archive-session-player')?.pause();
      audio.onerror = () => { if (form.isConnected) this.error(Error('The prepared clip could not play. Try preparing it again.')); };
      document.querySelector('#archive-clip-preview').replaceChildren(audio);
      document.querySelector('#archive-duration').textContent = (selection.end - selection.start).toFixed(2) + ' seconds selected';
      hint.textContent = this.highlightSelected && selection.end - selection.start <= 60 ? 'Clip ready. Press Play below to preview it and enable sharing.' : 'Full session ready. Press Play to listen, then select a highlight of up to 60 seconds to share.';
      // Preparation is complete independently of autoplay permissions or audio routing.
    } catch (error) {
      if (current()) {
        hint.textContent = error.name === 'AbortError' ? 'Preparation cancelled. Your recording and selection are kept. Prepare the clip again when ready.' : error.message;
        if (error.name !== 'AbortError') this.error(error);
      }
    } finally {
      clearInterval(clock);
      if (current()) {
        panel.hidden = true; button.setAttribute('aria-busy', 'false');
        button.disabled = false; button.textContent = 'Preview highlight'; privateSave.disabled = false;
      }
      if (this.previewJob === job) this.previewJob = null;
    }
  }
  progress(update) {
    const label = document.querySelector('#archive-stage'), bar = document.querySelector('#archive-progress');
    if (label) label.textContent = update.stage;
    if (bar) {
      if (Number.isFinite(update.fraction)) bar.value = update.fraction;
      else bar.removeAttribute('value');
    }
  }
  async save(form, share) {
    if (this.busy) return;
    if (this.previewJob) throw Error('Finish or cancel clip preparation before saving.');
    const title = form.elements.title.value.trim();
    if (!title) { form.elements.title.focus(); throw Error('Give your practice a name.'); }
    if (title.length > 120) { form.elements.title.focus(); throw Error('Keep the practice name to 120 characters.'); }
    if (share && (!this.previewed || !this.prepared)) throw Error('Preview your selected clip before sharing.');
    const selection = share ? this.interval(form, true) : undefined;
    const audienceChoice = form.elements.audience?.value || 'friends';
    const audience = audienceChoice === 'public' ? null : [this.repo.actor, ...this.host.friends()];
    if (share && audience !== null && audience.length < 2) throw Error('Add a friend before sharing.');
    const row = this.editing, repo = this.repo, service = this.service;
    const accountCurrent = () => this.repo === repo && this.host.state().repo === repo;
    let saveView;
    const current = () => accountCurrent() && (!saveView || saveView.isConnected);
    this.busy = true;
    const controller = new AbortController(); this.controller = controller;
    this.modal(row.state === 'archived' ? 'Saving your changes' : '05 / Saving your practice', `${row.state === 'archived' ? '' : flow(4, !share)}<div class="archive-saving-symbol" aria-hidden="true"></div>
      <p class="archive-lead">Keeping your full session${share ? ' and sharing your highlight' : ' privately'}. Keep this tab open until it finishes.</p>
      <progress id="archive-progress" max="1" aria-label="Save progress"></progress><p id="archive-stage" role="status">Preparing</p>
      <div class="archive-capture-controls"><button class="outline" data-archive-action="cancel-job">Cancel saving</button></div>`, 'saving');
    saveView = document.querySelector('[role="dialog"]');
    this.host.setModalCleanup(() => { controller.abort(); this.releaseURLs(); });
    let saved, shared, shareError;
    try {
      await this.draftWrites;
      if (!current()) return;
      saved = await service.save(row, { title, notes: form.elements.notes.value, favorite: form.elements.favorite.value === 'true', selection, signal: controller.signal, onProgress: update => { if (current()) this.progress(update); } });
      if (!current()) return;
      await this.flushAutomaticFolder({ force: true, signal: controller.signal, onProgress: update => { if (current()) this.progress({ stage: 'Saving to your recording folder · ' + update.stage }); } });
      if (!current()) return;
      if (share && controller.signal.aborted) shareError = 'Sharing paused. Your local session and clip are kept for retry.';
      if (share && !controller.signal.aborted) {
        this.progress({ stage: 'Sharing selected clip' });
        try { shared = await service.share(saved, audience, this.host.profile()); }
        catch (error) { shareError = error.message; }
      }
      if (!current()) return;
      await this.host.refresh();
      if (!current()) return;
      if (row.state === 'archived') {
        if (shareError) {
          this.modal('Sharing needs another attempt', `<p>Your practice changes are saved. ${escape(shareError)}</p><div class="actions"><button class="primary" data-archive-action="edit" data-session="${saved.id}">Retry sharing</button><button class="outline" data-archive-action="library">My Practice</button></div>`);
        } else if (shared && audience === null) {
          this.modal('Public highlight ready', `<p>Your practice changes are saved.</p><label for="archive-public-link">Public highlight link</label><div class="archive-link"><input id="archive-public-link" readonly value="${escape(this.host.publicLink(shared.url))}"><button class="outline" data-archive-action="copy-link">Copy link</button></div><div class="actions"><button class="primary" data-archive-action="library">My Practice</button></div>`);
        } else {
          this.host.closeModal(); this.host.library(); this.host.toast(shared ? 'Practice updated and highlight shared.' : 'Practice updated.');
        }
        return;
      }
      const points = practicePoints(this.host.state().objects, this.repo.actor, this.host.blocked());
      const earned = points.bySession.get(saved.summaryURL || 'local-session:' + saved.id) || 1;
      this.modal('05 / Practice saved', `${flow(4, !share)}<div class="archive-finish-body"><div class="archive-points-burst" aria-hidden="true">${Array.from({ length: 12 }, (_, i) => `<i style="--ray:${i}"></i>`).join('')}</div>
        <p class="archive-finish-kicker">${row.state === 'archived' ? 'Your practice, kept' : 'Good job. You showed up.'}</p>
        <p class="archive-earned"><strong>${earned.toLocaleString()}</strong><span>${earned === 1 ? 'point' : 'points'} ${row.state === 'archived' ? 'for this session' : 'earned'}</span></p>
        <p class="archive-finish-title">${escape(saved.title)}</p><p class="archive-help">${length(saved.duration)} full session saved on this browser.${shared ? ' Your highlight was shared.' : ' Only you can access it.'}</p>
        </div>
        ${this.preferences.backupFolder ? this.folderStatusMarkup() : '<p class="archive-finish-backup">Keep a backup to protect your recording if browser data is cleared.</p>'}
        ${saved.syncPending ? '<p>Points pending sync. Your session is kept locally.</p>' : ''}
        ${shareError ? `<p class="error">The archive is saved. Sharing needs another attempt: ${escape(shareError)}</p>
          <button class="outline" data-archive-action="edit" data-session="${saved.id}">Retry sharing</button>` : ''}
        ${shared && audience === null ? `<label for="archive-public-link">Your public highlight link</label><div class="archive-link"><input id="archive-public-link" readonly value="${escape(this.host.publicLink(shared.url))}"><button class="outline" data-archive-action="copy-link">Copy link</button></div>` : ''}
        <div class="archive-finish-actions"><button class="primary" data-archive-action="library">Back to My Practice</button><div class="actions">
        <button class="text-btn" data-archive-action="play" data-session="${saved.id}">Play full session</button>
        <button class="text-btn" data-archive-action="backups">Back up recording</button></div></div>`, 'finish');
    } catch (error) {
      if (current()) {
        this.modal('05 / Your recording is kept', `<p>${escape(error.message)}</p>
          <button class="primary" data-archive-action="edit" data-session="${row.id}">Retry saving</button>
          <button class="outline" data-archive-action="library">My Practice</button>`);
      }
    } finally { if (accountCurrent() && this.controller === controller) this.busy = false; }
  }
  async backupPage() {
    const { pending, settings } = await this.backups.pending();
    this.preferences = settings;
    const estimate = await navigator.storage.estimate();
    this.modal('Keep a backup of your music', `<p><span data-backup-count>${pending.length}</span> recordings awaiting backup ·
      <span data-backup-bytes>${size(pending.reduce((sum, row) => sum + row.bytes, 0))}</span></p>
      <p>Browser storage uses ${size(estimate.usage || 0)}. Clearing site data removes local recordings.</p>
      <p>Backups contain private recordings. Choose a folder you trust and keep every ZIP package.</p>
      ${this.folderStatusMarkup()}
      ${typeof window.showDirectoryPicker === 'function' ? `<div class="actions">
        
        <button class="outline" data-archive-action="folder-restore">Restore from folder</button></div>` : ''}
      <div class="actions"><button class="outline" data-archive-action="zip-backup">Download new recordings as ZIP</button>
      <button class="text-btn" data-archive-action="zip-full">Full ZIP backup</button>
      <button class="outline" data-archive-action="zip-restore">Restore ZIP packages</button></div>
      <input id="archive-restore-files" type="file" accept=".zip" multiple hidden>
      <button class="text-btn" data-archive-action="cancel-job" hidden>Cancel current job</button><div id="backup-exports"></div><p id="archive-stage" role="status"></p><progress id="archive-progress" max="1" hidden></progress>`);
    const picker = document.querySelector('#archive-restore-files');
    picker.onchange = () => { const files = [...picker.files]; picker.value = ''; if (files.length) this.restore({ files }).catch(error => this.error(error)); };
    if (settings.pendingExport || settings.confirmedExport) await this.showExports(settings.pendingExport || settings.confirmedExport, !!settings.pendingExport);
  }
  async showExports(snapshot, pending) {
    const holder = document.querySelector('#backup-exports');
    if (!holder) return;
    holder.innerHTML = `<h3>${pending ? 'Backup prepared' : 'Last exported backup'}</h3>
      <p>Download every part and keep earlier packages for a full restore.</p>
      ${snapshot.parts.map((name, index) => `<button class="outline" data-archive-action="download-part" data-part="${name}">Download part ${index + 1}</button>`).join('')}
      ${pending ? '<p><label><input type="checkbox" id="backup-retained"> I saved all parts and will keep them with my earlier backups.</label></p><button class="primary" data-archive-action="confirm-backup">Confirm exported backup</button>' : ''}
      <p class="form-note">Exports become verified backups after restore inspection succeeds.</p>`;
  }
  async backupJob(button, job) {
    if (this.busy) throw Error('Wait for the current job to finish.');
    const repo = this.repo, controller = new AbortController();
    const view = document.querySelector('[role="dialog"]');
    const bar = document.querySelector('#archive-progress');
    const cancel = document.querySelector('[data-archive-action="cancel-job"]');
    this.busy = true; if (button) button.disabled = true; this.controller = controller;
    if (bar) { bar.hidden = false; bar.removeAttribute('value'); }
    if (cancel) cancel.hidden = false;
    this.host.setModalCleanup(() => { controller.abort(); this.releaseURLs(); });
    try { await job(); }
    catch (error) {
      if (error.name !== 'AbortError') throw error;
      if (this.repo === repo && view?.isConnected) this.progress({ stage: 'Backup cancelled. Your recordings are unchanged.' });
    }
    finally {
      // A completed job must stop animating even when the success text has no fraction.
      // Keep references to this dialog so a late completion cannot alter a newer one.
      if (bar) { bar.value = 1; bar.hidden = true; }
      if (cancel) cancel.hidden = true;
      if (button) button.disabled = false;
      if (this.repo === repo && this.controller === controller) { this.busy = false; this.controller = null; }
    }
  }
  async restore(input) {
    const repo = this.repo, backups = this.backups;
    await this.backupJob(document.querySelector('[data-archive-action="zip-restore"]'), async () => {
      const result = await backups.inspectRestore({
        ...input, signal: this.controller.signal, onProgress: update => this.progress(update),
        reconcile: () => repo.list(),
      });
      if (this.repo !== repo) return;
      await this.host.refresh();
      if (this.repo !== repo) return;
      this.progress({ stage: `${result.imported} restored, ${result.duplicates} already present.
        ${result.verified ? 'Verified backup.' : 'Missing earlier packages: ' + result.missing.join(', ')}` });
    });
  }
  async action(button) {
    const action = button.dataset.archiveAction, repo = this.repo;
    if (!this.current()) throw Error('Sign in to open your archive.');
    if (action === 'favorite') return;
    if (action === 'share-back') return this.edit(await store.session(repo.actor, this.editing.id));
    if (action === 'copy-link') {
      await navigator.clipboard.writeText(document.querySelector('#archive-public-link').value);
      if (button.isConnected) button.textContent = 'Link copied';
      return;
    }
    if (action === 'discard-draft') {
      this.modal('03 / Discard this recording?', `<p>This deletes the full recording and its draft from this browser. This can’t be undone.</p>
        <div class="archive-footer"><button class="outline" data-archive-action="edit" data-session="${button.dataset.session}">Keep editing</button>
        <button class="archive-danger" data-archive-action="confirm-delete" data-session="${button.dataset.session}">Discard recording</button></div>`);
      return;
    }
    if (action === 'auto-folder-connect' || action === 'folder-backup') return this.connectAutomaticFolder(button);
    if (action === 'auto-folder-change') return this.connectAutomaticFolder(button, true);
    if (action === 'auto-folder-retry') return this.flushAutomaticFolder({ force: true, verify: true });
    if (action === 'auto-folder-off') { this.automaticFolder?.dispose(); const preferences = await store.patchSettings(repo.actor, { automaticFolderSaving: false }); if (this.repo !== repo) return; this.preferences = preferences; this.resetAutomaticFolder(); this.automaticFolder.publish({ kind: 'off' }); return; }
    if (action === 'microphone-refresh') return this.refreshMicrophones();
    if (action === 'microphone-access') return this.enableMicrophoneChoices(button);
    if (action === 'cancel-preview') { this.cancelPreview(); return; }
    if (action === 'begin') return this.begin();
    if (action === 'finish') { button.disabled = true; return this.recorder?.finish(); }
    if (action === 'preview-selection') return this.previewSelection(button);
    if (action === 'cancel-job') { this.controller?.abort(); return; }
    if (action === 'library') { this.host.closeModal(); await this.host.refresh(); this.host.library(); return; }
    if (action === 'persistence') {
      button.disabled = true;
      try { const persisted = await requestPersistence(this.repo.actor);
        document.querySelector('#persistence-status').textContent = persisted ? 'Archive storage protection is enabled.' :
          'The browser has not granted storage protection. Download backups to keep copies.'; }
      finally { button.disabled = false; }
      return;
    }
    if (action === 'snooze') { await this.backups.snooze(); await this.host.refresh(); return; }
    if (action === 'backups') return this.backupPage();
    if (action === 'folder-restore') {
      if (this.busy || this.pickingFolder) return;
      const view = document.querySelector('[role="dialog"]');
      this.pickingFolder = true; button.disabled = true;
      try {
        const handle = await chooseDirectory(options => window.showDirectoryPicker(options), { mode: 'read' });
        if (!handle || this.repo !== repo || !view?.isConnected) return;
        this.pickingFolder = false;
        return await this.restore({ directory: handle });
      } finally { this.pickingFolder = false; button.disabled = false; }
      return;
    }
    if (action === 'zip-restore') { document.querySelector('#archive-restore-files').click(); return; }
    if (action === 'zip-backup' || action === 'zip-full') {
      return this.backupJob(button, async () => {
        const snapshot = await this.backups.zipBackup({
          full: action === 'zip-full', signal: this.controller.signal, onProgress: update => this.progress(update),
        });
        if (this.repo !== repo) return;
        await this.showExports(snapshot, true);
        this.progress({ stage: 'Download all parts, then confirm they were saved.' });
      });
    }
    if (action === 'download-part') {
      const snapshot = (await store.settings(this.repo.actor));
      const allowed = [...(snapshot.pendingExport?.parts || []), ...(snapshot.confirmedExport?.parts || [])];
      if (!allowed.includes(button.dataset.part)) throw Error('Unknown backup part.');
      downloadBlob(await (await (await staging()).getFileHandle(button.dataset.part)).getFile(), 'ThisTake-' + button.dataset.part);
      return;
    }
    if (action === 'confirm-backup') {
      if (!document.querySelector('#backup-retained').checked) throw Error('Confirm you saved all parts first.');
      await this.backups.confirmExport(); await this.host.refresh(); return this.backupPage();
    }
    const row = await store.session(repo.actor, button.dataset.session);
    if (this.repo !== repo) return;
    if (action === 'edit') return this.edit(row);
    if (action === 'play') {
      this.modal(row.title, `<audio id="archive-player" controls aria-label="Full local practice"></audio><p>Saved on this browser</p>`);
      const audio = document.querySelector('#archive-player'); audio.src = this.url(await store.file(this.repo.actor, row.id, 'ogg')); return;
    }
    if (action === 'download') {
      downloadBlob(await store.file(this.repo.actor, row.id, row.state === 'archived' ? 'ogg' : 'wav'), 'ThisTake-' + row.id + (row.state === 'archived' ? '.ogg' : '.wav')); return;
    }
    if (action === 'delete' || action === 'remove-synced') {
      this.modal(action === 'delete' ? 'Delete this local recording?' : 'Remove the synced session and clips?', `
        <p>${action === 'delete' ? 'This removes the recording from this browser. Download a backup first if you want a copy. Its synced points and shared clips remain available.' :
          'This removes this session’s points and its clips from Graffiti. Existing downloaded copies and your local recording remain.'}</p>
        <div class="actions"><button class="primary" data-archive-action="${action === 'delete' ? 'confirm-delete' : 'confirm-remove-synced'}" data-session="${row.id}">Confirm removal</button>
        <button class="outline" data-action="close">Keep it</button></div>`); return;
    }
    if (action === 'confirm-delete') {
      for (const extension of ['wav', 'ogg', 'pending.ogg', 'clip.ogg']) await store.deleteFile(this.repo.actor, row.id, extension);
      if (row.state === 'archived') await store.patchSession(this.repo.actor, row.id, { fileRemoved: true });
      else await store.removeSession(this.repo.actor, row.id);
      this.host.closeModal(); await this.host.refresh(); return;
    }
    if (action === 'confirm-remove-synced') {
      button.disabled = true;
      try { await this.service.removeSynced(row); this.host.closeModal(); await this.host.refresh(); }
      finally { button.disabled = false; }
    }
  }
  async retrySync() {
    if (this.busy || this.recorder || !this.current()) return;
    for (const row of this.rows.filter(row => row.state === 'archived' && row.syncPending && !row.removed)) {
      if (!this.current()) return;
      try { await this.service.sync(row); } catch { return; }
    }
  }
  dispose() {
    this.automaticFolder?.dispose(); this.automaticFolder = null; this.autoChecking = 0;
    this.cancelPreview(); this.microphoneSetup?.dispose(); this.microphoneSetup = null;
    this.recorder?.finish().catch(() => {});
    this.recorder = null; this.controller?.abort(); this.service?.dispose(); this.backups?.dispose();
    this.rows = []; this.preferences = {}; this.busy = false; this.releaseURLs(); this.releaseSessionPlayback(); this.repo = null;
  }
}
