# مطعم لذّة — Restaurant Ordering System

A complete, runnable full-stack restaurant ordering system. Arabic RTL UI for an
Egyptian restaurant. Customers browse a categorized menu, build a cart that
survives losing the connection, place an order, and track it live from
`pending → preparing → on_the_way → delivered`. A kitchen/admin dashboard
manages orders and shows delivery analytics.

> UI is in Arabic (Egyptian). All prices are in EGP. No payments, no login —
> deliberately out of scope for this MVP.

## Quick start

```bash
npm install
npm start          # → http://localhost:3000 (menu + ordering)
                   # → http://localhost:3000/admin (dashboard)
npm run verify     # 20 automated checks (server must be running)
```

Requirements: Node.js ≥ 18. No database server to install, no build step,
no accounts or API keys. The SQLite file is created at `data/lazzeh.db`
on first start and the menu is seeded automatically.

Try it: promo code **`WELCOME10`** gives 10% off. Delivery is 25 EGP, free
over 300 EGP. Track any order live: place an order, open it from "طلباتي",
then change its status from `/admin` in another tab and watch it update.

## 1. Stack — choices and why

| Layer | Choice | Why this one | Alternative considered |
|---|---|---|---|
| Frontend | Vanilla HTML/CSS/JS, no build step | Zero build, opens instantly, no toolchain to break; the whole UI fits in two pages | React — better for large teams and complex state, but needs a build pipeline for a demo of this size |
| Backend | Node.js + Express | One language everywhere; huge ecosystem; Socket.IO integrates naturally | Django/Python — excellent, but splits the codebase across two languages |
| Realtime | Socket.IO over WebSocket | Data stays in our own DB, no external account, no vendor lock-in, pairs with the offline outbox | Firebase Realtime DB — faster to start, but needs a Google account, has quotas, and your data lives outside |
| Database | SQLite via Node's built-in `node:sqlite` | Zero setup, single file, perfect for a runnable demo/portfolio | PostgreSQL — the right production choice (concurrency, hosted); migration path below |
| Hosting | One service (Render/Railway) serving API + static frontend | One URL, one deploy, nothing to wire together | Split deploy: Vercel frontend + Render backend — cleaner separation, more moving parts |

**Driver note:** the first choice was `better-sqlite3`, but its install fails in
environments where `node-gyp` cannot download the Node headers tarball (the
native build aborts). `node:sqlite` (`DatabaseSync`, bundled with Node ≥ 22)
is the same synchronous API shape with zero native dependencies, so the code
is unchanged apart from a small `transaction()` helper in `src/db.js`.

## 2. Database design

All money is **integer cents** (piasters): `1 EGP = 100`. Never floats on money.

```
categories            menu_items               orders
┌────────────────┐    ┌──────────────────┐     ┌──────────────────────┐
│ id PK          │    │ id PK            │     │ id PK                │
│ name           │    │ category_id FK ──┼────►│ customer_name        │
│ sort_order     │    │ name             │     │ customer_phone       │
│ created_at     │    │ description      │     │ delivery_address     │
└────────────────┘    │ price_cents      │     │ status CHECK (...)   │
                      │ image_url        │     │ subtotal_cents       │
                      │ is_available     │     │ delivery_fee_cents   │
                      │ created_at       │     │ discount_cents       │
                      └──────────────────┘     │ total_cents          │
                                               │ idempotency_key UNIQUE│
                      order_items              │ created_at / updated_at
                      ┌──────────────────┐     └──────────────────────┘
                      │ id PK            │              ▲
                      │ order_id FK ─────┼──────────────┘
                      │ menu_item_id FK ─┼────► menu_items
                      │ quantity         │     order_status_history
                      │ unit_price_cents │     ┌──────────────────┐
                      │ note             │     │ id PK            │
                      └──────────────────┘     │ order_id FK ─────┼──► orders
                                               │ status           │
                                               │ created_at       │
                                               └──────────────────┘
```

Indexes: `menu_items(category_id)`, `menu_items(is_available)`,
`orders(status)`, `orders(created_at)`, `order_items(order_id)`,
`order_status_history(order_id)`.

**Status flow:** `pending → preparing → on_the_way → delivered`.
`cancelled` is allowed only from `pending`/`preparing` (enforced in
`PATCH /api/orders/:id/status`). Every change writes a row to
`order_status_history` — that table is what the analytics use to decide
whether an order was late.

**Late / SLA:** an order is *late* when its `delivered` history row is more
than **45 minutes** after `orders.created_at` (`DELIVERY_SLA_MINUTES = 45`).

### PostgreSQL migration path

The SQL is standard enough to move with minimal changes: replace
`node:sqlite` with `pg` (or Prisma), change `AUTOINCREMENT` → `SERIAL`,
`datetime('now')` → `now()`, and `julianday(...)` diffs → `EXTRACT(EPOCH
FROM delivered_at - created_at) / 60`. The Express routes, Socket.IO rooms,
and frontend stay untouched.

## 3. API

Base: same origin as the frontend. All errors are `{ "error": "..." }`.

### `GET /api/menu`

```json
{ "categories": [{ "id": 1, "name": "المشويات",
    "items": [{ "id": 1, "name": "كفتة مشوية", "description": "…",
                "price_cents": 12000, "image_url": "…", "is_available": true }] }] }
```

### `POST /api/orders` → `201` (or `200` + `deduped: true` on retry)

Request — totals are **never** trusted from the client; the server prices
every line from the DB:

```json
{ "customer_name": "أحمد", "customer_phone": "01012345678",
  "delivery_address": "شارع التحرير 10، الدقي",
  "items": [{ "menu_item_id": 1, "quantity": 2, "note": "بدون بصل" }],
  "promo_code": "WELCOME10", "idempotency_key": "uuid-v4" }
```

Response: `{ "order": { "id": 42, "status": "pending", "subtotal_cents": 24000,
"discount_cents": 2400, "delivery_fee_cents": 2500, "total_cents": 24100,
"items": […], "history": [{ "status": "pending", "created_at": "…" }] } }`

Pricing rules: `WELCOME10` = 10% off subtotal. Delivery 25 EGP, free when
subtotal ≥ 300 EGP. Validation: Egyptian mobile `01xxxxxxxxx`, quantity 1–20,
items must exist and be available — otherwise `400` with a clear message.

### `GET /api/orders/:id`

Order + items + full status history (the tracking view).

### `GET /api/orders?status=&limit=`

Admin list, newest first (`limit` clamped 1–200).

### `PATCH /api/orders/:id/status` — `{ "status": "preparing" }`

Validates the transition, writes the status + history row, then broadcasts
`order:status { order_id, status, at }` to room `order:<id>` **and** to the
admin room. Invalid transition → `400`.

### `PATCH /api/menu-items/:id` — `{ "is_available": false }`

Admin toggles a dish on/off.

### `GET /api/analytics/summary`

```json
{ "total_orders": 18, "revenue_cents": 214500, "delivered": 14, "cancelled": 2,
  "late": 3, "on_time_rate": 0.786, "avg_order_value_cents": 15321,
  "orders_by_status": { "pending": 1, "delivered": 14, "cancelled": 2 },
  "revenue_by_day": [{ "day": "2026-11-29", "revenue_cents": 48200, "orders": 4 }],
  "sla_minutes": 45 }
```

Revenue counts **delivered** orders only. `on_time_rate` is `null` until the
first delivery exists.

### Socket.IO

- Client tracking order `#42` emits `join-order` with `42` → joins room
  `order:42`, receives `order:status` live.
- Dashboard emits `join-admin` → room `admin`, receives `order:created`
  (new orders appear instantly) and every `order:status`.
- If the socket drops, the tracking view still works: it re-fetches on open,
  and the dashboard polls every 15s as a fallback.

## 4. Offline cart — how it works

This is the core reliability feature, and the one to talk about in interviews:

1. **Cart** is `localStorage` (`lazzeh_cart_v1`). It never depends on the server.
2. **Placing an order offline:** `fetch` throws (`TypeError`) or the server is
   unreachable → the order payload goes to an **outbox queue**
   (`lazzeh_outbox_v1`) with a `crypto.randomUUID()` **idempotency key**, and
   the cart is cleared. The UI says plainly the order is saved and will send
   automatically.
3. **Sync:** on `window 'online'`, on page load, and every 5s while entries
   are due. Each entry retries with exponential backoff
   (`min(30s, 2^attempts × 1s)`).
4. **Idempotency:** the retry sends the *same* key. The server returns the
   original order (`200`, `deduped: true`) instead of creating a duplicate —
   so a dropped connection can never double-charge or double-cook an order.
5. **Permanent failure:** a `400` (e.g. an item became unavailable while
   offline) is *not* retried — the entry is marked failed with the server's
   message, and the UI tells the customer.

## 5. Phases — what was built, in order

| Phase | What | Test it |
|---|---|---|
| **P0** Setup | `package.json`, `schema.sql`, `src/db.js`, `src/seed.js` (4 categories, 12 dishes) | `npm install && npm start` — server starts, `data/lazzeh.db` created |
| **P1** Menu API + customer UI | `GET /api/menu`, menu page, search, category pills, item modal | `curl localhost:3000/api/menu` → 4 categories, 12 items |
| **P2** Cart + orders | localStorage cart, promo, checkout, `POST /api/orders`, offline outbox + idempotency | `curl` a `POST /api/orders`; stop the server, place an order, restart it and watch it sync |
| **P3** Realtime | Socket.IO rooms (`order:<id>`, `admin`), status flow, tracking page | Two tabs: patch a status in one, watch the other update live |
| **P4** Admin + analytics | `GET /api/analytics/summary`, dashboard stats, status buttons, dish toggles | `curl localhost:3000/api/analytics/summary` matches created orders |
| **P5** Polish + portfolio | This README, `.gitignore`, MIT `LICENSE`, deploy notes, `test/verify.js` | `npm run verify` — 20 checks |

`npm run verify` covers: menu (2 checks), order creation + server-side totals
+ promo + fee (4), idempotency (1), validation (2), the full status flow via
Socket.IO (5), analytics (3), and frontend serving (2). **20/20 pass.**

## 6. Project structure

```
restaurant-ordering-system/
├── README.md            # this file (design doc + portfolio guide)
├── LICENSE              # MIT
├── package.json         # start / seed / verify scripts
├── schema.sql           # all tables + indexes
├── src/
│   ├── server.js        # Express + Socket.IO, all endpoints
│   ├── db.js            # node:sqlite setup + transaction() helper
│   └── seed.js          # 4 categories, 12 Egyptian dishes
├── public/
│   ├── index.html       # customer app (menu, cart, tracking)
│   ├── app.js           # cart, offline outbox, tracking, socket client
│   ├── admin.html       # dashboard
│   ├── admin.js         # stats, status buttons, dish toggles
│   └── styles.css       # RTL theme, no framework
└── test/
    └── verify.js        # 20 automated end-to-end checks
```

## 7. Deploy (Render — free tier)

1. Create a Web Service from the repo. Build command: `npm install`.
   Start command: `npm start`. Set the port from the `PORT` env var (the
   server already reads it).
2. Attach a **Persistent Disk** mounted at `/data` and set an env var so the
   SQLite file lives there — otherwise deploys wipe the database. (On
   Railway the same applies to volumes.)
3. The service serves the API **and** the frontend on one URL — nothing else
   to deploy. When traffic grows, move the DB to PostgreSQL (see §2) and
   split the frontend to Vercel.

## 8. Portfolio — how to present it

**Screenshots to take (in order):**
1. Menu with categories + search, item modal open (customisation).
2. Cart drawer with `WELCOME10` applied (subtotal / discount / free delivery).
3. Tracking view mid-delivery ("في الطريق") — take it with two tabs open.
4. Admin dashboard: stats cards + orders table + a status change.
5. Analytics summary: on-time rate and revenue-by-day.
6. (Bonus) DevTools Network tab offline → the outbox syncing banner.

**Demo video (60–90s) outline:**
- 0:00–0:10 — the problem: a small restaurant takes orders by phone, loses track.
- 0:10–0:30 — customer flow: browse menu → customise → cart → checkout (WELCOME10).
- 0:30–0:50 — go offline in DevTools, place an order, go back online, watch it sync.
- 0:50–1:10 — admin accepts it; the customer tab updates live to "في الطريق".
- 1:10–1:30 — dashboard: revenue, on-time rate, late orders. End card: stack + repo link.

**Interview talking points (the decisions that show engineering judgment):**
- **Idempotency:** retries after a dropped connection return the original order
  instead of a duplicate — the key is generated client-side and unique in the DB.
- **Offline-first cart:** localStorage cart + outbox queue with exponential
  backoff; 400s are terminal (item unavailable), network errors retry.
- **Realtime rooms:** one Socket.IO room per order (`order:<id>`) so a status
  update reaches exactly the customer watching it, plus an `admin` room for
  the kitchen; polling is only a fallback.
- **SLA / late detection:** delivery lateness is derived from
  `order_status_history`, not stored as a flag — the data stays honest.
- **Integer-cents money:** totals are computed server-side from DB prices;
  the client never decides what an order costs.
- **The driver decision:** `better-sqlite3` wouldn't install here (native
  build needs Node headers the environment can't fetch), so the project uses
  Node's built-in `node:sqlite` — same API shape, zero native dependencies.

## 9. Out of scope (deliberately)

Online payments, user accounts/login, multi-restaurant support, and push
notifications. Each is a real feature with real cost (PCI, auth, tenants);
the MVP proves the ordering loop end to end without them.
