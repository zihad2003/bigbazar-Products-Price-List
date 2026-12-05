import { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Box,
  Eye,
  EyeOff,
  Layers,
  Pencil,
  Plus,
  RotateCcw,
  Save,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { API_URL, bigBazarApi, getToken } from '../../api/client';
import { compressImage, COMPRESS_PRESETS } from '../../utils/imageCompressor';
import {
  buildSubMetaMap,
  getAllSubcategories,
  getSubcategoriesForCategory,
  getSubcategoryMeta,
  mergeWithDynamic,
  resolveSubcategoryImage,
  subcategoryImageFallback,
  TOP_CATEGORIES,
} from '../../data/categories';

const EMPTY_FORM = {
  id: '',
  category: 'Women',
  name_en: '',
  name_bn: '',
  image_url: '',
  sort_order: 0,
  hidden: false,
};

/**
 * Upgraded Subcategory Manager for Admin:
 * - Summary KPIs (total, visible, hidden, linked products)
 * - Category filter tabs + All view + live search
 * - Live product counts from /api/products/subcategory-counts
 * - Quick Move Up / Move Down reorder + Hide/Show toggle
 * - Safe Delete with confirmation warning when products are linked
 * - Add/Edit form with category reassignment & compressed image upload
 */
export default function SubcategoryManager({
  subcategoriesData,
  setSubcategoriesData,
  setAlertModal,
  setConfirmation,
  onRefreshSettings,
}) {
  const [selectedCategory, setSelectedCategory] = useState('Women');
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState(null); // { id, category } | null
  const [form, setForm] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [metaMap, setMetaMap] = useState({});
  const [loadingCounts, setLoadingCounts] = useState(false);

  const loadProductCounts = async () => {
    setLoadingCounts(true);
    try {
      const base = !API_URL || API_URL === '/' ? '' : String(API_URL).replace(/\/$/, '');
      const token = getToken();
      const res = await fetch(`${base}/api/products/subcategory-counts`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) return;
      const json = await res.json().catch(() => ({}));
      if (Array.isArray(json?.data)) {
        setMetaMap(buildSubMetaMap(json.data));
      }
    } catch (_) {
      // ignore network error; counts simply remain 0
    } finally {
      setLoadingCounts(false);
    }
  };

  useEffect(() => {
    loadProductCounts();
  }, []);

  const merged = useMemo(() => mergeWithDynamic(subcategoriesData), [subcategoriesData]);

  const allSubs = useMemo(
    () => getAllSubcategories(subcategoriesData, 0, { includeHidden: true }),
    [subcategoriesData]
  );

  const stats = useMemo(() => {
    let visible = 0;
    let hidden = 0;
    let linkedProducts = 0;
    for (const sub of allSubs) {
      if (sub.hidden) hidden += 1;
      else visible += 1;
      const meta = getSubcategoryMeta(sub, metaMap, sub._category);
      linkedProducts += Number(meta?.count) || 0;
    }
    return { total: allSubs.length, visible, hidden, linkedProducts };
  }, [allSubs, metaMap]);

  const displayedSubs = useMemo(() => {
    const base =
      selectedCategory === 'All'
        ? allSubs
        : getSubcategoriesForCategory(selectedCategory, subcategoriesData, { includeHidden: true }).map((s) => ({
            ...s,
            _category: selectedCategory,
          }));
    const q = search.trim().toLowerCase();
    if (!q) return base;
    return base.filter((s) =>
      [s.id, s.name_en, s.name_bn, s._category].some((v) =>
        String(v || '').toLowerCase().includes(q)
      )
    );
  }, [selectedCategory, allSubs, subcategoriesData, search]);

  const persistSubcategories = async (updated, successTitle, successMessage) => {
    setSaving(true);
    try {
      const { error } = await bigBazarApi
        .from('site_settings')
        .upsert({ key: 'subcategories', value: updated }, { onConflict: 'key' });
      if (error) {
        setAlertModal({
          isOpen: true,
          title: 'Save Failed',
          message: error.message || 'Could not save subcategories.',
          type: 'error',
        });
        return false;
      }
      setSubcategoriesData(updated);
      if (successTitle) {
        setAlertModal({
          isOpen: true,
          title: successTitle,
          message: successMessage,
          type: 'success',
        });
      }
      return true;
    } finally {
      setSaving(false);
    }
  };

  const resetForm = (targetCat = selectedCategory === 'All' ? 'Women' : selectedCategory) => {
    setEditing(null);
    setForm({
      ...EMPTY_FORM,
      category: targetCat,
      sort_order: (merged[targetCat] || []).length,
    });
  };

  const handleStartAdd = () => {
    const cat = selectedCategory === 'All' ? 'Women' : selectedCategory;
    resetForm(cat);
    const el = document.getElementById('subcat-editor-card');
    el?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };

  const handleStartEdit = (sub, idx) => {
    const cat = sub._category || selectedCategory;
    setEditing({ id: sub.id, category: cat });
    setForm({
      id: sub.id,
      category: cat,
      name_en: sub.name_en || '',
      name_bn: sub.name_bn || '',
      image_url: sub.image_url || '',
      sort_order: sub.sort_order ?? idx,
      hidden: Boolean(sub.hidden),
    });
    const el = document.getElementById('subcat-editor-card');
    el?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };

  const handleMove = async (cat, index, direction) => {
    const list = [...(merged[cat] || [])];
    const target = index + direction;
    if (target < 0 || target >= list.length) return;
    [list[index], list[target]] = [list[target], list[index]];
    const normalized = list.map((item, i) => ({ ...item, sort_order: i }));
    const updated = { ...merged, [cat]: normalized };
    await persistSubcategories(updated);
  };

  const handleToggleHidden = async (sub) => {
    const cat = sub._category || selectedCategory;
    const list = [...(merged[cat] || [])];
    const updatedList = list.map((item) =>
      item.id === sub.id ? { ...item, hidden: !item.hidden } : item
    );
    const updated = { ...merged, [cat]: updatedList };
    await persistSubcategories(updated);
  };

  const handleDelete = (sub, productCount) => {
    const cat = sub._category || selectedCategory;
    const warning =
      productCount > 0
        ? `এই সাবক্যাটাগরিতে বর্তমানে ${productCount}টি প্রোডাক্ট আছে। ডিলিট করলে প্রোডাক্টগুলো থাকবে তবে সাবক্যাটাগরি ফিল্টারে দেখাবে না।`
        : `"${sub.name_en}" (${cat}) সাবক্যাটাগরিটি স্থায়ীভাবে মুছে ফেলা হবে।`;
    setConfirmation({
      isOpen: true,
      title: 'Delete Subcategory?',
      message: warning,
      confirmText: 'Delete',
      onConfirm: async () => {
        const updated = {
          ...merged,
          [cat]: (merged[cat] || []).filter((s) => s.id !== sub.id),
        };
        const ok = await persistSubcategories(updated, 'Deleted', 'Subcategory deleted successfully.');
        if (ok && editing?.id === sub.id && editing?.category === cat) {
          resetForm(cat);
        }
      },
    });
  };

  const handlePhotoUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const compressed = await compressImage(file, COMPRESS_PRESETS.subcat);
      const { data, error } = await bigBazarApi.storage
        .from('products')
        .upload(`subcategory-${Date.now()}.webp`, compressed);
      if (error) {
        setAlertModal({
          isOpen: true,
          title: 'Upload Failed',
          message: error.message || 'Image upload failed',
          type: 'error',
        });
        return;
      }
      if (data?.fullPath) {
        setForm((p) => ({ ...p, image_url: data.fullPath }));
      } else if (data?.path) {
        const { data: urlData } = bigBazarApi.storage.from('products').getPublicUrl(data.path);
        setForm((p) => ({ ...p, image_url: urlData.publicUrl }));
      }
      setAlertModal({
        isOpen: true,
        title: 'Photo Uploaded',
        message: 'Subcategory photo uploaded successfully!',
        type: 'success',
      });
    } catch (err) {
      setAlertModal({
        isOpen: true,
        title: 'Upload Error',
        message: err.message || 'Could not process image',
        type: 'error',
      });
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  };

  const handleSaveForm = async (e) => {
    e.preventDefault();
    const nameEn = form.name_en.trim();
    if (!nameEn) {
      setAlertModal({
        isOpen: true,
        title: 'English Name Required',
        message: 'Please enter an English name for the subcategory.',
        type: 'error',
      });
      return;
    }

    const targetCat = form.category || 'Women';
    const updated = { ...merged };
    const targetSubs = [...(updated[targetCat] || [])];

    const subId = editing ? editing.id : nameEn.replace(/[\s/]+/g, '-');
    const subObj = {
      id: subId,
      name_en: nameEn,
      name_bn: form.name_bn.trim(),
      image_url: form.image_url.trim(),
      sort_order: editing
        ? Number(form.sort_order) || 0
        : Number(form.sort_order) > 0
          ? Number(form.sort_order)
          : targetSubs.length,
      hidden: Boolean(form.hidden),
    };

    if (editing) {
      const sourceCat = editing.category;
      if (sourceCat !== targetCat) {
        // Moving across categories: remove from old, insert into new if ID not taken
        if (targetSubs.some((s) => s.id === subId)) {
          setAlertModal({
            isOpen: true,
            title: 'Duplicate ID',
            message: `"${subId}" already exists in ${targetCat}.`,
            type: 'error',
          });
          return;
        }
        updated[sourceCat] = (updated[sourceCat] || []).filter((s) => s.id !== editing.id);
        targetSubs.push(subObj);
      } else {
        const idx = targetSubs.findIndex((s) => s.id === editing.id);
        if (idx >= 0) targetSubs[idx] = subObj;
        else targetSubs.push(subObj);
      }
    } else {
      if (targetSubs.some((s) => s.id.toLowerCase() === subObj.id.toLowerCase())) {
        setAlertModal({
          isOpen: true,
          title: 'Duplicate',
          message: `A subcategory with ID "${subObj.id}" already exists in ${targetCat}.`,
          type: 'error',
        });
        return;
      }
      targetSubs.push(subObj);
    }

    targetSubs.sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
    updated[targetCat] = targetSubs;

    const ok = await persistSubcategories(
      updated,
      'Saved!',
      editing ? 'Subcategory updated successfully.' : 'Subcategory added successfully.'
    );
    if (ok) {
      setSelectedCategory(targetCat);
      resetForm(targetCat);
    }
  };

  const canReorder = selectedCategory !== 'All' && !search.trim();

  return (
    <div className="max-w-5xl space-y-5 pb-20">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-white tracking-tight">
            Subcategory <span className="text-[#ce112d]">Manager</span>
          </h2>
          <p className="text-[11px] text-zinc-500 mt-1">
            Organize categories, reorder items, toggle visibility, and manage thumbnails
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              onRefreshSettings?.();
              loadProductCounts();
            }}
            disabled={loadingCounts}
            className="h-9 px-3 rounded-lg bg-white/5 border border-white/10 text-[11px] font-semibold text-zinc-300 hover:bg-white/10 inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            <RotateCcw size={13} className={loadingCounts ? 'animate-spin' : ''} />
            Refresh
          </button>
          <button
            type="button"
            onClick={handleStartAdd}
            className="h-9 px-3.5 rounded-lg bg-[#ce112d] hover:bg-[#b00e26] text-white text-[11px] font-semibold inline-flex items-center gap-1.5"
          >
            <Plus size={14} />
            Add Subcategory
          </button>
        </div>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        {[
          { label: 'Total', value: stats.total, icon: <Layers size={14} className="text-[#ce112d]" /> },
          { label: 'Visible', value: stats.visible, icon: <Eye size={14} className="text-emerald-400" /> },
          { label: 'Hidden', value: stats.hidden, icon: <EyeOff size={14} className="text-amber-400" /> },
          { label: 'Linked Products', value: stats.linkedProducts, icon: <Box size={14} className="text-sky-400" /> },
        ].map((card) => (
          <div
            key={card.label}
            className="rounded-xl border border-white/10 bg-[#121215] px-3.5 py-2.5 flex items-center justify-between gap-2"
          >
            <div>
              <p className="text-[10px] font-medium text-zinc-500 uppercase tracking-wider">{card.label}</p>
              <p className="text-base font-semibold text-white mt-0.5">{card.value}</p>
            </div>
            <div className="w-8 h-8 rounded-lg bg-white/5 border border-white/10 flex items-center justify-center">
              {card.icon}
            </div>
          </div>
        ))}
      </div>

      {/* Category tabs + Search */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5">
          {[{ id: 'All', en: 'All' }, ...TOP_CATEGORIES].map((cat) => {
            const count =
              cat.id === 'All'
                ? allSubs.length
                : (merged[cat.id] || []).length;
            const active = selectedCategory === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => {
                  setSelectedCategory(cat.id);
                  if (!editing && cat.id !== 'All') {
                    setForm((p) => ({
                      ...p,
                      category: cat.id,
                      sort_order: (merged[cat.id] || []).length,
                    }));
                  }
                }}
                className={`h-9 px-3 rounded-lg text-[11px] font-semibold transition-colors border inline-flex items-center gap-1.5 ${
                  active
                    ? 'bg-[#ce112d] border-[#ce112d] text-white'
                    : 'bg-white/5 border-white/10 text-zinc-400 hover:border-white/25 hover:text-white'
                }`}
              >
                <span>{cat.en}</span>
                <span className={`text-[10px] px-1.5 py-0.5 rounded-full ${active ? 'bg-white/20 text-white' : 'bg-black/30 text-zinc-500'}`}>
                  {count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="relative w-full md:w-64">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search subcategories..."
            className="w-full h-9 pl-8 pr-8 rounded-lg bg-[#121215] border border-white/10 text-xs text-white placeholder-zinc-500 outline-none focus:border-[#ce112d]/60"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-white"
            >
              <X size={13} />
            </button>
          )}
        </div>
      </div>

      {/* Subcategories List */}
      <div className="space-y-2">
        {displayedSubs.map((sub, idx) => {
          const thumbSrc = resolveSubcategoryImage(sub);
          const meta = getSubcategoryMeta(sub, metaMap, sub._category);
          const productCount = Number(meta?.count) || 0;
          const isEditingThis = editing?.id === sub.id && editing?.category === sub._category;

          return (
            <div
              key={`${sub._category}::${sub.id}`}
              className={`flex flex-wrap sm:flex-nowrap items-center gap-2.5 p-2.5 rounded-xl border transition-colors ${
                isEditingThis
                  ? 'bg-[#ce112d]/10 border-[#ce112d]/50'
                  : sub.hidden
                    ? 'bg-[#121215]/60 border-white/5 opacity-70'
                    : 'bg-[#121215] border-white/10 hover:border-white/20'
              }`}
            >
              <div className="w-10 h-10 rounded-lg overflow-hidden bg-zinc-800 border border-white/10 shrink-0 flex items-center justify-center">
                {thumbSrc ? (
                  <img
                    src={thumbSrc}
                    alt={sub.name_en}
                    className="w-full h-full object-cover"
                    onError={(e) => {
                      const fb = subcategoryImageFallback(sub);
                      if (fb && e.currentTarget.dataset.fb !== '1') {
                        e.currentTarget.dataset.fb = '1';
                        e.currentTarget.src = fb;
                        return;
                      }
                      e.currentTarget.style.display = 'none';
                      const fallback = e.currentTarget.nextElementSibling;
                      if (fallback) fallback.classList.remove('hidden');
                    }}
                  />
                ) : null}
                <span className={`text-xs font-semibold text-zinc-500 ${thumbSrc ? 'hidden' : ''}`}>
                  {(sub.name_en || '?')[0]}
                </span>
              </div>

              <div className="flex-1 min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <p className="text-xs font-semibold text-white truncate">{sub.name_en}</p>
                  {selectedCategory === 'All' && (
                    <span className="text-[9px] font-semibold px-1.5 py-0.5 rounded bg-white/5 border border-white/10 text-zinc-400">
                      {sub._category}
                    </span>
                  )}
                  {sub.hidden && (
                    <span className="text-[9px] font-semibold px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-amber-300">
                      Hidden
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2 mt-0.5 text-[11px] text-zinc-500">
                  {sub.name_bn && <span className="truncate">{sub.name_bn}</span>}
                  <span className="font-mono text-[10px] text-zinc-600">#{sub.id}</span>
                </div>
              </div>

              <span
                className={`text-[10px] font-semibold px-2 py-0.5 rounded-md border shrink-0 ${
                  productCount > 0
                    ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300'
                    : 'bg-white/5 border-white/10 text-zinc-500'
                }`}
              >
                {productCount} {productCount === 1 ? 'product' : 'products'}
              </span>

              <div className="flex items-center gap-1 shrink-0">
                {canReorder && (
                  <>
                    <button
                      type="button"
                      disabled={saving || idx === 0}
                      onClick={() => handleMove(sub._category, idx, -1)}
                      title="Move up"
                      className="p-1.5 rounded-md bg-white/5 hover:bg-white/10 text-zinc-400 hover:text-white disabled:opacity-30"
                    >
                      <ArrowUp size={13} />
                    </button>
                    <button
                      type="button"
                      disabled={saving || idx === displayedSubs.length - 1}
                      onClick={() => handleMove(sub._category, idx, 1)}
                      title="Move down"
                      className="p-1.5 rounded-md bg-white/5 hover:bg-white/10 text-zinc-400 hover:text-white disabled:opacity-30"
                    >
                      <ArrowDown size={13} />
                    </button>
                  </>
                )}

                <button
                  type="button"
                  disabled={saving}
                  onClick={() => handleToggleHidden(sub)}
                  title={sub.hidden ? 'Show on storefront' : 'Hide from storefront'}
                  className={`p-1.5 rounded-md border transition-colors ${
                    sub.hidden
                      ? 'bg-amber-500/15 border-amber-500/30 text-amber-300 hover:bg-amber-500/25'
                      : 'bg-white/5 border-transparent text-zinc-400 hover:text-white hover:bg-white/10'
                  }`}
                >
                  {sub.hidden ? <EyeOff size={13} /> : <Eye size={13} />}
                </button>

                <button
                  type="button"
                  onClick={() => handleStartEdit(sub, idx)}
                  title="Edit subcategory"
                  className="p-1.5 rounded-md bg-white/5 hover:bg-white/10 text-zinc-400 hover:text-white"
                >
                  <Pencil size={13} />
                </button>

                <button
                  type="button"
                  disabled={saving}
                  onClick={() => handleDelete(sub, productCount)}
                  title="Delete subcategory"
                  className="p-1.5 rounded-md bg-red-500/10 hover:bg-red-500/20 text-red-400"
                >
                  <Trash2 size={13} />
                </button>
              </div>
            </div>
          );
        })}

        {displayedSubs.length === 0 && (
          <div className="text-center py-12 rounded-xl border border-dashed border-white/10 bg-[#121215]/40 text-zinc-500">
            <Box size={28} className="mx-auto mb-2 text-zinc-700" />
            <p className="text-xs font-semibold">
              {search
                ? `No subcategories match "${search}"`
                : `No subcategories yet for ${selectedCategory}`}
            </p>
          </div>
        )}
      </div>

      {/* Add / Edit Subcategory Card */}
      <form
        id="subcat-editor-card"
        onSubmit={handleSaveForm}
        className="bg-[#121215] border border-white/10 rounded-2xl p-5 space-y-4"
      >
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-bold uppercase text-[#ce112d] tracking-wider">
            {editing ? `Edit Subcategory (#${editing.id})` : 'Add New Subcategory'}
          </h3>
          {editing && (
            <button
              type="button"
              onClick={() => resetForm()}
              className="text-[11px] font-semibold text-zinc-400 hover:text-white inline-flex items-center gap-1"
            >
              <X size={13} /> Cancel edit
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
          <div>
            <label className="text-[10px] font-bold uppercase text-zinc-500 tracking-wider block mb-1.5">
              Category
            </label>
            <select
              value={form.category}
              onChange={(e) => setForm((p) => ({ ...p, category: e.target.value }))}
              className="w-full h-10 bg-black/50 border border-white/10 rounded-xl px-3 text-xs text-white outline-none focus:border-[#ce112d]/60"
            >
              {TOP_CATEGORIES.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.en}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="text-[10px] font-bold uppercase text-zinc-500 tracking-wider block mb-1.5">
              English Name *
            </label>
            <input
              type="text"
              required
              value={form.name_en}
              onChange={(e) => setForm((p) => ({ ...p, name_en: e.target.value }))}
              placeholder="e.g. Saree"
              className="w-full h-10 bg-black/50 border border-white/10 rounded-xl px-3.5 text-xs text-white outline-none focus:border-[#ce112d]/60"
            />
          </div>

          <div>
            <label className="text-[10px] font-bold uppercase text-zinc-500 tracking-wider block mb-1.5">
              Bengali Name
            </label>
            <input
              type="text"
              value={form.name_bn}
              onChange={(e) => setForm((p) => ({ ...p, name_bn: e.target.value }))}
              placeholder="e.g. শাড়ি"
              className="w-full h-10 bg-black/50 border border-white/10 rounded-xl px-3.5 text-xs text-white outline-none focus:border-[#ce112d]/60"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5 items-start">
          <div className="md:col-span-2">
            <label className="text-[10px] font-bold uppercase text-zinc-500 tracking-wider block mb-1.5">
              Photo URL or Upload
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={form.image_url}
                onChange={(e) => setForm((p) => ({ ...p, image_url: e.target.value }))}
                placeholder="https://... or upload"
                className="flex-1 h-10 bg-black/50 border border-white/10 rounded-xl px-3.5 text-xs text-white outline-none focus:border-[#ce112d]/60"
              />
              <label
                className={`h-10 px-3.5 bg-white/5 border border-white/10 rounded-xl text-zinc-300 hover:text-white hover:bg-white/10 transition-colors cursor-pointer inline-flex items-center gap-1.5 text-xs font-semibold ${
                  uploading ? 'opacity-50 pointer-events-none' : ''
                }`}
              >
                <Upload size={14} />
                <span>{uploading ? 'Uploading…' : 'Upload'}</span>
                <input
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={handlePhotoUpload}
                />
              </label>
            </div>
            {form.image_url && (
              <div className="mt-2 flex items-center gap-2">
                <div className="w-10 h-10 rounded-lg overflow-hidden border border-white/15 bg-zinc-800">
                  <img
                    src={resolveSubcategoryImage({
                      id: editing?.id || form.id,
                      image_url: form.image_url,
                    })}
                    alt="Preview"
                    className="w-full h-full object-cover"
                    onError={(e) => {
                      e.currentTarget.style.opacity = '0.3';
                    }}
                  />
                </div>
                <span className="text-[11px] text-zinc-500 truncate max-w-xs">{form.image_url}</span>
              </div>
            )}
          </div>

          <div className="space-y-3">
            <div>
              <label className="text-[10px] font-bold uppercase text-zinc-500 tracking-wider block mb-1.5">
                Sort Order
              </label>
              <input
                type="number"
                value={form.sort_order}
                onChange={(e) =>
                  setForm((p) => ({ ...p, sort_order: parseInt(e.target.value, 10) || 0 }))
                }
                className="w-full h-10 bg-black/50 border border-white/10 rounded-xl px-3.5 text-xs text-white outline-none focus:border-[#ce112d]/60"
              />
            </div>

            <label className="flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={!form.hidden}
                onChange={(e) => setForm((p) => ({ ...p, hidden: !e.target.checked }))}
                className="w-4 h-4 accent-[#ce112d] rounded"
              />
              <span className="text-xs font-medium text-zinc-300">Visible on Storefront</span>
            </label>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 pt-1">
          <button
            type="submit"
            disabled={saving || uploading}
            className="h-10 px-6 bg-[#ce112d] hover:bg-[#b00e26] text-white text-xs font-bold uppercase tracking-wider rounded-xl transition-colors flex items-center gap-2 disabled:opacity-50"
          >
            <Save size={14} />
            {saving ? 'Saving…' : editing ? 'Save & Update' : 'Add Subcategory'}
          </button>
          {editing && (
            <button
              type="button"
              onClick={() => resetForm()}
              className="h-10 px-5 bg-white/5 border border-white/10 text-zinc-400 hover:text-white text-xs font-bold uppercase tracking-wider rounded-xl transition-colors hover:bg-white/10"
            >
              Cancel
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
