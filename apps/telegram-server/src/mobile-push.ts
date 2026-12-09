import { Pool } from 'pg';
import webPush from 'web-push';
import { loadMobilePushPublisher } from '@poweron/shared/mobile-push';

export async function openTelegramMobilePush() {
  const { DATABASE_URL, VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY } = process.env;
  if (!DATABASE_URL || !VAPID_SUBJECT || !VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) {
    throw new Error('Telegram Web Push requires DATABASE_URL and all three VAPID variables');
  }
  const vapidDetails = { subject: VAPID_SUBJECT, publicKey: VAPID_PUBLIC_KEY, privateKey: VAPID_PRIVATE_KEY };
  webPush.setVapidDetails(vapidDetails.subject, vapidDetails.publicKey, vapidDetails.privateKey);
  const db = new Pool({ connectionString: DATABASE_URL, connectionTimeoutMillis: 5000 });
  db.on('error', () => console.error('[Web Push] PostgreSQL connection error'));
  try {
    const publisher = await loadMobilePushPublisher(db, (subscription, payload) => {
      return webPush.sendNotification(subscription, payload, { vapidDetails, TTL: 1800, timeout: 5000 });
    });
    return {
      publisher,
      close: async () => {
        await publisher.waitForDelivery();
        await db.end();
      },
    };
  } catch (error) {
    await db.end();
    throw error;
  }
}
