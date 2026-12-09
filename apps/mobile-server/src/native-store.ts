import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { MobileDevice, ScheduleSnapshot } from '@poweron/shared';
import { comparePushSchedule, type Baseline } from '@poweron/shared/push';

type Profile = Pick<MobileDevice, 'groups' | 'name'>;
type Device = Profile & { token?: string; baseline?: Baseline };
type Push = { id: string; date: string; title: string; groups: string[] };
export type SendNativePush = (token: string, push: Push) => Promise<'sent' | 'unregistered'>;

function key(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

function profile(device: Device): MobileDevice {
  return { name: device.name, groups: device.groups, notificationsEnabled: !!device.token };
}

export async function openNativeStore(file: string, send?: SendNativePush) {
  let devices = new Map<string, Device>();
  try {
    const contents = JSON.parse(await fs.readFile(file, 'utf8')) as Record<string, Device>;
    devices = new Map(Object.entries(contents));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }

  let pending = Promise.resolve();
  function serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = pending.then(operation);
    pending = result.then(() => {}, () => {});
    return result;
  }

  async function commit(next: Map<string, Device>) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const temporary = file + '.' + randomUUID() + '.tmp';
    try {
      await fs.writeFile(temporary, JSON.stringify(Object.fromEntries(next), null, 2) + '\n', {
        flag: 'wx', mode: 0o600, flush: true,
      });
      await fs.rename(temporary, file);
    } catch (error) {
      await fs.rm(temporary, { force: true }).catch(() => {});
      throw error;
    }
    devices = next;
  }

  function getDevice(installation: string) {
    const saved = devices.get(key(installation));
    return saved && profile(saved);
  }

  function saveDevice(installation: string, update: Profile, snapshot?: ScheduleSnapshot) {
    return serialize(async () => {
      const id = key(installation);
      const saved = devices.get(id);
      const next = { ...saved, ...update };
      if (saved?.token && saved.groups.join(',') !== update.groups.join(',')) {
        next.baseline = snapshot ? comparePushSchedule(snapshot, update.groups).baseline : {};
      }
      await commit(new Map(devices).set(id, next));
      return profile(next);
    });
  }

  function subscribe(installation: string, token: string, snapshot?: ScheduleSnapshot) {
    return serialize(async () => {
      const id = key(installation);
      const saved = devices.get(id);
      if (!saved || (!saved.groups.length && !saved.token)) return false;
      if (saved.token === token) return true;
      const next = new Map(devices);
      for (const [otherId, other] of next) {
        if (other.token === token) next.set(otherId, { groups: other.groups, name: other.name });
      }
      const baseline = saved.token ? saved.baseline : snapshot && comparePushSchedule(snapshot, saved.groups).baseline;
      await commit(next.set(id, { ...saved, token, baseline }));
      return true;
    });
  }

  function unsubscribe(installation: string) {
    return serialize(async () => {
      const id = key(installation);
      const saved = devices.get(id);
      if (saved?.token) await commit(new Map(devices).set(id, { name: saved.name, groups: saved.groups }));
    });
  }

  // Take the current snapshot inside the serialized operation to keep queued checks in order.
  function publish(readSnapshot: () => ScheduleSnapshot | undefined) {
    return serialize(async () => {
      const snapshot = readSnapshot();
      if (!snapshot || !send) return false;
      const next = new Map(devices);
      let failed = false;
      for (const [id, device] of devices) {
        if (!device.token || !device.groups.length) continue;
        const { baseline, changes } = comparePushSchedule(snapshot, device.groups, device.baseline);
        const updated = { ...device.baseline };
        const changedDays = new Set(changes.map(({ day }) => day));
        for (const day of ['today', 'tomorrow'] as const) {
          if (!changedDays.has(day)) updated[day] = baseline[day];
        }
        for (const { day, date, title } of changes) {
          try {
            const alertId = key(JSON.stringify([date, day, baseline[day]?.groups]));
            const outcome = await send(device.token, { id: alertId, date, title, groups: device.groups });
            if (outcome === 'unregistered') {
              next.set(id, { groups: device.groups, name: device.name });
              break;
            }
            updated[day] = baseline[day];
          } catch {
            failed = true;
          }
        }
        if (next.get(id)?.token && JSON.stringify(device.baseline ?? {}) !== JSON.stringify(updated)) {
          next.set(id, { ...device, baseline: updated });
        }
      }
      if ([...next].some(([id, device]) => devices.get(id) !== device)) await commit(next);
      if (failed) throw new Error('Some native notifications could not be delivered');
      return true;
    });
  }

  return { available: !!send, getDevice, saveDevice, subscribe, unsubscribe, publish };
}

export type NativeStore = Awaited<ReturnType<typeof openNativeStore>>;
