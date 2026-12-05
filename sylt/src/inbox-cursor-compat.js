import { encode, decode } from '@ipld/dag-cbor';

const patched = new WeakSet();

/**
 * The pinned 0.4.0 client places continuation cursors in the query string.
 * Graffiti's current inbox routes accept CBOR bodies for all pages instead.
 * Keep the SDK's authentication, timeout, cache, and error handling intact.
 */
export function installInboxCursorCompatibility(client) {
  const core = client.graffiti || client;
  const inboxes = core.inboxes;
  if (!inboxes || typeof inboxes.fetchMessageBatch !== 'function') {
    throw new Error('The Graffiti inbox adapter is incompatible with this client version.');
  }
  if (patched.has(inboxes)) return client;
  if (typeof core.processOneLabeledMessage === 'function') {
    const processMessage = core.processOneLabeledMessage.bind(core);
    core.processOneLabeledMessage = (endpoint, result, token, recipient) => {
      let metadata;
      try { metadata = decode(result.m.m); } catch { /* SDK rejects invalid metadata. */ }
      const object = result.m?.o;
      // Older providers expose the full audience alongside one recipient's
      // ticket. The current SDK expects that envelope masked to the recipient.
      // It still validates the ticket against the signed storage attestation
      // at its original index; neither membership nor a provider flag grants access.
      if (result.l === 0 && metadata?.a instanceof Uint8Array &&
          !Object.hasOwn(metadata, 's') && Number.isInteger(metadata.i) &&
          Array.isArray(object?.allowed) && object.allowed.length > 1 &&
          typeof recipient === 'string' && object.allowed.includes(recipient)) {
        result = { ...result, m: { ...result.m, o: { ...object, allowed: [recipient] } } };
      }
      return processMessage(endpoint, result, token, recipient);
    };
  }
  const fetchBatch = inboxes.fetchMessageBatch.bind(inboxes);
  inboxes.fetchMessageBatch = async (endpoint, type, body, token, cursor, signal) => {
    const requestBody = cursor ? new Uint8Array(encode({ cursor }))
      : type === 'export' && body === undefined ? new Uint8Array(encode({})) : body;
    const batch = await fetchBatch(endpoint, type, requestBody, token, undefined, signal);
    if (!batch.response?.arrayBuffer) return batch;
    const bytes = await batch.response.arrayBuffer();
    const page = decode(new Uint8Array(bytes));
    let changed = false;
    // Providers also return a boolean `p`, which is not a numeric SDK label.
    // Treat provider `p` values as unvalidated (l=0), so the SDK checks the
    // stored object and access attestations rather than trusting that flag.
    // Leave malformed/ambiguous records for strict SDK rejection.
    if (Array.isArray(page?.results)) page.results = page.results.map(message => {
      if (!message || Object.hasOwn(message, 'l') || !(typeof message.p === 'boolean' || Number.isFinite(message.p))) return message;
      const { p, ...rest } = message;
      changed = true;
      return { ...rest, l: 0 };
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
