/**
 * BigBazar Category & Subcategory Taxonomy Configuration.
 * 
 * This file provides:
 * 1. SEED_SUBCATEGORIES — Default subcategory definitions used as fallback
 *    when admin hasn't configured subcategories yet.
 * 2. mergeWithDynamic() — Merges admin-managed subcategories (from site_settings)
 *    with seed data, preferring admin data when available.
 * 3. Helper functions for lookups.
 */

// Top-level categories (fixed, not admin-editable)
export const TOP_CATEGORIES = [
  { id: 'Men', en: 'Men', bn: 'ছেলেদের' },
  { id: 'Women', en: 'Women', bn: 'মেয়েদের' },
  { id: 'Kids (Boys)', en: 'Kids (Boys)', bn: 'বাচ্চাদের (ছেলে)' },
  { id: 'Kids (Girls)', en: 'Kids (Girls)', bn: 'বাচ্চাদের (মেয়ে)' },
];

// Seed subcategory data — empty by default so only admin-created subcategories are used.
export const SEED_SUBCATEGORIES = {
  'Women': [],
  'Men': [],
  'Kids (Boys)': [],
  'Kids (Girls)': [],
};

/**
 * Optional static files at /img/subcats/*.jpg (legacy Cloudflare-era assets).
 * Used only when image_url is empty or known-lost upload ids 404.
 */
export const SUBCAT_STATIC_IMAGES = {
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

/** Prefer admin image_url (DB-backed /api/img/up-*). Static only if missing. */
export function resolveSubcategoryImage(sub) {
  if (!sub) return '';
  const staticUrl = SUBCAT_STATIC_IMAGES[sub.id];
  const url = typeof sub.image_url === 'string' ? sub.image_url.trim() : '';
  if (url && !url.startsWith('data:')) return url;
  return staticUrl || '';
}

/** Static fallback only (for img onError when a live upload URL 404s). */
export function subcategoryImageFallback(sub) {
  if (!sub) return '';
  return SUBCAT_STATIC_IMAGES[sub.id] || '';
}

/**
 * Merge admin-managed subcategories with seed defaults.
 * Admin data takes precedence when it exists for a category.
 * @param {object|null} dynamicData — from site_settings key "subcategories"
 * @returns {object} — merged subcategory map keyed by category
 */
export function mergeWithDynamic(dynamicData) {
  if (!dynamicData || typeof dynamicData !== 'object') return { ...SEED_SUBCATEGORIES };
  const result = { ...SEED_SUBCATEGORIES };
  for (const cat of Object.keys(result)) {
    if (Array.isArray(dynamicData[cat]) && dynamicData[cat].length > 0) {
      result[cat] = [...dynamicData[cat]].sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
    }
  }
  // Also include any categories in dynamic data that aren't in seed
  for (const cat of Object.keys(dynamicData)) {
    if (!result[cat] && Array.isArray(dynamicData[cat])) {
      result[cat] = [...dynamicData[cat]].sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
    }
  }
  return result;
}

/**
 * Get subcategories for a specific category from the merged data.
 * @param {string} categoryKey — e.g. "Women", "Men"
 * @param {object|null} dynamicData — from site_settings
 * @returns {Array} — array of subcategory objects
 */
export function getSubcategoriesForCategory(categoryKey, dynamicData, { includeHidden = false } = {}) {
  const merged = mergeWithDynamic(dynamicData);
  if (!categoryKey || !merged[categoryKey]) return [];
  const list = merged[categoryKey];
  return includeHidden ? list : list.filter((s) => !s?.hidden);
}

/**
 * Get a flat list of all subcategories across all categories (for "All" view).
 * Deduplicates by category+id so Kids Boys/Girls can share an id but both show.
 * @param {object|null} dynamicData — from site_settings
 * @param {number} maxItems — max items to return
 * @returns {Array} — array of { ...subcategory, _category }
 */
export function getAllSubcategories(dynamicData, maxItems = 0, { includeHidden = false } = {}) {
  const merged = mergeWithDynamic(dynamicData);
  const seen = new Set();
  const result = [];
  for (const cat of Object.keys(merged)) {
    for (const sub of merged[cat]) {
      if (!includeHidden && sub?.hidden) continue;
      const key = `${cat}::${sub.id}`;
      if (!seen.has(key)) {
        seen.add(key);
        result.push({ ...sub, _category: cat });
      }
      if (maxItems > 0 && result.length >= maxItems) return result;
    }
  }
  return result;
}

/**
 * Normalize a subcategory identifier/name for fuzzy matching between
 * admin subcategory IDs (e.g. "Three-Piece") and product subcategory values.
 */
export function normalizeSubKey(val) {
  return String(val || '')
    .toLowerCase()
    .replace(/[^a-z0-9\u0980-\u09ff]+/g, ' ')
    .trim();
}

/**
 * Build a normalized lookup map from /api/products/subcategory-counts rows.
 */
export function buildSubMetaMap(rows) {
  const map = {};
  if (!Array.isArray(rows)) return map;
  for (const item of rows) {
    if (!item?.subcategory) continue;
    const entry = {
      count: item.count || 0,
      latest_at: item.latest_at || item.latest_product?.created_at || null,
      latest_product: item.latest_product || null,
    };
    const rawKey = item.subcategory;
    map[rawKey] = entry;
    if (rawKey.includes('::')) {
      const [catPart, subPart] = rawKey.split('::');
      const normCatSub = `${catPart}::${normalizeSubKey(subPart)}`;
      if (!map[normCatSub]) map[normCatSub] = entry;
    } else {
      const norm = normalizeSubKey(rawKey);
      if (norm && !map[norm]) map[norm] = entry;
    }
  }
  return map;
}

/**
 * Resolve metadata ({ count, latest_at, latest_product }) for a subcategory object
 * from a lookup map built from /api/products/subcategory-counts.
 * Prefers category-scoped match (`cat::sub`) before falling back to global `sub`.
 */
export function getSubcategoryMeta(sub, metaMap, categoryKey = '') {
  if (!sub || !metaMap) return null;
  const cat = categoryKey || sub._category || '';
  const rawNames = [sub.id, sub.name_en, sub.en].filter(Boolean);
  const normNames = rawNames.map(normalizeSubKey).filter(Boolean);
  const candidates = [];
  if (cat && cat !== 'All') {
    for (const n of rawNames) candidates.push(`${cat}::${n}`);
    for (const n of normNames) candidates.push(`${cat}::${n}`);
  }
  for (const n of rawNames) candidates.push(n);
  for (const n of normNames) candidates.push(n);
  for (const key of candidates) {
    if (metaMap[key]) return metaMap[key];
  }
  return null;
}

/**
 * Automatically order subcategories by most recent product upload (`latest_at` desc),
 * falling back to product count desc and then `sort_order` asc.
 */
export function sortSubcategoriesAuto(subs, metaMap) {
  if (!Array.isArray(subs)) return [];
  if (!metaMap || Object.keys(metaMap).length === 0) return subs;
  return [...subs].sort((a, b) => {
    const ma = getSubcategoryMeta(a, metaMap);
    const mb = getSubcategoryMeta(b, metaMap);
    const ta = ma?.latest_at ? new Date(ma.latest_at).getTime() : 0;
    const tb = mb?.latest_at ? new Date(mb.latest_at).getTime() : 0;
    if (tb !== ta) return tb - ta;
    const ca = Number(ma?.count) || 0;
    const cb = Number(mb?.count) || 0;
    if (cb !== ca) return cb - ca;
    return (a.sort_order || 0) - (b.sort_order || 0);
  });
}

/**
 * Check if a subcategory ID is valid for a given category.
 */
export function isValidSubcategory(categoryKey, subcategoryId, dynamicData) {
  const subs = getSubcategoriesForCategory(categoryKey, dynamicData);
  return subs.some(s => s.id === subcategoryId);
}

// Legacy compatibility — old TAXONOMY export shape
export const TAXONOMY = (() => {
  const t = {};
  for (const cat of TOP_CATEGORIES) {
    t[cat.id] = {
      id: cat.id,
      en: cat.en,
      bn: cat.bn,
      subcategories: (SEED_SUBCATEGORIES[cat.id] || []).map(s => ({
        id: s.id,
        en: s.name_en,
        bn: s.name_bn,
      })),
    };
  }
  return t;
})();

export const CATEGORIES_LIST = Object.values(TAXONOMY);
