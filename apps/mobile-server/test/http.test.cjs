const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('node:http');
const test = require('node:test');
const { comparePushSchedule } = require('@poweron/shared/push');
const { createRemoteScheduleFeed, createScheduleFeed, kyivDate, REFRESH_INTERVAL_MS } = require('@poweron/shared/schedule');
const { createMobileHandler } = require('../dist/http');
const { createMobileSchedule } = require('../dist/schedule');

test('mobile API keeps device preferences private and separate from push subscriptions', async (t) => {
  const profiles = new Map();
  const snapshot = { fetchedAt: 1 };
  const backend = createMobileHandler('.', {
    read: () => ({ snapshot }),
    refresh: async () => ({ snapshot }),
  }, {
    publicKey: 'test-public-key',
    async getDevice(token) { return profiles.get(token); },
    async saveDevice(token, profile, baseline) {
      assert.equal(baseline, snapshot);
      const device = { ...profile, notificationsEnabled: profiles.get(token)?.notificationsEnabled ?? false };
      profiles.set(token, device);
      return device;
    },
    async subscribe(token, subscription) {
      assert.equal(subscription.endpoint, 'https://fcm.googleapis.com/example');
      const device = profiles.get(token);
      if (!device?.groups.length) return false;
      device.notificationsEnabled = true;
      return true;
    },
    async unsubscribe(token) {
      const device = profiles.get(token);
      if (device) device.notificationsEnabled = false;
    },
  });
  const server = createServer(backend);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  const token = 'a'.repeat(64);
  const secondToken = 'b'.repeat(64);
  const request = (path, method, token, body) => fetch(origin + path, {
    method,
    headers: {
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body && JSON.stringify(body),
  });
  assert.equal((await request('/api/device', 'GET')).status, 401);
  assert.equal((await request('/api/device', 'GET', token)).status, 404);
  assert.equal((await request('/api/device', 'PUT', token, { name: null, groups: ['9.3'] })).status, 400);
  const created = await request('/api/device', 'PUT', token, { name: '  Test  ', groups: ['5.2', '5.2'] });
  assert.deepEqual(await created.json(), { name: 'Test', groups: ['5.2'], notificationsEnabled: false });
  assert.equal(created.headers.get('cache-control'), 'no-store');
  assert.equal((await request('/api/device', 'GET', secondToken)).status, 404);
  const subscription = {
    endpoint: 'https://fcm.googleapis.com/example',
    keys: { p256dh: 'A'.repeat(87), auth: 'A'.repeat(22) },
  };
  assert.equal((await request('/api/push/subscription', 'PUT', secondToken, subscription)).status, 409);
  assert.equal((await request('/api/push/subscription', 'PUT', token, subscription)).status, 204);
  assert.equal((await (await request('/api/device', 'GET', token)).json()).notificationsEnabled, true);
  assert.equal((await request('/api/push/subscription', 'DELETE', token)).status, 204);
  assert.deepEqual(await (await request('/api/device', 'GET', token)).json(),
    { name: 'Test', groups: ['5.2'], notificationsEnabled: false });
  assert.equal((await request('/api/auth/sign-in/social', 'POST', undefined, {})).status, 404);
});

test('a viewer refresh returns the latest schedule while bot checks handle Web Push', async (t) => {
  // Keep the fixture's cooldown in the past for the bot while controlling time in the mobile API.
  const day = new Date();
  day.setUTCDate(day.getUTCDate() - 2);
  const start = day.setUTCHours(12, 0, 0, 0);
  let now = start;
  let groups = { '1.1': '10:00', '2.1': '12:00' };
  let upstreamUnavailable = false;
  let upstreamRequests = 0;
  const feed = createScheduleFeed(async () => {
    upstreamRequests++;
    if (upstreamUnavailable) throw new Error('Upstream unavailable');
    return { fetchedAt: now, today: { date: kyivDate(now), headers: [], imageUrl: '', groups } };
  }, () => now, () => {});
  let saved;
  let baseline;
  const published = [];
  const webAlerts = [];
  const schedule = createMobileSchedule(feed, {
    async saveSchedule(snapshot) { saved = snapshot; },
    async publish(snapshot) {
      assert.equal(saved, snapshot);
      published.push(snapshot.fetchedAt);
      const change = comparePushSchedule(snapshot, ['1.1'], baseline);
      baseline = change.baseline;
      webAlerts.push(...change.changes);
    },
  });
  const server = createServer(createMobileHandler('.', {
    read: schedule.read,
    refresh: () => schedule.refresh('manual'),
    refreshForViewer: schedule.refreshForViewer,
  }, {}));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  const bot = createRemoteScheduleFeed(origin);

  await bot.refresh();
  await schedule.waitForDelivery();
  assert.deepEqual(published, [start]);
  assert.deepEqual(webAlerts, []);

  now += REFRESH_INTERVAL_MS;
  groups = { ...groups, '2.1': '14:00' };
  await bot.refresh();
  await schedule.waitForDelivery();
  assert.deepEqual(webAlerts, []);

  now += REFRESH_INTERVAL_MS;
  groups = { ...groups, '1.1': '11:00' };
  const view = await fetch(origin + '/api/schedule/view', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  });
  assert.equal(view.status, 200);
  assert.equal((await view.json()).snapshot.today.groups['1.1'], '11:00');
  await schedule.waitForDelivery();
  assert.deepEqual(published, [start, start + REFRESH_INTERVAL_MS]);
  assert.deepEqual(webAlerts, []);
  assert.equal(upstreamRequests, 3);

  await Promise.all([bot.refresh(), schedule.refresh('scheduled')]);
  await bot.refresh();
  await schedule.waitForDelivery();
  assert.deepEqual(published, [start, start + REFRESH_INTERVAL_MS, now]);
  assert.deepEqual(webAlerts.map(({ date }) => date), [kyivDate(now)]);
  assert.equal(upstreamRequests, 3);

  now += REFRESH_INTERVAL_MS;
  upstreamUnavailable = true;
  assert.ok((await bot.refresh()).error);
  await schedule.waitForDelivery();
  assert.equal(published.length, 3);
  assert.equal(webAlerts.length, 1);
});
