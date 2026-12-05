import { encode, decode } from '@ipld/dag-cbor';

const patched = new WeakSet();

/**
 * The pinned 0.4.0 client places continuation cursors in the query string.
 * Graffiti's current inbox routes accept CBOR bodies for all pages instead.
 * Keep the SDK's authentication, timeout, cache, and error handling intact.
 */
export function installInboxCursorCompatibility(client) {
  const inboxes = (client.graffiti || client).inboxes;
  if (!inboxes || typeof inboxes.fetchMessageBatch !== 'function') {
    throw new Error('The Graffiti inbox adapter is incompatible with this client version.');
  }
  if (patched.has(inboxes)) return client;
  const fetchBatch = inboxes.fetchMessageBatch.bind(inboxes);
  inboxes.fetchMessageBatch = async (endpoint, type, body, token, cursor, signal) => {
    const requestBody = cursor ? new Uint8Array(encode({ cursor }))
      : type === 'export' && body === undefined ? new Uint8Array(encode({})) : body;
    const batch = await fetchBatch(endpoint, type, requestBody, token, undefined, signal);
    if (!batch.response?.arrayBuffer) return batch;
    const bytes = await batch.response.arrayBuffer();
    const page = decode(new Uint8Array(bytes));
    let changed = false;
    // Current inboxes call the numeric ordering field `p`; 0.4.0 calls it `l`.
    // Only translate that exact shape. Leave malformed/ambiguous records for
    // the SDK's strict validation, including its object and access checks.
    if (Array.isArray(page?.results)) page.results = page.results.map(message => {
      if (!message || Object.hasOwn(message, 'l') || !Number.isFinite(message.p)) return message;
      const { p, ...rest } = message;
      changed = true;
      return { ...rest, l: p };
    });
    const headers = new Headers(batch.response.headers);
    headers.delete('Content-Length');
    headers.delete('Content-Encoding');
    return { ...batch, response: new Response(changed ? encode(page) : bytes, {
      status: batch.response.status, statusText: batch.response.statusText, headers,
    }) };
  };
  patched.add(inboxes);
  return client;
}
