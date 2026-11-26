import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Search, ShoppingBag, X, Check } from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ProductCard, ProductSkeleton } from '../components/ProductCard';
import SubcategorySeoBlock from '../components/SubcategorySeoBlock';
import { bigBazarApi } from '../api/client';
import { useLanguage } from '../contexts/LanguageContext';
import { getSubcategoriesForCategory, TOP_CATEGORIES, buildSubMetaMap, sortSubcategoriesAuto } from '../data/categories';
import { useDebounce } from '../hooks/useDebounce';
import { sanitizeInput } from '../utils/security';

const PAGE_SIZE = 12;

const BASE_CATEGORIES = [
  { id: 'All',          en: 'All',            bn: 'সকল' },
  ...TOP_CATEGORIES.map(c => ({ id: c.id, en: c.en, bn: c.bn })),
];

export default function Products() {
  const { language } = useLanguage();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [subcategoriesData, setSubcategoriesData] = useState(null);
  const [subMetaMap, setSubMetaMap] = useState({});

  const selectedCategory = searchParams.get('category') || 'All';
  const selectedSubcategory = searchParams.get('subcategory') || '';

  const [searchQuery, setSearchQuery] = useState('');
  const debouncedSearchQuery = useDebounce(searchQuery, 300);
  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [isFiltering, setIsFiltering] = useState(false);
  const [page, setPage] = useState(0);
  const [hasMore, setHasMore] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [retryToken, setRetryToken] = useState(0);
  const [totalCount, setTotalCount] = useState(0);
  const searchRef = useRef(null);
  const sentinelRef = useRef(null);
  const loadingRef = useRef(false);
  const autoRetriedRef = useRef(false);

  useEffect(() => {
    bigBazarApi.from('subcategory-counts').select('*').then(({ data }) => {
      if (Array.isArray(data)) setSubMetaMap(buildSubMetaMap(data));
    });
    bigBazarApi.from('site_settings').select('*').then(({ data }) => {
      if (!data) return;
      const isArray = Array.isArray(data);
      const getValue = (key) => isArray ? data.find(s => s.key === key)?.value : data[key];

      const subcats = getValue('subcategories');
      if (subcats && typeof subcats === 'object') setSubcategoriesData(subcats);
    });
  }, []);

  const CATEGORIES = BASE_CATEGORIES;

  const handleCategoryChange = (cat) => {
    if (cat === selectedCategory && !selectedSubcategory) return;
    setIsFiltering(true);
    if (cat === 'All') {
      setSearchParams({});
    } else {
      setSearchParams({ category: cat });
    }
  };

  const handleSubcategoryChange = (subId) => {
    const nextSub = selectedSubcategory === subId ? '' : subId;
    setIsFiltering(true);
    const params = {};
    if (selectedCategory && selectedCategory !== 'All') params.category = selectedCategory;
    if (nextSub) params.subcategory = nextSub;
    setSearchParams(params);
  };

  useEffect(() => {
    setPage(0);
    setProducts([]);
    setHasMore(true);
    setLoadError(false);
    autoRetriedRef.current = false;
  }, [selectedCategory, selectedSubcategory, debouncedSearchQuery]);

  useEffect(() => {
    let isMounted = true;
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
      // Search is global — keep category/subcategory only when not searching
      if (!cleanSearch && selectedCategory && selectedCategory !== 'All') {
        const catMap = {
          'Men':          ['Men', 'ছেলেদের'],
          'Women':        ['Women', 'মেয়েদের'],
          'Kids (Boys)':  ['Kids (Boys)', 'বাচ্চাদের (ছেলে)'],
          'Kids (Girls)': ['Kids (Girls)', 'বাচ্চাদের (মেয়ে)'],
          'Kids':         ['Kids (Boys)', 'Kids (Girls)', 'বাচ্চাদের (ছেলে)', 'বাচ্চাদের (মেয়ে)'],
        };
        query = query.in('category', catMap[selectedCategory] || [selectedCategory]);
      }

      if (!cleanSearch && selectedSubcategory) {
        query = query.eq('subcategory', selectedSubcategory);
      }

      if (cleanSearch) {
        query = query.or(`name.ilike.%${cleanSearch}%,description.ilike.%${cleanSearch}%`);
      }

      const { data, count, error } = await query;

      if (isMounted) {
        if (data) {
          setLoadError(false);
          if (page === 0) setProducts(data);
          else setProducts((prev) => [...prev, ...data]);
          setHasMore(count > (page + 1) * PAGE_SIZE);
          setTotalCount(count || 0);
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
        setIsFiltering(false);
        loadingRef.current = false;
      }
    };

    fetchProducts();
    return () => { isMounted = false; if (retryTimer) clearTimeout(retryTimer); };
  }, [page, selectedCategory, selectedSubcategory, debouncedSearchQuery, retryToken]);

  const retryLoad = useCallback(() => {
    setLoadError(false);
    setLoading(true);
    setRetryToken((t) => t + 1);
  }, []);

  const loadMore = useCallback(() => {
    if (!hasMore || loadingRef.current || loading || loadingMore) return;
    loadingRef.current = true;
    setPage((p) => p + 1);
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

  const currentCat = CATEGORIES.find((c) => c.id === selectedCategory);
  const availableSubcategories = sortSubcategoriesAuto(
    getSubcategoriesForCategory(selectedCategory, subcategoriesData),
    subMetaMap
  );
  const activeSub = availableSubcategories.find((s) => s.id === selectedSubcategory)
    || (selectedSubcategory
      ? {
          id: selectedSubcategory,
          name_en: selectedSubcategory.replace(/-/g, ' '),
          name_bn: selectedSubcategory.replace(/-/g, ' '),
        }
      : null);

  const catLabel = activeSub
    ? (language === 'bn'
      ? (activeSub.name_bn || activeSub.bn || activeSub.name_en)
      : (activeSub.name_en || activeSub.en || activeSub.name_bn))
    : (currentCat ? (language === 'bn' ? currentCat.bn : currentCat.en) : 'All');

  const resetAllFilters = () => {
    handleCategoryChange('All');
    setSearchQuery('');
  };

  return (
    <div className="product-page min-h-screen bg-white" style={{ fontFamily: "'Noto Sans Bengali', 'Inter', system-ui, sans-serif" }}>
      <div className="border-b border-zinc-100 bg-white">
        <div className="w-full max-w-[1920px] mx-auto px-4 md:px-12 py-5 md:py-6">
          <div className="flex flex-col md:flex-row md:items-center gap-4 md:gap-8">
            <div className="w-44 lg:w-52 shrink-0 hidden md:block">
              <span className="text-xs font-bold uppercase tracking-wider text-zinc-600">
                {language === 'bn' ? 'ক্যাটাগরি' : 'Category'}
              </span>
            </div>
            <div className="flex-1 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-baseline gap-3 flex-wrap">
                <h1 className="text-2xl sm:text-3xl md:text-4xl font-black uppercase tracking-tight text-zinc-900 leading-none">
                  {catLabel}
                </h1>
                {totalCount > 0 && (
                  <span className="text-xs font-semibold text-zinc-600">
                    ({totalCount} {language === 'bn' ? 'টি পণ্য' : 'items'})
                  </span>
                )}
              </div>

              <div className="relative group w-full sm:w-72 md:w-80">
                <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 text-zinc-600 group-focus-within:text-[#ce112d] transition-colors" size={16} />
                <input
                  ref={searchRef}
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={language === 'bn' ? `${catLabel}-এ খুঁজুন...` : `Search in ${catLabel}...`}
                  aria-label={language === 'bn' ? 'পণ্য খুঁজুন' : 'Search products'}
                  className="w-full bg-zinc-50 border border-zinc-200 focus:border-[#ce112d]/50 focus:bg-white rounded-xl py-2.5 pl-10 pr-9 text-sm outline-none transition-all placeholder:text-zinc-600"
                />
                {searchQuery && (
                  <button onClick={() => setSearchQuery('')} aria-label="Clear search" className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-600 hover:text-zinc-700">
                    <X size={14} />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="w-full max-w-[1920px] mx-auto px-4 md:px-12">
        <div className="flex gap-8 py-6 md:py-8">
          <aside className="hidden md:block w-44 lg:w-52 shrink-0">
            <div className="sticky top-24 space-y-1">
              <p className="text-xs font-bold uppercase tracking-wider text-zinc-600 px-3 pb-2">
                {language === 'bn' ? 'ক্যাটাগরি সমূহ' : 'All Categories'}
              </p>
              {CATEGORIES.map((cat) => (
                <div key={cat.id} className="space-y-1">
                  <button
                    onClick={() => handleCategoryChange(cat.id)}
                    className={`w-full text-left px-3 py-2.5 rounded-xl text-xs font-bold transition-all duration-200 ${
                      selectedCategory === cat.id
                        ? 'bg-zinc-900 text-white shadow-sm'
                        : 'text-zinc-600 hover:text-zinc-900 hover:bg-zinc-50'
                    }`}
                  >
                    {language === 'bn' ? cat.bn : cat.en}
                    {selectedCategory === cat.id && (
                      <span className="float-right w-1.5 h-1.5 rounded-full bg-[#ce112d] mt-1.5" />
                    )}
                  </button>
                  {selectedCategory === cat.id && availableSubcategories.length > 0 && (
                    <div className="pl-3 space-y-1 py-1 border-l-2 border-zinc-100 ml-3">
                      {availableSubcategories.map((sub) => {
                        const isSubSelected = selectedSubcategory === sub.id;
                        return (
                          <button
                            key={sub.id}
                            onClick={() => handleSubcategoryChange(sub.id)}
                            className={`w-full text-left px-2.5 py-2 rounded-xl text-xs font-semibold transition-all flex items-center gap-2 ${
                              isSubSelected
                                ? 'bg-rose-50 text-[#ce112d] font-bold'
                                : 'text-zinc-600 hover:text-zinc-900 hover:bg-zinc-50'
                            }`}
                          >
                            {sub.image_url && (
                              <img src={sub.image_url} alt="" className="w-5 h-5 rounded-full object-cover shrink-0 border border-zinc-200" />
                            )}
                            <span className="capitalize truncate">{language === 'bn' ? (sub.name_bn || sub.bn) : (sub.name_en || sub.en)}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </aside>

          <div className="flex-1 min-w-0">
            <div className="mb-4 space-y-2">
              <div className="md:hidden w-full flex items-center gap-2 overflow-x-auto pb-1 no-scrollbar scrollbar-hide">
                {CATEGORIES.map((cat) => (
                  <button
                    key={cat.id}
                    onClick={() => handleCategoryChange(cat.id)}
                    className={`shrink-0 px-3.5 py-2 rounded-xl text-xs font-bold uppercase tracking-wide transition-all border ${
                      selectedCategory === cat.id
                        ? 'bg-zinc-900 text-white border-zinc-900 shadow-sm'
                        : 'bg-white text-zinc-600 border-zinc-200 hover:border-zinc-400'
                    }`}
                  >
                    {language === 'bn' ? cat.bn : cat.en}
                  </button>
                ))}
              </div>

              {availableSubcategories.length > 0 && (
                <div className="md:hidden flex items-center gap-2 overflow-x-auto pb-2 pt-1 no-scrollbar scrollbar-hide">
                  <span className="text-xs font-bold uppercase text-zinc-600 shrink-0 mr-1">
                    {language === 'bn' ? 'ধরন:' : 'Type:'}
                  </span>
                  <button
                    onClick={() => handleSubcategoryChange('')}
                    className={`shrink-0 px-3 py-1.5 rounded-xl text-xs font-bold transition-all border ${
                      !selectedSubcategory
                        ? 'bg-[#ce112d] text-white border-[#ce112d]'
                        : 'bg-zinc-50 text-zinc-700 border-zinc-200 hover:border-zinc-300'
                    }`}
                  >
                    {language === 'bn' ? 'সব' : 'All'}
                  </button>
                  {availableSubcategories.map((sub) => {
                    const isSubSelected = selectedSubcategory === sub.id;
                    return (
                      <button
                        key={sub.id}
                        onClick={() => handleSubcategoryChange(sub.id)}
                        className={`shrink-0 px-3 py-1.5 rounded-xl text-xs font-bold transition-all border flex items-center gap-2 ${
                          isSubSelected
                            ? 'bg-[#ce112d] text-white border-[#ce112d] shadow-sm'
                            : 'bg-zinc-50 text-zinc-700 border-zinc-200 hover:border-zinc-300'
                        }`}
                      >
                        {sub.image_url && (
                          <img src={sub.image_url} alt="" className="w-6 h-6 rounded-full object-cover shrink-0 border border-zinc-200" />
                        )}
                        <span className="capitalize">{language === 'bn' ? (sub.name_bn || sub.bn) : (sub.name_en || sub.en)}</span>
                        {isSubSelected && <Check size={12} strokeWidth={3} />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {!loading && products.length === 0 && loadError && (
              <div className="max-w-md mx-auto my-10 border border-zinc-200/80 rounded-3xl px-6 py-14 text-center shadow-sm">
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
            )}

            {!loading && products.length === 0 && !loadError && (
              <div className="flex flex-col items-center justify-center py-24 gap-5 text-center">
                <div className="w-16 h-16 rounded-2xl bg-zinc-50 border border-zinc-100 flex items-center justify-center text-zinc-300">
                  <ShoppingBag size={28} strokeWidth={1.5} />
                </div>
                <div>
                  <p className="text-sm font-black text-zinc-900 uppercase tracking-wide">
                    {language === 'bn' ? 'কোনো পণ্য পাওয়া যায়নি' : 'No products found'}
                  </p>
                  <p className="text-xs text-zinc-400 mt-1">
                    {language === 'bn' ? 'অন্য ক্যাটাগরি চেষ্টা করুন' : 'Try a different category or clear search'}
                  </p>
                </div>
                <button
                  onClick={resetAllFilters}
                  className="px-6 py-2.5 bg-zinc-900 hover:bg-[#ce112d] text-white text-xs font-black uppercase tracking-wider rounded-xl transition-all shadow-sm active:scale-95"
                >
                  {language === 'bn' ? 'সকল পণ্য' : 'View All'}
                </button>
              </div>
            )}

            <div className={`transition-opacity duration-300 ${isFiltering && page === 0 ? 'opacity-50 pointer-events-none' : 'opacity-100'}`}>
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4 md:gap-6">
                {loading && page === 0
                  ? Array.from({ length: 12 }).map((_, i) => <ProductSkeleton key={i} />)
                  : products.map((product) => (
                      <ProductCard
                        key={product.id}
                        product={product}
                        onClick={() => navigate(`/product/${product.id}`)}
                      />
                    ))}
              </div>
            </div>

            {hasMore && products.length > 0 && (
              <div ref={sentinelRef} className="flex items-center justify-center py-10 gap-3 min-h-[3rem]">
                {loadingMore && (
                  <>
                    <div className="w-5 h-5 border-2 border-[#ce112d] border-t-transparent rounded-full animate-spin" />
                    <span className="text-xs font-bold text-zinc-400 uppercase tracking-wider">
                      {language === 'bn' ? 'লোড হচ্ছে…' : 'Loading…'}
                    </span>
                  </>
                )}
              </div>
            )}

            {!hasMore && products.length > 0 && (
              <p className="text-center text-xs font-semibold text-zinc-400 uppercase tracking-wider py-10">
                {language === 'bn' ? 'আর কোনো পণ্য নেই' : 'No more products'}
              </p>
            )}

            {activeSub && (
              <SubcategorySeoBlock
                subcategory={activeSub}
                category={selectedCategory}
                language={language}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
