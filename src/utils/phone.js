/**
 * Bangladesh mobile phone normalization, validation, and WhatsApp URL helpers.
 * Supports: 01XXXXXXXXX, +8801XXXXXXXXX, 8801XXXXXXXXX, 008801XXXXXXXXX, 1XXXXXXXXX,
 * including Bengali digits (০-৯), spaces, and dashes.
 */

const BN_DIGITS = {
  '০': '0',
  '১': '1',
  '২': '2',
  '৩': '3',
  '৪': '4',
  '৫': '5',
  '৬': '6',
  '৭': '7',
  '৮': '8',
  '৯': '9',
};

export function toAsciiDigits(value) {
  return String(value || '').replace(/[০-৯]/g, (d) => BN_DIGITS[d] || d);
}

/**
 * Normalizes a Bangladeshi mobile number to local 11-digit format (`01[3-9]XXXXXXXX`).
 * Returns empty string `''` if the number is not a valid Bangladesh mobile number.
 */
export function normalizeBdPhone(raw) {
  const digits = toAsciiDigits(raw).replace(/\D/g, '');
  if (!digits) return '';

  let local = digits;
  if (local.startsWith('00880')) {
    local = local.slice(4);
  } else if (local.startsWith('880')) {
    local = local.slice(2);
  } else if (local.startsWith('88') && local.length === 13) {
    local = local.slice(2);
  } else if (local.length === 10 && /^1[3-9]\d{8}$/.test(local)) {
    local = `0${local}`;
  }

  if (/^01[3-9]\d{8}$/.test(local)) {
    return local;
  }
  return '';
}

export function isValidBdPhone(raw) {
  return Boolean(normalizeBdPhone(raw));
}

/**
 * Returns WhatsApp click-to-chat international format without `+` (`8801[3-9]XXXXXXXX`),
 * or `''` if the phone number is not a valid Bangladesh mobile number.
 */
export function toBdWhatsAppNumber(raw) {
  const local = normalizeBdPhone(raw);
  if (!local) return '';
  return `88${local}`;
}

/**
 * Returns formatted `+8801XXXXXXXXX` display string if valid, or fallback string.
 */
export function formatBdPhoneIntl(raw) {
  const local = normalizeBdPhone(raw);
  if (!local) return String(raw || '').trim();
  return `+88${local}`;
}

/**
 * Generates a validated `https://wa.me/8801XXXXXXXXX` URL (with optional pre-filled text).
 * Returns `null` if the phone number is invalid so callers never emit broken WhatsApp links.
 */
export function toWhatsAppUrl(phone, text = '') {
  const waNumber = toBdWhatsAppNumber(phone);
  if (!waNumber) return null;
  const base = `https://wa.me/${waNumber}`;
  return text ? `${base}?text=${encodeURIComponent(text)}` : base;
}
