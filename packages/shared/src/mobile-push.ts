import type { Pool } from 'pg';
import type { ScheduleSnapshot } from './index';
import { comparePushSchedule, type Baseline, type PushSubscription } from './push';

export type SendWebPush = (subscription: PushSubscription, payload: string) => Promise<unknown>;
export type VapidDetails = { subject: string; publicKey: string; privateKey: string };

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
  async function deliver(device: Device) {
    if (device.inactive) return;
    const { baseline, changes } = comparePushSchedule(snapshot, device.groups, device.baseline);
    if (!changes.length && (device.baseline.today || !baseline.today)) return;

    const client = await db.connect();
    try {
      await client.query('BEGIN');
      // Lock only a row whose cached settings and baseline still match. A failed send rolls back the baseline.
      const update = await client.query(`
        UPDATE mobile_push_subscriptions SET baseline = $1
        WHERE device_key = $2 AND revision = $3 AND enabled
          AND subscription = $4 AND baseline = $5
      `, [baseline, device.device_key, device.revision, device.subscription, device.baseline]);
      let inactive = update.rowCount !== 1;
      if (!inactive && changes.length) {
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
        } catch (error) {
          const { statusCode } = error as { statusCode?: number };
          if (statusCode !== 404 && statusCode !== 410) throw error;
          await client.query('DELETE FROM mobile_push_subscriptions WHERE device_key = $1', [device.device_key]);
          inactive = true;
        }
      }
      await client.query('COMMIT');
      device.inactive = inactive;
      device.baseline = baseline;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  let failed = false;
  for (let index = 0; index < devices.length; index += 10) {
    const batch = await Promise.allSettled(devices.slice(index, index + 10).map(deliver));
    failed ||= batch.some((result) => result.status === 'rejected');
  }
  if (failed) throw new Error('Some Web Push notifications could not be delivered');
}

export async function loadMobilePushPublisher(db: Pick<Pool, 'query' | 'connect'>, send: SendWebPush) {
  const devices = await readMobilePushDevices(db);
  let delivery = Promise.resolve();
  let lastPublished = 0;

  function publish(snapshot: ScheduleSnapshot) {
    const work = delivery.then(async () => {
      if (snapshot.fetchedAt <= lastPublished) return;
      await publishMobilePush(db, devices, snapshot, send);
      lastPublished = snapshot.fetchedAt;
    });
    delivery = work.catch(() => {});
    return work;
  }

  return {
    get count() { return devices.filter((device) => !device.inactive).length; },
    publish,
    waitForDelivery: () => delivery,
  };
}
