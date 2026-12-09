import { isDevMode } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { provideServiceWorker } from '@angular/service-worker';
import { App } from './app';
import { nativePlatform } from './platform';

bootstrapApplication(App, {
  providers: [provideServiceWorker('ngsw-worker.js', {
    enabled: !nativePlatform && !isDevMode(),
    registrationStrategy: 'registerImmediately',
  })],
}).catch(console.error);
