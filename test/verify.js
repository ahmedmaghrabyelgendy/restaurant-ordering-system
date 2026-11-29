// Verification script: `npm run verify` (server must be running on PORT).
// Tests every endpoint + the Socket.IO live-status flow end to end.
// Exits non-zero on the first failure.
const { io } = require('socket.io-client');

const BASE = process.env.BASE_URL || 'http://localhost:3000';
let passed = 0;

function check(name, cond, extra = '') {
  if (!cond) throw new Error(`FAIL: ${name} ${extra}`);
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

async function req(path, options = {}) {
  const res = await fetch(`${BASE}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

(async () => {
  // P1 — menu
  const menu = await req('/api/menu');
  check('GET /api/menu returns 4 categories', menu.status === 200 && menu.data.categories.length === 4);
  const itemCount = menu.data.categories.reduce((n, c) => n + c.items.length, 0);
  check('menu has 12 items', itemCount === 12);
  const firstItem = menu.data.categories[0].items[0];

  // P2 — create order (totals computed server-side)
  const key = `verify-${Date.now()}`;
  const created = await req('/api/orders', {
    method: 'POST',
    body: JSON.stringify({
      customer_name: 'اختبار التحقق',
      customer_phone: '01012345678',
      delivery_address: 'شارع التحرير 10، الدقي',
      items: [{ menu_item_id: firstItem.id, quantity: 2 }],
      promo_code: 'WELCOME10',
      idempotency_key: key,
    }),
  });
  check('POST /api/orders → 201', created.status === 201, JSON.stringify(created.data));
  const order = created.data.order;
  check('server computed subtotal', order.subtotal_cents === firstItem.price_cents * 2);
  check('WELCOME10 = 10% off subtotal', order.discount_cents === Math.floor(order.subtotal_cents * 0.1));
  check('delivery fee 25 EGP under 300', order.delivery_fee_cents === 2500);

  // P2 — idempotency: same key returns the SAME order, no duplicate
  const dup = await req('/api/orders', {
    method: 'POST',
    body: JSON.stringify({
      customer_name: 'اختبار التحقق',
      customer_phone: '01012345678',
      delivery_address: 'شارع التحرير 10، الدقي',
      items: [{ menu_item_id: firstItem.id, quantity: 2 }],
      promo_code: 'WELCOME10',
      idempotency_key: key,
    }),
  });
  check('idempotent retry → same order id', dup.status === 200 && dup.data.order.id === order.id && dup.data.deduped === true);

  // P2 — validation: bad phone rejected, unknown item rejected
  const badPhone = await req('/api/orders', {
    method: 'POST',
    body: JSON.stringify({ customer_name: 'x', customer_phone: '123', delivery_address: 'y', items: [{ menu_item_id: 1, quantity: 1 }] }),
  });
  check('invalid Egyptian phone → 400', badPhone.status === 400);
  const badItem = await req('/api/orders', {
    method: 'POST',
    body: JSON.stringify({ customer_name: 'x', customer_phone: '01012345678', delivery_address: 'y', items: [{ menu_item_id: 99999, quantity: 1 }] }),
  });
  check('unknown menu item → 400', badItem.status === 400);

  // P3 — realtime: join room, patch status from "another client", expect the event
  const socket = io(BASE);
  await new Promise((resolve, reject) => {
    socket.on('connect', resolve);
    socket.on('connect_error', reject);
    setTimeout(() => reject(new Error('socket connect timeout')), 5000);
  });
  socket.emit('join-order', order.id);
  const eventPromise = new Promise((resolve, reject) => {
    socket.on('order:status', resolve);
    setTimeout(() => reject(new Error('order:status event timeout')), 5000);
  });
  const patched = await req(`/api/orders/${order.id}/status`, { method: 'PATCH', body: JSON.stringify({ status: 'preparing' }) });
  check('PATCH status pending → preparing', patched.status === 200 && patched.data.order.status === 'preparing');
  const evt = await eventPromise;
  check('socket delivered order:status to the room', evt.order_id === order.id && evt.status === 'preparing');

  // P3 — invalid transition rejected
  const invalid = await req(`/api/orders/${order.id}/status`, { method: 'PATCH', body: JSON.stringify({ status: 'delivered' }) });
  check('preparing → delivered rejected (must go via on_the_way)', invalid.status === 400);

  // P3 — full flow to delivered
  for (const s of ['on_the_way', 'delivered']) {
    const r = await req(`/api/orders/${order.id}/status`, { method: 'PATCH', body: JSON.stringify({ status: s }) });
    check(`PATCH status → ${s}`, r.status === 200);
  }
  const tracked = await req(`/api/orders/${order.id}`);
  check('GET /api/orders/:id includes history (4 rows)', tracked.data.order.history.length === 4);

  // P4 — analytics
  const analytics = await req('/api/analytics/summary');
  check('GET /api/analytics/summary', analytics.status === 200 && analytics.data.total_orders >= 1);
  check('analytics counts the delivered order', analytics.data.delivered >= 1);
  check('analytics revenue > 0', analytics.data.revenue_cents > 0);

  // Frontend serves
  const home = await fetch(`${BASE}/`);
  check('GET / serves the customer app', home.status === 200 && (await home.text()).includes('مطعم لذّة'));
  const admin = await fetch(`${BASE}/admin`);
  check('GET /admin serves the dashboard', admin.status === 200 && (await admin.text()).includes('لوحة تحكم'));

  socket.disconnect();
  console.log(`\nAll ${passed} checks passed.`);
  process.exit(0);
})().catch((e) => {
  console.error(`\n${e.message}`);
  process.exit(1);
});
