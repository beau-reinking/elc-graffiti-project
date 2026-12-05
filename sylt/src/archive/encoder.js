import { clipFrames } from './wav.js';

function abortError() { return new DOMException('Preparation cancelled. Your recording is kept.', 'AbortError'); }

export class ArchiveEncoder {
  constructor() { this.active = null; }
  async run(input, { seconds, start = 0, end, wav = false, rate = 48000, signal, onProgress = () => {} }) {
    if (this.active) throw Error('Another audio job is running.');
    const { FFmpeg } = await import('@ffmpeg/ffmpeg');
    const ffmpeg = new FFmpeg();
    let wasmURL, timer;
    const abort = () => ffmpeg.terminate();
    this.active = abort;
    signal?.addEventListener('abort', abort, { once: true });
    let timedOut = false;
    const check = () => { if (signal?.aborted) throw abortError(); };
    try {
      check();
      onProgress({ stage: 'Loading encoder' });
      const manifestResponse = await fetch('/encoder/manifest.json', { signal, cache: 'no-cache' });
      if (!manifestResponse.ok) throw Error('The audio encoder is unavailable. Check your connection and retry.');
      const manifest = await manifestResponse.json();
      if (manifest.coreVersion !== '0.12.10' || manifest.wrapperVersion !== '0.12.15' ||
          !/^[a-f0-9]{64}$/.test(manifest.sha256) ||
          !/^\/encoder\/[a-zA-Z0-9._-]+$/.test(manifest.compressedPath) ||
          !/^\/encoder\/[a-zA-Z0-9._-]+\.js$/.test(manifest.coreJSPath)) throw Error('The encoder manifest is invalid.');
      const response = await fetch(manifest.compressedPath, { signal, cache: 'force-cache' });
      if (!response.ok) throw Error('The audio encoder download failed. Retry when connected.');
      const compressed = await response.blob();
      if (compressed.size > 25 * 1024 * 1024) throw Error('Unexpected encoder download size.');
      const bytes = await new Response(compressed.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
      const checksum = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
        .map(n => n.toString(16).padStart(2, '0')).join('');
      if (checksum !== manifest.sha256 || bytes.byteLength !== manifest.uncompressedBytes) throw Error('Encoder integrity check failed.');
      check();
      wasmURL = URL.createObjectURL(new Blob([bytes], { type: 'application/wasm' }));
      await ffmpeg.load({ coreURL: new URL(manifest.coreJSPath, location.origin).href, wasmURL });
      check();
      await ffmpeg.createDir('/input');
      await ffmpeg.mount('WORKERFS', { files: [new File([input], 'source', { type: input.type })] }, '/input');
      const output = wav ? 'clip.wav' : 'archive.ogg';
      const args = ['-y', '-nostdin', '-v', 'error', '-ss', String(start), '-i', '/input/source'];
      if (end !== undefined) args.push('-t', String(end - start));
      args.push('-map', '0:a:0', '-vn', '-ac', '1', '-ar', String(rate), '-map_metadata', '-1');
      if (wav) args.push('-c:a', 'pcm_s16le');
      else args.push('-c:a', 'libopus', '-b:a', '64k', '-vbr', 'off', '-compression_level', '5', '-application', 'audio');
      args.push(output);
      const selectedDuration = end === undefined ? seconds : end - start;
      ffmpeg.on('progress', ({ time }) => onProgress({
        stage: wav ? 'Preparing selected audio' : 'Compressing',
        fraction: Number.isFinite(time) ? Math.max(0, Math.min(0.99, time / 1000000 / selectedDuration)) : undefined,
      }));
      onProgress({ stage: wav ? 'Preparing selected audio' : 'Compressing', fraction: 0 });
      timer = setTimeout(() => { timedOut = true; abort(); }, 10 * 60 * 1000);
      const code = await ffmpeg.exec(args);
      check();
      if (code !== 0) throw Error('Audio preparation failed. Your original is kept for retry.');
      onProgress({ stage: 'Validating' });
      if (await ffmpeg.ffprobe(['-v', 'error', '-show_format', '-show_streams', '-of', 'json', output, '-o', 'probe.json']) > 0) {
        throw Error('The prepared audio could not be validated.');
      }
      const probe = JSON.parse(await ffmpeg.readFile('probe.json', 'utf8'));
      const duration = Number(probe.format?.duration);
      const audio = probe.streams?.filter(stream => stream.codec_type === 'audio');
      if (audio?.length !== 1 || audio[0].codec_name !== (wav ? 'pcm_s16le' : 'opus') ||
          !Number.isFinite(duration) || Math.abs(duration - selectedDuration) > 0.05) {
        throw Error('The prepared audio did not match the selected duration or format.');
      }
      const data = await ffmpeg.readFile(output);
      const blob = new Blob([data], { type: wav ? 'audio/wav' : 'audio/ogg' });
      await validatePlayback(blob, selectedDuration);
      check();
      return blob;
    } catch (error) {
      if (timedOut) throw Error('Preparation exceeded ten minutes. Your recording is kept; retry when ready.');
      if (signal?.aborted) throw abortError();
      if (/memory|allocation|out of bounds/i.test(String(error))) throw Error('The browser ran out of memory. Your original is kept. Close other tabs and retry.');
      throw error;
    } finally {
      clearTimeout(timer);
      ffmpeg.terminate();
      signal?.removeEventListener('abort', abort);
      if (wasmURL) URL.revokeObjectURL(wasmURL);
      this.active = null;
    }
  }
  async clip(input, row, start, end, options = {}) {
    clipFrames(start, end, row.sampleRate, row.frames);
    return this.run(input, { ...options, seconds: row.duration, start, end, wav: true, rate: row.sampleRate });
  }
  dispose() { this.active?.(); }
}

export async function validatePlayback(blob, duration) {
  const audio = new Audio();
  const url = URL.createObjectURL(blob);
  try {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error('The browser could not open the prepared audio.')), 15000);
      audio.onloadedmetadata = () => {
        clearTimeout(timeout);
        Number.isFinite(audio.duration) && Math.abs(audio.duration - duration) <= 0.1
          ? resolve() : reject(Error('Prepared audio playback duration did not match.'));
      };
      audio.onerror = () => { clearTimeout(timeout); reject(Error('This browser cannot play the prepared audio.')); };
      audio.preload = 'metadata'; audio.src = url;
    });
  } finally { audio.removeAttribute('src'); audio.load(); URL.revokeObjectURL(url); }
}
