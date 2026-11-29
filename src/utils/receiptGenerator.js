/**
 * Standard Order Receipt Image Generator (HTML5 Canvas -> PNG)
 * Produces a crisp, high-DPI cash memo / order receipt image with product photos,
 * customer/delivery info, and payment breakdown suitable for WhatsApp & printing.
 */

function loadSafeImage(url, timeoutMs = 6000) {
  if (!url) return Promise.resolve(null);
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

    // Fetch as blob to avoid CORS cache-tainting from regular <img> tags
    fetch(url, { mode: 'cors' })
      .then((res) => (res.ok ? res.blob() : null))
      .then((blob) => {
        if (!blob) return finish(null);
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
      // Handle single very long word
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

function drawCoverImage(ctx, img, x, y, w, h, r = 8) {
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
    offsetY = y - (drawH - h) / 2;
  }
  ctx.drawImage(img, offsetX, offsetY, drawW, drawH);
  ctx.restore();
}

function formatTaka(amount) {
  const num = Math.round(Number(amount) || 0);
  return `Tk${num.toLocaleString('en-US')}`;
}

/**
 * Generates a standard PNG receipt on an HTML5 Canvas.
 * Returns { dataUrl, blob, filename } so callers can preview, share, or download.
 *
 * @param {Object} params
 * @param {Object} params.order - Raw order object
 * @param {Array} params.items - Array of { name, color, size, sku, qty, serialNo, imageUrl }
 * @param {Object} params.summary - { ref, dateStr, trackCode, status, customerName, customerPhone, customerEmail, isGift, recipientName, recipientPhone, deliveryArea, upazila, address, paymentLabel, paymentValue, subtotal, deliveryCharge, total, advancePaid, dueAmount, refunded, note }
 */
export async function generateOrderReceiptImage({ order, items = [], summary = {} }) {
  const scale = 2; // 2x Retina sharpness
  const W = 820;
  const PAD = 36;
  const CONTENT_W = W - PAD * 2;
  const FONT = '"Inter", "Segoe UI", "Noto Sans Bengali", Arial, sans-serif';

  // Load all item thumbnails concurrently
  const loadedImages = await Promise.all(items.map((item) => loadSafeImage(item.imageUrl)));

  // Pre-measure dynamic text blocks on a scratch canvas
  const measureCanvas = document.createElement('canvas');
  const mCtx = measureCanvas.getContext('2d');

  mCtx.font = `500 13px ${FONT}`;
  const addressLines = wrapText(
    mCtx,
    [summary.upazila, summary.address].filter(Boolean).join(', ') || '—',
    CONTENT_W / 2 - 28,
    4
  );
  const custInfoLines = 2 + (summary.customerEmail ? 1 : 0) + (summary.isGift ? 2 : 0);
  const customerBoxH = Math.max(118, 44 + Math.max(custInfoLines, addressLines.length + 1) * 20 + 18);

  const itemLayouts = items.map((item) => {
    mCtx.font = `700 14px ${FONT}`;
    const nameLines = wrapText(mCtx, item.name || 'Product', CONTENT_W - 150, 2);
    const rowH = Math.max(114, 28 + nameLines.length * 19 + 30);
    return { ...item, nameLines, rowH };
  });
  const itemsTotalH = itemLayouts.reduce((sum, it) => sum + it.rowH, 0);

  mCtx.font = `400 12.5px ${FONT}`;
  const noteLines = summary.note ? wrapText(mCtx, `Note: ${summary.note}`, CONTENT_W - 32, 3) : [];
  const noteBoxH = noteLines.length ? 22 + noteLines.length * 18 + 14 : 0;

  const headerH = 112;
  const metaH = 66;
  const itemsHeaderH = 38;
  const totalsH = 178;
  const footerH = 74;

  const totalH =
    10 + // top accent
    headerH +
    14 +
    metaH +
    18 +
    customerBoxH +
    20 +
    itemsHeaderH +
    itemsTotalH +
    20 +
    totalsH +
    (noteBoxH ? 14 + noteBoxH : 0) +
    18 +
    footerH;

  const canvas = document.createElement('canvas');
  canvas.width = W * scale;
  canvas.height = totalH * scale;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);

  // Background
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, totalH);

  // Top crimson bar
  ctx.fillStyle = '#ce112d';
  ctx.fillRect(0, 0, W, 8);

  let y = 24;

  // ── 1. Brand Header ───────────────────────────────────────────────────────
  // Brand Logo Pill
  ctx.fillStyle = '#ce112d';
  roundRect(ctx, PAD, y, 48, 48, 10);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.font = `800 22px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('BB', PAD + 24, y + 25);

  // Store Title & Info
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#0f172a';
  ctx.font = `800 24px ${FONT}`;
  ctx.fillText('BIG BAZAR', PAD + 62, y + 22);

  // Baraiyarhat badge
  const titleW = ctx.measureText('BIG BAZAR').width;
  ctx.fillStyle = '#fef2f2';
  roundRect(ctx, PAD + 62 + titleW + 10, y + 5, 102, 20, 4);
  ctx.fill();
  ctx.strokeStyle = '#fecaca';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = '#ce112d';
  ctx.font = `700 10px ${FONT}`;
  ctx.fillText('BARAIYARHAT', PAD + 62 + titleW + 19, y + 18);

  ctx.fillStyle = '#475569';
  ctx.font = `500 12px ${FONT}`;
  ctx.fillText('Jomidar Plaza (2nd Floor), Baraiyarhat, Mirsarai, Chattogram', PAD + 62, y + 42);
  ctx.fillStyle = '#64748b';
  ctx.font = `500 11.5px ${FONT}`;
  ctx.fillText('Helpline: 01857045449  |  Web: onlinebigbazar.com', PAD + 62, y + 60);

  // Right side: ORDER RECEIPT + Status Badge
  ctx.textAlign = 'right';
  ctx.fillStyle = '#0f172a';
  ctx.font = `800 16px ${FONT}`;
  ctx.fillText('ORDER RECEIPT', W - PAD, y + 18);

  const statusText = String(summary.status || order?.status || 'Confirmed').toUpperCase();
  const isConfirmedLike = ['CONFIRMED', 'SHIPPED', 'DELIVERED'].includes(statusText);
  const badgeBg = isConfirmedLike ? '#ecfdf5' : '#fef3c7';
  const badgeBorder = isConfirmedLike ? '#6ee7b7' : '#fcd34d';
  const badgeFg = isConfirmedLike ? '#047857' : '#b45309';

  ctx.font = `700 11px ${FONT}`;
  const badgeW = Math.max(92, ctx.measureText(statusText).width + 24);
  ctx.fillStyle = badgeBg;
  roundRect(ctx, W - PAD - badgeW, y + 28, badgeW, 24, 6);
  ctx.fill();
  ctx.strokeStyle = badgeBorder;
  ctx.stroke();
  ctx.fillStyle = badgeFg;
  ctx.textAlign = 'center';
  ctx.fillText(statusText, W - PAD - badgeW / 2, y + 44);

  ctx.textAlign = 'left';
  y += headerH - 10;

  // Divider
  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(PAD, y);
  ctx.lineTo(W - PAD, y);
  ctx.stroke();
  y += 14;

  // ── 2. Order Meta Strip ───────────────────────────────────────────────────
  ctx.fillStyle = '#f8fafc';
  roundRect(ctx, PAD, y, CONTENT_W, metaH, 10);
  ctx.fill();
  ctx.strokeStyle = '#e2e8f0';
  ctx.stroke();

  const metaCols = [
    { label: 'ORDER ID', value: `#${summary.ref || '—'}` },
    { label: 'TRACK CODE', value: summary.trackCode || '—' },
    { label: 'ORDER DATE', value: summary.dateStr || '—' },
    { label: 'PAYMENT METHOD', value: summary.paymentValue || 'COD' },
  ];
  const colW = CONTENT_W / 4;
  metaCols.forEach((col, i) => {
    const cx = PAD + 16 + i * colW;
    ctx.fillStyle = '#64748b';
    ctx.font = `700 10px ${FONT}`;
    ctx.fillText(col.label, cx, y + 23);

    ctx.fillStyle = i === 0 ? '#ce112d' : '#0f172a';
    ctx.font = `700 13px ${FONT}`;
    const val = wrapText(ctx, col.value, colW - 22, 1)[0];
    ctx.fillText(val, cx, y + 45);
  });

  y += metaH + 18;

  // ── 3. Customer & Delivery Details ────────────────────────────────────────
  const halfW = (CONTENT_W - 16) / 2;

  // Left card: Customer
  ctx.fillStyle = '#ffffff';
  roundRect(ctx, PAD, y, halfW, customerBoxH, 10);
  ctx.fill();
  ctx.strokeStyle = '#e2e8f0';
  ctx.stroke();

  ctx.fillStyle = '#64748b';
  ctx.font = `700 10px ${FONT}`;
  ctx.fillText('CUSTOMER INFORMATION', PAD + 16, y + 22);

  let cy = y + 44;
  ctx.fillStyle = '#0f172a';
  ctx.font = `700 14px ${FONT}`;
  ctx.fillText(wrapText(ctx, summary.customerName || 'Guest Customer', halfW - 32, 1)[0], PAD + 16, cy);
  cy += 21;

  ctx.fillStyle = '#334155';
  ctx.font = `600 13px ${FONT}`;
  ctx.fillText(`Phone: ${summary.customerPhone || '—'}`, PAD + 16, cy);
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
    ctx.fillText(`Recipient Phone: ${summary.recipientPhone || '—'}`, PAD + 16, cy);
  }

  // Right card: Delivery
  const rx = PAD + halfW + 16;
  ctx.fillStyle = '#ffffff';
  roundRect(ctx, rx, y, halfW, customerBoxH, 10);
  ctx.fill();
  ctx.strokeStyle = '#e2e8f0';
  ctx.stroke();

  ctx.fillStyle = '#64748b';
  ctx.font = `700 10px ${FONT}`;
  ctx.fillText('DELIVERY ADDRESS', rx + 16, y + 22);

  // Delivery area badge
  const areaLabel = String(summary.deliveryArea || 'OUTSIDE').toUpperCase();
  ctx.font = `700 10px ${FONT}`;
  const areaW = Math.max(66, ctx.measureText(areaLabel).width + 16);
  ctx.fillStyle = '#f1f5f9';
  roundRect(ctx, rx + halfW - 14 - areaW, y + 10, areaW, 19, 4);
  ctx.fill();
  ctx.fillStyle = '#334155';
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

  y += customerBoxH + 20;

  // ── 4. Ordered Items List ─────────────────────────────────────────────────
  ctx.fillStyle = '#0f172a';
  roundRect(ctx, PAD, y, CONTENT_W, itemsHeaderH, 8);
  ctx.fill();

  ctx.fillStyle = '#ffffff';
  ctx.font = `700 11px ${FONT}`;
  ctx.fillText(`ORDERED ITEMS (${items.length})`, PAD + 16, y + 23);
  ctx.textAlign = 'right';
  ctx.fillText('QTY & VARIANT', W - PAD - 16, y + 23);
  ctx.textAlign = 'left';

  y += itemsHeaderH;

  itemLayouts.forEach((item, idx) => {
    const rowY = y;
    const isEven = idx % 2 === 1;
    ctx.fillStyle = isEven ? '#f8fafc' : '#ffffff';
    ctx.fillRect(PAD, rowY, CONTENT_W, item.rowH);
    ctx.strokeStyle = '#e2e8f0';
    ctx.strokeRect(PAD, rowY, CONTENT_W, item.rowH);

    // Product thumbnail (enlarged for crisp mobile & WhatsApp readability)
    const imgSize = 92;
    const imgX = PAD + 14;
    const imgY = rowY + (item.rowH - imgSize) / 2;
    const img = loadedImages[idx];

    if (img) {
      drawCoverImage(ctx, img, imgX, imgY, imgSize, imgSize, 10);
      ctx.strokeStyle = '#e2e8f0';
      ctx.lineWidth = 1;
      roundRect(ctx, imgX, imgY, imgSize, imgSize, 10);
      ctx.stroke();
    } else {
      ctx.fillStyle = '#f1f5f9';
      roundRect(ctx, imgX, imgY, imgSize, imgSize, 10);
      ctx.fill();
      ctx.strokeStyle = '#cbd5e1';
      ctx.stroke();
      ctx.fillStyle = '#94a3b8';
      ctx.font = `700 13px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.fillText(`#${item.serialNo || idx + 1}`, imgX + imgSize / 2, imgY + imgSize / 2 + 4);
      ctx.textAlign = 'left';
    }

    // Product name
    let textY = rowY + 30;
    const textX = imgX + imgSize + 18;
    ctx.fillStyle = '#0f172a';
    ctx.font = `700 14px ${FONT}`;
    item.nameLines.forEach((line) => {
      ctx.fillText(line, textX, textY);
      textY += 19;
    });

    // Variant details
    const variantParts = [];
    if (item.color) variantParts.push(`Color: ${item.color}`);
    if (item.size) variantParts.push(`Size: ${item.size}`);
    if (item.sku) variantParts.push(`SKU: ${item.sku}`);
    if (item.serialNo) variantParts.push(`#${item.serialNo}`);
    ctx.fillStyle = '#475569';
    ctx.font = `500 12px ${FONT}`;
    ctx.fillText(variantParts.join('   •   ') || 'Standard Variant', textX, textY + 4);

    // Right Qty pill
    const qtyLabel = `×${item.qty || 1}`;
    ctx.font = `800 14px ${FONT}`;
    const qW = Math.max(46, ctx.measureText(qtyLabel).width + 20);
    ctx.fillStyle = '#fef2f2';
    roundRect(ctx, W - PAD - 16 - qW, rowY + (item.rowH - 30) / 2, qW, 30, 6);
    ctx.fill();
    ctx.strokeStyle = '#fecaca';
    ctx.stroke();
    ctx.fillStyle = '#ce112d';
    ctx.textAlign = 'center';
    ctx.fillText(qtyLabel, W - PAD - 16 - qW / 2, rowY + (item.rowH - 30) / 2 + 20);
    ctx.textAlign = 'left';

    y += item.rowH;
  });

  y += 20;

  // ── 5. Payment & Financial Summary ────────────────────────────────────────
  const summaryW = 360;
  const summaryX = W - PAD - summaryW;

  ctx.fillStyle = '#f8fafc';
  roundRect(ctx, summaryX, y, summaryW, totalsH, 10);
  ctx.fill();
  ctx.strokeStyle = '#e2e8f0';
  ctx.stroke();

  // Left-side QR / Verification Stamp box
  const stampW = CONTENT_W - summaryW - 18;
  ctx.fillStyle = '#ffffff';
  roundRect(ctx, PAD, y, stampW, totalsH, 10);
  ctx.fill();
  ctx.strokeStyle = '#e2e8f0';
  ctx.stroke();

  ctx.fillStyle = '#0f172a';
  ctx.font = `700 12px ${FONT}`;
  ctx.fillText('VERIFICATION & POLICY', PAD + 16, y + 26);

  ctx.fillStyle = '#475569';
  ctx.font = `500 11.5px ${FONT}`;
  const policyLines = [
    '• 100% Fixed Price & Quality Checked',
    '• Inspect parcel before payment (COD)',
    '• 7-Day easy size/product exchange',
    '• Helpline: 01857045449 (9 AM – 10 PM)',
  ];
  policyLines.forEach((pLine, i) => {
    ctx.fillText(pLine, PAD + 16, y + 54 + i * 22);
  });

  ctx.fillStyle = isConfirmedLike ? '#059669' : '#64748b';
  ctx.font = `700 11px ${FONT}`;
  ctx.fillText(
    isConfirmedLike ? '✓ OFFICIAL CONFIRMED ORDER RECEIPT' : '• ORDER RECEIPT SUMMARY',
    PAD + 16,
    y + totalsH - 18
  );

  // Right-side breakdown rows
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

  let ry = y + 26;
  rows.forEach((r) => {
    ctx.fillStyle = r.bold ? '#0f172a' : '#475569';
    ctx.font = `${r.bold ? 700 : 500} 13px ${FONT}`;
    ctx.fillText(r.label, summaryX + 18, ry);
    ctx.textAlign = 'right';
    ctx.fillStyle = r.bold ? '#0f172a' : '#1e293b';
    ctx.fillText(r.value, summaryX + summaryW - 18, ry);
    ctx.textAlign = 'left';
    ry += 24;
  });

  // Due on Delivery highlighted footer inside summary box
  const dueBarY = y + totalsH - 50;
  const dueZero = Number(summary.dueAmount) <= 0;
  ctx.fillStyle = dueZero ? '#059669' : '#ce112d';
  roundRect(ctx, summaryX + 10, dueBarY, summaryW - 20, 40, 8);
  ctx.fill();

  ctx.fillStyle = '#ffffff';
  ctx.font = `700 12px ${FONT}`;
  ctx.fillText(
    summary.refunded ? 'HELD ADVANCE' : dueZero ? 'PAID IN FULL' : 'DUE ON DELIVERY',
    summaryX + 22,
    dueBarY + 25
  );
  ctx.textAlign = 'right';
  ctx.font = `800 17px ${FONT}`;
  ctx.fillText(formatTaka(summary.dueAmount), summaryX + summaryW - 22, dueBarY + 26);
  ctx.textAlign = 'left';

  y += totalsH;

  // ── 6. Optional Note ──────────────────────────────────────────────────────
  if (noteLines.length) {
    y += 14;
    ctx.fillStyle = '#fffbeb';
    roundRect(ctx, PAD, y, CONTENT_W, noteBoxH, 8);
    ctx.fill();
    ctx.strokeStyle = '#fde68a';
    ctx.stroke();

    ctx.fillStyle = '#92400e';
    ctx.font = `600 12px ${FONT}`;
    noteLines.forEach((nl, i) => {
      ctx.fillText(nl, PAD + 14, y + 22 + i * 18);
    });
    y += noteBoxH;
  }

  // ── 7. Bottom Footer ──────────────────────────────────────────────────────
  y += 18;
  ctx.strokeStyle = '#e2e8f0';
  ctx.beginPath();
  ctx.moveTo(PAD, y);
  ctx.lineTo(W - PAD, y);
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.fillStyle = '#0f172a';
  ctx.font = `700 13px ${FONT}`;
  ctx.fillText('Thank you for shopping with Big Bazar Baraiyarhat!', W / 2, y + 26);
  ctx.fillStyle = '#64748b';
  ctx.font = `500 11.5px ${FONT}`;
  ctx.fillText('Track your order anytime at onlinebigbazar.com/track-order', W / 2, y + 46);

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
