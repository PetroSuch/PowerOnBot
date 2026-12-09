import type { Pool } from 'pg';
import type { ScheduleSnapshot } from './index';
import { comparePushSchedule, type Baseline, type PushSubscription } from './push';

export type SendWebPush = (subscription: PushSubscription, payload: string) => Promise<unknown>;
export type VapidDetails = { subject: string; publicKey: string; privateKey: string };

type DeliveryOutcome = 'accepted' | 'unchanged' | 'initialized' | 'inactive' | 'expired';

type Device = {
  device_key: Buffer;
  subscription: PushSubscription;
  baseline: Baseline;
  groups: string[];
  revision: string;
  inactive?: boolean;
};

export function webPushOwner(value?: string) {
  if (value === undefined || value === 'mobile') return 'mobile';
  if (value === 'telegram') return 'telegram';
  throw new Error('PWA_PUSH_OWNER must be mobile or telegram');
}

export async function readMobilePushDevices(db: Pick<Pool, 'query'>): Promise<Device[]> {
  const { rows } = await db.query<Device>(`
    SELECT p.device_key, p.subscription, p.baseline, p.revision,
      ARRAY(SELECT group_id FROM mobile_device_groups g WHERE g.device_key = p.device_key ORDER BY group_id) AS groups
    FROM mobile_push_subscriptions p
    WHERE p.enabled AND EXISTS (SELECT 1 FROM mobile_device_groups g WHERE g.device_key = p.device_key)
  `);
  return rows;
}

export async function publishMobilePush(
  db: Pick<Pool, 'connect'>, devices: Device[], snapshot: ScheduleSnapshot, send: SendWebPush,
) {
  async function deliver(device: Device): Promise<DeliveryOutcome> {
    if (device.inactive) return 'inactive';
    const { baseline, changes } = comparePushSchedule(snapshot, device.groups, device.baseline);
    if (!changes.length && (device.baseline.today || !baseline.today)) return 'unchanged';

    const client = await db.connect();
    try {
      await client.query('BEGIN');
      // Lock only a row whose cached settings and baseline still match. A failed send rolls back the baseline.
      const update = await client.query(`
        UPDATE mobile_push_subscriptions SET baseline = $1
        WHERE device_key = $2 AND revision = $3 AND enabled
          AND subscription = $4 AND baseline = $5
      `, [baseline, device.device_key, device.revision, device.subscription, device.baseline]);
      let outcome: DeliveryOutcome = update.rowCount === 1 ? 'initialized' : 'inactive';
      if (outcome === 'initialized' && changes.length) {
        const body = changes.map(({ title }) => title).join('. ');
        const url = '/?schedule=' + encodeURIComponent(changes[0].date);
        try {
          await send(device.subscription, JSON.stringify({
            notification: {
              title: 'PowerOn · Графік відключень',
              body: `${body}. Групи ${device.groups.join(', ')}.`,
              icon: '/icons/icon-192.png',
              data: { onActionClick: { default: { operation: 'navigateLastFocusedOrOpen', url } } },
            },
          }));
          outcome = 'accepted';
        } catch (error) {
          const { statusCode } = error as { statusCode?: number };
          if (statusCode !== 404 && statusCode !== 410) throw error;
          await client.query('DELETE FROM mobile_push_subscriptions WHERE device_key = $1', [device.device_key]);
          outcome = 'expired';
        }
      }
      await client.query('COMMIT');
      device.inactive = outcome === 'inactive' || outcome === 'expired';
      device.baseline = baseline;
      return outcome;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  const report = { accepted: 0, unchanged: 0, initialized: 0, inactive: 0, expired: 0, failed: 0 };
  const providerStatuses = new Set<number>();
  for (let index = 0; index < devices.length; index += 10) {
    const batch = await Promise.allSettled(devices.slice(index, index + 10).map(deliver));
    for (const result of batch) {
      if (result.status === 'fulfilled') {
        report[result.value]++;
      } else {
        report.failed++;
        const status = (result.reason as { statusCode?: unknown } | undefined)?.statusCode;
        if (typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599) {
          providerStatuses.add(status);
        }
      }
    }
  }
  return { ...report, providerStatuses: [...providerStatuses].sort((a, b) => a - b) };
}

export async function loadMobilePushPublisher(db: Pick<Pool, 'query' | 'connect'>, send: SendWebPush) {
  const devices = await readMobilePushDevices(db);
  let delivery = Promise.resolve();
  let lastPublished = 0;

  function publish(snapshot: ScheduleSnapshot) {
    const work = delivery.then(async () => {
      if (snapshot.fetchedAt <= lastPublished) return;
      const report = await publishMobilePush(db, devices, snapshot, send);
      if (!report.failed) lastPublished = snapshot.fetchedAt;
      return report;
    });
    delivery = work.then(() => {}, () => {});
    return work;
  }

  return {
    get count() { return devices.filter((device) => !device.inactive).length; },
    publish,
    waitForDelivery: () => delivery,
  };
}
