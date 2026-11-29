// مطعم لذّة — backend: Express + SQLite + Socket.IO.
// Rules that matter:
//  - Money is integer cents everywhere (1 EGP = 100 piasters). Totals are
//    ALWAYS computed server-side; client-sent totals are ignored.
//  - POST /api/orders is idempotent: the same idempotency_key returns the
//    original order instead of creating a duplicate (safe retry after a
//    dropped connection).
//  - Status changes are validated against ALLOWED_TRANSITIONS, recorded in
//    order_status_history, and broadcast over Socket.IO.
const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');
const db = require('./db');
const { transaction } = require('./db');
const { seed } = require('./seed');

const PORT = process.env.PORT || 3000;
const DELIVERY_FEE_CENTS = 2500;        // 25 EGP
const FREE_DELIVERY_FROM_CENTS = 30000; // free delivery when subtotal >= 300 EGP
const PROMO_CODE = 'WELCOME10';
const PROMO_PERCENT = 10;               // 10% off subtotal
const DELIVERY_SLA_MINUTES = 45;        // delivered later than this = late

seed();

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.json());
app.use(express.static(path.join(__dirname, '..', 'public')));

// /admin serves the dashboard page (static serving alone would need /admin.html).
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'admin.html')));

// ---------- helpers ----------

// Egyptian mobile: 01 + 9 digits, optional +2 / 002 country prefix.
const isEgyptianPhone = (p) => /^(\+?2)?01[0-9]{9}$/.test(String(p || '').replace(/[\s-]/g, ''));

const ALLOWED_TRANSITIONS = {
  pending: ['preparing', 'cancelled'],
  preparing: ['on_the_way', 'cancelled'],
  on_the_way: ['delivered'],
  delivered: [],
  cancelled: [],
};

const STATUS_LABELS = {
  pending: 'قيد الانتظار',
  preparing: 'قيد التحضير',
  on_the_way: 'في الطريق',
  delivered: 'تم التسليم',
  cancelled: 'ملغي',
};

function publicOrder(row) {
  return {
    id: row.id,
    customer_name: row.customer_name,
    customer_phone: row.customer_phone,
    delivery_address: row.delivery_address,
    status: row.status,
    status_label: STATUS_LABELS[row.status],
    subtotal_cents: row.subtotal_cents,
    delivery_fee_cents: row.delivery_fee_cents,
    discount_cents: row.discount_cents,
    total_cents: row.total_cents,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function loadOrder(id) {
  const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
  if (!row) return null;
  const order = publicOrder(row);
  order.items = db
    .prepare(
      `SELECT oi.menu_item_id, mi.name, oi.quantity, oi.unit_price_cents, oi.note
       FROM order_items oi JOIN menu_items mi ON mi.id = oi.menu_item_id
       WHERE oi.order_id = ?`
    )
    .all(id);
  order.history = db
    .prepare('SELECT status, created_at FROM order_status_history WHERE order_id = ? ORDER BY id')
    .all(id);
  return order;
}

function bad(res, status, message) {
  return res.status(status).json({ error: message });
}

// ---------- menu ----------

// GET /api/menu → { categories: [{ id, name, items: [...] }] }
app.get('/api/menu', (req, res) => {
  const categories = db.prepare('SELECT id, name FROM categories ORDER BY sort_order').all();
  const items = db.prepare('SELECT * FROM menu_items ORDER BY category_id, id').all();
  const byCat = {};
  for (const it of items) {
    (byCat[it.category_id] = byCat[it.category_id] || []).push({
      id: it.id,
      name: it.name,
      description: it.description,
      price_cents: it.price_cents,
      image_url: it.image_url,
      is_available: !!it.is_available,
    });
  }
  res.json({ categories: categories.map((c) => ({ ...c, items: byCat[c.id] || [] })) });
});

// PATCH /api/menu-items/:id { is_available } — admin toggles a dish on/off.
app.patch('/api/menu-items/:id', (req, res) => {
  const id = Number(req.params.id);
  const available = req.body.is_available;
  if (!Number.isInteger(id) || typeof available !== 'boolean') {
    return bad(res, 400, 'Invalid item id or is_available flag.');
  }
  const info = db.prepare('UPDATE menu_items SET is_available = ? WHERE id = ?').run(available ? 1 : 0, id);
  if (info.changes === 0) return bad(res, 404, 'Menu item not found.');
  res.json({ id, is_available: available });
});

// ---------- orders ----------

// POST /api/orders
// Body: { customer_name, customer_phone, delivery_address,
//         items: [{ menu_item_id, quantity, note? }], promo_code?, idempotency_key? }
// → 201 { order } — or 200 { order } when the idempotency key was already used.
app.post('/api/orders', (req, res) => {
  const { customer_name, customer_phone, delivery_address, items, promo_code, idempotency_key } = req.body || {};

  if (!customer_name || typeof customer_name !== 'string' || !customer_name.trim()) {
    return bad(res, 400, 'customer_name is required.');
  }
  if (!isEgyptianPhone(customer_phone)) {
    return bad(res, 400, 'customer_phone must be a valid Egyptian mobile (01xxxxxxxxx).');
  }
  if (!delivery_address || typeof delivery_address !== 'string' || !delivery_address.trim()) {
    return bad(res, 400, 'delivery_address is required.');
  }
  if (!Array.isArray(items) || items.length === 0 || items.length > 50) {
    return bad(res, 400, 'items must be a non-empty array (max 50 lines).');
  }
  for (const it of items) {
    if (!Number.isInteger(it.menu_item_id) || !Number.isInteger(it.quantity) || it.quantity < 1 || it.quantity > 20) {
      return bad(res, 400, 'Each item needs a valid menu_item_id and quantity 1–20.');
    }
  }

  // Idempotency: a retry with the same key returns the original order.
  if (idempotency_key) {
    const existing = db.prepare('SELECT id FROM orders WHERE idempotency_key = ?').get(idempotency_key);
    if (existing) return res.status(200).json({ order: loadOrder(existing.id), deduped: true });
  }

  // Prices come from the DB, never from the client.
  const placeholders = items.map(() => '?').join(',');
  const dbItems = db
    .prepare(`SELECT id, name, price_cents, is_available FROM menu_items WHERE id IN (${placeholders})`)
    .all(...items.map((i) => i.menu_item_id));
  const byId = Object.fromEntries(dbItems.map((d) => [d.id, d]));

  let subtotal = 0;
  for (const it of items) {
    const found = byId[it.menu_item_id];
    if (!found) return bad(res, 400, `Menu item ${it.menu_item_id} does not exist.`);
    if (!found.is_available) return bad(res, 400, `Item "${found.name}" is currently unavailable.`);
    subtotal += found.price_cents * it.quantity;
  }

  const discount = promo_code === PROMO_CODE ? Math.floor((subtotal * PROMO_PERCENT) / 100) : 0;
  const deliveryFee = subtotal >= FREE_DELIVERY_FROM_CENTS ? 0 : DELIVERY_FEE_CENTS;
  const total = subtotal - discount + deliveryFee;

  const insertOrder = db.prepare(
    `INSERT INTO orders
     (customer_name, customer_phone, delivery_address, status,
      subtotal_cents, delivery_fee_cents, discount_cents, total_cents, idempotency_key)
     VALUES (?, ?, ?, 'pending', ?, ?, ?, ?, ?)`
  );
  const insertItem = db.prepare(
    'INSERT INTO order_items (order_id, menu_item_id, quantity, unit_price_cents, note) VALUES (?, ?, ?, ?, ?)'
  );
  const insertHistory = db.prepare(
    "INSERT INTO order_status_history (order_id, status) VALUES (?, 'pending')"
  );

  const orderId = transaction(() => {
    const info = insertOrder.run(
      customer_name.trim(),
      String(customer_phone).replace(/[\s-]/g, ''),
      delivery_address.trim(),
      subtotal,
      deliveryFee,
      discount,
      total,
      idempotency_key || null
    );
    for (const it of items) {
      insertItem.run(info.lastInsertRowid, it.menu_item_id, it.quantity, byId[it.menu_item_id].price_cents, it.note || '');
    }
    insertHistory.run(info.lastInsertRowid);
    return info.lastInsertRowid;
  });

  const order = loadOrder(orderId);
  io.to('admin').emit('order:created', order); // kitchen sees it instantly
  res.status(201).json({ order });
});

// GET /api/orders/:id — tracking: order + items + status history.
app.get('/api/orders/:id', (req, res) => {
  const order = loadOrder(Number(req.params.id));
  if (!order) return bad(res, 404, 'Order not found.');
  res.json({ order });
});

// GET /api/orders?status=&limit= — admin list, newest first.
app.get('/api/orders', (req, res) => {
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
  const rows = req.query.status
    ? db.prepare('SELECT * FROM orders WHERE status = ? ORDER BY id DESC LIMIT ?').all(req.query.status, limit)
    : db.prepare('SELECT * FROM orders ORDER BY id DESC LIMIT ?').all(limit);
  res.json({ orders: rows.map(publicOrder) });
});

// PATCH /api/orders/:id/status { status } — validates the transition, then broadcasts it.
app.patch('/api/orders/:id/status', (req, res) => {
  const id = Number(req.params.id);
  const next = req.body && req.body.status;
  const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
  if (!row) return bad(res, 404, 'Order not found.');
  if (!ALLOWED_TRANSITIONS[row.status].includes(next)) {
    return bad(res, 400, `Cannot move order from "${row.status}" to "${next}".`);
  }
  transaction(() => {
    db.prepare("UPDATE orders SET status = ?, updated_at = datetime('now') WHERE id = ?").run(next, id);
    db.prepare('INSERT INTO order_status_history (order_id, status) VALUES (?, ?)').run(id, next);
  });
  const order = loadOrder(id);
  const payload = { order_id: id, status: next, at: order.updated_at };
  io.to(`order:${id}`).emit('order:status', payload); // the customer, live
  io.to('admin').emit('order:status', payload); // the dashboard, live
  res.json({ order });
});

// ---------- analytics ----------

// GET /api/analytics/summary
// Revenue counts delivered orders only. "Late" = delivered more than
// DELIVERY_SLA_MINUTES after the order was created (from status history).
app.get('/api/analytics/summary', (req, res) => {
  const total = db.prepare('SELECT COUNT(*) AS n FROM orders').get().n;
  const revenue = db.prepare("SELECT COALESCE(SUM(total_cents), 0) AS s FROM orders WHERE status = 'delivered'").get().s;
  const delivered = db.prepare("SELECT COUNT(*) AS n FROM orders WHERE status = 'delivered'").get().n;
  const cancelled = db.prepare("SELECT COUNT(*) AS n FROM orders WHERE status = 'cancelled'").get().n;
  const late = db
    .prepare(
      `SELECT COUNT(*) AS n FROM orders o
       JOIN order_status_history h ON h.order_id = o.id AND h.status = 'delivered'
       WHERE (julianday(h.created_at) - julianday(o.created_at)) * 24 * 60 > ?`
    )
    .get(DELIVERY_SLA_MINUTES).n;
  const byStatus = db.prepare('SELECT status, COUNT(*) AS n FROM orders GROUP BY status').all();
  const byDay = db
    .prepare(
      `SELECT date(created_at) AS day, COALESCE(SUM(total_cents), 0) AS revenue_cents,
              COUNT(*) AS orders
       FROM orders WHERE status = 'delivered' AND date(created_at) >= date('now', '-6 days')
       GROUP BY day ORDER BY day`
    )
    .all();
  res.json({
    total_orders: total,
    revenue_cents: revenue,
    delivered,
    cancelled,
    late,
    on_time_rate: delivered > 0 ? (delivered - late) / delivered : null,
    avg_order_value_cents: delivered > 0 ? Math.round(revenue / delivered) : 0,
    orders_by_status: Object.fromEntries(byStatus.map((r) => [r.status, r.n])),
    revenue_by_day: byDay,
    sla_minutes: DELIVERY_SLA_MINUTES,
  });
});

// ---------- realtime ----------

io.on('connection', (socket) => {
  // A customer tracking order #42 joins room "order:42".
  socket.on('join-order', (orderId) => socket.join(`order:${Number(orderId)}`));
  // The admin dashboard joins room "admin" for order:created + order:status.
  socket.on('join-admin', () => socket.join('admin'));
});

server.listen(PORT, () => {
  console.log(`مطعم لذّة شغال على http://localhost:${PORT} — اللوحة: /admin`);
});
