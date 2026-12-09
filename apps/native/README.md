# PowerOn for Android and iOS

The native app packages the Angular screens from `apps/mobile`. It uses the mobile API for schedules, caches the last schedule on the phone, and saves groups and an optional profile name per installation. Tap an outage notification to open the schedule date in the app.

## Configure the backend

Set these variables in the mobile backend environment. Provide Google Application Default Credentials with permission to send Firebase Cloud Messaging messages in the project. `GOOGLE_APPLICATION_CREDENTIALS` can point to a server-side credentials file when the host has no attached service identity.

| Variable | Value |
| --- | --- |
| `NATIVE_FIREBASE_PROJECT_ID` | Firebase project ID |
| `NATIVE_PUSH_SECRET` | Random 64-character lowercase hex value shared with the Telegram process |
| `NATIVE_DEVICES_FILE` | Optional path to the registry. Defaults to `native-devices.json` at the repository root. |

Generate a publisher secret with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Set that same `NATIVE_PUSH_SECRET` in the standalone Telegram process and set `TELEGRAM_SCHEDULE_URL` to the mobile backend origin. Telegram checks schedules for native subscribers even when there are no Telegram subscribers. The bot requests delivery for the snapshot it read from the shared schedule cache, and mobile-server sends alerts to installations following affected groups.

Run one mobile-server process per registry file. Set `NATIVE_DEVICES_FILE` on a persistent disk for a deployed service. Keep the registry outside the public web assets because it contains installation profiles and push tokens.

## Build the apps

Register the Android and iOS apps in the same Firebase project, using `ua.poweron.app` for both package and bundle IDs. Add each platform's Firebase client configuration as described below.

Set `NATIVE_API_ORIGIN` to the public HTTPS origin of the mobile backend in the repository root `.env.local` or in the build environment. The build packages this URL with the app. Run these commands from the repository root.

```sh
npm ci
npm run build:shared
npm run build --workspace @poweron/native
npm run sync --workspace @poweron/native
```

### Android

This project's Android build uses JDK 21–24. The npm install command uses a compatible `JAVA_HOME` or the JDK on `PATH`. For Android Studio, select a compatible Gradle JDK in the IDE settings.

From the repository root, run `npm run run:android` to build, sync, and install the app on a connected phone or emulator. Use `npm run run:android -- --list` to list targets. You can also open the project in Android Studio with `npm run open:android --workspace @poweron/native`.

For native push, put `google-services.json` in `apps/native/android/app/`. Use a Google Play-enabled Android device or emulator to test Firebase delivery.

### Android live reload

Keep the [mobile API](../mobile/README.md#run-locally) running on port 8080. From the repository root, start the Angular dev server in one terminal and leave it running.

```sh
npm run dev:android
```

In another terminal, install the live-reload build on a USB-connected phone or an Android emulator.

```sh
npm run run:android:live
```

Capacitor forwards port 4203 over ADB. The app reloads when Angular source files change, and the dev server proxies API requests to the local backend. For Chrome UI editing, use `npm run dev:mobile` and open `http://localhost:4200`.

Rerun the Android install command after changing native plugins or Android settings. Use `npm run run:android` to return to a packaged build.

### iOS

On a Mac, run `npm run open:ios --workspace @poweron/native`. Select the Apple signing team and add `GoogleService-Info.plist` to the Xcode **App** target so it is copied into the app bundle. The Xcode project includes the Push Notifications entitlement. Enable push for the app's bundle ID in the Apple Developer account and upload an APNs authentication key to the Firebase project.

[Capacitor environment setup](https://capacitorjs.com/docs/getting-started/environment-setup) · [Firebase Admin credentials](https://firebase.google.com/docs/admin/setup) · [Firebase Cloud Messaging on iOS](https://firebase.google.com/docs/cloud-messaging/ios/get-started)

## Verify delivery

On each phone, choose a group, open the notifications screen, enable alerts, and accept the system prompt. Background the app. When the standalone bot sees a change for that group or tomorrow's schedule appears, the phone should show an alert. Tap it and confirm the app opens the relevant schedule. Repeat the bot check against the same snapshot and verify it produces no repeat alert. Disable notifications and confirm the saved groups remain available.
