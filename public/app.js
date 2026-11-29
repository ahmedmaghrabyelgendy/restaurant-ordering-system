// مطعم لذّة — customer app.
// Cart lives in localStorage. Orders placed while offline go to an outbox
// queue and auto-sync when the connection returns (with retry + backoff).
// Order totals shown here are display-only; the server recomputes them.
const LS_CART = 'lazzeh_cart_v1';
const LS_OUTBOX = 'lazzeh_outbox_v1';
const LS_MY_ORDERS = 'lazzeh_my_orders_v1';

const DELIVERY_FEE_CENTS = 2500;
const FREE_DELIVERY_FROM_CENTS = 30000;
const PROMO_CODE = 'WELCOME10';
const PROMO_PERCENT = 10;

const $ = (s) => document.querySelector(s);
const egp = (c) => (Number.isInteger(c / 100) ? `${c / 100}` : (c / 100).toFixed(2));
const load = (k, fallback) => { try { return JSON.parse(localStorage.getItem(k)) ?? fallback; } catch { return fallback; } };
const save = (k, v) => localStorage.setItem(k, JSON.stringify(v));
const isEgyptianPhone = (p) => /^(\+?2)?01[0-9]{9}$/.test(String(p || '').replace(/[\s-]/g, ''));

let menu = [];
let activeCategory = 'all';
let cart = load(LS_CART, {});           // { itemId: { qty, note } }
let promoApplied = false;
let currentItem = null;
let currentQty = 1;
let socket = null;
let trackedOrderId = null;

// ---------- api helper: throws on network failure, returns {status, data} ----------

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  setTimeout(() => t.classList.add('hidden'), 3500);
}

function imgFallback(el, id) {
  el.onerror = null;
  el.src = `https://picsum.photos/seed/lazzeh${id}/800/600`;
}

// ---------- menu ----------

async function loadMenu() {
  try {
    const { categories } = await api('/api/menu');
    menu = categories;
    renderPills();
    renderMenu();
  } catch (e) {
    $('#menu').innerHTML = '<p class="error">تعذّر تحميل المنيو — تأكد من الاتصال وحاول تحديث الصفحة.</p>';
  }
}

function renderPills() {
  const pills = [{ id: 'all', name: 'الكل' }, ...menu.map((c) => ({ id: c.id, name: c.name }))];
  $('#categoryPills').innerHTML = pills
    .map((p) => `<button class="pill ${p.id === activeCategory ? 'active' : ''}" data-cat="${p.id}">${p.name}</button>`)
    .join('');
  document.querySelectorAll('.pill').forEach((b) => {
    b.onclick = () => { activeCategory = b.dataset.cat === 'all' ? 'all' : Number(b.dataset.cat); renderPills(); renderMenu(); };
  });
}

function renderMenu() {
  const q = ($('#searchInput').value || '').trim();
  let html = '';
  for (const cat of menu) {
    if (activeCategory !== 'all' && cat.id !== activeCategory) continue;
    const items = cat.items.filter((it) => !q || it.name.includes(q) || it.description.includes(q));
    if (!items.length) continue;
    html += `<h2>${cat.name}</h2>`;
    for (const it of items) {
      html += `
        <article class="card ${it.is_available ? '' : 'unavailable'}">
          <img src="${it.image_url}" alt="${it.name}" loading="lazy" onerror="imgFallback(this, ${it.id})" />
          <div class="card-body">
            <h3>${it.name}</h3>
            <p>${it.description}</p>
            <span class="price">${egp(it.price_cents)} ج</span>
            <button class="btn primary" ${it.is_available ? '' : 'disabled'} data-add="${it.id}">
              ${it.is_available ? 'أضف إلى السلة' : 'غير متاح حالياً'}
            </button>
          </div>
        </article>`;
    }
  }
  $('#menu').innerHTML = html || '<p class="muted">لا توجد نتائج مطابقة.</p>';
  document.querySelectorAll('[data-add]').forEach((b) => { b.onclick = () => openItemModal(Number(b.dataset.add)); });
}

// ---------- item modal + cart ----------

function findItem(id) {
  for (const c of menu) { const it = c.items.find((i) => i.id === id); if (it) return it; }
  return null;
}

function openItemModal(id) {
  currentItem = findItem(id);
  if (!currentItem) return;
  currentQty = 1;
  $('#modalImg').src = currentItem.image_url;
  $('#modalImg').onerror = function () { imgFallback(this, currentItem.id); };
  $('#modalName').textContent = currentItem.name;
  $('#modalDesc').textContent = currentItem.description;
  $('#modalPrice').textContent = egp(currentItem.price_cents);
  $('#qtyValue').textContent = '1';
  $('#itemNote').value = (cart[id] && cart[id].note) || '';
  $('#itemModal').classList.remove('hidden');
}

function closeModal(id) { document.getElementById(id).classList.add('hidden'); }

function cartTotals() {
  let subtotal = 0;
  let count = 0;
  for (const [id, line] of Object.entries(cart)) {
    const it = findItem(Number(id));
    if (!it) continue;
    subtotal += it.price_cents * line.qty;
    count += line.qty;
  }
  const discount = promoApplied ? Math.floor((subtotal * PROMO_PERCENT) / 100) : 0;
  const fee = subtotal === 0 || subtotal >= FREE_DELIVERY_FROM_CENTS ? 0 : DELIVERY_FEE_CENTS;
  return { subtotal, discount, fee, total: subtotal - discount + fee, count };
}

function renderCart() {
  const t = cartTotals();
  $('#cartCount').textContent = t.count;
  const lines = Object.entries(cart);
  $('#cartItems').innerHTML = lines.length
    ? lines.map(([id, line]) => {
        const it = findItem(Number(id));
        if (!it) return '';
        return `<div class="cart-line">
          <div><strong>${it.name}</strong><br><span class="muted">${egp(it.price_cents)} ج × ${line.qty}</span>${line.note ? `<br><span class="muted">ملاحظة: ${line.note}</span>` : ''}</div>
          <div class="qty-row">
            <button data-dec="${id}">−</button><span>${line.qty}</span><button data-inc="${id}">+</button>
            <button data-del="${id}" title="حذف">×</button>
          </div>
        </div>`;
      }).join('')
    : '<p class="muted">السلة فارغة.</p>';
  $('#subtotalEl').textContent = `${egp(t.subtotal)} ج`;
  $('#discountEl').textContent = `−${egp(t.discount)} ج`;
  $('#feeEl').textContent = t.subtotal === 0 ? '—' : t.fee === 0 ? 'مجاني' : `${egp(t.fee)} ج`;
  $('#totalEl').textContent = `${egp(t.total)} ج`;
  $('#checkoutBtn').disabled = lines.length === 0;
  document.querySelectorAll('[data-inc]').forEach((b) => { b.onclick = () => { cart[b.dataset.inc].qty = Math.min(20, cart[b.dataset.inc].qty + 1); saveCart(); }; });
  document.querySelectorAll('[data-dec]').forEach((b) => { b.onclick = () => { const l = cart[b.dataset.dec]; l.qty -= 1; if (l.qty <= 0) delete cart[b.dataset.dec]; saveCart(); }; });
  document.querySelectorAll('[data-del]').forEach((b) => { b.onclick = () => { delete cart[b.dataset.del]; saveCart(); }; });
  renderOutboxNote();
}

function saveCart() { save(LS_CART, cart); renderCart(); }

// ---------- checkout + offline outbox ----------

// An outbox entry is a full order payload waiting for connectivity.
// { key, payload, attempts, nextTryAt, failed?, error? }
function outbox() { return load(LS_OUTBOX, []); }

function renderOutboxNote() {
  const pending = outbox().filter((o) => !o.failed);
  const failed = outbox().filter((o) => o.failed);
  const el = $('#outboxNote');
  if (failed.length) {
    el.textContent = `تعذّر إرسال ${failed.length} طلب (مثال: صنف غير متاح). افتح "طلباتي" للتفاصيل.`;
    el.classList.remove('hidden');
  } else if (pending.length) {
    el.textContent = `${pending.length} طلب بانتظار الاتصال — سيُرسل تلقائياً.`;
    el.classList.remove('hidden');
  } else {
    el.classList.add('hidden');
  }
}

async function submitOrder(payload) {
  // Returns { order } on success; throws { status } on HTTP errors,
  // and throws TypeError on network failure (offline).
  return api('/api/orders', { method: 'POST', body: JSON.stringify(payload) });
}

async function placeOrder(formData) {
  const items = Object.entries(cart).map(([id, line]) => ({
    menu_item_id: Number(id),
    quantity: line.qty,
    note: line.note || '',
  }));
  const payload = {
    customer_name: formData.get('customer_name').trim(),
    customer_phone: formData.get('customer_phone').trim(),
    delivery_address: formData.get('delivery_address').trim(),
    items,
    promo_code: promoApplied ? PROMO_CODE : undefined,
    idempotency_key: crypto.randomUUID(), // same key on retry → no duplicate order
  };
  try {
    const { order } = await submitOrder(payload);
    afterOrderPlaced(order);
  } catch (e) {
    if (e instanceof TypeError || e.status >= 500 || e.status === 0) {
      // Network/server failure: queue it, sync later. The idempotency key
      // guarantees the retry cannot create a duplicate order.
      const box = outbox();
      box.push({ key: payload.idempotency_key, payload, attempts: 0, nextTryAt: Date.now() + 2000 });
      save(LS_OUTBOX, box);
      cart = {};
      promoApplied = false;
      saveCart();
      closeModal('checkoutModal');
      closeModal('cartDrawer');
      toast('النت غير متصل — الطلب محفوظ وهيتبعت تلقائياً أول ما النت يرجع.');
      renderOutboxNote();
      updateSyncBadge();
    } else {
      $('#checkoutError').textContent = e.message;
      $('#checkoutError').classList.remove('hidden');
    }
  }
}

function afterOrderPlaced(order) {
  cart = {};
  promoApplied = false;
  $('#promoInput').value = '';
  $('#promoMsg').textContent = '';
  saveCart();
  const mine = load(LS_MY_ORDERS, []);
  mine.unshift({ id: order.id, total_cents: order.total_cents, status: order.status, created_at: order.created_at });
  save(LS_MY_ORDERS, mine.slice(0, 20));
  closeModal('checkoutModal');
  closeModal('cartDrawer');
  renderMyOrders();
  toast(`تم استلام طلبك #${order.id} بنجاح!`);
  openTracking(order.id);
}

async function syncOutbox() {
  if (!navigator.onLine) return;
  const box = outbox();
  let changed = false;
  for (const entry of box) {
    if (entry.failed || entry.nextTryAt > Date.now()) continue;
    try {
      const { order } = await submitOrder(entry.payload);
      box.splice(box.indexOf(entry), 1);
      changed = true;
      const mine = load(LS_MY_ORDERS, []);
      mine.unshift({ id: order.id, total_cents: order.total_cents, status: order.status, created_at: order.created_at });
      save(LS_MY_ORDERS, mine.slice(0, 20));
      toast(`تم إرسال طلبك المحفوظ #${order.id}.`);
    } catch (e) {
      if (e instanceof TypeError || e.status >= 500) {
        // Still offline/unstable: exponential backoff, cap 30s.
        entry.attempts += 1;
        entry.nextTryAt = Date.now() + Math.min(30000, 1000 * 2 ** entry.attempts);
        changed = true;
      } else {
        // 400: the order itself is invalid now (e.g. item unavailable) —
        // retrying won't help; mark failed with the server's message.
        entry.failed = true;
        entry.error = e.message;
        changed = true;
      }
    }
  }
  if (changed) { save(LS_OUTBOX, box); renderOutboxNote(); renderMyOrders(); updateSyncBadge(); }
}

// ---------- tracking (Socket.IO live + polling fallback) ----------

const STEPS = ['pending', 'preparing', 'on_the_way', 'delivered'];
const STEP_LABELS = { pending: 'تم استلام الطلب', preparing: 'قيد التحضير', on_the_way: 'في الطريق إليك', delivered: 'تم التسليم' };

function renderSteps(order) {
  const el = $('#trackSteps');
  if (order.status === 'cancelled') {
    el.innerHTML = '<li class="cancelled">تم إلغاء هذا الطلب</li>';
    return;
  }
  const idx = STEPS.indexOf(order.status);
  el.innerHTML = STEPS.map((s, i) => {
    const cls = i < idx ? 'done' : i === idx ? 'current' : '';
    return `<li class="${cls}">${i < idx ? '✓ ' : ''}${STEP_LABELS[s]}</li>`;
  }).join('');
}

async function openTracking(orderId) {
  trackedOrderId = orderId;
  $('#trackOrderId').textContent = `#${orderId}`;
  $('#trackingModal').classList.remove('hidden');
  try {
    const { order } = await api(`/api/orders/${orderId}`);
    renderSteps(order);
    $('#trackMeta').textContent = `الإجمالي: ${egp(order.total_cents)} ج — ${order.customer_name}`;
    if (socket) socket.emit('join-order', orderId);
  } catch (e) {
    $('#trackMeta').textContent = 'تعذّر تحميل حالة الطلب — حاول لاحقاً.';
  }
}

function renderMyOrders() {
  const mine = load(LS_MY_ORDERS, []);
  const sec = $('#myOrdersSection');
  if (!mine.length) { sec.classList.add('hidden'); return; }
  sec.classList.remove('hidden');
  $('#myOrdersList').innerHTML = mine.map((o) => `
    <div class="order-row">
      <div><strong>طلب #${o.id}</strong> — ${egp(o.total_cents)} ج<br><span class="muted">${new Date(o.created_at).toLocaleString('ar-EG')}</span></div>
      <span class="status-chip ${o.status}">${STEP_LABELS[o.status] || 'ملغي'}</span>
      <button class="btn ghost" data-track="${o.id}">تتبع</button>
    </div>`).join('');
  document.querySelectorAll('[data-track]').forEach((b) => { b.onclick = () => openTracking(Number(b.dataset.track)); });
}

// ---------- connectivity UI ----------

function updateSyncBadge() {
  const badge = $('#syncBadge');
  const pending = outbox().filter((o) => !o.failed).length;
  if (!navigator.onLine) {
    badge.textContent = 'غير متصل';
    badge.className = 'sync-badge offline';
    $('#offlineNote').classList.remove('hidden');
  } else if (pending > 0) {
    badge.textContent = `مزامنة (${pending})`;
    badge.className = 'sync-badge syncing';
    $('#offlineNote').classList.add('hidden');
  } else {
    badge.textContent = 'متصل';
    badge.className = 'sync-badge online';
    $('#offlineNote').classList.add('hidden');
  }
}

// ---------- wiring ----------

function initSocket() {
  try {
    socket = io();
    socket.on('connect', () => { $('#trackLive').textContent = 'تحديث لحظي مفعّل'; $('#trackLive').classList.remove('off'); });
    socket.on('disconnect', () => { $('#trackLive').textContent = 'التحديث اللحظي متوقف — يتم التحديث عند فتح التتبع'; $('#trackLive').classList.add('off'); });
    socket.on('order:status', (p) => {
      if (p.order_id === trackedOrderId) openTracking(p.order_id);
      const mine = load(LS_MY_ORDERS, []);
      const m = mine.find((o) => o.id === p.order_id);
      if (m) { m.status = p.status; save(LS_MY_ORDERS, mine); renderMyOrders(); }
    });
  } catch { /* socket unavailable — polling via openTracking still works */ }
}

document.addEventListener('DOMContentLoaded', () => {
  loadMenu();
  renderCart();
  renderMyOrders();
  renderOutboxNote();
  updateSyncBadge();
  initSocket();

  $('#searchInput').addEventListener('input', renderMenu);
  $('#cartBtn').onclick = () => { renderCart(); $('#cartDrawer').classList.remove('hidden'); };
  $('#myOrdersBtn').onclick = () => { $('#myOrdersSection').classList.remove('hidden'); $('#myOrdersSection').scrollIntoView({ behavior: 'smooth' }); };
  document.querySelectorAll('[data-close]').forEach((b) => { b.onclick = () => closeModal(b.dataset.close); });

  $('#qtyMinus').onclick = () => { currentQty = Math.max(1, currentQty - 1); $('#qtyValue').textContent = currentQty; };
  $('#qtyPlus').onclick = () => { currentQty = Math.min(20, currentQty + 1); $('#qtyValue').textContent = currentQty; };
  $('#addToCartBtn').onclick = () => {
    cart[currentItem.id] = { qty: currentQty, note: $('#itemNote').value.trim() };
    saveCart();
    closeModal('itemModal');
    toast(`أُضيف "${currentItem.name}" إلى السلة.`);
  };

  $('#applyPromoBtn').onclick = () => {
    if ($('#promoInput').value.trim().toUpperCase() === PROMO_CODE) {
      promoApplied = true;
      $('#promoMsg').textContent = 'تم تطبيق خصم 10%.';
    } else {
      promoApplied = false;
      $('#promoMsg').textContent = 'كود غير صحيح. جرّب WELCOME10.';
    }
    renderCart();
  };

  $('#checkoutBtn').onclick = () => {
    $('#checkoutError').classList.add('hidden');
    $('#checkoutModal').classList.remove('hidden');
  };

  $('#checkoutForm').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    if (!isEgyptianPhone(fd.get('customer_phone'))) {
      $('#checkoutError').textContent = 'رقم الموبايل غير صحيح — مثال: 01012345678';
      $('#checkoutError').classList.remove('hidden');
      return;
    }
    placeOrder(fd);
  });

  // Offline outbox: sync on load, when connectivity returns, and every 5s while pending.
  window.addEventListener('online', () => { updateSyncBadge(); syncOutbox(); });
  window.addEventListener('offline', updateSyncBadge);
  setInterval(() => { if (outbox().some((o) => !o.failed && o.nextTryAt <= Date.now())) syncOutbox(); }, 5000);
  syncOutbox();
});
