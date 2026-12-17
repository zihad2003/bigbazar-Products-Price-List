import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { getDb } from './db.js';
import { jwtSign, jwtVerify } from './jwt-workers.js';
import bcrypt from 'bcryptjs';
import { FAQ_KB, DELIVERY_AREAS, normalizeQuery, matchFAQ, detectLanguage } from './assistant-kb.js';
import {
  isDirectOrderIntent,
  extractOrderQuantity,
  extractOrderKeywords,
  mapProductRow,
  detectCategoryMatch,
  hasProductCatalogSearchIntent,
  resolveFaqReply,
  getCatalogReplyText,
  getSmartFallbackReply,
  buildProductSearch,
  defaultQuickReplies,
  isOwnOrderStatusQuestion,
  formatCustomerOrderReply
} from './assistant-query.js';
import { getVapidConfig, sendWebPushBatch } from './webPush.js';
import { generateProductCopy } from './product-copy.js';
import { analyzeProductImages, productAssistEnabled } from './product-assist.js';
import {
  getSteadfastConfig,
  normalizeBdPhone,
  steadfastCreateOrder,
  steadfastStatusByInvoice,
  steadfastStatusByTracking,
  steadfastStatusByCid,
  steadfastGetBalance,
  steadfastFraudCheck,
  steadfastList,
  steadfastPayments,
  steadfastPayment,
  steadfastReturnRequests,
  steadfastCreateReturn,
  steadfastPoliceStations,
  steadfastCreatePickup,
  steadfastTrackingByInvoice,
  steadfastReturnStatusByCid,
} from './steadfast.js';
import { resolveBdPlace, withBdPlace, orderPlace } from './bd-places.js';

async function ensureOrderSteadfastColumns(conn) {
  for (const sql of [
    'ALTER TABLE orders ADD COLUMN tracking_code VARCHAR(64) NULL',
    'ALTER TABLE orders ADD COLUMN steadfast_consignment_id VARCHAR(64) NULL',
    'ALTER TABLE orders ADD COLUMN steadfast_status VARCHAR(64) NULL',
  ]) {
    try {
      await conn.execute(sql);
    } catch (err) {
      const msg = String(err?.message || '');
      if (!/duplicate column|already exists/i.test(msg)) {
        /* ignore */
      }
    }
  }
}

let orderPaymentColumnsReady = false;
async function ensureOrderPaymentColumns(conn) {
  if (orderPaymentColumnsReady) return;
  try {
    await conn.execute('ALTER TABLE orders ADD COLUMN advance_paid_amount DECIMAL(10,2) NULL');
  } catch (_) {
    /* column already exists */
  }
  orderPaymentColumnsReady = true;
}

let orderGiftColumnsReady = false;
async function ensureOrderGiftColumns(conn) {
  if (orderGiftColumnsReady) return;
  for (const sql of [
    'ALTER TABLE orders ADD COLUMN is_gift TINYINT(1) NOT NULL DEFAULT 0',
    'ALTER TABLE orders ADD COLUMN recipient_name VARCHAR(255) NULL',
    'ALTER TABLE orders ADD COLUMN recipient_phone VARCHAR(20) NULL',
  ]) {
    try {
      await conn.execute(sql);
    } catch (err) {
      const msg = String(err?.message || '');
      if (!/duplicate column|already exists/i.test(msg)) {
        /* ignore missing-permission / other transient */
      }
    }
  }
  orderGiftColumnsReady = true;
}

let orderCustomerEmailReady = false;
async function ensureOrderCustomerEmailColumn(conn) {
  if (orderCustomerEmailReady) return;
  try {
    await conn.execute('ALTER TABLE orders ADD COLUMN customer_email VARCHAR(255) NULL');
  } catch (_) {
    /* column already exists */
  }
  orderCustomerEmailReady = true;
}

let orderAdvanceRefundReady = false;
async function ensureOrderAdvanceRefundColumns(conn) {
  if (orderAdvanceRefundReady) return;
  for (const sql of [
    'ALTER TABLE orders ADD COLUMN advance_refunded TINYINT(1) NOT NULL DEFAULT 0',
    'ALTER TABLE orders ADD COLUMN advance_refunded_at DATETIME NULL',
    'ALTER TABLE orders ADD COLUMN advance_refund_note VARCHAR(500) NULL',
  ]) {
    try {
      await conn.execute(sql);
    } catch (err) {
      const msg = String(err?.message || '');
      if (!/duplicate column|already exists/i.test(msg)) {
        /* ignore missing-permission / other transient */
      }
    }
  }
  orderAdvanceRefundReady = true;
}

let orderContactedReady = false;
async function ensureOrderContactedColumns(conn) {
  if (orderContactedReady) return;
  for (const sql of [
    'ALTER TABLE orders ADD COLUMN contacted_at DATETIME NULL',
    'ALTER TABLE orders ADD COLUMN contacted_by VARCHAR(255) NULL',
  ]) {
    try {
      await conn.execute(sql);
    } catch (err) {
      const msg = String(err?.message || '');
      if (!/duplicate column|already exists/i.test(msg)) {
        /* ignore missing-permission / other transient */
      }
    }
  }
  orderContactedReady = true;
}

let orderStockRestoredReady = false;
async function ensureOrderStockRestoredColumn(conn) {
  if (orderStockRestoredReady) return;
  try {
    await conn.execute('ALTER TABLE orders ADD COLUMN stock_restored TINYINT(1) NOT NULL DEFAULT 0');
  } catch (_) {
    /* column already exists */
  }
  orderStockRestoredReady = true;
}

function orderStockWasRestored(order) {
  return order?.stock_restored === 1
    || order?.stock_restored === true
    || order?.stock_restored === '1';
}

/** True when cancel/delete path already returned stock (flag, or legacy status). */
function orderStockAlreadyReturned(order) {
  if (!order) return false;
  return orderStockWasRestored(order)
    || isCancelOrderStatus(order.status)
    || order.status === 'Deleted';
}

function adminActorLabel(c) {
  const user = c.get('user') || {};
  return String(user.email || user.id || 'admin').trim().slice(0, 255) || 'admin';
}

function mysqlDateTime(value = new Date()) {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return new Date().toISOString().slice(0, 19).replace('T', ' ');
  return d.toISOString().slice(0, 19).replace('T', ' ');
}

/** Same "Near {area}" label carts use — only when customer IP is real (not edge/proxy). */
function visitorNearArea(env, ip, geoRaw, remoteHint = '') {
  if (!customerIpOrEmpty(env, ip, remoteHint)) return '';
  const parsed = withBdPlace(parseIpGeo(geoRaw));
  if (!parsed) return '';
  if (parsed.upazila && parsed.district) return `${parsed.upazila}, ${parsed.district}`;
  return parsed.district || parsed.city || parsed.region || parsed.country || '';
}

function withAdminOrderExtras(env, row) {
  if (!row) return row;
  return {
    ...row,
    area: visitorNearArea(env, row.customer_ip, row.ip_geo),
  };
}

function orderHadAdvanceHeld(order) {
  if (!order) return false;
  if (order.advance_refunded === true || order.advance_refunded === 1 || order.advance_refunded === '1') return false;
  if (order.payment_status === 'Advance Refunded') return false;
  return Boolean(order.is_advance_paid)
    || order.payment_status === 'Advance Paid'
    || order.payment_status === 'Fully Paid'
    || (Number(order.advance_paid_amount) > 0);
}

function isCancelOrderStatus(s) {
  return s === 'Cancelled' || s === 'Canceled';
}

function isGiftOrderPayload(o) {
  return o?.is_gift === true || o?.is_gift === 1 || o?.is_gift === '1';
}

function giftRecipientFromOrder(order) {
  const gift = order?.is_gift === true || order?.is_gift === 1 || order?.is_gift === '1';
  if (!gift) {
    return {
      name: String(order?.customer_name || 'Customer').trim().slice(0, 100),
      phone: normalizeBdPhone(order?.customer_phone),
    };
  }
  const name = String(order?.recipient_name || order?.customer_name || 'Customer').trim().slice(0, 100);
  const phone = normalizeBdPhone(order?.recipient_phone || order?.customer_phone);
  return { name, phone };
}

let orderRiskColumnsReady = false;
async function ensureOrderRiskColumns(conn) {
  if (orderRiskColumnsReady) return;
  for (const sql of [
    'ALTER TABLE orders ADD COLUMN customer_ip VARCHAR(64) NULL',
    'ALTER TABLE orders ADD COLUMN user_agent VARCHAR(255) NULL',
    'ALTER TABLE orders ADD COLUMN ip_geo TEXT NULL',
  ]) {
    try {
      await conn.execute(sql);
    } catch (_) {
      /* column already exists */
    }
  }
  orderRiskColumnsReady = true;
}

let orderTrackCodeReady = false;
async function ensureOrderTrackCodeColumn(conn) {
  if (orderTrackCodeReady) return;
  try {
    await conn.execute('ALTER TABLE orders ADD COLUMN track_code CHAR(6) NULL');
  } catch (_) {
    /* column already exists */
  }
  try {
    await conn.execute('ALTER TABLE orders ADD INDEX idx_orders_track_code (track_code)');
  } catch (_) {
    /* index already exists */
  }
  orderTrackCodeReady = true;
}

function randomTrackCode() {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return String(buf[0] % 1000000).padStart(6, '0');
}

async function mintTrackCode(conn, phone) {
  const tail = String(normalizeBdPhone(phone) || '').replace(/\D/g, '').slice(-10);
  for (let attempt = 0; attempt < 8; attempt++) {
    const code = randomTrackCode();
    if (tail.length < 10) return code;
    try {
      const rows = await conn.execute(
        `SELECT id FROM orders WHERE track_code = ? AND RIGHT(REPLACE(REPLACE(REPLACE(IFNULL(customer_phone,''), ' ', ''), '-', ''), '+', ''), 10) = ? LIMIT 1`,
        [code, tail]
      );
      if (!rows || rows.length === 0) return code;
    } catch (_) {
      return code;
    }
  }
  return randomTrackCode();
}

function toAsciiDigits(raw) {
  const map = { '০': '0', '১': '1', '২': '2', '৩': '3', '৪': '4', '৫': '5', '৬': '6', '৭': '7', '৮': '8', '৯': '9' };
  return String(raw || '').replace(/[০-৯]/g, (d) => map[d]);
}

function phoneTail(raw) {
  return String(normalizeBdPhone(toAsciiDigits(raw)) || '').replace(/\D/g, '').slice(-10);
}

function isStoredOrderId(value) {
  const v = String(value || '').trim();
  if (v.length < 8 || v.length > 80) return false;
  if (/^\d+$/.test(v)) return false;
  return true;
}

function publicOrderRow(row, full) {
  const slim = {
    id: row.id,
    track_code: row.track_code || null,
    status: row.status,
    product_id: row.product_id || null,
    product_name: row.product_name,
    total_amount: row.total_amount,
    created_at: row.created_at,
  };
  if (!full) return slim;
  return {
    ...slim,
    customer_name: row.customer_name,
    customer_phone: row.customer_phone,
    customer_address: row.customer_address,
    product_price: row.product_price,
    delivery_charge: row.delivery_charge,
    last_four_digits: row.last_four_digits,
    payment_status: row.payment_status,
    is_advance_paid: row.is_advance_paid,
    is_exclusive_order: row.is_exclusive_order,
    delivery_area: row.delivery_area,
    is_gift: row.is_gift === true || row.is_gift === 1 || row.is_gift === '1' ? 1 : 0,
    recipient_name: row.recipient_name || null,
    recipient_phone: row.recipient_phone || null,
  };
}

function normalizeIp(value) {
  return String(value || '').trim().replace(/^::ffff:/i, '');
}

function socketRemoteIp(c) {
  return normalizeIp(
    c.env?.incoming?.socket?.remoteAddress ||
      c.req?.raw?.socket?.remoteAddress ||
      c.req?.raw?.connection?.remoteAddress ||
      ''
  );
}

/** Known Hostinger edge hop previously mis-attributed as every shopper's IP. */
const DEFAULT_IGNORE_IPS = ['5.90.143.78'];

/** Comma-separated edge/proxy IPs that must never be shown as customer IPs (IGNORE_IPS=...). */
function ignoredIpSet(env) {
  const raw = env?.IGNORE_IPS || (typeof process !== 'undefined' && process.env?.IGNORE_IPS) || '';
  const fromEnv = String(raw)
    .split(',')
    .map((part) => normalizeIp(part))
    .filter(Boolean);
  return new Set([...DEFAULT_IGNORE_IPS, ...fromEnv]);
}

function isIgnoredCustomerIp(env, ip, remoteHint = '') {
  const value = normalizeIp(ip);
  if (!value || isPrivateIp(value)) return true;
  if (ignoredIpSet(env).has(value)) return true;
  // Socket peer on Hostinger/Cloudflare is the reverse proxy, not the shopper.
  const remote = normalizeIp(remoteHint);
  if (remote && value === remote) return true;
  return false;
}

/** IP suitable for admin display / DB customer_ip — empty when only edge/proxy noise. */
function customerIpOrEmpty(env, ip, remoteHint = '') {
  const value = normalizeIp(ip);
  if (!value || isIgnoredCustomerIp(env, value, remoteHint)) return '';
  return value;
}

/**
 * Shopper/order visitor IP. Prefer headers the trusted edge sets for the
 * original client — never Hostinger/Cloudflare socket remoteAddress (that is
 * the proxy hop, e.g. 5.90.x, and was cluttering admin carts/orders).
 */
function getClientIp(c) {
  const cf = normalizeIp(c.req.header('CF-Connecting-IP'));
  if (cf && !isPrivateIp(cf)) return cf;

  const trueClient = normalizeIp(c.req.header('True-Client-IP'));
  if (trueClient && !isPrivateIp(trueClient)) return trueClient;

  const realIp = normalizeIp(c.req.header('X-Real-IP'));
  if (realIp && !isPrivateIp(realIp)) return realIp;

  // Proxies append; leftmost public hop is the original client.
  const xff = String(c.req.header('X-Forwarded-For') || '')
    .split(',')
    .map((part) => normalizeIp(part))
    .filter(Boolean);
  for (let i = 0; i < xff.length; i += 1) {
    if (!isPrivateIp(xff[i])) return xff[i];
  }

  // No usable client header — do not fall back to socket remote (edge IP).
  return '';
}

/**
 * Rate-limit identity: prefer real client header (CF / True-Client / X-Real-IP / XFF)
 * and ignore Hostinger/Cloudflare reverse-proxy peer IPs (e.g. 5.90.143.78) so
 * all shoppers on the site do not share a single proxy rate-limit bucket.
 */
function getRateLimitIp(c) {
  const remote = socketRemoteIp(c);
  const clientIp = customerIpOrEmpty(c.env, getClientIp(c), remote);
  if (clientIp) return clientIp;

  const cf = normalizeIp(c.req.header('CF-Connecting-IP'));
  if (cf && !isIgnoredCustomerIp(c.env, cf, remote)) return cf;

  const xff = String(c.req.header('X-Forwarded-For') || '')
    .split(',')
    .map((part) => normalizeIp(part))
    .filter(Boolean);
  for (let i = 0; i < xff.length; i += 1) {
    if (!isIgnoredCustomerIp(c.env, xff[i], remote)) return xff[i];
  }

  const realIp = normalizeIp(c.req.header('X-Real-IP') || c.req.header('True-Client-IP'));
  if (realIp && !isIgnoredCustomerIp(c.env, realIp, remote)) return realIp;
  if (remote) return remote;
  if (xff.length) return xff[0];
  return '127.0.0.1';
}

function isPrivateIp(ip) {
  return !ip || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|fc|fd|fe80)/i.test(ip);
}

const HOSTING_ORG_PATTERN =
  /amazon|aws|google cloud|google llc|microsoft|azure|digitalocean|linode|akamai|ovh|hetzner|vultr|contabo|oracle|alibaba|tencent|cloudflare|hostinger|hcdn|m247|datacamp|vpn|proxy|data ?center/i;

/** Approximate IP location via ipinfo.io (optional IPINFO_TOKEN raises the free limit). */
async function lookupIpGeo(env, ip) {
  if (isPrivateIp(ip)) return null;
  const token = env?.IPINFO_TOKEN || (typeof process !== 'undefined' && process.env?.IPINFO_TOKEN) || '';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const url = `https://ipinfo.io/${encodeURIComponent(ip)}/json${token ? `?token=${encodeURIComponent(token)}` : ''}`;
    const res = await fetch(url, { signal: controller.signal, headers: { Accept: 'application/json' } });
    if (!res.ok) return null;
    const d = await res.json();
    if (d.bogon) return null;
    const org = String(d.org || '').replace(/^AS\d+\s*/, '');
    const place = resolveBdPlace(d.city, d.region);
    return {
      city: d.city || null,
      region: d.region || null,
      country: d.country || null,
      org: org || null,
      hosting: HOSTING_ORG_PATTERN.test(org),
      district: place.district,
      upazila: place.upazila,
    };
  } catch (_) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function parseIpGeo(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  try { return JSON.parse(raw); } catch (_) { return null; }
}

function streetAddress(raw) {
  const full = String(raw || '').trim();
  const street = full.split('|')[0].trim();
  return street || full;
}

function isAddressWord(word) {
  return /^(house|holding|road|rd|lane|vill|village|para|bazar|bazaar|ward|block|flat|floor|plot|sector|area|thana|upazila|post|office|বাড়ি|বাড়ি|রোড|লেন|পাড়া|পাড়া|বাজার|ওয়ার্ড|হোল্ডিং|গ্রাম|মহল্লা|সদর|উপজেলা)$/i.test(String(word || ''));
}

function isHouseNumber(word) {
  return /^[0-9০-৯]+([/-][0-9০-৯A-Za-z]+)?$/.test(word) || /^[0-9০-৯]+[a-zA-Z]$/.test(word);
}

/** Junk token like "R3uutr" or "asdfgh". House numbers and road names are not junk. */
function junkToken(raw) {
  const original = String(raw || '');
  const letters = original.replace(/[^A-Za-z\u0980-\u09FF]/g, '');
  if (letters.length < 4) return false;
  const mixed = /[A-Za-z][0-9]|[0-9][A-Za-z]/.test(original);
  if (mixed && letters.length <= 12) return true;
  if (/(.)\1{3,}/i.test(letters)) return true;
  if (/^(asdfghjkl|qwertyuiop|zxcvbnm)+$/i.test(letters)) return true;
  const vowels = (letters.match(/[aeiouAEIOU\u0985-\u0994\u09BE-\u09CC]/g) || []).length;
  if (/^[A-Za-z]+$/.test(letters) && letters.length >= 6 && vowels === 0) return true;
  return false;
}

function looksGibberish(text) {
  const t = String(text || '').trim();
  if (!t) return true;
  const words = t.split(/[\s,.\-/#]+/).filter(Boolean);
  const content = words.filter((w) => !isAddressWord(w) && !isHouseNumber(w));
  if (!content.length) return t.replace(/[^A-Za-z\u0980-\u09FF]/g, '').length < 3;
  return content.some(junkToken);
}

function applyCourierHistory(score, reasons, positives, courier, history) {
  if (!courier?.configured || courier.error) return { score, proven: history.delivered > 0 };
  const delivered = courier.delivered || 0;
  const cancelled = courier.cancelled || 0;
  const finished = delivered + cancelled;
  const rate = courier.successRate;
  const proven = history.delivered > 0 || (delivered >= 2 && rate != null && rate >= 75);
  if ((courier.fraudReports || 0) > 0) {
    score += 40;
    reasons.push(`Steadfast has ${courier.fraudReports} fraud report${courier.fraudReports > 1 ? 's' : ''} on this phone`);
  }
  if (finished >= 2 && rate != null && rate < 50) {
    score += 45;
    reasons.push(`Steadfast success is only ${rate}% (${delivered} delivered, ${cancelled} canceled)`);
  } else if (cancelled >= 3 && delivered === 0) {
    score += 45;
    reasons.push(`Steadfast: ${cancelled} canceled and none delivered`);
  } else if (delivered >= 2 && rate != null && rate >= 75) {
    score -= 40;
    positives.push(`Steadfast: ${delivered} delivered, ${rate}% success`);
  } else if (delivered >= 1 && rate != null && rate >= 60) {
    score -= 20;
    positives.push(`Steadfast: ${delivered} delivered, ${rate}% success`);
  } else if ((courier.total || 0) === 0 && history.delivered === 0) {
    reasons.push('No earlier Steadfast delivery for this phone');
  }
  return { score, proven };
}

/**
 * Score how likely an order is fake using form details, IP, device and phone history.
 * Never call a new unverified order "real" just because nothing matched.
 */
async function computeOrderRisk(conn, order) {
  const reasons = [];
  const positives = [];
  let score = 0;

  const phone = normalizeBdPhone(order.customer_phone);
  const phoneValid = /^01[3-9]\d{8}$/.test(phone);
  if (!phoneValid) {
    score += 50;
    reasons.push('Phone number is not a valid Bangladesh mobile number');
  }

  const name = String(order.customer_name || '').trim();
  const nameLetters = name.replace(/[^A-Za-z\u0980-\u09FF\s]/g, '').trim();
  if (nameLetters.length < 4) {
    score += 25;
    reasons.push('Name is too short or missing');
  }
  if (/\d/.test(name) || /[:;@#$%^*_=+{}[\]|\\<>]/.test(name)) {
    score += 25;
    reasons.push('Name contains numbers or unusual symbols');
  }
  if (looksGibberish(name.replace(/^(md|mst|mrs|mr|miss)\.?\s*/i, ''))) {
    score += 20;
    reasons.push('Name looks typed at random');
  }

  const street = streetAddress(order.customer_address);
  const streetWords = street.split(/[\s,]+/).filter((w) => w.length > 1);
  if (street.length < 8 || streetWords.length < 2) {
    reasons.push('Address is short. Ask for the road or area before shipping');
  }
  if (looksGibberish(street)) {
    score += 40;
    reasons.push('Address looks fake or randomly typed');
  }

  const history = { total: 0, delivered: 0, canceled: 0, last24h: 0 };
  if (phoneValid) {
    const last10 = phone.slice(-10);
    const rows = await conn.execute(
      `SELECT status, created_at FROM orders
       WHERE id <> ? AND RIGHT(REPLACE(REPLACE(REPLACE(customer_phone, ' ', ''), '-', ''), '+', ''), 10) = ?`,
      [order.id, last10]
    );
    const now = Date.now();
    for (const r of rows || []) {
      history.total += 1;
      const st = String(r.status || '').toLowerCase();
      if (st === 'delivered') history.delivered += 1;
      if (st === 'canceled' || st === 'cancelled') history.canceled += 1;
      if (now - new Date(r.created_at).getTime() < 86400000) history.last24h += 1;
    }
    if (history.delivered > 0) {
      score -= 25;
      positives.push(`Phone has ${history.delivered} delivered order${history.delivered > 1 ? 's' : ''} before`);
    }
    if (history.canceled > 0) {
      score += history.delivered === 0 ? 40 : 18;
      reasons.push(`Phone has ${history.canceled} canceled order${history.canceled > 1 ? 's' : ''} before`);
    }
    if (history.last24h >= 2) {
      score += 25;
      reasons.push(`${history.last24h} other orders from this phone in the last 24 hours`);
    }
    if (history.total === 0) {
      reasons.push('First order from this phone');
    }
  }

  const hasIp = Boolean(order.customer_ip && !isPrivateIp(order.customer_ip));
  let ipOrders24h = 0;
  let ipPhones7d = 0;
  if (hasIp) {
    const ipRows = await conn.execute(
      `SELECT customer_phone, created_at FROM orders
       WHERE id <> ? AND customer_ip = ? AND created_at >= (NOW() - INTERVAL 7 DAY)`,
      [order.id, order.customer_ip]
    );
    const phones = new Set();
    const now = Date.now();
    for (const r of ipRows || []) {
      phones.add(normalizeBdPhone(r.customer_phone));
      if (now - new Date(r.created_at).getTime() < 86400000) ipOrders24h += 1;
    }
    phones.delete(phone);
    ipPhones7d = phones.size;
  } else {
    reasons.push('No IP or device was recorded');
  }

  const geo = withBdPlace(parseIpGeo(order.ip_geo));
  const country = String(geo?.country || '').toUpperCase();
  const inBd = country === 'BD' || country === 'BANGLADESH';
  const trustIp = hasIp && inBd && !geo?.hosting;
  if (trustIp && ipOrders24h >= 3) {
    score += 25;
    reasons.push(`${ipOrders24h} other orders from the same IP in the last 24 hours`);
  }
  if (trustIp && ipPhones7d >= 2) {
    score += 30;
    reasons.push(`Same IP used ${ipPhones7d} different phone numbers this week`);
  }
  if (geo?.country && !inBd && !geo.hosting) {
    score += 20;
    reasons.push(`IP location is outside Bangladesh (${geo.country})`);
  }
  if (geo?.hosting) {
    reasons.push(`IP is a network or CDN (${geo.org}), not proof the customer is abroad`);
  }
  if (inBd && !geo?.hosting) positives.push(`Bangladesh network (${geo.org || 'local ISP'})`);

  const claimed = orderPlace(order.customer_address);
  if (trustIp && geo?.district && claimed.district) {
    const sameDistrict = geo.district === claimed.district;
    const sameUpazila = geo.upazila && claimed.upazila && geo.upazila === claimed.upazila;
    if (sameUpazila) {
      positives.push(`IP upazila matches the order (${geo.upazila}, ${geo.district})`);
    } else if (sameDistrict && geo.upazila && claimed.upazila) {
      reasons.push(`IP upazila is ${geo.upazila}, order says ${claimed.upazila}`);
    } else if (sameDistrict) {
      positives.push(`IP district matches the order (${geo.district})`);
    } else {
      score += 15;
      reasons.push(`IP district is ${geo.district}, order says ${claimed.district}`);
    }
  }

  const courierResult = applyCourierHistory(score, reasons, positives, order.courier, history);
  score = courierResult.score;
  score = Math.max(0, score);

  const hardFake = reasons.some((r) =>
    /not a valid Bangladesh|fraud report|success is only|none delivered|randomly typed|looks fake/.test(r)
  );
  if (courierResult.proven && !hardFake) score = Math.min(score, 15);

  const level = hardFake || score >= 50 ? 'high' : courierResult.proven ? 'low' : 'medium';
  return { level, score, reasons, positives, history, ipOrders24h, ipPhones7d, hasIp };
}

/** Permanent image store in MySQL — survives Hostinger redeploys (unlike dist/ disk). */
async function ensureMediaAssetsTable(conn) {
  await conn.execute(`
    CREATE TABLE IF NOT EXISTS media_assets (
      id VARCHAR(64) PRIMARY KEY,
      mime_type VARCHAR(100) NOT NULL DEFAULT 'image/jpeg',
      data LONGBLOB NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
}

async function saveMediaAsset(conn, id, mimeType, buffer) {
  await ensureMediaAssetsTable(conn);
  await conn.execute(
    `INSERT INTO media_assets (id, mime_type, data) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE mime_type = VALUES(mime_type), data = VALUES(data)`,
    [id, mimeType || 'image/jpeg', buffer]
  );
}

async function loadMediaAsset(conn, id) {
  await ensureMediaAssetsTable(conn);
  const rows = await conn.execute(
    'SELECT mime_type, data FROM media_assets WHERE id = ? LIMIT 1',
    [id]
  );
  const row = Array.isArray(rows) ? rows[0] : rows?.rows?.[0];
  if (!row?.data) return null;
  let bytes = row.data;
  if (bytes && typeof bytes === 'object' && bytes.type === 'Buffer' && Array.isArray(bytes.data)) {
    bytes = Buffer.from(bytes.data);
  } else if (!(bytes instanceof Uint8Array) && typeof Buffer !== 'undefined') {
    bytes = Buffer.from(bytes);
  }
  return { mimeType: row.mime_type || 'image/jpeg', data: bytes };
}

function orderCodAmount(order) {
  const total =
    typeof order.total_amount === 'string'
      ? Number(String(order.total_amount).replace(/[^0-9.]/g, ''))
      : Number(order.total_amount) || 0;
  if (order.payment_status === 'Fully Paid') return 0;
  const confirmed =
    Boolean(order.is_advance_paid) ||
    order.payment_status === 'Advance Paid' ||
    order.payment_status === 'Fully Paid';
  if (!confirmed) return Math.max(0, total);
  const stored = order.advance_paid_amount;
  let advance;
  if (stored !== null && stored !== undefined && stored !== '' && Number.isFinite(Number(stored))) {
    advance = Math.max(0, Number(stored));
  } else {
    const charge = parseFloat(order.delivery_charge) || 0;
    advance = charge;
    if (order.is_exclusive_order) advance = 500;
    else if (order.delivery_area === 'mirsarai' && charge === 0) advance = 100;
  }
  return Math.max(0, total - advance);
}

/** Drop the cart dump that checkout used to append after the customer's own words. */
function customerNoteText(raw) {
  const text = String(raw || '').replace(/\s*\|\s*Cart Items:[\s\S]*$/i, '').trim();
  if (!text || /^cart items:/i.test(text)) return '';
  return text;
}

function orderInvoiceId(order) {
  const raw = String(order.id || '').replace(/[^a-zA-Z0-9_-]/g, '');
  if (raw.length >= 4) return raw.slice(0, 40);
  return `BB-${Date.now()}`;
}

async function sha256Hex(text) {
  const data = new TextEncoder().encode(String(text));
  const hash = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Simple in-memory store for rate limiting (at Edge level per isolate)
const rateLimitStore = new Map();
let lastCleanup = Date.now();

const checkRateLimit = (ip, endpoint, limit, windowMs) => {
  const now = Date.now();
  if (now - lastCleanup > 300000) {
    for (const [k, v] of rateLimitStore.entries()) {
      if (now > v.resetTime) rateLimitStore.delete(k);
    }
    lastCleanup = now;
  }

  const key = `${ip}:${endpoint}`;
  const record = rateLimitStore.get(key);

  if (!record) {
    rateLimitStore.set(key, { count: 1, resetTime: now + windowMs });
    return true;
  }

  if (now > record.resetTime) {
    rateLimitStore.set(key, { count: 1, resetTime: now + windowMs });
    return true;
  }

  if (record.count >= limit) {
    return false;
  }

  record.count += 1;
  return true;
};

// ── Part 4: Cloudflare KV Cache & Rate-Limit Helpers ──
// Hostinger has no KV binding, so catalog reads fall back to this process
// cache. 45 seconds is enough to absorb a traffic burst. Checkout lookups
// (?id= / ?ids=) and account data are never stored here.
const MEM_CACHE_TTL_MS = 45_000;
const MEM_CACHE_MAX = 200;
const memCache = new Map();

function memCacheAllowed(key) {
  if (typeof key !== 'string') return false;
  if (/^cache:[^:]+:settings$/.test(key)) return true;
  if (/^cache:[^:]+:subcounts:/.test(key)) return true;
  if (/^cache:[^:]+:product:/.test(key)) return true;
  if (/^cache:[^:]+:products:/.test(key)) {
    const query = key.split(':products:')[1] || '';
    if (/(^|&)id=/.test(query) || /(^|&)ids=/.test(query)) return false;
    return true;
  }
  return false;
}

function memCacheGet(key) {
  if (!memCacheAllowed(key)) return null;
  const hit = memCache.get(key);
  if (!hit) return null;
  if (hit.expiresAt <= Date.now()) {
    memCache.delete(key);
    return null;
  }
  return hit.value;
}

function memCacheSet(key, value) {
  if (!memCacheAllowed(key)) return;
  memCache.delete(key);
  memCache.set(key, { value, expiresAt: Date.now() + MEM_CACHE_TTL_MS });
  while (memCache.size > MEM_CACHE_MAX) {
    const oldest = memCache.keys().next().value;
    memCache.delete(oldest);
  }
}

function memCacheClear() {
  memCache.clear();
}

async function kvGet(c, key) {
  try {
    const kv = c.env?.BIGBAZAR_CACHE;
    if (!kv) return memCacheGet(key);
    const val = await kv.get(key, { type: 'json' });
    // Warm isolate memory so repeated hits in the same worker skip KV round-trips
    if (val != null) {
      memCacheSet(key, val);
      return val;
    }
  } catch (_) {}
  return memCacheGet(key);
}

async function kvSet(c, key, value, ttlSeconds = 86400) {
  // Always write isolate memory first — Hostinger/CF may drop background KV puts
  memCacheSet(key, value);
  try {
    const kv = c.env?.BIGBAZAR_CACHE;
    if (!kv) return;
    await kv.put(key, JSON.stringify(value), { expirationTtl: Math.max(60, ttlSeconds) });
  } catch (_) {}
}

async function kvDelete(c, key) {
  memCache.delete(key);
  try {
    const kv = c.env?.BIGBAZAR_CACHE;
    if (!kv) return;
    await kv.delete(key);
  } catch (_) {}
}

// In-isolate memory cache for catalog_version so version read takes 0ms
let _memCatalogVersion = '1';
let _memVersionFetchedAt = 0;

async function getCatalogVersion(c) {
  const now = Date.now();
  if (_memCatalogVersion && (now - _memVersionFetchedAt < 15000)) {
    return _memCatalogVersion;
  }
  try {
    const kv = c.env?.BIGBAZAR_CACHE;
    if (!kv) return _memCatalogVersion || '1';
    const ver = await kv.get('catalog_version');
    if (ver) {
      _memCatalogVersion = ver;
      _memVersionFetchedAt = now;
    }
  } catch (_) {}
  return _memCatalogVersion || '1';
}

async function bumpCatalogVersion(c) {
  const newVer = Date.now().toString();
  _memCatalogVersion = newVer;
  _memVersionFetchedAt = Date.now();
  memCacheClear();
  try {
    const kv = c.env?.BIGBAZAR_CACHE;
    if (kv) {
      await kv.put('catalog_version', newVer);
    }
  } catch (_) {}
  return newVer;
}

// Strong refs so Node keeps SMTP/cache work alive after the HTTP response flushes.
const pendingBackgroundTasks = new Set();

// Background task helper. Never block the HTTP response on Node/Hostinger —
// awaiting here caused proxy HTML timeouts ("Unexpected token '<' … JSON").
// IMPORTANT: Hono's `c.executionCtx` getter throws "This context has no ExecutionContext"
// on Node.js (@hono/node-server), so accessing it MUST be wrapped in try/catch.
function runInBackground(c, promiseFn) {
  const start = () => {
    const task = Promise.resolve()
      .then(promiseFn)
      .catch((err) => console.error('BG err:', err?.message || err))
      .finally(() => pendingBackgroundTasks.delete(task));
    pendingBackgroundTasks.add(task);
    return task;
  };

  let waitFn = null;
  try {
    const execCtx = c && c.executionCtx;
    if (execCtx && typeof execCtx.waitUntil === 'function') {
      waitFn = execCtx.waitUntil.bind(execCtx);
    }
  } catch (_) {
    // Expected on Node.js / Hostinger where no Cloudflare ExecutionContext exists
  }
  if (!waitFn) {
    try {
      const evtCtx = c?.env?.eventContext;
      if (evtCtx && typeof evtCtx.waitUntil === 'function') {
        waitFn = evtCtx.waitUntil.bind(evtCtx);
      }
    } catch (_) {}
  }

  if (waitFn) {
    try {
      waitFn(start());
      return;
    } catch (_) {}
  }
  // Node (Hostinger): schedule after response can flush — do NOT await.
  if (typeof setImmediate === 'function') {
    setImmediate(() => { start(); });
  } else {
    setTimeout(() => { start(); }, 0);
  }
}

/** Prefer order.customer_email; else users.email via orders.user_id. */
async function resolveOrderCustomerEmail(conn, order) {
  const fromOrder = normalizeOptionalEmail(order?.customer_email);
  if (fromOrder) return { email: fromOrder, source: 'order' };

  const userId = order?.user_id != null && String(order.user_id).trim() !== ''
    ? String(order.user_id).trim()
    : null;
  if (!userId || !conn) return { email: null, source: null };

  try {
    const userRows = await conn.execute('SELECT email FROM users WHERE id = ? LIMIT 1', [userId]);
    const row = Array.isArray(userRows) ? userRows[0] : userRows?.rows?.[0];
    const fromUser = normalizeOptionalEmail(row?.email);
    if (fromUser) return { email: fromUser, source: 'user' };
  } catch (err) {
    console.warn('resolveOrderCustomerEmail user lookup failed:', err?.message || err);
  }
  return { email: null, source: null };
}

async function checkRateLimitKV(c, endpoint, limit = 10, windowMs = 60000) {
  const ip = getRateLimitIp(c);
  const kv = c.env?.BIGBAZAR_CACHE;
  if (!kv) {
    return checkRateLimit(ip, endpoint, limit, windowMs);
  }
  try {
    const key = `rl:${ip}:${endpoint}`;
    const current = await kv.get(key);
    const count = current ? parseInt(current) : 0;
    if (count >= limit) return false;
    await kv.put(key, String(count + 1), { expirationTtl: Math.ceil(windowMs / 1000) });
    return true;
  } catch (_) {
    return checkRateLimit(ip, endpoint, limit, windowMs);
  }
}

// Cloudflare Serverless API
const app = new Hono().basePath('/api');

// Global Error Handler for Debugging
app.onError((err, c) => {
  // Log details server-side only
  console.error(err);
  console.error('Environment check:', {
    has_database_url: !!c.env?.DATABASE_URL,
    has_db_host: !!c.env?.DB_HOST,
    has_jwt: !!c.env?.JWT_SECRET
  });

  const msg = err?.message || 'Internal Server Error';
  runInBackground(c, () =>
    logServerActivity(c.env, null, {
      level: 'critical',
      category: 'error',
      title: `Unhandled API error (${c.req.method} ${c.req.path})`,
      message: msg,
      actor: 'system',
      meta: { method: c.req.method, path: c.req.path },
    })
  );
  // Surface config mistakes so admin login can be fixed without guessing
  if (
    msg.includes('JWT_SECRET') ||
    msg.includes('Missing env') ||
    msg.includes('FATAL')
  ) {
    return c.json({ error: msg }, 500);
  }

  return c.json({
    error: 'Internal Server Error',
    detail: msg
  }, 500);
});

/**
 * Logic previously using local getConn now uses import { getDb } from './db.js'
 */

// ============================================
// ============================================
// Auth Logic
// ============================================

// ============================================
// Middleware
// ============================================
app.use('*', async (c, next) => {
  // Merge Node.js / Hostinger environment variables into c.env
  if (typeof process !== 'undefined' && process.env) {
    c.env = { ...(c.env || {}), ...process.env };
  }

  const origin = c.req.header('origin');
  // Exact localhost / 127.0.0.1 only — never substring match (blocks evil-localhost.com)
  let isLocalhost = false;
  try {
    if (origin) {
      const host = new URL(origin).hostname;
      isLocalhost = host === 'localhost' || host === '127.0.0.1';
    }
  } catch (_) {}

  const extraOrigins = String(c.env?.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const publicOrigin = String(c.env?.PUBLIC_SITE_ORIGIN || '').trim().replace(/\/$/, '');
  if (publicOrigin) extraOrigins.push(publicOrigin);

  const isCustomOrigin = origin && extraOrigins.some((allowed) => {
    try {
      return origin === allowed || origin === new URL(allowed).origin;
    } catch {
      return origin === allowed;
    }
  });

  const isAllowed = !origin ||
                   isLocalhost ||
                   isCustomOrigin ||
                   origin === 'https://onlinebigbazar.com' ||
                   origin === 'http://onlinebigbazar.com' ||
                   origin === 'https://www.onlinebigbazar.com' ||
                   origin === 'http://www.onlinebigbazar.com' ||
                   origin.endsWith('.onlinebigbazar.com') ||
                   origin === 'https://bigbazarbariarhat.pages.dev' ||
                   origin.endsWith('.bigbazarbariarhat.pages.dev') ||
                   origin === 'https://bigbazarbaraiyarhat.pages.dev' ||
                   origin.endsWith('.bigbazarbaraiyarhat.pages.dev');

  if (isAllowed) {
    return cors({
      origin: origin || '*',
      allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'Authorization'],
      credentials: true,
    })(c, next);
  }
  await next();
});

// Auth Middleware
const getJwtSecret = (c) => {
  const secret = c.env?.JWT_SECRET || (typeof process !== 'undefined' && process.env?.JWT_SECRET);
  if (!secret) {
    throw new Error('FATAL: JWT_SECRET environment variable is missing.');
  }
  return secret;
};

const requireAuth = async (c, next) => {
  const token = c.req.header('Authorization')?.replace('Bearer ', '');
  if (!token) return c.json({ error: 'No token provided' }, 401);
  try {
    const secret = getJwtSecret(c);
    c.set('user', await jwtVerify(token, secret));
    await next();
  } catch (err) {
    return c.json({ error: 'Invalid token' }, 401);
  }
};

const requireAdmin = async (c, next) => {
  const user = c.get('user');
  if (!user || user.type !== 'admin') {
    return c.json({ error: 'Unauthorized: Admin access required' }, 403);
  }
  await next();
};

const requireSuperAdmin = async (c, next) => {
  const user = c.get('user');
  if (!user || user.type !== 'admin' || user.role !== 'superadmin') {
    return c.json({ error: 'Unauthorized: Superadmin access required' }, 403);
  }
  await next();
};

/**
 * Parse comma/semicolon/newline email lists. Trims spaces, strips accidental
 * quotes/angle brackets, keeps valid addresses, de-dupes case-insensitively.
 * Does NOT require uppercase — casing of the local part is preserved for SMTP `to`.
 */
function parseEmailList(raw) {
  const seen = new Set();
  const out = [];
  for (const part of String(raw || '').replace(/[\n\r;|]+/g, ',').split(',')) {
    let email = part.trim().replace(/^["'\s<]+|["'\s>]+$/g, '').trim();
    if (!email || !email.includes('@')) continue;
    // Drop trailing punctuation left by copy-paste
    email = email.replace(/[.,;:]+$/g, '');
    const key = email.toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || seen.has(key)) continue;
    seen.add(key);
    out.push(email);
  }
  return out;
}

/** Optional customer email from checkout forms — null if empty/invalid. */
function normalizeOptionalEmail(raw) {
  const list = parseEmailList(raw);
  return list[0] || null;
}

function isProductionLikeEnv(env) {
  const nodeEnv = String(
    env?.NODE_ENV || (typeof process !== 'undefined' && process.env?.NODE_ENV) || ''
  ).toLowerCase();
  if (nodeEnv === 'production') return true;
  if (env?.HOSTINGER || (typeof process !== 'undefined' && process.env?.HOSTINGER)) return true;
  // Hostinger Node often omits NODE_ENV; treat live site host as production-like.
  const site = String(
    env?.PUBLIC_SITE_URL ||
      env?.SITE_URL ||
      (typeof process !== 'undefined' && (process.env?.PUBLIC_SITE_URL || process.env?.SITE_URL)) ||
      ''
  ).toLowerCase();
  if (site.includes('onlinebigbazar.com')) return true;
  return false;
}

/** Owner emails that receive superadmin. Production requires SUPERADMIN_EMAILS env. */
function getSuperadminEmails(env) {
  const raw =
    env?.SUPERADMIN_EMAILS ||
    (typeof process !== 'undefined' && process.env?.SUPERADMIN_EMAILS) ||
    '';
  if (raw) return parseEmailList(raw).map((e) => e.toLowerCase());
  if (isProductionLikeEnv(env)) {
    console.error(
      '[security] SUPERADMIN_EMAILS is unset in production — bootstrap superadmin list is empty. Set SUPERADMIN_EMAILS on Hostinger.'
    );
    return [];
  }
  // Local/dev bootstrap only — never silent hardcoded prod default.
  return parseEmailList('zihadlaptopasus@gmail.com').map((e) => e.toLowerCase());
}

function escapeEmailHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

let smtpModulePromise = null;

async function loadNodemailer() {
  if (!smtpModulePromise) {
    const moduleName = 'nodemailer';
    smtpModulePromise = import(/* @vite-ignore */ moduleName)
      .then((mod) => mod.default || mod)
      .catch((err) => {
        smtpModulePromise = null;
        throw err;
      });
  }
  return smtpModulePromise;
}

function createSmtpTransport(nodemailer, readEnv, smtpUser, smtpPass, port) {
  return nodemailer.createTransport({
    host: readEnv('SMTP_HOST') || 'smtp.gmail.com',
    port,
    secure: port === 465,
    requireTLS: port !== 465,
    auth: { user: smtpUser, pass: smtpPass },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 20000,
  });
}

/** Hostinger often blocks port 465. Try the configured port, then 587, then 465. */
async function deliverSmtpMail(readEnv, smtpUser, smtpPass, mail) {
  const nodemailer = await loadNodemailer();
  const preferred = parseInt(readEnv('SMTP_PORT') || '587', 10);
  const ports = [...new Set([preferred, 587, 465])];
  let lastErr;
  for (const port of ports) {
    const transport = createSmtpTransport(nodemailer, readEnv, smtpUser, smtpPass, port);
    try {
      await transport.sendMail(mail);
      try { transport.close(); } catch (_) {}
      return;
    } catch (err) {
      lastErr = err;
      console.error(`order email failed on port ${port}:`, err?.message || err);
      try { transport.close(); } catch (_) {}
    }
  }
  throw lastErr;
}

/**
 * Send the same mail to many inboxes one-by-one on one SMTP connection.
 * Gmail App Password often drops / fails parallel multi-To sends (only first arrives).
 */
async function deliverSmtpMailEach(readEnv, smtpUser, smtpPass, mailBase, recipients) {
  const list = [...new Set((recipients || []).map((e) => String(e || '').trim()).filter(Boolean))];
  if (!list.length) return { sent: [], failed: [] };

  const nodemailer = await loadNodemailer();
  const preferred = parseInt(readEnv('SMTP_PORT') || '587', 10);
  const ports = [...new Set([preferred, 587, 465])];
  const sent = [];
  const failed = [];
  let lastErr = null;

  for (const port of ports) {
    const transport = createSmtpTransport(nodemailer, readEnv, smtpUser, smtpPass, port);
    try {
      // Probe with first recipient on this port; then finish the rest on same connection.
      await transport.sendMail({ ...mailBase, to: list[0] });
      sent.push(list[0]);
      console.log('order email delivered to', list[0].replace(/(.{2}).*(@.*)/, '$1***$2'));
      for (let i = 1; i < list.length; i += 1) {
        const recipient = list[i];
        try {
          await transport.sendMail({ ...mailBase, to: recipient });
          sent.push(recipient);
          console.log('order email delivered to', recipient.replace(/(.{2}).*(@.*)/, '$1***$2'));
        } catch (err) {
          failed.push(recipient);
          console.error('order email failed for', recipient, err?.message || err);
        }
      }
      try { transport.close(); } catch (_) {}
      return { sent, failed };
    } catch (err) {
      lastErr = err;
      console.error(`order email batch failed on port ${port}:`, err?.message || err);
      try { transport.close(); } catch (_) {}
    }
  }
  if (!sent.length && lastErr) throw lastErr;
  return { sent, failed };
}

function toBdMsisdn(phone) {
  const d = String(phone || '').replace(/\D/g, '');
  if (d.startsWith('880') && d.length === 13) return d;
  if (d.startsWith('01') && d.length === 11) return `88${d}`;
  return '';
}

/**
 * SMS the customer when admin marks the advance as received (order confirmed).
 * SSL Wireless: set SMS_API_TOKEN + SMS_SID on the server. Optional SMS_API_URL.
 */
async function sendOrderConfirmedSms(env, order) {
  const readEnv = (key) => env?.[key] || (typeof process !== 'undefined' && process.env?.[key]) || '';
  const token = readEnv('SMS_API_TOKEN');
  const sid = readEnv('SMS_SID');
  if (!token || !sid) {
    console.warn('Order SMS skipped: set SMS_API_TOKEN and SMS_SID');
    return;
  }
  const msisdn = toBdMsisdn(order.customer_phone);
  if (!msisdn) return;
  const shortId = String(order.id || '').slice(-6).toUpperCase();
  const sms = `Big Bazar: Apnar order #${shortId} confirm hoyeche. Delivery charge pawa geche. Dhonyobad. Helpline 01857045449`;
  const url = readEnv('SMS_API_URL') || 'https://smsplus.sslwireless.com/api/v3/send-sms';
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      api_token: token,
      sid,
      msisdn,
      sms,
      csms_id: `bb${shortId}${Date.now().toString().slice(-6)}`,
    }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`SMS ${res.status} ${text.slice(0, 180)}`);
  }
}

let orderNotifyTableReady = false;

async function ensureOrderNotifyEmailsTable(conn) {
  if (orderNotifyTableReady || !conn) return;
  try {
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS order_notify_emails (
        id INT AUTO_INCREMENT PRIMARY KEY,
        email VARCHAR(255) NOT NULL,
        label VARCHAR(120) NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_order_notify_email (email)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);
  } catch (err) {
    console.warn('order_notify_emails table ensure:', err?.message || err);
  }
  orderNotifyTableReady = true;
}

/**
 * Recipients for new-order SMTP alerts.
 * Source of truth = Superadmin UI table `order_notify_emails` (DB).
 * Env ORDER_NOTIFY_EMAILS is only used to seed an empty table once, then ignored.
 */
async function resolveOrderNotifyEmails(env, conn) {
  const readEnv = (key) => env?.[key] || (typeof process !== 'undefined' && process.env?.[key]) || '';
  const envFallback = parseEmailList(readEnv('ORDER_NOTIFY_EMAILS') || getSuperadminEmails(env).join(','));

  if (!conn) {
    console.warn('order notify: no DB conn — using env fallback only');
    return envFallback;
  }

  try {
    await ensureOrderNotifyEmailsTable(conn);
    const rows = await conn.execute(
      'SELECT email FROM order_notify_emails ORDER BY id ASC'
    );
    let adminRows = [];
    try {
      adminRows = await conn.execute('SELECT email FROM admin_users ORDER BY id ASC');
    } catch (_) {}

    const list = [];
    const seen = new Set();
    const pushEmail = (raw) => {
      const email = normalizeOptionalEmail(raw);
      if (!email) return;
      const key = email.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      list.push(email);
    };

    for (const row of rows || []) pushEmail(row?.email);
    for (const row of adminRows || []) pushEmail(row?.email);
    for (const sa of getSuperadminEmails(env)) pushEmail(sa);

    if (list.length) {
      console.log('order notify source=db+admins count=', list.length);
      return list;
    }

    // First run only: copy env → DB so Superadmin can manage afterwards.
    if (envFallback.length) {
      for (const email of envFallback) {
        try {
          await conn.execute(
            'INSERT IGNORE INTO order_notify_emails (email, label) VALUES (?, ?)',
            [email, 'From env']
          );
        } catch (_) {}
      }
      console.log('order notify source=env-seed count=', envFallback.length);
      return envFallback;
    }
  } catch (err) {
    console.warn('resolveOrderNotifyEmails DB error, env fallback:', err?.message || err);
  }
  console.log('order notify source=env-fallback count=', envFallback.length);
  return envFallback;
}

/**
 * Build consistent From / Reply-To headers for all outbound emails.
 * Defaults sender & reply-to to infobigbazar01@gmail.com unless overridden by env.
 */
function buildSmtpSender(readEnv) {
  const fromName = (readEnv('SMTP_FROM_NAME') || 'Big Bazar').replace(/[<>\n\r]/g, '').trim() || 'Big Bazar';
  const fromEmail = String(readEnv('SMTP_FROM_EMAIL') || 'infobigbazar01@gmail.com').trim();
  const from = `${fromName} <${fromEmail}>`;
  const replyTo = String(readEnv('SMTP_REPLY_TO') || fromEmail).trim();
  return { from, replyTo, fromEmail };
}

/**
 * Email the shop owner(s) about a new order over SMTP (Gmail App Password by default).
 * Node only (Hostinger).
 *
 * Env:
 *   SMTP_USER + SMTP_PASS (required) — login account that actually sends
 *   SMTP_FROM_EMAIL (optional, default "infobigbazar01@gmail.com") — sender address
 *   SMTP_FROM_NAME (optional, default "Big Bazar") — display name in inbox
 *   SMTP_REPLY_TO (optional, default SMTP_FROM_EMAIL) — e.g. shop Gmail; Reply goes here
 *   ORDER_NOTIFY_EMAILS (optional fallback) — used until Superadmin UI list is set
 *   SMTP_HOST / SMTP_PORT (default smtp.gmail.com:587)
 *
 * @param {object} [conn] DB connection — when provided, recipients come from order_notify_emails
 */
async function sendOrderNotificationEmail(env, order, conn = null) {
  const readEnv = (key) => env?.[key] || (typeof process !== 'undefined' && process.env?.[key]) || '';
  const smtpUser = readEnv('SMTP_USER');
  const smtpPass = String(readEnv('SMTP_PASS')).replace(/\s+/g, '');
  if (!smtpUser || !smtpPass) {
    console.warn('Order email skipped: SMTP_USER / SMTP_PASS not set');
    return;
  }

  const to = await resolveOrderNotifyEmails(env, conn);
  if (!to.length) {
    console.warn('Order email skipped: no recipients in order_notify_emails / ORDER_NOTIFY_EMAILS');
    return;
  }
  console.log('order notify recipients:', to.length, to.map((e) => e.replace(/(.{2}).*(@.*)/, '$1***$2')).join(', '));

  const { from, replyTo } = buildSmtpSender(readEnv);
  const siteOrigin = String(readEnv('PUBLIC_SITE_ORIGIN') || 'https://onlinebigbazar.com').replace(/\/$/, '');
  const helpline = String(readEnv('SHOP_PHONE') || '01857045449').trim();
  const shortId = String(order.id).slice(-8).toUpperCase();
  const taka = (n) => `Tk${Math.round(Number(n) || 0).toLocaleString('en-US')}`;
  const areaLabel = { mirsarai: 'Mirsarai (free)', chattogram: 'Chattogram', outside: 'Outside Chattogram' }[order.deliveryArea] || order.deliveryArea;
  const placedAt = new Date().toLocaleString('en-GB', { timeZone: 'Asia/Dhaka', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true }) + ' (BD)';

  const lineText = (l) =>
    `${l.name} x${l.qty}${l.color ? `, ${l.color}` : ''}${l.size ? `, ${l.size}` : ''} (${taka(l.unitPrice * l.qty)})`;

  const rowsHtml = (Array.isArray(order.lines) ? order.lines : [])
    .map(
      (l) => `<tr>
        <td style="padding:12px 8px;border-bottom:1px solid #f0f0f0;font-size:14px;color:#1f1d1b">${escapeEmailHtml(l.name)}${
          l.color || l.size
            ? `<div style="color:#777;font-size:12px;margin-top:2px">${escapeEmailHtml([l.color, l.size].filter(Boolean).join(' · '))}</div>`
            : ''
        }</td>
        <td style="padding:12px 8px;border-bottom:1px solid #f0f0f0;text-align:center;font-size:14px;color:#555">${l.qty}</td>
        <td style="padding:12px 8px;border-bottom:1px solid #f0f0f0;text-align:right;font-size:14px;font-weight:600;color:#1f1d1b">${taka(l.unitPrice * l.qty)}</td>
      </tr>`
    )
    .join('');

  const RISK_STYLE = {
    low: { label: 'Has delivery history', color: '#15803d', bg: '#dcfce7' },
    medium: { label: 'New customer', color: '#a16207', bg: '#fef9c3' },
    high: { label: 'Likely fake', color: '#b91c1c', bg: '#fee2e2' },
  };
  const risk = order.risk;
  const riskStyle = risk ? RISK_STYLE[risk.level] : null;
  const geoLine = order.geo
    ? [order.geo.city, order.geo.region, order.geo.country].filter(Boolean).join(', ') + (order.geo.org ? ` (${order.geo.org})` : '')
    : '';
  const riskNotes = risk ? [...(risk.reasons || []), ...(risk.positives || [])] : [];
  const riskHtml = riskStyle
    ? `<div style="margin:0 0 20px;padding:12px 14px;border-radius:10px;background:${riskStyle.bg};color:${riskStyle.color};font-size:13px;line-height:1.45">
        <strong style="display:block;margin-bottom:4px">Fraud check · ${riskStyle.label}</strong>
        ${geoLine ? `<div style="color:#444">IP (approx.): ${escapeEmailHtml(geoLine)}</div>` : ''}
        ${riskNotes.length ? `<ul style="margin:8px 0 0;padding-left:18px;color:#444">${riskNotes.map((r) => `<li>${escapeEmailHtml(r)}</li>`).join('')}</ul>` : ''}
      </div>`
    : '';

  const giftHtml = order.isGift
    ? `<div style="margin:0 0 20px;padding:12px 14px;border-radius:10px;background:#fff1f2;border:1px solid #fecdd3;font-size:13px;color:#9f1239;line-height:1.5">
        <strong>Gift order</strong>
        <div style="margin-top:4px;color:#444">Recipient: ${escapeEmailHtml(order.recipientName || '—')} · ${escapeEmailHtml(order.recipientPhone || '')}</div>
      </div>`
    : '';

  const subjectPrefix = risk?.level === 'high' ? '[Likely fake] ' : '';
  const subject = `${subjectPrefix}New order ${taka(order.total)} · ${order.customerName || 'Customer'} · #${shortId}`;

  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:Arial,Helvetica,sans-serif">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f4f4f5;padding:24px 12px">
    <tr><td align="center">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:580px;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e4e4e7">
        <tr><td style="background:#0a0a0c;padding:22px 24px">
          <div style="font-size:20px;font-weight:900;letter-spacing:-0.02em;font-style:italic">
            <span style="color:#ce112d">BIG</span><span style="color:#ffffff"> BAZAR</span>
          </div>
          <div style="margin-top:6px;font-size:12px;color:#a1a1aa;letter-spacing:0.04em;text-transform:uppercase">New website order</div>
        </td></tr>
        <tr><td style="padding:24px">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-bottom:20px">
            <tr>
              <td>
                <div style="font-size:13px;color:#71717a;margin-bottom:4px">Order ID</div>
                <div style="font-size:22px;font-weight:800;color:#1f1d1b;letter-spacing:-0.02em">#${shortId}</div>
              </td>
              <td align="right">
                <div style="font-size:13px;color:#71717a;margin-bottom:4px">Total</div>
                <div style="font-size:22px;font-weight:800;color:#ce112d">${taka(order.total)}</div>
              </td>
            </tr>
          </table>
          <div style="display:inline-block;padding:6px 10px;border-radius:999px;background:#f4f4f5;font-size:12px;color:#52525b;margin-bottom:8px">
            Payment: <strong style="color:#1f1d1b">${escapeEmailHtml(order.paymentRef || 'COD')}</strong>
          </div>
          <div style="font-size:12px;color:#a1a1aa;margin-bottom:20px">${escapeEmailHtml(placedAt)}</div>
          ${giftHtml}
          ${riskHtml}
          <div style="font-size:12px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#a1a1aa;margin:0 0 8px">Items</div>
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #f0f0f0;border-radius:12px;overflow:hidden">
            <tr style="background:#fafafa">
              <th align="left" style="padding:10px 8px;font-size:11px;text-transform:uppercase;letter-spacing:0.05em;color:#71717a">Product</th>
              <th style="padding:10px 8px;font-size:11px;text-transform:uppercase;letter-spacing:0.05em;color:#71717a">Qty</th>
              <th align="right" style="padding:10px 8px;font-size:11px;text-transform:uppercase;letter-spacing:0.05em;color:#71717a">Amount</th>
            </tr>
            ${rowsHtml}
            <tr>
              <td colspan="2" style="padding:10px 8px;font-size:13px;color:#52525b">Delivery (${escapeEmailHtml(areaLabel)})</td>
              <td align="right" style="padding:10px 8px;font-size:13px;color:#52525b">${taka(order.deliveryCharge)}</td>
            </tr>
            <tr>
              <td colspan="2" style="padding:12px 8px;border-top:1px solid #eee;font-size:15px;font-weight:800;color:#1f1d1b">Total</td>
              <td align="right" style="padding:12px 8px;border-top:1px solid #eee;font-size:15px;font-weight:800;color:#ce112d">${taka(order.total)}</td>
            </tr>
          </table>
          <div style="font-size:12px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#a1a1aa;margin:24px 0 8px">Customer</div>
          <div style="padding:14px 16px;border-radius:12px;background:#fafafa;border:1px solid #f0f0f0;font-size:14px;line-height:1.65;color:#1f1d1b">
            <strong>${escapeEmailHtml(order.customerName || '—')}</strong><br>
            <a href="tel:${escapeEmailHtml(order.customerPhone || '')}" style="color:#ce112d;text-decoration:none;font-weight:700">${escapeEmailHtml(order.customerPhone || '')}</a><br>
            <span style="color:#52525b">${escapeEmailHtml(order.customerAddress || '')}</span>
            ${order.customerNote ? `<div style="margin-top:8px;color:#777;font-style:italic">Note: ${escapeEmailHtml(order.customerNote)}</div>` : ''}
          </div>
          <div style="margin:28px 0 8px;text-align:center">
            <a href="${siteOrigin}/admin" style="display:inline-block;background:#ce112d;color:#ffffff;padding:14px 28px;border-radius:10px;text-decoration:none;font-weight:800;font-size:14px;letter-spacing:0.02em">Open admin panel</a>
          </div>
          <p style="margin:16px 0 0;text-align:center;font-size:12px;color:#a1a1aa;line-height:1.5">
            Helpline ${escapeEmailHtml(helpline)} · <a href="${siteOrigin}" style="color:#71717a">${escapeEmailHtml(siteOrigin.replace(/^https?:\/\//, ''))}</a>
          </p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;

  const text = [
    `BIG BAZAR — New website order #${shortId}`,
    `Placed: ${placedAt}`,
    `Total: ${taka(order.total)} | Payment: ${order.paymentRef}`,
    order.isGift ? `Gift → ${order.recipientName || ''} ${order.recipientPhone || ''}` : '',
    riskStyle ? `Fraud check: ${riskStyle.label}${geoLine ? ` | IP: ${geoLine}` : ''}` : '',
    ...riskNotes.map((r) => `- ${r}`),
    '',
    ...(Array.isArray(order.lines) ? order.lines.map(lineText) : []),
    `Delivery (${areaLabel}): ${taka(order.deliveryCharge)}`,
    '',
    `Customer: ${order.customerName}`,
    `Phone: ${order.customerPhone}`,
    `Address: ${order.customerAddress}`,
    order.customerNote ? `Note: ${order.customerNote}` : '',
    '',
    `Admin: ${siteOrigin}/admin`,
  ].filter(Boolean).join('\n');

  // One SMTP connection, one recipient at a time (DB list from Superadmin UI).
  const { sent, failed } = await deliverSmtpMailEach(
    readEnv,
    smtpUser,
    smtpPass,
    { from, replyTo, subject, html, text },
    to
  );
  if (!sent.length) {
    throw new Error(`Order email failed for all recipients: ${failed.join(', ')}`);
  }
  if (failed.length) {
    console.warn('order email partial failure:', failed.join(', '), '| sent:', sent.length);
  } else {
    console.log('order email ok to all', sent.length, 'recipients');
  }
}

/**
 * Email the customer immediately when their order is placed (pending).
 * This is different from sendCustomerOrderConfirmedEmail which fires when admin confirms.
 * Returns { ok, reason?, to? }. Caller must not await this on the HTTP path.
 */
async function sendCustomerOrderPlacedEmail(env, order) {
  const readEnv = (key) => env?.[key] || (typeof process !== 'undefined' && process.env?.[key]) || '';
  const smtpUser = readEnv('SMTP_USER');
  const smtpPass = String(readEnv('SMTP_PASS')).replace(/\s+/g, '');
  if (!smtpUser || !smtpPass) {
    console.warn('Customer placed email skipped: SMTP_USER / SMTP_PASS not set');
    return { ok: false, reason: 'smtp_unset' };
  }
  const to = normalizeOptionalEmail(order.customer_email);
  if (!to) {
    console.warn('Customer placed email skipped: no customer_email', order?.id);
    return { ok: false, reason: 'no_customer_email' };
  }

  const { from, replyTo } = buildSmtpSender(readEnv);
  const siteOrigin = String(readEnv('PUBLIC_SITE_ORIGIN') || 'https://onlinebigbazar.com').replace(/\/$/, '');
  const helpline = String(readEnv('SHOP_PHONE') || '01857045449').trim();
  const shortId = String(order.id || '').slice(-6).toUpperCase();
  const taka = (n) => `Tk${Math.round(Number(n) || 0).toLocaleString('en-US')}`;
  const customerName = String(order.customer_name || 'Customer').trim();
  const areaLabel = { mirsarai: 'Mirsarai (ফ্রি ডেলিভারি)', chattogram: 'Chattogram', outside: 'Outside Chattogram' }[order.deliveryArea] || (order.deliveryArea || '');
  const trackSection = order.track_code
    ? `<div style="margin:16px 0;padding:14px 16px;border-radius:12px;background:#f0fdf4;border:1px solid #bbf7d0;text-align:center">
         <div style="font-size:11px;color:#166534;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;margin-bottom:4px">Track Code</div>
         <div style="font-size:28px;font-weight:900;letter-spacing:0.2em;color:#15803d">${escapeEmailHtml(order.track_code)}</div>
         <div style="font-size:12px;color:#4b5563;margin-top:4px">অর্ডার ট্র্যাক করতে এই কোডটি রাখুন</div>
       </div>`
    : '';

  const rowsHtml = (Array.isArray(order.lines) ? order.lines : [])
    .map((l) => `<tr>
      <td style="padding:10px 8px;border-bottom:1px solid #f0f0f0;font-size:13px;color:#1f1d1b">${escapeEmailHtml(l.name)}${
        l.color || l.size
          ? `<div style="color:#777;font-size:11px;margin-top:2px">${escapeEmailHtml([l.color, l.size].filter(Boolean).join(' · '))}</div>`
          : ''
      }</td>
      <td style="padding:10px 8px;border-bottom:1px solid #f0f0f0;text-align:center;font-size:13px;color:#555">${l.qty}</td>
      <td style="padding:10px 8px;border-bottom:1px solid #f0f0f0;text-align:right;font-size:13px;font-weight:600;color:#1f1d1b">${taka(l.unitPrice * l.qty)}</td>
    </tr>`)
    .join('');

  const subject = `Big Bazar – আপনার অর্ডার পাওয়া গেছে #${shortId}`;
  const html = `<!DOCTYPE html>
<html lang="bn"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:Arial,Helvetica,sans-serif">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f4f4f5;padding:24px 12px">
    <tr><td align="center">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e4e4e7">
        <tr><td style="background:#0a0a0c;padding:20px 24px">
          <div style="font-size:18px;font-weight:900;font-style:italic"><span style="color:#ce112d">BIG</span><span style="color:#fff"> BAZAR</span></div>
          <div style="margin-top:6px;font-size:12px;color:#a1a1aa;letter-spacing:0.04em">অর্ডার নিশ্চিত হয়েছে ✓</div>
        </td></tr>
        <tr><td style="padding:24px;color:#1f1d1b;font-size:14px;line-height:1.65">
          <p style="margin:0 0 8px">প্রিয় ${escapeEmailHtml(customerName)},</p>
          <p style="margin:0 0 16px;color:#374151">আপনার অর্ডার <strong>#${escapeEmailHtml(shortId)}</strong> সফলভাবে পাওয়া গেছে! আমরা শীঘ্রই কনফার্ম করব এবং ডেলিভারির ব্যবস্থা নেব।</p>
          ${trackSection}
          <div style="font-size:12px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#a1a1aa;margin:0 0 8px">অর্ডারকৃত পণ্য</div>
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #f0f0f0;border-radius:12px;overflow:hidden">
            <tr style="background:#fafafa">
              <th align="left" style="padding:9px 8px;font-size:11px;text-transform:uppercase;letter-spacing:0.05em;color:#71717a">পণ্য</th>
              <th style="padding:9px 8px;font-size:11px;text-transform:uppercase;letter-spacing:0.05em;color:#71717a">পরিমাণ</th>
              <th align="right" style="padding:9px 8px;font-size:11px;text-transform:uppercase;letter-spacing:0.05em;color:#71717a">মূল্য</th>
            </tr>
            ${rowsHtml}
            <tr>
              <td colspan="2" style="padding:9px 8px;font-size:13px;color:#52525b">ডেলিভারি চার্জ${areaLabel ? ` (${escapeEmailHtml(areaLabel)})` : ''}</td>
              <td align="right" style="padding:9px 8px;font-size:13px;color:#52525b">${taka(order.delivery_charge)}</td>
            </tr>
            <tr>
              <td colspan="2" style="padding:12px 8px;border-top:1px solid #eee;font-size:15px;font-weight:800;color:#1f1d1b">মোট</td>
              <td align="right" style="padding:12px 8px;border-top:1px solid #eee;font-size:15px;font-weight:800;color:#ce112d">${taka(order.total_amount)}</td>
            </tr>
          </table>
          <div style="margin-top:16px;padding:12px 14px;border-radius:10px;background:#fafafa;border:1px solid #f0f0f0;font-size:13px;color:#374151">
            <div style="font-weight:700;margin-bottom:4px">ডেলিভারি ঠিকানা</div>
            <div>${escapeEmailHtml(order.customer_address || '')}</div>
            ${order.customer_phone ? `<div style="margin-top:4px;color:#6b7280">ফোন: ${escapeEmailHtml(order.customer_phone)}</div>` : ''}
          </div>
          <p style="margin:16px 0 8px;font-size:13px;color:#52525b">কোনো প্রশ্নের জন্য আমাদের হেল্পলাইনে যোগাযোগ করুন।</p>
          <p style="margin:0;font-size:14px;font-weight:700">Helpline: <a href="tel:${escapeEmailHtml(helpline)}" style="color:#ce112d;text-decoration:none">${escapeEmailHtml(helpline)}</a></p>
          <p style="margin:20px 0 0;font-size:12px;color:#a1a1aa"><a href="${siteOrigin}" style="color:#71717a">${escapeEmailHtml(siteOrigin.replace(/^https?:\/\//, ''))}</a></p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;

  const text = [
    `Big Bazar — অর্ডার পাওয়া গেছে #${shortId}`,
    `প্রিয় ${customerName},`,
    `আপনার অর্ডার #${shortId} পাওয়া গেছে।`,
    order.track_code ? `ট্র্যাক কোড: ${order.track_code}` : '',
    `ডেলিভারি চার্জ: ${taka(order.delivery_charge)}`,
    `মোট: ${taka(order.total_amount)}`,
    `Helpline: ${helpline}`,
    siteOrigin,
  ].filter(Boolean).join('\n');

  await deliverSmtpMail(readEnv, smtpUser, smtpPass, { from, replyTo, to, subject, html, text });
  return { ok: true, to };
}

/**
 * Email the customer when admin confirms advance / marks order confirmed.
 * Returns { ok, reason?, to? }. Caller must not await this on the HTTP path.
 */
async function sendCustomerOrderConfirmedEmail(env, order) {
  const readEnv = (key) => env?.[key] || (typeof process !== 'undefined' && process.env?.[key]) || '';
  const smtpUser = readEnv('SMTP_USER');
  const smtpPass = String(readEnv('SMTP_PASS')).replace(/\s+/g, '');
  if (!smtpUser || !smtpPass) {
    console.warn('Customer confirm email skipped: SMTP_USER / SMTP_PASS not set');
    return { ok: false, reason: 'smtp_unset' };
  }
  const to = normalizeOptionalEmail(order.customer_email);
  if (!to) {
    console.warn('Customer confirm email skipped: no customer_email', order?.id);
    return { ok: false, reason: 'no_customer_email' };
  }

  const { from, replyTo } = buildSmtpSender(readEnv);
  const siteOrigin = String(readEnv('PUBLIC_SITE_ORIGIN') || 'https://onlinebigbazar.com').replace(/\/$/, '');
  const helpline = String(readEnv('SHOP_PHONE') || '01857045449').trim();
  const shortId = String(order.id || '').slice(-6).toUpperCase();
  const taka = (n) => `Tk${Math.round(Number(n) || 0).toLocaleString('en-US')}`;
  const customerName = String(order.customer_name || 'Customer').trim();
  const subtotal = Number(order.product_price || 0);
  const deliveryCharge = Number(order.delivery_charge || 0);
  const totalAmount = Number(order.total_amount || (subtotal + deliveryCharge));
  const total = taka(totalAmount);
  const customerPhone = String(order.customer_phone || '').trim();
  const customerAddress = String(order.customer_address || '').trim();
  const orderStatus = String(order.status || 'Confirmed').trim();

  const parsedLines = String(order.product_name || '')
    .split(' + ')
    .map((part) => part.trim())
    .filter(Boolean)
    .map(parseOrderStockLine);

  const qtyTotal = parsedLines.reduce((acc, l) => acc + (Number(l.qty) || 1), 0) || 1;
  const fallbackUnitPrice = subtotal > 0 ? Math.round(subtotal / qtyTotal) : 0;

  const rowsHtml = parsedLines.length
    ? parsedLines
        .map((l) => {
          const qty = Number(l.qty) || 1;
          const lineAmount = parsedLines.length === 1 && subtotal > 0 ? subtotal : fallbackUnitPrice * qty;
          const variant = [l.color, l.size].filter(Boolean).join(' · ');
          return `<tr>
            <td style="padding:10px 8px;border-bottom:1px solid #f0f0f0;font-size:13px;color:#1f1d1b">${escapeEmailHtml(l.name)}${
              variant ? `<div style="color:#777;font-size:11px;margin-top:2px">${escapeEmailHtml(variant)}</div>` : ''
            }</td>
            <td style="padding:10px 8px;border-bottom:1px solid #f0f0f0;text-align:center;font-size:13px;color:#555">${qty}</td>
            <td style="padding:10px 8px;border-bottom:1px solid #f0f0f0;text-align:right;font-size:13px;font-weight:600;color:#1f1d1b">${lineAmount > 0 ? taka(lineAmount) : '—'}</td>
          </tr>`;
        })
        .join('')
    : `<tr><td colspan="3" style="padding:10px 8px;font-size:13px;color:#1f1d1b">${escapeEmailHtml(String(order.product_name || 'Your items').slice(0, 400))}</td></tr>`;

  const subject = `Big Bazar — Order #${shortId} confirmed / অর্ডার কনফার্ম হয়েছে`;
  const html = `<!DOCTYPE html>
<html lang="bn"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:Arial,Helvetica,sans-serif">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f4f4f5;padding:24px 12px">
    <tr><td align="center">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e4e4e7">
        <tr><td style="background:#0a0a0c;padding:20px 24px">
          <div style="font-size:18px;font-weight:900;font-style:italic"><span style="color:#ce112d">BIG</span><span style="color:#fff"> BAZAR</span></div>
          <div style="margin-top:6px;font-size:12px;color:#34d399;font-weight:700">Order Confirmed · ${escapeEmailHtml(orderStatus)} ✓</div>
        </td></tr>
        <tr><td style="padding:24px;color:#1f1d1b;font-size:14px;line-height:1.65">
          <p style="margin:0 0 8px">প্রিয় ${escapeEmailHtml(customerName)},</p>
          <p style="margin:0 0 16px">আপনার অর্ডার <strong>#${escapeEmailHtml(shortId)}</strong> কনফার্ম হয়েছে। ডেলিভারির জন্য প্রস্তুত করা হচ্ছে — ধন্যবাদ!</p>
          <div style="font-size:12px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#a1a1aa;margin:0 0 8px">অর্ডারকৃত পণ্য</div>
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #f0f0f0;border-radius:12px;overflow:hidden">
            <tr style="background:#fafafa">
              <th align="left" style="padding:9px 8px;font-size:11px;text-transform:uppercase;letter-spacing:0.05em;color:#71717a">পণ্য</th>
              <th style="padding:9px 8px;font-size:11px;text-transform:uppercase;letter-spacing:0.05em;color:#71717a">পরিমাণ</th>
              <th style="padding:9px 8px;font-size:11px;text-transform:uppercase;letter-spacing:0.05em;color:#71717a">মূল্য</th>
            </tr>
            ${rowsHtml}
            ${subtotal > 0 ? `<tr>
              <td colspan="2" style="padding:9px 8px;font-size:13px;color:#52525b">সাবটোটাল (Subtotal)</td>
              <td align="right" style="padding:9px 8px;font-size:13px;color:#52525b">${taka(subtotal)}</td>
            </tr>` : ''}
            <tr>
              <td colspan="2" style="padding:9px 8px;font-size:13px;color:#52525b">ডেলিভারি চার্জ</td>
              <td align="right" style="padding:9px 8px;font-size:13px;color:#52525b">${taka(deliveryCharge)}</td>
            </tr>
            <tr>
              <td colspan="2" style="padding:12px 8px;border-top:1px solid #eee;font-size:15px;font-weight:800;color:#1f1d1b">মোট (Total)</td>
              <td align="right" style="padding:12px 8px;border-top:1px solid #eee;font-size:15px;font-weight:800;color:#ce112d">${total}</td>
            </tr>
          </table>
          ${(customerAddress || customerPhone) ? `<div style="margin-top:16px;padding:12px 14px;border-radius:10px;background:#fafafa;border:1px solid #f0f0f0;font-size:13px;color:#374151">
            <div style="font-weight:700;margin-bottom:4px">ডেলিভারি তথ্য</div>
            ${customerAddress ? `<div>${escapeEmailHtml(customerAddress)}</div>` : ''}
            ${customerPhone ? `<div style="margin-top:4px;color:#6b7280">ফোন: ${escapeEmailHtml(customerPhone)}</div>` : ''}
          </div>` : ''}
          <p style="margin:16px 0 8px;font-size:13px;color:#52525b">কোনো প্রশ্ন থাকলে হেল্পলাইনে কল করুন।</p>
          <p style="margin:0;font-size:14px;font-weight:700">Helpline: <a href="tel:${escapeEmailHtml(helpline)}" style="color:#ce112d;text-decoration:none">${escapeEmailHtml(helpline)}</a></p>
          <p style="margin:20px 0 0;font-size:12px;color:#a1a1aa"><a href="${siteOrigin}" style="color:#71717a">${escapeEmailHtml(siteOrigin.replace(/^https?:\/\//, ''))}</a></p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;

  const text = [
    `Big Bazar — Order #${shortId} confirmed (${orderStatus})`,
    `প্রিয় ${customerName},`,
    `আপনার অর্ডার #${shortId} কনফার্ম হয়েছে।`,
    `পণ্য: ${String(order.product_name || 'Your items').slice(0, 400)}`,
    subtotal > 0 ? `Subtotal: ${taka(subtotal)}` : '',
    `Delivery Charge: ${taka(deliveryCharge)}`,
    `Total: ${total}`,
    customerPhone ? `Phone: ${customerPhone}` : '',
    customerAddress ? `Address: ${customerAddress}` : '',
    `Helpline: ${helpline}`,
    siteOrigin,
  ].filter(Boolean).join('\n');

  await deliverSmtpMail(readEnv, smtpUser, smtpPass, {
    from,
    replyTo,
    to,
    subject,
    html,
    text,
  });
  return { ok: true, to };
}

let activityLogsTableReady = false;
async function ensureActivityLogsTable(conn) {
  if (activityLogsTableReady || !conn) return;
  try {
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS system_activity_logs (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        level VARCHAR(16) NOT NULL DEFAULT 'info',
        category VARCHAR(32) NOT NULL DEFAULT 'system',
        title VARCHAR(255) NOT NULL,
        message TEXT NULL,
        actor VARCHAR(255) NULL,
        meta TEXT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_activity_created (created_at),
        INDEX idx_activity_level (level)
      )
    `);
    activityLogsTableReady = true;
  } catch (err) {
    console.warn('ensureActivityLogsTable failed:', err?.message || err);
  }
}

// Cooldown map so repeated critical errors don't flood admin email
const _criticalAlertCooldown = new Map();
const CRITICAL_COOLDOWN_MS = 5 * 60 * 1000;

async function sendCriticalAlertEmail(env, conn, entry, { bypassCooldown = false } = {}) {
  const readEnv = (key) => env?.[key] || (typeof process !== 'undefined' && process.env?.[key]) || '';
  const smtpUser = readEnv('SMTP_USER');
  const smtpPass = String(readEnv('SMTP_PASS')).replace(/\s+/g, '');
  if (!smtpUser || !smtpPass) {
    return { ok: false, reason: 'smtp_unset', recipients: [] };
  }

  const key = `${entry.category}:${entry.title}`;
  const now = Date.now();
  const lastSent = _criticalAlertCooldown.get(key) || 0;
  if (!bypassCooldown && now - lastSent < CRITICAL_COOLDOWN_MS) {
    return { ok: false, reason: 'cooldown', recipients: [] };
  }
  _criticalAlertCooldown.set(key, now);

  let recipients = [];
  try {
    recipients = await resolveOrderNotifyEmails(env, conn);
  } catch (_) {}
  if (!recipients.length) {
    recipients = getSuperadminEmails(env);
  }
  if (!recipients.length) {
    return { ok: false, reason: 'no_recipients', recipients: [] };
  }

  const { from, replyTo } = buildSmtpSender(readEnv);
  const siteOrigin = String(readEnv('PUBLIC_SITE_ORIGIN') || 'https://onlinebigbazar.com').replace(/\/$/, '');
  const nowStr = new Date().toLocaleString('en-GB', { timeZone: 'Asia/Dhaka' }) + ' (BD)';
  const metaJson = entry.meta ? JSON.stringify(entry.meta, null, 2) : '';

  const subject = `[CRITICAL] Big Bazar Server Alert: ${String(entry.title || '').slice(0, 80)}`;
  const html = `<!DOCTYPE html>
<html><body style="margin:0;padding:24px;background:#f4f4f5;font-family:Arial,Helvetica,sans-serif">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:580px;margin:0 auto;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #fecaca">
    <tr><td style="background:#991b1b;padding:18px 22px;color:#ffffff">
      <div style="font-size:11px;font-weight:800;letter-spacing:0.12em;text-transform:uppercase;color:#fecaca">CRITICAL SERVER ALERT</div>
      <div style="font-size:18px;font-weight:800;margin-top:4px">${escapeEmailHtml(entry.title || 'Critical Event')}</div>
    </td></tr>
    <tr><td style="padding:20px 22px;color:#1f2937;font-size:14px;line-height:1.6">
      <div style="margin-bottom:12px"><strong>Category:</strong> ${escapeEmailHtml(entry.category || 'system')} &nbsp;|&nbsp; <strong>Time:</strong> ${escapeEmailHtml(nowStr)}</div>
      ${entry.actor ? `<div style="margin-bottom:12px"><strong>Actor:</strong> ${escapeEmailHtml(entry.actor)}</div>` : ''}
      ${entry.message ? `<div style="padding:12px 14px;border-radius:10px;background:#fef2f2;border:1px solid #fecaca;color:#7f1d1d;margin-bottom:14px">${escapeEmailHtml(entry.message)}</div>` : ''}
      ${metaJson ? `<pre style="background:#f8fafc;border:1px solid #e2e8f0;padding:12px;border-radius:8px;font-size:12px;overflow:auto">${escapeEmailHtml(metaJson)}</pre>` : ''}
      <div style="margin-top:18px"><a href="${siteOrigin}/admin" style="display:inline-block;background:#ce112d;color:#ffffff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:700;font-size:13px">Open Admin Activity Logs</a></div>
    </td></tr>
  </table>
</body></html>`;
  const text = `CRITICAL SERVER ALERT — ${entry.title}\nTime: ${nowStr}\nCategory: ${entry.category}\n${entry.message || ''}\n${metaJson}`.trim();

  try {
    const { sent, failed } = await deliverSmtpMailEach(readEnv, smtpUser, smtpPass, { from, replyTo, subject, html, text }, recipients);
    return { ok: sent.length > 0, sent, failed, recipients, reason: sent.length > 0 ? null : 'All recipients failed' };
  } catch (err) {
    console.error('critical alert email failed:', err?.message || err);
    return { ok: false, reason: err?.message || 'SMTP send failed', sent: [], failed: recipients, recipients };
  }
}

/**
 * Record a realtime server activity event and email admins automatically if level === 'critical'.
 */
async function logServerActivity(env, connOrNull, { level = 'info', category = 'system', title, message = '', actor = '', meta = null }) {
  try {
    const conn = connOrNull || getDb(env);
    await ensureActivityLogsTable(conn);
    const cleanLevel = ['info', 'warn', 'critical'].includes(level) ? level : 'info';
    const cleanCat = String(category || 'system').slice(0, 32);
    const cleanTitle = String(title || 'Server event').slice(0, 255);
    const cleanMsg = String(message || '').slice(0, 4000);
    const cleanActor = String(actor || '').slice(0, 255) || null;
    const metaStr = meta ? JSON.stringify(meta).slice(0, 4000) : null;
    await conn.execute(
      'INSERT INTO system_activity_logs (level, category, title, message, actor, meta) VALUES (?, ?, ?, ?, ?, ?)',
      [cleanLevel, cleanCat, cleanTitle, cleanMsg, cleanActor, metaStr]
    );
    if (cleanLevel === 'critical') {
      await sendCriticalAlertEmail(env, conn, {
        level: cleanLevel,
        category: cleanCat,
        title: cleanTitle,
        message: cleanMsg,
        actor: cleanActor,
        meta,
      });
    }
  } catch (err) {
    console.warn('logServerActivity failed:', err?.message || err);
  }
}

function resolveAdminRole(user, env) {
  const email = String(user?.email || '').trim().toLowerCase();
  if (email && getSuperadminEmails(env).includes(email)) return 'superadmin';
  return user?.role || 'admin';
}

/**
 * Check if request originates from Admin panel or explicitly requests fresh data.
 * Note: Do NOT treat generic browser Cache-Control: no-cache headers as admin cache bypass,
 * because catalog mutations already bump catalog_version immediately.
 */
const isAdminOrNoCache = async (c) => {
  const authHeader = c.req.header('Authorization');
  const { _admin, _t } = c.req.query();
  // Only bypass cache if the token is actually an admin token (not customer)
  let isAdminAuth = false;
  if (authHeader) {
    try {
      const token = authHeader.replace('Bearer ', '');
      const decoded = await jwtVerify(token, getJwtSecret(c));
      isAdminAuth = decoded.type === 'admin';
    } catch (_) {}
  }
  return !!(
    isAdminAuth ||
    _admin === 'true' ||
    _t
  );
};

/**
 * Check if the request is authenticated with a valid Admin JWT.
 * Used for authorization decisions (e.g. viewing draft/deleted products),
 * separate from cache-busting decisions.
 */
const isAdminUser = async (c) => {
  const authHeader = c.req.header('Authorization');
  if (!authHeader) return false;
  try {
    const token = authHeader.replace('Bearer ', '');
    const decoded = await jwtVerify(token, getJwtSecret(c));
    return decoded && decoded.type === 'admin';
  } catch (_) {
    return false;
  }
};

/**
 * Customer auth middleware — verifies JWT with type='customer'.
 * Attaches user info to context but does NOT require admin role.
 */
const requireCustomerAuth = async (c, next) => {
  const token = c.req.header('Authorization')?.replace('Bearer ', '');
  if (!token) return c.json({ error: 'Authentication required' }, 401);
  try {
    const secret = getJwtSecret(c);
    const decoded = await jwtVerify(token, secret);
    if (decoded.type !== 'customer') return c.json({ error: 'Customer auth required' }, 403);
    c.set('customer', decoded);
    await next();
  } catch (err) {
    return c.json({ error: 'Invalid or expired token' }, 401);
  }
};

/**
 * Optional customer auth — attaches user info if present, but doesn't block.
 * Used on routes like POST /orders where login is optional.
 */
const optionalCustomerAuth = async (c, next) => {
  const token = c.req.header('Authorization')?.replace('Bearer ', '');
  if (token) {
    try {
      const secret = getJwtSecret(c);
      const decoded = await jwtVerify(token, secret);
      if (decoded.type === 'customer') {
        c.set('customer', decoded);
      }
    } catch (_) { /* Ignore invalid tokens for optional auth */ }
  }
  await next();
};

// Health check endpoint
app.get('/health', async (c) => {
  try {
    const conn = getDb(c.env);
    const r = await conn.execute('SELECT 1 as ok');
    const revealSchema = await isAdminUser(c);
    let tables = [];
    let tablesCount = undefined;
    if (revealSchema) {
      try {
        const t = await conn.execute('SHOW TABLES');
        tables = Array.isArray(t) ? t.map((row) => Object.values(row)[0]) : [];
        tablesCount = tables.length;
      } catch (_) {}
    }

    const body = {
      status: 'ok',
      database: 'connected',
      db_response: r[0],
    };
    // Strip table inventory in production for anonymous callers.
    if (revealSchema) {
      body.tables_count = tablesCount;
      body.tables = tables;
    }
    return c.json(body);
  } catch (err) {
    return c.json({
      status: 'error',
      database: 'disconnected',
      message: err.message,
      code: err.code || 'UNKNOWN_ERROR'
    }, 500);
  }
});

// ============================================
// IMAGE CDN ENDPOINT — zero database queries, instant static asset delivery
// ============================================
const IMG_EXT_RE = /\.(jpe?g|png|webp)$/i;
/** Allowlisted image filename / id segment (no path separators or traversal). */
const SAFE_IMG_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/;

/** Resolve fileName under baseDir; null if traversal / absolute / unsafe name. */
function safePathUnder(pathMod, baseDir, fileName) {
  const name = String(fileName || '');
  if (!SAFE_IMG_NAME_RE.test(name)) return null;
  if (name.includes('..') || /%2e/i.test(name) || name.includes('/') || name.includes('\\')) return null;
  const resolved = pathMod.resolve(baseDir, name);
  const rel = pathMod.relative(pathMod.resolve(baseDir), resolved);
  if (!rel || rel.startsWith('..') || pathMod.isAbsolute(rel)) return null;
  return resolved;
}

/** Sniff image magic bytes; returns image/jpeg|png|webp or null (rejects SVG/HTML). */
function sniffImageMime(buf) {
  if (!buf || buf.length < 12) return null;
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  const riff = String.fromCharCode(b[0], b[1], b[2], b[3]);
  const webp = String.fromCharCode(b[8], b[9], b[10], b[11]);
  if (riff === 'RIFF' && webp === 'WEBP') return 'image/webp';
  return null;
}

/** Lost Hostinger upload ids → static files already live at /img/subcats/ */
const UPLOAD_ID_TO_SUBCAT_STATIC = {
  'up-d2d8d9bb9e994d11': '/img/subcats/STITCHED-COTTON-THREE-PIECE.jpg',
  'up-5aad3564db464f07': '/img/subcats/PARSHI.jpg',
  'up-d261e7532265425f': '/img/subcats/SAREE.jpg',
  'up-74c647d7e4614b8c': '/img/subcats/WESTERN-2-PIECE.jpg',
};

const SUBCAT_ID_TO_STATIC = {
  'Stiched-Coton-Three-Piece': '/img/subcats/STITCHED-COTTON-THREE-PIECE.jpg',
  'Three-Piece': '/img/subcats/STITCHED-COTTON-THREE-PIECE.jpg',
  Parshi: '/img/subcats/PARSHI.jpg',
  Pparshi: '/img/subcats/PARSHI.jpg',
  Saree: '/img/subcats/SAREE.jpg',
  'Two-piece': '/img/subcats/WESTERN-2-PIECE.jpg',
  Kurti: '/img/subcats/KURTI.jpg',
  'Kurti-&-Tops': '/img/subcats/KURTI.jpg',
  'Kurti-Tops': '/img/subcats/KURTI.jpg',
  'Party-Three-Piece': '/img/subcats/Party-Three-Piece.jpg',
};

app.get('/img/:id', async (c) => {
  let rawId = String(c.req.param('id') || '');
  try {
    rawId = decodeURIComponent(rawId);
  } catch {
    return c.json({ error: 'Invalid image id' }, 400);
  }
  // Reject path traversal / absolute / encoded-dot tricks before any disk read.
  if (
    !rawId ||
    rawId.includes('..') ||
    /%2e/i.test(rawId) ||
    rawId.includes('/') ||
    rawId.includes('\\') ||
    rawId.startsWith('.') ||
    !SAFE_IMG_NAME_RE.test(rawId)
  ) {
    return c.json({ error: 'Invalid image id' }, 400);
  }
  const hadExt = IMG_EXT_RE.test(rawId);
  // Strip extension so KV / DB lookups use the bare upload or product id
  const id = hadExt ? rawId.replace(IMG_EXT_RE, '') : rawId;
  if (!SAFE_IMG_NAME_RE.test(id)) {
    return c.json({ error: 'Invalid image id' }, 400);
  }
  const kv = c.env?.BIGBAZAR_CACHE;

  // 0. MySQL media_assets — permanent store (Hostinger redeploy-safe)
  try {
    const conn = getDb(c.env);
    const asset = await loadMediaAsset(conn, id);
    if (asset) {
      return new Response(asset.data, {
        headers: {
          'Content-Type': asset.mimeType,
          'Cache-Control': 'public, max-age=86400, s-maxage=604800, stale-while-revalidate=604800',
        }
      });
    }
  } catch (err) {
    console.warn('media_assets read:', err?.message || err);
  }

  // 0b. Known subcategory uploads that never landed in DB/disk → static files
  if (UPLOAD_ID_TO_SUBCAT_STATIC[id]) {
    return c.redirect(UPLOAD_ID_TO_SUBCAT_STATIC[id], 302);
  }

  // 0c. Disk cache (uploads/ + dist/ + public/) — path-traversal safe
  try {
    const fs = await import('fs');
    const path = await import('path');
    const baseDirs = [
      path.resolve(process.cwd(), 'uploads', 'api', 'img'),
      path.resolve(process.cwd(), 'dist', 'api', 'img'),
      path.resolve(process.cwd(), 'public', 'api', 'img'),
    ];
    const names = hadExt
      ? [rawId]
      : [`${id}.webp`, `${id}.jpg`, `${id}.jpeg`, `${id}.png`];
    for (const dir of baseDirs) {
      for (const name of names) {
        const file = safePathUnder(path, dir, name);
        if (!file) continue;
        if (!fs.existsSync(file) || !fs.statSync(file).isFile()) continue;
        const buf = fs.readFileSync(file);
        const ext = path.extname(file).toLowerCase();
        const mimeType =
          ext === '.png' ? 'image/png'
          : ext === '.webp' ? 'image/webp'
          : 'image/jpeg';
        return new Response(buf, {
          headers: {
            'Content-Type': mimeType,
            'Cache-Control': 'public, max-age=86400, s-maxage=604800, stale-while-revalidate=604800',
          }
        });
      }
    }
  } catch (_) {}

  // 1. Try KV for ANY id (up-* uploads and legacy product-id keys)
  if (kv) {
    try {
      const cached = await kv.get(`img:${id}`, { type: 'arrayBuffer' });
      if (cached) {
        let mimeType = 'image/jpeg';
        try {
          const storedType = await kv.get(`img_type:${id}`);
          if (storedType) mimeType = storedType;
        } catch (_) {}
        return new Response(cached, {
          headers: {
            'Content-Type': mimeType,
            'Cache-Control': 'public, max-age=86400, s-maxage=604800, stale-while-revalidate=604800',
            'CDN-Cache-Control': 'max-age=604800',
            'Cloudflare-CDN-Cache-Control': 'max-age=604800',
          }
        });
      }
    } catch (_) {}
  }

  // 2. Product id → resolve real image_url from DB (Cloudinary / up-* / data URI)
  //    Skip circular self-refs like /api/img/{this-same-id}
  try {
    const conn = getDb(c.env);
    const rows = await conn.execute(
      'SELECT image_url, images FROM products WHERE id = ? LIMIT 1',
      [id]
    );
    if (rows?.[0]) {
      let imgs = [];
      try {
        imgs = typeof rows[0].images === 'string' ? JSON.parse(rows[0].images) : (rows[0].images || []);
      } catch (_) {}
      const candidates = [rows[0].image_url, ...(Array.isArray(imgs) ? imgs : [])].filter(
        (u) => typeof u === 'string' && u.length > 2
      );

      for (const url of candidates) {
        // Ignore circular /api/img/{this id}
        if (url === `/api/img/${id}` || url === `/img/${id}`) continue;
        if (url.startsWith('http://') || url.startsWith('https://')) {
          if (/instagram\.com|instagr\.am/i.test(url)) continue;
          return c.redirect(url, 302);
        }
        if (url.startsWith('/api/img/up-') || url.startsWith('/img/up-')) {
          const upId = url.split('/').pop();
          return c.redirect(`/api/img/${upId}`, 302);
        }
        if (url.startsWith('data:image/')) {
          const m = url.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
          if (m) {
            const binary = Uint8Array.from(atob(m[2]), (ch) => ch.charCodeAt(0));
            return new Response(binary, {
              headers: {
                'Content-Type': m[1],
                'Cache-Control': 'public, max-age=3600',
              }
            });
          }
        }
      }
    }
  } catch (err) {
    console.error('img resolve error:', err?.message || err);
  }

  // 3. Legacy static product assets under /api/img/*.(webp|jpg)
  //    Prefer webp for new product uploads; never re-append if already extended.
  if (!hadExt) {
    return c.redirect(`/api/img/${id}.webp`, 302);
  }
  // If .webp miss fell through here with extension already present → try sibling .jpg once
  if (/\.webp$/i.test(rawId)) {
    const jpgId = rawId.replace(/\.webp$/i, '.jpg');
    return c.redirect(`/api/img/${jpgId}`, 302);
  }
  return c.json({ error: 'Image not found' }, 404);
});

// ============================================
// SETTINGS IMAGE CDN ENDPOINT — zero database queries, instant static asset delivery
// ============================================
app.get('/settings-img/:type/:id', async (c) => {
  const type = c.req.param('type'); // 'subcat' or 'slide'
  const id = decodeURIComponent(c.req.param('id'));

  if (type === 'slide') {
    return c.redirect(`/img/slides/${id}.jpg`, 301);
  }
  if (type === 'subcat') {
    if (SUBCAT_ID_TO_STATIC[id]) {
      return c.redirect(SUBCAT_ID_TO_STATIC[id], 302);
    }
    const safeId = id.replace(/[^a-zA-Z0-9-_]/g, '_');
    return c.redirect(`/img/subcats/${safeId}.jpg`, 301);
  }

  return c.json({ error: 'Unknown image type' }, 404);
});

// ============================================
// AUTH ROUTES
// ============================================

let _customersTableEnsured = false;
async function ensureCustomersTable(conn) {
  if (_customersTableEnsured) return;
  try {
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS customers (
        id VARCHAR(64) PRIMARY KEY,
        name VARCHAR(255) NULL,
        email VARCHAR(255) NULL UNIQUE,
        mobile VARCHAR(40) NOT NULL UNIQUE,
        password_hash VARCHAR(255) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);
    _customersTableEnsured = true;
  } catch (err) {
    console.warn('ensureCustomersTable:', err?.message || err);
  }
}

app.post('/auth/register', async (c) => {
  if (!(await checkRateLimitKV(c, 'register', 3, 60000))) {
    return c.json({ error: 'Too many registration attempts. Please try again after a minute.' }, 429);
  }

  const { name, email, mobile, password } = await c.req.json();
  if (!mobile || !password) return c.json({ error: 'Mobile and Password are required' }, 400);

  const conn = getDb(c.env);
  await ensureCustomersTable(conn);
  const id = crypto.randomUUID();
  const hash = await bcrypt.hash(password, 10);

  try {
    await conn.execute(
      'INSERT INTO customers (id, name, email, mobile, password_hash) VALUES (?, ?, ?, ?, ?)',
      [id, name || null, email || null, mobile, hash]
    );

    const regSecret = getJwtSecret(c);
    const token = await jwtSign({ id, mobile, type: 'customer' }, regSecret, { expiresIn: '30d' });
    return c.json({
      session: { access_token: token, user: { id, name, email, mobile } },
      user: { id, name, email, mobile }
    });
  } catch (err) {
    if (err.message.includes('Duplicate entry')) return c.json({ error: 'Email or Mobile already exists' }, 400);
    return c.json({ error: err.message }, 500);
  }
});

app.post('/auth/login', async (c) => {
  try {
    if (!(await checkRateLimitKV(c, 'login', 5, 60000))) {
      return c.json({ error: 'Too many login attempts. Please try again after a minute.' }, 429);
    }

    let body = {};
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }

    const { email, mobile, password } = body;
    const identifier = (email || mobile || '').toString().trim();
    if (!identifier || !password) {
      return c.json({ error: 'Identifier and Password are required' }, 400);
    }

    if (!c.env?.JWT_SECRET && !(typeof process !== 'undefined' && process.env?.JWT_SECRET)) {
      return c.json({
        error: 'Server misconfigured: JWT_SECRET is missing in Cloudflare Pages environment variables.'
      }, 500);
    }
    const jwtSecret = getJwtSecret(c);

    const conn = getDb(c.env);
    await ensureAdminGoogleIdColumn(conn);

    // Check Admin
    const adminEmail =
      identifier === 'admin' || identifier === 'admin@bigbazar.com'
        ? 'admin@bigbazar.com'
        : identifier;
    const admins = await conn.execute(
      'SELECT * FROM admin_users WHERE email = ? OR email = ?',
      [adminEmail, identifier]
    );
    const adminRows = Array.isArray(admins) ? admins : (admins?.rows || []);

    if (adminRows.length > 0) {
      const user = adminRows[0];
      const cleanInput = String(password).trim();
      const cleanHash = String(user.password_hash || user.password || '').trim();

      if (!cleanHash) {
        return c.json({ error: 'Admin password is not set in database.' }, 500);
      }

      let valid = false;
      try {
        valid = await bcrypt.compare(cleanInput, cleanHash);
      } catch (bcryptErr) {
        console.error('bcrypt.compare failed:', bcryptErr);
        return c.json({
          error: 'Password hash in database is invalid. Reset admin password_hash (bcrypt).'
        }, 500);
      }
      if (!valid) {
        runInBackground(c, () =>
          logServerActivity(c.env, conn, {
            level: 'warn',
            category: 'auth',
            title: 'Failed admin login attempt',
            message: 'Incorrect password submitted for admin login.',
            actor: user.email,
          })
        );
        return c.json({ error: 'Incorrect password. Please try again.' }, 401);
      }

      // Password login only after the admin has proven they own the email via Google.
      // Bootstrap superadmins (SUPERADMIN_EMAILS env) are exempt so the owner can't be locked out.
      const isBootstrapSuperadmin = getSuperadminEmails(c.env).includes(
        String(user.email || '').trim().toLowerCase()
      );
      if (!user.email_verified_at && !isBootstrapSuperadmin) {
        return c.json({
          error: 'Please verify your email first: use "Continue with Google" once with this Gmail. After that, password login will work.',
          code: 'ADMIN_EMAIL_UNVERIFIED',
        }, 403);
      }

      const role = resolveAdminRole(user, c.env);
      // Persist bootstrap role so Superadmin panel / managers APIs keep working
      if (role === 'superadmin' && user.role !== 'superadmin') {
        try {
          await conn.execute('UPDATE admin_users SET role = ? WHERE id = ?', [
            'superadmin',
            user.id,
          ]);
        } catch (_) {
          /* role column may be missing on older DBs — JWT still carries superadmin */
        }
      }

      const token = await jwtSign(
        { id: user.id, email: user.email, type: 'admin', role },
        jwtSecret,
        { expiresIn: '30d' }
      );
      runInBackground(c, () =>
        logServerActivity(c.env, conn, {
          level: 'info',
          category: 'auth',
          title: `Admin signed in (${role})`,
          message: 'Password login succeeded.',
          actor: user.email,
        })
      );

      return c.json({
        session: {
          access_token: token,
          user: {
            id: user.id,
            name: 'Admin',
            email: user.email,
            type: 'admin',
            role
          }
        },
        user: {
          id: user.id,
          name: 'Admin',
          email: user.email,
          type: 'admin',
          role
        }
      });
    }

    // Check Customer — guard against missing table
    let customers = [];
    try {
      const customerRes = await conn.execute(
        'SELECT * FROM customers WHERE email = ? OR mobile = ?',
        [identifier, identifier]
      );
      customers = Array.isArray(customerRes) ? customerRes : (customerRes?.rows || []);
    } catch (dbErr) {
      if (
        dbErr.message?.includes("doesn't exist") ||
        dbErr.message?.includes('Table')
      ) {
        return c.json({ error: 'No account found with this email or mobile.' }, 401);
      }
      throw dbErr;
    }
    if (customers.length === 0) {
      return c.json({ error: 'No account found with this email or mobile.' }, 401);
    }

    const user = customers[0];
    const customerHash = String(user.password_hash || '').trim();
    if (!customerHash) {
      return c.json({ error: 'Incorrect password. Please try again.' }, 401);
    }

    let valid = false;
    try {
      valid = await bcrypt.compare(String(password), customerHash);
    } catch {
      return c.json({ error: 'Incorrect password. Please try again.' }, 401);
    }
    if (!valid) return c.json({ error: 'Incorrect password. Please try again.' }, 401);

    const token = await jwtSign(
      { id: user.id, mobile: user.mobile, type: 'customer' },
      jwtSecret,
      { expiresIn: '30d' }
    );
    return c.json({
      session: {
        access_token: token,
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          mobile: user.mobile
        }
      },
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        mobile: user.mobile
      }
    });
  } catch (err) {
    console.error('Login error:', err);
    return c.json({ error: err.message || 'Login failed' }, 500);
  }
});

app.get('/auth/session', requireAuth, async (c) => {
  let user = c.get('user');
  // Refresh admin role from DB / bootstrap list so Superadmin tab appears without stale JWT role
  if (user?.type === 'admin') {
    let row = null;
    try {
      const conn = getDb(c.env);
      await ensureAdminGoogleIdColumn(conn);
      if (user.id) {
        const rows = await conn.execute(
          'SELECT email, role, email_verified_at FROM admin_users WHERE id = ? LIMIT 1',
          [user.id]
        );
        row = Array.isArray(rows) ? rows[0] : rows?.rows?.[0];
      }
    } catch (_) {
      user = { ...user, role: resolveAdminRole(user, c.env) };
    }

    if (row) {
      // Removed or never-verified admins lose their old 30-day session on next load
      const isBootstrapSuperadmin = getSuperadminEmails(c.env).includes(
        String(row.email || '').trim().toLowerCase()
      );
      if (!row.email_verified_at && !isBootstrapSuperadmin) {
        return c.json({ error: 'Admin email not verified', code: 'ADMIN_EMAIL_UNVERIFIED' }, 401);
      }
      user = { ...user, email: row.email || user.email, role: resolveAdminRole(row, c.env) };
    } else if (user.id) {
      return c.json({ error: 'Admin account no longer exists' }, 401);
    }
  }
  return c.json({
    session: {
      user,
      access_token: c.req.header('Authorization')?.replace('Bearer ', ''),
    },
  });
});

// Stub — 2FA pending codes (feature removed; kept so Admin.jsx doesn't 404)
app.get('/auth/pending-codes', requireAuth, async (c) => {
  return c.json({ codes: [] });
});

// ============================================
// PRODUCT ROUTES
// ============================================

const parseProductRow = (row) => {
  if (!row) return null;
  const tryParse = (val) => {
    try { return typeof val === 'string' ? JSON.parse(val) : val; } catch (e) { return []; }
  };
  return {
    ...row,
    images: tryParse(row.images),
    available_sizes: tryParse(row.available_sizes),
    available_colors: tryParse(row.available_colors),
    is_sale: !!row.is_sale,
    is_hot: !!row.is_hot,
    is_new: !!row.is_new,
    is_sold_out: !!row.is_sold_out,
    is_deleted: !!row.is_deleted,
    is_exclusive: !!row.is_exclusive
  };
};

/**
 * Lightweight product row parser for listings — replaces heavy base64
 * image data with CDN URLs. Never invent /api/img/{productId} for missing
 * static JPGs — that 301s to /img/products/{id}.jpg and breaks storefront.
 */
const parseProductRowLite = (row) => {
  if (!row) return null;
  const tryParse = (val) => {
    try { return typeof val === 'string' ? JSON.parse(val) : val; } catch (e) { return []; }
  };
  const parsedImages = tryParse(row.images);
  const rawImageUrl = row.image_url;
  // Only product-scoped CDN path when we intentionally map data: blobs → /api/img/:id
  // (GET /img/:id will resolve real Cloudinary/KV/DB bytes). Prefer keeping real remote URLs.
  const cdnUrl = row.id ? `/api/img/${row.id}` : null;

  const isUsableUrl = (u) =>
    typeof u === 'string' &&
    u.length > 0 &&
    !u.startsWith('data:') &&
    !/^https?:\/\/(www\.)?instagram\.com\//i.test(u) &&
    !/^https?:\/\/(www\.)?instagr\.am\//i.test(u);

  let finalImageUrl = null;
  if (isUsableUrl(rawImageUrl)) {
    finalImageUrl = rawImageUrl;
  } else if (rawImageUrl && rawImageUrl.startsWith('data:') && cdnUrl) {
    finalImageUrl = cdnUrl;
  } else if (Array.isArray(parsedImages) && parsedImages.length > 0) {
    const first = parsedImages.find(img => isUsableUrl(img));
    if (first) finalImageUrl = first;
    else if (typeof parsedImages[0] === 'string' && parsedImages[0].startsWith('data:') && cdnUrl) {
      finalImageUrl = cdnUrl;
    }
  }

  const finalImages = Array.isArray(parsedImages) && parsedImages.length > 0
    ? parsedImages
        .map(img => {
          if (isUsableUrl(img)) return img;
          if (typeof img === 'string' && img.startsWith('data:') && cdnUrl) return cdnUrl;
          return null;
        })
        .filter(Boolean)
    : (finalImageUrl ? [finalImageUrl] : []);

  const rawColors = tryParse(row.available_colors);
  const cleanColors = Array.isArray(rawColors) ? rawColors.map(c => {
    if (typeof c === 'object' && c !== null && typeof c.image === 'string' && c.image.startsWith('data:') && cdnUrl) {
      return { ...c, image: cdnUrl };
    }
    return c;
  }) : rawColors;

  return {
    ...row,
    image_url: finalImageUrl || null,
    images: finalImages,
    available_sizes: tryParse(row.available_sizes),
    available_colors: cleanColors,
    is_sale: !!row.is_sale,
    is_hot: !!row.is_hot,
    is_new: !!row.is_new,
    is_sold_out: !!row.is_sold_out,
    is_deleted: !!row.is_deleted,
    is_exclusive: !!row.is_exclusive
  };
};

/**
 * Transforms heavy base64 strings in site_settings into fast CDN URLs.
 * Shrinks /api/settings response payload from 2.6 MB down to 3.5 KB!
 */
function transformSettingsLite(settings) {
  if (!settings || typeof settings !== 'object') return settings;
  const clean = { ...settings };
  if (clean.subcategories && typeof clean.subcategories === 'object') {
    const transformed = {};
    for (const [cat, list] of Object.entries(clean.subcategories)) {
      if (Array.isArray(list)) {
        transformed[cat] = list.map(s => {
          if (!s || typeof s !== 'object') return s;
          let image_url = s.image_url;
          // Only remap empty / data: URLs to static. Keep real /api/img/up-* (now DB-backed).
          if (SUBCAT_ID_TO_STATIC[s.id]) {
            const url = typeof image_url === 'string' ? image_url : '';
            if (!url || url.startsWith('data:')) {
              image_url = SUBCAT_ID_TO_STATIC[s.id];
            } else if (url.includes('/api/img/up-')) {
              const upId = url.split('/').pop()?.replace(/\.(jpe?g|png|webp)$/i, '');
              if (upId && UPLOAD_ID_TO_SUBCAT_STATIC[upId]) {
                image_url = UPLOAD_ID_TO_SUBCAT_STATIC[upId];
              }
            }
          }
          if (typeof image_url === 'string' && image_url.startsWith('data:')) {
            return { ...s, image_url: `/api/settings-img/subcat/${encodeURIComponent(s.id)}` };
          }
          return image_url !== s.image_url ? { ...s, image_url } : s;
        });
      } else {
        transformed[cat] = list;
      }
    }
    clean.subcategories = transformed;
  }
  if (Array.isArray(clean.main_slides)) {
    clean.main_slides = clean.main_slides.map((slide, idx) => {
      if (slide && typeof slide.image === 'string' && slide.image.startsWith('data:')) {
        return { ...slide, image: `/api/settings-img/slide/${encodeURIComponent(slide.id || idx)}` };
      }
      return slide;
    });
  }
  return clean;
}

/**
 * Event-Driven Cache Priming (Pre-warming):
 * Generates the default home listing & settings in the background
 * immediately when Admin makes any changes, ensuring customers hit 100% cache.
 */
async function prewarmCatalogCache(c) {
  try {
    const conn = getDb(c.env);
    const ver = await getCatalogVersion(c);
    
    // 1. Prewarm default home products (status=published, page 0, limit 12)
    const selectFields = 'id, serial_no, created_at, name, price, original_price, description, category, subcategory, video_url, status, is_sale, is_hot, is_new, is_sold_out, is_deleted, available_sizes, available_colors, stock_count, is_exclusive, images, image_url, platform_id';
    const whereSql = " WHERE status = 'published' AND (is_deleted = 0 OR is_deleted IS NULL)";
    const querySql = `SELECT ${selectFields} FROM products${whereSql} ORDER BY is_hot DESC, created_at DESC LIMIT 12 OFFSET 0`;
    
    const rows = await conn.execute(querySql);
    const countRes = await conn.execute(`SELECT COUNT(*) as total FROM products${whereSql}`);
    const total = countRes[0]?.total || rows.length;
    const defaultProductsData = { data: rows.map(parseProductRowLite), count: total };
    
    const defaultParams = new URLSearchParams();
    defaultParams.set('status', 'published');
    defaultParams.set('page', '0');
    defaultParams.set('limit', '12');
    defaultParams.set('order_by', 'created_at');
    defaultParams.set('ascending', 'false');
    
    await kvSet(c, `cache:${ver}:products:${defaultParams.toString()}`, defaultProductsData, 86400);

    // 2. Prewarm settings (transformed lite)
    const settingsRes = await conn.execute("SELECT `key`, value FROM site_settings WHERE `key` NOT LIKE 'ping:%' AND `key` NOT LIKE 'rl:%' AND `key` NOT LIKE 'site_visitors%'");
    const settings = {};
    settingsRes.forEach(r => {
      try { settings[r.key] = typeof r.value === 'string' ? JSON.parse(r.value) : r.value; } catch(e) { settings[r.key] = r.value; }
    });
    const liteSettings = transformSettingsLite(settings);
    await kvSet(c, `cache:${ver}:settings`, { data: liteSettings }, 86400);
  } catch (err) {
    console.error('Prewarm background error:', err);
  }
}

// Map of subcategories & exact keywords for resilient searching & counting
const SUB_KEYWORDS_MAP = {
  'panjabi': ['panjabi', 'punjabi', 'পাঞ্জাবি', 'পাঞ্জাবী', 'kabli', 'কাবলি'],
  'panjabi/pajama': ['panjabi', 'punjabi', 'পাঞ্জাবি', 'পাঞ্জাবী', 'kabli', 'কাবলি', 'pajama'],
  'formal shirt': ['formal shirt', 'ফরমাল শার্ট', 'dress shirt'],
  'formal wear': ['formal shirt', 'ফরমাল শার্ট', 'dress shirt'],
  'casual wear': ['polo', 't-shirt', 'tshirt', 't shirt', 'টি-শার্ট', 'পোলো'],
  'jeans/trousers': ['jeans', 'trouser', 'trousers', 'pant', 'pants', 'জিন্স', 'প্যান্ট', 'ট্রাউজার'],
  'sari': ['sari', 'saree', 'শাড়ি', 'শাড়ি', 'jamdani', 'কাটান', 'কাতান'],
  'three-piece': ['three-piece', 'three piece', '3 piece', '3-piece', 'থ্রি-পিস', 'থ্রি পিস', 'salwar'],
  'three-piece/salwar': ['three-piece', 'three piece', '3 piece', '3-piece', 'থ্রি-পিস', 'থ্রি পিস', 'salwar'],
  'borka/abaya/hijab': ['borka', 'abaya', 'hijab', 'বোরকা', 'আবায়া', 'হিজাব', 'khimar'],
  'western': ['western', 'tunic', 'ওয়েস্টার্ন'],
  'frock/dress': ['frock', 'dress', 'ফ্রক', 'ড্রেস'],
  'polo/t-shirt': ['polo', 't-shirt', 'tshirt', 't shirt', 'টি-শার্ট', 'পোলো'],
  'shirt/trouser': ['shirt', 'trouser', 'pant', 'শার্ট', 'ট্রাউজার', 'প্যান্ট'],
  'lehenga/gown': ['lehenga', 'gown', 'লেহেঙ্গা', 'গাউন'],
};

/**
 * Bangla shoppers type native terms; product names are mostly English.
 * Expand common Bangla/romanized queries into English tokens so LIKE matches.
 */
const SEARCH_SYNONYMS = {
  'শাড়ি': ['saree', 'sari', 'sharee'],
  'শাড়ি': ['saree', 'sari', 'sharee'],
  'শারি': ['saree', 'sari', 'sharee'],
  'থ্রি পিস': ['three-piece', 'three piece', '3 piece', 'threepiece'],
  'থ্রিপিস': ['three-piece', 'three piece', '3 piece'],
  'থ্রি-পিস': ['three-piece', 'three piece', '3 piece'],
  'পাঞ্জাবি': ['panjabi', 'punjabi'],
  'পাঞ্জাবী': ['panjabi', 'punjabi'],
  'কুর্তি': ['kurti', 'kurta'],
  'শার্ট': ['shirt'],
  'ব্লেজার': ['blazer'],
  'ফারসি': ['parshi', 'farsi'],
  'পারশি': ['parshi', 'farsi'],
  'বোরকা': ['borka', 'burkha', 'abaya'],
  'হিজাব': ['hijab'],
  'জিন্স': ['jeans'],
  'প্যান্ট': ['pant', 'pants', 'trouser'],
  'গাউন': ['gown'],
  'লেহেঙ্গা': ['lehenga'],
  'ফ্রক': ['frock', 'dress'],
  'টি-শার্ট': ['t-shirt', 'tshirt', 'polo'],
  'পোলো': ['polo', 't-shirt'],
};

const CATEGORY_ALIAS_MAP = {
  'Men': ['Men', 'ছেলেদের'],
  'Women': ['Women', 'মেয়েদের'],
  'Kids (Boys)': ['Kids (Boys)', 'বাচ্চাদের (ছেলে)'],
  'Kids (Girls)': ['Kids (Girls)', 'বাচ্চাদের (মেয়ে)'],
  // Bare "Kids" / Bangla umbrella — previously returned zero products
  'Kids': ['Kids (Boys)', 'Kids (Girls)', 'বাচ্চাদের (ছেলে)', 'বাচ্চাদের (মেয়ে)', 'Kids'],
  'বাচ্চাদের': ['Kids (Boys)', 'Kids (Girls)', 'বাচ্চাদের (ছেলে)', 'বাচ্চাদের (মেয়ে)'],
};

function expandSearchTerms(raw) {
  const q = String(raw || '').trim();
  if (!q) return [];
  const terms = new Set([q]);
  const lower = q.toLowerCase();
  for (const [key, aliases] of Object.entries(SEARCH_SYNONYMS)) {
    if (q.includes(key) || lower.includes(key.toLowerCase())) {
      aliases.forEach((a) => terms.add(a));
    }
  }
  // Cap to keep SQL OR lists bounded
  return [...terms].slice(0, 8);
}

function resolveCategoryAliases(catList) {
  const allCats = new Set();
  catList.forEach((c) => {
    const mapped = CATEGORY_ALIAS_MAP[c];
    if (mapped) mapped.forEach((m) => allCats.add(m));
    else allCats.add(c);
  });
  return [...allCats];
}

// ── Subcategory Counts Endpoint ──
app.get('/products/subcategory-counts', async (c) => {
  if (!(await checkRateLimitKV(c, 'subcounts', 60, 60000))) {
    return c.json({ error: 'Too many requests' }, 429);
  }
  const isNoCache = await isAdminOrNoCache(c);
  const { category = '' } = c.req.query();
  const ver = await getCatalogVersion(c);
  const cacheKey = `cache:${ver}:subcounts:v2:${category}`;

  if (!isNoCache) {
    const cached = await kvGet(c, cacheKey);
    if (cached) {
      c.header('Cache-Control', 'public, max-age=60, s-maxage=300, stale-while-revalidate=600');
      c.header('X-Cache-Status', 'HIT');
      return c.json(cached);
    }
  }

  const conn = getDb(c.env);
  let sql = `SELECT id, name, price, category, subcategory, images, image_url, created_at FROM products
             WHERE status = 'published' AND (is_deleted = 0 OR is_deleted IS NULL)`;
  const params = [];
  if (category && category !== 'All') {
    const catList = category.split(',').map(c => c.trim()).filter(Boolean);
    const cats = resolveCategoryAliases(catList);
    sql += ` AND category IN (${cats.map(() => '?').join(',')})`;
    params.push(...cats);
  }
  sql += ' ORDER BY created_at DESC';
  const products = await conn.execute(sql, params);

  const extractFirstImage = (p) => {
    if (p.image_url && typeof p.image_url === 'string' && p.image_url.trim()) return p.image_url.trim();
    if (Array.isArray(p.images) && p.images[0]) {
      return typeof p.images[0] === 'string' ? p.images[0] : (p.images[0]?.url || '');
    }
    if (typeof p.images === 'string' && p.images.trim().startsWith('[')) {
      try {
        const parsed = JSON.parse(p.images);
        if (Array.isArray(parsed) && parsed[0]) {
          return typeof parsed[0] === 'string' ? parsed[0] : (parsed[0]?.url || '');
        }
      } catch (_) {}
    }
    return '';
  };

  // Calculate counts & latest uploaded product per subcategory (rows already ordered newest-first)
  const countsMap = {};
  const latestMap = {};
  const recordMatch = (key, p) => {
    countsMap[key] = (countsMap[key] || 0) + 1;
    if (!latestMap[key]) {
      const img = extractFirstImage(p);
      latestMap[key] = {
        id: p.id,
        name: p.name || '',
        price: Number(p.price) || 0,
        image_url: img,
        created_at: p.created_at || null,
      };
    }
  };

  products.forEach(p => {
    const subCol = p.subcategory ? p.subcategory.trim() : '';
    const catCol = p.category ? p.category.trim() : '';
    const nameLower = (p.name || '').toLowerCase();

    if (subCol) {
      recordMatch(subCol, p);
      if (catCol) recordMatch(`${catCol}::${subCol}`, p);
    }

    // Check keyword map matches
    for (const [subKey, keywords] of Object.entries(SUB_KEYWORDS_MAP)) {
      if (keywords.some(kw => nameLower.includes(kw))) {
        const normKey = subKey.charAt(0).toUpperCase() + subKey.slice(1);
        if (!subCol || subCol.toLowerCase() !== subKey) {
          recordMatch(normKey, p);
          if (catCol) recordMatch(`${catCol}::${normKey}`, p);
        }
      }
    }
  });

  const res = Object.entries(countsMap).map(([subcategory, count]) => ({
    subcategory,
    count,
    latest_at: latestMap[subcategory]?.created_at || null,
    latest_product: latestMap[subcategory] || null,
  }));
  const responseData = { data: res };
  if (isNoCache) {
    c.header('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    c.header('Pragma', 'no-cache');
    c.header('Expires', '0');
  } else {
    runInBackground(c, () => kvSet(c, cacheKey, responseData, 86400));
    c.header('Cache-Control', 'public, max-age=60, s-maxage=300, stale-while-revalidate=600');
    c.header('X-Cache-Status', 'MISS');
  }
  return c.json(responseData);
});

app.get('/products', async (c) => {
  const ip = getRateLimitIp(c);
  if (!checkRateLimit(ip, 'products', 300, 60000)) {
    return c.json({ error: 'Too many requests' }, 429);
  }

  const isNoCache = await isAdminOrNoCache(c);
  const isAdmin = await isAdminUser(c);
  const { status, category, subcategory, search, page = 0, limit = 12, id, ids, order_by = 'created_at', ascending = 'false' } = c.req.query();

  // Public: always published only (ignore client ?status=draft|pending). Admins keep JWT filters.
  const effectiveStatus = isAdmin
    ? (status || null)
    : 'published';
  
  const pageNum = Math.max(0, parseInt(page) || 0);
  const limitNum = Math.max(1, Math.min(parseInt(limit) || 12, 100));

  // Sanitize cache key to prevent bot cache-busting / draft-cache poisoning
  const safeParams = new URLSearchParams();
  if (effectiveStatus) safeParams.set('status', effectiveStatus);
  else if (isAdmin) safeParams.set('status', 'all');
  if (category) safeParams.set('category', category);
  if (subcategory) safeParams.set('subcategory', subcategory);
  if (search) safeParams.set('search', search);
  safeParams.set('page', String(pageNum));
  safeParams.set('limit', String(limitNum));
  if (id) safeParams.set('id', id);
  if (ids) safeParams.set('ids', ids);
  safeParams.set('order_by', order_by);
  safeParams.set('ascending', ascending);

  const ver = await getCatalogVersion(c);
  const cacheKey = `cache:${ver}:products:${safeParams.toString()}`;

  if (!isNoCache) {
    const cached = await kvGet(c, cacheKey);
    if (cached) {
      c.header('Cache-Control', 'public, max-age=60, s-maxage=300, stale-while-revalidate=600');
      c.header('X-Cache-Status', 'HIT');
      return c.json(cached);
    }
  }

  const conn = getDb(c.env);

  try {

    if (id) {
      // Bug #2 fix: only authenticated admins can view deleted/unpublished products
      const res = isAdmin
        ? await conn.execute('SELECT * FROM products WHERE id = ?', [id])
        : await conn.execute(
            "SELECT * FROM products WHERE id = ? AND status = 'published' AND (is_deleted = 0 OR is_deleted IS NULL)",
            [id]
          );
      const singleData = { data: parseProductRowLite(res[0]) || null, count: res.length };
      if (isNoCache) {
        c.header('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        c.header('Pragma', 'no-cache');
        c.header('Expires', '0');
      } else {
        runInBackground(c, () => kvSet(c, cacheKey, singleData, 86400));
        c.header('Cache-Control', 'public, max-age=60, s-maxage=300, stale-while-revalidate=600');
        c.header('X-Cache-Status', 'MISS');
      }
      return c.json(singleData);
    }

    if (ids) {
      const list = ids.split(',').filter(Boolean);
      if (!list.length) return c.json({ data: [], count: 0 });
      // Bug #2 fix: only authenticated admins can view deleted/unpublished products
      const res = isAdmin
        ? await conn.execute(`SELECT * FROM products WHERE id IN (${list.map(() => '?').join(',')})`, list)
        : await conn.execute(
            `SELECT * FROM products WHERE id IN (${list.map(() => '?').join(',')}) AND status = 'published' AND (is_deleted = 0 OR is_deleted IS NULL)`,
            list
          );
      const listData = { data: res.map(parseProductRowLite), count: res.length };
      if (isNoCache) {
        c.header('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        c.header('Pragma', 'no-cache');
        c.header('Expires', '0');
      } else {
        runInBackground(c, () => kvSet(c, cacheKey, listData, 86400));
        c.header('Cache-Control', 'public, max-age=60, s-maxage=300, stale-while-revalidate=600');
        c.header('X-Cache-Status', 'MISS');
      }
      return c.json(listData);
    }

    // Column selection for listings (parseProductRowLite converts base64 to CDN URLs if any)
    let selectFields = 'id, serial_no, created_at, name, price, original_price, description, category, subcategory, video_url, status, is_sale, is_hot, is_new, is_sold_out, is_deleted, available_sizes, available_colors, stock_count, is_exclusive, images, image_url, platform_id';
    let whereSql = ' WHERE (is_deleted = 0 OR is_deleted IS NULL)';
    const params = [];

    // Public: always published. Admins (JWT) may filter by status or omit to see drafts.
    if (effectiveStatus) {
      whereSql += ' AND status = ?';
      params.push(effectiveStatus);
    }
    if (category && category !== 'All') {
      if (category === 'New') {
        whereSql += ' AND is_new = 1';
      } else if (category === 'Sale') {
        whereSql += ' AND is_sale = 1';
      } else if (category === 'Premium') {
        whereSql += ' AND is_exclusive = 1';
      } else {
        const catList = category.split(',').map(c => c.trim()).filter(Boolean);
        const cats = resolveCategoryAliases(catList);
        whereSql += ` AND category IN (${cats.map(() => '?').join(',')})`;
        params.push(...cats);
      }
    }
    if (subcategory) {
      const rawSub = String(subcategory).trim();
      const normalizedSub = rawSub.replace(/-/g, ' ').toLowerCase();
      const keywords = SUB_KEYWORDS_MAP[normalizedSub] || SUB_KEYWORDS_MAP[rawSub.toLowerCase()] || [normalizedSub];

      const conditions = ['subcategory = ?', 'LOWER(subcategory) = ?'];
      params.push(rawSub, normalizedSub);

      keywords.forEach(kw => {
        if (kw.length >= 2) {
          conditions.push('LOWER(name) LIKE ?');
          params.push(`%${kw.toLowerCase()}%`);
        }
      });

      whereSql += ` AND (${conditions.join(' OR ')})`;
    }
    if (search) {
      // Synonyms + serial/platform + subcategory so Bangla queries and SKU lookups find products
      const terms = expandSearchTerms(search);
      const conditions = [];
      for (const term of terms) {
        const like = `%${term.toLowerCase()}%`;
        conditions.push('LOWER(name) LIKE ?', 'LOWER(description) LIKE ?', 'LOWER(IFNULL(subcategory, \'\')) LIKE ?');
        params.push(like, like, like);
        if (/^\d+$/.test(term)) {
          conditions.push('serial_no = ?', 'CAST(serial_no AS CHAR) LIKE ?', 'platform_id LIKE ?');
          params.push(Number(term), like, like);
        } else if (term.length >= 3) {
          conditions.push('LOWER(IFNULL(platform_id, \'\')) LIKE ?');
          params.push(like);
        }
      }
      if (conditions.length) {
        whereSql += ` AND (${conditions.join(' OR ')})`;
      }
    }

    const dir = ascending === 'true' ? 'ASC' : 'DESC';
    const orderCol = order_by === 'created_at' ? 'created_at' : 'serial_no';

    const querySql = `SELECT ${selectFields} FROM products${whereSql} ORDER BY ${orderCol} ${dir} LIMIT ? OFFSET ?`;
    const queryParams = [...params, limitNum, pageNum * limitNum];

    const rows = await conn.execute(querySql, queryParams);

    // Fast count: if on page 0 and rows < limit, count equals rows.length without extra DB roundtrip
    let total = rows.length;
    if (pageNum > 0 || rows.length >= limitNum) {
      try {
        const countRes = await conn.execute(`SELECT COUNT(*) as total FROM products${whereSql}`, params);
        total = countRes[0]?.total || rows.length;
      } catch (_) {
        total = rows.length;
      }
    }

    let nav = null;
    if (isAdmin && pageNum === 0) {
      try {
        const navRows = await conn.execute(
          `SELECT
             SUM(CASE WHEN status = 'published' AND (is_sold_out = 0 OR is_sold_out IS NULL) THEN 1 ELSE 0 END) AS live_count,
             SUM(CASE WHEN status = 'pending' AND (is_sold_out = 0 OR is_sold_out IS NULL) THEN 1 ELSE 0 END) AS draft_count,
             SUM(CASE WHEN is_sold_out = 1 THEN 1 ELSE 0 END) AS sold_out_count
           FROM products
           WHERE (is_deleted = 0 OR is_deleted IS NULL)`
        );
        const navRow = navRows?.[0] || {};
        nav = {
          published: Number(navRow.live_count) || 0,
          pending: Number(navRow.draft_count) || 0,
          soldout: Number(navRow.sold_out_count) || 0,
        };
      } catch (navErr) {
        console.error('Product nav counts error:', navErr?.message || navErr);
      }
    }

    const resultData = { data: rows.map(parseProductRowLite), count: total, ...(nav ? { nav } : {}) };
    if (isNoCache) {
      c.header('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      c.header('Pragma', 'no-cache');
      c.header('Expires', '0');
    } else {
      runInBackground(c, () => kvSet(c, cacheKey, resultData, 86400));
      c.header('Cache-Control', 'public, max-age=60, s-maxage=300, stale-while-revalidate=600');
      c.header('X-Cache-Status', 'MISS');
    }
    return c.json(resultData);
  } catch (err) {
    console.error('Products API Error:', err);
    return c.json({ data: [], count: 0, error: err.message }, 500);
  }
});

app.get('/products/:id', async (c) => {
  const ip = getRateLimitIp(c);
  if (!checkRateLimit(ip, 'product_details', 100, 60000)) {
    return c.json({ error: 'Too many requests' }, 429);
  }
  const pid = c.req.param('id');
  const isNoCache = await isAdminOrNoCache(c);
  const ver = await getCatalogVersion(c);
  const cacheKey = `cache:${ver}:product:${pid}`;

  if (!isNoCache) {
    const cached = await kvGet(c, cacheKey);
    if (cached) {
      c.header('Cache-Control', 'public, max-age=60, s-maxage=300, stale-while-revalidate=600');
      c.header('X-Cache-Status', 'HIT');
      return c.json(cached);
    }
  }

  try {
    const conn = getDb(c.env);
    const isAdmin = await isAdminUser(c);
    // Include images + image_url so storefront can show Cloudinary / KV uploads.
    // parseProductRowLite strips data: blobs to /api/img/:id (resolved by GET /img/:id).
    const detailFields = 'id, serial_no, created_at, name, price, original_price, description, category, subcategory, video_url, status, platform_id, is_sale, is_hot, is_new, is_sold_out, is_deleted, available_sizes, available_colors, stock_count, is_exclusive, images, image_url';
    const res = isAdmin
      ? await conn.execute(`SELECT ${detailFields} FROM products WHERE id = ?`, [pid])
      : await conn.execute(
          `SELECT ${detailFields} FROM products WHERE id = ? AND status = 'published' AND (is_deleted = 0 OR is_deleted IS NULL)`,
          [pid]
        );
    if (!res.length) return c.json({ error: 'Not found' }, 404);
    const parsed = parseProductRowLite(res[0]);
    const resultData = { data: parsed };

    if (isNoCache) {
      c.header('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      c.header('Pragma', 'no-cache');
      c.header('Expires', '0');
    } else {
      runInBackground(c, () => kvSet(c, cacheKey, resultData, 86400));
      c.header('Cache-Control', 'public, max-age=60, s-maxage=300, stale-while-revalidate=600');
      c.header('X-Cache-Status', 'MISS');
    }
    return c.json(resultData);
  } catch (err) {
    console.error('Product detail error:', err);
    return c.json({ error: 'Internal error' }, 500);
  }
});

const toTitleCase = (str) => {
  if (!str || typeof str !== 'string') return str;
  const trimmed = str.trim();
  // Keep Bangla / mixed marketing titles as the admin typed them
  if (/[\u0980-\u09FF]/.test(trimmed)) return trimmed;
  return trimmed.replace(/\b[a-zA-Z][a-zA-Z']*\b/g, (word) => {
    if (word.length <= 4 && word === word.toUpperCase()) return word; // XL, SKU, COD
    if (/[a-z]/.test(word) && /[A-Z]/.test(word)) return word; // already intentional casing
    return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
  });
};

app.post('/products', requireAuth, requireAdmin, async (c) => {
  const p = await c.req.json();
  const conn = getDb(c.env);
  const id = p.id || crypto.randomUUID();
  const name = toTitleCase(p.name);
  try {
    await conn.execute(
      `INSERT INTO products (serial_no, id, created_at, name, price, original_price, description, category, subcategory, images, image_url, video_url, status, platform_id, is_sale, is_hot, is_new, is_sold_out, is_deleted, available_sizes, available_colors, stock_count, is_exclusive)
       VALUES (?, ?, NOW(), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        p.serial_no || null, id, name, p.price, p.original_price || null, p.description || '', p.category || 'Women', p.subcategory || null,
        JSON.stringify(p.images || []), p.image_url || null, p.video_url || '', p.status || 'published', p.platform_id || null,
        p.is_sale ? 1 : 0, p.is_hot ? 1 : 0, p.is_new ? 1 : 0, p.is_sold_out ? 1 : 0, p.is_deleted ? 1 : 0,
        JSON.stringify(p.available_sizes || []), JSON.stringify(p.available_colors || []), p.stock_count ?? 3, p.is_exclusive ? 1 : 0
      ]
    );
    await bumpCatalogVersion(c);
    runInBackground(c, () => prewarmCatalogCache(c));
    return c.json({ success: true, data: { id }, id });
  } catch (err) {
    console.error('Product insert error:', err);
    return c.json({ error: err.message }, 500);
  }
});

app.put('/products/:id', requireAuth, requireAdmin, async (c) => {
  const p = await c.req.json();
  const id = c.req.param('id');
  const conn = getDb(c.env);
  const setClauses = [];
  const params = [];
  
  const fields = {
    name: p.name ? toTitleCase(p.name) : p.name, price: p.price, original_price: p.original_price, description: p.description, category: p.category, subcategory: p.subcategory,
    images: p.images !== undefined ? JSON.stringify(p.images) : undefined, image_url: p.image_url, video_url: p.video_url,
    status: p.status, is_sale: p.is_sale !== undefined ? (p.is_sale ? 1 : 0) : undefined,
    is_hot: p.is_hot !== undefined ? (p.is_hot ? 1 : 0) : undefined, is_new: p.is_new !== undefined ? (p.is_new ? 1 : 0) : undefined,
    is_sold_out: p.is_sold_out !== undefined ? (p.is_sold_out ? 1 : 0) : undefined,
    is_deleted: p.is_deleted !== undefined ? (p.is_deleted ? 1 : 0) : undefined,
    available_sizes: p.available_sizes !== undefined ? JSON.stringify(p.available_sizes) : undefined,
    available_colors: p.available_colors !== undefined ? JSON.stringify(p.available_colors) : undefined,
    stock_count: p.stock_count,
    is_exclusive: p.is_exclusive !== undefined ? (p.is_exclusive ? 1 : 0) : undefined,
    serial_no: (p.serial_no !== undefined && p.serial_no !== null && String(p.serial_no).trim() !== '' && !Number.isNaN(Number(p.serial_no)))
      ? Number(p.serial_no)
      : undefined,
    platform_id: p.platform_id
  };

  // SAFETY GUARD: If admin edits a product without changing images, the form
  // may contain dummy display URLs like '/api/img/<id>'. Do not overwrite the real DB image!
  if (fields.images) {
    try {
      const parsed = JSON.parse(fields.images);
      if (Array.isArray(parsed) && parsed.every(img => typeof img === 'string' && img.startsWith('/api/img/') && !img.includes('/up-'))) {
        delete fields.images;
      }
    } catch (_) {}
  }
  if (fields.image_url && fields.image_url.startsWith('/api/img/') && !fields.image_url.includes('/up-')) {
    delete fields.image_url;
  }

  for (const [key, val] of Object.entries(fields)) {
    if (val !== undefined) { setClauses.push(`${key} = ?`); params.push(val); }
  }
  if (!setClauses.length) return c.json({ success: true });
  // MySQL/MariaDB often auto-bumps the first TIMESTAMP on any UPDATE, which
  // reorders the storefront (ORDER BY created_at DESC). Pin created_at.
  setClauses.push('created_at = created_at');
  params.push(id);
  await conn.execute(`UPDATE products SET ${setClauses.join(', ')} WHERE id = ?`, params);
  await bumpCatalogVersion(c);
  runInBackground(c, () => prewarmCatalogCache(c));
  // Evict the binary KV image cache so the new photo is served immediately
  if (p.image_url !== undefined || p.images !== undefined) {
    const kv = c.env?.BIGBAZAR_CACHE;
    if (kv) { try { await kv.delete(`img:${id}`); } catch (_) {} }
  }
  return c.json({ success: true });
});

app.delete('/products/:id', requireAuth, requireAdmin, async (c) => {
  const pid = c.req.param('id');
  const conn = getDb(c.env);

  // Bug #1 fix: soft-delete when orders reference this product to avoid orphans
  const orderRefs = await conn.execute(
    'SELECT COUNT(*) as cnt FROM orders WHERE product_id = ?', [pid]
  );
  if (orderRefs[0]?.cnt > 0) {
    // Soft-delete: orders exist, preserve referential integrity
    await conn.execute(
      "UPDATE products SET is_deleted = 1, status = 'archived' WHERE id = ?", [pid]
    );
  } else {
    // Hard-delete safe: no orders reference this product
    await conn.execute('DELETE FROM products WHERE id = ?', [pid]);
  }

  await bumpCatalogVersion(c);
  runInBackground(c, () => prewarmCatalogCache(c));
  // Also evict binary KV image cache so the CDN stops serving the
  // deleted product's image.
  const kvImg = c.env?.BIGBAZAR_CACHE;
  if (kvImg) { try { await kvImg.delete(`img:${pid}`); } catch (_) {} }
  return c.json({ success: true });
});

// ============================================
// ORDER ROUTES
// ============================================

app.get('/orders', requireAuth, requireAdmin, async (c) => {
  const { status, search, page = 0, limit = 20, ascending = 'false' } = c.req.query();
  const conn = getDb(c.env);
  await ensureOrderPaymentColumns(conn);
  await ensureOrderAdvanceRefundColumns(conn);
  await ensureOrderContactedColumns(conn);
  await ensureOrderRiskColumns(conn);
  let sql = 'SELECT * FROM orders WHERE 1=1';
  const params = [];
  if (status) { sql += ' AND status = ?'; params.push(status); }
  if (search) {
    sql += ' AND (customer_phone LIKE ? OR customer_name LIKE ? OR customer_address LIKE ? OR id LIKE ?)';
    const p = `%${search}%`; params.push(p, p, p, p);
  }
  const countSQL = sql.replace('SELECT *', 'SELECT COUNT(*) as total');
  const countRes = await conn.execute(countSQL, params);
  const total = countRes[0].total;
  sql += ` ORDER BY created_at ${ascending === 'true' ? 'ASC' : 'DESC'} LIMIT ? OFFSET ?`;
  params.push(parseInt(limit), parseInt(page) * parseInt(limit));
  const res = await conn.execute(sql, params);
  const data = (res || []).map((row) => withAdminOrderExtras(c.env, row));
  return c.json({ data, count: total });
});

async function placeShopOrder(c, o, customerId = null, signals = null) {
  const conn = getDb(c.env);
  const id = crypto.randomUUID();

  if (!o.product_id) {
    return { status: 400, body: { error: 'Product ID is required' } };
  }

  const asGift = isGiftOrderPayload(o);
  const recipientName = String(o.recipient_name || '').trim().slice(0, 255);
  const recipientPhoneRaw = String(o.recipient_phone || '').trim();
  const recipientPhone = normalizeBdPhone(recipientPhoneRaw);
  if (asGift) {
    if (!recipientName) {
      return { status: 400, body: { error: 'Recipient name is required for gift orders' } };
    }
    if (recipientPhone.length !== 11 || !recipientPhone.startsWith('01')) {
      return { status: 400, body: { error: 'Valid recipient mobile number is required for gift orders' } };
    }
  }

  // Prefer shopper-session IP when admin converts; never store edge/proxy noise.
  // lockIp: admin convert must not attribute the admin's request IP to the customer.
  const remoteHint = socketRemoteIp(c);
  const overrideIp = customerIpOrEmpty(c.env, signals?.customerIp, remoteHint);
  const requestIp = customerIpOrEmpty(c.env, getClientIp(c), remoteHint);
  const clientIp = signals?.lockIp ? (overrideIp || null) : (overrideIp || requestIp || null);
  const overrideUa = String(signals?.userAgent || '').trim().slice(0, 255);
  const userAgent = overrideUa || String(c.req.header('User-Agent') || '').slice(0, 255) || null;
  const seededGeo = (overrideIp || !signals?.lockIp) ? parseIpGeo(signals?.ipGeo) : null;
  await ensureOrderRiskColumns(conn);
  await ensureOrderTrackCodeColumn(conn);
  await ensureOrderGiftColumns(conn);
  await ensureOrderCustomerEmailColumn(conn);
  // Prefer checkout email; else signed-in account email (Google JWT / users table).
  let customerEmail = normalizeOptionalEmail(o.customer_email);
  const authedCustomer = c.get?.('customer') || null;
  if (!customerEmail) {
    customerEmail = normalizeOptionalEmail(authedCustomer?.email);
  }
  if (!customerEmail && customerId) {
    try {
      const userRows = await conn.execute('SELECT email FROM users WHERE id = ? LIMIT 1', [customerId]);
      const row = Array.isArray(userRows) ? userRows[0] : userRows?.rows?.[0];
      customerEmail = normalizeOptionalEmail(row?.email);
    } catch (_) { /* optional */ }
  }
  let issuedTrackCode = await mintTrackCode(conn, o.customer_phone);

  let calculatedSubtotal = 0;
  const orderLines = [];
  let normalizedArea = 'outside';
  let calculatedDeliveryCharge = 150;
  let calculatedTotalAmount = 0;

  const tx = await conn.begin();
  try {
    // Fallback when clients omit items[]: honor quantity from payload (never hardcode 1)
    let fallbackQty = 1;
    const rawFallbackQty = o.quantity !== undefined && o.quantity !== null && o.quantity !== ''
      ? o.quantity
      : o.qty;
    if (rawFallbackQty !== undefined && rawFallbackQty !== null && rawFallbackQty !== '') {
      const parsedFallback = Number(rawFallbackQty);
      if (!Number.isInteger(parsedFallback) || parsedFallback < 1 || parsedFallback > 100) {
        await tx.rollback();
        return { status: 400, body: { error: 'Quantity must be a positive integer between 1 and 100' } };
      }
      fallbackQty = parsedFallback;
    }
    const itemsToProcess = Array.isArray(o.items) && o.items.length > 0
      ? o.items
      : [{
          id: o.product_id,
          quantity: fallbackQty,
          selectedColor: o.color || null,
          selectedSize: o.size || null
        }];

    for (const item of itemsToProcess) {
      // 1. Fetch product and lock row inside transaction
      const products = await tx.execute(
        'SELECT name, price, stock_count, is_sold_out, is_deleted, status, available_colors FROM products WHERE id = ? FOR UPDATE',
        [item.id]
      );

      if (products.length === 0) {
        await tx.rollback();
        return { status: 404, body: { error: `Product not found: ${item.id}` } };
      }

      const product = products[0];
      if (product.is_deleted || product.status !== 'published') {
        await tx.rollback();
        return { status: 400, body: { error: `Product "${product.name}" is no longer available` } };
      }

      if (product.is_sold_out) {
        await tx.rollback();
        return { status: 400, body: { error: `Product "${product.name}" is sold out` } };
      }

      const hadRealStock = product.stock_count !== null && product.stock_count !== undefined;
      const rawItemQty = item.quantity !== undefined && item.quantity !== null && item.quantity !== ''
        ? item.quantity
        : 1;
      const requestedQty = Number(rawItemQty);
      if (!Number.isInteger(requestedQty) || requestedQty < 1 || requestedQty > 100) {
        await tx.rollback();
        return { status: 400, body: { error: `Invalid quantity for "${product.name}": must be an integer between 1 and 100` } };
      }

      if (hadRealStock && product.stock_count < requestedQty) {
        await tx.rollback();
        return { status: 400, body: { error: `Product "${product.name}" is out of stock (Requested: ${requestedQty}, Available: ${product.stock_count})` } };
      }

      let availableColorsParsed = parseAvailableColorsJson(product.available_colors);
      const sizeStock = findVariantSizeStock(
        availableColorsParsed,
        item.selectedColor || null,
        item.selectedSize || null
      );
      if (sizeStock !== null && sizeStock < requestedQty) {
        await tx.rollback();
        return {
          status: 400,
          body: {
            error: `Product "${product.name}" size is out of stock (Color: ${item.selectedColor}, Size: ${item.selectedSize}, Requested: ${requestedQty}, Available: ${sizeStock})`
          }
        };
      }

      // Calculate true price of the product item
      const itemUnitPrice = parseFloat(product.price || 0);
      calculatedSubtotal += itemUnitPrice * requestedQty;
      orderLines.push({
        id: item.id,
        name: product.name,
        qty: requestedQty,
        unitPrice: itemUnitPrice,
        color: item.selectedColor || null,
        size: item.selectedSize || null,
      });

      // Decrement stock
      let updatedGlobalStock = product.stock_count;
      if (hadRealStock) {
        updatedGlobalStock = Math.max(0, product.stock_count - requestedQty);
      }

      availableColorsParsed = adjustVariantStock(
        availableColorsParsed,
        item.selectedColor || null,
        item.selectedSize || null,
        -requestedQty
      );

      await tx.execute(
        'UPDATE products SET stock_count = ?, is_sold_out = ?, available_colors = ? WHERE id = ?',
        [
          updatedGlobalStock,
          hadRealStock && updatedGlobalStock <= 0 ? 1 : (product.is_sold_out ? 1 : 0),
          JSON.stringify(availableColorsParsed),
          item.id
        ]
      );
    }

    // Ensure product_name carries Qty/PID so cancel restore uses the correct quantity
    let finalProductName = String(o.product_name || '').trim();
    const hasQtyToken = /\((?:Qty|পরিমাণ):\s*\d+\)/i.test(finalProductName);
    const hasPidToken = /\(PID:\s*[^)]+\)/i.test(finalProductName);
    if (!finalProductName || !hasQtyToken || !hasPidToken) {
      finalProductName = orderLines.map((line) => {
        let name = line.name || 'Item';
        if (line.color) name += ` (Color: ${line.color})`;
        if (line.size) name += ` (Size: ${line.size})`;
        name += ` (Qty: ${line.qty})`;
        name += ` (PID: ${line.id})`;
        return name;
      }).join(' + ').substring(0, 1000);
    } else {
      finalProductName = finalProductName.substring(0, 1000);
    }

    // Normalize delivery area aliases (legacy clients sent "chittagong")
    const rawArea = String(o.delivery_area || 'outside').toLowerCase().trim();
    if (rawArea === 'mirsarai') {
      normalizedArea = 'mirsarai';
    } else if (rawArea === 'chattogram' || rawArea === 'chittagong' || rawArea.includes('chittagong') || rawArea.includes('chattogram')) {
      normalizedArea = 'chattogram';
    } else if (rawArea === 'outside') {
      normalizedArea = 'outside';
    } else {
      normalizedArea = rawArea || 'outside';
    }

    // Free Mirsarai only when address text also suggests Mirsarai (stops area-only spoof).
    const addressText = String(o.customer_address || '');
    if (normalizedArea === 'mirsarai' && !/mirsarai|মীরসরাই|মিরসরাই/i.test(addressText)) {
      normalizedArea = 'chattogram';
    }

    if (normalizedArea === 'mirsarai') {
      calculatedDeliveryCharge = 0;
    } else if (normalizedArea === 'chattogram') {
      calculatedDeliveryCharge = 100;
    }

    calculatedTotalAmount = calculatedSubtotal + calculatedDeliveryCharge;

    // Payment confirmation is admin-only. Customers may send a payment ref
    // (last_four_digits) as evidence, but never set Advance/Fully Paid themselves.
    const safePaymentStatus = 'Unpaid';
    const safeAdvancePaid = 0;

    // 3. Create the order using server-side calculated totals
    // Build INSERT with optional user_id / gift columns
    const orderCols = 'id, product_id, product_name, product_price, customer_name, customer_phone, customer_address, customer_note, delivery_area, delivery_charge, total_amount, last_four_digits, status, size, color, is_advance_paid, is_exclusive_order, payment_status, moderator_reference';
    const orderVals = [
      id, o.product_id, finalProductName, calculatedSubtotal, o.customer_name, o.customer_phone, o.customer_address, o.customer_note || null,
      normalizedArea || 'outside', calculatedDeliveryCharge, calculatedTotalAmount, o.last_four_digits || 'COD', 'Pending',
      o.size || null, o.color || null, safeAdvancePaid, o.is_exclusive_order ? 1 : 0, safePaymentStatus, o.moderator_reference || null
    ];
    const giftCols = ', is_gift, recipient_name, recipient_phone';
    const giftVals = asGift
      ? [1, recipientName, recipientPhone]
      : [0, null, null];
    const insertWith = async (includeTrack, includeUser, includeGift, includeEmail) => {
      let colsSql = orderCols;
      const vals = [...orderVals];
      if (includeGift) {
        colsSql += giftCols;
        vals.push(...giftVals);
      }
      if (includeEmail && customerEmail) {
        colsSql += ', customer_email';
        vals.push(customerEmail);
      }
      if (includeTrack) {
        colsSql += ', track_code';
        vals.push(issuedTrackCode);
      }
      if (includeUser && customerId) {
        colsSql += ', user_id';
        vals.push(customerId);
      }
      await tx.execute(
        `INSERT INTO orders (${colsSql}) VALUES (${vals.map(() => '?').join(', ')})`,
        vals
      );
    };

    try {
      await insertWith(true, true, true, true);
    } catch (insertErr) {
      const msg = String(insertErr.message || '');
      const unknown = /unknown column/i.test(msg);
      const namedTrack = /track_code/i.test(msg);
      const namedUser = /user_id/i.test(msg);
      const namedGift = /is_gift|recipient_name|recipient_phone/i.test(msg);
      const namedEmail = /customer_email/i.test(msg);
      if (!unknown && !namedTrack && !namedUser && !namedGift && !namedEmail) throw insertErr;
      const dropTrack = namedTrack || (unknown && !namedUser && !namedGift && !namedEmail);
      const dropUser = namedUser || (unknown && !namedTrack && !namedGift && !namedEmail);
      const dropGift = namedGift || (unknown && !namedTrack && !namedUser && !namedEmail);
      const dropEmail = namedEmail || (unknown && !namedTrack && !namedUser && !namedGift);
      if (dropTrack) issuedTrackCode = '';
      try {
        await insertWith(!dropTrack, !dropUser, !dropGift, !dropEmail);
      } catch (retryErr) {
        const retryMsg = String(retryErr.message || '');
        if (!/unknown column|user_id|track_code|is_gift|recipient_|customer_email/i.test(retryMsg)) throw retryErr;
        issuedTrackCode = '';
        await insertWith(false, false, false, false);
      }
    }

    await tx.commit();
  } catch (err) {
    await tx.rollback();
    console.error('Order placement transaction error:', err);
    return { status: 500, body: { error: err.message } };
  }

  // Post-commit side effects: NEVER fail the HTTP response once the order is committed in DB.
  try {
    await conn.execute(
      'UPDATE orders SET customer_ip = ?, user_agent = ?, ip_geo = ? WHERE id = ?',
      [clientIp || null, userAgent, seededGeo ? JSON.stringify(seededGeo) : null, id]
    );
  } catch (err) {
    console.error('order ip save error:', err?.message || err);
  }

  try {
    await bumpCatalogVersion(c);
  } catch (_) {}

  runInBackground(c, async () => {
    let geo = seededGeo;
    if (!geo && clientIp && !isPrivateIp(clientIp)) {
      try {
        geo = await lookupIpGeo(c.env, clientIp);
      } catch (err) {
        console.error('order geo lookup error:', err?.message || err);
      }
      if (geo) {
        try {
          await conn.execute(
            'UPDATE orders SET ip_geo = ? WHERE id = ?',
            [JSON.stringify(geo), id]
          );
        } catch (err) {
          console.error('order geo save error:', err?.message || err);
        }
      }
    }

    const emailPayload = {
      id,
      customerName: o.customer_name,
      customerPhone: o.customer_phone,
      customerAddress: o.customer_address,
      customerNote: customerNoteText(o.customer_note),
      deliveryArea: normalizedArea,
      deliveryCharge: calculatedDeliveryCharge,
      subtotal: calculatedSubtotal,
      total: calculatedTotalAmount,
      paymentRef: o.last_four_digits || 'COD',
      lines: orderLines,
      isGift: asGift,
      recipientName: asGift ? recipientName : null,
      recipientPhone: asGift ? recipientPhone : null,
      geo: geo || null,
      risk: null,
    };
    await logServerActivity(c.env, conn, {
      level: 'info',
      category: 'order',
      title: `New order #${String(id).slice(-6).toUpperCase()} (Tk${Math.round(calculatedTotalAmount)})`,
      message: `${o.customer_name || 'Customer'} · ${o.customer_phone || ''}`,
      actor: o.customer_phone || 'customer',
      meta: { order_id: id, total: calculatedTotalAmount, items: orderLines.length, area: normalizedArea },
    });

    try {
      await sendOrderNotificationEmail(c.env, emailPayload, conn);
      console.log('order email sent for', id);
    } catch (err) {
      console.error('order email error:', err?.message || err);
      await logServerActivity(c.env, conn, {
        level: 'critical',
        category: 'email',
        title: `Admin order notification email failed (#${String(id).slice(-6).toUpperCase()})`,
        message: err?.message || 'Unknown SMTP failure',
        actor: 'system',
        meta: { order_id: id },
      });
    }

    // Customer order-placed confirmation email
    try {
      const custEmail = normalizeOptionalEmail(o.customer_email);
      if (custEmail) {
        const custMailRes = await sendCustomerOrderPlacedEmail(c.env, {
          id,
          customer_name: o.customer_name,
          customer_email: custEmail,
          customer_phone: o.customer_phone,
          customer_address: o.customer_address,
          product_name: emailPayload.id ? String(o.product_name || '').substring(0, 400) : '',
          product_price: calculatedSubtotal,
          delivery_charge: calculatedDeliveryCharge,
          total_amount: calculatedTotalAmount,
          track_code: issuedTrackCode || '',
          lines: orderLines,
          deliveryArea: normalizedArea,
          paymentRef: o.last_four_digits || 'COD',
        });
        console.log('customer placed email sent for', id, 'to', custEmail.replace(/(.{2}).*(@.*)/, '$1***$2'));
        if (!custMailRes?.ok) {
          await logServerActivity(c.env, conn, {
            level: 'warn',
            category: 'email',
            title: `Customer order email skipped (#${String(id).slice(-6).toUpperCase()})`,
            message: custMailRes?.reason || 'Email skipped',
            actor: custEmail,
          });
        }
      }
    } catch (err) {
      console.error('customer placed email error:', err?.message || err);
      await logServerActivity(c.env, conn, {
        level: 'warn',
        category: 'email',
        title: `Customer order email failed (#${String(id).slice(-6).toUpperCase()})`,
        message: err?.message || 'SMTP failure',
        actor: o.customer_email || 'customer',
      });
    }

    try {
      let courier = null;
      try { courier = await steadfastFraudCheck(c.env, o.customer_phone); } catch (_) {}
      await computeOrderRisk(conn, {
        id,
        customer_name: o.customer_name,
        customer_phone: o.customer_phone,
        customer_address: o.customer_address,
        customer_ip: clientIp,
        ip_geo: geo,
        courier,
      });
    } catch (err) {
      console.error('order risk error:', err?.message || err);
    }
  });

  runInBackground(c, () => prewarmCatalogCache(c));

  return {
    status: 200,
    body: {
      success: true,
      order_id: id,
      track_code: issuedTrackCode || null,
      data: { id, order_id: id, track_code: issuedTrackCode || null },
    },
  };
}

app.post('/orders', optionalCustomerAuth, async (c) => {
  if (!(await checkRateLimitKV(c, 'orders', 20, 60000))) {
    return c.json({ error: 'Too many order requests. Please try again after a minute.' }, 429);
  }

  const o = await c.req.json();
  const result = await placeShopOrder(c, o, c.get('customer')?.id || null);
  return c.json(result.body, result.status);
});

function parseOrderStockLine(str) {
  const res = { name: str, size: null, color: null, sku: null, qty: 1, pid: null };
  const colorMatch = str.match(/\((?:Color|রঙ):\s*([^)]*)\)/i);
  const sizeMatch = str.match(/\((?:Size|সাইজ):\s*([^)]*)\)/i);
  const skuMatch = str.match(/\((?:SKU):\s*([^)]*)\)/i);
  const qtyMatch = str.match(/\((?:Qty|পরিমাণ):\s*(\d+)\)/i);
  const pidMatch = str.match(/\(PID:\s*([^)]*)\)/i);
  if (colorMatch) res.color = colorMatch[1].trim();
  if (sizeMatch) res.size = sizeMatch[1].trim();
  if (skuMatch) res.sku = skuMatch[1].trim();
  if (qtyMatch) res.qty = parseInt(qtyMatch[1], 10) || 1;
  if (pidMatch) res.pid = pidMatch[1].trim();
  res.name = str.split('(')[0].trim();
  return res;
}

function parseAvailableColorsJson(raw) {
  try {
    return typeof raw === 'string' ? JSON.parse(raw) : (raw || []);
  } catch (_) {
    return [];
  }
}

function findVariantSizeStock(availableColorsParsed, selectedColor, selectedSize) {
  if (!selectedColor || !selectedSize || !Array.isArray(availableColorsParsed)) return null;
  const colorObj = availableColorsParsed.find((color) => {
    const colorName = typeof color === 'object' ? color.name : color;
    return colorName === selectedColor;
  });
  if (!colorObj || !Array.isArray(colorObj.sizes)) return null;
  // When every size in this color has stock <= 0 (or unset), the admin only linked
  // sizes in Admin.jsx (which previously defaulted to stock: 0) and tracks inventory
  // via global stock_count. Treat as unconfigured so orders are not falsely blocked.
  const hasConfiguredSizeStock = colorObj.sizes.some((sz) => {
    if (!sz || typeof sz !== 'object' || sz.stock === undefined || sz.stock === null || sz.stock === '') return false;
    const val = parseInt(sz.stock, 10);
    return Number.isFinite(val) && val > 0;
  });
  if (!hasConfiguredSizeStock) return null;
  const sizeObj = colorObj.sizes.find((sz) => {
    const szName = typeof sz === 'object' ? sz.name : sz;
    return szName === selectedSize;
  });
  if (!sizeObj || typeof sizeObj !== 'object') return null;
  if (sizeObj.stock === undefined || sizeObj.stock === null || sizeObj.stock === '') return null;
  const n = parseInt(sizeObj.stock, 10);
  return Number.isFinite(n) ? n : null;
}

function adjustVariantStock(availableColorsParsed, selectedColor, selectedSize, deltaQty) {
  if (!selectedColor || !availableColorsParsed?.length) return availableColorsParsed;
  return availableColorsParsed.map((color) => {
    const colorName = typeof color === 'object' ? color.name : color;
    if (colorName === selectedColor && color.sizes?.length > 0) {
      const hasConfiguredSizeStock = color.sizes.some((sz) => {
        if (!sz || typeof sz !== 'object' || sz.stock === undefined || sz.stock === null || sz.stock === '') return false;
        const val = parseInt(sz.stock, 10);
        return Number.isFinite(val) && val > 0;
      });
      if (deltaQty < 0 && !hasConfiguredSizeStock) {
        return color;
      }
      const updatedSizes = color.sizes.map((sz) => {
        const szName = typeof sz === 'object' ? sz.name : sz;
        if (szName === selectedSize) {
          if (typeof sz !== 'object' || sz.stock === undefined || sz.stock === null || sz.stock === '') {
            return sz;
          }
          const current = parseInt(sz.stock, 10) || 0;
          return { ...sz, stock: Math.max(0, current + deltaQty) };
        }
        return sz;
      });
      return { ...color, sizes: updatedSizes };
    }
    return color;
  });
}

async function resolveOrderLineProductId(tx, order, item, lineIndex) {
  let productId = (lineIndex === 0 && order.product_id) ? order.product_id : null;
  if (!productId && item.pid) productId = item.pid;
  if (!productId && item.sku) {
    const pBySku = await tx.execute(
      'SELECT id FROM products WHERE platform_id = ? OR serial_no = ? LIMIT 1',
      [item.sku, item.sku]
    );
    if (pBySku.length > 0) productId = pBySku[0].id;
  }
  if (!productId && item.name) {
    const pByName = await tx.execute('SELECT id FROM products WHERE name = ? LIMIT 1', [item.name]);
    if (pByName.length > 0) productId = pByName[0].id;
  }
  if (!productId && order.product_id) productId = order.product_id;
  return productId;
}

/** direction: +1 restore (cancel), -1 deduct (revive / re-hold). */
async function applyOrderStockDelta(tx, order, direction) {
  if (!order || (direction !== 1 && direction !== -1)) return { ok: true };

  const parsedLines = String(order.product_name || '').split(' + ').map(parseOrderStockLine);

  for (let i = 0; i < parsedLines.length; i++) {
    const item = parsedLines[i];
    const qty = item.qty || 1;
    const selectedColor = item.color || order.color || null;
    const selectedSize = item.size || order.size || null;
    const productId = await resolveOrderLineProductId(tx, order, item, i);

    if (!productId) {
      console.warn(`applyOrderStockDelta: Could not find product for order ${order.id}, line item: "${item.name}"`);
      continue;
    }

    const products = await tx.execute(
      'SELECT name, stock_count, is_sold_out, available_colors FROM products WHERE id = ? FOR UPDATE',
      [productId]
    );
    if (products.length === 0) continue;

    const product = products[0];
    const hadRealStock = product.stock_count !== null && product.stock_count !== undefined;
    let availableColorsParsed = parseAvailableColorsJson(product.available_colors);

    if (direction < 0) {
      if (product.is_sold_out) {
        return { ok: false, error: `Product "${product.name}" is sold out — cannot revive this order` };
      }
      if (hadRealStock && product.stock_count < qty) {
        return {
          ok: false,
          error: `Insufficient stock to revive order (Product "${product.name}": need ${qty}, available ${product.stock_count})`
        };
      }
      const sizeStock = findVariantSizeStock(availableColorsParsed, selectedColor, selectedSize);
      if (sizeStock !== null && sizeStock < qty) {
        return {
          ok: false,
          error: `Insufficient size stock to revive order (Product "${product.name}" ${selectedColor}/${selectedSize}: need ${qty}, available ${sizeStock})`
        };
      }
    }

    let updatedGlobalStock = product.stock_count;
    if (hadRealStock) {
      updatedGlobalStock = direction > 0
        ? product.stock_count + qty
        : Math.max(0, product.stock_count - qty);
    }

    availableColorsParsed = adjustVariantStock(
      availableColorsParsed,
      selectedColor,
      selectedSize,
      direction * qty
    );

    const soldOutFlag = direction > 0
      ? (hadRealStock && updatedGlobalStock > 0 ? 0 : product.is_sold_out)
      : (hadRealStock && updatedGlobalStock <= 0 ? 1 : (product.is_sold_out ? 1 : 0));

    await tx.execute(
      'UPDATE products SET stock_count = ?, is_sold_out = ?, available_colors = ? WHERE id = ?',
      [updatedGlobalStock, soldOutFlag, JSON.stringify(availableColorsParsed), productId]
    );
  }

  return { ok: true };
}

async function restoreOrderStock(tx, order) {
  await applyOrderStockDelta(tx, order, 1);
}

async function deductOrderStock(tx, order) {
  return applyOrderStockDelta(tx, order, -1);
}

app.put('/orders/:id', requireAuth, requireAdmin, async (c) => {
  const o = await c.req.json();
  const id = c.req.param('id');
  const conn = getDb(c.env);
  await ensureOrderPaymentColumns(conn);
  await ensureOrderAdvanceRefundColumns(conn);
  await ensureOrderContactedColumns(conn);
  await ensureOrderStockRestoredColumn(conn);

  let advancePaidAmount;
  if (o.advance_paid_amount !== undefined) {
    if (o.advance_paid_amount === null || o.advance_paid_amount === '') {
      advancePaidAmount = null;
    } else {
      const n = Number(o.advance_paid_amount);
      if (!Number.isFinite(n) || n < 0 || n > 10000000) {
        return c.json({ error: 'Advance amount is not valid' }, 400);
      }
      advancePaidAmount = Math.round(n);
    }
  }

  const tx = await conn.begin();
  try {
    // 1. Fetch current order with row lock
    const currentOrders = await tx.execute('SELECT * FROM orders WHERE id = ? FOR UPDATE', [id]);
    if (currentOrders.length === 0) {
      await tx.rollback();
      return c.json({ error: 'Order not found' }, 404);
    }
    const currentOrder = currentOrders[0];

    // 2. Stock lifecycle: restore on cancel/delete once; re-hold on revive from cancel/delete
    const stockAlreadyRestored = orderStockAlreadyReturned(currentOrder);
    const isTransitioningToCancelled = isCancelOrderStatus(o.status) && !stockAlreadyRestored;
    const isTransitioningToDeleted = o.status === 'Deleted' && !stockAlreadyRestored;
    let stockRestoredFlag = undefined;
    if (isTransitioningToCancelled || isTransitioningToDeleted) {
      await restoreOrderStock(tx, currentOrder);
      stockRestoredFlag = 1;
    }

    const nextStatusForStock = o.status !== undefined ? String(o.status || '') : String(currentOrder.status || '');
    const isRevivingStock =
      o.status !== undefined
      && (isCancelOrderStatus(currentOrder.status) || currentOrder.status === 'Deleted')
      && !isCancelOrderStatus(nextStatusForStock)
      && nextStatusForStock !== 'Deleted';
    if (isRevivingStock) {
      const deductResult = await deductOrderStock(tx, currentOrder);
      if (!deductResult.ok) {
        await tx.rollback();
        return c.json({ error: deductResult.error }, 400);
      }
      stockRestoredFlag = 0;
    }

    // Advance refund: cancel of an advance-held order auto-deducts from Advance totals.
    // Idempotent via alreadyRefunded — no manual "Mark advance refunded" needed.
    const wantsRefund =
      o.advance_refunded === true || o.advance_refunded === 1 || o.advance_refunded === '1'
      || o.refund_advance === true || o.refund_advance === 1 || o.refund_advance === '1'
      || o.payment_status === 'Advance Refunded';
    const alreadyRefunded =
      currentOrder.advance_refunded === 1
      || currentOrder.advance_refunded === true
      || currentOrder.payment_status === 'Advance Refunded';
    const becomingCanceled =
      isCancelOrderStatus(o.status) && !isCancelOrderStatus(currentOrder.status);
    const cancelWithAdvance =
      becomingCanceled
      && orderHadAdvanceHeld(currentOrder)
      && !alreadyRefunded;

    let refundNote;
    if (o.advance_refund_note !== undefined) {
      refundNote = String(o.advance_refund_note || '').trim().slice(0, 500) || null;
    }

    // 3. Update fields
    const setClauses = [];
    const params = [];
    let customerNote;
    if (o.customer_note !== undefined) {
      customerNote = customerNoteText(o.customer_note).slice(0, 1000);
    }
    const fields = {
      status: o.status,
      is_advance_paid: o.is_advance_paid !== undefined ? (o.is_advance_paid ? 1 : 0) : undefined,
      payment_status: o.payment_status,
      product_price: o.product_price !== undefined ? (Number(o.product_price) || 0) : undefined,
      delivery_charge: o.delivery_charge,
      total_amount: o.total_amount,
      advance_paid_amount: advancePaidAmount,
      customer_name: o.customer_name !== undefined ? String(o.customer_name || '').trim().slice(0, 255) : undefined,
      customer_phone: o.customer_phone !== undefined ? String(o.customer_phone || '').trim().slice(0, 40) : undefined,
      customer_email: o.customer_email !== undefined ? (normalizeOptionalEmail(o.customer_email) || null) : undefined,
      customer_address: o.customer_address !== undefined ? String(o.customer_address || '').trim().slice(0, 1000) : undefined,
      delivery_area: o.delivery_area !== undefined ? String(o.delivery_area || '').trim().slice(0, 64) : undefined,
      recipient_name: o.recipient_name !== undefined ? (String(o.recipient_name || '').trim().slice(0, 255) || null) : undefined,
      recipient_phone: o.recipient_phone !== undefined ? (String(o.recipient_phone || '').trim().slice(0, 40) || null) : undefined,
      customer_note: customerNote,
      stock_restored: stockRestoredFlag,
    };

    // Admin "কথা হয়েছে" / Contacted toggle (spoken with customer)
    if (o.contacted !== undefined || o.contacted_at !== undefined) {
      const markContacted = o.contacted === true || o.contacted === 1 || o.contacted === '1'
        || (o.contacted_at !== undefined && o.contacted_at !== null && o.contacted_at !== '');
      const clearContacted = o.contacted === false || o.contacted === 0 || o.contacted === '0'
        || o.contacted_at === null || o.contacted_at === '';
      if (clearContacted && !markContacted) {
        fields.contacted_at = null;
        fields.contacted_by = null;
      } else if (markContacted) {
        fields.contacted_at = o.contacted_at
          ? String(o.contacted_at).slice(0, 19).replace('T', ' ')
          : mysqlDateTime();
        fields.contacted_by = String(o.contacted_by || adminActorLabel(c)).trim().slice(0, 255) || adminActorLabel(c);
      }
    }

    if (cancelWithAdvance || (wantsRefund && !alreadyRefunded && orderHadAdvanceHeld(currentOrder))) {
      fields.advance_refunded = 1;
      fields.advance_refunded_at = o.advance_refunded_at
        ? String(o.advance_refunded_at).slice(0, 19).replace('T', ' ')
        : new Date().toISOString().slice(0, 19).replace('T', ' ');
      fields.payment_status = 'Advance Refunded';
      // Keep is_advance_paid / advance_paid_amount as history of what was held
      if (fields.is_advance_paid === undefined) fields.is_advance_paid = 1;
      if (refundNote !== undefined) fields.advance_refund_note = refundNote;
    } else if (o.advance_refunded !== undefined) {
      fields.advance_refunded = o.advance_refunded ? 1 : 0;
      if (o.advance_refunded_at !== undefined) {
        fields.advance_refunded_at = o.advance_refunded_at
          ? String(o.advance_refunded_at).slice(0, 19).replace('T', ' ')
          : null;
      }
      if (refundNote !== undefined) fields.advance_refund_note = refundNote;
    } else if (refundNote !== undefined) {
      fields.advance_refund_note = refundNote;
    }

    for (const [key, val] of Object.entries(fields)) {
      if (val !== undefined) { setClauses.push(`${key} = ?`); params.push(val); }
    }
    if (setClauses.length > 0) {
      params.push(id);
      try {
        await tx.execute(`UPDATE orders SET ${setClauses.join(', ')} WHERE id = ?`, params);
      } catch (updateErr) {
        const msg = String(updateErr?.message || '');
        if (!/unknown column|advance_refund|stock_restored/i.test(msg)) throw updateErr;
        // Older schema without refund/stock_restored columns — retry core fields only
        const core = {};
        for (const [key, val] of Object.entries(fields)) {
          if (val === undefined) continue;
          if (/^advance_refund/.test(key) || key === 'stock_restored') continue;
          core[key] = val;
        }
        const coreClauses = [];
        const coreParams = [];
        for (const [key, val] of Object.entries(core)) {
          coreClauses.push(`${key} = ?`);
          coreParams.push(val);
        }
        if (coreClauses.length > 0) {
          coreParams.push(id);
          await tx.execute(`UPDATE orders SET ${coreClauses.join(', ')} WHERE id = ?`, coreParams);
        }
      }
    }

    await tx.commit();
    const wasAdvancePaid = Boolean(currentOrder.is_advance_paid);
    const nowAdvancePaid = o.is_advance_paid !== undefined ? Boolean(o.is_advance_paid) : wasAdvancePaid;
    const refundApplied = cancelWithAdvance || (fields.advance_refunded === 1 && !alreadyRefunded);
    const prevStatus = String(currentOrder.status || '');
    const nextStatus = o.status !== undefined ? String(o.status || '') : prevStatus;
    if (nextStatus !== prevStatus) {
      runInBackground(c, () =>
        logServerActivity(c.env, conn, {
          level: isCancelOrderStatus(nextStatus) ? 'warn' : 'info',
          category: 'order',
          title: `Order #${String(id).slice(-6).toUpperCase()} status → ${nextStatus}`,
          message: `Previous: ${prevStatus || 'Pending'}`,
          actor: c.get('user')?.email || 'admin',
          meta: { order_id: id, from: prevStatus, to: nextStatus },
        })
      );
    }
    if (isTransitioningToCancelled || isTransitioningToDeleted || isRevivingStock) {
      await bumpCatalogVersion(c);
      runInBackground(c, () => prewarmCatalogCache(c));
    }
    const becameConfirmed =
      nextStatus === 'Confirmed'
      && prevStatus !== 'Confirmed'
      && !isCancelOrderStatus(nextStatus);
    const advanceJustPaid = !wasAdvancePaid && nowAdvancePaid && !refundApplied;
    // Customer confirm mail: advance marked paid OR status → Confirmed.
    // Do not await SMTP here — Hostinger proxies return HTML on slow responses,
    // and the admin UI then shows "Unexpected token '<' … is not valid JSON".
    const responseBody = { success: true };
    if (advanceJustPaid || becameConfirmed) {
      const resolved = await resolveOrderCustomerEmail(conn, currentOrder);
      let customerEmail = resolved.email;
      if (customerEmail && resolved.source === 'user') {
        try {
          await conn.execute(
            'UPDATE orders SET customer_email = ? WHERE id = ? AND (customer_email IS NULL OR customer_email = \'\')',
            [customerEmail, id]
          );
          console.log('customer_email backfilled from users for order', id);
        } catch (err) {
          console.warn('customer_email backfill failed:', err?.message || err);
        }
      }

      const notifyOrder = {
        ...currentOrder,
        status: nextStatus || currentOrder.status,
        is_advance_paid: nowAdvancePaid ? 1 : currentOrder.is_advance_paid,
        payment_status: o.payment_status !== undefined ? o.payment_status : currentOrder.payment_status,
        advance_paid_amount: advancePaidAmount !== undefined ? advancePaidAmount : currentOrder.advance_paid_amount,
        total_amount: o.total_amount !== undefined ? o.total_amount : currentOrder.total_amount,
        customer_email: customerEmail,
      };
      if (advanceJustPaid) {
        runInBackground(c, () => sendOrderConfirmedSms(c.env, notifyOrder));
      }
      if (!customerEmail) {
        console.warn('customer confirm email skipped: no customer_email on order (and no users.email via user_id)', id);
        responseBody.customer_email_sent = false;
        responseBody.reason = 'no_customer_email';
      } else {
        // Queued — actual SMTP delivery happens after JSON response flushes.
        responseBody.customer_email_sent = true;
        runInBackground(c, async () => {
          const result = await sendCustomerOrderConfirmedEmail(c.env, notifyOrder);
          if (result?.ok) {
            console.log('customer confirm email sent for', id, 'to', String(result.to || '').replace(/(.{2}).*(@.*)/, '$1***$2'));
          } else {
            console.warn('customer confirm email not delivered for', id, result?.reason || 'unknown');
          }
        });
      }
    }
    return c.json(responseBody);
  } catch (err) {
    await tx.rollback();
    console.error('Order update transaction error:', err);
    return c.json({ error: err.message }, 500);
  }
});

// GET /orders/:id/risk — fake order check (IP location, device, phone history)
app.get('/orders/:id/risk', requireAuth, requireAdmin, async (c) => {
  const id = c.req.param('id');
  const conn = getDb(c.env);
  await ensureOrderRiskColumns(conn);
  const rows = await conn.execute('SELECT * FROM orders WHERE id = ? LIMIT 1', [id]);
  const order = Array.isArray(rows) ? rows[0] : rows?.rows?.[0];
  if (!order) return c.json({ error: 'Order not found' }, 404);

  const displayIp = customerIpOrEmpty(c.env, order.customer_ip);
  let geo = displayIp ? parseIpGeo(order.ip_geo) : null;
  if (!geo && displayIp && !isPrivateIp(displayIp)) {
    geo = await lookupIpGeo(c.env, displayIp);
    if (geo) {
      try {
        await conn.execute('UPDATE orders SET ip_geo = ? WHERE id = ?', [JSON.stringify(geo), id]);
      } catch (_) {}
    }
  }

  let courier = null;
  try {
    courier = await steadfastFraudCheck(c.env, order.customer_phone);
  } catch (err) {
    courier = { configured: true, error: err?.message || 'Courier check failed' };
  }
  const placed = withBdPlace(geo);
  const risk = await computeOrderRisk(conn, {
    ...order,
    customer_ip: displayIp || null,
    ip_geo: placed,
    courier,
  });
  return c.json({
    ...risk,
    ip: displayIp || null,
    user_agent: order.user_agent || null,
    geo: displayIp ? placed : null,
    place: orderPlace(order.customer_address),
    tracked: Boolean(displayIp || order.user_agent),
    courier,
  });
});

function parseOrderProductLines(productName) {
  return String(productName || '')
    .split(' + ')
    .map((part) => {
      const line = String(part || '').trim();
      if (!line) return null;
      const color = line.match(/\((?:Color|রঙ):\s*([^)]*)\)/i)?.[1]?.trim() || null;
      const size = line.match(/\((?:Size|সাইজ):\s*([^)]*)\)/i)?.[1]?.trim() || null;
      const qtyRaw = line.match(/\((?:Qty|পরিমাণ):\s*(\d+)\)/i)?.[1];
      const pid = line.match(/\(PID:\s*([^)]+)\)/i)?.[1]?.trim() || null;
      const sku = line.match(/\(SKU:\s*([^)]*)\)/i)?.[1]?.trim() || null;
      return {
        name: line.split('(')[0].trim() || 'Item',
        quantity: Math.max(1, parseInt(qtyRaw, 10) || 1),
        color,
        size,
        pid,
        sku,
      };
    })
    .filter(Boolean);
}

function firstProductImage(row) {
  if (!row) return '';
  if (row.image_url) return String(row.image_url);
  if (Array.isArray(row.images) && row.images[0]) return String(row.images[0]);
  if (typeof row.images === 'string') {
    try {
      const parsed = JSON.parse(row.images);
      if (Array.isArray(parsed) && parsed[0]) return String(parsed[0]);
    } catch (_) {
      if (row.images) return String(row.images);
    }
  }
  return '';
}

function colorVariantImageFromProduct(row, colorName) {
  const want = String(colorName || '').trim().toLowerCase();
  if (!row || !want) return '';
  let colors = row.available_colors;
  if (typeof colors === 'string') {
    try { colors = JSON.parse(colors); } catch (_) { colors = []; }
  }
  if (!Array.isArray(colors)) return '';
  const matched = colors.find((entry) => {
    const name = typeof entry === 'object' ? entry?.name : entry;
    return name && String(name).trim().toLowerCase() === want;
  });
  if (matched && typeof matched === 'object') {
    return String(matched.image || matched.image_url || '') || '';
  }
  return '';
}

function productImageForOrderColor(row, colorName) {
  return colorVariantImageFromProduct(row, colorName) || firstProductImage(row);
}

/**
 * GET /orders/:id/history — previous orders for the same phone (admin ops).
 * One phone-tail query + one products IN (...) lookup (no N+1).
 */
app.get('/orders/:id/history', requireAuth, requireAdmin, async (c) => {
  const id = c.req.param('id');
  const conn = getDb(c.env);
  const rows = await conn.execute(
    'SELECT id, customer_phone, customer_name FROM orders WHERE id = ? LIMIT 1',
    [id]
  );
  const current = Array.isArray(rows) ? rows[0] : rows?.rows?.[0];
  if (!current) return c.json({ error: 'Order not found' }, 404);

  const phone = normalizeBdPhone(current.customer_phone);
  const last10 = phone.slice(-10);
  if (last10.length < 10) {
    return c.json({
      phone: current.customer_phone || '',
      summary: { total: 0, delivered: 0, canceled: 0, pending: 0, spent: 0 },
      orders: [],
    });
  }

  const past = await conn.execute(
    `SELECT id, product_id, product_name, total_amount, status, created_at, delivery_area,
            customer_name, customer_phone, is_gift, recipient_name
     FROM orders
     WHERE id <> ?
       AND status <> 'Deleted'
       AND RIGHT(REPLACE(REPLACE(REPLACE(IFNULL(customer_phone,''), ' ', ''), '-', ''), '+', ''), 10) = ?
     ORDER BY created_at DESC
     LIMIT 25`,
    [id, last10]
  );

  const list = past || [];
  const productIds = new Set();
  for (const order of list) {
    if (order.product_id) productIds.add(String(order.product_id));
    for (const item of parseOrderProductLines(order.product_name)) {
      if (item.pid) productIds.add(String(item.pid));
    }
  }

  const productById = new Map();
  const ids = [...productIds].slice(0, 80);
  if (ids.length) {
    try {
      const products = await conn.execute(
        `SELECT id, image_url, images, available_colors FROM products WHERE id IN (${ids.map(() => '?').join(',')})`,
        ids
      );
      for (const product of products || []) {
        productById.set(String(product.id), product);
      }
    } catch (_) {}
  }

  const summary = { total: 0, delivered: 0, canceled: 0, pending: 0, spent: 0 };
  const orders = list.map((order) => {
    summary.total += 1;
    const st = String(order.status || '');
    const stLower = st.toLowerCase();
    if (stLower === 'delivered' || stLower === 'completed') summary.delivered += 1;
    else if (stLower === 'canceled' || stLower === 'cancelled') summary.canceled += 1;
    else if (stLower !== 'deleted') summary.pending += 1;
    const amount = Number(String(order.total_amount || '').replace(/[^0-9.]/g, '')) || 0;
    if (stLower !== 'canceled' && stLower !== 'cancelled' && stLower !== 'deleted') {
      summary.spent += amount;
    }
    const items = parseOrderProductLines(order.product_name).map((item) => {
      const product = (item.pid && productById.get(String(item.pid)))
        || (order.product_id && productById.get(String(order.product_id)))
        || null;
      return {
        ...item,
        image: productImageForOrderColor(product, item.color) || '',
      };
    });
    return {
      id: order.id,
      status: order.status || 'Pending',
      created_at: order.created_at,
      total_amount: order.total_amount,
      delivery_area: order.delivery_area || '',
      customer_name: order.customer_name || '',
      is_gift: order.is_gift === true || order.is_gift === 1 || order.is_gift === '1' ? 1 : 0,
      items,
    };
  });

  return c.json({
    phone: current.customer_phone || '',
    customer_name: current.customer_name || '',
    summary,
    orders,
  });
});

// POST /orders/:id/steadfast — create Steadfast consignment + mark Shipped
app.post('/orders/:id/steadfast', requireAuth, requireAdmin, async (c) => {
  const id = c.req.param('id');
  const cfg = getSteadfastConfig(c.env);
  if (!cfg.configured) {
    return c.json({
      error: 'Steadfast API keys missing. Set STEADFAST_API_KEY and STEADFAST_SECRET_KEY on the server.',
    }, 503);
  }

  const conn = getDb(c.env);
  await ensureOrderSteadfastColumns(conn);

  const rows = await conn.execute('SELECT * FROM orders WHERE id = ? LIMIT 1', [id]);
  const order = Array.isArray(rows) ? rows[0] : rows?.rows?.[0];
  if (!order) return c.json({ error: 'Order not found' }, 404);

  if (order.tracking_code || order.steadfast_consignment_id) {
    return c.json({
      error: 'Already booked on Steadfast',
      tracking_code: order.tracking_code,
      consignment_id: order.steadfast_consignment_id,
      steadfast_status: order.steadfast_status,
    }, 409);
  }

  const parcelTo = giftRecipientFromOrder(order);
  const phone = parcelTo.phone;
  if (phone.length !== 11 || !phone.startsWith('01')) {
    const rawPhone = order.is_gift ? (order.recipient_phone || order.customer_phone) : order.customer_phone;
    return c.json({ error: `Invalid recipient phone (need 11-digit BD mobile). Got: ${rawPhone || 'empty'}` }, 400);
  }

  const address = String(order.customer_address || '').trim();
  if (!address || address.length < 5) {
    return c.json({ error: 'Customer address is required for courier booking' }, 400);
  }

  const name = parcelTo.name;
  const invoice = orderInvoiceId(order);
  const cod = orderCodAmount(order);
  const itemDesc = String(order.product_name || 'Fashion items').slice(0, 200);
  const note = [
    order.is_gift ? `Gift — buyer: ${order.customer_name || ''} ${order.customer_phone || ''}`.trim() : '',
    order.delivery_area ? `Area: ${order.delivery_area}` : '',
    order.size ? `Size: ${order.size}` : '',
    order.color ? `Color: ${order.color}` : '',
    customerNoteText(order.customer_note).slice(0, 200),
  ]
    .filter(Boolean)
    .join(' | ')
    .slice(0, 480);

  try {
    const data = await steadfastCreateOrder(c.env, {
      invoice,
      recipient_name: name,
      recipient_phone: phone,
      recipient_address: address.slice(0, 250),
      cod_amount: Number(cod.toFixed(2)),
      note: note || undefined,
      item_description: itemDesc,
      delivery_type: 0,
    });

    const consignment = data.consignment || data;
    const tracking = consignment.tracking_code || null;
    const consignmentId = consignment.consignment_id != null ? String(consignment.consignment_id) : null;
    const sfStatus = consignment.status || 'in_review';

    await conn.execute(
      `UPDATE orders SET
        tracking_code = ?,
        steadfast_consignment_id = ?,
        steadfast_status = ?,
        status = CASE WHEN status IN ('Pending', 'Confirmed') OR status IS NULL OR status = '' THEN 'Shipped' ELSE status END
      WHERE id = ?`,
      [tracking, consignmentId, sfStatus, id]
    );

    return c.json({
      success: true,
      tracking_code: tracking,
      consignment_id: consignmentId,
      steadfast_status: sfStatus,
      invoice,
      message: data.message || 'Consignment created',
    });
  } catch (err) {
    console.error('Steadfast create error:', err?.message || err, err?.payload);
    return c.json({ error: err.message || 'Steadfast booking failed', details: err.payload || null }, 502);
  }
});

function mapSteadfastToOrderStatus(sfStatus, currentStatus) {
  const s = String(sfStatus || '').trim().toLowerCase();
  if (!s || currentStatus === 'Deleted') return currentStatus;
  if (
    s === 'delivered' ||
    s === 'delivered_approval_pending' ||
    s === 'partial_delivered' ||
    s === 'partial_delivered_approval_pending'
  ) {
    return 'Delivered';
  }
  if (s === 'cancelled' || s === 'cancelled_approval_pending') {
    return 'Canceled';
  }
  if (currentStatus === 'Pending' || currentStatus === 'Confirmed' || !currentStatus) {
    return 'Shipped';
  }
  return currentStatus;
}

async function syncSingleOrderSteadfast(env, conn, order) {
  let data;
  if (order.tracking_code) {
    data = await steadfastStatusByTracking(env, order.tracking_code);
  } else if (order.steadfast_consignment_id) {
    data = await steadfastStatusByCid(env, order.steadfast_consignment_id);
  } else {
    data = await steadfastStatusByInvoice(env, orderInvoiceId(order));
  }
  const sfStatus =
    (typeof data?.delivery_status === 'string' && data.delivery_status) ||
    data?.consignment?.delivery_status ||
    data?.consignment?.status ||
    null;

  let nextStatus = order.status;
  if (sfStatus) {
    nextStatus = mapSteadfastToOrderStatus(sfStatus, order.status);
    if (nextStatus !== order.status) {
      await conn.execute('UPDATE orders SET steadfast_status = ?, status = ? WHERE id = ?', [
        String(sfStatus),
        nextStatus,
        order.id,
      ]);
      await logServerActivity(env, conn, {
        level: 'info',
        category: 'order',
        title: `Steadfast auto-updated #${String(order.id).slice(-6).toUpperCase()} → ${nextStatus}`,
        message: `Courier status: ${sfStatus}`,
        actor: 'steadfast-sync',
        meta: { order_id: order.id, steadfast_status: sfStatus, from: order.status, to: nextStatus },
      });
    } else if (String(sfStatus) !== String(order.steadfast_status || '')) {
      await conn.execute('UPDATE orders SET steadfast_status = ? WHERE id = ?', [
        String(sfStatus),
        order.id,
      ]);
    }
  }
  return { data, sfStatus, nextStatus };
}

// GET /orders/:id/steadfast — refresh Steadfast status & auto-update order status
app.get('/orders/:id/steadfast', requireAuth, requireAdmin, async (c) => {
  const id = c.req.param('id');
  const cfg = getSteadfastConfig(c.env);
  if (!cfg.configured) return c.json({ error: 'Steadfast not configured' }, 503);

  const conn = getDb(c.env);
  await ensureOrderSteadfastColumns(conn);
  const rows = await conn.execute('SELECT * FROM orders WHERE id = ? LIMIT 1', [id]);
  const order = Array.isArray(rows) ? rows[0] : rows?.rows?.[0];
  if (!order) return c.json({ error: 'Order not found' }, 404);

  try {
    const { data, sfStatus, nextStatus } = await syncSingleOrderSteadfast(c.env, conn, order);
    return c.json({
      success: true,
      data,
      steadfast_status: sfStatus,
      status: nextStatus,
      tracking_code: order.tracking_code,
    });
  } catch (err) {
    return c.json({ error: err.message || 'Status check failed' }, 502);
  }
});

// POST /admin/steadfast/sync-orders — auto-sync open Steadfast orders
app.post('/admin/steadfast/sync-orders', requireAuth, requireAdmin, async (c) => {
  const cfg = getSteadfastConfig(c.env);
  if (!cfg.configured) return c.json({ skipped: true, updated: [] });

  const conn = getDb(c.env);
  await ensureOrderSteadfastColumns(conn);
  try {
    const rows = await conn.execute(
      `SELECT id, status, tracking_code, steadfast_consignment_id, steadfast_status
       FROM orders
       WHERE (tracking_code IS NOT NULL AND tracking_code != ''
              OR steadfast_consignment_id IS NOT NULL AND steadfast_consignment_id != '')
         AND status NOT IN ('Delivered', 'Completed', 'Canceled', 'Cancelled', 'Deleted')
       ORDER BY created_at DESC
       LIMIT 30`
    );
    const list = Array.isArray(rows) ? rows : [];
    const updated = [];
    for (let i = 0; i < list.length; i += 5) {
      const batch = list.slice(i, i + 5);
      await Promise.all(
        batch.map(async (ord) => {
          try {
            const { sfStatus, nextStatus } = await syncSingleOrderSteadfast(c.env, conn, ord);
            if (
              (sfStatus && String(sfStatus) !== String(ord.steadfast_status || '')) ||
              nextStatus !== ord.status
            ) {
              updated.push({
                id: ord.id,
                steadfast_status: sfStatus || ord.steadfast_status,
                status: nextStatus,
              });
            }
          } catch (_) {
            // ignore individual courier lookup timeout
          }
        })
      );
    }
    return c.json({ success: true, checked: list.length, updated });
  } catch (err) {
    return c.json({ error: err?.message || 'Steadfast sync failed', updated: [] }, 500);
  }
});

function steadfastFail(c, err, fallback) {
  const status = err?.status && err.status >= 400 && err.status < 600 ? err.status : 502;
  return c.json({ error: err?.message || fallback }, status);
}

// GET /admin/steadfast/balance
app.get('/admin/steadfast/balance', requireAuth, requireSuperAdmin, async (c) => {
  try {
    const data = await steadfastGetBalance(c.env);
    return c.json({ success: true, data });
  } catch (err) {
    return steadfastFail(c, err, 'Balance check failed');
  }
});

// GET /admin/steadfast/payments?page=1
app.get('/admin/steadfast/payments', requireAuth, requireSuperAdmin, async (c) => {
  const page = Math.max(1, parseInt(c.req.query('page'), 10) || 1);
  try {
    const data = await steadfastPayments(c.env, page);
    return c.json({ success: true, page, items: steadfastList(data), data });
  } catch (err) {
    return steadfastFail(c, err, 'Could not load payouts');
  }
});

// GET /admin/steadfast/payments/:id
app.get('/admin/steadfast/payments/:id', requireAuth, requireSuperAdmin, async (c) => {
  try {
    const data = await steadfastPayment(c.env, c.req.param('id'));
    return c.json({ success: true, data });
  } catch (err) {
    return steadfastFail(c, err, 'Could not load payout');
  }
});

// GET /admin/steadfast/returns?page=1
app.get('/admin/steadfast/returns', requireAuth, requireSuperAdmin, async (c) => {
  const page = Math.max(1, parseInt(c.req.query('page'), 10) || 1);
  try {
    const data = await steadfastReturnRequests(c.env, page);
    return c.json({ success: true, page, items: steadfastList(data), data });
  } catch (err) {
    return steadfastFail(c, err, 'Could not load return requests');
  }
});

// POST /admin/steadfast/returns
app.post('/admin/steadfast/returns', requireAuth, requireSuperAdmin, async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const target = {};
  if (body.consignment_id) target.consignment_id = body.consignment_id;
  else if (body.tracking_code) target.tracking_code = String(body.tracking_code).trim();
  else if (body.invoice) target.invoice = String(body.invoice).trim();
  if (!Object.keys(target).length) {
    return c.json({ error: 'Provide a consignment id, tracking code, or invoice' }, 400);
  }
  try {
    const data = await steadfastCreateReturn(c.env, target, body.reason);
    return c.json({ success: true, data });
  } catch (err) {
    return steadfastFail(c, err, 'Return request failed');
  }
});

// GET /admin/steadfast/track?invoice=&tracking=&cid=
app.get('/admin/steadfast/track', requireAuth, requireSuperAdmin, async (c) => {
  const invoice = String(c.req.query('invoice') || '').trim();
  const tracking = String(c.req.query('tracking') || '').trim();
  const cid = String(c.req.query('cid') || '').trim();
  if (!invoice && !tracking && !cid) {
    return c.json({ error: 'Provide an invoice, tracking code, or consignment id' }, 400);
  }
  try {
    let status;
    let returnStatus = null;
    let timeline = [];
    if (cid) {
      status = await steadfastStatusByCid(c.env, cid);
      try { returnStatus = await steadfastReturnStatusByCid(c.env, cid); } catch (_) {}
    } else if (tracking) {
      status = await steadfastStatusByTracking(c.env, tracking);
    } else {
      status = await steadfastStatusByInvoice(c.env, invoice);
      try {
        const steps = await steadfastTrackingByInvoice(c.env, invoice);
        timeline = steadfastList(steps);
      } catch (_) {}
    }
    return c.json({ success: true, status, returnStatus, timeline });
  } catch (err) {
    return steadfastFail(c, err, 'Tracking lookup failed');
  }
});

// GET /admin/steadfast/police-stations
app.get('/admin/steadfast/police-stations', requireAuth, requireSuperAdmin, async (c) => {
  try {
    const data = await steadfastPoliceStations(c.env);
    return c.json({ success: true, items: steadfastList(data) });
  } catch (err) {
    return steadfastFail(c, err, 'Could not load thanas');
  }
});

function dhakaDay(value = new Date()) {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

function addDhakaDays(iso, days) {
  const next = new Date(`${iso}T12:00:00+06:00`).getTime() + days * 86400000;
  return dhakaDay(new Date(next));
}

function steadfastBucket(order) {
  const courier = String(order.steadfast_status || '').toLowerCase();
  if (courier.includes('return')) return 'returned';
  if (courier.includes('cancel')) return 'cancelled';
  if (courier.includes('deliver')) return 'delivered';
  if (order.status === 'Delivered' || order.status === 'Completed') return 'delivered';
  if (order.status === 'Canceled' || order.status === 'Cancelled') return 'cancelled';
  return 'inTransit';
}

function steadfastOrderMoney(order) {
  const canceled = order.status === 'Canceled' || order.status === 'Cancelled' || steadfastBucket(order) === 'cancelled';
  const total = Number(String(order.total_amount ?? '').replace(/[^0-9.]/g, '')) || 0;
  const charge = Number(order.delivery_charge) || 0;
  if (canceled) return { cod: 0, charge, advance: 0, due: 0 };
  const confirmed = Boolean(order.is_advance_paid)
    || order.payment_status === 'Advance Paid'
    || order.payment_status === 'Fully Paid';
  let advance = 0;
  if (confirmed) {
    const raw = order.advance_paid_amount;
    if (raw !== null && raw !== undefined && raw !== '' && Number.isFinite(Number(raw))) {
      advance = Math.max(0, Number(raw));
    } else if (order.is_exclusive_order) {
      advance = 500;
    } else if (order.delivery_area === 'mirsarai' && charge === 0) {
      advance = 100;
    } else {
      advance = charge;
    }
  }
  const delivered = steadfastBucket(order) === 'delivered';
  const due = order.payment_status === 'Fully Paid' || delivered ? 0 : Math.max(0, total - advance);
  return { cod: total, charge, advance, due };
}

function blankSteadfastTotals() {
  return { parcels: 0, delivered: 0, inTransit: 0, cancelled: 0, returned: 0, cod: 0, deliveryCharge: 0, advance: 0, due: 0 };
}

function addSteadfastParcel(bucket, order) {
  const money = steadfastOrderMoney(order);
  bucket.parcels += 1;
  bucket[steadfastBucket(order)] += 1;
  bucket.cod = Math.round((bucket.cod + money.cod) * 100) / 100;
  bucket.deliveryCharge = Math.round((bucket.deliveryCharge + money.charge) * 100) / 100;
  bucket.advance = Math.round((bucket.advance + money.advance) * 100) / 100;
  bucket.due = Math.round((bucket.due + money.due) * 100) / 100;
}

function periodLabel(key, grain) {
  if (grain === 'year') return key;
  const [year, month, day] = key.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day || 1));
  if (grain === 'month') {
    return date.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  }
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

let phoneParcelsReady = false;
async function ensurePhoneParcelsTable(conn) {
  if (phoneParcelsReady) return;
  await conn.execute(`
    CREATE TABLE IF NOT EXISTS steadfast_phone_parcels (
      ref_code VARCHAR(64) PRIMARY KEY,
      tracking_code VARCHAR(64) NULL,
      invoice VARCHAR(64) NULL,
      consignment_id VARCHAR(64) NULL,
      booked_on DATE NOT NULL,
      delivery_status VARCHAR(64) NULL,
      cod_amount DECIMAL(10,2) NULL,
      delivery_charge DECIMAL(10,2) NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
  phoneParcelsReady = true;
}

function phoneParcelStatus(payload) {
  const nested = payload?.consignment && typeof payload.consignment === 'object' ? payload.consignment : {};
  const raw = payload?.delivery_status || nested.delivery_status || nested.status || payload?.status;
  const text = String(raw ?? '').trim();
  if (!text || /^\d+$/.test(text) || text === 'true' || text === 'false' || text === 'success') return '';
  return text;
}

function phoneParcelMoney(payload) {
  const nested = payload?.consignment || payload?.data || {};
  const num = (value) => Number(String(value ?? '').replace(/[^0-9.]/g, '')) || 0;
  return {
    cod: num(nested.cod_amount ?? nested.cod ?? payload?.cod_amount),
    charge: num(nested.delivery_charge ?? nested.charge ?? payload?.delivery_charge),
    tracking: String(nested.tracking_code || payload?.tracking_code || '').slice(0, 64),
    invoice: String(nested.invoice || payload?.invoice || '').slice(0, 64),
    cid: String(nested.consignment_id || payload?.consignment_id || '').slice(0, 64),
  };
}

function addPhoneParcelTotals(bucket, row) {
  const status = String(row.delivery_status || '').toLowerCase();
  let kind = 'inTransit';
  if (status.includes('return')) kind = 'returned';
  else if (status.includes('cancel')) kind = 'cancelled';
  else if (status.includes('deliver')) kind = 'delivered';
  bucket.parcels += 1;
  bucket[kind] += 1;
  const canceled = kind === 'cancelled' || kind === 'returned';
  const cod = canceled ? 0 : (Number(row.cod_amount) || 0);
  const charge = Number(row.delivery_charge) || 0;
  const due = kind === 'delivered' || canceled ? 0 : cod;
  bucket.cod = Math.round((bucket.cod + cod) * 100) / 100;
  bucket.deliveryCharge = Math.round((bucket.deliveryCharge + charge) * 100) / 100;
  bucket.due = Math.round((bucket.due + due) * 100) / 100;
}

// POST /admin/steadfast/phone-parcels — phone/app bookings Steadfast does not list
app.post('/admin/steadfast/phone-parcels', requireAuth, requireSuperAdmin, async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const bookedOn = String(body.booked_on || dhakaDay(new Date())).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(bookedOn)) {
    return c.json({ error: 'Choose the date these parcels were booked.' }, 400);
  }
  const refs = String(body.refs || '')
    .split(/[\s,]+/)
    .map((part) => part.trim())
    .filter(Boolean)
    .slice(0, 40);
  if (!refs.length) return c.json({ error: 'Paste at least one tracking code or invoice.' }, 400);

  const conn = getDb(c.env);
  await ensurePhoneParcelsTable(conn);
  await ensureOrderSteadfastColumns(conn);
  const saved = [];
  const skipped = [];

  for (const ref of refs) {
    const existingOrder = await conn.execute(
      `SELECT id FROM orders
       WHERE tracking_code = ? OR steadfast_consignment_id = ? OR id = ?
       LIMIT 1`,
      [ref, ref, ref]
    );
    if (existingOrder?.[0]) {
      skipped.push({ ref, reason: 'Already in website orders' });
      continue;
    }
    let status = null;
    try {
      status = /^[0-9]+$/.test(ref) && ref.length >= 5
        ? await steadfastStatusByCid(c.env, ref)
        : await steadfastStatusByTracking(c.env, ref);
    } catch (_) {
      try { status = await steadfastStatusByInvoice(c.env, ref); } catch (_) {}
    }
    const deliveryStatus = phoneParcelStatus(status || {});
    if (!deliveryStatus) {
      skipped.push({ ref, reason: 'Steadfast did not recognize this code' });
      continue;
    }
    const money = phoneParcelMoney(status || {});
    await conn.execute(
      `INSERT INTO steadfast_phone_parcels
        (ref_code, tracking_code, invoice, consignment_id, booked_on, delivery_status, cod_amount, delivery_charge)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
        tracking_code = VALUES(tracking_code),
        invoice = VALUES(invoice),
        consignment_id = VALUES(consignment_id),
        booked_on = VALUES(booked_on),
        delivery_status = VALUES(delivery_status),
        cod_amount = VALUES(cod_amount),
        delivery_charge = VALUES(delivery_charge)`,
      [
        ref.slice(0, 64),
        money.tracking || null,
        money.invoice || null,
        money.cid || null,
        bookedOn,
        deliveryStatus.slice(0, 64),
        money.cod,
        money.charge,
      ]
    );
    saved.push(ref);
  }

  return c.json({ success: true, saved, skipped });
});

// GET /admin/steadfast/report?range=daily|monthly|yearly|custom&from=&to=
app.get('/admin/steadfast/report', requireAuth, requireSuperAdmin, async (c) => {
  const range = String(c.req.query('range') || 'daily');
  const today = dhakaDay(new Date());
  let from = `${today.slice(0, 7)}-01`;
  let to = today;
  let grain = 'day';
  if (range === 'monthly') {
    from = `${today.slice(0, 4)}-01-01`;
    grain = 'month';
  } else if (range === 'yearly') {
    from = '2020-01-01';
    grain = 'year';
  } else if (range === 'custom') {
    from = String(c.req.query('from') || '').slice(0, 10);
    to = String(c.req.query('to') || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) {
      return c.json({ error: 'Choose a valid from and to date' }, 400);
    }
    const span = Math.round((new Date(`${to}T12:00:00+06:00`) - new Date(`${from}T12:00:00+06:00`)) / 86400000);
    if (span > 800) return c.json({ error: 'Custom range can be at most 800 days' }, 400);
    grain = span > 62 ? 'month' : 'day';
  } else if (range !== 'daily') {
    return c.json({ error: 'Unknown report range' }, 400);
  }

    const conn = getDb(c.env);
  try {
    await ensureOrderSteadfastColumns(conn);
    await ensureOrderPaymentColumns(conn);
    await ensurePhoneParcelsTable(conn);
    const rows = await conn.execute(
      `SELECT created_at, total_amount, delivery_charge, status, steadfast_status,
              advance_paid_amount, is_advance_paid, payment_status, is_exclusive_order, delivery_area
       FROM orders
       WHERE (status IS NULL OR status <> 'Deleted')
         AND (
           (tracking_code IS NOT NULL AND tracking_code <> '')
           OR (steadfast_consignment_id IS NOT NULL AND steadfast_consignment_id <> '')
         )`
    );
    const grouped = new Map();
    const touch = (key) => {
      if (!grouped.has(key)) grouped.set(key, blankSteadfastTotals());
      return grouped.get(key);
    };
    if (grain === 'day') {
      let cursor = from;
      let guard = 0;
      while (cursor <= to && guard < 900) {
        touch(cursor);
        cursor = addDhakaDays(cursor, 1);
        guard += 1;
      }
    } else if (grain === 'month' && range === 'monthly') {
      const year = today.slice(0, 4);
      const lastMonth = Number(today.slice(5, 7));
      for (let month = 1; month <= lastMonth; month += 1) {
        touch(`${year}-${String(month).padStart(2, '0')}`);
      }
    }

    for (const order of rows || []) {
      const day = dhakaDay(order.created_at);
      if (!day || day < from || day > to) continue;
      const key = grain === 'year' ? day.slice(0, 4) : grain === 'month' ? day.slice(0, 7) : day;
      addSteadfastParcel(touch(key), order);
    }

    const phoneRows = await conn.execute(
      `SELECT ref_code, tracking_code, invoice, consignment_id, booked_on, delivery_status, cod_amount, delivery_charge
       FROM steadfast_phone_parcels
       WHERE booked_on >= ? AND booked_on <= ?`,
      [from, to]
    );
    let refreshed = 0;
    for (const parcel of phoneRows || []) {
      const current = String(parcel.delivery_status || '').toLowerCase();
      const finished = current.includes('deliver') || current.includes('cancel') || current.includes('return');
      if (finished || refreshed >= 15) continue;
      refreshed += 1;
      let status = null;
      try {
        if (parcel.consignment_id) status = await steadfastStatusByCid(c.env, parcel.consignment_id);
        else if (parcel.tracking_code) status = await steadfastStatusByTracking(c.env, parcel.tracking_code);
        else status = await steadfastStatusByInvoice(c.env, parcel.invoice || parcel.ref_code);
      } catch (_) {
        try { status = await steadfastStatusByInvoice(c.env, parcel.invoice || parcel.ref_code); } catch (_) {}
      }
      const nextStatus = phoneParcelStatus(status || {});
      if (!nextStatus) continue;
      const money = phoneParcelMoney(status || {});
      parcel.delivery_status = nextStatus;
      if (money.cod) parcel.cod_amount = money.cod;
      if (money.charge) parcel.delivery_charge = money.charge;
      await conn.execute(
        `UPDATE steadfast_phone_parcels
         SET delivery_status = ?, cod_amount = ?, delivery_charge = ?
         WHERE ref_code = ?`,
        [nextStatus.slice(0, 64), Number(parcel.cod_amount) || 0, Number(parcel.delivery_charge) || 0, parcel.ref_code]
      );
    }
    for (const parcel of phoneRows || []) {
      const day = dhakaDay(parcel.booked_on);
      if (!day) continue;
      const key = grain === 'year' ? day.slice(0, 4) : grain === 'month' ? day.slice(0, 7) : day;
      addPhoneParcelTotals(touch(key), parcel);
    }

    const list = [...grouped.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([key, totals]) => ({ key, label: periodLabel(key, grain), ...totals }));
    const totals = blankSteadfastTotals();
    for (const row of list) {
      totals.parcels += row.parcels;
      totals.delivered += row.delivered;
      totals.inTransit += row.inTransit;
      totals.cancelled += row.cancelled;
      totals.returned += row.returned;
      totals.cod = Math.round((totals.cod + row.cod) * 100) / 100;
      totals.deliveryCharge = Math.round((totals.deliveryCharge + row.deliveryCharge) * 100) / 100;
      totals.advance = Math.round((totals.advance + row.advance) * 100) / 100;
      totals.due = Math.round((totals.due + row.due) * 100) / 100;
    }
    return c.json({
      success: true,
      range,
      grain,
      from,
      to,
      totals,
      rows: list,
      phone_parcels: (phoneRows || []).length,
    });
  } catch (err) {
    return c.json({ error: err.message || 'Could not build the Steadfast report' }, 500);
  }
});

// POST /admin/steadfast/pickup
app.post('/admin/steadfast/pickup', requireAuth, requireSuperAdmin, async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const payload = {
    address_id: Number(body.address_id),
    police_station_id: Number(body.police_station_id),
    address: String(body.address || '').trim().slice(0, 255),
    contact_number: normalizeBdPhone(body.contact_number),
    note: String(body.note || '').trim().slice(0, 500),
    estim_qty: Math.max(1, parseInt(body.estim_qty, 10) || 1),
  };
  if (!payload.address_id || !payload.police_station_id || !payload.address || !/^01[3-9]\d{8}$/.test(payload.contact_number)) {
    return c.json({ error: 'Address ID, thana, address, and a valid mobile number are required' }, 400);
  }
  try {
    const data = await steadfastCreatePickup(c.env, payload);
    return c.json({ success: true, data });
  } catch (err) {
    return steadfastFail(c, err, 'Pickup request failed');
  }
});

// Bulk delete by status — used by Admin "Empty Bin" feature
app.delete('/orders', requireAuth, requireAdmin, async (c) => {
  const status = c.req.query('status');
  if (!status) return c.json({ error: 'status query param required' }, 400);
  const conn = getDb(c.env);
  await ensureOrderStockRestoredColumn(conn);
  const tx = await conn.begin();
  try {
    const orders = await tx.execute('SELECT * FROM orders WHERE status = ? FOR UPDATE', [status]);
    let restoredAny = false;
    for (const order of orders) {
      // Flag + Cancelled/Deleted status: stock already returned — do not double-restore
      if (!orderStockAlreadyReturned(order)) {
        await restoreOrderStock(tx, order);
        try {
          await tx.execute('UPDATE orders SET stock_restored = 1 WHERE id = ?', [order.id]);
        } catch (_) {
          /* column may be missing on older schemas */
        }
        restoredAny = true;
      }
    }
    await tx.execute('DELETE FROM orders WHERE status = ?', [status]);
    await tx.commit();
    if (restoredAny) {
      await bumpCatalogVersion(c);
      runInBackground(c, () => prewarmCatalogCache(c));
    }
    return c.json({ success: true });
  } catch (err) {
    await tx.rollback();
    console.error('Bulk order delete error:', err);
    return c.json({ error: err.message }, 500);
  }
});

app.delete('/orders/:id', requireAuth, requireAdmin, async (c) => {
  const conn = getDb(c.env);
  await ensureOrderStockRestoredColumn(conn);
  const id = c.req.param('id');
  const tx = await conn.begin();
  try {
    let stockWasRestored = false;
    // 1. Fetch order with row lock
    const orders = await tx.execute('SELECT * FROM orders WHERE id = ? FOR UPDATE', [id]);
    if (orders.length > 0) {
      const order = orders[0];

      // 2. Restore stock unless already restored (flag or Cancelled/Deleted transition)
      if (!orderStockAlreadyReturned(order)) {
        await restoreOrderStock(tx, order);
        try {
          await tx.execute('UPDATE orders SET stock_restored = 1 WHERE id = ?', [order.id]);
        } catch (_) {
          /* column may be missing on older schemas */
        }
        stockWasRestored = true;
      }

      // 3. Delete order
      await tx.execute('DELETE FROM orders WHERE id = ?', [id]);
    }
    await tx.commit();
    runInBackground(c, () =>
      logServerActivity(c.env, conn, {
        level: 'warn',
        category: 'order',
        title: `Order #${String(id).slice(-6).toUpperCase()} permanently deleted`,
        message: stockWasRestored ? 'Stock restored on deletion.' : 'Deleted from database.',
        actor: c.get('user')?.email || 'admin',
        meta: { order_id: id, stock_restored: stockWasRestored },
      })
    );
    if (stockWasRestored) {
      await bumpCatalogVersion(c);
      runInBackground(c, () => prewarmCatalogCache(c));
    }
    return c.json({ success: true });
  } catch (err) {
    await tx.rollback();
    console.error('Order deletion transaction error:', err);
    return c.json({ error: err.message }, 500);
  }
});

app.get('/orders/track', async (c) => {
  if (!(await checkRateLimitKV(c, 'order-track', 12, 60000))) {
    return c.json({ error: 'Too many tries. Please wait a minute.', data: [] }, 429);
  }

  const query = (c.req.query('query') || '').trim();
  const phone = (c.req.query('phone') || '').trim();
  const code = (c.req.query('code') || '').trim();
  const conn = getDb(c.env);
  await ensureOrderTrackCodeColumn(conn);

  const empty = { data: [] };
  const notDeleted = `(status IS NULL OR status <> 'Deleted')`;

  // UUID / order-id alone: slim status only (no name/phone/address/payment PII).
  // Full publicOrderRow requires matching phone (or phone + track_code).
  if (isStoredOrderId(query) && !phone && !code) {
    const rows = await conn.execute(
      `SELECT * FROM orders WHERE id = ? AND ${notDeleted} LIMIT 1`,
      [query]
    );
    const row = rows?.[0];
    if (!row) return c.json(empty);
    return c.json({ data: [publicOrderRow(row, false)] });
  }

  const tail = phoneTail(phone);
  if (tail.length < 10) return c.json(empty);

  const codePlain = toAsciiDigits(code).replace(/\s/g, '');
  const codeDigits = codePlain.replace(/\D/g, '');
  const isSix = /^\d{6}$/.test(codePlain);
  const lookupId = isStoredOrderId(code) ? code.trim() : (isStoredOrderId(query) ? query : '');
  if (!isSix && !lookupId) return c.json(empty);

  const phoneSql = `RIGHT(REPLACE(REPLACE(REPLACE(IFNULL(customer_phone,''), ' ', ''), '-', ''), '+', ''), 10) = ?`;
  const rows = isSix && !lookupId
    ? await conn.execute(
        `SELECT * FROM orders WHERE track_code = ? AND ${phoneSql} AND ${notDeleted} ORDER BY created_at DESC LIMIT 5`,
        [codeDigits, tail]
      )
    : await conn.execute(
        `SELECT * FROM orders WHERE id = ? AND ${phoneSql} AND ${notDeleted} LIMIT 1`,
        [lookupId, tail]
      );

  // Phone (+ track_code or order id) verified → full row for guest track UI.
  return c.json({ data: (rows || []).map((row) => publicOrderRow(row, true)) });
});

// ============================================
// REVIEWS
// ============================================
async function ensureReviewImageColumn(conn) {
  try {
    await conn.execute('ALTER TABLE reviews ADD COLUMN image_url VARCHAR(500) NULL');
  } catch (_) {}
}

app.get('/reviews', async (c) => {
  const pid = c.req.query('product_id') || '';
  const featured = c.req.query('featured') === '1' || c.req.query('home') === '1';
  const cacheKey = `cache:reviews:${pid || 'all'}:${featured ? 'feat' : 'all'}`;
  const cached = await kvGet(c, cacheKey);
  if (cached) {
    c.header('Cache-Control', 'public, max-age=60, s-maxage=300');
    return c.json(cached);
  }

  const conn = getDb(c.env);
  await ensureReviewImageColumn(conn);
  let res;
  if (featured) {
    try {
      res = await conn.execute(
        "SELECT * FROM reviews WHERE rating >= 4 AND image_url IS NOT NULL AND image_url <> '' ORDER BY created_at DESC LIMIT 24"
      );
    } catch (_) {
      res = await conn.execute(
        'SELECT * FROM reviews WHERE rating >= 4 ORDER BY created_at DESC LIMIT 24'
      );
    }
  } else if (pid) {
    res = await conn.execute(
      'SELECT * FROM reviews WHERE product_id = ? ORDER BY created_at DESC',
      [pid]
    );
  } else {
    res = await conn.execute('SELECT * FROM reviews ORDER BY created_at DESC LIMIT 200');
  }
  const responseData = { data: res };
  await kvSet(c, cacheKey, responseData, 120);
  c.header('Cache-Control', 'public, max-age=60, s-maxage=300');
  return c.json(responseData);
});

app.post('/reviews', async (c) => {
  if (!(await checkRateLimitKV(c, 'reviews', 8, 60000))) {
    return c.json({ error: 'Too many review submissions. Please try again later.' }, 429);
  }
  const r = await c.req.json().catch(() => ({}));
  const rating = Math.min(5, Math.max(1, parseInt(r.rating, 10) || 5));
  const comment = String(r.comment || '').trim().slice(0, 1000);
  const customerName = String(r.customer_name || 'Customer').trim().slice(0, 80);
  if (!comment && !r.product_id) {
    return c.json({ error: 'Comment is required' }, 400);
  }
  const conn = getDb(c.env);
  const id = crypto.randomUUID();
  await conn.execute(
    'INSERT INTO reviews (id, rating, comment, customer_name, product_id, product_name) VALUES (?, ?, ?, ?, ?, ?)',
    [id, rating, comment || null, customerName, r.product_id || null, r.product_name || null]
  );
  await kvDelete(c, 'cache:reviews');
  try {
    const keys = ['cache:reviews:all:all', 'cache:reviews:all:feat', `cache:reviews:${r.product_id || ''}:all`];
    for (const k of keys) await kvDelete(c, k);
  } catch (_) {}
  return c.json({ success: true, id });
});

// Admin can create homepage / product testimonials without a product order
app.post('/admin/reviews', requireAuth, requireAdmin, async (c) => {
  const r = await c.req.json().catch(() => ({}));
  const rating = Math.min(5, Math.max(1, parseInt(r.rating, 10) || 5));
  const comment = String(r.comment || '').trim().slice(0, 1000);
  const customerName = String(r.customer_name || 'Customer').trim().slice(0, 80);
  const imageUrl = String(r.image_url || '').trim().slice(0, 500);
  if (!comment && !imageUrl) return c.json({ error: 'Comment or screenshot is required' }, 400);
  const conn = getDb(c.env);
  await ensureReviewImageColumn(conn);
  const id = crypto.randomUUID();
  await conn.execute(
    'INSERT INTO reviews (id, rating, comment, customer_name, product_id, product_name, image_url) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [id, rating, comment || null, customerName, r.product_id || null, r.product_name || null, imageUrl || null]
  );
  await kvDelete(c, 'cache:reviews');
  try {
    for (const k of ['cache:reviews:all:all', 'cache:reviews:all:feat']) await kvDelete(c, k);
  } catch (_) {}
  return c.json({ success: true, id });
});

app.delete('/admin/reviews/:id', requireAuth, requireAdmin, async (c) => {
  const id = c.req.param('id');
  const conn = getDb(c.env);
  await conn.execute('DELETE FROM reviews WHERE id = ?', [id]);
  await kvDelete(c, 'cache:reviews');
  return c.json({ success: true });
});

// ============================================
// SETTINGS
// ============================================
app.get('/settings', async (c) => {
  const isNoCache = await isAdminOrNoCache(c);
  const ver = await getCatalogVersion(c);
  const cacheKey = `cache:${ver}:settings`;

  if (!isNoCache) {
    const cached = await kvGet(c, cacheKey);
    if (cached) {
      c.header('Cache-Control', 'public, max-age=60, s-maxage=600, stale-while-revalidate=1200');
      c.header('X-Cache-Status', 'HIT');
      return c.json(cached);
    }
  }

  const conn = getDb(c.env);
  const res = await conn.execute("SELECT `key`, value FROM site_settings WHERE `key` NOT LIKE 'ping:%' AND `key` NOT LIKE 'rl:%' AND `key` NOT LIKE 'site_visitors%'");
  const settings = {};
  res.forEach(r => {
    try { settings[r.key] = typeof r.value === 'string' ? JSON.parse(r.value) : r.value; } catch(e) { settings[r.key] = r.value; }
  });
  // Admin gets raw settings so editing doesn't overwrite real images with dummy URLs.
  // Customers get lightweight CDN URLs for sub-second page loads.
  const cleanSettings = isNoCache ? settings : transformSettingsLite(settings);
  const responseData = { data: cleanSettings };

  if (isNoCache) {
    c.header('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    c.header('Pragma', 'no-cache');
    c.header('Expires', '0');
  } else {
    runInBackground(c, () => kvSet(c, cacheKey, responseData, 86400));
    c.header('Cache-Control', 'public, max-age=60, s-maxage=600, stale-while-revalidate=1200');
    c.header('X-Cache-Status', 'MISS');
  }
  return c.json(responseData);
});

app.post('/settings', requireAuth, requireAdmin, async (c) => {
  const s = await c.req.json();
  const conn = getDb(c.env);

  // Merge protection: Never let dummy display URLs overwrite real images in the database!
  if (s.key === 'main_slides' && Array.isArray(s.value)) {
    try {
      const existingRows = await conn.execute("SELECT value FROM site_settings WHERE `key` = 'main_slides'");
      if (existingRows[0]) {
        const oldSlides = typeof existingRows[0].value === 'string' ? JSON.parse(existingRows[0].value) : existingRows[0].value;
        if (Array.isArray(oldSlides)) {
          s.value = s.value.map(newSlide => {
            if (newSlide.image && typeof newSlide.image === 'string' && newSlide.image.startsWith('/api/settings-img/')) {
              const matchedOld = oldSlides.find(os => String(os.id) === String(newSlide.id));
              if (matchedOld && matchedOld.image) {
                return { ...newSlide, image: matchedOld.image };
              }
            }
            return newSlide;
          });
        }
      }
    } catch (_) {}
  }

  if (s.key === 'subcategories' && typeof s.value === 'object' && s.value !== null) {
    try {
      const existingRows = await conn.execute("SELECT value FROM site_settings WHERE `key` = 'subcategories'");
      if (existingRows[0]) {
        const oldSubcats = typeof existingRows[0].value === 'string' ? JSON.parse(existingRows[0].value) : existingRows[0].value;
        if (typeof oldSubcats === 'object' && oldSubcats !== null) {
          for (const [catName, newItems] of Object.entries(s.value)) {
            if (Array.isArray(newItems) && Array.isArray(oldSubcats[catName])) {
              newItems.forEach(newItem => {
                if (newItem.image_url && typeof newItem.image_url === 'string' && newItem.image_url.startsWith('/api/settings-img/')) {
                  const oldItem = oldSubcats[catName].find(oi => oi && String(oi.id) === String(newItem.id));
                  if (oldItem && oldItem.image_url) {
                    newItem.image_url = oldItem.image_url;
                  }
                }
              });
            }
          }
        }
      }
    } catch (_) {}
  }

  await conn.execute(
    'INSERT INTO site_settings (`key`, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)',
    [s.key, JSON.stringify(s.value)]
  );
  await bumpCatalogVersion(c);
  runInBackground(c, () => prewarmCatalogCache(c));
  return c.json({ success: true });
});

// ============================================
// VISITOR ANALYTICS (DISABLED to keep database writes low)
// ============================================
app.post('/analytics/ping', (c) => c.json({ success: true }));
app.get('/analytics/stats', (c) => c.json({ success: true, online_now: 0, today_count: 0, total_count: 0 }));
app.post('/analytics/track-visitor', (c) => c.json({ success: true }));
app.get('/analytics/visitor-count', (c) => c.json({ success: true, count: 0 }));

let shopperSessionsReady = false;
async function ensureShopperSessionsTable(conn) {
  if (shopperSessionsReady) return;
  await conn.execute(`
    CREATE TABLE IF NOT EXISTS shopper_sessions (
      browser_id VARCHAR(64) PRIMARY KEY,
      cart_items TEXT NULL,
      cart_count INT NOT NULL DEFAULT 0,
      checkout_source VARCHAR(16) NULL,
      checkout_items TEXT NULL,
      phone VARCHAR(20) NULL,
      customer_name VARCHAR(120) NULL,
      order_id VARCHAR(64) NULL,
      customer_ip VARCHAR(64) NULL,
      ip_geo TEXT NULL,
      last_seen_at DATETIME NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )
  `);
  for (const sql of [
    'ALTER TABLE shopper_sessions ADD COLUMN checkout_form TEXT NULL',
    'ALTER TABLE shopper_sessions ADD COLUMN contacted_at DATETIME NULL',
    'ALTER TABLE shopper_sessions ADD COLUMN contacted_by VARCHAR(255) NULL',
  ]) {
    try {
      await conn.execute(sql);
    } catch (err) {
      const msg = String(err?.message || '');
      if (!/duplicate column|already exists/i.test(msg)) throw err;
    }
  }
  shopperSessionsReady = true;
}

function shopperFormPayload(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const text = (value, max) => String(value || '').trim().slice(0, max);
  const isGift = raw.is_gift === true || raw.is_gift === 1 || raw.is_gift === '1';
  const form = {
    address: text(raw.address, 300),
    district: text(raw.district, 80),
    upazila: text(raw.upazila, 80),
    note: text(raw.note, 500),
    payment_method: text(raw.payment_method, 20),
    sender_number: text(raw.sender_number, 40),
    payment_option: text(raw.payment_option, 20),
    is_gift: isGift ? 1 : 0,
    recipient_name: text(raw.recipient_name, 120),
    recipient_phone: text(raw.recipient_phone, 20),
  };
  const hasCore = form.address || form.district || form.upazila || form.note
    || form.payment_method || form.sender_number || form.payment_option;
  const hasGift = form.is_gift || form.recipient_name || form.recipient_phone;
  return (hasCore || hasGift) ? form : null;
}

function mergeShopperForm(previous, next) {
  const base = previous && typeof previous === 'object' ? previous : {};
  const incoming = next || {};
  const merged = { ...base };
  Object.entries(incoming).forEach(([key, value]) => {
    if (key === 'is_gift') {
      if (value === true || value === 1 || value === '1' || value === false || value === 0 || value === '0') {
        merged[key] = (value === true || value === 1 || value === '1') ? 1 : 0;
      }
      return;
    }
    if (String(value ?? '').trim()) merged[key] = value;
  });
  return Object.keys(merged).length ? merged : null;
}

function slimShopperItems(raw, limit = 8) {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, limit).map((item) => ({
    id: String(item?.id || '').slice(0, 80),
    name: String(item?.name || '').slice(0, 120),
    quantity: Math.max(1, parseInt(item?.quantity, 10) || 1),
    size: String(item?.selectedSize || item?.size || '').slice(0, 40) || null,
    color: String(item?.selectedColor || item?.color || '').slice(0, 40) || null,
    image: String(item?.image || '').slice(0, 400) || null,
  })).filter((item) => item.id || item.name);
}

function parseShopperJson(raw, fallback = []) {
  if (!raw) return fallback;
  if (Array.isArray(raw) || typeof raw === 'object') return raw;
  try { return JSON.parse(raw); } catch (_) { return fallback; }
}

function shopperArea(geo) {
  const parsed = withBdPlace(parseIpGeo(geo));
  if (!parsed) return '';
  if (parsed.upazila && parsed.district) return `${parsed.upazila}, ${parsed.district}`;
  return parsed.district || parsed.city || parsed.region || parsed.country || '';
}

function isContactedValue(value) {
  return value !== null && value !== undefined && value !== '' && value !== 0 && value !== '0' && value !== false;
}

app.post('/shopper/activity', async (c) => {
  if (!(await checkRateLimitKV(c, 'shopper-activity', 20, 60000))) {
    return c.json({ success: true });
  }

  const body = await c.req.json().catch(() => ({}));
  const browserId = String(body.browser_id || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  if (browserId.length < 8) return c.json({ success: false }, 400);

  const hasCart = Array.isArray(body.cart);
  const hasCheckoutItems = Array.isArray(body.checkout_items);
  const cartItems = slimShopperItems(hasCart ? body.cart : []);
  const checkoutItems = slimShopperItems(hasCheckoutItems ? body.checkout_items : []);
  const checkoutSource = body.checkout_source === 'buy_now' || body.checkout_source === 'cart'
    ? body.checkout_source
    : null;
  const phoneDigits = toAsciiDigits(body.phone).replace(/\D/g, '').slice(-11);
  const phone = phoneDigits.length >= 10 ? phoneDigits : '';
  const customerName = String(body.name || '').trim().slice(0, 120);
  const incomingForm = shopperFormPayload(body.form);
  const orderId = String(body.order_id || '').trim().slice(0, 64);
  const cartCount = cartItems.reduce((sum, item) => sum + item.quantity, 0);
  const remoteHint = socketRemoteIp(c);
  const clientIp = customerIpOrEmpty(c.env, getClientIp(c), remoteHint);
  const conn = getDb(c.env);
  await ensureShopperSessionsTable(conn);

  const existingRows = await conn.execute(
    'SELECT browser_id, customer_ip, ip_geo, checkout_form FROM shopper_sessions WHERE browser_id = ? LIMIT 1',
    [browserId]
  );
  const existing = existingRows?.[0] || null;
  const existingIp = customerIpOrEmpty(c.env, existing?.customer_ip, remoteHint);
  let geo = existingIp ? parseIpGeo(existing?.ip_geo) : null;
  if (!geo && clientIp && !isPrivateIp(clientIp)) {
    geo = await lookupIpGeo(c.env, clientIp);
  }

  const storedIp = clientIp || existingIp || null;
  const cartJson = JSON.stringify(cartItems);
  const checkoutJson = JSON.stringify(checkoutItems);
  const geoJson = storedIp
    ? (geo ? JSON.stringify(geo) : (existingIp ? existing?.ip_geo || null : null))
    : null;
  const storedForm = mergeShopperForm(parseShopperJson(existing?.checkout_form, null), incomingForm);
  const formJson = storedForm ? JSON.stringify(storedForm) : null;
  const isOrderPlaced = Boolean(orderId);
  const resetOrderId = !orderId && ((hasCart && cartCount > 0) || Boolean(checkoutSource));

  await conn.execute(
    `INSERT INTO shopper_sessions
      (browser_id, cart_items, cart_count, checkout_source, checkout_items, phone, customer_name, checkout_form, order_id, customer_ip, ip_geo, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())
     ON DUPLICATE KEY UPDATE
      cart_items = IF(? = 0, cart_items, VALUES(cart_items)),
      cart_count = IF(? = 0, cart_count, VALUES(cart_count)),
      checkout_source = COALESCE(VALUES(checkout_source), checkout_source),
      checkout_items = IF(? = 0, checkout_items, VALUES(checkout_items)),
      phone = IF(VALUES(phone) = '', phone, VALUES(phone)),
      customer_name = IF(VALUES(customer_name) = '', customer_name, VALUES(customer_name)),
      checkout_form = COALESCE(VALUES(checkout_form), checkout_form),
      order_id = IF(? = 1, VALUES(order_id), IF(? = 1, NULL, order_id)),
      customer_ip = VALUES(customer_ip),
      ip_geo = VALUES(ip_geo),
      last_seen_at = NOW()`,
    [
      browserId,
      cartJson,
      cartCount,
      checkoutSource,
      checkoutJson,
      phone,
      customerName,
      formJson,
      orderId || null,
      storedIp,
      geoJson,
      hasCart ? 1 : 0,
      hasCart ? 1 : 0,
      hasCheckoutItems ? 1 : 0,
      isOrderPlaced ? 1 : 0,
      resetOrderId ? 1 : 0,
    ]
  );

  try {
    await conn.execute(
      `DELETE FROM shopper_sessions
       WHERE order_id IS NULL AND last_seen_at < (NOW() - INTERVAL 30 DAY)`
    );
  } catch (_) {}

  return c.json({ success: true });
});

app.get('/admin/shoppers', requireAuth, requireAdmin, async (c) => {
  const conn = getDb(c.env);
  await ensureShopperSessionsTable(conn);
  const rows = await conn.execute(
    `SELECT browser_id, cart_items, cart_count, checkout_source, checkout_items, phone, customer_name, checkout_form, order_id, customer_ip, ip_geo, contacted_at, contacted_by, last_seen_at, created_at
     FROM shopper_sessions
     WHERE last_seen_at >= (NOW() - INTERVAL 30 DAY)
     ORDER BY last_seen_at DESC
     LIMIT 400`
  );

  const list = (rows || []).map((row) => {
    const cart = parseShopperJson(row.cart_items, []);
    const checkout = parseShopperJson(row.checkout_items, []);
    const ip = customerIpOrEmpty(c.env, row.customer_ip);
    return {
      id: row.browser_id,
      cart,
      cart_count: Number(row.cart_count) || 0,
      checkout_source: row.checkout_source || null,
      checkout_items: checkout,
      phone: row.phone || '',
      name: row.customer_name || '',
      form: shopperFormPayload(parseShopperJson(row.checkout_form, null)) || null,
      order_id: row.order_id || null,
      ip,
      area: ip ? (shopperArea(row.ip_geo) || '') : '',
      contacted_at: isContactedValue(row.contacted_at) ? row.contacted_at : null,
      contacted_by: isContactedValue(row.contacted_at) ? (row.contacted_by || null) : null,
      prior_orders: 0,
      last_seen_at: row.last_seen_at,
      created_at: row.created_at,
    };
  });

  // Batch returning-customer counts by phone tail (one query, no N+1).
  const tails = [...new Set(
    list
      .map((row) => phoneTail(row.phone))
      .filter((tail) => tail.length >= 10)
  )].slice(0, 120);
  if (tails.length) {
    try {
      const counts = await conn.execute(
        `SELECT RIGHT(REPLACE(REPLACE(REPLACE(IFNULL(customer_phone,''), ' ', ''), '-', ''), '+', ''), 10) AS phone_tail,
                COUNT(*) AS cnt
         FROM orders
         WHERE status <> 'Deleted'
           AND RIGHT(REPLACE(REPLACE(REPLACE(IFNULL(customer_phone,''), ' ', ''), '-', ''), '+', ''), 10) IN (${tails.map(() => '?').join(',')})
         GROUP BY phone_tail`,
        tails
      );
      const byTail = new Map((counts || []).map((row) => [String(row.phone_tail || ''), Number(row.cnt) || 0]));
      for (const row of list) {
        const tail = phoneTail(row.phone);
        row.prior_orders = byTail.get(tail) || 0;
      }
    } catch (_) {}
  }

  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const isToday = (value) => {
    const d = new Date(value);
    return !Number.isNaN(d.getTime()) && d >= todayStart;
  };

  return c.json({
    today: {
      carts: list.filter((row) => row.cart_count > 0 && isToday(row.last_seen_at)).length,
      checkouts: list.filter((row) => row.checkout_source && isToday(row.last_seen_at)).length,
      orders: list.filter((row) => row.order_id && isToday(row.last_seen_at)).length,
    },
    carts: list.filter((row) => !row.order_id && row.cart_count > 0),
    checkouts: list.filter((row) => !row.order_id && row.checkout_source),
    // Sessions that already became orders, so the admin can track the total
    converted: list.filter((row) => row.order_id),
  });
});

function shopperDeliveryArea(district, upazila) {
  const d = String(district || '').trim();
  const raw = String(upazila || '').trim();
  const u = raw.startsWith('u:') ? raw.slice(2) : raw.startsWith('t:') ? raw.slice(2).split('|')[0] : raw;
  if ((d === 'চট্টগ্রাম' || /^chattogram$/i.test(d) || /^chittagong$/i.test(d)) && u === 'মীরসরাই') return 'mirsarai';
  if (d === 'চট্টগ্রাম' || /^chattogram$/i.test(d) || /^chittagong$/i.test(d)) return 'chattogram';
  return 'outside';
}

app.post('/admin/shoppers/convert', requireAuth, requireAdmin, async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const browserId = String(body.browser_id || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  if (browserId.length < 8) return c.json({ error: 'This checkout could not be found.' }, 400);

  const conn = getDb(c.env);
  await ensureShopperSessionsTable(conn);
  const rows = await conn.execute(
    `SELECT browser_id, cart_items, checkout_items, phone, customer_name, checkout_form, order_id, customer_ip, ip_geo
     FROM shopper_sessions WHERE browser_id = ? LIMIT 1`,
    [browserId]
  );
  const row = rows?.[0];
  if (!row) return c.json({ error: 'This checkout could not be found.' }, 404);
  if (row.order_id) return c.json({ error: 'Already sent to orders.', order_id: row.order_id }, 409);

  const name = String(row.customer_name || '').trim();
  const phone = String(row.phone || '').trim();
  const form = shopperFormPayload(parseShopperJson(row.checkout_form, null)) || {};
  const address = String(form.address || '').trim();
  if (!name || !phone || !address) {
    return c.json({ error: 'Name, phone, and address are required.' }, 400);
  }
  const asGift = form.is_gift === true || form.is_gift === 1 || form.is_gift === '1';
  if (asGift) {
    const giftName = String(form.recipient_name || '').trim();
    const giftPhone = normalizeBdPhone(form.recipient_phone);
    if (!giftName) return c.json({ error: 'Gift recipient name is required.' }, 400);
    if (giftPhone.length !== 11 || !giftPhone.startsWith('01')) {
      return c.json({ error: 'Valid gift recipient phone is required.' }, 400);
    }
  }

  const checkout = parseShopperJson(row.checkout_items, []);
  const cart = parseShopperJson(row.cart_items, []);
  const source = (Array.isArray(checkout) && checkout.length) ? checkout : cart;
  const items = (Array.isArray(source) ? source : []).filter((item) => item && item.id);
  if (!items.length) return c.json({ error: 'There is no product to order.' }, 400);

  const upazilaRaw = String(form.upazila || '').trim();
  const upazila = upazilaRaw.startsWith('u:')
    ? upazilaRaw.slice(2)
    : upazilaRaw.startsWith('t:')
      ? upazilaRaw.slice(2).split('|')[0]
      : upazilaRaw;
  const district = String(form.district || '').trim();
  const place = [upazila, district].filter(Boolean).join(', ');
  const productName = items.map((item) => {
    let line = item.name || 'Item';
    if (item.color) line += ` (Color: ${item.color})`;
    if (item.size) line += ` (Size: ${item.size})`;
    line += ` (Qty: ${item.quantity || 1})`;
    line += ` (PID: ${item.id})`;
    return line;
  }).join(' + ').slice(0, 1000);

  let exclusive = false;
  try {
    const flags = await conn.execute(
      `SELECT is_exclusive FROM products WHERE id IN (${items.map(() => '?').join(',')})`,
      items.map((item) => item.id)
    );
    exclusive = (flags || []).some((product) => product.is_exclusive);
  } catch (_) {}

  const sender = String(form.sender_number || '').trim();
  const method = form.payment_method;
  const paymentRef = sender
    ? (method === 'bkash' ? `bKash: ${sender}` : method === 'bangla_qr' ? `Bangla QR: ${sender}` : `COD: ${sender}`)
    : (method === 'cod' ? 'COD' : '');

  const result = await placeShopOrder(c, {
    product_id: items[0].id,
    product_name: productName,
    quantity: items[0].quantity || 1,
    items: items.map((item) => ({
      id: item.id,
      quantity: item.quantity || 1,
      selectedColor: item.color || null,
      selectedSize: item.size || null,
    })),
    customer_name: name,
    customer_phone: phone,
    customer_address: place ? `${address} | ${place}` : address,
    customer_note: form.note || null,
    delivery_area: shopperDeliveryArea(district, upazila),
    size: items.map((item) => item.size).filter(Boolean).join(', ').slice(0, 250) || null,
    color: items.map((item) => item.color).filter(Boolean).join(', ').slice(0, 250) || null,
    last_four_digits: paymentRef,
    is_exclusive_order: exclusive,
    moderator_reference: 'Converted from checkout',
    is_gift: asGift ? 1 : 0,
    recipient_name: asGift ? (form.recipient_name || null) : null,
    recipient_phone: asGift ? (form.recipient_phone || null) : null,
  }, null, {
    customerIp: customerIpOrEmpty(c.env, row.customer_ip) || null,
    ipGeo: customerIpOrEmpty(c.env, row.customer_ip) ? row.ip_geo || null : null,
    lockIp: true,
  });

  if (!result || result.status >= 400) {
    return c.json(result?.body || { error: 'Could not create the order.' }, result?.status || 500);
  }

  // Keep cart/checkout JSON so Converted filter can still show what was ordered.
  await conn.execute(
    `UPDATE shopper_sessions
     SET order_id = ?, last_seen_at = NOW()
     WHERE browser_id = ? AND (order_id IS NULL OR order_id = '')`,
    [result.body.order_id, browserId]
  );

  return c.json({ success: true, order_id: result.body.order_id });
});

// POST /admin/shoppers/:browserId/contacted — mark/unmark Contacted
app.post('/admin/shoppers/:browserId/contacted', requireAuth, requireAdmin, async (c) => {
  const browserId = String(c.req.param('browserId') || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  if (browserId.length < 8) return c.json({ error: 'Invalid shopper session.' }, 400);

  const body = await c.req.json().catch(() => ({}));
  const mark = !(body.contacted === false || body.contacted === 0 || body.contacted === '0');
  const conn = getDb(c.env);
  await ensureShopperSessionsTable(conn);

  const rows = await conn.execute(
    'SELECT browser_id FROM shopper_sessions WHERE browser_id = ? LIMIT 1',
    [browserId]
  );
  if (!rows?.[0]) return c.json({ error: 'Shopper session not found.' }, 404);

  const contactedAt = mark ? mysqlDateTime() : null;
  const contactedBy = mark ? adminActorLabel(c) : null;
  await conn.execute(
    'UPDATE shopper_sessions SET contacted_at = ?, contacted_by = ? WHERE browser_id = ?',
    [contactedAt, contactedBy, browserId]
  );

  return c.json({
    success: true,
    contacted: mark,
    contacted_at: contactedAt,
    contacted_by: contactedBy,
  });
});

// ============================================
// UPLOAD (Cloudinary primary / Base64 fallback)
// ============================================

/**
 * Fast base64 encoding for ArrayBuffers — kept as fallback when
 * Cloudinary env vars are not configured.
 */
function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const CHUNK = 8192;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

/**
 * SHA-1 hex digest using the Web Crypto API (available in Workers).
 * Cloudinary requires HMAC-style signatures: sha1(paramsString + apiSecret).
 */
async function sha1Hex(message) {
  const msgBuffer = new TextEncoder().encode(message);
  const hashBuffer = await crypto.subtle.digest('SHA-1', msgBuffer);
  return [...new Uint8Array(hashBuffer)].map(b => b.toString(16).padStart(2, '0')).join('');
}

app.post('/upload', requireAuth, requireAdmin, async (c) => {
  try {
    const body = await c.req.parseBody();
    const file = body.file;
    if (!file || !(file instanceof File)) return c.json({ error: 'No file uploaded' }, 400);

    const MAX_BYTES = 10 * 1024 * 1024;
    if (file.size > MAX_BYTES) {
      return c.json({ error: `File too large (${(file.size / 1024 / 1024).toFixed(1)} MB). Maximum is 10 MB.` }, 413);
    }

    const declared = String(file.type || '').toLowerCase().split(';')[0].trim();
    if (declared && !['image/jpeg', 'image/png', 'image/webp', 'image/jpg'].includes(declared)) {
      return c.json({ error: 'Only JPEG, PNG, or WebP images are allowed.' }, 415);
    }

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    const sniffed = sniffImageMime(buffer);
    if (!sniffed) {
      return c.json({ error: 'File content is not a valid JPEG, PNG, or WebP image.' }, 415);
    }
    // Store/serve with sniffed type (never trust client MIME / SVG/HTML).
    const mimeType = sniffed;
    const ext = mimeType === 'image/webp' ? 'webp' : mimeType === 'image/png' ? 'png' : 'jpg';

    // ── Cloudinary upload (primary path) ──────────────────────────────────
    const cloudName  = c.env.CLOUDINARY_CLOUD_NAME;
    const apiKey     = c.env.CLOUDINARY_API_KEY;
    const apiSecret  = c.env.CLOUDINARY_API_SECRET;

    if (cloudName && apiKey && apiSecret) {
      try {
        const timestamp = Math.floor(Date.now() / 1000).toString();
        const folder = 'bigbazar';
        // Keep the uploaded master as-is (already compressed in admin). Display sizes
        // are requested later via Cloudinary URL transforms — not a second crush here.
        const paramsToSign = `folder=${folder}&timestamp=${timestamp}`;
        const signature = await sha1Hex(paramsToSign + apiSecret);

        const formData = new FormData();
        formData.append('file', new Blob([buffer], { type: mimeType }), `upload.${ext}`);
        formData.append('api_key', apiKey);
        formData.append('timestamp', timestamp);
        formData.append('signature', signature);
        formData.append('folder', folder);

        const cloudRes = await fetch(
          `https://api.cloudinary.com/v1_1/${cloudName}/image/upload`,
          { method: 'POST', body: formData }
        );

        if (cloudRes.ok) {
          const result = await cloudRes.json();
          const publicUrl = result.secure_url;
          return c.json({
            success: true,
            data: {
              path: result.public_id,
              publicUrl
            }
          });
        }
        console.warn('Cloudinary upload unsuccessful, falling back to KV:', cloudRes.status);
      } catch (cloudErr) {
        console.warn('Cloudinary error, falling back to KV:', cloudErr.message);
      }
    }

    // ── MySQL media_assets (permanent — survives Hostinger redeploy) ──
    const uploadId = 'up-' + crypto.randomUUID().replace(/-/g, '').substring(0, 16);
    const fileName = `${uploadId}.${ext}`;

    try {
      const conn = getDb(c.env);
      await saveMediaAsset(conn, uploadId, mimeType, buffer);

      // Best-effort disk cache (faster; not the source of truth)
      try {
        const fs = await import('fs');
        const path = await import('path');
        for (const dir of [
          path.resolve(process.cwd(), 'uploads', 'api', 'img'),
          path.resolve(process.cwd(), 'public', 'api', 'img'),
          path.resolve(process.cwd(), 'dist', 'api', 'img'),
        ]) {
          try {
            if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(path.join(dir, fileName), buffer);
          } catch (_) {}
        }
      } catch (_) {}

      return c.json({
        success: true,
        data: {
          path: uploadId,
          publicUrl: `/api/img/${fileName}`
        }
      });
    } catch (dbErr) {
      console.error('media_assets store error:', dbErr?.message || dbErr);
    }

    // ── Disk-only fallback if DB write failed ──
    try {
      const fs = await import('fs');
      const path = await import('path');
      const persistentDir = path.resolve(process.cwd(), 'uploads', 'api', 'img');
      if (!fs.existsSync(persistentDir)) fs.mkdirSync(persistentDir, { recursive: true });
      fs.writeFileSync(path.join(persistentDir, fileName), buffer);
      return c.json({
        success: true,
        data: {
          path: uploadId,
          publicUrl: `/api/img/${fileName}`
        }
      });
    } catch (localErr) {
      console.error('Local image store error:', localErr);
    }

    // ── Resilient KV Binary Storage Fallback ────────────────────────────────
    // Stores the binary image in Cloudflare KV edge cache.
    // Zero multi-megabyte base64 strings in the database!
    const kv = c.env?.BIGBAZAR_CACHE;

    if (kv) {
      try {
        await kv.put(`img:${uploadId}`, arrayBuffer);
        await kv.put(`img_type:${uploadId}`, mimeType);
        return c.json({
          success: true,
          data: {
            path: uploadId,
            publicUrl: `/api/img/${uploadId}`
          }
        });
      } catch (kvErr) {
        console.error('KV image store error:', kvErr);
      }
    }

    // Ultimate fallback if KV is unavailable
    const base64 = arrayBufferToBase64(arrayBuffer);
    const dataUrl = `data:${mimeType};base64,${base64}`;

    return c.json({
      success: true,
      data: {
        path: `base64-${Date.now()}`,
        publicUrl: dataUrl
      }
    });
  } catch (err) {
    return c.json({ error: 'Upload failed', details: err.message }, 500);
  }
});


// ============================================
// GOOGLE CUSTOMER AUTH (Continue with Google)
// ============================================

/**
 * Decode a Base64url string to ArrayBuffer (used for JWT parsing).
 */
function base64urlToBuffer(base64url) {
  const base64 = base64url.replace(/-/g, '+').replace(/_/g, '/');
  const pad = base64.length % 4 === 0 ? '' : '='.repeat(4 - (base64.length % 4));
  const binary = atob(base64 + pad);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

/**
 * Decode a Base64url JSON payload from a JWT segment.
 */
function decodeJwtSegment(segment) {
  const buffer = base64urlToBuffer(segment);
  const text = new TextDecoder().decode(buffer);
  return JSON.parse(text);
}

/**
 * Verify a Google ID token's signature and claims using Web Crypto API.
 * No external dependency required — fetches Google's JWKS directly.
 */
async function verifyGoogleIdToken(idToken, googleClientId) {
  const parts = idToken.split('.');
  if (parts.length !== 3) throw new Error('Invalid token format');

  const header = decodeJwtSegment(parts[0]);
  const payload = decodeJwtSegment(parts[1]);

  // 1. Check claims first (fast fail before crypto)
  const now = Math.floor(Date.now() / 1000);
  if (payload.exp && payload.exp < now) throw new Error('Token expired');
  if (payload.iss !== 'accounts.google.com' && payload.iss !== 'https://accounts.google.com') {
    throw new Error('Invalid issuer');
  }
  if (payload.aud !== googleClientId) throw new Error('Invalid audience');

  // 2. Fetch Google's public keys (JWKS)
  const jwksRes = await fetch('https://www.googleapis.com/oauth2/v3/certs');
  if (!jwksRes.ok) throw new Error('Failed to fetch Google JWKS');
  const jwks = await jwksRes.json();
  const jwk = jwks.keys.find(k => k.kid === header.kid);
  if (!jwk) throw new Error('Key not found in Google JWKS');

  // 3. Import the RSA public key
  const cryptoKey = await crypto.subtle.importKey(
    'jwk',
    { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: jwk.alg, ext: true },
    { name: 'RSASSA-PKCS1-v1_5', hash: { name: 'SHA-256' } },
    false,
    ['verify']
  );

  // 4. Verify the signature
  const signedContent = new TextEncoder().encode(parts[0] + '.' + parts[1]);
  const signatureBuffer = base64urlToBuffer(parts[2]);
  const isValid = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    signatureBuffer,
    signedContent
  );
  if (!isValid) throw new Error('Signature verification failed');

  // 5. Reject unverified emails — we key accounts off this address.
  // Only an explicit `false` fails; older tokens may omit the claim entirely.
  if (payload.email_verified === false || payload.email_verified === 'false') {
    throw new Error('Google account email is not verified');
  }

  return payload;
}


// POST /auth/google — "Continue with Google" login
app.post('/auth/google', async (c) => {
  const ip = getRateLimitIp(c);
  if (!checkRateLimit(ip, 'google-auth', 10, 60000)) {
    return c.json({ error: 'Too many login attempts. Please try again later.' }, 429);
  }

  const { credential } = await c.req.json();
  if (!credential) return c.json({ error: 'Google credential is required' }, 400);

  const googleClientId = c.env?.GOOGLE_CLIENT_ID || (typeof process !== 'undefined' && process.env?.GOOGLE_CLIENT_ID);
  if (!googleClientId) return c.json({ error: 'Google login is not configured' }, 500);

  try {
    // Verify the Google ID token
    const payload = await verifyGoogleIdToken(credential, googleClientId);

    const googleId = payload.sub;
    const email = payload.email || '';
    const name = payload.name || '';
    const avatarUrl = payload.picture || '';

    const conn = getDb(c.env);

    // Check if user exists
    const existing = await conn.execute('SELECT * FROM users WHERE google_id = ?', [googleId]);
    let userId;

    if (existing.length > 0) {
      userId = existing[0].id;
      // Update name/avatar on every login (they may change on Google's side)
      await conn.execute(
        'UPDATE users SET name = ?, avatar_url = ?, email = ? WHERE id = ?',
        [name, avatarUrl, email, userId]
      );
    } else {
      userId = crypto.randomUUID();
      await conn.execute(
        'INSERT INTO users (id, google_id, email, name, avatar_url) VALUES (?, ?, ?, ?, ?)',
        [userId, googleId, email, name, avatarUrl]
      );
    }
    await kvDelete(c, `cache:user:${userId}`);

    // Issue JWT
    const jwtSecret = getJwtSecret(c);
    const token = await jwtSign(
      { id: userId, email, type: 'customer' },
      jwtSecret,
      { expiresIn: '30d' }
    );

    return c.json({
      user: { id: userId, name, email, avatar_url: avatarUrl, phone: existing?.[0]?.phone || null },
      token
    });
  } catch (err) {
    console.error('Google auth error:', err.message);
    return c.json({ error: 'Google login failed: ' + err.message }, 401);
  }
});

let adminAuthColumnsReady = false;

/**
 * Ensure admin_users.google_id and email_verified_at exist (Hostinger / older schemas).
 * email_verified_at is only ever set by a signed Google login, never by the superadmin form.
 */
async function ensureAdminGoogleIdColumn(conn) {
  if (adminAuthColumnsReady) return;
  for (const sql of [
    'ALTER TABLE admin_users ADD COLUMN google_id VARCHAR(64) NULL UNIQUE',
    'ALTER TABLE admin_users ADD COLUMN email_verified_at TIMESTAMP NULL DEFAULT NULL',
  ]) {
    try {
      await conn.execute(sql);
    } catch (_) {
      // column already exists
    }
  }
  adminAuthColumnsReady = true;
}

// POST /auth/admin/google — Continue with Google for admin panel (whitelist only)
app.post('/auth/admin/google', async (c) => {
  const ip = getRateLimitIp(c);
  if (!checkRateLimit(ip, 'admin-google-auth', 8, 60000)) {
    return c.json({ error: 'Too many login attempts. Please try again later.' }, 429);
  }

  let body = {};
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body' }, 400);
  }

  const { credential } = body;
  if (!credential) return c.json({ error: 'Google credential is required' }, 400);

  const googleClientId =
    c.env?.GOOGLE_CLIENT_ID || (typeof process !== 'undefined' && process.env?.GOOGLE_CLIENT_ID);
  if (!googleClientId) return c.json({ error: 'Google login is not configured' }, 500);

  try {
    const payload = await verifyGoogleIdToken(credential, googleClientId);
    const googleId = String(payload.sub || '');
    const email = String(payload.email || '').trim().toLowerCase();
    // Admin access is keyed off the email, so Google must explicitly vouch for it
    const emailVerified = payload.email_verified === true || payload.email_verified === 'true';
    if (!email || !googleId || !emailVerified) {
      return c.json({ error: 'This Google account does not have a verified email address.' }, 401);
    }

    const conn = getDb(c.env);
    await ensureAdminGoogleIdColumn(conn);

    const toRows = (r) => (Array.isArray(r) ? r : r?.rows || []);
    let user = toRows(
      await conn.execute('SELECT * FROM admin_users WHERE google_id = ? LIMIT 1', [googleId])
    )[0];

    if (!user) {
      user = toRows(
        await conn.execute('SELECT * FROM admin_users WHERE LOWER(email) = ? LIMIT 1', [email])
      )[0];
      if (!user) {
        return c.json({
          error: 'This Google account is not authorized for admin. Ask the superadmin to add your Google email first.',
        }, 403);
      }
      // Once verified, the admin is locked to that exact Google account
      if (user.email_verified_at && user.google_id && user.google_id !== googleId) {
        return c.json({
          error: 'This admin email is already verified with a different Google account.',
        }, 403);
      }
    }

    if (!user.email_verified_at || user.google_id !== googleId) {
      await conn.execute(
        'UPDATE admin_users SET google_id = ?, email_verified_at = COALESCE(email_verified_at, CURRENT_TIMESTAMP) WHERE id = ?',
        [googleId, user.id]
      );
    }

    const role = resolveAdminRole(user, c.env);
    if (role === 'superadmin' && user.role !== 'superadmin') {
      try {
        await conn.execute('UPDATE admin_users SET role = ? WHERE id = ?', ['superadmin', user.id]);
      } catch (_) {}
    }

    const jwtSecret = getJwtSecret(c);
    const token = await jwtSign(
      { id: user.id, email: user.email, type: 'admin', role },
      jwtSecret,
      { expiresIn: '30d' }
    );

    return c.json({
      session: {
        access_token: token,
        user: {
          id: user.id,
          name: 'Admin',
          email: user.email,
          type: 'admin',
          role,
        },
      },
      user: {
        id: user.id,
        name: 'Admin',
        email: user.email,
        type: 'admin',
        role,
      },
    });
  } catch (err) {
    console.error('Admin Google auth error:', err.message);
    return c.json({ error: 'Google admin login failed: ' + (err.message || 'unknown') }, 401);
  }
});

// GET /account/me — Current logged-in customer profile
app.get('/account/me', requireCustomerAuth, async (c) => {
  const customer = c.get('customer');
  const cacheKey = `cache:user:${customer.id}`;
  const cached = await kvGet(c, cacheKey);
  if (cached) {
    return c.json(cached);
  }

  const conn = getDb(c.env);
  try {
    let rows = await conn.execute('SELECT id, name, email, avatar_url, phone, created_at FROM users WHERE id = ?', [customer.id]);
    if (!rows.length) {
      rows = await conn.execute(
        'SELECT id, name, email, NULL AS avatar_url, mobile AS phone, created_at FROM customers WHERE id = ?',
        [customer.id]
      );
    }
    if (rows.length === 0) return c.json({ error: 'User not found' }, 404);
    const responseData = { user: rows[0] };
    await kvSet(c, cacheKey, responseData, 120);
    return c.json(responseData);
  } catch (err) {
    return c.json({ error: 'Failed to load profile' }, 500);
  }
});

// PUT /account/me — Update customer phone (the only editable field for now)
app.put('/account/me', requireCustomerAuth, async (c) => {
  const customer = c.get('customer');
  const body = await c.req.json().catch(() => ({}));
  const rawPhone = body?.phone !== undefined && body?.phone !== null ? String(body.phone).trim() : '';
  let normalizedPhone = null;
  if (rawPhone) {
    normalizedPhone = normalizeBdPhone(rawPhone);
    if (normalizedPhone.length !== 11 || !normalizedPhone.startsWith('01')) {
      return c.json({ error: 'Invalid Bangladesh mobile number format' }, 400);
    }
  }
  const conn = getDb(c.env);
  try {
    await conn.execute('UPDATE users SET phone = ? WHERE id = ?', [normalizedPhone, customer.id]);
    await conn.execute('UPDATE customers SET mobile = ? WHERE id = ?', [normalizedPhone, customer.id]).catch(() => {});
    await kvDelete(c, `cache:user:${customer.id}`);
    return c.json({ success: true, phone: normalizedPhone });
  } catch (err) {
    return c.json({ error: 'Failed to update profile' }, 500);
  }
});

// GET /account/orders — Customer's orders strictly scoped by ownership (user_id / verified email)
// Never match by unverified profile phone to prevent IDOR / cross-account order exposure.
app.get('/account/orders', requireCustomerAuth, async (c) => {
  const customer = c.get('customer');
  const page = Math.max(0, parseInt(c.req.query('page') || '0', 10) || 0);
  const limit = Math.min(Math.max(1, parseInt(c.req.query('limit') || '50', 10) || 50), 100);
  const conn = getDb(c.env);

  try {
    let phone = null;
    try {
      const users = await conn.execute('SELECT phone FROM users WHERE id = ? LIMIT 1', [customer.id]);
      phone = users[0]?.phone || null;
    } catch (_) {}

    const clauses = ['user_id = ?'];
    const params = [customer.id];

    // If customer JWT carries a verified email (e.g. Google OAuth), include matching customer_email orders
    const verifiedEmail = normalizeOptionalEmail(customer.email);
    if (verifiedEmail) {
      clauses.push('customer_email = ?');
      params.push(verifiedEmail);
    }

    const whereSql = clauses.join(' OR ');
    let orders = [];
    try {
      orders = await conn.execute(
        `SELECT * FROM orders WHERE (${whereSql}) ORDER BY created_at DESC LIMIT ? OFFSET ?`,
        [...params, limit, page * limit]
      );
    } catch (err) {
      // Fallback if customer_email column missing: strictly scope to user_id only
      try {
        orders = await conn.execute(
          `SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?`,
          [customer.id, limit, page * limit]
        );
      } catch (_) {
        orders = [];
      }
    }

    // Dedupe by id
    const seen = new Set();
    const unique = [];
    for (const o of orders || []) {
      if (seen.has(o.id)) continue;
      seen.add(o.id);
      unique.push(o);
    }

    return c.json({ data: unique, count: unique.length, phone: phone || null });
  } catch (err) {
    console.error('account/orders error:', err?.message || err);
    return c.json({ data: [], count: 0, phone: null });
  }
});

/** Ensure in-app notification tables exist (safe to call repeatedly). */
async function ensureNotificationTables(conn) {
  await conn.execute(`
    CREATE TABLE IF NOT EXISTS notifications (
      id VARCHAR(36) PRIMARY KEY,
      type VARCHAR(50) NOT NULL DEFAULT 'new_product',
      title VARCHAR(255) NOT NULL,
      body TEXT,
      product_id VARCHAR(36) DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_notifications_created (created_at DESC)
    )
  `);
  await conn.execute(`
    CREATE TABLE IF NOT EXISTS notification_reads (
      notification_id VARCHAR(36) NOT NULL,
      user_id VARCHAR(36) NOT NULL,
      read_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (notification_id, user_id),
      INDEX idx_reads_user (user_id)
    )
  `);
  await conn.execute(`
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL,
      endpoint TEXT NOT NULL,
      endpoint_hash VARCHAR(64) NOT NULL,
      p256dh VARCHAR(255) NOT NULL,
      auth VARCHAR(255) NOT NULL,
      user_agent VARCHAR(512) DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_push_endpoint (endpoint_hash),
      INDEX idx_push_user (user_id)
    )
  `);
}

// Superadmin routes for managing admin accounts
app.get('/admin/managers', requireAuth, requireSuperAdmin, async (c) => {
  const conn = getDb(c.env);
  try {
    await ensureAdminGoogleIdColumn(conn);
    const users = await conn.execute(
      'SELECT id, email, role, google_id, email_verified_at, created_at FROM admin_users ORDER BY created_at DESC'
    );
    return c.json({ data: users || [] });
  } catch (err) {
    // Older DB without google_id
    try {
      const users = await conn.execute(
        'SELECT id, email, role, created_at FROM admin_users ORDER BY created_at DESC'
      );
      return c.json({ data: users || [] });
    } catch (err2) {
      return c.json({ error: err2.message || 'Failed to load admins', data: [] }, 500);
    }
  }
});

app.post('/admin/managers', requireAuth, requireSuperAdmin, async (c) => {
  const conn = getDb(c.env);
  try {
    await ensureAdminGoogleIdColumn(conn);
    // google_id is never accepted from the form: it is only bound by a signed Google login
    const { email, password } = await c.req.json();
    if (!email || !password) return c.json({ error: 'Google email and Password required' }, 400);

    const cleanEmail = String(email).trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return c.json({ error: 'Enter a valid Google email address' }, 400);
    }
    if (String(password).length < 8) {
      return c.json({ error: 'Password must be at least 8 characters' }, 400);
    }
    const hash = await bcrypt.hash(password, 10);
    try {
      await conn.execute(
        'INSERT INTO admin_users (email, password_hash, role) VALUES (?, ?, ?)',
        [cleanEmail, hash, 'admin']
      );
      try {
        await ensureOrderNotifyEmailsTable(conn);
        await conn.execute(
          'INSERT IGNORE INTO order_notify_emails (email, label) VALUES (?, ?)',
          [cleanEmail, 'Admin']
        );
      } catch (_) {}
    } catch (insertErr) {
      if (/Duplicate entry/i.test(String(insertErr?.message || ''))) {
        return c.json({ error: 'An admin with this email already exists' }, 400);
      }
      throw insertErr;
    }
    return c.json({ success: true });
  } catch (err) {
    return c.json({ error: err.message || 'Failed to add admin' }, 500);
  }
});

app.delete('/admin/managers/:id', requireAuth, requireSuperAdmin, async (c) => {
  const conn = getDb(c.env);
  try {
    const id = c.req.param('id');
    const user = c.get('user');
    
    // Prevent self deletion
    if (user.id == id) {
       return c.json({ error: 'Cannot delete yourself' }, 400);
    }
    
    await conn.execute('DELETE FROM admin_users WHERE id = ?', [id]);
    return c.json({ success: true });
  } catch (err) {
    return c.json({ error: err.message || 'Failed to delete admin' }, 500);
  }
});

// GET /admin/users — Google sign-in customers
app.get('/admin/users', requireAuth, requireAdmin, async (c) => {
  const conn = getDb(c.env);
  try {
    const countRows = await conn.execute('SELECT COUNT(*) AS total FROM users');
    const users = await conn.execute(
      'SELECT id, name, email, phone, avatar_url, created_at FROM users ORDER BY created_at DESC LIMIT 500'
    );
    return c.json({ count: countRows[0]?.total || 0, data: users || [] });
  } catch (err) {
    return c.json({ error: err.message || 'Failed to load users', count: 0, data: [] }, 500);
  }
});

// POST /admin/notify-product — in-app + browser push to subscribed devices
/** POST /admin/test-order-email — verify SMTP_USER / SMTP_PASS on this Hostinger app. */
app.post('/admin/test-order-email', requireAuth, requireSuperAdmin, async (c) => {
  try {
    const readEnv = (key) => c.env?.[key] || (typeof process !== 'undefined' && process.env?.[key]) || '';
    if (!readEnv('SMTP_USER') || !readEnv('SMTP_PASS')) {
      return c.json({
        error: 'SMTP_USER / SMTP_PASS missing on the server. Add them to Hostinger .env and restart the Node app.',
      }, 400);
    }
    const conn = getDb(c.env);
    await sendOrderNotificationEmail(c.env, {
      id: `test-${Date.now()}`,
      customerName: 'SMTP Test',
      customerPhone: '01800000000',
      customerAddress: 'Test address — ignore this order',
      customerNote: 'This is a test email from Admin → Settings.',
      deliveryArea: 'chattogram',
      deliveryCharge: 100,
      subtotal: 0,
      total: 100,
      paymentRef: 'TEST',
      lines: [{ name: 'SMTP connectivity test', qty: 1, unitPrice: 0, color: null, size: null }],
      geo: null,
      risk: null,
    }, conn);
    const to = await resolveOrderNotifyEmails(c.env, conn);
    return c.json({ success: true, message: `Test email sent toward: ${to.join(', ')}`, recipients: to });
  } catch (err) {
    console.error('test order email failed:', err?.message || err);
    return c.json({ error: err?.message || 'SMTP send failed' }, 502);
  }
});

/** GET /admin/order-notify-emails — Superadmin list of order alert recipients */
app.get('/admin/order-notify-emails', requireAuth, requireSuperAdmin, async (c) => {
  const conn = getDb(c.env);
  const readEnv = (key) => c.env?.[key] || (typeof process !== 'undefined' && process.env?.[key]) || '';
  const smtpConfigured = Boolean(readEnv('SMTP_USER') && String(readEnv('SMTP_PASS') || '').replace(/\s+/g, ''));
  try {
    await ensureOrderNotifyEmailsTable(conn);
    // Seed from env if empty so UI shows current production recipients
    await resolveOrderNotifyEmails(c.env, conn);
    const rows = await conn.execute(
      'SELECT id, email, label, created_at FROM order_notify_emails ORDER BY id ASC'
    );
    return c.json({ data: rows || [], smtp_configured: smtpConfigured });
  } catch (err) {
    return c.json({ error: err.message || 'Failed to load recipients', data: [], smtp_configured: smtpConfigured }, 500);
  }
});

/** POST /admin/order-notify-emails/test — send a live test alert to all configured admin recipients */
app.post('/admin/order-notify-emails/test', requireAuth, requireSuperAdmin, async (c) => {
  const readEnv = (key) => c.env?.[key] || (typeof process !== 'undefined' && process.env?.[key]) || '';
  const smtpUser = readEnv('SMTP_USER');
  const smtpPass = String(readEnv('SMTP_PASS')).replace(/\s+/g, '');
  if (!smtpUser || !smtpPass) {
    return c.json({ error: 'SMTP_USER or SMTP_PASS is not configured on the server environment.' }, 400);
  }
  const conn = getDb(c.env);
  try {
    const recipients = await resolveOrderNotifyEmails(c.env, conn);
    if (!recipients.length) {
      return c.json({ error: 'No admin notification recipients configured.' }, 400);
    }
    const { from, replyTo } = buildSmtpSender(readEnv);
    const nowStr = new Date().toLocaleString('en-GB', { timeZone: 'Asia/Dhaka' });
    const { sent, failed } = await deliverSmtpMailEach(
      readEnv,
      smtpUser,
      smtpPass,
      {
        from,
        replyTo,
        subject: `Big Bazar — Test Admin Order Alert (${nowStr})`,
        html: `<p>This is a live test order notification from <strong>Big Bazar Admin Panel</strong> sent at ${escapeEmailHtml(nowStr)} (Asia/Dhaka).</p><p>Configured recipients: ${recipients.map(escapeEmailHtml).join(', ')}</p>`,
        text: `Big Bazar — Test Admin Order Alert (${nowStr})\nRecipients: ${recipients.join(', ')}`,
      },
      recipients
    );
    if (!sent.length) {
      return c.json({ error: `SMTP delivery failed for all recipients: ${failed.join(', ')}`, sent, failed }, 502);
    }
    return c.json({ success: true, sent, failed });
  } catch (err) {
    return c.json({ error: err?.message || 'Failed to send test alert email' }, 500);
  }
});

/** GET /admin/activity-logs — realtime server activity logs for admin dashboard */
app.get('/admin/activity-logs', requireAuth, requireAdmin, async (c) => {
  const conn = getDb(c.env);
  c.header('Cache-Control', 'no-store, no-cache, must-revalidate');
  try {
    await ensureActivityLogsTable(conn);
    const level = (c.req.query('level') || '').trim();
    const category = (c.req.query('category') || '').trim();
    const limit = Math.min(300, Math.max(10, parseInt(c.req.query('limit') || '150', 10) || 150));

    const where = [];
    const params = [];
    if (level && ['info', 'warn', 'critical'].includes(level)) {
      where.push('level = ?');
      params.push(level);
    }
    if (category) {
      where.push('category = ?');
      params.push(category);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const rows = await conn.execute(
      `SELECT id, level, category, title, message, actor, meta, created_at FROM system_activity_logs ${whereSql} ORDER BY id DESC LIMIT ${limit}`,
      params
    );

    const statRows = await conn.execute(
      `SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN level = 'critical' THEN 1 ELSE 0 END) AS critical,
        SUM(CASE WHEN level = 'warn' THEN 1 ELSE 0 END) AS warn,
        SUM(CASE WHEN level = 'info' THEN 1 ELSE 0 END) AS info
       FROM system_activity_logs`
    );
    const s = statRows?.[0] || {};
    return c.json({
      data: rows || [],
      stats: {
        total: Number(s.total) || 0,
        critical: Number(s.critical) || 0,
        warn: Number(s.warn) || 0,
        info: Number(s.info) || 0,
      },
      server_time: new Date().toISOString(),
    });
  } catch (err) {
    return c.json({ error: err?.message || 'Failed to load activity logs', data: [] }, 500);
  }
});

/** POST /admin/activity-logs/test-critical — record a test critical event & send critical email */
app.post('/admin/activity-logs/test-critical', requireAuth, requireAdmin, async (c) => {
  const conn = getDb(c.env);
  try {
    await ensureActivityLogsTable(conn);
    const actor = c.get('user')?.email || 'admin';
    const title = 'Test Critical Server Alert';
    const message = 'Triggered manually from Admin Dashboard → Activity Logs to verify critical email alerting.';
    await conn.execute(
      'INSERT INTO system_activity_logs (level, category, title, message, actor, meta) VALUES (?, ?, ?, ?, ?, ?)',
      ['critical', 'system', title, message, actor, JSON.stringify({ test: true })]
    );
    const mailRes = await sendCriticalAlertEmail(
      c.env,
      conn,
      { level: 'critical', category: 'system', title, message, actor, meta: { test: true } },
      { bypassCooldown: true }
    );
    return c.json({
      success: true,
      email_sent: Boolean(mailRes?.ok),
      email_reason: mailRes?.reason || null,
      recipients: mailRes?.sent || mailRes?.recipients || [],
    });
  } catch (err) {
    return c.json({ error: err?.message || 'Failed to trigger test critical alert' }, 500);
  }
});

/** DELETE /admin/activity-logs — clear logs (superadmin only) */
app.delete('/admin/activity-logs', requireAuth, requireSuperAdmin, async (c) => {
  const conn = getDb(c.env);
  try {
    await ensureActivityLogsTable(conn);
    await conn.execute('DELETE FROM system_activity_logs');
    return c.json({ success: true });
  } catch (err) {
    return c.json({ error: err?.message || 'Failed to clear logs' }, 500);
  }
});

/** POST /admin/order-notify-emails — add recipient */
app.post('/admin/order-notify-emails', requireAuth, requireSuperAdmin, async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const email = normalizeOptionalEmail(body.email);
  const label = String(body.label || '').trim().slice(0, 120) || null;
  if (!email) return c.json({ error: 'Valid email required' }, 400);
  const conn = getDb(c.env);
  try {
    await ensureOrderNotifyEmailsTable(conn);
    try {
      await conn.execute(
        'INSERT INTO order_notify_emails (email, label) VALUES (?, ?)',
        [email, label]
      );
    } catch (insertErr) {
      if (/Duplicate entry/i.test(String(insertErr?.message || ''))) {
        return c.json({ error: 'This email is already on the list' }, 400);
      }
      throw insertErr;
    }
    const rows = await conn.execute(
      'SELECT id, email, label, created_at FROM order_notify_emails WHERE email = ? LIMIT 1',
      [email]
    );
    return c.json({ success: true, data: rows?.[0] || { email, label } });
  } catch (err) {
    return c.json({ error: err.message || 'Failed to add recipient' }, 500);
  }
});

/** DELETE /admin/order-notify-emails/:id */
app.delete('/admin/order-notify-emails/:id', requireAuth, requireSuperAdmin, async (c) => {
  const id = parseInt(c.req.param('id'), 10);
  if (!Number.isFinite(id) || id < 1) return c.json({ error: 'Invalid id' }, 400);
  const conn = getDb(c.env);
  try {
    await ensureOrderNotifyEmailsTable(conn);
    await conn.execute('DELETE FROM order_notify_emails WHERE id = ?', [id]);
    return c.json({ success: true });
  } catch (err) {
    return c.json({ error: err.message || 'Failed to remove recipient' }, 500);
  }
});

app.post('/admin/notify-product', requireAuth, requireAdmin, async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const productId = body.product_id || null;
  const productName = String(body.product_name || 'New product').trim().slice(0, 200);
  const conn = getDb(c.env);
  try {
    await ensureNotificationTables(conn);
    const id = crypto.randomUUID();
    const title = 'নতুন প্রোডাক্ট এসেছে!';
    const notifBody = `${productName} — এখনই দেখুন।`;
    await conn.execute(
      'INSERT INTO notifications (id, type, title, body, product_id) VALUES (?, ?, ?, ?, ?)',
      [id, 'new_product', title, notifBody, productId]
    );
    const countRows = await conn.execute('SELECT COUNT(*) AS total FROM users');

    let push = { delivered: 0, failed: 0, gone: 0, skipped: true };
    const vapid = getVapidConfig(c.env);
    if (vapid) {
      const subs = await conn.execute(
        'SELECT id, endpoint, p256dh, auth FROM push_subscriptions LIMIT 2000'
      );
      if (subs?.length) {
        const origin = new URL(c.req.url).origin;
        const url = productId ? `${origin}/product/${productId}` : `${origin}/products`;
        const productImage = String(body.image_url || body.product_image || '').trim();
        push = await sendWebPushBatch(
          subs,
          {
            title,
            body: notifBody,
            url,
            product_id: productId,
            icon: `${origin}/push-icon.png`,
            badge: `${origin}/push-badge.png`,
            ...(productImage && /^https?:\/\//i.test(productImage) ? { image: productImage } : {}),
          },
          vapid,
          {
            onGone: async (sub) => {
              try {
                await conn.execute('DELETE FROM push_subscriptions WHERE id = ?', [sub.id]);
              } catch (_) {}
            },
          }
        );
        push.skipped = false;
      } else {
        push.skipped = false;
      }
    }

    return c.json({
      success: true,
      notification_id: id,
      audience: countRows[0]?.total || 0,
      push,
    });
  } catch (err) {
    console.error('notify-product error:', err.message);
    return c.json({ error: err.message || 'Failed to create notification' }, 500);
  }
});

// GET /push/vapid-public-key — browser needs this to subscribe (public)
app.get('/push/vapid-public-key', (c) => {
  const vapid = getVapidConfig(c.env);
  if (!vapid?.publicKey) {
    return c.json({ error: 'Web Push is not configured', publicKey: null }, 503);
  }
  return c.json({ publicKey: vapid.publicKey });
});

// POST /account/push-subscribe — save browser push subscription for logged-in customer
app.post('/account/push-subscribe', requireCustomerAuth, async (c) => {
  const customer = c.get('customer');
  const body = await c.req.json().catch(() => ({}));
  const endpoint = body?.endpoint;
  const p256dh = body?.keys?.p256dh;
  const auth = body?.keys?.auth;
  if (!endpoint || !p256dh || !auth) {
    return c.json({ error: 'Invalid subscription' }, 400);
  }
  const conn = getDb(c.env);
  try {
    await ensureNotificationTables(conn);
    const endpointHash = await sha256Hex(endpoint);
    const existing = await conn.execute(
      'SELECT id FROM push_subscriptions WHERE endpoint_hash = ?',
      [endpointHash]
    );
    const ua = (c.req.header('user-agent') || '').slice(0, 500);
    if (existing?.length) {
      await conn.execute(
        'UPDATE push_subscriptions SET user_id = ?, p256dh = ?, auth = ?, user_agent = ? WHERE endpoint_hash = ?',
        [customer.id, p256dh, auth, ua, endpointHash]
      );
    } else {
      await conn.execute(
        'INSERT INTO push_subscriptions (id, user_id, endpoint, endpoint_hash, p256dh, auth, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [crypto.randomUUID(), customer.id, endpoint, endpointHash, p256dh, auth, ua]
      );
    }
    return c.json({ success: true });
  } catch (err) {
    return c.json({ error: err.message || 'Failed to save subscription' }, 500);
  }
});

// DELETE /account/push-subscribe — remove this browser's subscription
app.delete('/account/push-subscribe', requireCustomerAuth, async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const endpoint = body?.endpoint;
  if (!endpoint) return c.json({ error: 'endpoint required' }, 400);
  const conn = getDb(c.env);
  try {
    await ensureNotificationTables(conn);
    const endpointHash = await sha256Hex(endpoint);
    await conn.execute('DELETE FROM push_subscriptions WHERE endpoint_hash = ?', [endpointHash]);
    return c.json({ success: true });
  } catch (err) {
    return c.json({ error: err.message }, 500);
  }
});

// GET /account/notifications — in-app alerts for the logged-in customer
app.get('/account/notifications', requireCustomerAuth, async (c) => {
  const customer = c.get('customer');
  const conn = getDb(c.env);
  try {
    await ensureNotificationTables(conn);
    const rows = await conn.execute(
      `SELECT n.id, n.type, n.title, n.body, n.product_id, n.created_at,
              (r.user_id IS NOT NULL) AS is_read
       FROM notifications n
       LEFT JOIN notification_reads r
         ON r.notification_id = n.id AND r.user_id = ?
       ORDER BY n.created_at DESC
       LIMIT 50`,
      [customer.id]
    );
    const unread = (rows || []).filter((n) => !n.is_read).length;
    return c.json({ data: rows || [], unread });
  } catch (err) {
    return c.json({ data: [], unread: 0, error: err.message }, 500);
  }
});

// POST /account/notifications/read — mark one or all as read
app.post('/account/notifications/read', requireCustomerAuth, async (c) => {
  const customer = c.get('customer');
  const body = await c.req.json().catch(() => ({}));
  const conn = getDb(c.env);
  try {
    await ensureNotificationTables(conn);
    if (body.all) {
      const all = await conn.execute('SELECT id FROM notifications ORDER BY created_at DESC LIMIT 100');
      for (const n of all || []) {
        await conn.execute(
          'INSERT IGNORE INTO notification_reads (notification_id, user_id) VALUES (?, ?)',
          [n.id, customer.id]
        );
      }
    } else if (body.notification_id) {
      await conn.execute(
        'INSERT IGNORE INTO notification_reads (notification_id, user_id) VALUES (?, ?)',
        [body.notification_id, customer.id]
      );
    } else {
      return c.json({ error: 'notification_id or all required' }, 400);
    }
    return c.json({ success: true });
  } catch (err) {
    return c.json({ error: err.message }, 500);
  }
});

// ============================================
// AI SHOPPING ASSISTANT (v2 — Upgraded)
// Features: FAQ RAG, KV cache, SSE streaming,
//   order status, delivery estimate, fallback chain
// ============================================

const groqTools = [
  {
    type: 'function',
    function: {
      name: 'search_products',
      description: 'Search products by keyword, category, subcategory, or price range',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'optional free-text search' },
          category: { type: 'string' },
          subcategory: { type: 'string' },
          min_price: { type: 'number' },
          max_price: { type: 'number' },
          limit: { type: 'number' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_best_sellers',
      description: 'Get trending/best-selling products',
      parameters: { type: 'object', properties: { limit: { type: 'number' } } }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_faq_answer',
      description: 'Get answer for FAQ topics: delivery, return_policy, payment, size_chart, contact_info, how_to_order, mirsarai_offer',
      parameters: {
        type: 'object',
        properties: { topic: { type: 'string', description: 'FAQ topic key' } },
        required: ['topic']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'check_order_status',
      description: 'Check order status for a logged-in customer by their order reference ID',
      parameters: {
        type: 'object',
        properties: { order_ref: { type: 'string', description: 'Last 6 chars of order ID or full order ID' } },
        required: ['order_ref']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_delivery_estimate',
      description: 'Get estimated delivery days and charge for a given delivery area/city',
      parameters: {
        type: 'object',
        properties: { area: { type: 'string', description: 'city or area name' } },
        required: ['area']
      }
    }
  }
];

const SYSTEM_PROMPT = `You are BigBazar's friendly AI shopping assistant for a Bangladeshi fashion store.

RULES:
1. Detect the customer's language from their message (Bengali script = bn, Banglish or English = en) and ALWAYS reply in the SAME style and language.
2. Keep replies SHORT: 1-3 sentences maximum. Product cards are shown below your text, so never list prices or product details in your text.
3. Only describe products returned by a tool call. NEVER invent product names, prices, stock, or availability.
4. If asked about delivery, payment, returns, sizing, or contact info - call get_faq_answer with the matching topic.
5. If the customer asks whether their order is confirmed, when it will arrive, or for order status, answer only from the order data given to you. Be warm and specific. Never say you cannot see orders when order data is present. If no order data is present, ask them to save the checkout mobile number on their profile.
6. Politely decline questions unrelated to BigBazar products/services. Do not discuss competitor brands.
7. If you cannot help, suggest: "আমাদের মেসেঞ্জারে যোগাযোগ করুন" (Contact us on Messenger).
8. Never make up phone numbers, addresses, or policies. Use only tool-provided data.`;

function parseAssistantProductRow(r) {
  let images = [];
  try { images = r.images ? JSON.parse(r.images) : []; } catch (_) {}
  return {
    id: r.id, name: r.name, price: r.price,
    image_url: r.image_url || images[0] || '',
    description: r.description || '',
    category: r.category || '', subcategory: r.subcategory || ''
  };
}

async function executeGroqTool(c, conn, toolName, args, userId) {
  // --- search_products ---
  if (toolName === 'search_products') {
    const { query = '', category = '', subcategory = '', min_price, max_price, limit = 5 } = args;
    const safeLimit = Math.min(parseInt(limit) || 5, 10);
    const cacheKey = `cache:assistant:search:${encodeURIComponent(query)}:${encodeURIComponent(category)}:${safeLimit}`;
    const cached = await kvGet(c, cacheKey);
    if (cached) return cached;
    let sql = "SELECT * FROM products WHERE status = 'published' AND (is_deleted = 0 OR is_deleted IS NULL)";
    const params = [];
    if (category && category !== 'All') { sql += ' AND category LIKE ?'; params.push(`%${category}%`); }
    if (subcategory) { sql += ' AND subcategory LIKE ?'; params.push(`%${subcategory}%`); }
    if (min_price) { sql += ' AND price >= ?'; params.push(parseFloat(min_price)); }
    if (max_price) { sql += ' AND price <= ?'; params.push(parseFloat(max_price)); }
    if (query) { sql += ' AND (name LIKE ? OR description LIKE ? OR subcategory LIKE ?)'; params.push(`%${query}%`, `%${query}%`, `%${query}%`); }
    sql += ' ORDER BY is_hot DESC, created_at DESC LIMIT ?';
    params.push(safeLimit);
    const rows = await conn.execute(sql, params);
    const result = { type: 'products', data: rows.map(parseAssistantProductRow) };
    await kvSet(c, cacheKey, result, 120);
    return result;
  }

  // --- get_best_sellers ---
  if (toolName === 'get_best_sellers') {
    const safeLimit = Math.min(parseInt(args.limit) || 5, 10);
    const cacheKey = `cache:assistant:bestsellers:${safeLimit}`;
    const cached = await kvGet(c, cacheKey);
    if (cached) return cached;
    const sql = "SELECT * FROM products WHERE status = 'published' AND (is_deleted = 0 OR is_deleted IS NULL) ORDER BY is_hot DESC, created_at DESC LIMIT ?";
    const rows = await conn.execute(sql, [safeLimit]);
    const result = { type: 'products', data: rows.map(parseAssistantProductRow) };
    await kvSet(c, cacheKey, result, 120);
    return result;
  }

  // --- get_faq_answer ---
  if (toolName === 'get_faq_answer') {
    const topic = (args.topic || '').toLowerCase().replace(/ /g, '_');
    const entry = FAQ_KB[topic];
    if (entry) return { type: 'faq', data: entry };
    // try fuzzy match
    for (const [key, kb] of Object.entries(FAQ_KB)) {
      if (key.includes(topic) || topic.includes(key)) return { type: 'faq', data: kb };
    }
    return { type: 'faq', data: null, error: 'Topic not found' };
  }

  // --- check_order_status (auth required) ---
  if (toolName === 'check_order_status') {
    if (!userId) return { type: 'error', message: 'Login required to check order status. Please log in first.' };
    const ref = (args.order_ref || '').trim().toUpperCase();
    if (!ref) return { type: 'error', message: 'Please provide your order reference number.' };
    try {
      // Try exact match first, then suffix match
      let rows = await conn.execute(
        'SELECT id, status, payment_status, total_amount, delivery_area, created_at FROM orders WHERE user_id = ? AND UPPER(id) LIKE ? ORDER BY created_at DESC LIMIT 1',
        [userId, `%${ref}%`]
      );
      if (rows.length === 0) {
        const mine = await loadCustomerOrderRows(conn, userId);
        const hit = mine.find((row) => String(row.id || '').toUpperCase().includes(ref));
        if (!hit) return { type: 'order_not_found', message: `No order found with reference "${ref}" for your account.` };
        rows = [hit];
      }
      const o = rows[0];
      return {
        type: 'order_status',
        data: {
          ref: o.id.toString().slice(-6).toUpperCase(),
          status: o.status,
          payment_status: o.payment_status,
          total: o.total_amount,
          area: o.delivery_area,
          created_at: o.created_at
        }
      };
    } catch (err) {
      return { type: 'error', message: 'Could not retrieve order. Try again or contact support.' };
    }
  }

  // --- get_delivery_estimate ---
  if (toolName === 'get_delivery_estimate') {
    const areaInput = (args.area || '').toLowerCase().trim();
    let match = DELIVERY_AREAS.default;
    for (const [key, val] of Object.entries(DELIVERY_AREAS)) {
      if (areaInput.includes(key) || key.includes(areaInput)) { match = val; break; }
    }
    return { type: 'delivery_estimate', data: { area: args.area, days: match.days, charge: match.charge } };
  }

  return { error: 'Tool not found' };
}

async function loadCustomerOrderRows(conn, userId) {
  let phone = null;
  try {
    const users = await conn.execute('SELECT phone FROM users WHERE id = ? LIMIT 1', [userId]);
    phone = users?.[0]?.phone || null;
  } catch (_) {}

  const raw = String(phone || '').trim();
  const digits = raw.replace(/\D/g, '');
  const variants = new Set();
  if (raw) variants.add(raw);
  if (digits) variants.add(digits);
  if (digits.startsWith('880') && digits.length >= 13) {
    variants.add('0' + digits.slice(3));
    variants.add(digits.slice(2));
  }
  if (digits.startsWith('0') && digits.length === 11) {
    variants.add('88' + digits);
    variants.add('880' + digits.slice(1));
    variants.add('+' + '880' + digits.slice(1));
  }
  const last10 = digits.slice(-10);
  const phoneList = [...variants].filter(Boolean);

  const clauses = ['user_id = ?'];
  const params = [userId];
  if (phoneList.length) {
    clauses.push(`customer_phone IN (${phoneList.map(() => '?').join(',')})`);
    params.push(...phoneList);
  }
  if (last10.length === 10) {
    clauses.push('customer_phone LIKE ?');
    params.push('%' + last10);
  }

  const sql = `SELECT id, status, payment_status, is_advance_paid, product_name, delivery_area, created_at
    FROM orders WHERE (${clauses.join(' OR ')}) AND (status IS NULL OR status <> 'Deleted')
    ORDER BY created_at DESC LIMIT 3`;
  const rows = await conn.execute(sql, params);
  const seen = new Set();
  const unique = [];
  for (const row of rows || []) {
    if (!row?.id || seen.has(row.id)) continue;
    seen.add(row.id);
    unique.push(row);
  }
  return unique;
}

// POST /api/assistant — AI Shopping Assistant (login required; continues by user_id)
app.post('/assistant', requireCustomerAuth, async (c) => {
  const ip = getRateLimitIp(c);
  if (!checkRateLimit(ip, 'assistant', 30, 60000)) {
    return c.json({
      reply: 'আপনি খুব বেশি মেসেজ পাঠাচ্ছেন। ১ মিনিট পর আবার চেষ্টা করুন।',
      products: [], quick_replies: ['শাড়ি কালেকশন', 'থ্রি-পিস কালেকশন', 'পারশি কালেকশন'], order_confirmation: null
    }, 429);
  }

  const customer = c.get('customer');
  const userId = customer?.id;
  if (!userId) {
    return c.json({ error: 'Login required', code: 'AUTH_REQUIRED' }, 401);
  }

  const geminiApiKey = c.env?.GEMINI_API_KEY || (typeof process !== 'undefined' && process.env?.GEMINI_API_KEY);
  const groqApiKey = c.env?.GROQ_API_KEY || (typeof process !== 'undefined' && process.env?.GROQ_API_KEY);

  const body = await c.req.json().catch(() => ({}));
  const userMessage = (body.message || '').trim();
  const lang = body.language === 'en' ? 'en' : 'bn';
  const requestedOffset = parseInt(body.offset) || 0;
  const requestedLimit = 5;

  if (!userMessage) {
    return c.json({
      reply: lang === 'en'
        ? 'Assalamu Alaikum! Welcome to Big Bazar. What would you like to browse today?'
        : 'আসসালামু আলাইকুম! বিগ বাজারে আপনাকে স্বাগতম। আপনি আজ কী ধরনের পোশাক বা পণ্য দেখতে চান?',
      products: [],
      quick_replies: defaultQuickReplies(lang === 'en' ? 'en' : 'bn')
    });
  }

  const conn = getDb(c.env);
  const lowerMsg = userMessage.toLowerCase();
  const replyLang = lang === 'en' ? 'en' : 'bn';

  // ── Step 0: Direct Purchase / Order Intent ──
  if (isDirectOrderIntent(lowerMsg)) {
    const orderQty = extractOrderQuantity(lowerMsg);
    const candidateKeywords = extractOrderKeywords(lowerMsg);
    let targetProduct = null;

    if (candidateKeywords.length > 0) {
      for (const kw of candidateKeywords) {
        try {
          const matchedRows = await conn.execute(
            "SELECT id, name, price, original_price, images, image_url, description, category, subcategory, stock_count, available_sizes, available_colors, is_exclusive FROM products WHERE (LOWER(name) LIKE ? OR LOWER(subcategory) LIKE ?) AND status = 'published' AND (is_deleted = 0 OR is_deleted IS NULL) LIMIT 1",
            ['%' + kw + '%', '%' + kw + '%']
          );
          if (matchedRows && matchedRows.length > 0) {
            targetProduct = mapProductRow(matchedRows[0]);
            break;
          }
        } catch (e) {
          console.error('Order intent product search error:', e);
        }
      }
    }

    if (!targetProduct && body.current_product && body.current_product.id) {
      targetProduct = body.current_product;
    }

    if (targetProduct) {
      const orderReply = replyLang === 'en'
        ? ('Ready to order ' + targetProduct.name + ' (×' + orderQty + '). Fill in your name and delivery address, then submit.')
        : ('আপনার ' + targetProduct.name + ' (' + orderQty + ' টি) অর্ডারের জন্য নিচে ফরমটি প্রস্তুত করা হয়েছে। অনুগ্রহ করে আপনার নাম ও ডেলিভারির ঠিকানা দিয়ে সাবমিট করুন:');
      const sessionId = String(body.session_id || '').trim() || crypto.randomUUID();
      try {
        await persistAssistantTurn(conn, {
          sessionId,
          userId,
          userMessage,
          replyText: orderReply,
          meta: { order_intent: true, product_id: targetProduct.id },
        });
      } catch (_) {}
      return c.json({
        reply: orderReply,
        session_id: sessionId,
        order_intent: { product: targetProduct, quantity: orderQty },
        products: [targetProduct],
        total_count: 1,
        has_more: false,
        current_offset: 0,
        category_query: '',
        quick_replies: [],
        handoff: false
      });
    }
  }

  // ── Step 1: Category + customer-query routing ──
  const { matchedCategory, searchTerm } = detectCategoryMatch(lowerMsg, body.category_query);
  const wantsCatalog = hasProductCatalogSearchIntent(lowerMsg, matchedCategory) && !isOwnOrderStatusQuestion(userMessage);
  const faqReply = resolveFaqReply(userMessage, replyLang);

  let productsRes = [];
  let totalAvailable = 0;
  let hasMore = false;

  if (wantsCatalog) {
    const { countSql, countParams, dataSql, dataParams } = buildProductSearch(
      matchedCategory, userMessage, requestedLimit, requestedOffset
    );
    try {
      const countRows = await conn.execute(countSql, countParams);
      totalAvailable = countRows[0]?.total || 0;
      const rows = await conn.execute(dataSql, dataParams);
      productsRes = (rows || []).map(mapProductRow);
      hasMore = (requestedOffset + productsRes.length) < totalAvailable;
    } catch (err) {
      console.error('DB query error:', err);
    }
  }

  // ── Step 2: Determine Response (own order → catalog → FAQ → AI → fallback) ──
  let replyText = '';

  if (isOwnOrderStatusQuestion(userMessage)) {
    try {
      const orderRows = await loadCustomerOrderRows(conn, userId);
      replyText = formatCustomerOrderReply(orderRows, replyLang);
    } catch (err) {
      console.error('customer order reply error:', err?.message || err);
    }
  }

  if (!replyText && wantsCatalog) {
    replyText = getCatalogReplyText(productsRes.length, requestedOffset, replyLang);
  } else if (!replyText && faqReply) {
    replyText = faqReply;
  }

  // ── Step 3: AI Inference (Groq Ultra-Fast LPU & Google Gemini) with Product Context ──
  if (!replyText && (geminiApiKey || groqApiKey)) {
    const currProd = body.current_product || null;
    let prodContextStr = '';
    if (currProd) {
      prodContextStr = `
CURRENT VIEWED PRODUCT CONTEXT:
- Product Name: ${currProd.name || ''}
- Price: Tk${currProd.price || ''}
- Category/Subcategory: ${currProd.category || ''} / ${currProd.subcategory || ''}
- Description: ${currProd.description || 'Not specifically described'}
`;
    }

    const systemPrompt = `You are BigBazar AI Shopping Assistant for Big Bazar, a leading premier family fashion retail store located at 2nd Floor, Jomidar Plaza, Baraiyarhat Bazar, Mirsarai, Chittagong.
${prodContextStr}
FOOTER & BRAND KNOWLEDGE:
- Facebook: https://www.facebook.com/profile.php?id=100063541603515
- Instagram: https://www.instagram.com/big_bazar_25/
- TikTok & Videos: https://www.tiktok.com/@big.bazar2
- WhatsApp / Helpline: 01857045449 (call/text for live video view, custom sizing or sharing photos: https://wa.me/8801857045449)
- Email: infobigbazar01@gmail.com
- Opening hours: Everyday 9:30 AM to 9:30 PM
- Pricing: Strict fixed-price shop ensuring fair prices and premium fabric quality.
- Delivery: Mirsarai Upazila 100% Free delivery (100 Tk advance confirmation fee), Chittagong District 100 Tk, All Bangladesh 150 Tk. Cash on delivery available.
- Bridal Zone: 'Biyer Sajani' (Exclusive bridal sarees, katan, lehenga, sherwani, kabli set, blazers).

PRODUCT INQUIRY & FABRIC INTELLIGENCE:
1. Delivery & Location Inquiries:
   - When a customer asks about delivery charge or delivery time ("delivery charge koto?", "delivery fee?", "kotodin lagbe?"):
     Explain clearly:
     * মীরসরাই উপজেলা: সম্পূর্ণ ফ্রি ডেলিভারি (১০০ টাকা অর্ডার কনফার্মেশন ফি অগ্রিম, যা মোট বিল থেকে বাদ যাবে)।
     * চট্টগ্রাম জেলা: ১০০ টাকা (১-২ দিন)।
     * সারা বাংলাদেশ: ১৫০ টাকা (২-৫ দিন)।
     Always finish by asking: "আপনার ডেলিভারির লোকেশন বা ঠিকানাটি কোথায়? (যেমন: মীরসরাই, চট্টগ্রাম নাকি অন্য কোনো জেলা?)"
   - When customer states their location (e.g. Mirsarai, Chittagong, Dhaka, Feni):
     * Mirsarai / Baraiyarhat: "মীরসরাই উপজেলায় সম্পূর্ণ ফ্রি হোম ডেলিভারি সুবিধা রয়েছে (১০০ টাকা অগ্রিম কনফার্মেশন ফি, যা মোট বিল থেকে বাদ যাবে)।"
     * Chittagong District: "চট্টগ্রাম জেলায় ডেলিভারি চার্জ মাত্র ১০০ টাকা (১-২ দিনের মধ্যে ডেলিভারি)।"
     * Other Districts: "আপনার এলাকায় ডেলিভারি চার্জ ১৫০ টাকা (২-৫ দিনের মধ্যে ক্যাশ অন ডেলিভারি)।"

2. Video Requests: If the customer asks for a video/real look of the dress/product, tell them: "এই পোশাকটির রিয়েল ভিডিও দেখতে বা লাইভ ভিডিও কলের মাধ্যমে দেখতে আমাদের অফিসিয়াল হোয়াটসঅ্যাপে (https://wa.me/8801857045449 বা 01857045449) মেসেজ দিন অথবা আমাদের টিকটক পেইজে (https://www.tiktok.com/@big.bazar2) ভিডিও দেখতে পারেন।"
3. Fabric / Material / Quality Requests:
   - If the product description contains details, use it.
   - If description is brief or missing, intelligently explain the fabric based on Bangladeshi fashion expertise:
     * Jamdani / Karchupi Saree: প্রিমিয়াম রেশম-সুতি মিক্সড সুতায় বোনা জমিন এবং নিখুঁত বিলাসবহুল কারচুপি ও জরির কাজ। পার্টি বা বিয়েতে পরার জন্য অত্যন্ত গর্জিয়াস ও আরামদায়ক।
     * Dupiyan Silk / Silk Saree: লাক্সারিয়াস ডুপিয়ান সিল্ক ফেব্রিক, চমৎকার শাইন ও নিখুঁত ড্রেপ।
     * Cotton Three-Piece / Kurti: ১০০% প্রিমিয়াম পিওর সুতি ফেব্রিক, যা অত্যন্ত আরামদায়ক, টেকসই এবং রঙ পাকা।
     * Panjabi / Sherwani: এক্সক্লুসিভ প্রিমিয়াম ফেব্রিক ও নিখুঁত ফিনিশিং।
   - Reassure the customer that Big Bazar guarantees 100% genuine quality and fixed fair pricing.

RULES:
1. Always reply in 1-2 fluent, polite, helpful Bengali sentences.
2. If customer asks for Facebook, Instagram, TikTok, Video, or any social link, provide the exact URL above.
3. Never use any emojis. Never output unfinished thoughts.`;

    if (groqApiKey) {
      const groqModels = ['openai/gpt-oss-120b', 'groq/compound', 'qwen/qwen3.6-27b'];
      for (const m of groqModels) {
        try {
          const groqRes = await fetch('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${groqApiKey}`
            },
            body: JSON.stringify({
              model: m,
              messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: userMessage }
              ],
              max_tokens: 350,
              temperature: 0.3
            })
          });
          const groqData = await groqRes.json();
          let text = groqData.choices?.[0]?.message?.content?.trim() || '';
          text = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
          if (text) {
            replyText = text;
            break;
          }
        } catch (e) {
          console.error(`Groq error for ${m}:`, e);
        }
      }
    }

    if (!replyText && geminiApiKey) {
      try {
        const geminiModels = ['gemini-2.0-flash', 'gemini-1.5-flash', 'gemini-1.5-pro'];
        for (const model of geminiModels) {
          const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${geminiApiKey}`;
          const gRes = await fetch(geminiUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: systemPrompt }] },
              contents: [{ role: 'user', parts: [{ text: userMessage }] }],
              generationConfig: { maxOutputTokens: 500, temperature: 0.3 }
            })
          });
          const gData = await gRes.json();
          const candidateText = gData.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
          if (candidateText) {
            replyText = candidateText;
            break;
          }
        }
      } catch (e) {
        console.error('Gemini call error:', e);
      }
    }
  }

  // ── Step 4: Smart fallbacks when AI is offline ──
  if (!replyText) {
    replyText = faqReply || getSmartFallbackReply(lowerMsg, replyLang);
  }

  // Persist conversation under logged-in user_id (continues same thread).
  // "Show more" paging (offset > 0) is a button tap, not a real customer message.
  const sessionId = String(body.session_id || '').trim() || `user-${userId}`;
  if (requestedOffset === 0) try {
    await persistAssistantTurn(conn, {
      sessionId,
      userId,
      userMessage,
      replyText,
      meta: {
        products: (productsRes || []).slice(0, 5).map((p) => ({ id: p.id, name: p.name })),
        category_query: matchedCategory || searchTerm || '',
      },
    });
  } catch (persistErr) {
    console.error('assistant persist error:', persistErr?.message || persistErr);
  }

  return c.json({
    reply: replyText,
    session_id: sessionId,
    products: productsRes,
    total_count: totalAvailable,
    has_more: hasMore,
    current_offset: requestedOffset,
    category_query: matchedCategory || searchTerm || '',
    quick_replies: [],
    handoff: false
  });
});

async function getOrCreateConversation(conn, userId, sessionId) {
  const byUser = await conn.execute(
    'SELECT id FROM conversations WHERE user_id = ? ORDER BY updated_at DESC LIMIT 1',
    [userId]
  );
  if (byUser?.[0]?.id) {
    const convId = byUser[0].id;
    await conn.execute(
      'UPDATE conversations SET updated_at = CURRENT_TIMESTAMP, session_id = COALESCE(?, session_id) WHERE id = ?',
      [sessionId || `user-${userId}`, convId]
    );
    return convId;
  }
  const convId = crypto.randomUUID();
  await conn.execute(
    'INSERT INTO conversations (id, session_id, user_id) VALUES (?, ?, ?)',
    [convId, sessionId || `user-${userId}`, userId]
  );
  return convId;
}

async function insertChatMessage(conn, convId, role, content, meta = null) {
  await conn.execute(
    'INSERT INTO messages (id, conversation_id, role, content, metadata) VALUES (?, ?, ?, ?, ?)',
    [crypto.randomUUID(), convId, role, String(content || '').slice(0, 5000), meta ? JSON.stringify(meta) : null]
  );
}

async function persistAssistantTurn(conn, { sessionId, userId, userMessage, replyText, meta }) {
  if (!userId || !userMessage) return;
  const convId = await getOrCreateConversation(conn, userId, sessionId);
  await insertChatMessage(conn, convId, 'user', userMessage);
  await insertChatMessage(conn, convId, 'assistant', replyText || '', meta);
  return convId;
}

/**
 * Record chat events that never hit /assistant (category taps, in-chat orders)
 * so the admin transcript matches what the customer actually saw.
 */
app.post('/assistant/log', requireCustomerAuth, async (c) => {
  const userId = c.get('customer')?.id;
  if (!userId) return c.json({ error: 'Login required' }, 401);
  const body = await c.req.json().catch(() => ({}));
  const entries = Array.isArray(body.messages) ? body.messages.slice(0, 10) : [];
  const orderId = body.order_id ? String(body.order_id).slice(0, 36) : null;
  if (!entries.length && !orderId) return c.json({ success: true });

  const conn = getDb(c.env);
  try {
    const convId = await getOrCreateConversation(conn, userId, String(body.session_id || '').trim());
    for (const m of entries) {
      const role = m?.role === 'assistant' ? 'assistant' : m?.role === 'system' ? 'system' : 'user';
      const content = String(m?.content || '').trim();
      if (content) await insertChatMessage(conn, convId, role, content, m?.meta || null);
    }
    if (orderId) {
      await conn.execute(
        'UPDATE conversations SET has_order = 1, order_id = ? WHERE id = ?',
        [orderId, convId]
      );
    }
    return c.json({ success: true, conversation_id: convId });
  } catch (err) {
    console.error('assistant log error:', err?.message || err);
    return c.json({ error: 'Failed to log chat event' }, 500);
  }
});

/** Load latest conversation history for the logged-in customer */
app.get('/assistant/history', requireCustomerAuth, async (c) => {
  const userId = c.get('customer')?.id;
  if (!userId) return c.json({ error: 'Login required' }, 401);
  const conn = getDb(c.env);
  try {
    const convs = await conn.execute(
      'SELECT id, session_id, updated_at FROM conversations WHERE user_id = ? ORDER BY updated_at DESC LIMIT 1',
      [userId]
    );
    if (!convs?.[0]?.id) {
      return c.json({ data: [], conversation_id: null, session_id: `user-${userId}` });
    }
    const conv = convs[0];
    const rows = await conn.execute(
      'SELECT id, role, content, metadata, created_at FROM messages WHERE conversation_id = ? ORDER BY created_at ASC LIMIT 200',
      [conv.id]
    );
    const messages = (rows || []).map((m) => {
      let meta = null;
      if (m.metadata) {
        try { meta = typeof m.metadata === 'string' ? JSON.parse(m.metadata) : m.metadata; } catch (_) {}
      }
      return {
        id: m.id,
        role: m.role,
        content: m.content,
        products: meta?.products || [],
        category_query: meta?.category_query || '',
        created_at: m.created_at,
      };
    });
    return c.json({
      data: messages,
      conversation_id: conv.id,
      session_id: conv.session_id || `user-${userId}`,
    });
  } catch (err) {
    console.error('assistant history error:', err);
    return c.json({ data: [], conversation_id: null });
  }
});

app.delete('/admin/conversations/:id', requireAuth, requireAdmin, async (c) => {
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'Missing id' }, 400);
  const conn = getDb(c.env);
  try {
    await conn.execute('DELETE FROM messages WHERE conversation_id = ?', [id]);
    await conn.execute('DELETE FROM conversations WHERE id = ?', [id]);
    return c.json({ success: true });
  } catch (err) {
    console.error('delete conversation error:', err);
    return c.json({ error: 'Failed to delete conversation' }, 500);
  }
});

// AI Product Assist — reads uploaded photos, suggests name/description/colors.
// Flagged: does nothing in production until AI_PRODUCT_ASSIST_ENABLED=true.
app.post('/admin/analyze-product', requireAuth, requireAdmin, async (c) => {
  if (!productAssistEnabled(c.env)) {
    return c.json({ error: 'Product assist is off' }, 404);
  }
  const ip = getRateLimitIp(c);
  if (!checkRateLimit(ip, 'analyze-product', 8, 60000)) {
    return c.json({ ok: false, error: 'Too many analyze requests. Try again in a minute.' }, 429);
  }
  const body = await c.req.json().catch(() => ({}));
  try {
    const result = await analyzeProductImages(c.env, body.image_urls);
    if (!result.ok) {
      return c.json({ ok: false, error: result.error }, result.status || 502);
    }
    return c.json(result);
  } catch (err) {
    console.error('analyze-product error:', err);
    return c.json({ ok: false, error: 'Could not read the photos. Colors from the browser are still filled.' }, 502);
  }
});

// Admin Conversation Dashboard APIs (Part 3b)
app.post('/admin/product-copy', requireAuth, requireAdmin, async (c) => {
  const ip = getRateLimitIp(c);
  if (!checkRateLimit(ip, 'product-copy', 20, 60000)) {
    return c.json({ error: 'Too many copy requests. Try again in a minute.' }, 429);
  }
  const body = await c.req.json().catch(() => ({}));
  try {
    const result = await generateProductCopy(c.env, {
      mode: body.mode || 'both',
      name: body.name,
      description: body.description,
      category: body.category,
      subcategory: body.subcategory,
      subcategory_label: body.subcategory_label,
      price: body.price,
      original_price: body.original_price,
      colors: body.colors || body.available_colors,
      sizes: body.sizes || body.available_sizes,
      is_exclusive: body.is_exclusive,
      image_url: body.image_url,
      notes: body.notes,
    });
    return c.json(result);
  } catch (err) {
    console.error('product-copy error:', err);
    return c.json({ error: err.message || 'Copy generation failed' }, 500);
  }
});

app.get('/admin/conversations/stats', requireAuth, requireAdmin, async (c) => {
  const conn = getDb(c.env);
  try {
    const cutoffActive = new Date(Date.now() - 5 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ');
    const activeRes = await conn.execute(
      'SELECT COUNT(DISTINCT conversation_id) as active_now FROM messages WHERE created_at >= ?',
      [cutoffActive]
    );
    const todayStr = new Date(Date.now() + 6 * 3600 * 1000).toISOString().split('T')[0];
    const todayRes = await conn.execute(
      "SELECT COUNT(*) as today_total FROM conversations WHERE DATE(created_at) = ?",
      [todayStr]
    );
    const totalRes = await conn.execute('SELECT COUNT(*) as total FROM conversations');
    return c.json({
      active_now: activeRes[0]?.active_now || 0,
      today_total: todayRes[0]?.today_total || 0,
      total: Number(totalRes[0]?.total) || 0
    });
  } catch (err) {
    return c.json({ active_now: 0, today_total: 0, total: 0 });
  }
});

app.get('/admin/conversations', requireAuth, requireAdmin, async (c) => {
  const conn = getDb(c.env);
  const { limit = 50 } = c.req.query();
  try {
    const sql = `
      SELECT c.id, c.session_id, c.user_id, c.has_order, c.order_id, c.created_at, c.updated_at,
             (SELECT content FROM messages WHERE conversation_id = c.id ORDER BY created_at DESC LIMIT 1) as last_message,
             (SELECT COUNT(*) FROM messages WHERE conversation_id = c.id) as message_count,
             (SELECT COUNT(*) FROM messages WHERE conversation_id = c.id AND role = 'user') as customer_message_count,
             COALESCE(NULLIF(cu.name, ''), NULLIF(u.name, '')) as user_name,
             COALESCE(NULLIF(cu.email, ''), NULLIF(u.email, '')) as user_email,
             COALESCE(NULLIF(cu.mobile, ''), NULLIF(u.phone, '')) as user_phone,
             CASE WHEN cu.id IS NOT NULL THEN 'mobile' WHEN u.id IS NOT NULL THEN 'google' ELSE NULL END as login_type
      FROM conversations c
      LEFT JOIN customers cu ON c.user_id = cu.id
      LEFT JOIN users u ON c.user_id = u.id
      ORDER BY c.updated_at DESC
      LIMIT ?
    `;
    const rows = await conn.execute(sql, [Math.min(200, parseInt(limit) || 50)]);
    return c.json({ data: rows });
  } catch (err) {
    console.error('admin conversations list error:', err?.message || err);
    return c.json({ data: [], error: err?.message || 'Failed to load conversations' }, 500);
  }
});

app.get('/admin/conversations/:id/messages', requireAuth, requireAdmin, async (c) => {
  const id = c.req.param('id');
  const conn = getDb(c.env);
  try {
    const rows = await conn.execute(
      'SELECT id, role, content, metadata, created_at FROM messages WHERE conversation_id = ? ORDER BY created_at ASC',
      [id]
    );
    return c.json({ data: rows });
  } catch (err) {
    return c.json({ data: [] });
  }
});

// ============================================
// EXPORT FOR CLOUDFLARE PAGES AND LOCAL SERVER
// ============================================
export const onRequest = (context) => {
  return app.fetch(context.request, context.env, context);
};

export default app;
