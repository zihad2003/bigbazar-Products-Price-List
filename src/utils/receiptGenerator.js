/**
 * Standard Order Receipt Image Generator (HTML5 Canvas -> PNG)
 * Clean, product-focused layout with official Big Bazar logo, 15% full-page watermark,
 * reliable image loading, and Thank You footer.
 */
import officialLogoUrl from '../assets/bigbazar-logo.png';

function loadImageElement(src, useCors = false, timeoutMs = 8000) {
  if (!src) return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, timeoutMs);

    const finish = (img) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(img);
    };

    const img = new Image();
    if (useCors) img.crossOrigin = 'anonymous';
    img.onload = () => finish(img);
    img.onerror = () => finish(null);
    img.src = src;
  });
}

function fetchImageViaBlob(url, timeoutMs = 8000) {
  if (!url) return Promise.resolve(null);
  if (url.startsWith('data:') || url.startsWith('blob:')) {
    return loadImageElement(url, false, timeoutMs);
  }
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, timeoutMs);

    const finish = (img) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(img);
    };

    const resolvedUrl =
      typeof window !== 'undefined' && url.startsWith('/')
        ? `${window.location.origin}${url}`
        : url;

    const isSameOrigin =
      typeof window !== 'undefined' && resolvedUrl.startsWith(window.location.origin);

    fetch(resolvedUrl, { mode: isSameOrigin ? 'same-origin' : 'cors' })
      .then((res) => (res.ok ? res.blob() : null))
      .then((blob) => {
        if (!blob || (blob.type && !blob.type.startsWith('image/'))) return finish(null);
        const objectUrl = URL.createObjectURL(blob);
        const img = new Image();
        img.onload = () => {
          URL.revokeObjectURL(objectUrl);
          finish(img);
        };
        img.onerror = () => {
          URL.revokeObjectURL(objectUrl);
          finish(null);
        };
        img.src = objectUrl;
      })
      .catch(() => finish(null));
  });
}

async function loadSafeImage(url, timeoutMs = 8000) {
  if (!url) return null;
  const direct = await fetchImageViaBlob(url, timeoutMs);
  if (direct) return direct;

  const resolvedUrl =
    typeof window !== 'undefined' && url.startsWith('/')
      ? `${window.location.origin}${url}`
      : url;

  const viaImgTag = await loadImageElement(resolvedUrl, true, timeoutMs);
  if (viaImgTag) return viaImgTag;

  // Fallback through weserv CORS proxy for external URLs that block CORS fetch
  if (/^https?:\/\//i.test(resolvedUrl) && !resolvedUrl.includes('images.weserv.nl')) {
    const proxied = `https://images.weserv.nl/?url=${encodeURIComponent(resolvedUrl)}&w=600&q=85&output=png`;
    return fetchImageViaBlob(proxied, timeoutMs);
  }
  return null;
}

async function loadImageWithFallback(primaryUrl, fallbackUrl) {
  const first = await loadSafeImage(primaryUrl);
  if (first) return first;
  if (fallbackUrl && fallbackUrl !== primaryUrl) {
    return loadSafeImage(fallbackUrl);
  }
  return null;
}

function wrapText(ctx, text, maxWidth, maxLines = 4) {
  const str = String(text || '').trim();
  if (!str) return ['—'];
  const words = str.split(/\s+/);
  const lines = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      if (lines.length >= maxLines) {
        lines[lines.length - 1] = lines[lines.length - 1].replace(/\s*\S*$/, '…');
        return lines;
      }
      if (ctx.measureText(word).width > maxWidth) {
        let slice = word;
        while (slice.length > 1 && ctx.measureText(`${slice}…`).width > maxWidth) {
          slice = slice.slice(0, -1);
        }
        current = `${slice}…`;
      } else {
        current = word;
      }
    }
  }
  if (current && lines.length < maxLines) lines.push(current);
  return lines.length ? lines : ['—'];
}

function roundRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

/** Draw image filling the box with top-biased crop so product tops/faces are preserved. */
function drawCoverImageTop(ctx, img, x, y, w, h, r = 10) {
  ctx.save();
  roundRect(ctx, x, y, w, h, r);
  ctx.clip();
  const imgRatio = img.width / img.height;
  const boxRatio = w / h;
  let drawW = w;
  let drawH = h;
  let offsetX = x;
  let offsetY = y;
  if (imgRatio > boxRatio) {
    drawW = h * imgRatio;
    offsetX = x - (drawW - w) / 2;
  } else {
    drawH = w / imgRatio;
    offsetY = y - (drawH - h) * 0.15;
  }
  ctx.drawImage(img, offsetX, offsetY, drawW, drawH);
  ctx.restore();
}

/** Draw image completely inside the box without cropping (ideal for official logo). */
function drawContainImage(ctx, img, x, y, w, h, r = 10) {
  ctx.save();
  roundRect(ctx, x, y, w, h, r);
  ctx.clip();
  const imgRatio = img.width / img.height;
  const boxRatio = w / h;
  let drawW = w;
  let drawH = h;
  let offsetX = x;
  let offsetY = y;
  if (imgRatio > boxRatio) {
    drawH = w / imgRatio;
    offsetY = y + (h - drawH) / 2;
  } else {
    drawW = h * imgRatio;
    offsetX = x + (w - drawW) / 2;
  }
  ctx.drawImage(img, offsetX, offsetY, drawW, drawH);
  ctx.restore();
}

function formatTaka(amount) {
  const num = Math.round(Number(amount) || 0);
  return `Tk${num.toLocaleString('en-US')}`;
}

/**
 * Generates a clean PNG receipt on an HTML5 Canvas focused on Products & Delivery Info.
 * Returns { dataUrl, blob, filename } so callers can preview, share, or download.
 */
export async function generateOrderReceiptImage({ order, items = [], summary = {} }) {
  const scale = 2; // 2x Retina sharpness
  const W = 820;
  const PAD = 32;
  const CONTENT_W = W - PAD * 2;
  const FONT = '"Inter", "Segoe UI", "Noto Sans Bengali", Arial, sans-serif';

  // Load bundled official Big Bazar logo + all item images concurrently
  const [logoImg, loadedImages] = await Promise.all([
    loadImageWithFallback(officialLogoUrl, '/logo512.png').then((img) => img || loadSafeImage('/logo192.png')),
    Promise.all(
      items.map((item) => loadImageWithFallback(item.imageUrl, item.fallbackImageUrl))
    ),
  ]);

  // Pre-measure dynamic text blocks
  const measureCanvas = document.createElement('canvas');
  const mCtx = measureCanvas.getContext('2d');
  const halfW = (CONTENT_W - 14) / 2;

  mCtx.font = `500 13px ${FONT}`;
  const fullAddress = [summary.upazila, summary.address].filter(Boolean).join(', ') || '—';
  const addressLines = wrapText(mCtx, fullAddress, halfW - 32, 4);
  const custInfoLines = 2 + (summary.customerEmail ? 1 : 0) + (summary.isGift ? 2 : 0);
  const deliveryBoxH = Math.max(
    114,
    44 + Math.max(custInfoLines, addressLines.length + 1) * 20 + 16
  );

  // Measure each product row (hero focus — extra-large product image)
  const imgSize = 180;
  const itemTextMaxW = CONTENT_W - (16 + imgSize + 22 + 86);
  const itemLayouts = items.map((item) => {
    mCtx.font = `700 16px ${FONT}`;
    const nameLines = wrapText(mCtx, item.name || 'Product', itemTextMaxW, 2);

    const variantParts = [];
    if (item.color) variantParts.push(`Color: ${item.color}`);
    if (item.size) variantParts.push(`Size: ${item.size}`);
    if (item.sku) variantParts.push(`SKU: ${item.sku}`);
    if (item.serialNo) variantParts.push(`#${item.serialNo}`);
    const variantStr = variantParts.join('  •  ');

    mCtx.font = `500 12.5px ${FONT}`;
    const variantLines = variantStr ? wrapText(mCtx, variantStr, itemTextMaxW, 2) : [];

    const textBlockH = 24 + nameLines.length * 22 + (variantLines.length ? 8 + variantLines.length * 18 : 0) + 20;
    const rowH = Math.max(imgSize + 24, textBlockH);
    return { ...item, nameLines, variantLines, rowH };
  });
  const itemsTotalH = itemLayouts.reduce((sum, it) => sum + it.rowH, 0);

  mCtx.font = `500 12.5px ${FONT}`;
  const noteLines = summary.note ? wrapText(mCtx, `Note: ${summary.note}`, CONTENT_W - 28, 3) : [];
  const noteBoxH = noteLines.length ? 20 + noteLines.length * 18 + 12 : 0;

  const headerH = 84;
  const metaH = 44;
  const itemsHeaderH = 36;
  const totalsH = 166;
  const footerH = 54;

  const totalH =
    8 + // top crimson bar
    18 +
    headerH +
    12 +
    metaH +
    14 +
    deliveryBoxH +
    16 +
    itemsHeaderH +
    itemsTotalH +
    16 +
    totalsH +
    (noteBoxH ? 12 + noteBoxH : 0) +
    14 +
    footerH;

  const canvas = document.createElement('canvas');
  canvas.width = W * scale;
  canvas.height = totalH * scale;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);

  // Background
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, totalH);

  // ── Full-Page 15% Transparent Official Logo Watermark ──────────────────────
  if (logoImg) {
    ctx.save();
    ctx.globalAlpha = 0.15;
    const wmSize = Math.min(W * 0.68, totalH * 0.62);
    const wmX = (W - wmSize) / 2;
    const wmY = (totalH - wmSize) / 2;
    drawContainImage(ctx, logoImg, wmX, wmY, wmSize, wmSize, 0);
    ctx.restore();
  }

  // Top crimson bar
  ctx.fillStyle = '#ce112d';
  ctx.fillRect(0, 0, W, 8);

  let y = 24;

  // ── 1. Official Main Brand Header (No URL/Phone under logo) ────────────────
  const logoBox = 62;
  if (logoImg) {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
    roundRect(ctx, PAD, y, logoBox, logoBox, 10);
    ctx.fill();
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1;
    ctx.stroke();
    drawContainImage(ctx, logoImg, PAD + 4, y + 4, logoBox - 8, logoBox - 8, 6);
  } else {
    ctx.fillStyle = '#ce112d';
    roundRect(ctx, PAD, y, logoBox, logoBox, 10);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = `800 24px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('BB', PAD + logoBox / 2, y + logoBox / 2 + 1);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }

  // Main Navbar-style italic wordmark centered vertically beside logo
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  const wordX = PAD + logoBox + 14;
  ctx.font = `italic 900 28px ${FONT}`;
  ctx.fillStyle = '#ce112d';
  ctx.fillText('BIG', wordX, y + logoBox / 2);
  const bigW = ctx.measureText('BIG').width;
  ctx.fillStyle = '#0f172a';
  ctx.fillText('BAZAR', wordX + bigW + 6, y + logoBox / 2);
  ctx.textBaseline = 'alphabetic';

  // Right side: Order # + Status Badge
  ctx.textAlign = 'right';
  ctx.fillStyle = '#ce112d';
  ctx.font = `800 18px ${FONT}`;
  ctx.fillText(`#${summary.ref || '—'}`, W - PAD, y + 22);

  const statusText = String(summary.status || order?.status || 'Confirmed').toUpperCase();
  const isConfirmedLike = ['CONFIRMED', 'SHIPPED', 'DELIVERED'].includes(statusText);
  const badgeBg = isConfirmedLike ? '#ecfdf5' : '#fef3c7';
  const badgeBorder = isConfirmedLike ? '#6ee7b7' : '#fcd34d';
  const badgeFg = isConfirmedLike ? '#047857' : '#b45309';

  ctx.font = `700 10.5px ${FONT}`;
  const badgeW = Math.max(88, ctx.measureText(statusText).width + 22);
  ctx.fillStyle = badgeBg;
  roundRect(ctx, W - PAD - badgeW, y + 32, badgeW, 24, 6);
  ctx.fill();
  ctx.strokeStyle = badgeBorder;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = badgeFg;
  ctx.textAlign = 'center';
  ctx.fillText(statusText, W - PAD - badgeW / 2, y + 48);
  ctx.textAlign = 'left';

  y += headerH - 12;

  // ── 2. Compact Meta Bar ────────────────────────────────────────────────────
  ctx.fillStyle = 'rgba(248, 250, 252, 0.86)';
  roundRect(ctx, PAD, y, CONTENT_W, metaH, 8);
  ctx.fill();
  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 1;
  ctx.stroke();

  const metaItems = [
    `Date: ${summary.dateStr || '—'}`,
    summary.trackCode ? `Track: ${summary.trackCode}` : null,
    `Payment: ${summary.paymentValue || 'COD'}`,
  ].filter(Boolean);

  ctx.fillStyle = '#334155';
  ctx.font = `600 12px ${FONT}`;
  ctx.fillText(metaItems.join('    •    '), PAD + 16, y + 26);

  y += metaH + 14;

  // ── 3. Products List (Main Hero Focus — Single & Multi-Item) ───────────────
  ctx.fillStyle = '#0f172a';
  roundRect(ctx, PAD, y, CONTENT_W, itemsHeaderH, 8);
  ctx.fill();

  ctx.fillStyle = '#ffffff';
  ctx.font = `700 11px ${FONT}`;
  ctx.fillText(`PRODUCTS (${items.length})`, PAD + 16, y + 22);
  ctx.textAlign = 'right';
  ctx.fillText('QTY', W - PAD - 22, y + 22);
  ctx.textAlign = 'left';

  y += itemsHeaderH;

  itemLayouts.forEach((item, idx) => {
    const rowY = y;
    const isEven = idx % 2 === 1;
    ctx.fillStyle = isEven ? 'rgba(248, 250, 252, 0.84)' : 'rgba(255, 255, 255, 0.84)';
    ctx.fillRect(PAD, rowY, CONTENT_W, item.rowH);
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1;
    ctx.strokeRect(PAD, rowY, CONTENT_W, item.rowH);

    // Enlarged product image box
    const imgX = PAD + 16;
    const imgY = rowY + (item.rowH - imgSize) / 2;
    const img = loadedImages[idx];

    ctx.fillStyle = '#f8fafc';
    roundRect(ctx, imgX, imgY, imgSize, imgSize, 12);
    ctx.fill();

    if (img) {
      drawCoverImageTop(ctx, img, imgX, imgY, imgSize, imgSize, 12);
      ctx.strokeStyle = '#e2e8f0';
      ctx.lineWidth = 1;
      roundRect(ctx, imgX, imgY, imgSize, imgSize, 12);
      ctx.stroke();
    } else {
      ctx.strokeStyle = '#cbd5e1';
      ctx.stroke();
      ctx.fillStyle = '#94a3b8';
      ctx.font = `700 14px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.fillText(`#${item.serialNo || idx + 1}`, imgX + imgSize / 2, imgY + imgSize / 2 + 5);
      ctx.textAlign = 'left';
    }

    // Product text (vertically balanced inside row)
    const contentBlockH =
      item.nameLines.length * 22 +
      (item.variantLines.length ? 8 + item.variantLines.length * 18 : 0);
    let textY = rowY + Math.max(28, (item.rowH - contentBlockH) / 2 + 16);
    const textX = imgX + imgSize + 20;

    ctx.fillStyle = '#0f172a';
    ctx.font = `700 16px ${FONT}`;
    item.nameLines.forEach((line) => {
      ctx.fillText(line, textX, textY);
      textY += 22;
    });

    if (item.variantLines.length) {
      textY += 6;
      ctx.fillStyle = '#475569';
      ctx.font = `500 12.5px ${FONT}`;
      item.variantLines.forEach((vLine) => {
        ctx.fillText(vLine, textX, textY);
        textY += 18;
      });
    }

    // Right Qty pill
    const qtyLabel = `×${item.qty || 1}`;
    ctx.font = `800 15px ${FONT}`;
    const qW = Math.max(50, ctx.measureText(qtyLabel).width + 22);
    ctx.fillStyle = '#fef2f2';
    roundRect(ctx, W - PAD - 16 - qW, rowY + (item.rowH - 32) / 2, qW, 32, 8);
    ctx.fill();
    ctx.strokeStyle = '#fecaca';
    ctx.stroke();
    ctx.fillStyle = '#ce112d';
    ctx.textAlign = 'center';
    ctx.fillText(qtyLabel, W - PAD - 16 - qW / 2, rowY + (item.rowH - 32) / 2 + 21);
    ctx.textAlign = 'left';

    y += item.rowH;
  });

  y += 16;

  // ── 4. Delivery & Customer Info ────────────────────────────────────────────
  // Left card: Customer
  ctx.fillStyle = 'rgba(255, 255, 255, 0.84)';
  roundRect(ctx, PAD, y, halfW, deliveryBoxH, 10);
  ctx.fill();
  ctx.strokeStyle = '#e2e8f0';
  ctx.stroke();

  ctx.fillStyle = '#ce112d';
  ctx.font = `700 10.5px ${FONT}`;
  ctx.fillText('CUSTOMER', PAD + 16, y + 22);

  let cy = y + 44;
  ctx.fillStyle = '#0f172a';
  ctx.font = `700 14.5px ${FONT}`;
  ctx.fillText(wrapText(ctx, summary.customerName || 'Guest Customer', halfW - 32, 1)[0], PAD + 16, cy);
  cy += 21;

  ctx.fillStyle = '#334155';
  ctx.font = `600 13px ${FONT}`;
  ctx.fillText(summary.customerPhone || '—', PAD + 16, cy);
  cy += 19;

  if (summary.customerEmail) {
    ctx.fillStyle = '#64748b';
    ctx.font = `500 12px ${FONT}`;
    ctx.fillText(wrapText(ctx, summary.customerEmail, halfW - 32, 1)[0], PAD + 16, cy);
    cy += 19;
  }

  if (summary.isGift) {
    ctx.fillStyle = '#ce112d';
    ctx.font = `700 11.5px ${FONT}`;
    ctx.fillText(`Gift For: ${summary.recipientName || '—'}`, PAD + 16, cy);
    cy += 18;
    ctx.fillStyle = '#475569';
    ctx.font = `500 11.5px ${FONT}`;
    ctx.fillText(`Recipient: ${summary.recipientPhone || '—'}`, PAD + 16, cy);
  }

  // Right card: Delivery Address
  const rx = PAD + halfW + 14;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.84)';
  roundRect(ctx, rx, y, halfW, deliveryBoxH, 10);
  ctx.fill();
  ctx.strokeStyle = '#e2e8f0';
  ctx.stroke();

  ctx.fillStyle = '#ce112d';
  ctx.font = `700 10.5px ${FONT}`;
  ctx.fillText('DELIVERY INFO', rx + 16, y + 22);

  const areaLabel = String(summary.deliveryArea || 'OUTSIDE').toUpperCase();
  ctx.font = `700 10px ${FONT}`;
  const areaW = Math.max(66, ctx.measureText(areaLabel).width + 16);
  ctx.fillStyle = '#fef2f2';
  roundRect(ctx, rx + halfW - 14 - areaW, y + 10, areaW, 19, 4);
  ctx.fill();
  ctx.fillStyle = '#ce112d';
  ctx.textAlign = 'center';
  ctx.fillText(areaLabel, rx + halfW - 14 - areaW / 2, y + 23);
  ctx.textAlign = 'left';

  let dy = y + 44;
  ctx.fillStyle = '#0f172a';
  ctx.font = `500 13px ${FONT}`;
  addressLines.forEach((line) => {
    ctx.fillText(line, rx + 16, dy);
    dy += 20;
  });

  y += deliveryBoxH + 16;

  // ── 5. Clean Payment Summary ───────────────────────────────────────────────
  ctx.fillStyle = 'rgba(248, 250, 252, 0.86)';
  roundRect(ctx, PAD, y, CONTENT_W, totalsH, 10);
  ctx.fill();
  ctx.strokeStyle = '#e2e8f0';
  ctx.stroke();

  const rows = [
    { label: 'Products Subtotal', value: formatTaka(summary.subtotal) },
    {
      label: 'Delivery Charge',
      value: Number(summary.deliveryCharge) === 0 ? 'FREE' : formatTaka(summary.deliveryCharge),
    },
    { label: 'Total Amount', value: formatTaka(summary.total), bold: true },
    {
      label: summary.refunded ? 'Advance (Refunded)' : 'Advance Paid',
      value: formatTaka(summary.advancePaid),
    },
  ];

  let ry = y + 24;
  rows.forEach((r) => {
    ctx.fillStyle = r.bold ? '#0f172a' : '#475569';
    ctx.font = `${r.bold ? 700 : 500} 13px ${FONT}`;
    ctx.fillText(r.label, PAD + 18, ry);
    ctx.textAlign = 'right';
    ctx.fillStyle = r.bold ? '#0f172a' : '#1e293b';
    ctx.fillText(r.value, W - PAD - 18, ry);
    ctx.textAlign = 'left';
    ry += 23;
  });

  // Due on Delivery highlighted bar
  const dueBarY = y + totalsH - 48;
  const dueZero = Number(summary.dueAmount) <= 0;
  ctx.fillStyle = dueZero ? '#059669' : '#ce112d';
  roundRect(ctx, PAD + 10, dueBarY, CONTENT_W - 20, 38, 8);
  ctx.fill();

  ctx.fillStyle = '#ffffff';
  ctx.font = `700 12px ${FONT}`;
  ctx.fillText(
    summary.refunded ? 'HELD ADVANCE' : dueZero ? 'PAID IN FULL' : 'DUE ON DELIVERY',
    PAD + 22,
    dueBarY + 23
  );
  ctx.textAlign = 'right';
  ctx.font = `800 17px ${FONT}`;
  ctx.fillText(formatTaka(summary.dueAmount), W - PAD - 22, dueBarY + 24);
  ctx.textAlign = 'left';

  y += totalsH;

  // ── 6. Optional Note ───────────────────────────────────────────────────────
  if (noteLines.length) {
    y += 12;
    ctx.fillStyle = 'rgba(255, 251, 235, 0.9)';
    roundRect(ctx, PAD, y, CONTENT_W, noteBoxH, 8);
    ctx.fill();
    ctx.strokeStyle = '#fde68a';
    ctx.stroke();

    ctx.fillStyle = '#92400e';
    ctx.font = `600 12px ${FONT}`;
    noteLines.forEach((nl, i) => {
      ctx.fillText(nl, PAD + 14, y + 21 + i * 18);
    });
    y += noteBoxH;
  }

  // ── 7. Thank You Footer ────────────────────────────────────────────────────
  y += 14;
  ctx.textAlign = 'center';
  ctx.fillStyle = '#0f172a';
  ctx.font = `700 14px ${FONT}`;
  ctx.fillText('Thank you for shopping with Big Bazar!', W / 2, y + 18);
  ctx.fillStyle = '#64748b';
  ctx.font = `500 11px ${FONT}`;
  ctx.fillText('We appreciate your trust in us.', W / 2, y + 36);

  const dataUrl = canvas.toDataURL('image/png');
  const filename = `BigBazar-Receipt-${summary.ref || 'Order'}.png`;
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  return { dataUrl, blob, filename };
}

/**
 * Generates and immediately downloads a standard PNG receipt for an order.
 */
export async function downloadOrderReceiptImage(params) {
  const { dataUrl, filename } = await generateOrderReceiptImage(params);
  const link = document.createElement('a');
  link.download = filename;
  link.href = dataUrl;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}
