import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Search, ShoppingBag, Truck, CreditCard, CheckCircle, X, ChevronLeft, ChevronRight } from 'lucide-react';
import { useNavigate, Link } from 'react-router-dom';
import HeroSlider from '../components/sliders/HeroSlider';
import HomeReviews from '../components/HomeReviews';
import { ProductCard, ProductSkeleton } from '../components/ProductCard';
import ProductModal from '../components/modals/ProductModal';
import TickerAnnouncement from '../components/TickerAnnouncement';
import { bigBazarApi, API_URL } from '../api/client';
import { calculatePrice } from '../utils/pricing';
import { getOptimizedUrl, mediaSizes } from '../utils/media';
import { useLanguage } from '../contexts/LanguageContext';
import { extractInstagramId } from '../utils/instagram';
import {
  getSubcategoriesForCategory,
  getAllSubcategories,
  resolveSubcategoryImage,
  normalizeSubKey,
  getSubcategoryMeta,
  sortSubcategoriesAuto,
  buildSubMetaMap,
} from '../data/categories';
import { useDebounce } from '../hooks/useDebounce';
import { sanitizeInput } from '../utils/security';
import Reveal from '../components/Reveal';

const PAGE_SIZE = 12;

function homeBannerHref(banner) {
  const link = String(banner?.link || '').trim();
  if (link) return link;
  const category = String(banner?.category_filter || '').trim();
  if (!category || category.toLowerCase() === 'all' || category.toLowerCase() === 'wedding') {
    return '/products';
  }
  return `/products?category=${encodeURIComponent(category)}`;
}

function HomeBannerLink({ banner, children }) {
  const href = homeBannerHref(banner);
  const className = 'block relative w-full aspect-[16/6] sm:aspect-[16/5] md:aspect-[16/4] rounded-2xl md:rounded-3xl overflow-hidden group shadow-xl hover:shadow-2xl transition-all duration-500';
  if (!href) return <div className={className}>{children}</div>;
  if (href.startsWith('/') && !href.startsWith('//')) {
    return <Link to={href} className={`${className} cursor-pointer`}>{children}</Link>;
  }
  return <a href={href} className={`${className} cursor-pointer`}>{children}</a>;
}

const formatTitleCase = (str) => {
  if (!str || typeof str !== 'string') return '';
  // If string contains mostly uppercase ASCII characters, convert to clean Title Case
  if (/^[A-Z0-9\s,&'-]+$/.test(str) && /[A-Z]/.test(str)) {
    return str.toLowerCase().replace(/\b\w/g, char => char.toUpperCase());
  }
  return str;
};

const Home = ({ selectedCategory, setSelectedCategory, searchQuery, onSearchChange }) => {
  const { t, language } = useLanguage();
  const navigate = useNavigate();
  const debouncedSearchQuery = useDebounce(searchQuery, 300);
  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [page, setPage] = useState(0);
  const [hasMore, setHasMore] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [retryToken, setRetryToken] = useState(0);
  const [selectedProduct, setSelectedProduct] = useState(null);
  const [subcategoriesData, setSubcategoriesData] = useState(null);
  const sentinelRef = useRef(null);
  const loadingRef = useRef(false);
  const autoRetriedRef = useRef(false);
  const subcatScrollRef = useRef(null);
  const [siteSettings, setSiteSettings] = useState(() => {
    try {
      const cached = localStorage.getItem('bb_site_settings_cache');
      if (cached) {
        const parsed = JSON.parse(cached);
        if (parsed?.main_slides?.length > 0) return parsed;
      }
    } catch (e) {}
    return {
      main_slides: [],
      announcement: '',
      category_visibility: { show_new: true, show_sale: true, show_exclusive: true }
    };
  });
  const [settingsLoading, setSettingsLoading] = useState(!siteSettings.main_slides?.length);

  const [subCounts, setSubCounts] = useState({});
  const [subMetaRaw, setSubMetaRaw] = useState({});
  const [hoveredSubKey, setHoveredSubKey] = useState(null);

  // Fetch subcategory counts + latest product per subcategory
  useEffect(() => {
    bigBazarApi.from('subcategory-counts').select('*').then(({ data }) => {
      if (Array.isArray(data)) {
        const countsMap = {};
        data.forEach(item => {
          if (item.subcategory) countsMap[item.subcategory] = item.count;
        });
        setSubCounts(countsMap);
        setSubMetaRaw(buildSubMetaMap(data));
      }
    });
  }, []);

  // Merge loaded products so newly uploaded products immediately reflect in ordering & hover preview
  const subMetaMap = useMemo(() => {
    const merged = { ...subMetaRaw };
    if (Array.isArray(products)) {
      for (const p of products) {
        const sub = String(p?.subcategory || '').trim();
        const cat = String(p?.category || '').trim();
        if (!sub) continue;
        const pTime = p.created_at ? new Date(p.created_at).getTime() : 0;
        const norm = normalizeSubKey(sub);
        const scopedKey = cat ? `${cat}::${sub}` : '';
        const scopedNormKey = cat && norm ? `${cat}::${norm}` : '';
        const existing = (scopedKey && merged[scopedKey]) || (scopedNormKey && merged[scopedNormKey]) || merged[sub] || merged[norm];
        const existingTime = existing?.latest_at ? new Date(existing.latest_at).getTime() : 0;
        if (!existing || pTime >= existingTime) {
          const img = p.image_url || (Array.isArray(p.images) ? (typeof p.images[0] === 'string' ? p.images[0] : p.images[0]?.url) : '') || '';
          const entry = {
            count: existing?.count || 1,
            latest_at: p.created_at || existing?.latest_at || null,
            latest_product: {
              id: p.id,
              name: p.name || '',
              price: Number(p.price) || 0,
              image_url: img,
              created_at: p.created_at || null,
            },
          };
          merged[sub] = entry;
          if (norm) merged[norm] = entry;
          if (scopedKey) merged[scopedKey] = entry;
          if (scopedNormKey) merged[scopedNormKey] = entry;
        }
      }
    }
    return merged;
  }, [subMetaRaw, products]);

  // Compute active subcategories and auto-order by latest uploaded product (show ALL, no cap)
  const rawSubcategories = selectedCategory && selectedCategory !== 'All'
    ? getSubcategoriesForCategory(selectedCategory, subcategoriesData)
    : getAllSubcategories(subcategoriesData, 0);

  const activeSubcategories = useMemo(
    () => sortSubcategoriesAuto(rawSubcategories, subMetaMap),
    [rawSubcategories, subMetaMap]
  );

  // Fetch settings & cache locally
  useEffect(() => {
    const fetchSettings = async () => {
      try {
        const { data } = await bigBazarApi.from('site_settings').select('*');
        let newSettings = null;
        if (data && typeof data === 'object' && !Array.isArray(data)) {
          newSettings = {
            ...data,
            main_slides: Array.isArray(data.main_slides) ? data.main_slides : [],
          };
          if (data.subcategories && typeof data.subcategories === 'object') {
            setSubcategoriesData(data.subcategories);
          }
        } else if (data && Array.isArray(data)) {
          const settingsMap = {};
          data.forEach(item => { settingsMap[item.key] = item.value; });
          newSettings = settingsMap;
          if (settingsMap.subcategories && typeof settingsMap.subcategories === 'object') {
            setSubcategoriesData(settingsMap.subcategories);
          }
        }
        if (newSettings) {
          setSiteSettings(prev => ({ ...prev, ...newSettings }));
          try {
            localStorage.setItem('bb_site_settings_cache', JSON.stringify(newSettings));
          } catch (e) {}
        }
      } catch (err) {
        console.error('Settings fetch failed', err);
      } finally {
        setSettingsLoading(false);
      }
    };
    fetchSettings();
  }, []);

  // Reset page + clear list when filters change (prevents append race)
  useEffect(() => {
    setPage(0);
    setProducts([]);
    setLoadError(false);
    autoRetriedRef.current = false;
  }, [selectedCategory, debouncedSearchQuery]);

  // Fetch products with pagination & filtering
  useEffect(() => {
    let cancelled = false;
    let retryTimer = null;
    const fetchProducts = async () => {
      loadingRef.current = true;
      if (page === 0) setLoading(true);
      else setLoadingMore(true);

      const start = page * PAGE_SIZE;
      const end = start + PAGE_SIZE - 1;

      let query = bigBazarApi
        .from('products')
        .select('*', { count: 'exact' })
        .eq('status', 'published')
        .order('created_at', { ascending: false })
        .range(start, end);

      const cleanSearch = sanitizeInput(debouncedSearchQuery);
      // When the shopper is typing a search, search the whole catalog.
      // Category AND search previously returned empty (e.g. Women + "shirt" / "শার্ট").
      if (!cleanSearch && selectedCategory && selectedCategory !== 'All') {
        if (selectedCategory === 'New') {
          query = query.eq('is_new', true);
        } else if (selectedCategory === 'Sale') {
          query = query.eq('is_sale', true);
        } else if (selectedCategory === 'Premium') {
          query = query.eq('is_exclusive', true);
        } else {
          const catMap = {
            'Men': ['Men', 'ছেলেদের'],
            'Women': ['Women', 'মেয়েদের'],
            'Kids (Boys)': ['Kids (Boys)', 'বাচ্চাদের (ছেলে)'],
            'Kids (Girls)': ['Kids (Girls)', 'বাচ্চাদের (মেয়ে)'],
            'Kids': ['Kids (Boys)', 'Kids (Girls)', 'বাচ্চাদের (ছেলে)', 'বাচ্চাদের (মেয়ে)'],
          };
          const searchCats = catMap[selectedCategory] || [selectedCategory];
          query = query.in('category', searchCats);
        }
      }

      if (cleanSearch) {
        query = query.or(`name.ilike.%${cleanSearch}%,description.ilike.%${cleanSearch}%`);
      }

      const { data, count, error } = await query;

      if (cancelled) return;
      if (data) {
        setLoadError(false);
        if (page === 0) setProducts(data);
        else setProducts(prev => [...prev, ...data]);
        setHasMore(count > (page + 1) * PAGE_SIZE);
      } else if (page === 0 && error && !autoRetriedRef.current) {
        // First load failed (network / cold start / 5xx) — auto-retry once after a
        // short delay, keeping the skeleton visible. Never show a silent empty grid.
        autoRetriedRef.current = true;
        retryTimer = setTimeout(() => setRetryToken((t) => t + 1), 1200);
        return;
      } else if (page === 0 && error) {
        // Retry also failed — show an explicit retry UI instead of "no products".
        setLoadError(true);
        setHasMore(false);
      } else {
        setHasMore(false);
      }
      setLoading(false);
      setLoadingMore(false);
      loadingRef.current = false;
    };

    fetchProducts();
    return () => { cancelled = true; if (retryTimer) clearTimeout(retryTimer); };
  }, [page, selectedCategory, debouncedSearchQuery, retryToken]);

  const retryLoad = useCallback(() => {
    setLoadError(false);
    setLoading(true);
    setRetryToken((t) => t + 1);
  }, []);

  const loadMore = useCallback(() => {
    if (!hasMore || loadingRef.current || loading || loadingMore) return;
    loadingRef.current = true;
    setPage((prev) => prev + 1);
  }, [hasMore, loading, loadingMore]);

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !hasMore) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) loadMore();
      },
      { root: null, rootMargin: '280px', threshold: 0 }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, loadMore, products.length]);

  return (
    <div className="min-h-screen bg-white pb-16">
      {/* Hero — inset rounded frame (mobile-first broader banner) */}
      {!settingsLoading && siteSettings.main_slides?.length > 0 && (
        <section className="w-full relative pt-3 sm:pt-4 md:pt-6">
          <div className="w-full max-w-[1920px] 2xl:max-w-[2560px] mx-auto px-3 sm:px-5 md:px-8 lg:px-12">
            <div className="relative w-full overflow-hidden rounded-[1.35rem] sm:rounded-[1.75rem] md:rounded-[2.25rem] bg-zinc-100 shadow-[0_8px_30px_rgba(0,0,0,0.06)] ring-1 ring-black/[0.04]">
              <HeroSlider
                slides={siteSettings.main_slides}
                aspectMode={siteSettings.slider_aspect || 'auto'}
              />
            </div>
          </div>
          {siteSettings.ticker_announcement?.position === 'bottom_slider' && (
            <div className="mt-3 sm:mt-4">
              <TickerAnnouncement ticker={siteSettings.ticker_announcement} />
            </div>
          )}
        </section>
      )}

      {settingsLoading && (
        <section className="w-full pt-3 sm:pt-4 md:pt-6">
          <div className="w-full max-w-[1920px] mx-auto px-3 sm:px-5 md:px-8 lg:px-12">
            <div className="w-full aspect-[16/9] min-h-[190px] sm:aspect-[8/3] sm:min-h-[280px] sm:max-h-[460px] rounded-[1.35rem] sm:rounded-[1.75rem] md:rounded-[2.25rem] bg-neutral-100 animate-pulse" />
          </div>
        </section>
      )}


      {/* Banner under the hero */}
      {siteSettings.wedding_banner?.enabled && siteSettings.wedding_banner?.image_url && (
        <Reveal>
          <section className="w-full max-w-[1920px] 2xl:max-w-[2560px] mx-auto px-4 md:px-12 mt-6 md:mt-8">
            <HomeBannerLink banner={siteSettings.wedding_banner}>
              <img
                src={getOptimizedUrl(siteSettings.wedding_banner.image_url, mediaSizes.banner)}
                alt="Home banner"
                className="w-full h-full object-cover object-center group-hover:scale-102 transition-transform duration-700 ease-out"
                loading="lazy"
                decoding="async"
              />
            </HomeBannerLink>
          </section>
        </Reveal>
      )}

      <div className="w-full max-w-[1920px] 2xl:max-w-[2560px] mx-auto mt-8 md:mt-12 space-y-10">
        {/* Subcategories: phone grid (fills evenly) · PC horizontal strip (no empty last row) */}
        {activeSubcategories.length > 0 && (
          <Reveal>
            <section className="relative px-3 sm:px-5 md:px-12">
              {(() => {
                const openSub = (sub) => {
                  const targetCat = sub._category || selectedCategory || 'All';
                  const cat = targetCat === 'All' ? sub._category : targetCat;
                  if (cat && cat !== 'All') {
                    navigate(`/products?category=${encodeURIComponent(cat)}&subcategory=${encodeURIComponent(sub.id)}`);
                  } else {
                    navigate(`/products?subcategory=${encodeURIComponent(sub.id)}`);
                  }
                };
                const card = (sub, className) => {
                  const subKey = `${sub._category || selectedCategory || 'All'}::${sub.id}`;
                  const meta = getSubcategoryMeta(sub, subMetaMap, sub._category || selectedCategory);
                  const latestProd = meta?.latest_product;
                  const latestImg = latestProd?.image_url ? getOptimizedUrl(latestProd.image_url, mediaSizes.subcat) : '';
                  const isHovered = hoveredSubKey === subKey && Boolean(latestImg);

                  return (
                    <button
                      key={subKey}
                      type="button"
                      onClick={() => openSub(sub)}
                      onMouseEnter={() => setHoveredSubKey(subKey)}
                      onMouseLeave={() => setHoveredSubKey((prev) => (prev === subKey ? null : prev))}
                      className={`flex flex-col items-center gap-1.5 sm:gap-2 transition-all active:scale-95 group min-w-0 ${className || ''}`}
                    >
                      <div className="relative isolate transform-gpu w-full aspect-[3/4] rounded-2xl md:rounded-3xl overflow-hidden bg-neutral-50 shadow-sm border border-neutral-200/80 group-hover:border-[#ce112d]/40 group-hover:shadow-md transition-all duration-300">
                        {resolveSubcategoryImage(sub) ? (
                          <img
                            src={getOptimizedUrl(resolveSubcategoryImage(sub), mediaSizes.subcat)}
                            alt={sub.name_en || ''}
                            className={`w-full h-full object-cover transition-transform duration-500 ${isHovered ? 'scale-105 opacity-20' : 'group-hover:scale-105'}`}
                            loading="lazy"
                            decoding="async"
                            width={280}
                            height={360}
                          />
                        ) : (
                          <div className="w-full h-full bg-gradient-to-br from-zinc-800 via-zinc-900 to-black flex items-center justify-center">
                            <span className="text-2xl sm:text-3xl font-black text-white/90">
                              {(sub.name_en || sub.name_bn || '?')[0]}
                            </span>
                          </div>
                        )}

                        {/* Hover preview of the newest uploaded product in this subcategory */}
                        <AnimatePresence>
                          {isHovered && (
                            <motion.div
                              key={`preview-${latestProd.id}`}
                              initial={{ opacity: 0, scale: 1.04 }}
                              animate={{ opacity: 1, scale: 1 }}
                              exit={{ opacity: 0, scale: 1.02 }}
                              transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
                              className="absolute inset-0 bg-neutral-50"
                            >
                              <img
                                src={latestImg}
                                alt={latestProd.name || sub.name_en || ''}
                                className="w-full h-full object-cover"
                              />
                              <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/45 to-transparent p-2.5 pt-6 text-left">
                                <div className="flex items-center justify-between gap-1">
                                  <span className="inline-block px-1.5 py-0.5 rounded bg-[#ce112d] text-white text-[9px] font-black uppercase tracking-wider">
                                    {language === 'bn' ? 'নতুন' : 'New'}
                                  </span>
                                  {latestProd.price > 0 && (
                                    <span className="text-[11px] font-black text-white">
                                      Tk{Math.round(latestProd.price).toLocaleString('en-US')}
                                    </span>
                                  )}
                                </div>
                                {latestProd.name && (
                                  <p className="mt-1 text-[10px] font-semibold text-white/95 truncate">
                                    {latestProd.name}
                                  </p>
                                )}
                              </div>
                            </motion.div>
                          )}
                        </AnimatePresence>
                      </div>
                      <span className="block text-[11px] sm:text-sm md:text-base font-bold text-zinc-700 text-center leading-snug w-full min-h-[2.4em] line-clamp-2 px-0.5">
                        {formatTitleCase(language === 'bn' ? (sub.name_bn || sub.name_en) : (sub.name_en || sub.name_bn))}
                      </span>
                    </button>
                  );
                };

                const scrollByCards = (dir) => {
                  const el = subcatScrollRef.current;
                  if (!el) return;
                  const step = Math.max(el.clientWidth * 0.7, 220);
                  el.scrollBy({ left: dir * step, behavior: 'smooth' });
                };

                return (
                  <div className="relative group/subcats">
                    <button
                      type="button"
                      aria-label={language === 'bn' ? 'আগের সাবক্যাটাগরি' : 'Previous subcategories'}
                      onClick={() => scrollByCards(-1)}
                      className="hidden md:flex absolute left-0 top-[38%] -translate-y-1/2 z-10 w-10 h-10 rounded-full bg-white/95 border border-zinc-200 shadow-md text-zinc-700 hover:text-[#ce112d] hover:border-[#ce112d]/40 items-center justify-center opacity-0 group-hover/subcats:opacity-100 transition-opacity"
                    >
                      <ChevronLeft size={20} strokeWidth={2.25} />
                    </button>
                    <button
                      type="button"
                      aria-label={language === 'bn' ? 'পরের সাবক্যাটাগরি' : 'Next subcategories'}
                      onClick={() => scrollByCards(1)}
                      className="hidden md:flex absolute right-0 top-[38%] -translate-y-1/2 z-10 w-10 h-10 rounded-full bg-white/95 border border-zinc-200 shadow-md text-zinc-700 hover:text-[#ce112d] hover:border-[#ce112d]/40 items-center justify-center opacity-0 group-hover/subcats:opacity-100 transition-opacity"
                    >
                      <ChevronRight size={20} strokeWidth={2.25} />
                    </button>
                    <div
                      ref={subcatScrollRef}
                      className="flex gap-2.5 sm:gap-3 overflow-x-auto no-scrollbar scroll-smooth snap-x snap-mandatory pb-1 px-1"
                    >
                      {activeSubcategories.map((sub) =>
                        card(sub, 'w-[104px] sm:w-[128px] md:w-[148px] lg:w-[168px] xl:w-[180px] shrink-0 snap-start')
                      )}
                    </div>
                  </div>
                );
              })()}
            </section>
          </Reveal>
        )}

        {/* Product Grid Section */}
        <section className="space-y-8 pt-2 px-4 md:px-12">
          <Reveal>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-2 border-b border-zinc-100">
              <div className="space-y-1">
                <h2 className="text-2xl md:text-3xl font-black uppercase tracking-tight leading-none text-zinc-900">
                  {searchQuery
                    ? (language === 'bn' ? 'অনুসন্ধান ফলাফল' : 'Search Results')
                    : (selectedCategory === 'All' ? (language === 'bn' ? 'নতুন কালেকশন' : 'New Arrival') : selectedCategory)
                  }
                </h2>
                {searchQuery && (
                  <p className="text-xs text-zinc-500 font-bold">
                    {language === 'bn' ? `"${searchQuery}" এর জন্য অনুসন্ধান করা হচ্ছে` : `Showing results for "${searchQuery}"`}
                  </p>
                )}
              </div>

              <div className="relative group w-full sm:w-72 md:w-80" role="search">
                <label htmlFor="home-product-search" className="sr-only">
                  {language === 'bn' ? 'পণ্য অনুসন্ধান' : 'Search products'}
                </label>
                <Search
                  className="absolute left-3.5 top-1/2 -translate-y-1/2 text-zinc-400 group-focus-within:text-[#ce112d] transition-colors"
                  size={16}
                  aria-hidden="true"
                />
                <input
                  id="home-product-search"
                  type="search"
                  value={searchQuery}
                  onChange={(e) => onSearchChange(e.target.value)}
                  placeholder={language === 'bn' ? 'পণ্য খুঁজুন...' : 'Search products...'}
                  aria-label={language === 'bn' ? 'পণ্য খুঁজুন' : 'Search products'}
                  className="w-full bg-zinc-50 border border-zinc-200/90 focus:border-[#ce112d] focus:bg-white rounded-xl py-2.5 pl-10 pr-9 text-sm outline-none transition-all shadow-sm"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => onSearchChange('')}
                    aria-label={language === 'bn' ? 'অনুসন্ধান মুছুন' : 'Clear search'}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700 p-0.5 rounded-full hover:bg-zinc-100 transition-colors"
                  >
                    <X size={14} />
                  </button>
                )}
              </div>
            </div>
          </Reveal>

          {loading && page === 0 ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4 md:gap-6">
              {Array.from({ length: 12 }).map((_, i) => <ProductSkeleton key={i} />)}
            </div>
          ) : products.length > 0 ? (
            <Reveal>
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4 md:gap-6">
                {products.map((product) => (
                  <ProductCard
                    key={product.id}
                    product={product}
                    onClick={() => navigate(`/product/${product.id}`)}
                  />
                ))}
              </div>
            </Reveal>
          ) : loadError ? (
            <Reveal>
              <div className="max-w-md mx-auto my-6 border border-zinc-200/80 rounded-3xl px-6 py-14 text-center shadow-sm">
                <p className="text-[10px] font-black uppercase tracking-[0.35em] text-neutral-400">
                  Connection issue
                </p>
                <h2 className="mt-4 text-xl md:text-2xl font-bold tracking-tight text-neutral-900">
                  {language === 'bn' ? 'পণ্য লোড হচ্ছে না' : 'Could not load products'}
                </h2>
                <p className="mt-3 text-xs md:text-sm text-neutral-500 leading-relaxed">
                  {language === 'bn'
                    ? 'ইন্টারনেট সংযোগ চেক করে আবার চেষ্টা করুন।'
                    : 'Please check your connection and try again.'}
                </p>
                <button
                  type="button"
                  onClick={retryLoad}
                  className="mt-7 inline-flex items-center justify-center bg-[#ce112d] hover:bg-[#b00e26] text-white px-7 py-3 rounded-xl font-bold text-xs uppercase tracking-widest active:scale-95 transition-all"
                >
                  {language === 'bn' ? 'আবার চেষ্টা করুন' : 'Try Again'}
                </button>
              </div>
            </Reveal>
          ) : (
            <Reveal>
              <div className="bg-gradient-to-b from-[#ce112d]/[0.03] via-zinc-50/50 to-white border border-zinc-200/80 rounded-3xl p-8 md:p-14 flex flex-col items-center text-center gap-6 shadow-sm max-w-3xl mx-auto my-4">
                <div className="w-20 h-20 bg-gradient-to-b from-[#ce112d]/15 to-[#ce112d]/5 rounded-3xl flex items-center justify-center border border-[#ce112d]/20 text-[#ce112d] shadow-xl shadow-red-900/10">
                  <ShoppingBag size={36} strokeWidth={2} />
                </div>
                <div className="space-y-3">
                  <h2 className="text-2xl md:text-3xl font-black text-neutral-900 tracking-tight uppercase">
                    {language === 'bn' ? 'কোনো পণ্য পাওয়া যায়নি' : 'No Products Available'}
                  </h2>
                  <p className="text-xs md:text-sm text-neutral-600 max-w-lg mx-auto leading-relaxed font-medium">
                    {searchQuery
                      ? (language === 'bn' ? `"${searchQuery}" নামে কোনো পণ্য পাওয়া যায়নি। অন্য কোনো নাম লিখে চেষ্টা করুন।` : `Sorry, no items matched "${searchQuery}". Try exploring all collections or clearing search.`)
                      : (language === 'bn' ? 'দুঃখিত, কোনো পণ্য পাওয়া যায়নি। অনুগ্রহ করে সকল পণ্য ক্লিক করুন অথবা অন্য ক্যাটাগরি সিলেক্ট করুন।' : 'Sorry, no items matched. Try exploring all collections or clearing your search filter.')}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (setSelectedCategory) setSelectedCategory('All');
                    if (onSearchChange) onSearchChange('');
                  }}
                  className="mt-2 px-8 py-3 bg-[#ce112d] hover:bg-[#b00e26] text-white text-xs font-black uppercase tracking-wider rounded-xl shadow-md active:scale-95 transition-all flex items-center gap-2"
                >
                  <span>{language === 'bn' ? 'সকল পণ্য দেখুন' : 'Explore All Collections'}</span>
                </button>
              </div>
            </Reveal>
          )}

          {loadingMore && (
            <div className="flex flex-col items-center justify-center py-12 gap-4">
              <div className="w-8 h-8 border-4 border-[#ce112d] border-t-transparent rounded-full animate-spin" />
              <p className="text-xs font-bold text-[#ce112d] animate-pulse">
                {language === 'bn' ? 'লোড হচ্ছে…' : 'Loading more…'}
              </p>
            </div>
          )}

          {hasMore && products.length > 0 && (
            <div ref={sentinelRef} className="h-6" aria-hidden />
          )}

          {!hasMore && products.length > 0 && (
            <p className="text-center text-xs font-semibold text-zinc-400 uppercase tracking-wider py-8">
              {language === 'bn' ? 'আর কোনো পণ্য নেই' : 'No more products'}
            </p>
          )}
        </section>
      </div>

      <Reveal>
        <HomeReviews />
      </Reveal>

      {/* Trust & Guarantee Strip */}
      <Reveal>
        <section className="w-full border-t border-b border-zinc-100 bg-zinc-50/70 mt-14 py-8">
          <div className="w-full max-w-[1920px] 2xl:max-w-[2560px] mx-auto px-4 md:px-12">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-6 sm:gap-4 divide-y sm:divide-y-0 sm:divide-x divide-zinc-200/80">
              {[
                {
                  icon: <Truck size={20} strokeWidth={1.8} />,
                  title: language === 'bn' ? 'ফ্রি ডেলিভারি' : 'Free Delivery',
                  sub: language === 'bn' ? 'মীরসরাই এলাকায়' : 'Within Mirsarai',
                },
                {
                  icon: <CreditCard size={20} strokeWidth={1.8} />,
                  title: language === 'bn' ? 'ক্যাশ অন ডেলিভারি' : 'Cash on Delivery',
                  sub: language === 'bn' ? 'হাতে পেয়ে পেমেন্ট' : 'Pay on receipt',
                },
                {
                  icon: <CheckCircle size={20} strokeWidth={1.8} />,
                  title: language === 'bn' ? '১০০% গুণমান' : '100% Quality',
                  sub: language === 'bn' ? 'প্রিমিয়াম ফেব্রিক' : 'Premium finish',
                },
              ].map((item, i) => (
                <div key={i} className={`flex items-center justify-center text-left gap-3.5 sm:gap-4 py-2 sm:py-0 px-2 sm:px-6 ${i > 0 ? 'pt-4 sm:pt-0' : ''}`}>
                  <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-2xl bg-white shadow-sm border border-zinc-200/60 flex items-center justify-center text-[#ce112d] shrink-0">
                    {item.icon}
                  </div>
                  <div>
                    <p className="text-sm font-bold text-zinc-900 leading-tight">{item.title}</p>
                    <p className="text-xs text-zinc-500 font-medium leading-normal mt-0.5">{item.sub}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>
      </Reveal>

      <ProductModal
        product={selectedProduct}
        isOpen={!!selectedProduct}
        onClose={() => setSelectedProduct(null)}
      />
    </div>
  );
};

export default Home;
