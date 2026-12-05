export async function chooseDirectory(picker, options) {
  try { return await picker(options); }
  catch (error) { if (error.name === 'AbortError') return null; throw error; }
}

export function microphoneOptions(devices) {
  const seen = new Set();
  return devices.filter(device => device.kind === 'audioinput' && device.deviceId && device.deviceId !== 'default')
    .filter(device => { if (seen.has(device.deviceId)) return false; seen.add(device.deviceId); return true; })
    .map((device, index) => ({ id: device.deviceId, label: device.label || 'Microphone ' + (index + 1) }));
}

export async function allowMicrophoneChoices(media, signal) {
  if (signal.aborted) return null;
  const pending = media.getUserMedia({ audio: true, video: false });
  const stop = stream => stream.getTracks().forEach(track => track.stop());
  pending.then(stream => { if (signal.aborted) stop(stream); }, () => {});
  const stream = await pending;
  try {
    if (signal.aborted) return null;
    return await media.enumerateDevices();
  } finally { stop(stream); }
}

export async function prepareSelection(work, controller, timeout = 120000) {
  let timer, cancelled;
  const signal = controller.signal;
  try {
    if (signal.aborted) throw new DOMException('Clip preparation cancelled. Your recording is kept.', 'AbortError');
    // Register before invoking work: it can synchronously trigger cancellation.
    const interruption = new Promise((_, reject) => {
      cancelled = () => reject(new DOMException('Clip preparation cancelled. Your recording is kept.', 'AbortError'));
      signal.addEventListener('abort', cancelled, { once: true });
      timer = setTimeout(() => {
        reject(Error('Clip preparation took too long. Your recording and selection are kept. Try preparing again.'));
        controller.abort();
      }, timeout);
    });
    return await Promise.race([interruption, Promise.resolve().then(() => {
      if (signal.aborted) throw new DOMException('Clip preparation cancelled. Your recording is kept.', 'AbortError');
      return work(signal);
    })]);
  } finally { clearTimeout(timer); signal.removeEventListener('abort', cancelled); }
}
