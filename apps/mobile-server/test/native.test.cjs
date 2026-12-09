const assert = require('node:assert/strict');
const { once } = require('node:events');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const { createServer } = require('node:http');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');
const { createMobileHandler } = require('../dist/http');
const { openNativeStore } = require('../dist/native-store');

test('native push uses bot-approved snapshots and persists delivery across retries and restarts', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'poweron-native-'));
  const file = join(directory, 'native-devices.json');
  const installation = 'a'.repeat(64);
  const otherInstallation = 'b'.repeat(64);
  const pushSecret = 'c'.repeat(64);
  const publishRoute = '/internal/native-push/publish';
  const start = Date.parse('2026-01-10T12:00:00Z');
  const day = (date, groups) => ({ date, groups, headers: [], imageUrl: '' });
  let snapshot = { fetchedAt: start, today: day('2026-01-10', { '1.1': '10:00', '2.1': '12:00' }) };
  const sent = [];
  let tomorrowAttempts = 0;
  let permanentlyUnregistered = false;
  const send = async (token, push) => {
    assert.equal(token, 'fcm_registration_12345');
    sent.push(push);
    if (permanentlyUnregistered) return 'unregistered';
    if (push.date === '2026-01-11' && tomorrowAttempts++ === 0) throw new Error('Transient failure');
    return 'sent';
  };
  const store = await openNativeStore(file, send);
  const read = () => ({ snapshot, refreshFailed: false, nextFetchAt: 0 });
  const server = createServer(createMobileHandler(directory, { read, refresh: async () => read() },
    {}, undefined, { store, pushSecret }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { force: true, recursive: true });
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const request = (path, method, token, body) => fetch(origin + path, {
    method,
    headers: {
      Origin: 'capacitor://localhost',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body && JSON.stringify(body),
  });
  const publish = (token = pushSecret, fetchedAt = snapshot.fetchedAt) => request(publishRoute, 'POST', token, { fetchedAt });

  const preflight = await request('/api/native/device', 'OPTIONS');
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'capacitor://localhost');
  const profile = await request('/api/native/device', 'PUT', installation, { name: 'Test', groups: ['1.1'] });
  assert.deepEqual(await profile.json(), { name: 'Test', groups: ['1.1'], notificationsEnabled: false });
  assert.equal((await request('/api/native/device', 'GET', otherInstallation)).status, 404);
  const subscription = { token: 'fcm_registration_12345' };
  assert.equal((await request('/api/native/push/subscription', 'PUT', installation, subscription)).status, 204);
  assert.equal((await publish(otherInstallation)).status, 401);
  assert.equal((await publish(pushSecret, start - 1)).status, 409);

  snapshot = { fetchedAt: start + 1000, today: day('2026-01-10', { '1.1': '10:00', '2.1': '13:00' }) };
  assert.equal((await publish()).status, 204);
  assert.equal(sent.length, 0);
  snapshot = {
    fetchedAt: start + 2000,
    today: day('2026-01-10', { '1.1': '11:00', '2.1': '13:00' }),
    tomorrow: day('2026-01-11', { '1.1': '09:00' }),
  };
  await request('/api/schedule/refresh', 'POST', undefined, {});
  assert.equal(sent.length, 0);
  assert.equal((await publish()).status, 500);
  assert.equal((await publish()).status, 204);
  assert.deepEqual(sent.map(({ date }) => date), ['2026-01-10', '2026-01-11', '2026-01-11']);
  assert.equal(sent[1].id, sent[2].id);
  assert.deepEqual(sent[0].groups, ['1.1']);

  const restarted = await openNativeStore(file, send);
  assert.equal((await readFile(file, 'utf8')).includes(installation), false);
  await restarted.publish(() => snapshot);
  assert.equal(sent.length, 3);
  permanentlyUnregistered = true;
  snapshot = { ...snapshot, fetchedAt: start + 3000, today: day('2026-01-10', { '1.1': '12:00' }) };
  await restarted.publish(() => snapshot);
  assert.deepEqual(restarted.getDevice(installation), { name: 'Test', groups: ['1.1'], notificationsEnabled: false });
});
