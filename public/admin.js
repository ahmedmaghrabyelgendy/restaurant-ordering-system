// Admin dashboard: live stats, order status control, dish availability.
// Joins the Socket.IO "admin" room: new orders and status changes refresh
// the view instantly; a 15s poll is the fallback if the socket drops.
const $ = (s) => document.querySelector(s);
const egp = (c) => (Number.isInteger(c / 100) ? `${c / 100}` : (c / 100).toFixed(2));
const LABELS = { pending: 'قيد الانتظار', preparing: 'قيد التحضير', on_the_way: 'في الطريق', delivered: 'تم التسليم', cancelled: 'ملغي' };
const NEXT = { pending: 'preparing', preparing: 'on_the_way', on_the_way: 'delivered' };

async function api(path, options = {}) {
  const res = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...options });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

async function loadStats() {
  try {
    const s = await api('/api/analytics/summary');
    $('#stats').innerHTML = `
      <div class="stat"><span>إجمالي الطلبات</span><b>${s.total_orders}</b></div>
      <div class="stat"><span>الإيرادات (مسلَّمة)</span><b>${egp(s.revenue_cents)} ج</b></div>
      <div class="stat"><span>تم تسليمها</span><b>${s.delivered}</b></div>
      <div class="stat"><span>ملغاة</span><b>${s.cancelled}</b></div>
      <div class="stat"><span>متأخرة (&gt; ${s.sla_minutes} د)</span><b>${s.late}</b></div>
      <div class="stat"><span>معدل التوصيل في الوقت</span><b>${s.on_time_rate === null ? '—' : Math.round(s.on_time_rate * 100) + '%'}</b></div>
      <div class="stat"><span>متوسط قيمة الطلب</span><b>${egp(s.avg_order_value_cents)} ج</b></div>`;
  } catch { $('#stats').innerHTML = '<p class="error">تعذّر تحميل الإحصائيات.</p>'; }
}

async function loadOrders() {
  const status = $('#statusFilter').value;
  try {
    const { orders } = await api(`/api/orders?limit=100${status ? `&status=${status}` : ''}`);
    $('#ordersBody').innerHTML = orders.map((o) => `
      <tr>
        <td>#${o.id}</td>
        <td>${o.customer_name}</td>
        <td dir="ltr">${o.customer_phone}</td>
        <td>${egp(o.total_cents)} ج</td>
        <td><span class="status-chip ${o.status}">${LABELS[o.status]}</span></td>
        <td>${new Date(o.created_at).toLocaleString('ar-EG')}</td>
        <td>
          ${NEXT[o.status] ? `<button class="btn primary" data-next="${o.id}" data-to="${NEXT[o.status]}">← ${LABELS[NEXT[o.status]]}</button>` : ''}
          ${o.status === 'pending' || o.status === 'preparing' ? `<button class="btn ghost" data-next="${o.id}" data-to="cancelled">إلغاء</button>` : ''}
        </td>
      </tr>`).join('') || '<tr><td colspan="7">لا توجد طلبات.</td></tr>';
    document.querySelectorAll('[data-next]').forEach((b) => {
      b.onclick = async () => {
        try { await api(`/api/orders/${b.dataset.next}/status`, { method: 'PATCH', body: JSON.stringify({ status: b.dataset.to }) }); }
        catch (e) { alert(e.message); }
      };
    });
  } catch { $('#ordersBody').innerHTML = '<tr><td colspan="7" class="error">تعذّر تحميل الطلبات.</td></tr>'; }
}

async function loadItems() {
  try {
    const { categories } = await api('/api/menu');
    $('#itemsList').innerHTML = categories.map((c) => `
      <h3>${c.name}</h3>
      ${c.items.map((it) => `
        <div class="order-row">
          <div><strong>${it.name}</strong> — ${egp(it.price_cents)} ج</div>
          <label><input type="checkbox" data-item="${it.id}" ${it.is_available ? 'checked' : ''} /> متاح</label>
        </div>`).join('')}`).join('');
    document.querySelectorAll('[data-item]').forEach((box) => {
      box.onchange = async () => {
        try { await api(`/api/menu-items/${box.dataset.item}`, { method: 'PATCH', body: JSON.stringify({ is_available: box.checked }) }); }
        catch (e) { alert(e.message); box.checked = !box.checked; }
      };
    });
  } catch { $('#itemsList').innerHTML = '<p class="error">تعذّر تحميل الأصناف.</p>'; }
}

function refreshAll() { loadStats(); loadOrders(); }

document.addEventListener('DOMContentLoaded', () => {
  refreshAll();
  loadItems();
  $('#statusFilter').onchange = loadOrders;

  let socket = null;
  try {
    socket = io();
    socket.emit('join-admin');
    socket.on('order:created', refreshAll);
    socket.on('order:status', refreshAll);
    socket.on('connect', () => { $('#adminLive').textContent = 'متصل لحظياً'; $('#adminLive').className = 'sync-badge online'; });
    socket.on('disconnect', () => { $('#adminLive').textContent = 'انقطع الاتصال اللحظي — تحديث دوري'; $('#adminLive').className = 'sync-badge offline'; });
  } catch { /* polling fallback below covers it */ }
  setInterval(refreshAll, 15000);
});
