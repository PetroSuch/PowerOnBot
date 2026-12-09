import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';
import type { SendNativePush } from './native-store';

const lifetimeMs = 2 * 60 * 60 * 1000;

export function createNativePush(projectId: string): SendNativePush {
  const messaging = getMessaging(initializeApp({ projectId, credential: applicationDefault() }));
  return async (token, { id, date, title, groups }) => {
    try {
      await messaging.send({
        token,
        data: { date, alertId: id },
        notification: { title, body: 'Ваші групи: ' + groups.join(', ') },
        android: { priority: 'high', ttl: lifetimeMs, notification: { tag: id, sound: 'default' } },
        apns: {
          headers: {
            'apns-collapse-id': id,
            'apns-expiration': String(Math.floor((Date.now() + lifetimeMs) / 1000)),
          },
          payload: { aps: { sound: 'default' } },
        },
      });
      return 'sent';
    } catch (error) {
      const { code } = error as { code?: string };
      if (code === 'messaging/registration-token-not-registered' || code === 'messaging/invalid-registration-token') {
        return 'unregistered';
      }
      console.error('[Mobile] Firebase send failed', code ?? '');
      throw error;
    }
  };
}
