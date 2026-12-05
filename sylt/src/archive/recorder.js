import { requireSpace, saveSession, removeSession, fileHandle, saveSettings, settings, checkCaptureStorage } from './store.js';

const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const CANCELLED = Symbol('cancelled');
const browserRuntime = {
  checkStorage: checkCaptureStorage, requireSpace, saveSession, removeSession,
  getMedia: constraints => navigator.mediaDevices?.getUserMedia(constraints) ?? Promise.reject(Error('Microphone recording is unavailable in this browser.')),
  createContext: () => new AudioContext({ sampleRate: 48000 }),
  createWriter: () => new Worker(new URL('./writer.worker.js', import.meta.url), { type: 'module' }),
  createNode: context => new AudioWorkletNode(context, 'practice-capture'),
  loadWorklet: context => context.audioWorklet.addModule(new URL('./capture.worklet.js', import.meta.url)),
  lock: callback => navigator.locks.request('thistake-audio-capture', { ifAvailable: true }, callback),
  setTimer: (callback, ms) => setTimeout(callback, ms), clearTimer: timer => clearTimeout(timer),
  startupMs: 10000, silenceMs: 5000, finishMs: 8000,
};

export class ArchiveRecorder {
  constructor(actor, onUpdate, runtime = {}) {
    this.actor = actor; this.onUpdate = onUpdate; this.runtime = { ...browserRuntime, ...runtime };
    this.state = 'preparing'; this.pending = 0; this.capturedFrames = 0;
    this.cancelled = deferred(); this.writerReady = deferred(); this.writerStopped = deferred();
    this.firstBuffer = deferred(); this.timers = new Set();
  }
  get finishing() { return !!this.finishPromise; }
  emit(update) { this.onUpdate(update); }
  transition(state) { this.state = state; this.emit({ state }); }
  timer(callback, ms) {
    const timer = this.runtime.setTimer(() => { this.timers.delete(timer); callback(); }, ms);
    this.timers.add(timer); return timer;
  }
  clear(timer) { if (timer !== undefined) { this.runtime.clearTimer(timer); this.timers.delete(timer); } }
  async step(promise, label, timeout = this.runtime.startupMs) {
    let timer;
    try {
      const result = await Promise.race([
        promise, this.cancelled.promise.then(() => CANCELLED),
        ...(timeout ? [new Promise((_, reject) => { timer = this.timer(() => reject(Error(label)), timeout); })] : []),
      ]);
      if (result === CANCELLED || this.finishing) throw CANCELLED;
      return result;
    } finally { this.clear(timer); }
  }
  start(options = {}) {
    if (!this.startPromise) this.startPromise = this.run(options);
    return this.startPromise;
  }
  async run({ deviceId } = {}) {
    const rt = this.runtime;
    try {
      this.transition('preparing');
      // Unlock Web Audio in the Record click itself. Firefox may otherwise leave
      // resume() pending after storage/permission awaits have consumed the gesture.
      try {
        this.context = rt.createContext();
        this.contextReady = Promise.resolve(this.context.resume());
        this.contextReady.catch(() => {});
      } catch (error) { this.contextError = error; }
      await this.step(rt.checkStorage(this.actor), 'Local storage did not respond. Try again.');
      await this.step(rt.requireSpace(48000 * 2 * 60), 'Checking available storage timed out.');
      const lockReady = deferred(), lockReleased = deferred();
      this.release = () => lockReleased.resolve();
      // Retain the lock promise and handle rejection, including unsupported locks.
      this.lockPromise = Promise.resolve(rt.lock(async lock => {
        lockReady.resolve(!!lock);
        if (lock) await lockReleased.promise;
      })).catch(error => { lockReady.resolve(false); if (!this.finishing) this.lockError = error; });
      if (!await this.step(lockReady.promise, 'Recording lock did not respond.')) throw this.lockError || Error('Another tab is recording. Finish that session first.');
      this.transition('awaiting-permission');
      const media = Promise.resolve(rt.getMedia({ audio: { channelCount: 1, echoCancellation: false,
        noiseSuppression: false, autoGainControl: false, ...(deviceId ? { deviceId: { exact: deviceId } } : {}) }, video: false }));
      // A browser permission prompt itself cannot be dismissed by JavaScript.
      media.then(stream => { if (this.finishing) stream.getTracks().forEach(track => track.stop()); }, () => {});
      this.stream = await this.step(media, '', 0);
      this.transition('preparing');
      if (this.contextError) throw this.contextError;
      await this.step(this.contextReady, 'Audio could not start. Check your microphone and try again.');
      if (this.context.state !== 'running') throw Error('Audio is suspended. Start recording again from this tab.');
      this.row = { id: crypto.randomUUID(), actor: this.actor, createdAt: Date.now(), updatedAt: Date.now(),
        state: 'recording', frames: 0, duration: 0, sampleRate: this.context.sampleRate, revision: 1, title: '' };
      await this.step(rt.saveSession(this.row), 'The recording draft could not be saved.');
      this.writer = rt.createWriter();
      this.writer.onmessage = ({ data }) => {
        if (this.state === 'stopped' || this.state === 'failed') return;
        if (data.acknowledged) this.pending = Math.max(0, this.pending - 1);
        // Only worker-confirmed checkpoints are eligible for recovery.
        if (data.row) { this.checkpoint = data.row; this.emit({ row: data.row }); }
        if (data.ready) { this.writerIsReady = true; this.writerReady.resolve(); }
        if (data.stopped) this.writerStopped.resolve(data.row);
        if (data.error) this.fail(Error(data.error));
      };
      this.writer.onerror = event => this.fail(Error(event.message || 'Audio storage stopped responding.'));
      this.writer.postMessage({ type: 'start', row: this.row });
      await this.step(this.writerReady.promise, 'Audio storage could not start.');
      await this.step(rt.loadWorklet(this.context), 'Audio capture could not load. Try reloading this page.');
      this.node = rt.createNode(this.context);
      this.node.port.onmessage = ({ data }) => {
        if (this.state === 'stopped' || this.state === 'failed') return;
        if (data.pcm && this.writer) {
          this.pending++; this.capturedFrames += data.pcm.length;
          this.writer.postMessage({ type: 'append', ...data }, [data.pcm.buffer]);
          this.firstBuffer.resolve();
          if (!this.finishing) {
            this.transitionIfNeeded('recording');
            this.emit({ duration: this.capturedFrames / this.context.sampleRate });
            this.clear(this.bufferTimer);
            this.bufferTimer = this.timer(() => this.fail(Error('The microphone stopped supplying audio. Committed audio has been kept.')), rt.silenceMs);
            if (this.pending > 5) this.fail(Error('Storage could not keep up. Committed audio has been kept.'));
          }
        }
        if (data.stopped) this.writer?.postMessage({ type: 'stop' });
        if (data.limit && !this.finishing) this.finish();
      };
      this.source = this.context.createMediaStreamSource(this.stream);
      this.mute = this.context.createGain(); this.mute.gain.value = 0;
      this.source.connect(this.node).connect(this.mute).connect(this.context.destination);
      this.context.onstatechange = () => {
        if (this.context.state === 'suspended' && !this.finishing) this.fail(Error('Audio capture was interrupted. Committed audio has been kept.'));
      };
      for (const track of this.stream.getTracks()) track.onended = () => { if (!this.finishing) this.fail(Error('The microphone disconnected. Committed audio has been kept.')); };
      await this.step(this.firstBuffer.promise, 'No audio arrived from the microphone. Check the selected input and try again.', rt.silenceMs);
      return this.row;
    } catch (error) {
      if (error === CANCELLED || this.finishing) return null;
      await this.fail(error); return null;
    }
  }
  transitionIfNeeded(state) { if (this.state !== state) this.transition(state); }
  fail(error) {
    if (!this.failure) { this.failure = error; this.emit({ error: this.friendlyError(error) }); }
    return this.finish();
  }
  friendlyError(error) {
    if (error.name === 'NotAllowedError') return 'Microphone access was declined. Allow it in your browser settings, then try again.';
    if (error.name === 'NotFoundError') return 'No microphone was found. Connect one or choose another input.';
    if (error.name === 'NotReadableError') return 'The microphone could not be opened. Check whether another app is using it.';
    return error.message || 'Recording could not start. Try again.';
  }
  finish() {
    if (this.finishPromise) return this.finishPromise;
    // Set the shared promise before callbacks can re-enter finish().
    const completion = deferred(); this.finishPromise = completion.promise;
    this.cancelled.resolve();
    this.transition('finishing');
    this.finalize().then(completion.resolve, error => { this.emit({ error: error.message }); completion.resolve(null); });
    return this.finishPromise;
  }
  async finalize() {
    let row = this.checkpoint;
    try {
      this.clear(this.bufferTimer);
      // Release the physical microphone immediately; the worklet can still flush
      // samples already captured while the worker finishes its disk checkpoint.
      this.stream?.getTracks().forEach(track => { track.onended = null; track.stop(); });
      if (this.writer && this.writerIsReady) {
        if (this.node && this.context?.state === 'running') this.node.port.postMessage('stop');
        else this.writer.postMessage({ type: 'stop' });
        let timer;
        const result = await Promise.race([
          this.writerStopped.promise,
          new Promise(resolve => { timer = this.timer(() => resolve(CANCELLED), this.runtime.finishMs); }),
        ]);
        this.clear(timer);
        if (result === CANCELLED) {
          this.failure ||= Error('Finishing timed out. Your last committed audio is available to recover.');
          this.emit({ error: this.failure.message });
        } else row = result;
      }
    } finally {
      for (const timer of this.timers) this.runtime.clearTimer(timer);
      this.timers.clear();
      this.context && (this.context.onstatechange = null);
      this.stream?.getTracks().forEach(track => { track.onended = null; track.stop(); });
      this.source?.disconnect(); this.node?.disconnect(); this.mute?.disconnect();
      this.writer?.terminate(); this.writer = null;
      // close() is best-effort; a broken browser must not trap Finish forever.
      this.context?.close().catch(() => {});
      this.release?.();
      if (!row?.frames && this.row) this.runtime.removeSession(this.actor, this.row.id).catch(() => {});
    }
    this.transition(this.failure ? 'failed' : 'stopped');
    this.emit({ complete: true, stopped: row?.frames > 0 ? row : null, error: this.failure ? this.friendlyError(this.failure) : undefined });
    return row?.frames > 0 ? row : null;
  }
}

export async function requestPersistence(actor) {
  const result = await navigator.storage.persist();
  await saveSettings(actor, { ...await settings(actor), persistenceRequested: true, persisted: result });
  return result;
}

// A stale header is repaired from the last checkpoint, excluding uncommitted bytes.
export async function recoverRecording(row) {
  const { wavHeader } = await import('./wav.js');
  const handle = await fileHandle(row.actor, row.id, 'wav');
  const writer = await handle.createWritable({ keepExistingData: true });
  try {
    await writer.truncate(44 + row.frames * 2);
    await writer.write({ type: 'write', position: 0, data: wavHeader(row.frames, row.sampleRate) });
    await writer.close();
  } catch (error) { await writer.abort().catch(() => {}); throw error; }
  return saveSession({
    ...row, duration: row.frames / row.sampleRate, state: 'draft', recovered: true,
    ...(Number.isFinite(row.audioActivitySeconds) ? { audioActivitySeconds: Math.min(row.audioActivitySeconds, row.frames / row.sampleRate) } : {}),
  });
}
