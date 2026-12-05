import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { encode, decode } from '@ipld/dag-cbor';
import { installInboxCursorCompatibility } from '../src/inbox-cursor-compat.js';

function fixture() {
  const calls = [];
  const inboxes = {
    fetchMessageBatch(...args) { calls.push(args); return Promise.resolve({ response: 'page' }); },
  };
  const client = installInboxCursorCompatibility({ inboxes });
  return { calls, client, inboxes };
}

test('initial query keeps tags and schema while continuation uses only a CBOR cursor body', async () => {
  const { calls, inboxes } = fixture();
  const body = encode({ tags: [new Uint8Array([1])], schema: { type: 'object' } });
  const controller = new AbortController();
  await inboxes.fetchMessageBatch('https://example.test/inbox', 'query', body, 'test-token', undefined, controller.signal);
  assert.equal(calls[0][2], body);
  await inboxes.fetchMessageBatch('https://example.test/inbox', 'query', undefined, 'test-token', 'page-2', controller.signal);
  assert.deepEqual(decode(calls[1][2]), { cursor: 'page-2' });
  assert.equal(calls[1][4], undefined);
  assert.equal(calls[1][3], 'test-token');
  assert.equal(calls[1][5], controller.signal);
  // Cached first pages may supply both an initial body and a cursor.
  await inboxes.fetchMessageBatch('https://example.test/inbox', 'query', body, undefined, 'cached-page', controller.signal);
  assert.deepEqual(decode(calls[2][2]), { cursor: 'cached-page' });
});

test('export gets a valid empty initial body and the same continuation contract', async () => {
  const { calls, inboxes } = fixture();
  await inboxes.fetchMessageBatch('https://example.test/inbox', 'export', undefined, 'test-token');
  assert.deepEqual(decode(calls[0][2]), {});
  await inboxes.fetchMessageBatch('https://example.test/inbox', 'export', undefined, 'test-token', 'export-next');
  assert.deepEqual(decode(calls[1][2]), { cursor: 'export-next' });
  assert.equal(calls[1][4], undefined);
});

test('the compatibility adapter is idempotent and preserves errors', async () => {
  const { client, inboxes } = fixture();
  const adapter = inboxes.fetchMessageBatch;
  installInboxCursorCompatibility(client);
  assert.equal(inboxes.fetchMessageBatch, adapter);
  const failure = Error('cursor expired');
  const failing = installInboxCursorCompatibility({ inboxes: { async fetchMessageBatch() { throw failure; } } });
  await assert.rejects(failing.inboxes.fetchMessageBatch('https://example.test', 'query', undefined, undefined, 'cursor'), error => error === failure);
});

test('the pinned production SDK supports the adapter boundary', () => {
  const require = createRequire(import.meta.url);
  const { GraffitiDecentralized } = require('@graffiti-garden/implementation-decentralized');
  const client = new GraffitiDecentralized();
  assert.equal(installInboxCursorCompatibility(client), client);
});

test('the production SDK consumes multiple inbox pages using cursor bodies', async () => {
  const require = createRequire(import.meta.url);
  const { GraffitiDecentralized } = require('@graffiti-garden/implementation-decentralized');
  const client = installInboxCursorCompatibility(new GraffitiDecentralized());
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    const body = decode(options.body);
    requests.push({ url, body, authorization: options.headers.Authorization });
    const first = requests.length === 1;
    return new Response(encode({ results: [], hasMore: first, cursor: first ? 'page-2' : 'end' }), {
      headers: { 'Content-Type': 'application/cbor' },
    });
  };
  try {
    const iterator = client.graffiti.inboxes.query('https://protocol-test.example/inbox', [new Uint8Array(32)], {}, 'test-token');
    assert.equal((await iterator.next()).done, true);
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[0].body, { tags: [new Uint8Array(32)], schema: {} });
    assert.deepEqual(requests[1].body, { cursor: 'page-2' });
    assert.ok(requests.every(request => request.url === 'https://protocol-test.example/inbox/query'));
    assert.ok(requests.every(request => request.authorization === 'Bearer test-token'));
  } finally { globalThis.fetch = originalFetch; }
});

test('production SDK reads current p and legacy l messages across nonempty pages', async () => {
  const require = createRequire(import.meta.url);
  const { GraffitiDecentralized } = require('@graffiti-garden/implementation-decentralized');
  const client = installInboxCursorCompatibility(new GraffitiDecentralized());
  const originalFetch = globalThis.fetch;
  let requests = 0;
  const object = { value: { name: 'Restored profile' }, channels: ['test'], actor: 'https://actor.example/alice', url: 'https://object.example/profile' };
  globalThis.fetch = async () => {
    const first = requests++ === 0;
    return new Response(encode({ results: [{ id: first ? 'current' : 'legacy', m: { t: [], o: object, m: new Uint8Array() }, ...(first ? { p: 2 } : { l: 1 }) }], hasMore: first, cursor: first ? 'next' : 'end' }), { headers: { 'Content-Type': 'application/cbor' } });
  };
  try {
    const received = [];
    for await (const message of client.graffiti.inboxes.query('https://nonempty-test.example/inbox', [], {})) received.push(message);
    assert.equal(requests, 2);
    assert.deepEqual(received.map(m => m.l), [0, 1]);
    assert.ok(received.every(m => m.m.o.value.name === 'Restored profile'));
    assert.ok(received.every(m => !Object.hasOwn(m, 'p')));
  } finally { globalThis.fetch = originalFetch; }
});

test('inbox adapter preserves malformed values for strict SDK rejection', async () => {
  const original = { results: [{ id: 'bad', p: 'invalid' }, { id: 'ambiguous', l: 1, p: 2 }], hasMore: false, cursor: 'end' };
  const client = installInboxCursorCompatibility({ inboxes: { async fetchMessageBatch() { return { response: new Response(encode(original)), waitTil: 123 }; } } });
  const batch = await client.inboxes.fetchMessageBatch('https://example.test', 'query');
  assert.deepEqual(decode(new Uint8Array(await batch.response.arrayBuffer())), original);
  assert.equal(batch.waitTil, 123);
});

test('boolean provider flags recover profiles and friendships through real SDK validation', async () => {
  const { GraffitiRepository } = await import('../src/repository.js');
  const { APP, friendsFrom } = await import('../src/domain.js');
  const require = createRequire(import.meta.url);
  const { GraffitiDecentralized } = require('@graffiti-garden/implementation-decentralized');
  const client = installInboxCursorCompatibility(new GraffitiDecentralized());
  const core = client.graffiti;
  const alice = 'did:example:alice', bob = 'did:example:bob';
  const make = (actor, type, value, allowed) => core.objectEncoding.encode({
    value: { app: APP, version: 1, type, createdAt: type === 'accept' ? 2 : 1, ...value }, channels: [APP], ...(allowed ? { allowed } : {}),
  }, actor, 0);
  const profile = await make(alice, 'profile', { name: 'Alice' });
  const request = await make(alice, 'request', { target: bob }, [alice, bob]);
  const accept = await make(bob, 'accept', { request: request.object.url }, [alice, bob]);
  const fixtures = [profile, request, accept];
  core.dids.resolve = async () => ({ service: [{ id: '#graffitiStorageBucket', type: 'GraffitiStorageBucket', serviceEndpoint: 'https://storage.test' }] });
  core.storageBuckets.get = async (_endpoint, key) => fixtures[Number(key)].objectBytes;
  core.inboxes.label = async () => {}; // No network writes during validation.
  const validate = core.objectEncoding.validate.bind(core.objectEncoding);
  let validated = 0;
  core.objectEncoding.validate = async (...args) => { validated++; return validate(...args); };
  const originalFetch = globalThis.fetch;
  let page = 0;
  globalThis.fetch = async (_url, options) => {
    const first = page++ === 0;
    if (!first) assert.deepEqual(decode(options.body), { cursor: 'friend-page' });
    const indices = first ? [0, 1] : [2];
    return new Response(encode({ results: indices.map(i => ({ id: 'message-' + i, p: i % 2 === 0, m: {
      o: fixtures[i].object, t: fixtures[i].tags,
      m: encode({ k: String(i), r: 0, ...(fixtures[i].allowedTickets ? { s: fixtures[i].allowedTickets, n: [] } : {}) }),
    } })), hasMore: first, cursor: first ? 'friend-page' : 'end' }));
  };
  try {
    const api = { async *discover() {
      for await (const result of core.querySingleEndpoint('https://boolean-test.example/inbox', { tags: [], objectSchema: {} }, undefined, alice)) yield { object: result.object, tombstone: result.tombstone };
    } };
    const rows = await new GraffitiRepository({ actor: alice }, api).list();
    assert.equal(validated, 3);
    assert.equal(rows.find(o => o.value.type === 'profile').value.name, 'Alice');
    assert.deepEqual(friendsFrom(rows, alice), [bob]);
    assert.deepEqual(friendsFrom(rows, bob), [alice]);
    assert.equal(rows.find(o => o.value.type === 'request').allowed.length, 2);
  } finally { globalThis.fetch = originalFetch; }
});

test('legacy private envelopes recover accepted friends without bypassing recipient attestations', async () => {
  const { APP, friendsFrom } = await import('../src/domain.js');
  const { GraffitiDecentralized } = createRequire(import.meta.url)('@graffiti-garden/implementation-decentralized');
  const core = installInboxCursorCompatibility(new GraffitiDecentralized()).graffiti;
  const alice = 'did:example:alice', bob = 'did:example:bob', mallory = 'did:example:mallory';
  const make = (actor, type, value, createdAt) => core.objectEncoding.encode({ value: { app: APP, version: 1, type, createdAt, ...value }, channels: [APP], allowed: [alice, bob] }, actor, 0);
  const request = await make(alice, 'request', { target: bob }, 1);
  const acceptance = await make(bob, 'accept', { request: request.object.url }, 2);
  const fixtures = [request, acceptance];
  core.dids.resolve = async () => ({ service: [{ id: '#graffitiStorageBucket', type: 'GraffitiStorageBucket', serviceEndpoint: 'https://storage.test' }] });
  core.storageBuckets.get = async (_endpoint, key) => fixtures[Number(key)].objectBytes;
  core.inboxes.label = async () => {};
  const envelope = (index, ticketIndex) => ({ id: 'message-' + index, l: 0, m: {
    o: fixtures[index].object, t: fixtures[index].tags,
    m: encode({ k: String(index), r: 0, a: fixtures[index].allowedTickets[ticketIndex], i: ticketIndex }),
  } });
  const received = await Promise.all(fixtures.map((_f, i) => core.processOneLabeledMessage('https://inbox.test', envelope(i, 0), undefined, alice)));
  assert.deepEqual(friendsFrom(received.map(r => r.object), alice), [bob]);
  assert.ok(received.every(r => r.object.allowed.length === 1 && r.object.allowed[0] === alice));
  assert.equal(acceptance.object.allowed.length, 2); // No mutation of cached provider data.
  const originalError = console.error;
  console.error = () => {}; // Expected SDK validation failures below.
  try {
    assert.equal(await core.processOneLabeledMessage('https://inbox.test', envelope(1, 1), undefined, alice), undefined);
    assert.equal(await core.processOneLabeledMessage('https://inbox.test', envelope(1, 0), undefined, mallory), undefined);
    const forged = envelope(1, 0);
    forged.m = { ...forged.m, o: { ...forged.m.o, value: { ...forged.m.o.value, request: 'forged' } } };
    assert.equal(await core.processOneLabeledMessage('https://inbox.test', forged, undefined, alice), undefined);
  } finally { console.error = originalError; }
});
