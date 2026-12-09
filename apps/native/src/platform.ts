import { isDevMode } from '@angular/core';
import { App } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { FirebaseMessaging } from '@capacitor-firebase/messaging';
import type { NativePlatform } from '../../mobile/src/platform.types';

// The Angular dev server proxies API requests to the local mobile backend.
const config = isDevMode() ? Promise.resolve('') : fetch('/poweron-native.json').then(async (response) => {
  if (!response.ok) return null;
  const value = await response.json() as { apiOrigin: string | null };
  return value.apiOrigin;
}).catch(() => null);
const isIOS = Capacitor.getPlatform() === 'ios';
let apnsRegistration = Promise.resolve();

async function waitForApns() {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      apnsRegistration,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error('APNs registration timed out')), 8000);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

export const nativePlatform: NativePlatform | undefined = {
  async request(path, init) {
    const origin = await config;
    if (origin === null) throw new Error('NATIVE_API_ORIGIN is required');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15_000);
    try {
      return await fetch(origin + path, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timeout);
    }
  },
  async token(prompt) {
    let { receive } = await FirebaseMessaging.checkPermissions();
    if (receive !== 'granted' && prompt) ({ receive } = await FirebaseMessaging.requestPermissions());
    if (receive !== 'granted') return undefined;
    if (isIOS) await waitForApns();
    return (await FirebaseMessaging.getToken()).token;
  },
  listen({ opened, received, tokenChanged, resumed }) {
    const listeners = [
      FirebaseMessaging.addListener('notificationActionPerformed', ({ notification }) => {
        const date = (notification.data as { date?: unknown } | undefined)?.date;
        if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)) opened(date);
      }),
      FirebaseMessaging.addListener('notificationReceived', received),
      FirebaseMessaging.addListener('tokenReceived', ({ token }) => tokenChanged(token)),
      App.addListener('resume', resumed),
    ];
    if (isIOS) {
      apnsRegistration = new Promise<void>((resolve) => {
        listeners.push(FirebaseMessaging.addListener('apnsTokenReceived', () => resolve()));
      });
    }
    // A platform plugin can be unavailable when previewing the bundle in a browser.
    const handles = Promise.allSettled(listeners);
    return () => void handles.then((results) => {
      for (const result of results) {
        if (result.status === 'fulfilled') void result.value.remove().catch(() => {});
      }
    });
  },
};
