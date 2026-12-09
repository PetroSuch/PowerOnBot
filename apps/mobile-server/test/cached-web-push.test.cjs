const assert = require('node:assert/strict');
const test = require('node:test');
const { loadMobilePushPublisher, webPushOwner } = require('@poweron/shared/mobile-push');
const { comparePushSchedule } = require('@poweron/shared/push');

test('startup Web Push publisher reads device details once and guards cached deliveries', async () => {
  const start = Date.UTC(2026, 0, 10, 12);
  const snapshot = (fetchedAt, hours) => ({
    fetchedAt,
    today: { date: '2026-01-10', headers: [], imageUrl: '', groups: { '1.1': hours } },
  });
  const device = (id) => ({
    device_key: Buffer.from([id]),
    groups: ['1.1'],
    baseline: comparePushSchedule(snapshot(start, '10:00'), ['1.1']).baseline,
    revision: '0',
    subscription: { endpoint: 'https://fcm.googleapis.com/' + id, keys: { p256dh: 'key', auth: 'auth' } },
  });
  const rows = [device(1), device(2), device(3)];
  const disabled = new Set();
  const sent = [];
  const commits = [];
  let loads = 0;
  let failFirst = true;
  const db = {
    async query(sql) {
      assert.match(sql, /SELECT p\.device_key/);
      loads++;
      return { rows: rows.map((row) => ({ ...row })) };
    },
    async connect() {
      let candidate;
      let id;
      let expired = false;
      return {
        async query(sql, args) {
          if (/^\s*UPDATE/.test(sql)) {
            assert.match(sql, /revision = \$3 AND enabled/);
            assert.match(sql, /subscription = \$4 AND baseline = \$5/);
            const [nextBaseline, key, revision, subscription, previousBaseline] = args;
            id = key[0];
            const row = rows.find((item) => item.device_key[0] === id);
            if (disabled.has(id) || row.revision !== revision || row.baseline !== previousBaseline
              || row.subscription !== subscription) return { rowCount: 0 };
            candidate = { row, nextBaseline };
            return { rowCount: 1 };
          }
          if (sql.startsWith('DELETE')) expired = true;
          if (sql === 'COMMIT' && candidate) {
            if (expired) disabled.add(id);
            else candidate.row.baseline = candidate.nextBaseline;
            commits.push(id);
          }
        },
        release() {},
      };
    },
  };
  const publisher = await loadMobilePushPublisher(db, async (subscription, payload) => {
    const id = Number(subscription.endpoint.split('/').at(-1));
    sent.push(id);
    const { notification } = JSON.parse(Buffer.from(payload, 'utf8').toString('utf8'));
    assert.equal(notification.title, 'PowerOn · Графік відключень');
    assert.equal(notification.body, 'Графік відключень на сьогодні змінився. Групи 1.1.');
    if (id === 1 && failFirst) throw Object.assign(new Error('temporary failure'), { statusCode: 503 });
    if (id === 3) throw Object.assign(new Error('expired'), { statusCode: 410 });
  });
  assert.equal(publisher.count, 3);
  assert.equal(webPushOwner('telegram'), 'telegram');
  disabled.add(2);
  const next = snapshot(start + 1000, '11:00');
  assert.deepEqual(await publisher.publish(next), {
    accepted: 0, unchanged: 0, initialized: 0, inactive: 1, expired: 1, failed: 1, providerStatuses: [503],
  });
  assert.deepEqual(sent, [1, 3]);
  assert.deepEqual(commits, [3]);
  assert.equal(publisher.count, 1);
  failFirst = false;
  const [retried, alreadyProcessed] = await Promise.all([publisher.publish(next), publisher.publish(next)]);
  assert.equal(retried.accepted, 1);
  assert.equal(retried.failed, 0);
  assert.equal(alreadyProcessed, undefined);
  assert.deepEqual(sent, [1, 3, 1]);
  assert.deepEqual(commits, [3, 1]);
  assert.equal(loads, 1);
});
