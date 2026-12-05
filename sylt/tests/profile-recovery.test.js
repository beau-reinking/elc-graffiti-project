import test from 'node:test';
import assert from 'node:assert/strict';
import { GraffitiRepository } from '../src/repository.js';

test('saved profiles survive discovery delay and later reconcile without duplicates', async () => {
  const actor = 'did:example:alice';
  let rows = [], failed = false;
  const api = {
    async post(object) { return { ...object, actor, url: 'https://example.test/profile' }; },
    async *discover() { if (failed) yield { error: Error('raw protocol details') }; else for (const object of rows) yield { object }; },
  };
  const repo = new GraffitiRepository({ actor }, api);
  const saved = await repo.post('profile', { name: 'Alice', instrument: 'Piano', interests: 'Jazz' }, null);
  assert.deepEqual(await repo.list(), [saved]);
  failed = true;
  await assert.rejects(repo.list(), error => error.message.includes('has not been removed') && !error.message.includes('raw protocol'));
  failed = false;
  assert.deepEqual(await repo.list(), [saved]);
  rows = [saved];
  assert.deepEqual(await repo.list(), [saved]);
  rows = [];
  assert.deepEqual(await repo.list(), []); // Do not resurrect remotely removed profiles.
  assert.deepEqual(await new GraffitiRepository({ actor: 'did:example:bob' }, api).list(), []);
});

test('failed profile writes never replace the displayed successful profile', async () => {
  const api = { async post() { throw Error('write failed'); }, async *discover() {} };
  const repo = new GraffitiRepository({ actor: 'did:example:alice' }, api);
  await assert.rejects(repo.post('profile', { name: 'Alice' }, null), /write failed/);
  assert.deepEqual(await repo.list(), []);
});
