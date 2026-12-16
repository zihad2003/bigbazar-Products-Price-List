import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Clock,
  MapPin,
  Package,
  Phone,
  RefreshCw,
  ShoppingBag,
  ShoppingCart,
  TrendingUp,
} from 'lucide-react';
import { API_URL, getToken } from '../../api/client';
import { getOptimizedUrl, mediaSizes } from '../../utils/media';
import { orderTotal } from '../../utils/orderMoney';
import { productImageForColor } from '../../utils/productImage';
import { orderItemNames } from './OrderDetailsPanel';

const STATUS_BADGE = {
  Pending: 'bg-yellow-500/15 text-yellow-400 border-yellow-500/25',
  Confirmed: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/25',
  Shipped: 'bg-blue-500/15 text-blue-400 border-blue-500/25',
  Delivered: 'bg-green-500/15 text-green-400 border-green-500/25',
  Canceled: 'bg-red-500/15 text-red-400 border-red-500/25',
  Cancelled: 'bg-red-500/15 text-red-400 border-red-500/25',
};

function dhakaDayKey(dateInput) {
  if (!dateInput) return '';
  try {
    const d = new Date(dateInput);
    if (Number.isNaN(d.getTime())) return '';
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Dhaka',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(d);
  } catch {
    return '';
  }
}

function timeAgo(ts) {
  if (!ts) return '';
  const diff = Date.now() - new Date(ts).getTime();
  if (!Number.isFinite(diff) || diff < 0) return '';
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

function orderLineColor(order) {
  const match = String(order?.product_name || '').match(/\((?:Color|রঙ):\s*([^)]*)\)/i);
  return match?.[1]?.trim() || order?.color || null;
}

function parseRowCart(row) {
  if (Array.isArray(row?.cart_json)) return row.cart_json;
  if (typeof row?.cart_json === 'string') {
    try {
      const parsed = JSON.parse(row.cart_json);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

/**
 * Admin Entry Overview:
 * Shows live today stats, Recent Orders cards, and Converted Orders cards at a glance.
 */
export default function AdminOverview({
  orders = [],
  products = [],
  onOpenOrder,
  onNavigateTab,
  onRefreshAll,
}) {
  const [shoppers, setShoppers] = useState({
    today: { carts: 0, checkouts: 0, orders: 0 },
    carts: [],
    checkouts: [],
    converted: [],
  });
  const [shopperLoading, setShopperLoading] = useState(true);

  const fetchShoppers = useCallback(async () => {
    const token = getToken();
    if (!token) {
      setShopperLoading(false);
      return;
    }
    try {
      const base = !API_URL || API_URL === '/' ? '' : String(API_URL).replace(/\/$/, '');
      const res = await fetch(`${base}/api/admin/shoppers`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return;
      const json = await res.json().catch(() => ({}));
      setShoppers({
        today: json.today || { carts: 0, checkouts: 0, orders: 0 },
        carts: Array.isArray(json.carts) ? json.carts : [],
        checkouts: Array.isArray(json.checkouts) ? json.checkouts : [],
        converted: Array.isArray(json.converted) ? json.converted : [],
      });
    } catch (_) {
      // keep existing state on transient errors
    } finally {
      setShopperLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchShoppers();
    const timer = setInterval(fetchShoppers, 30000);
    return () => clearInterval(timer);
  }, [fetchShoppers]);

  const activeOrders = useMemo(
    () => orders.filter((o) => o && o.status !== 'Deleted'),
    [orders]
  );

  const recentOrders = useMemo(() => activeOrders.slice(0, 10), [activeOrders]);

  const convertedRows = useMemo(
    () =>
      [...(shoppers.converted || [])].sort(
        (a, b) =>
          new Date(b.converted_at || b.updated_at || 0).getTime() -
          new Date(a.converted_at || a.updated_at || 0).getTime()
      ),
    [shoppers.converted]
  );

  const todayStats = useMemo(() => {
    const todayKey = dhakaDayKey(new Date());
    const todays = activeOrders.filter((o) => dhakaDayKey(o.created_at) === todayKey);
    const nonCanceledToday = todays.filter(
      (o) => o.status !== 'Canceled' && o.status !== 'Cancelled'
    );
    const todayRevenue = nonCanceledToday.reduce((sum, o) => sum + orderTotal(o), 0);
    const pendingCount = activeOrders.filter((o) => o.status === 'Pending').length;
    const shippedCount = activeOrders.filter((o) => o.status === 'Shipped').length;
    const activeCarts = (shoppers.carts?.length || 0) + (shoppers.checkouts?.length || 0);
    return {
      todayOrders: todays.length,
      todayRevenue,
      pendingCount,
      shippedCount,
      convertedCount: convertedRows.length,
      todayConverted: shoppers.today?.orders || 0,
      activeCarts,
    };
  }, [activeOrders, shoppers, convertedRows.length]);

  const findProductForOrder = (order) => {
    const names = orderItemNames(order?.product_name);
    const firstName = names[0] || '';
    const sku = String(order?.product_name || '').match(/\(SKU:\s*([^)]*)\)/i)?.[1]?.trim();
    return (
      products.find((p) => String(p.id) === String(order?.product_id)) ||
      products.find((p) => sku && (p.platform_id == sku || p.serial_no == sku)) ||
      products.find(
        (p) => p.name && firstName && String(p.name).trim().toLowerCase() === firstName.trim().toLowerCase()
      ) ||
      null
    );
  };

  return (
    <div className="space-y-6 pb-20">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-white tracking-tight">
            Live <span className="text-[#ce112d]">Overview</span>
          </h2>
          <p className="text-xs text-zinc-500 mt-0.5">
            Today&apos;s store pulse, recent orders &amp; converted checkouts
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            onRefreshAll?.();
            fetchShoppers();
          }}
          className="h-9 px-3 rounded-lg bg-[#121215] border border-white/10 text-xs font-semibold text-zinc-300 hover:text-white hover:border-[#ce112d]/40 inline-flex items-center gap-1.5 transition-colors"
        >
          <RefreshCw size={13} className={shopperLoading ? 'animate-spin' : ''} />
          Refresh
        </button>
      </div>

      {/* Live Summary KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <button
          type="button"
          onClick={() => onNavigateTab?.('orders')}
          className="text-left rounded-xl border border-white/10 bg-[#121215] border-t-2 border-t-[#ce112d] p-3.5 hover:border-[#ce112d]/40 transition-colors"
        >
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
              Today&apos;s Orders
            </span>
            <ShoppingBag size={14} className="text-[#ce112d]" />
          </div>
          <p className="text-xl font-bold text-white mt-1.5">{todayStats.todayOrders}</p>
          <p className="text-[11px] text-zinc-400 mt-0.5">
            Revenue: <span className="text-emerald-400 font-semibold">Tk{todayStats.todayRevenue.toLocaleString()}</span>
          </p>
        </button>

        <button
          type="button"
          onClick={() => onNavigateTab?.('pending-items')}
          className="text-left rounded-xl border border-white/10 bg-[#121215] border-t-2 border-t-yellow-500 p-3.5 hover:border-yellow-500/40 transition-colors"
        >
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
              Pending to Pack
            </span>
            <Clock size={14} className="text-yellow-500" />
          </div>
          <p className="text-xl font-bold text-white mt-1.5">{todayStats.pendingCount}</p>
          <p className="text-[11px] text-zinc-400 mt-0.5">
            Shipped: <span className="text-sky-400 font-semibold">{todayStats.shippedCount}</span>
          </p>
        </button>

        <button
          type="button"
          onClick={() => onNavigateTab?.('shoppers')}
          className="text-left rounded-xl border border-white/10 bg-[#121215] border-t-2 border-t-emerald-500 p-3.5 hover:border-emerald-500/40 transition-colors"
        >
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
              Converted Orders
            </span>
            <CheckCircle2 size={14} className="text-emerald-500" />
          </div>
          <p className="text-xl font-bold text-white mt-1.5">{todayStats.convertedCount}</p>
          <p className="text-[11px] text-zinc-400 mt-0.5">
            Today: <span className="text-emerald-400 font-semibold">{todayStats.todayConverted}</span> recovered
          </p>
        </button>

        <button
          type="button"
          onClick={() => onNavigateTab?.('shoppers')}
          className="text-left rounded-xl border border-white/10 bg-[#121215] border-t-2 border-t-sky-500 p-3.5 hover:border-sky-500/40 transition-colors"
        >
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
              Active Carts
            </span>
            <ShoppingCart size={14} className="text-sky-500" />
          </div>
          <p className="text-xl font-bold text-white mt-1.5">{todayStats.activeCarts}</p>
          <p className="text-[11px] text-zinc-400 mt-0.5">
            Checkouts: <span className="text-amber-400 font-semibold">{shoppers.checkouts?.length || 0}</span>
          </p>
        </button>
      </div>

      {/* Two Main Feeds: Recent Orders + Converted Orders */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
        {/* 1. Recent Orders Cards */}
        <section className="rounded-2xl border border-white/10 bg-[#121215]/70 overflow-hidden">
          <div className="px-4 py-3 border-b border-white/10 flex items-center justify-between gap-2 bg-white/[0.02]">
            <div className="flex items-center gap-2">
              <Package size={15} className="text-[#ce112d]" />
              <h3 className="text-sm font-semibold text-white">Recent Orders</h3>
              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-[#ce112d]/15 text-[#ce112d]">
                {activeOrders.length}
              </span>
            </div>
            <button
              type="button"
              onClick={() => onNavigateTab?.('orders')}
              className="text-[11px] font-semibold text-zinc-400 hover:text-white inline-flex items-center gap-1"
            >
              All Orders <ArrowRight size={12} />
            </button>
          </div>

          <div className="p-3 space-y-2.5 max-h-[560px] overflow-y-auto">
            {recentOrders.length === 0 ? (
              <div className="py-10 text-center text-zinc-500 text-xs">
                No orders yet.
              </div>
            ) : (
              recentOrders.map((order) => {
                const names = orderItemNames(order.product_name);
                const prod = findProductForOrder(order);
                const thumb = getOptimizedUrl(
                  productImageForColor(prod, orderLineColor(order)),
                  mediaSizes.thumbnail
                );
                const ref = String(order.id).slice(-6).toUpperCase();
                const total = orderTotal(order);

                return (
                  <button
                    key={order.id}
                    type="button"
                    onClick={() => onOpenOrder?.(order)}
                    className="w-full text-left rounded-xl border border-white/10 bg-black/35 hover:border-[#ce112d]/45 p-3 transition-colors flex gap-3 items-start"
                  >
                    <div className="w-12 h-14 rounded-lg overflow-hidden border border-white/10 bg-zinc-900 shrink-0 flex items-center justify-center">
                      {thumb ? (
                        <img src={thumb} alt="" className="w-full h-full object-cover object-top" />
                      ) : (
                        <ShoppingBag size={16} className="text-zinc-600" />
                      )}
                    </div>

                    <div className="flex-1 min-w-0 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-bold text-[#ce112d]">
                          #{ref} · <span className="text-zinc-500 font-normal">{timeAgo(order.created_at)}</span>
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded text-[9px] font-semibold uppercase border ${
                            STATUS_BADGE[order.status] || 'bg-white/5 text-zinc-400 border-white/10'
                          }`}
                        >
                          {order.status || 'Pending'}
                        </span>
                      </div>

                      <p className="text-xs font-semibold text-white truncate">
                        {names[0] || order.product_name || 'Order'}
                        {names.length > 1 ? ` +${names.length - 1}` : ''}
                      </p>

                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400">
                        <span className="truncate">
                          {order.customer_name || 'Guest'} · {order.customer_phone || '—'}
                        </span>
                        <span className="font-bold text-white shrink-0">
                          Tk{total.toLocaleString()}
                        </span>
                      </div>

                      {order.delivery_area && (
                        <p className="text-[10px] text-zinc-500 inline-flex items-center gap-1 uppercase">
                          <MapPin size={10} /> {order.delivery_area}
                        </p>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </section>

        {/* 2. Converted Orders Cards */}
        <section className="rounded-2xl border border-white/10 bg-[#121215]/70 overflow-hidden">
          <div className="px-4 py-3 border-b border-white/10 flex items-center justify-between gap-2 bg-white/[0.02]">
            <div className="flex items-center gap-2">
              <TrendingUp size={15} className="text-emerald-400" />
              <h3 className="text-sm font-semibold text-white">Converted Orders</h3>
              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300">
                {convertedRows.length}
              </span>
            </div>
            <button
              type="button"
              onClick={() => onNavigateTab?.('shoppers')}
              className="text-[11px] font-semibold text-zinc-400 hover:text-white inline-flex items-center gap-1"
            >
              Carts &amp; Checkouts <ArrowRight size={12} />
            </button>
          </div>

          <div className="p-3 space-y-2.5 max-h-[560px] overflow-y-auto">
            {shopperLoading && convertedRows.length === 0 ? (
              <div className="py-10 text-center text-zinc-500 text-xs">
                Loading converted orders…
              </div>
            ) : convertedRows.length === 0 ? (
              <div className="py-10 text-center text-zinc-500 text-xs">
                No converted cart/checkout orders yet.
              </div>
            ) : (
              convertedRows.slice(0, 10).map((row) => {
                const items = parseRowCart(row);
                const matchedOrder = row.order_id
                  ? activeOrders.find((o) => String(o.id) === String(row.order_id))
                  : null;
                const firstItem = items[0] || {};
                const thumbSrc = firstItem.image
                  ? getOptimizedUrl(firstItem.image, mediaSizes.thumbnail)
                  : '';
                const shortOrder = row.order_id
                  ? String(row.order_id).slice(-6).toUpperCase()
                  : '';

                return (
                  <div
                    key={row.browser_id || row.order_id}
                    className="rounded-xl border border-emerald-500/20 bg-black/35 p-3 space-y-2.5"
                  >
                    <div className="flex items-start gap-3">
                      <div className="w-11 h-12 rounded-lg overflow-hidden border border-white/10 bg-zinc-900 shrink-0 flex items-center justify-center">
                        {thumbSrc ? (
                          <img src={thumbSrc} alt="" className="w-full h-full object-cover object-top" />
                        ) : (
                          <CheckCircle2 size={15} className="text-emerald-400" />
                        )}
                      </div>

                      <div className="flex-1 min-w-0 space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/25">
                            <CheckCircle2 size={10} />
                            Converted{shortOrder ? ` · #${shortOrder}` : ''}
                          </span>
                          <span className="text-[10px] text-zinc-500">
                            {timeAgo(row.converted_at || row.updated_at)}
                          </span>
                        </div>

                        <p className="text-xs font-semibold text-white truncate">
                          {row.name || matchedOrder?.customer_name || 'Customer'}
                        </p>

                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-400">
                          {row.phone && (
                            <span className="inline-flex items-center gap-1">
                              <Phone size={10} /> {row.phone}
                            </span>
                          )}
                          {items.length > 0 && (
                            <span className="truncate text-zinc-500">
                              · {items[0]?.name || 'Item'}
                              {items.length > 1 ? ` +${items.length - 1}` : ''}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-1 border-t border-white/5">
                      <span className="text-[11px] text-zinc-400">
                        {matchedOrder ? (
                          <>
                            Total:{' '}
                            <strong className="text-white">
                              Tk{orderTotal(matchedOrder).toLocaleString()}
                            </strong>
                            {' · '}
                            <span className="text-emerald-400">{matchedOrder.status}</span>
                          </>
                        ) : (
                          'Order placed from shopper session'
                        )}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          matchedOrder
                            ? onOpenOrder?.(matchedOrder)
                            : onNavigateTab?.('shoppers')
                        }
                        className="h-7 px-2.5 rounded-md bg-emerald-500/15 hover:bg-emerald-600 text-emerald-300 hover:text-white border border-emerald-500/30 text-[10px] font-semibold transition-colors"
                      >
                        {matchedOrder ? 'Open Order' : 'View Details'}
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
