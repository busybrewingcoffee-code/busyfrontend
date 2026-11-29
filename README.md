# Busy Brewing

One React + TypeScript + Vite app. `/` preserves the coming-soon coffee truck page. `/staff` requires Supabase email/password authentication and an active staff membership.

## Run locally

```sh
npm ci
cp .env.example .env.local
# Fill in Supabase project URL and publishable key (never service-role key).
npm run dev -- --port 5174
npm test
npm run build
```

## Repository and hosting

This branch continues the history of `busybrewingcoffee-code/busyfrontend`. The old app and untracked artwork remain untouched in the original BBC checkout. The integrated working directory is `Developer/busy-brewing-integrated`.

Vercel automatically deploys `main`; feature-branch deployments remain disabled. The two public Supabase environment variables are configured in Vercel. Merge approved, tested changes through a PR. The committed output directory is `dist`; it supersedes the old `dist/public` layout. The `/staff` rewrite supports direct navigation. Unknown paths render a 404 message locally; the host handles other unmatched routes.

## Backend

Applied migrations are in `supabase/migrations`. Project: `mochapot` (`yjmdqgbzrfgapafpijod`).

- `menu_items`: 34 menu entries, integer paise prices, allowed serving options, availability and art identifiers.
- `addons`: six choices including None.
- `orders`: server ticket numbers, payment method recorded by staff, note, timestamps, status/version, submission UUID and original payload for retries.
- `order_items`: immutable name/price/option/add-on snapshots and quantities.
- `order_events`: audit of state changes with actor, before/after status and mutation UUID.
- `staff_members`: approved Auth users. No self-enrolment or client writes.
- `private.staff_emails`: administrator-managed provisioning allowlist. Not readable by staff or anonymous clients. RLS intentionally has no policies (deny all); only the owner-run provisioning trigger reads it.

Staff can read shared data but cannot write tables directly. `create_order` validates options/quantities, calculates totals from the database and atomically creates the order and lines. Retrying the same UUID and payload returns the original ticket. Reusing it with a different payload is rejected.

`move_order` locks the row, checks the expected version and logs the change atomically. Both buttons and drag/drop use it. Drag captures the version at pickup. Any of the four board columns is a valid destination, including moving backwards. Duplicate mutations are idempotent. Conflicts roll back the optimistic UI and refresh; they are not automatically retried over another staff member's action.

The client polls every five seconds while visible and refreshes on reconnect/focus. Requests are serialized for each ticket. Version checks prevent a late read from rolling back an acknowledged change. `/staff` is online-first, not a full offline queue (`/hop` has one: see Offline mode). Draft baskets are local to each signed-in browser. Uncertain checkouts are durably saved before sending, and remain locked for retry with the same submission UUID, even after reload. Confirm payment only after verifying cash or UPI receipt; the app does not process or verify payments.

Summary and CSV include all stored event orders, not only today's sales. Orders are fetched in pages so the server row limit does not truncate totals.

## First staff account

The approved first email has been configured privately in the database, not committed here. In Supabase Authentication > Users > Add user > Create new user, enter that email and choose a password, leaving Auto confirm user enabled. A database trigger creates the staff membership automatically for an approved, confirmed account. Do not put passwords in SQL, source code or chat.

To approve a future account, an administrator adds its lowercase email to `private.staff_emails` before creating it. For an already-confirmed existing Auth user, explicitly insert its user ID into `staff_members`. To revoke access, set its membership `active=false`; data reads and mutations check this live.

No public sign-up is provided. Supabase's Auth signup endpoint may still be enabled, but accounts outside the allowlist cannot access app data. Password recovery is not implemented in the UI yet; account administration is through Supabase.

## Verification

`npm test`: hook tests for `/staff` (uncertain checkout retry across remount, duplicate submit blocking, stale drag rollback, editing after validation failure) and for `/hop` offline mode (`tests/hop-offline.test.tsx`: orders kept across reload and synced in order, lost answer resent once, offline moves replayed against server versions, conflicting change dropped and reported, refused order kept for re-entry, opening from the device copy, no requests without a session, migration of an uncertain checkout from the previous version, no drop on a network blip).

`tests/database.sql`: transaction-scoped fixtures, rolled back after verification. Covers menu count, authoritative totals, duplicate/reused submission IDs, atomic rollback, quantity/option validation, version conflicts, idempotent mutations, reverse moves, direct-write denial, and anonymous/unapproved access denial. Run via Supabase SQL tooling. Identity sequences may have harmless gaps after rollback.

Manual checks: public landing, login guard, signed-in checkout with Hot Matcha Latte and Fried Veg Momo, status-button move, desktop drag to Ready, cancellation, sales exclusion and restoration. Before event use, verify two devices moving the same ticket, network loss during checkout, reconnect, logout and CSV totals. Production release follows the approved PR merge.

## Cancellation

Cancel order appears among secondary ticket actions and in the order history. A confirmation requires a short reason. Cancelled orders leave the Kanban board, remain in history and CSV, and are excluded from displayed sales totals. The summary separately shows their originally recorded payments; refunds must be handled and reconciled outside this app. Restore to queue reverses an accidental cancellation. Cancellation checks the displayed order version and logs its actor and transition. No bulk deletion UI is exposed.

## Horn OK Please (`/hop`)

Second event, same backend. `menu_items.event` and `orders.event` separate events; every pre-HOP row is `pujo`, and `/staff` now reads only `pujo`. `/hop` reads only `hop`.

- Menu: "The Season Between", 31 drinks + 7 add-ons (₹40 each, including espresso shot). Add-ons are their own lines, saved in tap order, so each sits under the drink it belongs to.
- `create_event_order(p_event, …)`: same guarantees as `create_order` (staff only, server prices, idempotent request ID, all-or-nothing), checks items belong to the event, and assigns per-event `ticket_no` starting at 1. Moves/cancels reuse `move_order`/`cancel_order`.
- Board: New (Queued) → Brewing (Preparing) → Done (Collected).
- Sales: filter by day (midnight to midnight IST) or all days.

Local preview against a mock copy of the database (never production):

```sh
node scripts/mock-api.mjs          # loads ~/BBC/Backups/*.json if present + all migrations
npm run dev:mock                   # http://localhost:5190/hop, or the Mac's Wi-Fi IP from phones
npm run preview:mock               # production build with offline mode, http://localhost:5190/hop
```

## Offline mode (`/hop`)

The HOP counter keeps working with a weak or no connection, and installs as an app.

- **Orders and changes are saved on the device first** (IndexedDB), shown at once, and sent to the server in the order they were made whenever it can be reached. Online, an order is confirmed by the server within about 2.5 s as before; if not, it's kept on the device and the toast gives a provisional ticket (`L1`, `L2`… per device, per day) to tell the customer. After syncing the ticket shows its real number with the provisional one under it (`#57` / `L3`) on that device.
- **Nothing is saved twice.** Each queued change reuses the server's existing idempotency: the create request ID and the move/cancel mutation ID. A lost answer, reload or crash just resends the same change. No database changes were needed.
- **Moves and cancels work offline**, including on orders not yet synced. They replay against the server's version; if another device changed the order first, the offline change is dropped and staff are told (never forced over someone else's action).
- **Refused orders aren't lost.** If the server refuses an offline order (e.g. an item was made unavailable meanwhile), it stays in a banner with *Re-enter* (back into the basket) and *Remove*. Refused while online, nothing is saved and the basket stays, as before.
- **Opening offline:** the app itself is cached by a service worker (`src/service-worker.js`, generated into `dist/sw.js` with the exact file list of each build), plus the last menu and orders read from the server. A device that has already signed in and been approved opens the counter offline, even after the login token has expired; the server still checks every change when it syncs. The first sign-in on a device needs a connection.
- **Status:** header shows *Live*, *Syncing · n* or *Offline · n* (also on phones), and an offline banner. Reconnecting syncs within seconds, even when the login expired during the outage. If the server keeps answering queued changes with an error, a banner says why; they stay on the device and keep retrying. Unsynced tickets are dashed and marked *Not synced*; they count in Sales and the CSV marks them `(not synced)`.
- **Sign-out** waits until everything has synced (and needs a connection), so a device can't lock itself out with orders on it. Signing out clears the cached menu and orders from the device.
- **Updates:** a new deploy downloads in the background; a banner offers *Update* (queued work is kept).

Install it: open `/hop` once online, then Android Chrome → menu → *Install app*; iPhone Safari → Share → *Add to Home Screen*. On iPhone the installed app has its own storage, so sign in inside the installed app while online. Installing also protects the saved data from the browser's storage clean-up.

Limits: other devices see offline orders only once both have synced; provisional tickets are only shown on the device that issued them. `/staff` (Pujo) is unchanged and online-first. Service workers only run on `https` or `localhost`, so test offline loading at `http://localhost:5190/hop` (a phone on the LAN IP still gets the offline queue, but not offline loading).

`tests/hop-db.test.ts` applies the migration to the real backup and checks old totals are untouched.
