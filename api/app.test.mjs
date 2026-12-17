import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { createApi, createOccurrenceStore } from './app.mjs';

const dayPath = 'users/account/days/';
const catalogPath = 'users/account/settings/calendar';
const date = '2026-12-17';
const requestId = 'c0e8e917-ca05-4d60-9eaa-c851b1c8b2df';

function fixture(day, activity = { id: 'cigarette', categoryId: 'health' }) {
  const documents = new Map([
    [catalogPath, { activities: [activity], categories: [{ id: 'health' }] }],
    [dayPath + date, day]
  ]);
  function ref(path) {
    return {
      path,
      doc: id => ref(path + '/' + id),
      collection: name => ref(path + '/' + name)
    };
  }
  const db = {
    collection: ref,
    runTransaction: callback => callback({
      get: async ({ path }) => ({
        exists: documents.get(path) !== undefined,
        data: () => structuredClone(documents.get(path))
      }),
      set({ path }, value, options) {
        assert.deepEqual(options, { merge: true });
        const previous = documents.get(path);
        documents.set(path, { ...previous, ...value, details: { ...previous?.details, ...value.details } });
      },
      create({ path }, value) {
        assert(!documents.has(path));
        documents.set(path, value);
      }
    })
  };
  return { documents, store: createOccurrenceStore({ db, uid: 'account', activityId: 'cigarette' }) };
}

test('increments legacy entries, preserves other activities and replays across midnight', async () => {
  const { documents, store } = fixture({
    activities: ['cigarette', 'run'],
    details: { cigarette: { note: 'keep' }, run: { count: 1, distance: 5 } }
  });
  const result = await store.addOccurrence({ key: requestId, date });
  assert.deepEqual(result, { activityId: 'cigarette', date, count: 2, replayed: false });
  assert.deepEqual(documents.get(dayPath + date), {
    activities: ['cigarette', 'run'],
    details: { cigarette: { count: 2, note: 'keep' }, run: { count: 1, distance: 5 } }
  });
  assert.deepEqual(await store.addOccurrence({ key: requestId, date: '2026-12-18' }), { ...result, replayed: true });
  assert(!documents.has(dayPath + '2026-12-18'));
});

test('rejects inactive activities and counts above the UI limit', async () => {
  const archived = fixture(undefined, { id: 'cigarette', inactivePeriods: [{ from: date, reason: 'archived' }] });
  await assert.rejects(archived.store.addOccurrence({ key: requestId, date }), { message: 'activity_inactive' });
  const capped = fixture({ activities: ['cigarette'], details: { cigarette: { count: 1000 } } });
  await assert.rejects(capped.store.addOccurrence({ key: requestId, date }), { message: 'daily_limit_reached' });
  assert.equal(capped.documents.size, 2);
});

test('HTTP writes only with the configured bearer and an idempotency key', async t => {
  const { store } = fixture(undefined);
  const token = 'ab'.repeat(32);
  const server = createApi({
    tokenDigest: createHash('sha256').update(token).digest(),
    addOccurrence: store.addOccurrence,
    dateKey: () => date,
    revision: 'test'
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = headers => fetch(base + '/v1/occurrences', { method: 'POST', headers });
  const headers = { Authorization: 'Bearer ' + token, 'Idempotency-Key': requestId };
  assert.deepEqual(await (await fetch(base + '/health')).json(), { ok: true, revision: 'test' });
  assert.equal((await post({ 'Idempotency-Key': requestId })).status, 401);
  assert.equal((await post({ Authorization: headers.Authorization })).status, 400);
  const first = await post(headers);
  assert.equal(first.status, 201);
  assert.equal((await first.json()).count, 1);
  const replay = await post(headers);
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), { activityId: 'cigarette', date, count: 1, replayed: true });
});
