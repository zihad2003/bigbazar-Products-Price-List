import { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Eye,
  Image as ImageIcon,
  LayoutGrid,
  Link2,
  Monitor,
  Plus,
  RotateCcw,
  Save,
  Smartphone,
  Trash2,
  Type,
} from 'lucide-react';
import { bigBazarApi } from '../../api/client';
import { getOptimizedUrl, mediaSizes } from '../../utils/media';

const FRAME_OPTIONS = [
  { id: 'auto', label: 'Standard (40%)', desc: '16:10 Mobile · 40% PC height', pcClass: 'h-[205px]', mobClass: 'aspect-[16/10]' },
  { id: 'slim', label: 'Slim Banner', desc: '16:9 Mobile · ~34% PC height', pcClass: 'h-[168px]', mobClass: 'aspect-[16/9]' },
  { id: 'fullscreen', label: 'Tall Editorial', desc: '16:9 PC · 4:5 Mobile showcase', pcClass: 'aspect-[16/9] max-h-[260px]', mobClass: 'aspect-[4/5] max-h-[210px]' },
];

const QUICK_LINKS = [
  { label: 'All Products', value: '/products' },
  { label: 'Women', value: '/products?category=Women' },
  { label: 'Men', value: '/products?category=Men' },
  { label: 'Sale', value: '/products?sale=true' },
];

function PreviewOverlay({ slide, compact = false }) {
  const hasOverlay = !!(slide?.title?.trim() || slide?.subtitle?.trim() || slide?.cta_text?.trim());
  if (!hasOverlay) {
    return (
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-black/25 to-transparent" />
    );
  }
  return (
    <>
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/70 via-black/20 to-transparent" />
      <div className={`absolute inset-x-0 z-[5] flex flex-col items-start ${compact ? 'bottom-5 px-3 gap-0.5' : 'bottom-6 px-5 gap-1'}`}>
        {slide.title?.trim() && (
          <p className={`font-extrabold text-white leading-tight drop-shadow-sm ${compact ? 'text-[11px] line-clamp-1' : 'text-sm line-clamp-1'}`}>
            {slide.title.trim()}
          </p>
        )}
        {slide.subtitle?.trim() && (
          <p className={`text-white/90 font-medium line-clamp-1 ${compact ? 'text-[9px]' : 'text-[11px]'}`}>
            {slide.subtitle.trim()}
          </p>
        )}
        {slide.cta_text?.trim() && (
          <span className={`mt-0.5 inline-flex items-center gap-1 rounded-full bg-[#ce112d] text-white font-bold ${compact ? 'px-2 py-0.5 text-[8px]' : 'px-3 py-1 text-[10px]'}`}>
            {slide.cta_text.trim()}
            <ArrowRight size={compact ? 8 : 10} />
          </span>
        )}
      </div>
    </>
  );
}

/**
 * Hero Banner & Slider Management UI with live PC + Mobile storefront preview.
 */
export default function HeroBannerManager({
  siteSettings,
  setSiteSettings,
  loading,
  setLoading,
  uploadStatus,
  uploadProgress,
  handleFileUpload,
  handleMobileSlideUpload,
  setAlertModal,
}) {
  const slides = Array.isArray(siteSettings.main_slides) ? siteSettings.main_slides : [];
  const aspectMode = siteSettings.slider_aspect || 'auto';
  const frameMeta = FRAME_OPTIONS.find((f) => f.id === aspectMode) || FRAME_OPTIONS[0];

  const [previewDevice, setPreviewDevice] = useState('split'); // 'split' | 'pc' | 'mobile'
  const [previewIndex, setPreviewIndex] = useState(0);
  const [expandedCopyIdx, setExpandedCopyIdx] = useState(null);

  useEffect(() => {
    if (slides.length > 0 && previewIndex >= slides.length) {
      setPreviewIndex(0);
    }
  }, [slides.length, previewIndex]);

  const activeSlide = slides[previewIndex] || slides[0] || null;

  const updateSlide = (idx, patch) => {
    const updated = [...slides];
    updated[idx] = { ...updated[idx], ...patch };
    setSiteSettings((prev) => ({ ...prev, main_slides: updated }));
  };

  const moveSlide = (idx, dir) => {
    const target = idx + dir;
    if (target < 0 || target >= slides.length) return;
    const updated = [...slides];
    [updated[idx], updated[target]] = [updated[target], updated[idx]];
    setSiteSettings((prev) => ({ ...prev, main_slides: updated }));
    setPreviewIndex(target);
  };

  const deleteSlide = (idx) => {
    const updated = slides.filter((_, i) => i !== idx);
    setSiteSettings((prev) => ({ ...prev, main_slides: updated }));
    if (previewIndex >= updated.length) {
      setPreviewIndex(Math.max(0, updated.length - 1));
    }
  };

  const handleSave = async () => {
    setLoading(true);
    try {
      const { error: aspectErr } = await bigBazarApi
        .from('site_settings')
        .upsert({ key: 'slider_aspect', value: aspectMode }, { onConflict: 'key' });
      const { error } = await bigBazarApi
        .from('site_settings')
        .upsert({ key: 'main_slides', value: slides }, { onConflict: 'key' });
      if (aspectErr || error) {
        setAlertModal({
          isOpen: true,
          title: 'Error',
          message: (error || aspectErr).message,
          type: 'error',
        });
      } else {
        setAlertModal({
          isOpen: true,
          title: 'Live!',
          message: 'Hero banner layout and slides saved.',
          type: 'success',
        });
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <section className="lg:col-span-2 order-2 rounded-xl border border-white/10 bg-[#111113] p-4 md:p-5 space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-white">Hero Banner &amp; Slider</h3>
          <p className="text-xs text-zinc-500 mt-0.5">
            Manage storefront hero banners with live Desktop &amp; Mobile preview
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="h-7 px-2.5 inline-flex items-center rounded-md bg-black/40 border border-white/10 text-[11px] font-medium text-zinc-400">
            {slides.length} {slides.length === 1 ? 'slide' : 'slides'}
          </span>
          <button
            type="button"
            disabled={loading}
            onClick={handleSave}
            className="inline-flex items-center gap-1.5 bg-[#ce112d] hover:bg-[#b00e26] px-4 h-8 rounded-lg text-xs font-semibold text-white disabled:opacity-50 transition-colors"
          >
            {loading ? <RotateCcw size={13} className="animate-spin" /> : <Save size={13} />}
            <span>{loading ? 'Saving...' : 'Save Banner'}</span>
          </button>
        </div>
      </div>

      {/* Live Preview Stage */}
      <div className="rounded-xl border border-white/10 bg-black/40 p-3.5 md:p-4 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-white">
              <Eye size={14} className="text-[#ce112d]" />
              Live Storefront Preview
            </span>
            {slides.length > 0 && (
              <div className="flex items-center gap-1 ml-1">
                {slides.map((_, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => setPreviewIndex(idx)}
                    className={`h-6 px-2 rounded-md text-[10px] font-bold transition-colors ${
                      previewIndex === idx
                        ? 'bg-[#ce112d] text-white'
                        : 'bg-white/5 text-zinc-400 hover:text-white'
                    }`}
                  >
                    #{idx + 1}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="inline-flex rounded-lg bg-black/60 border border-white/10 p-0.5">
            {[
              { id: 'split', label: 'Both', icon: <LayoutGrid size={12} /> },
              { id: 'pc', label: 'PC', icon: <Monitor size={12} /> },
              { id: 'mobile', label: 'Mobile', icon: <Smartphone size={12} /> },
            ].map((mode) => (
              <button
                key={mode.id}
                type="button"
                onClick={() => setPreviewDevice(mode.id)}
                className={`h-7 px-2.5 rounded-md text-[11px] font-semibold inline-flex items-center gap-1.5 transition-colors ${
                  previewDevice === mode.id
                    ? 'bg-[#ce112d] text-white'
                    : 'text-zinc-400 hover:text-white'
                }`}
              >
                {mode.icon}
                <span>{mode.label}</span>
              </button>
            ))}
          </div>
        </div>

        {!activeSlide ? (
          <div className="py-12 text-center rounded-xl border border-dashed border-white/10 text-zinc-500 space-y-1.5">
            <ImageIcon size={26} className="mx-auto text-zinc-600" />
            <p className="text-xs font-medium">No slides yet — upload a desktop banner below to preview</p>
          </div>
        ) : (
          <div
            className={`grid gap-4 items-start ${
              previewDevice === 'split' ? 'grid-cols-1 xl:grid-cols-12' : 'grid-cols-1'
            }`}
          >
            {/* Desktop (PC) Mockup */}
            {(previewDevice === 'split' || previewDevice === 'pc') && (
              <div className={previewDevice === 'split' ? 'xl:col-span-8' : ''}>
                <div className="flex items-center justify-between mb-1.5 px-1">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-zinc-300">
                    <Monitor size={12} className="text-[#ce112d]" />
                    Desktop / PC View
                  </span>
                  <span className="text-[10px] text-zinc-500">
                    {frameMeta.label} · {activeSlide.image_fit === 'contain' ? 'Contain' : 'Cover'} ({activeSlide.object_position || 'center'})
                  </span>
                </div>

                <div className="rounded-xl border border-white/15 bg-white overflow-hidden shadow-lg">
                  {/* Mini Storefront Navbar */}
                  <div className="h-9 px-4 border-b border-zinc-200 flex items-center justify-between bg-white">
                    <span className="text-[11px] font-black tracking-tight text-zinc-900">
                      BIG<span className="text-[#ce112d]">BAZAR</span>
                    </span>
                    <div className="flex items-center gap-3 text-[9px] font-semibold text-zinc-500">
                      <span>Men</span>
                      <span>Women</span>
                      <span>Kids</span>
                    </div>
                    <span className="px-2 py-0.5 rounded bg-[#ce112d] text-white text-[8px] font-bold">
                      BAG
                    </span>
                  </div>

                  {/* Hero Frame */}
                  <div className="p-2.5 bg-white">
                    <div className={`relative w-full overflow-hidden rounded-2xl bg-zinc-100 ring-1 ring-black/5 ${frameMeta.pcClass}`}>
                      <img
                        src={getOptimizedUrl(activeSlide.image, mediaSizes.banner)}
                        alt={activeSlide.title || 'Desktop Preview'}
                        className={`w-full h-full ${activeSlide.image_fit === 'contain' ? 'object-contain bg-neutral-100' : 'object-cover'}`}
                        style={{ objectPosition: activeSlide.object_position || 'top' }}
                        onError={(e) => {
                          if (activeSlide.image && e.currentTarget.src !== activeSlide.image) {
                            e.currentTarget.src = activeSlide.image;
                          }
                        }}
                      />
                      <PreviewOverlay slide={activeSlide} />

                      {slides.length > 1 && (
                        <>
                          <button
                            type="button"
                            onClick={() => setPreviewIndex((previewIndex - 1 + slides.length) % slides.length)}
                            className="absolute left-2 top-1/2 -translate-y-1/2 w-6 h-6 rounded-full bg-white/90 text-zinc-800 flex items-center justify-center shadow"
                          >
                            <ChevronLeft size={13} />
                          </button>
                          <button
                            type="button"
                            onClick={() => setPreviewIndex((previewIndex + 1) % slides.length)}
                            className="absolute right-2 top-1/2 -translate-y-1/2 w-6 h-6 rounded-full bg-white/90 text-zinc-800 flex items-center justify-center shadow"
                          >
                            <ChevronRight size={13} />
                          </button>
                          <div className="absolute bottom-2 left-1/2 -translate-x-1/2 flex items-center gap-1 px-2 py-0.5 rounded-full bg-black/25">
                            {slides.map((_, idx) => (
                              <span
                                key={idx}
                                className={`rounded-full ${idx === previewIndex ? 'w-3.5 h-1 bg-white' : 'w-1 h-1 bg-white/60'}`}
                              />
                            ))}
                          </div>
                        </>
                      )}
                    </div>

                    {/* Mini below-the-fold stub */}
                    <div className="mt-2.5 grid grid-cols-4 gap-2 px-1 opacity-55">
                      {[1, 2, 3, 4].map((n) => (
                        <div key={n} className="h-7 rounded-lg bg-zinc-100 border border-zinc-200/70" />
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Mobile Mockup */}
            {(previewDevice === 'split' || previewDevice === 'mobile') && (
              <div className={previewDevice === 'split' ? 'xl:col-span-4 flex flex-col items-center' : 'flex flex-col items-center'}>
                <div className="w-full max-w-[250px] flex items-center justify-between mb-1.5 px-1">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-zinc-300">
                    <Smartphone size={12} className="text-[#ce112d]" />
                    Mobile View
                  </span>
                  <span className={`text-[10px] font-medium ${activeSlide.mobile_image ? 'text-emerald-400' : 'text-amber-400'}`}>
                    {activeSlide.mobile_image ? 'Custom Mobile' : 'Uses PC Image'}
                  </span>
                </div>

                <div className="w-full max-w-[250px] rounded-[24px] border-[3px] border-zinc-700 bg-white overflow-hidden shadow-xl">
                  {/* Phone Status + Navbar */}
                  <div className="h-8 px-3 border-b border-zinc-200 flex items-center justify-between bg-white">
                    <span className="text-[10px] font-black text-zinc-900">
                      BIG<span className="text-[#ce112d]">BAZAR</span>
                    </span>
                    <div className="w-4 h-4 rounded bg-zinc-100 border border-zinc-200 flex flex-col items-center justify-center gap-[2px]">
                      <span className="w-2 h-[1.5px] bg-[#ce112d]" />
                      <span className="w-2 h-[1.5px] bg-[#ce112d]" />
                    </div>
                  </div>

                  {/* Mobile Hero Frame */}
                  <div className="p-2 bg-white">
                    <div className={`relative w-full overflow-hidden rounded-xl bg-zinc-100 ring-1 ring-black/5 ${frameMeta.mobClass}`}>
                      <img
                        src={getOptimizedUrl(
                          activeSlide.mobile_image || activeSlide.image,
                          activeSlide.mobile_image ? mediaSizes.bannerMobile : mediaSizes.banner
                        )}
                        alt={activeSlide.title || 'Mobile Preview'}
                        className={`w-full h-full ${(activeSlide.mobile_image_fit || activeSlide.image_fit) === 'contain' ? 'object-contain bg-neutral-100' : 'object-cover'}`}
                        style={{
                          objectPosition: activeSlide.mobile_object_position || activeSlide.object_position || 'top',
                          ...(Number(activeSlide.mobile_scale) && Number(activeSlide.mobile_scale) !== 1
                            ? {
                                transform: `scale(${Number(activeSlide.mobile_scale)})`,
                                transformOrigin: activeSlide.mobile_object_position || activeSlide.object_position || 'top',
                              }
                            : {}),
                        }}
                        onError={(e) => {
                          const raw = activeSlide.mobile_image || activeSlide.image;
                          if (raw && e.currentTarget.src !== raw) e.currentTarget.src = raw;
                        }}
                      />
                      <PreviewOverlay slide={activeSlide} compact />

                      {slides.length > 1 && (
                        <div className="absolute bottom-1.5 left-1/2 -translate-x-1/2 flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-black/25">
                          {slides.map((_, idx) => (
                            <span
                              key={idx}
                              className={`rounded-full ${idx === previewIndex ? 'w-3 h-1 bg-white' : 'w-1 h-1 bg-white/60'}`}
                            />
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Mini mobile cards below banner */}
                    <div className="mt-2 grid grid-cols-2 gap-1.5 opacity-60">
                      {[1, 2].map((n) => (
                        <div key={n} className="h-14 rounded-lg bg-zinc-100 border border-zinc-200/70" />
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Frame Size Mode & Size Guide */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 items-start">
        <div className="space-y-2">
          <p className="text-xs font-medium text-zinc-400">Banner Frame Height</p>
          <div className="grid grid-cols-3 gap-2">
            {FRAME_OPTIONS.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setSiteSettings((prev) => ({ ...prev, slider_aspect: m.id }))}
                className={`rounded-lg border px-2.5 py-2 text-left transition-colors ${
                  aspectMode === m.id
                    ? 'bg-[#ce112d] border-[#ce112d] text-white'
                    : 'bg-black/30 text-zinc-300 hover:text-white border-white/10'
                }`}
              >
                <span className="block text-[11px] font-semibold leading-tight">{m.label}</span>
                <span className={`block text-[10px] mt-1 leading-tight ${aspectMode === m.id ? 'text-white/85' : 'text-zinc-500'}`}>
                  {m.desc}
                </span>
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-2">
          <p className="text-xs font-medium text-zinc-400">Recommended Image Sizes</p>
          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-lg border border-[#ce112d]/30 bg-[#ce112d]/5 px-3 py-2">
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-white">
                <Monitor size={13} className="text-[#ce112d]" />
                <span>Single Image (PC + Mobile)</span>
              </div>
              <p className="mt-1 text-xs font-semibold text-white">1920×960 (2:1) or 1920×1080 (16:9)</p>
              <p className="text-[10px] text-zinc-400">Keep text/faces in center 70% safe zone</p>
            </div>
            <div className="rounded-lg border border-white/10 bg-black/30 px-3 py-2">
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-300">
                <Smartphone size={13} className="text-[#ce112d]" />
                <span>Separate Mobile (Optional)</span>
              </div>
              <p className="mt-1 text-xs font-semibold text-white">1200×750 (16:10)</p>
              <p className="text-[10px] text-zinc-500">Only if mobile needs a different layout</p>
            </div>
          </div>
        </div>
      </div>

      {/* Slides Editor Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {slides.map((slide, i) => {
          const isPreviewing = previewIndex === i;
          const copyOpen = expandedCopyIdx === i;
          const hasLink = !!(slide.button_link || slide.product_id);

          return (
            <div
              key={slide.id || i}
              className={`rounded-xl border overflow-hidden transition-colors ${
                isPreviewing
                  ? 'bg-black/45 border-[#ce112d]/50'
                  : 'bg-black/30 border-white/10'
              }`}
            >
              {/* Slide Top Bar */}
              <div className="px-3 py-2 border-b border-white/10 flex items-center justify-between gap-2 bg-white/[0.02]">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="h-6 px-2 inline-flex items-center rounded-md bg-[#ce112d]/15 text-[#ce112d] text-[11px] font-bold">
                    Slide #{i + 1}
                  </span>
                  {slide.width && slide.height && (
                    <span className="text-[10px] text-zinc-500 truncate">
                      {slide.width}×{slide.height}
                    </span>
                  )}
                  <span className={`text-[9px] font-semibold px-1.5 py-0.5 rounded ${hasLink ? 'bg-emerald-500/15 text-emerald-300' : 'bg-white/5 text-zinc-500'}`}>
                    {hasLink ? 'Linked' : 'No Link'}
                  </span>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => setPreviewIndex(i)}
                    className={`h-7 px-2 rounded-md text-[10px] font-semibold inline-flex items-center gap-1 ${
                      isPreviewing
                        ? 'bg-[#ce112d] text-white'
                        : 'bg-white/5 text-zinc-300 hover:bg-white/10'
                    }`}
                    title="Preview this slide above"
                  >
                    <Eye size={11} />
                    {isPreviewing ? 'Viewing' : 'Preview'}
                  </button>
                  <button
                    type="button"
                    disabled={i === 0}
                    onClick={() => moveSlide(i, -1)}
                    className="w-7 h-7 inline-flex items-center justify-center bg-white/5 text-white rounded-md hover:bg-white/15 disabled:opacity-30"
                    title="Move earlier"
                  >
                    <ArrowUp size={13} />
                  </button>
                  <button
                    type="button"
                    disabled={i >= slides.length - 1}
                    onClick={() => moveSlide(i, 1)}
                    className="w-7 h-7 inline-flex items-center justify-center bg-white/5 text-white rounded-md hover:bg-white/15 disabled:opacity-30"
                    title="Move later"
                  >
                    <ArrowDown size={13} />
                  </button>
                  <button
                    type="button"
                    onClick={() => deleteSlide(i)}
                    className="w-7 h-7 inline-flex items-center justify-center bg-red-500/10 text-red-400 rounded-md hover:bg-[#ce112d] hover:text-white"
                    title="Delete slide"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>

              {/* Desktop & Mobile Thumbnails */}
              <div className="p-3 space-y-3">
                <div className="grid grid-cols-3 gap-2.5">
                  <div className="col-span-2 space-y-1">
                    <span className="text-[10px] font-medium text-zinc-400 flex items-center gap-1">
                      <Monitor size={11} className="text-[#ce112d]" /> Desktop Image
                    </span>
                    <div
                      onClick={() => setPreviewIndex(i)}
                      className="relative aspect-[16/7] rounded-lg overflow-hidden bg-black border border-white/10 cursor-pointer"
                    >
                      <img
                        src={slide.image}
                        alt={`Slide ${i + 1}`}
                        className={`w-full h-full ${slide.image_fit === 'contain' ? 'object-contain' : 'object-cover'}`}
                        style={{ objectPosition: slide.object_position || 'center' }}
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-medium text-zinc-400 flex items-center gap-1">
                        <Smartphone size={11} className="text-[#ce112d]" /> Mobile
                      </span>
                      {slide.mobile_image && (
                        <button
                          type="button"
                          onClick={() => {
                            const updated = [...slides];
                            delete updated[i].mobile_image;
                            delete updated[i].mobile_aspect_ratio;
                            delete updated[i].mobile_width;
                            delete updated[i].mobile_height;
                            setSiteSettings((prev) => ({ ...prev, main_slides: updated }));
                          }}
                          className="text-[10px] text-zinc-500 hover:text-[#ce112d]"
                        >
                          Remove
                        </button>
                      )}
                    </div>
                    {slide.mobile_image ? (
                      <label className="relative block aspect-[16/14] rounded-lg overflow-hidden bg-black border border-white/10 cursor-pointer group">
                        <img
                          src={slide.mobile_image}
                          alt="Mobile banner"
                          className="w-full h-full object-cover"
                        />
                        <span className="absolute inset-0 bg-black/55 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-[10px] font-semibold text-white">
                          Replace
                        </span>
                        <input
                          type="file"
                          className="hidden"
                          accept="image/*"
                          disabled={loading}
                          onChange={(e) => handleMobileSlideUpload(e, i)}
                        />
                      </label>
                    ) : (
                      <label className="flex flex-col items-center justify-center gap-1 aspect-[16/14] rounded-lg border border-dashed border-white/15 hover:border-[#ce112d]/50 bg-black/25 cursor-pointer text-zinc-400 hover:text-white text-center px-1">
                        <Plus size={14} className="text-[#ce112d]" />
                        <span className="text-[10px] font-medium leading-tight">Add mobile</span>
                        <input
                          type="file"
                          className="hidden"
                          accept="image/*"
                          disabled={loading}
                          onChange={(e) => handleMobileSlideUpload(e, i)}
                        />
                      </label>
                    )}
                  </div>
                </div>

                {/* Desktop Scaling Controls */}
                <div className="rounded-lg border border-white/10 bg-black/25 p-2.5 space-y-2">
                  <span className="text-[10px] font-semibold text-zinc-300 flex items-center gap-1.5">
                    <Monitor size={11} className="text-[#ce112d]" /> Desktop Scaling
                  </span>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <span className="text-[10px] font-medium text-zinc-500 block mb-1">Fit</span>
                      <div className="grid grid-cols-2 gap-1">
                        {[
                          { id: 'cover', label: 'Cover' },
                          { id: 'contain', label: 'Contain' },
                        ].map((fit) => {
                          const active = (slide.image_fit || 'cover') === fit.id;
                          return (
                            <button
                              key={fit.id}
                              type="button"
                              onClick={() => updateSlide(i, { image_fit: fit.id })}
                              className={`h-7 rounded-md text-[10px] font-semibold border transition-colors ${
                                active
                                  ? 'bg-[#ce112d]/20 border-[#ce112d]/50 text-white'
                                  : 'bg-black/30 border-white/10 text-zinc-400 hover:text-white'
                              }`}
                            >
                              {fit.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div>
                      <span className="text-[10px] font-medium text-zinc-500 block mb-1">Crop Focus</span>
                      <div className="grid grid-cols-3 gap-1">
                        {['top', 'center', 'bottom'].map((pos) => {
                          const active = (slide.object_position || 'top') === pos;
                          return (
                            <button
                              key={pos}
                              type="button"
                              onClick={() => updateSlide(i, { object_position: pos })}
                              className={`h-7 rounded-md text-[10px] font-semibold capitalize border transition-colors ${
                                active
                                  ? 'bg-[#ce112d]/20 border-[#ce112d]/50 text-white'
                                  : 'bg-black/30 border-white/10 text-zinc-400 hover:text-white'
                              }`}
                            >
                              {pos}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Mobile Scaling Controls (Independent from Desktop) */}
                <div className="rounded-lg border border-white/10 bg-black/25 p-2.5 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-semibold text-zinc-300 flex items-center gap-1.5">
                      <Smartphone size={11} className="text-[#ce112d]" /> Mobile Scaling
                    </span>
                    <span className="text-[10px] font-semibold text-zinc-400">
                      {Math.round((Number(slide.mobile_scale) || 1) * 100)}%
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <span className="text-[10px] font-medium text-zinc-500 block mb-1">Mobile Fit</span>
                      <div className="grid grid-cols-2 gap-1">
                        {[
                          { id: 'cover', label: 'Cover' },
                          { id: 'contain', label: 'Contain' },
                        ].map((fit) => {
                          const active = (slide.mobile_image_fit || slide.image_fit || 'cover') === fit.id;
                          return (
                            <button
                              key={fit.id}
                              type="button"
                              onClick={() => updateSlide(i, { mobile_image_fit: fit.id })}
                              className={`h-7 rounded-md text-[10px] font-semibold border transition-colors ${
                                active
                                  ? 'bg-[#ce112d]/20 border-[#ce112d]/50 text-white'
                                  : 'bg-black/30 border-white/10 text-zinc-400 hover:text-white'
                              }`}
                            >
                              {fit.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div>
                      <span className="text-[10px] font-medium text-zinc-500 block mb-1">Mobile Focus</span>
                      <div className="grid grid-cols-3 gap-1">
                        {['top', 'center', 'bottom'].map((pos) => {
                          const active = (slide.mobile_object_position || slide.object_position || 'top') === pos;
                          return (
                            <button
                              key={pos}
                              type="button"
                              onClick={() => updateSlide(i, { mobile_object_position: pos })}
                              className={`h-7 rounded-md text-[10px] font-semibold capitalize border transition-colors ${
                                active
                                  ? 'bg-[#ce112d]/20 border-[#ce112d]/50 text-white'
                                  : 'bg-black/30 border-white/10 text-zinc-400 hover:text-white'
                              }`}
                            >
                              {pos}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 pt-0.5">
                    <span className="text-[10px] font-medium text-zinc-500 shrink-0">Zoom</span>
                    <input
                      type="range"
                      min="0.8"
                      max="1.5"
                      step="0.05"
                      value={Number(slide.mobile_scale) || 1}
                      onChange={(e) => updateSlide(i, { mobile_scale: Number(e.target.value) })}
                      className="flex-1 accent-[#ce112d] h-1.5 cursor-pointer"
                    />
                    {Number(slide.mobile_scale) && Number(slide.mobile_scale) !== 1 && (
                      <button
                        type="button"
                        onClick={() => updateSlide(i, { mobile_scale: 1 })}
                        className="text-[10px] text-zinc-400 hover:text-white px-1.5 py-0.5 rounded bg-white/5"
                      >
                        Reset
                      </button>
                    )}
                  </div>
                </div>

                {/* Destination Link + Quick Presets */}
                <div className="space-y-1.5">
                  <label className="text-[10px] font-medium text-zinc-500 flex items-center gap-1">
                    <Link2 size={11} /> Click Destination Link
                  </label>
                  <input
                    value={slide.button_link || slide.product_id || ''}
                    placeholder="/products or product ID or full URL"
                    onChange={(e) =>
                      updateSlide(i, { button_link: e.target.value, product_id: e.target.value })
                    }
                    className="w-full bg-black/40 border border-white/10 h-9 px-3 rounded-lg text-xs text-zinc-200 placeholder:text-zinc-600 outline-none focus:border-[#ce112d]/50"
                  />
                  <div className="flex flex-wrap gap-1">
                    {QUICK_LINKS.map((ql) => (
                      <button
                        key={ql.value}
                        type="button"
                        onClick={() =>
                          updateSlide(i, { button_link: ql.value, product_id: ql.value })
                        }
                        className="px-2 py-0.5 rounded bg-white/5 hover:bg-white/10 border border-white/10 text-[10px] text-zinc-400 hover:text-white"
                      >
                        {ql.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Optional Overlay Text Toggle */}
                <div className="pt-1 border-t border-white/5">
                  <button
                    type="button"
                    onClick={() => setExpandedCopyIdx(copyOpen ? null : i)}
                    className="w-full flex items-center justify-between text-[11px] font-medium text-zinc-400 hover:text-white py-1"
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <Type size={12} className="text-[#ce112d]" />
                      Overlay Text &amp; CTA Button (Optional)
                    </span>
                    <ChevronDown
                      size={13}
                      className={`transition-transform ${copyOpen ? 'rotate-180' : ''}`}
                    />
                  </button>

                  {copyOpen && (
                    <div className="mt-2 space-y-2">
                      <input
                        value={slide.title || ''}
                        placeholder="Headline (leave blank if text is in image)"
                        onChange={(e) => updateSlide(i, { title: e.target.value })}
                        className="w-full bg-black/40 border border-white/10 h-8 px-2.5 rounded-lg text-xs text-white placeholder:text-zinc-600 outline-none focus:border-[#ce112d]/50"
                      />
                      <div className="grid grid-cols-2 gap-2">
                        <input
                          value={slide.subtitle || ''}
                          placeholder="Short subtitle"
                          onChange={(e) => updateSlide(i, { subtitle: e.target.value })}
                          className="w-full bg-black/40 border border-white/10 h-8 px-2.5 rounded-lg text-xs text-white placeholder:text-zinc-600 outline-none focus:border-[#ce112d]/50"
                        />
                        <input
                          value={slide.cta_text || ''}
                          placeholder="Button text (e.g. Shop Now)"
                          onChange={(e) => updateSlide(i, { cta_text: e.target.value })}
                          className="w-full bg-black/40 border border-white/10 h-8 px-2.5 rounded-lg text-xs text-white placeholder:text-zinc-600 outline-none focus:border-[#ce112d]/50"
                        />
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })}

        {/* Add New Slide Upload Box */}
        <label
          className={`md:col-span-2 flex items-center justify-center gap-2 h-12 rounded-xl border border-dashed transition-colors text-zinc-400 ${
            loading && uploadStatus !== 'idle'
              ? 'border-[#ce112d]/50 bg-[#ce112d]/5 cursor-not-allowed'
              : 'border-white/15 cursor-pointer bg-black/20 hover:border-[#ce112d]/40 hover:text-white'
          }`}
        >
          {loading && uploadStatus !== 'idle' ? (
            <div className="w-4 h-4 border-2 border-[#ce112d]/30 border-t-[#ce112d] rounded-full animate-spin" />
          ) : (
            <Plus size={16} className="text-[#ce112d]" />
          )}
          <span className="text-xs font-semibold">
            {loading && uploadStatus !== 'idle'
              ? uploadStatus === 'compressing'
                ? 'Compressing...'
                : `Uploading ${uploadProgress.current}/${uploadProgress.total}`
              : 'Add Desktop Banner Slide · 2400×1350 or 1920×800'}
          </span>
          <input
            type="file"
            className="hidden"
            accept="image/*"
            multiple
            disabled={loading}
            onChange={(e) => handleFileUpload(e, 'slider')}
          />
        </label>
      </div>
    </section>
  );
}
