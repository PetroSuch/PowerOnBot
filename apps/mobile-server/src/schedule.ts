import type { ScheduleResponse } from '@poweron/shared';
import type { createScheduleFeed } from '@poweron/shared/schedule';
import type { MobileStore } from './store';

export function createMobileSchedule(
  feed: ReturnType<typeof createScheduleFeed>,
  store: Pick<MobileStore, 'saveSchedule' | 'publish'>,
) {
  const read = (): ScheduleResponse => {
    const { snapshot, error } = feed.read();
    return { snapshot, refreshFailed: !!error, nextFetchAt: feed.nextFetchAt() };
  };

  let lastQueued = 0;
  let delivery = Promise.resolve();

  async function refreshForViewer() {
    await feed.refresh('manual');
    return read();
  }

  async function refresh(trigger: 'manual' | 'scheduled') {
    await feed.refresh(trigger);
    const response = read();
    const { snapshot, nextFetchAt } = response;
    if (!response.refreshFailed && snapshot && snapshot.fetchedAt > lastQueued) {
      lastQueued = snapshot.fetchedAt;
      delivery = delivery.then(async () => {
        await store.saveSchedule(snapshot, nextFetchAt);
        await store.publish(snapshot);
      }).catch(() => {
        if (lastQueued === snapshot.fetchedAt) lastQueued = 0;
        console.error('[Mobile] Schedule persistence or Web Push delivery failed');
      });
    }
    return response;
  }

  return { read, refresh, refreshForViewer, waitForDelivery: () => delivery };
}
