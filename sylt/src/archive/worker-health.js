// Worker bootstrap failures are separate from storage-denial responses sent by
// an already running worker. A cached page can outlive its local HTTP server.
export async function probeAudioStorage(worker, actor, {
  local = ['127.0.0.1', 'localhost', '[::1]'].includes(globalThis.location?.hostname),
  timeout = 10000,
} = {}) {
  let timer;
  try {
    await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(Error('Checking local audio storage timed out. Reload this page and try again.')), timeout);
      worker.onmessage = ({ data }) => {
        if (data.error) reject(Error('This browser cannot write the local audio archive. Use a normal browser window with site storage allowed. (' + data.error + ')'));
        else if (data.ready) resolve();
      };
      worker.onerror = () => {
        const recovery = local
          ? 'Make sure the local preview server is running, then reload this page and try again.'
          : 'Check your connection, then reload this page and try again.';
        const error = Error('The app could not load its audio storage worker. ' + recovery + ' Saved recordings have not been deleted. [AUDIO_WORKER_LOAD]');
        error.code = 'AUDIO_WORKER_LOAD';
        reject(error);
      };
      worker.postMessage({ actor });
    });
  } finally { clearTimeout(timer); worker.terminate(); }
}
