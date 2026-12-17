import {
  User, Phone, MessageSquare, MapPin, Copy, Trash2, X, Check, Image as ImageIcon, Truck, RefreshCw, ExternalLink,
  ShieldCheck, ShieldAlert, ShieldX, Gift, MessageCircle, ChevronDown, Package, Mail, Receipt, Pencil,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { getOptimizedUrl, mediaSizes } from '../../utils/media';
import { API_URL, getToken } from '../../api/client';
import {
  advanceRefunded, orderTotal, paymentConfirmed,
  receivedAdvance, recordedAdvanceAmount, suggestedAdvance,
} from '../../utils/orderMoney';
import { productPhotosPreferColor } from '../../utils/productImage';
import { splitOrderAddress } from '../../data/bdLocations';
import { generateOrderReceiptImage } from '../../utils/receiptGenerator';
import { toWhatsAppUrl, formatBdPhoneIntl, isValidBdPhone } from '../../utils/phone';

const IGNORE_VISITOR_IPS = new Set(['5.90.143.78']);

function orderNearArea(order) {
  const area = String(order?.area || '').trim();
  if (area) return area;
  const ip = String(order?.customer_ip || '').trim().replace(/^::ffff:/i, '');
  if (!ip || IGNORE_VISITOR_IPS.has(ip)) return '';
  let geo = order?.ip_geo;
  if (typeof geo === 'string') {
    try { geo = JSON.parse(geo); } catch { return ''; }
  }
  if (!geo || typeof geo !== 'object') return '';
  if (geo.upazila && geo.district) return `${geo.upazila}, ${geo.district}`;
  return geo.district || geo.city || geo.region || geo.country || '';
}

function isOrderContacted(order) {
  return Boolean(order?.contacted_at);
}

function parseOrderLine(str) {
  const res = { name: str, size: null, color: null, sku: null, pid: null, qty: 1 };
  const colorMatch = str.match(/\((?:Color|রঙ):\s*([^)]*)\)/i);
  const sizeMatch = str.match(/\((?:Size|সাইজ):\s*([^)]*)\)/i);
  const skuMatch = str.match(/\((?:SKU):\s*([^)]*)\)/i);
  const pidMatch = str.match(/\(PID:\s*([^)]+)\)/i);
  const qtyMatch = str.match(/\((?:Qty|পরিমাণ):\s*(\d+)\)/i);
  if (colorMatch) res.color = colorMatch[1].trim();
  if (sizeMatch) res.size = sizeMatch[1].trim();
  if (skuMatch) res.sku = skuMatch[1].trim();
  if (pidMatch) res.pid = pidMatch[1].trim();
  if (qtyMatch) res.qty = qtyMatch[1];
  res.name = str.split('(')[0].trim();
  return res;
}

function hasCustomerPaymentClaim(order) {
  const raw = String(order?.last_four_digits || '').trim();
  if (!raw || /^cod$/i.test(raw)) return false;
  const confirmed =
    Boolean(order?.is_advance_paid) ||
    order?.payment_status === 'Advance Paid' ||
    order?.payment_status === 'Fully Paid';
  return !confirmed;
}

export function orderItemNames(productName) {
  return String(productName || '')
    .split(' + ')
    .map((part) => part.split('(')[0].trim())
    .filter(Boolean);
}

export function customerNoteText(raw) {
  const text = String(raw || '').replace(/\s*\|\s*Cart Items:[\s\S]*$/i, '').trim();
  if (!text || /^cart items:/i.test(text)) return '';
  return text;
}

function paymentRef(order) {
  const raw = order.last_four_digits || '';
  if (!raw || raw === 'COD') return { label: 'Payment', value: 'COD' };
  if (raw.includes(': ')) {
    const [method, ref] = raw.split(': ');
    return { label: `${method} ref`, value: ref };
  }
  return { label: 'Sender / ref', value: raw };
}

function describeDevice(ua) {
  if (!ua) return null;
  const os = /iPhone|iPad/i.test(ua) ? 'iPhone'
    : /Android/i.test(ua) ? 'Android'
    : /Windows/i.test(ua) ? 'Windows PC'
    : /Macintosh/i.test(ua) ? 'Mac'
    : /Linux/i.test(ua) ? 'Linux'
    : 'Unknown device';
  const app = /FBAN|FBAV|FB_IAB/i.test(ua) ? 'Facebook app'
    : /Instagram/i.test(ua) ? 'Instagram app'
    : /Messenger/i.test(ua) ? 'Messenger'
    : /Edg\//i.test(ua) ? 'Edge'
    : /OPR\/|Opera/i.test(ua) ? 'Opera'
    : /SamsungBrowser/i.test(ua) ? 'Samsung Internet'
    : /Chrome\//i.test(ua) ? 'Chrome'
    : /Safari\//i.test(ua) ? 'Safari'
    : /Firefox\//i.test(ua) ? 'Firefox'
    : null;
  return app ? `${os} · ${app}` : os;
}

const RISK_UI = {
  low: { label: 'Has delivery history', Icon: ShieldCheck, cls: 'border-green-500/25 bg-green-500/10 text-green-400' },
  medium: { label: 'New customer', Icon: ShieldAlert, cls: 'border-yellow-500/25 bg-yellow-500/10 text-yellow-400' },
  high: { label: 'Likely fake', Icon: ShieldX, cls: 'border-red-500/30 bg-red-500/10 text-red-400' },
};

const HISTORY_STATUS = {
  Pending: 'bg-yellow-500/15 text-yellow-400',
  Confirmed: 'bg-emerald-500/15 text-emerald-400',
  Shipped: 'bg-blue-500/15 text-blue-400',
  Delivered: 'bg-green-500/15 text-green-400',
  Canceled: 'bg-red-500/15 text-red-400',
  Cancelled: 'bg-red-500/15 text-red-400',
};

/** Previous orders for this phone — one clear section under FraudCheck. */
function PreviousOrdersHistory({ orderId }) {
  const [state, setState] = useState({ loading: true, data: null, error: '' });
  const [openId, setOpenId] = useState('');

  useEffect(() => {
    let alive = true;
    setState({ loading: true, data: null, error: '' });
    setOpenId('');
    if (!orderId) return undefined;
    const base = (!API_URL || API_URL === '/') ? '' : String(API_URL).replace(/\/$/, '');
    fetch(`${base}/api/orders/${orderId}/history`, { headers: { Authorization: `Bearer ${getToken()}` } })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!alive) return;
        if (!res.ok) setState({ loading: false, data: null, error: data.error || 'Could not load history' });
        else setState({ loading: false, data, error: '' });
      })
      .catch((err) => alive && setState({ loading: false, data: null, error: err.message || 'Network error' }));
    return () => { alive = false; };
  }, [orderId]);

  if (state.loading) {
    return (
      <section className="rounded-lg border border-white/10 bg-black/30 p-3.5 text-[11px] text-zinc-500">
        Loading previous orders…
      </section>
    );
  }
  if (state.error) {
    return (
      <section className="rounded-lg border border-white/10 bg-black/30 p-3.5 text-[11px] text-zinc-500">
        {state.error}
      </section>
    );
  }

  const summary = state.data?.summary || { total: 0, delivered: 0, canceled: 0, pending: 0, spent: 0 };
  const orders = Array.isArray(state.data?.orders) ? state.data.orders : [];

  if (summary.total === 0) {
    return (
      <section className="rounded-lg border border-white/10 bg-black/30 p-3.5">
        <div className="flex items-center gap-2 text-[11px] font-medium text-zinc-500 uppercase tracking-wider">
          <Package size={12} className="text-[#ce112d]" /> Previous orders
        </div>
        <p className="text-[11px] text-zinc-500 mt-2">First order from this phone — no earlier products.</p>
      </section>
    );
  }

  return (
    <section className="rounded-lg border border-white/10 bg-black/30 p-3.5 space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-2 text-[11px] font-medium text-zinc-500 uppercase tracking-wider">
            <Package size={12} className="text-[#ce112d]" /> Previous orders
          </div>
          <p className="text-[11px] text-zinc-500 mt-1">
            Same phone · what they bought from BigBazar before
          </p>
        </div>
        <span className="text-[10px] font-semibold px-2 py-0.5 rounded-md bg-violet-500/15 border border-violet-500/25 text-violet-300">
          {summary.total} past
        </span>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {[
          { label: 'Orders', value: summary.total },
          { label: 'Delivered', value: summary.delivered },
          { label: 'Canceled', value: summary.canceled },
          { label: 'Spent', value: `Tk${Math.round(summary.spent || 0).toLocaleString()}` },
        ].map((card) => (
          <div key={card.label} className="rounded-md bg-black/30 border border-white/10 px-2.5 py-2">
            <p className="text-[9px] text-zinc-500 uppercase tracking-wider">{card.label}</p>
            <p className="text-sm font-semibold text-white mt-0.5 truncate">{card.value}</p>
          </div>
        ))}
      </div>

      <div className="space-y-2">
        {orders.map((past) => {
          const open = openId === past.id;
          const amount = typeof past.total_amount === 'string'
            ? parseFloat(String(past.total_amount).replace(/[^0-9.]/g, ''))
            : Number(past.total_amount);
          const items = Array.isArray(past.items) ? past.items : [];
          return (
            <div key={past.id} className="rounded-lg border border-white/10 bg-[#0a0a0c]/60 overflow-hidden">
              <button
                type="button"
                onClick={() => setOpenId(open ? '' : past.id)}
                className="w-full text-left px-3 py-2.5 flex items-center gap-2.5 hover:bg-white/[0.03] transition-colors"
              >
                <div className="flex -space-x-1.5 shrink-0">
                  {(items.slice(0, 3)).map((item, idx) => {
                    const src = item.image ? getOptimizedUrl(item.image, mediaSizes.thumbnail) : '';
                    return (
                      <div
                        key={`${past.id}-t-${idx}`}
                        className="w-8 h-10 rounded border border-white/15 bg-zinc-900 overflow-hidden"
                      >
                        {src ? <img src={src} alt="" className="w-full h-full object-cover object-top" /> : (
                          <div className="w-full h-full flex items-center justify-center text-zinc-600"><ImageIcon size={10} /></div>
                        )}
                      </div>
                    );
                  })}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <p className="text-[12px] font-semibold text-white truncate">
                      {items[0]?.name || 'Order'}
                      {items.length > 1 ? ` +${items.length - 1}` : ''}
                    </p>
                    <span className={`shrink-0 px-1.5 py-0.5 rounded text-[9px] font-semibold uppercase ${HISTORY_STATUS[past.status] || 'bg-white/5 text-zinc-400'}`}>
                      {past.status}
                    </span>
                  </div>
                  <p className="text-[10px] text-zinc-500 mt-0.5 truncate">
                    {past.created_at ? new Date(past.created_at).toLocaleDateString() : '—'}
                    {past.delivery_area ? ` · ${past.delivery_area}` : ''}
                    {Number.isFinite(amount) ? ` · Tk${amount.toLocaleString()}` : ''}
                  </p>
                </div>
                <ChevronDown size={14} className={`text-zinc-500 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
              </button>
              {open && (
                <div className="px-3 pb-3 space-y-2 border-t border-white/5 pt-2">
                  {items.map((item, idx) => {
                    const src = item.image ? getOptimizedUrl(item.image, mediaSizes.thumbnail) : '';
                    const meta = [item.color, item.size].filter(Boolean).join(' · ');
                    return (
                      <div key={`${past.id}-i-${idx}`} className="flex items-center gap-2.5 min-w-0">
                        <div className="w-11 h-14 rounded-md overflow-hidden border border-white/10 bg-zinc-900 shrink-0">
                          {src ? <img src={src} alt="" className="w-full h-full object-cover object-top" /> : (
                            <div className="w-full h-full flex items-center justify-center text-zinc-600"><ShoppingBagFallback /></div>
                          )}
                        </div>
                        <div className="min-w-0">
                          <p className="text-[12px] font-semibold text-white truncate">{item.name}</p>
                          <p className="text-[10px] text-zinc-500 mt-0.5">
                            {item.quantity || 1} pcs{meta ? ` · ${meta}` : ''}
                          </p>
                        </div>
                      </div>
                    );
                  })}
                  <p className="text-[10px] text-zinc-600 font-mono">#{String(past.id).slice(0, 8)}</p>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function ShoppingBagFallback() {
  return <ImageIcon size={12} />;
}

function FraudCheck({ orderId }) {
  const [state, setState] = useState({ loading: true, data: null, error: '' });

  useEffect(() => {
    let alive = true;
    setState({ loading: true, data: null, error: '' });
    const base = (!API_URL || API_URL === '/') ? '' : String(API_URL).replace(/\/$/, '');
    fetch(`${base}/api/orders/${orderId}/risk`, { headers: { Authorization: `Bearer ${getToken()}` } })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!alive) return;
        if (!res.ok) setState({ loading: false, data: null, error: data.error || 'Fraud check failed' });
        else setState({ loading: false, data, error: '' });
      })
      .catch((err) => alive && setState({ loading: false, data: null, error: err.message || 'Network error' }));
    return () => { alive = false; };
  }, [orderId]);

  if (state.loading) {
    return (
      <section className="rounded-lg border border-white/10 bg-black/30 p-3.5 text-[11px] text-zinc-500">
        Checking order…
      </section>
    );
  }
  if (state.error) {
    return (
      <section className="rounded-lg border border-white/10 bg-black/30 p-3.5 text-[11px] text-zinc-500">
        {state.error}
      </section>
    );
  }

  const d = state.data;
  const ui = RISK_UI[d.level] || RISK_UI.low;
  // Never show Hostinger edge hop as customer IP / geo (same scrub as carts).
  const EDGE_IPS = new Set(['5.90.143.78']);
  const rawIp = String(d.ip || '').trim().replace(/^::ffff:/i, '');
  const visitorIp = rawIp && !EDGE_IPS.has(rawIp) ? rawIp : '';
  const ipArea = visitorIp
    ? (d.geo?.upazila
      ? `${d.geo.upazila}, ${d.geo.district}`
      : d.geo?.district || [d.geo?.city, d.geo?.region, d.geo?.country].filter(Boolean).join(', '))
    : '';
  const orderArea = d.place?.upazila
    ? `${d.place.upazila}, ${d.place.district}`
    : d.place?.district || null;
  const device = describeDevice(d.user_agent);

  return (
    <section className={`rounded-lg border p-3.5 space-y-2.5 ${ui.cls}`}>
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-semibold flex items-center gap-2">
          <ui.Icon size={16} /> {ui.label}
        </p>
        <span className="text-[10px] font-medium text-zinc-400">
          {d.history.total > 0
            ? `${d.history.total} past order${d.history.total > 1 ? 's' : ''} · ${d.history.delivered} delivered · ${d.history.canceled} canceled`
            : 'New customer'}
        </span>
      </div>

      {d.tracked ? (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px]">
          <div className="rounded-md bg-black/30 border border-white/10 p-2">
            <p className="text-zinc-500 text-[10px]">Location</p>
            <p className="text-white font-medium truncate">{ipArea || (visitorIp ? 'Unknown' : '—')}</p>
            {orderArea && <p className="text-zinc-500 truncate">Order: {orderArea}</p>}
          </div>
          <div className="rounded-md bg-black/30 border border-white/10 p-2">
            <p className="text-zinc-500 text-[10px]">Network</p>
            <p className="text-white font-medium truncate" title={visitorIp ? (d.geo?.org || '') : ''}>
              {visitorIp ? (d.geo?.org || 'Unknown') : '—'}
            </p>
          </div>
          <div className="rounded-md bg-black/30 border border-white/10 p-2">
            <p className="text-zinc-500 text-[10px]">Device</p>
            <p className="text-white font-medium truncate">{device || 'Unknown'}</p>
          </div>
        </div>
      ) : (
        <p className="text-[11px] text-zinc-500">Location and device were not recorded for this order (placed before tracking started).</p>
      )}

      {(d.courier?.configured && !d.courier.error && d.courier.total > 0) && (
        <p className="text-[11px] text-white">
          Steadfast history: {d.courier.delivered} delivered, {d.courier.cancelled} canceled, out of {d.courier.total}
          {d.courier.successRate != null ? ` (${d.courier.successRate}% success)` : ''}.
        </p>
      )}
      {d.courier?.configured && !d.courier.error && d.courier.total === 0 && (
        <p className="text-[11px] text-zinc-400">Steadfast has no earlier parcels for this phone.</p>
      )}
      {d.courier && !d.courier.configured && (
        <p className="text-[11px] text-zinc-500">Steadfast keys are not set, so courier history is unavailable.</p>
      )}
      {d.courier?.error && (
        <p className="text-[11px] text-zinc-500">Steadfast check: {d.courier.error}</p>
      )}

      {(d.reasons.length > 0 || d.positives.length > 0) && (
        <ul className="space-y-1 text-[11px] leading-snug">
          {d.reasons.map((r) => (
            <li key={r} className="flex gap-1.5 text-red-300"><span>•</span>{r}</li>
          ))}
          {d.positives.map((r) => (
            <li key={r} className="flex gap-1.5 text-green-300"><span>•</span>{r}</li>
          ))}
        </ul>
      )}
      <p className="text-[10px] text-zinc-500">
        This is a warning score, not proof. Call the customer before shipping if anything looks off.
      </p>
    </section>
  );
}

const STATUS_BTN = {
  Pending: 'bg-yellow-500 border-yellow-500 text-black',
  Confirmed: 'bg-emerald-600 border-emerald-600 text-white',
  Shipped: 'bg-blue-500 border-blue-500 text-white',
  Delivered: 'bg-green-500 border-green-500 text-white',
  Canceled: 'bg-red-500 border-red-500 text-white',
};

/**
 * Compact proportional order details — used by Admin mobile modal + desktop panel.
 */
export default function OrderDetailsPanel({
  order,
  products = [],
  variant = 'panel', // 'panel' | 'modal'
  onClose,
  onCopyFull,
  onCopy,
  onDelete,
  onTogglePayment,
  onRecordAdvance,
  onUpdateStatus,
  onEditNote,
  onOrderPatched,
}) {
  const [sfBusy, setSfBusy] = useState(false);
  const [sfMsg, setSfMsg] = useState('');
  const [advanceInput, setAdvanceInput] = useState('');
  const [savingAdvance, setSavingAdvance] = useState(false);
  const [photo, setPhoto] = useState(null);
  const [contactBusy, setContactBusy] = useState(false);
  const [receiptBusy, setReceiptBusy] = useState(false);
  const [receiptPreview, setReceiptPreview] = useState(null);
  const [waModalOpen, setWaModalOpen] = useState(false);
  const [waDraft, setWaDraft] = useState('');
  const [extraProducts, setExtraProducts] = useState([]);
  const [editOpen, setEditOpen] = useState(false);
  const [editBusy, setEditBusy] = useState(false);
  const [editForm, setEditForm] = useState({});

  useEffect(() => {
    if (!order) return;
    const stored = order.advance_paid_amount;
    const start = stored !== null && stored !== undefined && stored !== ''
      ? stored
      : suggestedAdvance(order);
    setAdvanceInput(String(start));
    setPhoto(null);
  }, [order?.id, order?.advance_paid_amount, order?.delivery_charge, order?.delivery_area, order?.is_exclusive_order]);

  // Fetch any ordered products not already in the Admin's loaded `products` list
  useEffect(() => {
    if (!order) return undefined;
    let alive = true;
    const parsedItems = (order.product_name || '').split(' + ').map(parseOrderLine);
    let noteCart = [];
    const noteMatch = String(order.customer_note || '').match(/Cart Items:\s*(\[[\s\S]*\])/i);
    if (noteMatch) {
      try { noteCart = JSON.parse(noteMatch[1]) || []; } catch (_) {}
    }

    const knownIds = new Set([...products, ...extraProducts].map((p) => String(p.id)));
    const missingIds = new Set();
    if (order.product_id && !knownIds.has(String(order.product_id))) {
      missingIds.add(String(order.product_id));
    }
    parsedItems.forEach((it, idx) => {
      if (it.pid && !knownIds.has(String(it.pid))) missingIds.add(String(it.pid));
      if (noteCart[idx]?.id && !knownIds.has(String(noteCart[idx].id))) missingIds.add(String(noteCart[idx].id));
    });

    const base = (!API_URL || API_URL === '/') ? '' : String(API_URL).replace(/\/$/, '');
    const mergeFetched = (rows) => {
      if (!alive || !Array.isArray(rows) || !rows.length) return;
      setExtraProducts((prev) => {
        const seen = new Set(prev.map((p) => String(p.id)));
        const next = [...prev];
        for (const r of rows) {
          if (r?.id && !seen.has(String(r.id))) {
            seen.add(String(r.id));
            next.push(r);
          }
        }
        return next;
      });
    };

    if (missingIds.size > 0) {
      fetch(`${base}/api/products?ids=${encodeURIComponent([...missingIds].join(','))}&status=all`)
        .then((r) => (r.ok ? r.json() : null))
        .then((json) => mergeFetched(json?.data))
        .catch(() => {});
    }

    // Fallback: for legacy orders without PID, fetch exact-name matches if not in memory
    const knownNames = new Set(
      [...products, ...extraProducts].map((p) => String(p.name || '').trim().toLowerCase())
    );
    const missingNames = parsedItems
      .filter((it, idx) => !it.pid && !(idx === 0 && order.product_id) && it.name && !knownNames.has(it.name.trim().toLowerCase()))
      .map((it) => it.name.trim())
      .slice(0, 4);

    missingNames.forEach((name) => {
      fetch(`${base}/api/products?search=${encodeURIComponent(name)}&status=all&limit=5`)
        .then((r) => (r.ok ? r.json() : null))
        .then((json) => mergeFetched(json?.data))
        .catch(() => {});
    });

    return () => { alive = false; };
  }, [order?.id, order?.product_id, order?.product_name, order?.customer_note, products]);

  useEffect(() => {
    if (!photo) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') setPhoto(null);
      if (e.key === 'ArrowRight' && photo.images.length > 1) {
        setPhoto((current) => ({ ...current, index: (current.index + 1) % current.images.length }));
      }
      if (e.key === 'ArrowLeft' && photo.images.length > 1) {
        setPhoto((current) => ({
          ...current,
          index: (current.index - 1 + current.images.length) % current.images.length,
        }));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [photo]);

  if (!order) return null;

  const ref = order.id.toString().slice(-6).toUpperCase();
  const items = (order.product_name || '').split(' + ').map(parseOrderLine);
  const pay = paymentRef(order);
  const refunded = advanceRefunded(order);
  const adv = refunded ? 0 : receivedAdvance(order);
  const typedAdvance = Number(advanceInput);
  const shownAdvance = refunded
    ? recordedAdvanceAmount(order)
    : (Number.isFinite(typedAdvance) && typedAdvance >= 0 ? Math.round(typedAdvance) : adv);
  const total = orderTotal(order);
  const due = refunded || order.status === 'Canceled' || order.status === 'Cancelled'
    ? 0
    : Math.max(0, total - shownAdvance);
  const suggested = suggestedAdvance(order);
  const paid = paymentConfirmed(order);
  const noteText = customerNoteText(order.customer_note);
  const addressParts = splitOrderAddress(order.customer_address);
  const isModal = variant === 'modal';

  const bookSteadfast = async () => {
    if (!window.confirm(`Book Steadfast courier for #${ref}?\nCOD: Tk${due}`)) return;
    setSfBusy(true);
    setSfMsg('');
    try {
      const base = (!API_URL || API_URL === '/') ? '' : String(API_URL).replace(/\/$/, '');
      const res = await fetch(`${base}/api/orders/${order.id}/steadfast`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${getToken()}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setSfMsg(data.error || 'Steadfast booking failed');
        return;
      }
      setSfMsg(`Booked · ${data.tracking_code || 'OK'}`);
      onOrderPatched?.({
        ...order,
        tracking_code: data.tracking_code,
        steadfast_consignment_id: data.consignment_id,
        steadfast_status: data.steadfast_status,
        status: !order.status || order.status === 'Pending' || order.status === 'Confirmed' ? 'Shipped' : order.status,
      });
    } catch (err) {
      setSfMsg(err.message || 'Network error');
    } finally {
      setSfBusy(false);
    }
  };

  const refreshSteadfast = async () => {
    setSfBusy(true);
    setSfMsg('');
    try {
      const base = (!API_URL || API_URL === '/') ? '' : String(API_URL).replace(/\/$/, '');
      const res = await fetch(`${base}/api/orders/${order.id}/steadfast`, {
        headers: { Authorization: `Bearer ${getToken()}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setSfMsg(data.error || 'Status check failed');
        return;
      }
      setSfMsg(`Status: ${data.steadfast_status || 'updated'}`);
      onOrderPatched?.({
        ...order,
        steadfast_status: data.steadfast_status || order.steadfast_status,
        status: data.status || order.status,
      });
    } catch (err) {
      setSfMsg(err.message || 'Network error');
    } finally {
      setSfBusy(false);
    }
  };

  const allProducts = [...products, ...extraProducts];
  let noteCartItems = [];
  const noteCartMatch = String(order.customer_note || '').match(/Cart Items:\s*(\[[\s\S]*\])/i);
  if (noteCartMatch) {
    try {
      const parsed = JSON.parse(noteCartMatch[1]);
      if (Array.isArray(parsed)) noteCartItems = parsed;
    } catch (_) {}
  }

  const findProduct = (item, idx) => {
    const noteId = noteCartItems[idx]?.id;
    const cleanName = String(item.name || '').trim().toLowerCase();
    return (
      (item.pid && allProducts.find((p) => String(p.id) === String(item.pid))) ||
      (noteId && allProducts.find((p) => String(p.id) === String(noteId))) ||
      (idx === 0 && order.product_id && allProducts.find((p) => String(p.id) === String(order.product_id))) ||
      (item.sku && allProducts.find((p) => p.platform_id == item.sku || p.serial_no == item.sku)) ||
      (cleanName && allProducts.find((p) => String(p.name || '').trim().toLowerCase() === cleanName)) ||
      null
    );
  };

  const contacted = isOrderContacted(order);
  const nearArea = orderNearArea(order);
  const canDownloadReceipt = !['Cancelled', 'Canceled', 'Deleted'].includes(order.status);
  const buyerWaUrl = toWhatsAppUrl(order.customer_phone);
  const recipientWaUrl = toWhatsAppUrl(order.recipient_phone);

  const buildWaConfirmationMessage = () => {
    const productLines = items.map((item, idx) => {
      const variant = [item.color || (idx === 0 ? order.color : null), item.size || (idx === 0 ? order.size : null)]
        .filter(Boolean)
        .join(', ');
      return `• ${item.name}${variant ? ` (${variant})` : ''} × ${item.qty || 1}`;
    });
    const addrText = [addressParts.street, addressParts.selected].filter(Boolean).join(', ') || order.customer_address || '—';
    const statusLabel = order.status || 'Confirmed';
    return [
      `আসসালামু আলাইকুম ${order.customer_name || 'প্রিয় গ্রাহক'},`,
      `*Big Bazar Baraiyarhat* থেকে আপনার অর্ডারটি কনফার্ম করা হয়েছে।`,
      ``,
      `*অর্ডার আইডি:* #${ref}`,
      `*স্ট্যাটাস:* ${statusLabel}`,
      `*পণ্যসমূহ:*`,
      ...productLines,
      ``,
      `*মোট মূল্য:* Tk${Math.round(total).toLocaleString('en-US')}`,
      shownAdvance > 0 && !refunded ? `*অগ্রিম পরিশোধিত:* Tk${Math.round(shownAdvance).toLocaleString('en-US')}` : null,
      shownAdvance > 0 && !refunded ? `*ডেলিভারির সময় বাকি:* Tk${Math.round(due).toLocaleString('en-US')}` : null,
      `*ডেলিভারি ঠিকানা:* ${addrText}`,
      ``,
      order.track_code ? `ট্র্যাক কোড: ${order.track_code}` : null,
      `যেকোনো প্রয়োজনে কল করুন: 01857045449`,
      `ধন্যবাদ!`,
    ].filter((line) => line !== null).join('\n');
  };

  const openWaConfirmModal = () => {
    setWaDraft(buildWaConfirmationMessage());
    setWaModalOpen(true);
  };

  const openEditModal = () => {
    setEditForm({
      customer_name: order.customer_name || '',
      customer_phone: order.customer_phone || '',
      customer_email: order.customer_email || '',
      delivery_area: order.delivery_area || 'outside',
      customer_address: order.customer_address || '',
      product_price: Number(order.product_price || 0),
      delivery_charge: Number(order.delivery_charge || 0),
      total_amount: Number(orderTotal(order) || 0),
      recipient_name: order.recipient_name || '',
      recipient_phone: order.recipient_phone || '',
    });
    setEditOpen(true);
  };

  const handleSaveEdit = async (e) => {
    e.preventDefault();
    if (!order?.id || editBusy) return;
    setEditBusy(true);
    try {
      const productPrice = Math.max(0, Number(editForm.product_price) || 0);
      const deliveryCharge = Math.max(0, Number(editForm.delivery_charge) || 0);
      const totalAmount = Math.max(0, Number(editForm.total_amount) || (productPrice + deliveryCharge));
      const payload = {
        customer_name: String(editForm.customer_name || '').trim(),
        customer_phone: String(editForm.customer_phone || '').trim(),
        customer_email: String(editForm.customer_email || '').trim(),
        delivery_area: String(editForm.delivery_area || 'outside').trim(),
        customer_address: String(editForm.customer_address || '').trim(),
        product_price: productPrice,
        delivery_charge: deliveryCharge,
        total_amount: totalAmount,
        recipient_name: editForm.recipient_name || null,
        recipient_phone: editForm.recipient_phone || null,
      };
      const base = (!API_URL || API_URL === '/') ? '' : String(API_URL).replace(/\/$/, '');
      const res = await fetch(`${base}/api/orders/${order.id}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${getToken()}`,
        },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'Failed to update order');
      onOrderPatched?.({ ...order, ...payload });
      setEditOpen(false);
    } catch (err) {
      alert(err?.message || 'Could not update order info');
    } finally {
      setEditBusy(false);
    }
  };

  const buildReceiptPayload = () => {
    const isGift = order.is_gift === true || order.is_gift === 1 || order.is_gift === '1';
    const receiptItems = items.map((item, idx) => {
      const p = findProduct(item, idx);
      const orderedColor = item.color || (idx === 0 ? order.color : null);
      const photos = productPhotosPreferColor(p, orderedColor);
      const fallbackImg =
        noteCartItems[idx]?.image ||
        (idx === 0 ? order.product_image || order.image_url : null) ||
        null;
      const chosenPhoto = photos[0] || fallbackImg;
      const isLocalPath = typeof chosenPhoto === 'string' && chosenPhoto.startsWith('/');
      const optimizedUrl = chosenPhoto ? getOptimizedUrl(chosenPhoto, mediaSizes.thumbnail) : null;
      const imageUrl = isLocalPath ? chosenPhoto : optimizedUrl;
      const fallbackImageUrl = isLocalPath ? optimizedUrl : chosenPhoto;
      return {
        name: item.name,
        color: orderedColor || null,
        size: item.size || (idx === 0 ? order.size : null) || null,
        sku: item.sku || null,
        qty: item.qty || 1,
        serialNo: p?.serial_no || null,
        imageUrl,
        fallbackImageUrl: fallbackImageUrl || null,
      };
    });

    const dateStr = order.created_at
      ? new Date(order.created_at).toLocaleDateString('en-GB', {
          day: '2-digit',
          month: 'short',
          year: 'numeric',
        })
      : '—';

    return {
      order,
      items: receiptItems,
      summary: {
        ref,
        dateStr,
        trackCode: order.track_code || null,
        status: order.status || 'Confirmed',
        customerName: order.customer_name || 'Guest Customer',
        customerPhone: order.customer_phone || '—',
        customerEmail: order.customer_email || null,
        isGift,
        recipientName: order.recipient_name || null,
        recipientPhone: order.recipient_phone || null,
        deliveryArea: order.delivery_area || 'outside',
        upazila: addressParts.selected || null,
        address: addressParts.street || order.customer_address || '—',
        paymentLabel: pay.label,
        paymentValue: pay.value,
        subtotal: Number(order.product_price || 0),
        deliveryCharge: parseFloat(order.delivery_charge) || 0,
        total,
        advancePaid: shownAdvance,
        dueAmount: refunded ? shownAdvance : due,
        refunded,
        note: noteText || null,
      },
    };
  };

  const handleOpenReceiptPreview = async () => {
    if (!order || receiptBusy || !canDownloadReceipt) return;
    setReceiptBusy(true);
    try {
      const generated = await generateOrderReceiptImage(buildReceiptPayload());
      setReceiptPreview(generated);
    } catch (err) {
      console.error('Receipt generation failed:', err);
    } finally {
      setReceiptBusy(false);
    }
  };

  const triggerReceiptDownload = (preview = receiptPreview) => {
    if (!preview?.dataUrl) return;
    const link = document.createElement('a');
    link.download = preview.filename || `BigBazar-Receipt-${ref}.png`;
    link.href = preview.dataUrl;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleShareReceiptWhatsApp = async () => {
    if (!receiptPreview) return;
    const msg = waDraft || buildWaConfirmationMessage();
    if (receiptPreview.blob && typeof navigator !== 'undefined' && navigator.share && navigator.canShare) {
      try {
        const file = new File([receiptPreview.blob], receiptPreview.filename || `BigBazar-Receipt-${ref}.png`, { type: 'image/png' });
        if (navigator.canShare({ files: [file] })) {
          await navigator.share({
            files: [file],
            title: `Big Bazar Receipt #${ref}`,
            text: msg,
          });
          return;
        }
      } catch (err) {
        if (err?.name === 'AbortError') return;
      }
    }
    triggerReceiptDownload(receiptPreview);
    const url = toWhatsAppUrl(order.customer_phone, msg);
    if (url) window.open(url, '_blank', 'noopener,noreferrer');
  };

  const toggleContacted = async () => {
    if (!order?.id || contactBusy) return;
    setContactBusy(true);
    const next = !contacted;
    const patch = next
      ? { contacted: true, contacted_at: new Date().toISOString().slice(0, 19).replace('T', ' ') }
      : { contacted: false, contacted_at: null, contacted_by: null };
    try {
      const base = (!API_URL || API_URL === '/') ? '' : String(API_URL).replace(/\/$/, '');
      const res = await fetch(`${base}/api/orders/${order.id}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${getToken()}`,
        },
        body: JSON.stringify(patch),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not update contacted mark');
      onOrderPatched?.({
        ...order,
        contacted_at: next ? (patch.contacted_at || new Date().toISOString()) : null,
        contacted_by: next ? (order.contacted_by || 'admin') : null,
      });
    } catch (_) {
      /* parent alert optional — keep silent to avoid modal noise */
    } finally {
      setContactBusy(false);
    }
  };

  return (
    <div className={`flex flex-col bg-[#0a0a0c] ${isModal ? 'h-full max-h-[100dvh] md:max-h-[90vh]' : 'h-full'}`}>
      {/* Header */}
      <div className="shrink-0 px-4 md:px-5 py-3 border-b border-white/10 bg-black/30 space-y-2.5">
        <div className="flex items-start justify-between gap-2.5">
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-semibold text-white">
              Order <span className="text-[#ce112d]">#{ref}</span>
            </h3>
            <p className="text-[11px] text-zinc-500 mt-0.5 truncate">
              {new Date(order.created_at).toLocaleString()} · {order.status || '—'}
            </p>
            <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
              {refunded && (
                <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-md bg-violet-500/15 text-violet-300 border border-violet-500/25">
                  Advance refunded · অ্যাডভান্স ফেরত দেওয়া হয়েছে
                </span>
              )}
              {contacted && (
                <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-md bg-sky-500/15 text-sky-300 border border-sky-500/25">
                  <MessageCircle size={10} /> Contacted
                </span>
              )}
              {nearArea && (
                <span className="inline-flex text-[10px] font-medium px-2 py-0.5 rounded-md bg-white/5 text-zinc-400 border border-white/10">
                  Near {nearArea}
                </span>
              )}
            </div>
          </div>

          {isModal && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onClose?.();
              }}
              aria-label="Close order details"
              className="w-10 h-10 shrink-0 rounded-xl flex items-center justify-center text-zinc-200 bg-white/10 border border-white/15 hover:bg-white/20 hover:text-white active:scale-95 transition-all touch-manipulation"
            >
              <X size={18} />
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={openEditModal}
            className="h-9 px-2.5 rounded-lg text-[11px] font-medium border border-white/10 bg-white/5 text-zinc-200 hover:text-white hover:border-white/25 transition-colors inline-flex items-center gap-1.5"
            title="Edit customer & order info"
          >
            <Pencil size={12} />
            Edit
          </button>
          <button
            type="button"
            disabled={contactBusy}
            onClick={toggleContacted}
            className={`h-9 px-2.5 rounded-lg text-[11px] font-medium border transition-colors inline-flex items-center gap-1.5 disabled:opacity-50 ${
              contacted
                ? 'bg-sky-500/15 text-sky-300 border-sky-500/25 hover:bg-sky-500/25'
                : 'bg-white/5 text-zinc-300 border-white/10 hover:text-white hover:border-white/25'
            }`}
            title={contacted ? 'Undo contacted mark' : 'Mark spoken with customer'}
          >
            <MessageCircle size={13} />
            {contactBusy ? '…' : contacted ? 'Contacted' : 'Contact'}
          </button>
          <button
            type="button"
            onClick={() => onCopyFull?.(order)}
            className="h-9 px-3 rounded-lg text-[11px] font-medium bg-[#ce112d]/10 text-[#ce112d] border border-[#ce112d]/20 hover:bg-[#ce112d] hover:text-white transition-colors flex items-center gap-1.5"
          >
            <Copy size={13} /> Copy
          </button>
          <button
            type="button"
            disabled={!canDownloadReceipt || receiptBusy}
            onClick={handleOpenReceiptPreview}
            title={
              canDownloadReceipt
                ? 'Preview, download or share order receipt image (PNG)'
                : 'Receipt unavailable for cancelled orders'
            }
            className={`h-9 px-3 rounded-lg text-[11px] font-medium border transition-colors flex items-center gap-1.5 ${
              canDownloadReceipt
                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30 hover:bg-emerald-600 hover:text-white'
                : 'bg-white/5 text-zinc-500 border-white/10 cursor-not-allowed opacity-60'
            }`}
          >
            <Receipt size={13} />
            {receiptBusy ? 'Loading…' : 'Receipt'}
          </button>
          <button
            type="button"
            disabled={!buyerWaUrl}
            onClick={openWaConfirmModal}
            title={buyerWaUrl ? 'Review & send confirmation via WhatsApp' : 'Valid Bangladesh phone required for WhatsApp'}
            className={`h-9 px-3 rounded-lg text-[11px] font-medium border transition-colors flex items-center gap-1.5 ${
              buyerWaUrl
                ? 'bg-green-500/15 text-green-300 border-green-500/30 hover:bg-green-600 hover:text-white'
                : 'bg-white/5 text-zinc-500 border-white/10 cursor-not-allowed opacity-60'
            }`}
          >
            <MessageSquare size={13} />
            WA Confirm
          </button>
          <button
            type="button"
            onClick={() => onDelete?.(order.id)}
            className="w-9 h-9 rounded-lg flex items-center justify-center text-red-400/70 border border-red-500/15 hover:bg-red-500 hover:text-white transition-colors"
            title="Delete"
          >
            <Trash2 size={14} />
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-4 md:p-5 space-y-4">
        <FraudCheck orderId={order.id} />
        <PreviousOrdersHistory orderId={order.id} />

        {/* Customer + Delivery */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <section className="rounded-lg border border-white/10 bg-black/30 p-3.5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[11px] font-medium text-zinc-500 uppercase tracking-wider">
                <User size={12} className="text-[#ce112d]" />
                {(order.is_gift === true || order.is_gift === 1 || order.is_gift === '1') ? 'Buyer (confirm)' : 'Customer'}
              </div>
              {(order.is_gift === true || order.is_gift === 1 || order.is_gift === '1') && (
                <span className="inline-flex items-center gap-1 text-[9px] font-bold uppercase tracking-wider text-[#ce112d] bg-[#ce112d]/10 border border-[#ce112d]/25 px-1.5 py-0.5 rounded">
                  <Gift size={10} /> Gift
                </span>
              )}
            </div>
            <div>
              <p className="text-[10px] text-zinc-500 mb-0.5">Name</p>
              <p className="text-sm font-semibold text-white">{order.customer_name || '—'}</p>
            </div>
            <div>
              <p className="text-[10px] text-zinc-500 mb-0.5">Phone</p>
              <div className="flex items-center gap-2">
                <p className="text-sm font-semibold text-white flex-1">{order.customer_phone || '—'}</p>
                {order.customer_phone && (
                  <div className="flex gap-1">
                    <a href={`tel:${order.customer_phone}`} className="w-8 h-8 rounded-md bg-blue-500/15 text-blue-400 border border-blue-500/20 flex items-center justify-center" title="Call buyer"><Phone size={12} /></a>
                    {buyerWaUrl ? (
                      <a href={buyerWaUrl} target="_blank" rel="noreferrer" className="w-8 h-8 rounded-md bg-green-500/15 text-green-400 border border-green-500/20 flex items-center justify-center" title={`WhatsApp ${formatBdPhoneIntl(order.customer_phone)}`}><MessageSquare size={12} /></a>
                    ) : (
                      <span className="w-8 h-8 rounded-md bg-white/5 text-zinc-600 border border-white/10 flex items-center justify-center cursor-not-allowed" title="Invalid Bangladesh phone for WhatsApp"><MessageSquare size={12} /></span>
                    )}
                  </div>
                )}
              </div>
            </div>
            <div>
              <p className="text-[10px] text-zinc-500 mb-0.5 flex items-center gap-1">
                <Mail size={10} /> Email
              </p>
              {order.customer_email ? (
                <a
                  href={`mailto:${order.customer_email}`}
                  className="text-sm font-semibold text-white hover:text-[#ce112d] truncate block"
                >
                  {order.customer_email}
                </a>
              ) : (
                <p className="text-sm text-zinc-500">Not provided</p>
              )}
            </div>
            {nearArea && (
              <p className="text-[11px] text-zinc-500">Near {nearArea}</p>
            )}
            {(order.is_gift === true || order.is_gift === 1 || order.is_gift === '1') && (
              <div className="pt-2 border-t border-white/10 space-y-2">
                <p className="text-[10px] text-zinc-500 uppercase tracking-wider flex items-center gap-1">
                  <Gift size={10} className="text-[#ce112d]" /> Recipient (delivery)
                </p>
                <p className="text-sm font-semibold text-white">{order.recipient_name || '—'}</p>
                <div className="flex items-center gap-2">
                  <p className="text-sm font-semibold text-white flex-1">{order.recipient_phone || '—'}</p>
                  {order.recipient_phone && (
                    <div className="flex gap-1">
                      <a href={`tel:${order.recipient_phone}`} className="w-8 h-8 rounded-md bg-blue-500/15 text-blue-400 border border-blue-500/20 flex items-center justify-center" title="Call recipient"><Phone size={12} /></a>
                      {recipientWaUrl ? (
                        <a href={recipientWaUrl} target="_blank" rel="noreferrer" className="w-8 h-8 rounded-md bg-green-500/15 text-green-400 border border-green-500/20 flex items-center justify-center" title={`WhatsApp ${formatBdPhoneIntl(order.recipient_phone)}`}><MessageSquare size={12} /></a>
                      ) : (
                        <span className="w-8 h-8 rounded-md bg-white/5 text-zinc-600 border border-white/10 flex items-center justify-center cursor-not-allowed" title="Invalid Bangladesh phone for WhatsApp"><MessageSquare size={12} /></span>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}
          </section>

          <section className="rounded-lg border border-white/10 bg-black/30 p-3.5 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-[11px] font-medium text-zinc-500 uppercase tracking-wider">
                <MapPin size={12} /> Delivery
              </div>
            </div>
            <div>
              <p className="text-[10px] text-zinc-500 mb-0.5">Area</p>
              <span className="inline-block text-[11px] font-medium px-2 py-0.5 rounded bg-white/5 border border-white/10 text-zinc-300 uppercase">
                {order.delivery_area || '—'}
              </span>
            </div>
            {addressParts.selected && (
              <div>
                <p className="text-[10px] text-zinc-500 mb-0.5">Upazila / Thana</p>
                <p className="text-sm font-semibold text-white leading-relaxed">{addressParts.selected}</p>
              </div>
            )}
            <div>
              <p className="text-[10px] text-zinc-500 mb-0.5">Address</p>
              <p className="text-sm text-zinc-300 leading-relaxed">{addressParts.street || '—'}</p>
            </div>
          </section>
        </div>

        {/* Items */}
        <section className="rounded-lg border border-white/10 bg-black/30 overflow-hidden">
          <div className="px-3.5 py-2.5 border-b border-white/10 flex items-center justify-between bg-white/[0.02]">
            <p className="text-[11px] font-medium text-zinc-500 uppercase tracking-wider">Items</p>
            <span className="text-[10px] font-semibold bg-[#ce112d] text-white px-2 py-0.5 rounded">{items.length}</span>
          </div>
          <div className="p-3 space-y-2.5">
            {items.map((item, idx) => {
              const p = findProduct(item, idx);
              const orderedColor = item.color || (idx === 0 ? order.color : null);
              const rawPhotos = productPhotosPreferColor(p, orderedColor);
              const photos = rawPhotos.length
                ? rawPhotos
                : (noteCartItems[idx]?.image ? [noteCartItems[idx].image] : []);
              const thumb = photos[0] ? getOptimizedUrl(photos[0], mediaSizes.thumbnail) : '';
              const openPhoto = () => {
                if (!photos.length) return;
                setPhoto({ name: item.name, images: photos, index: 0 });
              };
              return (
                <div key={idx} className="flex gap-3 items-start">
                  <button
                    type="button"
                    onClick={openPhoto}
                    disabled={!photos.length}
                    className="w-14 h-[4.5rem] rounded-md overflow-hidden border border-white/10 bg-black shrink-0 flex items-center justify-center relative disabled:cursor-default"
                    aria-label={photos.length ? `View ${item.name}` : item.name}
                  >
                    {thumb ? <img src={thumb} alt="" className="w-full h-full object-cover" /> : <ImageIcon size={18} className="text-zinc-700" />}
                    <span className="absolute top-0.5 left-0.5 text-[8px] font-bold bg-black/70 text-zinc-400 px-1 rounded">#{p?.serial_no || idx + 1}</span>
                  </button>
                  <div className="flex-1 min-w-0 space-y-1.5">
                    <button
                      type="button"
                      onClick={openPhoto}
                      disabled={!photos.length}
                      className="text-left disabled:cursor-default"
                    >
                      <h4 className="text-sm font-semibold text-white leading-snug hover:text-[#ce112d]">{item.name}</h4>
                    </button>
                    <div className="flex flex-wrap gap-1.5">
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/5 border border-white/10 text-zinc-300">
                        Size: <strong className="text-white">{item.size || order.size || '—'}</strong>
                      </span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/5 border border-white/10 text-zinc-300">
                        Color: <strong className="text-white">{item.color || order.color || '—'}</strong>
                      </span>
                      {item.sku && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/5 border border-white/10 font-mono text-zinc-400">
                          SKU: {item.sku}
                        </span>
                      )}
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-500/10 border border-blue-500/20 text-blue-300">
                        ×{item.qty}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* Money */}
        <section className="rounded-lg border border-white/10 bg-black/30 p-3.5 space-y-3">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {[
              { label: 'Product', value: `Tk${Number(order.product_price || 0).toLocaleString()}` },
              { label: 'Delivery', value: `Tk${(parseFloat(order.delivery_charge) || 0).toLocaleString()}` },
              { label: 'Total', value: `Tk${total.toLocaleString()}`, accent: true },
              {
                label: refunded ? 'Advance (refunded)' : 'Advance',
                value: `Tk${Number(shownAdvance).toLocaleString()}`,
                accent: true,
              },
            ].map((cell) => (
              <div key={cell.label} className={`rounded-md border p-2.5 min-w-0 ${cell.accent ? 'border-[#ce112d]/25 bg-[#ce112d]/5' : 'border-white/10 bg-black/20'}`}>
                <p className="text-[10px] text-zinc-500 mb-0.5 truncate">{cell.label}</p>
                <p className={`text-sm font-semibold whitespace-nowrap ${cell.accent ? 'text-[#ce112d]' : 'text-white'}`}>{cell.value}</p>
              </div>
            ))}
          </div>

          <div className="rounded-lg bg-[#ce112d] p-4 grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4 items-center">
            <div className="min-w-0">
              <p className="text-[10px] font-medium text-white/70 uppercase tracking-wider">
                {refunded ? 'Held advance' : 'Due on delivery'}
              </p>
              <p className="mt-1 text-[1.75rem] leading-none font-bold text-white whitespace-nowrap">
                Tk{(refunded ? shownAdvance : due).toLocaleString()}
              </p>
              <p className="text-[11px] text-white/80 mt-2">
                {refunded
                  ? 'অ্যাডভান্স ফেরত দেওয়া হয়েছে — money no longer held'
                  : `Total Tk${total.toLocaleString()}`}
              </p>
              <div className="mt-3 pt-3 border-t border-white/25 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[10px] font-medium text-white/70 uppercase tracking-wider">{pay.label}</p>
                  <p className="text-sm font-semibold text-white truncate">{pay.value}</p>
                </div>
                {pay.value !== 'COD' && (
                  <button
                    type="button"
                    onClick={() => onCopy?.(pay.value, 'Payment ref')}
                    className="shrink-0 w-8 h-8 rounded-md bg-white/15 text-white flex items-center justify-center"
                    aria-label="Copy payment reference"
                  >
                    <Copy size={12} />
                  </button>
                )}
              </div>
              {hasCustomerPaymentClaim(order) && !refunded && (
                <p className="text-[10px] text-white/80 mt-1">
                  Customer sent a payment ref. Check it, then confirm the amount.
                </p>
              )}
            </div>
            <div className="flex flex-col gap-2 min-w-0">
              {refunded ? (
                <div className="rounded-md bg-black/25 border border-white/15 p-3 space-y-1">
                  <p className="text-[11px] font-semibold text-white">Advance refunded</p>
                  <p className="text-[10px] text-white/75 leading-snug">
                    অ্যাডভান্স ফেরত দেওয়া হয়েছে
                    {order.advance_refunded_at
                      ? ` · ${new Date(order.advance_refunded_at).toLocaleString()}`
                      : ''}
                  </p>
                </div>
              ) : (
                <>
                  <label className="text-[10px] text-white/70" htmlFor={`advance-${order.id}`}>
                    Amount received
                  </label>
                  <input
                    id={`advance-${order.id}`}
                    type="number"
                    min="0"
                    inputMode="numeric"
                    value={advanceInput}
                    onChange={(e) => setAdvanceInput(e.target.value)}
                    className="h-10 w-full rounded-md bg-white text-neutral-900 px-3 text-sm font-semibold outline-none"
                  />
                  <p className="text-[10px] text-white/75 leading-snug">Usual: Tk{suggested}. Enter 0 to confirm COD (Tk0 advance).</p>
                  <button
                    type="button"
                    disabled={savingAdvance}
                    onClick={async () => {
                      const n = Number(advanceInput);
                      if (advanceInput === '' || !Number.isFinite(n) || n < 0) return;
                      setSavingAdvance(true);
                      try {
                        await onRecordAdvance?.(order, Math.round(n));
                      } finally {
                        setSavingAdvance(false);
                      }
                    }}
                    className="h-10 w-full rounded-md text-[12px] font-semibold bg-white text-[#ce112d] disabled:opacity-60"
                  >
                    {savingAdvance ? 'Saving…' : paid ? 'Update amount' : 'Confirm order'}
                  </button>
                  {paid && (
                    <button
                      type="button"
                      onClick={() => onTogglePayment?.(order, 'Unpaid')}
                      className="h-8 text-[10px] font-semibold text-white/80 underline"
                    >
                      Undo payment
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        </section>

        {/* Status + note */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <section className="space-y-2">
            <p className="text-[11px] font-medium text-zinc-500 uppercase tracking-wider">Status</p>
            <div className="grid grid-cols-2 gap-1.5">
              {['Pending', 'Confirmed', 'Shipped', 'Delivered', 'Canceled'].map((status) => {
                const active = order.status === status;
                return (
                  <button
                    key={status}
                    type="button"
                    onClick={() => onUpdateStatus?.(order.id, status)}
                    className={`h-10 rounded-lg text-[11px] font-semibold border flex items-center justify-between px-3 transition-colors ${
                      active ? STATUS_BTN[status] : 'bg-black/30 border-white/10 text-zinc-500 hover:text-white hover:border-white/25'
                    }`}
                  >
                    {status}
                    {active && <Check size={12} strokeWidth={3} />}
                  </button>
                );
              })}
            </div>
          </section>

          <section className="space-y-2">
            <p className="text-[11px] font-medium text-zinc-500 uppercase tracking-wider">Note</p>
            <button
              type="button"
              onClick={() => onEditNote?.(order.id, noteText)}
              className="w-full text-left rounded-lg border border-white/10 bg-black/30 p-3 min-h-[5.5rem] hover:border-[#ce112d]/30 transition-colors"
            >
              <p className={`text-sm leading-relaxed whitespace-pre-wrap ${noteText ? 'text-zinc-300' : 'text-zinc-600'}`}>
                {noteText || 'Add an internal note…'}
              </p>
              <p className="text-[10px] text-[#ce112d] mt-2 font-medium">Edit note</p>
            </button>
          </section>
        </div>

        {/* Steadfast courier */}
        <section className="rounded-lg border border-white/10 bg-black/30 p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] font-medium text-zinc-500 uppercase tracking-wider flex items-center gap-1.5">
              <Truck size={12} className="text-emerald-400" />
              Steadfast Courier
            </p>
            {order.tracking_code && (
              <a
                href={`https://steadfast.com.bd/t/${order.tracking_code}`}
                target="_blank"
                rel="noreferrer"
                className="text-[10px] text-emerald-400 hover:underline inline-flex items-center gap-1"
              >
                Track <ExternalLink size={10} />
              </a>
            )}
          </div>

          {order.tracking_code ? (
            <div className="space-y-1.5 text-xs">
              <p className="text-white font-mono font-semibold tracking-wide">{order.tracking_code}</p>
              <p className="text-zinc-500">
                Consignment: {order.steadfast_consignment_id || '—'}
                {order.steadfast_status ? ` · ${order.steadfast_status}` : ''}
              </p>
              <button
                type="button"
                disabled={sfBusy}
                onClick={refreshSteadfast}
                className="h-9 px-3 rounded-md text-[11px] font-semibold bg-white/5 border border-white/10 text-zinc-300 hover:text-white inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                <RefreshCw size={12} className={sfBusy ? 'animate-spin' : ''} />
                Refresh status
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={sfBusy || order.status === 'Canceled' || order.status === 'Deleted'}
              onClick={bookSteadfast}
              className="w-full h-10 rounded-lg text-[12px] font-semibold bg-emerald-600 hover:bg-emerald-500 text-white inline-flex items-center justify-center gap-2 disabled:opacity-50"
            >
              <Truck size={14} />
              {sfBusy ? 'Booking…' : `Book courier · COD Tk${due}`}
            </button>
          )}
          {sfMsg && <p className="text-[11px] text-zinc-400 leading-snug">{sfMsg}</p>}
        </section>
      </div>

      {photo && createPortal(
        <div
          className="fixed inset-0 z-[1400] bg-black/90 flex items-center justify-center p-4"
          onClick={() => setPhoto(null)}
          role="dialog"
          aria-modal="true"
          aria-label={photo.name}
        >
          <button
            type="button"
            onClick={() => setPhoto(null)}
            className="absolute top-4 right-4 w-10 h-10 rounded-full bg-white/10 text-white flex items-center justify-center"
            aria-label="Close photo"
          >
            <X size={18} />
          </button>
          <div className="max-w-3xl w-full flex flex-col items-center gap-3" onClick={(e) => e.stopPropagation()}>
            <img
              src={getOptimizedUrl(photo.images[photo.index], mediaSizes.gallery)}
              alt={photo.name}
              className="max-h-[78vh] w-auto max-w-full object-contain rounded-lg"
            />
            <p className="text-sm text-white text-center">{photo.name}</p>
            {photo.images.length > 1 && (
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setPhoto((current) => ({
                    ...current,
                    index: (current.index - 1 + current.images.length) % current.images.length,
                  }))}
                  className="h-9 px-3 rounded-md bg-white/10 text-white text-xs font-semibold"
                >
                  Previous
                </button>
                <span className="text-xs text-zinc-400">{photo.index + 1} / {photo.images.length}</span>
                <button
                  type="button"
                  onClick={() => setPhoto((current) => ({
                    ...current,
                    index: (current.index + 1) % current.images.length,
                  }))}
                  className="h-9 px-3 rounded-md bg-white/10 text-white text-xs font-semibold"
                >
                  Next
                </button>
              </div>
            )}
          </div>
        </div>,
        document.body
      )}

      {waModalOpen && createPortal(
        <div
          className="fixed inset-0 z-[3100] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setWaModalOpen(false)}
        >
          <div
            className="w-full max-w-lg rounded-2xl bg-[#121215] border border-white/15 p-5 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h4 className="text-base font-semibold text-white flex items-center gap-2">
                  <MessageSquare size={16} className="text-green-400" />
                  WhatsApp Order Confirmation
                </h4>
                <p className="text-xs text-zinc-400 mt-0.5">
                  To: <span className="text-white font-semibold">{formatBdPhoneIntl(order.customer_phone)}</span>
                  {!isValidBdPhone(order.customer_phone) && (
                    <span className="ml-2 text-red-400 font-semibold">(Invalid BD phone)</span>
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setWaModalOpen(false)}
                className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/5"
              >
                <X size={16} />
              </button>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-zinc-400 mb-1.5">
                Review or edit message before opening WhatsApp
              </label>
              <textarea
                rows={10}
                value={waDraft}
                onChange={(e) => setWaDraft(e.target.value)}
                className="w-full rounded-xl bg-black border border-white/15 p-3 text-xs text-zinc-100 leading-relaxed outline-none focus:border-green-500/60"
              />
            </div>

            <p className="text-[11px] text-zinc-500">
              Clicking &ldquo;Open WhatsApp&rdquo; launches WhatsApp with this message pre-filled so you can review and send it manually. You can also download the receipt image to attach in the chat.
            </p>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setWaModalOpen(false)}
                className="h-10 px-4 rounded-xl text-xs font-semibold text-zinc-400 bg-white/5 hover:bg-white/10"
              >
                Cancel
              </button>
              {canDownloadReceipt && (
                <button
                  type="button"
                  disabled={receiptBusy}
                  onClick={handleOpenReceiptPreview}
                  className="h-10 px-4 rounded-xl text-xs font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 hover:bg-emerald-600 hover:text-white inline-flex items-center gap-1.5"
                >
                  <Receipt size={14} />
                  {receiptBusy ? 'Loading…' : 'Preview Receipt'}
                </button>
              )}
              {toWhatsAppUrl(order.customer_phone, waDraft) ? (
                <a
                  href={toWhatsAppUrl(order.customer_phone, waDraft)}
                  target="_blank"
                  rel="noreferrer"
                  className="h-10 px-4 rounded-xl text-xs font-semibold bg-green-600 hover:bg-green-500 text-white inline-flex items-center gap-1.5"
                >
                  <ExternalLink size={14} />
                  Open WhatsApp
                </a>
              ) : (
                <button
                  type="button"
                  disabled
                  className="h-10 px-4 rounded-xl text-xs font-semibold bg-white/5 text-zinc-500 cursor-not-allowed"
                >
                  Invalid Phone
                </button>
              )}
            </div>
          </div>
        </div>,
        document.body
      )}

      {receiptPreview && createPortal(
        <div
          className="fixed inset-0 z-[3150] bg-black/85 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setReceiptPreview(null)}
        >
          <div
            className="w-full max-w-2xl rounded-2xl bg-[#121215] border border-white/15 p-5 shadow-2xl space-y-4 max-h-[92vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3 shrink-0">
              <div>
                <h4 className="text-base font-semibold text-white flex items-center gap-2">
                  <Receipt size={16} className="text-emerald-400" />
                  Order Receipt Preview #{ref}
                </h4>
                <p className="text-xs text-zinc-400 mt-0.5">
                  Review the receipt before downloading or sharing via WhatsApp
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReceiptPreview(null)}
                className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/5"
              >
                <X size={16} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto rounded-xl bg-black/50 border border-white/10 p-3 flex items-center justify-center">
              <img
                src={receiptPreview.dataUrl}
                alt={`Receipt #${ref}`}
                className="max-w-full max-h-[62vh] object-contain rounded-lg shadow-lg"
              />
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setReceiptPreview(null)}
                className="h-10 px-4 rounded-xl text-xs font-semibold text-zinc-400 bg-white/5 hover:bg-white/10"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => triggerReceiptDownload(receiptPreview)}
                className="h-10 px-4 rounded-xl text-xs font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 hover:bg-emerald-600 hover:text-white inline-flex items-center gap-1.5"
              >
                <Receipt size={14} />
                Download PNG
              </button>
              {buyerWaUrl && (
                <button
                  type="button"
                  onClick={handleShareReceiptWhatsApp}
                  className="h-10 px-4 rounded-xl text-xs font-semibold bg-green-600 hover:bg-green-500 text-white inline-flex items-center gap-1.5"
                >
                  <MessageSquare size={14} />
                  Share via WhatsApp
                </button>
              )}
            </div>
          </div>
        </div>,
        document.body
      )}

      {editOpen && createPortal(
        <div
          className="fixed inset-0 z-[3160] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setEditOpen(false)}
        >
          <form
            onSubmit={handleSaveEdit}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-2xl bg-[#121215] border border-white/15 p-5 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between gap-3">
              <h4 className="text-base font-semibold text-white flex items-center gap-2">
                <Pencil size={15} className="text-[#ce112d]" />
                Edit Order #{ref} Info
              </h4>
              <button
                type="button"
                onClick={() => setEditOpen(false)}
                className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/5"
              >
                <X size={16} />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-zinc-400 mb-1">Customer Name</label>
                <input
                  type="text"
                  required
                  value={editForm.customer_name ?? ''}
                  onChange={(e) => setEditForm((p) => ({ ...p, customer_name: e.target.value }))}
                  className="w-full h-10 rounded-xl bg-black border border-white/15 px-3 text-xs text-white outline-none focus:border-[#ce112d]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-zinc-400 mb-1">Customer Phone</label>
                <input
                  type="text"
                  required
                  value={editForm.customer_phone ?? ''}
                  onChange={(e) => setEditForm((p) => ({ ...p, customer_phone: e.target.value }))}
                  className="w-full h-10 rounded-xl bg-black border border-white/15 px-3 text-xs text-white outline-none focus:border-[#ce112d]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-zinc-400 mb-1">Customer Email</label>
                <input
                  type="email"
                  value={editForm.customer_email ?? ''}
                  onChange={(e) => setEditForm((p) => ({ ...p, customer_email: e.target.value }))}
                  className="w-full h-10 rounded-xl bg-black border border-white/15 px-3 text-xs text-white outline-none focus:border-[#ce112d]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-zinc-400 mb-1">Delivery Area</label>
                <select
                  value={editForm.delivery_area ?? 'outside'}
                  onChange={(e) => setEditForm((p) => ({ ...p, delivery_area: e.target.value }))}
                  className="w-full h-10 rounded-xl bg-black border border-white/15 px-3 text-xs text-white outline-none focus:border-[#ce112d]"
                >
                  <option value="mirsarai">Mirsarai</option>
                  <option value="chattogram">Chattogram</option>
                  <option value="outside">Outside Chattogram</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-zinc-400 mb-1">Delivery Address</label>
              <textarea
                rows={2}
                required
                value={editForm.customer_address ?? ''}
                onChange={(e) => setEditForm((p) => ({ ...p, customer_address: e.target.value }))}
                className="w-full rounded-xl bg-black border border-white/15 p-3 text-xs text-white outline-none focus:border-[#ce112d]"
              />
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              <div>
                <label className="block text-[11px] font-medium text-zinc-400 mb-1">Product Price (Tk)</label>
                <input
                  type="number"
                  min="0"
                  value={editForm.product_price ?? 0}
                  onChange={(e) => {
                    const pp = Number(e.target.value) || 0;
                    const dc = Number(editForm.delivery_charge) || 0;
                    setEditForm((p) => ({ ...p, product_price: pp, total_amount: pp + dc }));
                  }}
                  className="w-full h-10 rounded-xl bg-black border border-white/15 px-3 text-xs text-white outline-none focus:border-[#ce112d]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-zinc-400 mb-1">Delivery (Tk)</label>
                <input
                  type="number"
                  min="0"
                  value={editForm.delivery_charge ?? 0}
                  onChange={(e) => {
                    const dc = Number(e.target.value) || 0;
                    const pp = Number(editForm.product_price) || 0;
                    setEditForm((p) => ({ ...p, delivery_charge: dc, total_amount: pp + dc }));
                  }}
                  className="w-full h-10 rounded-xl bg-black border border-white/15 px-3 text-xs text-white outline-none focus:border-[#ce112d]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-zinc-400 mb-1">Total (Tk)</label>
                <input
                  type="number"
                  min="0"
                  value={editForm.total_amount ?? 0}
                  onChange={(e) => setEditForm((p) => ({ ...p, total_amount: Number(e.target.value) || 0 }))}
                  className="w-full h-10 rounded-xl bg-black border border-white/15 px-3 text-xs text-white font-semibold outline-none focus:border-[#ce112d]"
                />
              </div>
            </div>

            {(order.is_gift === true || order.is_gift === 1 || order.is_gift === '1') && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1 border-t border-white/10">
                <div>
                  <label className="block text-[11px] font-medium text-zinc-400 mb-1">Recipient Name</label>
                  <input
                    type="text"
                    value={editForm.recipient_name ?? ''}
                    onChange={(e) => setEditForm((p) => ({ ...p, recipient_name: e.target.value }))}
                    className="w-full h-10 rounded-xl bg-black border border-white/15 px-3 text-xs text-white outline-none focus:border-[#ce112d]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-zinc-400 mb-1">Recipient Phone</label>
                  <input
                    type="text"
                    value={editForm.recipient_phone ?? ''}
                    onChange={(e) => setEditForm((p) => ({ ...p, recipient_phone: e.target.value }))}
                    className="w-full h-10 rounded-xl bg-black border border-white/15 px-3 text-xs text-white outline-none focus:border-[#ce112d]"
                  />
                </div>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditOpen(false)}
                className="h-10 px-4 rounded-xl text-xs font-semibold text-zinc-400 bg-white/5 hover:bg-white/10"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={editBusy}
                className="h-10 px-5 rounded-xl text-xs font-semibold bg-[#ce112d] hover:bg-[#b00e26] text-white disabled:opacity-60"
              >
                {editBusy ? 'Saving…' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>,
        document.body
      )}

      {isModal && (
        <div className="shrink-0 p-4 border-t border-white/10 bg-black/40 md:hidden">
          <button
            type="button"
            onClick={onClose}
            className="w-full h-11 rounded-lg bg-[#ce112d] text-white text-sm font-semibold"
          >
            Done
          </button>
        </div>
      )}
    </div>
  );
}
