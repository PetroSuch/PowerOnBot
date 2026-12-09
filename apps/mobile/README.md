# PowerOn mobile PWA

The app displays today's and tomorrow's schedules and can show the last cached schedule offline. The mobile API saves group preferences and an optional display name per installation. The same profile keeps its preferences when notifications are disabled.

Opening or returning to the PWA refreshes the schedule for that screen, subject to the shared 10-minute upstream cooldown. The **Оновити** button uses the same refresh. Scheduled checks and Telegram checks handle notification delivery.

## Run locally

Run this command from the repository root.

```sh
npm run start:chrome
```

Set `DATABASE_URL` in the root `.env` or `.env.local`. Open `http://127.0.0.1:8080` to use the built app with its service worker. For UI development, run `npm run dev:mobile` in a separate terminal. Its API proxy uses port 8080. The Angular development build leaves the service worker disabled.

## Enable Web Push

Generate a server key pair once from the repository root with `npx --no-install web-push generate-vapid-keys`. Add these settings to the root `.env`.

```dotenv
PWA_PORT=8080
DATABASE_URL=postgresql://user:password@localhost:5432/poweron
VAPID_SUBJECT=mailto:contact@example.com
VAPID_PUBLIC_KEY=YOUR_PUBLIC_KEY
VAPID_PRIVATE_KEY=YOUR_PRIVATE_KEY
```

The server creates `mobile_devices`, `mobile_device_groups`, and `mobile_push_subscriptions` in PostgreSQL. It sends an alert when a selected schedule changes or tomorrow's schedule appears. The first start copies anonymous subscriptions from the previous PWA. Reuse the same public origin and VAPID key pair to keep existing browser installations connected.

## Trigger Web Push from Telegram

Set `TELEGRAM_SCHEDULE_URL` in the standalone Telegram bot environment to the mobile API origin. Locally this is `http://127.0.0.1:8080`. On separate hosts, use the mobile API's HTTPS origin. Run the bot and the mobile API as separate processes.

Scheduled bot checks and `/check` use the shared schedule API. The mobile backend sends Web Push through the VAPID keys above when a check finds a change for a subscribed group. Scheduled checks also run when only PWA users are subscribed. The mobile API can continue checking schedules on its own when Telegram is offline.

### Send Web Push from the Telegram process

Set `PWA_PUSH_OWNER=telegram` on both the standalone Telegram server and the mobile API. Set the same `DATABASE_URL` and VAPID keys on both services. Start the mobile API first so it can create the subscription tables, then start or restart Telegram. The mobile API serves profiles and registers browser subscriptions. Telegram sends both Telegram messages and PWA Web Push while checking schedules.

Telegram loads enabled PWA subscriptions and their groups from Neon once per start. It saves delivery state as needed and skips subscriptions that have been disabled or changed. Restart Telegram to pick up new subscriptions, renewed subscriptions, or edited groups. Leave `PWA_PUSH_OWNER` unset on both services to use the mobile API as the Web Push sender.

When Telegram owns delivery, look for `[Web Push]` in the bot logs. `accepted` counts notifications accepted by the push provider, and `unchanged` counts subscriptions whose schedules did not change. For failed sends, the summary includes the provider's HTTP status when available.

On the phone, select your groups and tap **Увімкнути сповіщення** in **Сповіщення**. Allow the browser or system permission prompt. When a push arrives, tap it to open the schedule that triggered it.

## Hosting

The server uses `DATABASE_URL` for application queries and `DATABASE_URL_UNPOOLED` for schema setup when provided. Exported environment variables take precedence, followed by `.env.local` and `.env`. On Render, use `node apps/mobile-server/dist/index.js` as the start command and set `PWA_HOST=0.0.0.0`. The mobile backend uses Render’s `PORT`.

For phones, serve the built app and API at the same HTTPS origin. Use `PWA_HOST=0.0.0.0` when deploying behind a hosting platform's HTTPS reverse proxy. On iPhone or iPad with iOS or iPadOS 16.4 or later, add PowerOn to the Home Screen, open it from there, choose a group, and tap **Увімкнути**. Home Screen installation and Web Push require no Apple Developer Program membership. [WebKit's PWA and Web Push guide](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/)
