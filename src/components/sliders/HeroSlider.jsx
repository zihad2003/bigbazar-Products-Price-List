import { useState, useEffect, useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { ArrowRight, ChevronLeft, ChevronRight } from 'lucide-react';
import { getOptimizedUrl, mediaSizes } from '../../utils/media';

/**
 * Standard hero banner frame proportions:
 * - auto: ~40% viewport height on desktop/tablet, balanced mobile height
 * - slim: compact ~35% banner
 * - fullscreen: taller editorial showcase
 */
export const HERO_FRAME_CLASS = {
  auto: 'aspect-[16/9] min-h-[190px] sm:aspect-[8/3] sm:min-h-[280px] sm:max-h-[460px]',
  slim: 'aspect-[16/9] min-h-[175px] sm:aspect-[3/1] sm:min-h-[220px] sm:max-h-[360px]',
  fullscreen: 'aspect-[4/5] sm:aspect-[16/9] max-h-[68vh] lg:max-h-[580px]',
};

export default function HeroSlider({ slides = [], aspectMode = 'auto' }) {
  const navigate = useNavigate();
  const [current, setCurrent] = useState(0);
  const [direction, setDirection] = useState(1);
  const [isPaused, setIsPaused] = useState(false);
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : false
  );

  const total = slides.length;
  const frameClass = HERO_FRAME_CLASS[aspectMode] || HERO_FRAME_CLASS.auto;

  // Keep current index in bounds if slides array shrinks
  useEffect(() => {
    if (total > 0 && current >= total) {
      setCurrent(0);
    }
  }, [total, current]);

  useEffect(() => {
    const handleResize = () => setIsMobile(window.innerWidth < 768);
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const goTo = useCallback((idx, dir) => {
    setDirection(dir);
    setCurrent(idx);
  }, []);

  const next = useCallback(() => {
    if (total <= 1) return;
    goTo((current + 1) % total, 1);
  }, [current, total, goTo]);

  const prev = useCallback(() => {
    if (total <= 1) return;
    goTo((current - 1 + total) % total, -1);
  }, [current, total, goTo]);

  useEffect(() => {
    if (!slides?.length) return;
    const firstSlide = slides[0];
    const targetUrl =
      isMobile && firstSlide?.mobile_image ? firstSlide.mobile_image : firstSlide?.image;
    if (!targetUrl) return;
    const url = getOptimizedUrl(
      targetUrl,
      isMobile ? mediaSizes.bannerMobile : mediaSizes.banner
    );
    if (!url) return;
    let link = document.querySelector("link[data-hero-preload='true']");
    if (!link) {
      link = document.createElement('link');
      link.rel = 'preload';
      link.as = 'image';
      link.setAttribute('data-hero-preload', 'true');
      link.setAttribute('fetchpriority', 'high');
      document.head.appendChild(link);
    }
    link.href = url;
  }, [slides, isMobile]);

  useEffect(() => {
    if (isPaused || total <= 1) return;
    const timer = setInterval(next, 5500);
    return () => clearInterval(timer);
  }, [next, isPaused, total]);

  const [touchStart, setTouchStart] = useState(null);
  const [touchMoved, setTouchMoved] = useState(false);

  const handleTouchStart = (e) => {
    setTouchStart(e.touches[0].clientX);
    setTouchMoved(false);
  };
  const handleTouchMove = () => setTouchMoved(true);
  const handleTouchEnd = (e) => {
    if (touchStart === null) return;
    const diff = touchStart - e.changedTouches[0].clientX;
    if (Math.abs(diff) > 50) {
      diff > 0 ? next() : prev();
    }
    setTouchStart(null);
  };

  const variants = useMemo(
    () => ({
      enter: (dir) => ({ x: dir > 0 ? '4%' : '-4%', opacity: 0 }),
      center: { x: 0, opacity: 1 },
      exit: (dir) => ({ x: dir > 0 ? '-4%' : '4%', opacity: 0 }),
    }),
    []
  );

  if (total === 0) return null;
  const slide = slides[current] || slides[0];

  const hasMobileImage = !!slide?.mobile_image;
  const activeImageUrl = isMobile && hasMobileImage ? slide.mobile_image : slide?.image;
  const activeOptimizedUrl = getOptimizedUrl(
    activeImageUrl,
    isMobile && hasMobileImage ? mediaSizes.bannerMobile : mediaSizes.banner
  );

  const handleBannerClick = () => {
    const link = slide.button_link || slide.product_id;
    if (!link) return;
    if (link.startsWith('http://') || link.startsWith('https://')) {
      window.open(link, '_blank', 'noopener');
    } else if (link.startsWith('/')) {
      navigate(link);
    } else {
      navigate(`/product/${link}`);
    }
  };

  const activeFit = isMobile
    ? (slide?.mobile_image_fit || slide?.image_fit || 'cover')
    : (slide?.image_fit || 'cover');
  const imageFitClass = activeFit === 'contain' ? 'object-contain bg-neutral-100' : 'object-cover';
  const objectPos = isMobile
    ? (slide?.mobile_object_position || slide?.object_position || 'top')
    : (slide?.object_position || 'top');
  const mobileScale = isMobile && Number(slide?.mobile_scale) > 0 ? Number(slide.mobile_scale) : 1;
  const isClickable = !!(slide?.button_link || slide?.product_id);
  const hasOverlayCopy = !!(slide?.title?.trim() || slide?.subtitle?.trim() || slide?.cta_text?.trim());

  return (
    <div
      className={`relative w-full overflow-hidden bg-zinc-100 group select-none ${frameClass}`}
      onMouseEnter={() => setIsPaused(true)}
      onMouseLeave={() => setIsPaused(false)}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
    >
      <AnimatePresence initial={false} custom={direction} mode="popLayout">
        <motion.div
          key={`${current}-${isMobile ? 'm' : 'd'}`}
          custom={direction}
          variants={variants}
          initial="enter"
          animate="center"
          exit="exit"
          transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
          className={`absolute inset-0 ${isClickable ? 'cursor-pointer' : 'cursor-default'}`}
          onClick={touchMoved ? undefined : handleBannerClick}
        >
          <picture className="absolute inset-0 w-full h-full block">
            {slide?.mobile_image && (
              <source
                media="(max-width: 767px)"
                srcSet={getOptimizedUrl(slide.mobile_image, mediaSizes.bannerMobile)}
              />
            )}
            <img
              src={activeOptimizedUrl}
              alt={slide?.title || 'Hero Banner'}
              className={`absolute inset-0 w-full h-full ${imageFitClass} select-none transition-transform duration-[1.1s] ease-out group-hover:scale-[1.015]`}
              style={{
                objectPosition: objectPos,
                ...(mobileScale !== 1 ? { transform: `scale(${mobileScale})`, transformOrigin: objectPos } : {}),
              }}
              loading={current === 0 ? 'eager' : 'lazy'}
              fetchpriority={current === 0 ? 'high' : 'auto'}
              decoding="async"
              draggable={false}
              onError={(e) => {
                if (activeImageUrl && e.currentTarget.src !== activeImageUrl) {
                  e.currentTarget.src = activeImageUrl;
                }
              }}
            />
          </picture>

          {/* Optional editorial copy overlay — only renders when admin sets title/subtitle/cta */}
          {hasOverlayCopy && (
            <>
              <div
                className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/70 via-black/25 to-transparent"
                aria-hidden
              />
              <div className="absolute inset-x-0 bottom-7 sm:bottom-9 px-5 sm:px-9 md:px-12 z-[6] flex flex-col items-start gap-1.5 max-w-2xl">
                {slide.title?.trim() && (
                  <h2 className="text-lg sm:text-2xl md:text-3xl font-extrabold text-white tracking-tight drop-shadow-sm leading-tight">
                    {slide.title.trim()}
                  </h2>
                )}
                {slide.subtitle?.trim() && (
                  <p className="text-xs sm:text-sm text-white/90 font-medium line-clamp-2 drop-shadow-sm">
                    {slide.subtitle.trim()}
                  </p>
                )}
                {slide.cta_text?.trim() && (
                  <span className="mt-1.5 inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#ce112d] text-white text-xs font-bold shadow-md">
                    {slide.cta_text.trim()}
                    <ArrowRight size={13} />
                  </span>
                )}
              </div>
            </>
          )}
        </motion.div>
      </AnimatePresence>

      {/* Subtle bottom scrim for pagination contrast */}
      {!hasOverlayCopy && (
        <div
          className="pointer-events-none absolute inset-x-0 bottom-0 h-14 sm:h-16 bg-gradient-to-t from-black/25 via-black/5 to-transparent z-[5]"
          aria-hidden
        />
      )}

      {total > 1 && (
        <>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              prev();
            }}
            className="absolute left-3 md:left-4 top-1/2 -translate-y-1/2 w-9 h-9 md:w-10 md:h-10 bg-white/90 hover:bg-white text-zinc-900 rounded-full flex items-center justify-center shadow-md transition-all opacity-0 group-hover:opacity-100 z-10 active:scale-95 hidden sm:flex"
            aria-label="Previous Slide"
          >
            <ChevronLeft size={19} strokeWidth={2.25} />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              next();
            }}
            className="absolute right-3 md:right-4 top-1/2 -translate-y-1/2 w-9 h-9 md:w-10 md:h-10 bg-white/90 hover:bg-white text-zinc-900 rounded-full flex items-center justify-center shadow-md transition-all opacity-0 group-hover:opacity-100 z-10 active:scale-95 hidden sm:flex"
            aria-label="Next Slide"
          >
            <ChevronRight size={19} strokeWidth={2.25} />
          </button>

          {/* Slide indicator dots */}
          <div className="absolute bottom-2.5 sm:bottom-3.5 left-1/2 -translate-x-1/2 flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-black/25 backdrop-blur-sm z-10">
            {slides.map((_, idx) => (
              <button
                key={idx}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  goTo(idx, idx > current ? 1 : -1);
                }}
                className={`transition-all duration-300 rounded-full ${
                  idx === current
                    ? 'w-6 h-1.5 bg-white shadow-sm'
                    : 'w-1.5 h-1.5 bg-white/60 hover:bg-white'
                }`}
                aria-label={`Go to slide ${idx + 1}`}
                aria-current={idx === current ? 'true' : undefined}
              />
            ))}
          </div>

          {!isPaused && (
            <div className="absolute bottom-0 left-0 right-0 h-[2px] bg-white/15 z-10">
              <motion.div
                key={`progress-${current}-${isMobile ? 'm' : 'd'}`}
                className="h-full bg-[#ce112d]"
                initial={{ width: '0%' }}
                animate={{ width: '100%' }}
                transition={{ duration: 5.5, ease: 'linear' }}
              />
            </div>
          )}
        </>
      )}
    </div>
  );
}
