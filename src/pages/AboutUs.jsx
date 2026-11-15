import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowLeft,
  MessageCircle,
  MapPin,
  Sparkles,
  ShieldCheck,
  Tag,
  Truck,
  HeartHandshake,
  Clock,
  Phone,
  Store,
  CheckCircle2,
} from 'lucide-react';
import { STORE, btnBase, bnFont } from '../components/EditorialShell';
import Reveal from '../components/Reveal';
import { bigBazarApi } from '../api/client';
import { getAllSubcategories, resolveSubcategoryImage } from '../data/categories';
import { getOptimizedUrl, mediaSizes } from '../utils/media';
import { useLanguage } from '../contexts/LanguageContext';

const ABOUT_MEDIA = {
  hero: '/img/about/showroom.jpg',
  bridal: '/img/about/biyer-sajani.jpg',
};

/** Image slot with elegant fallback gradient */
function PhotoSlot({ src, alt, aspect = 'aspect-[4/5]', className = '' }) {
  return (
    <div className={`relative overflow-hidden bg-[#E8E2D9] ${aspect} ${className}`}>
      {src ? (
        <img
          src={src}
          alt={alt}
          loading="lazy"
          decoding="async"
          className="absolute inset-0 w-full h-full object-cover transition-transform duration-700 ease-out hover:scale-105"
        />
      ) : (
        <div
          className="absolute inset-0 bg-gradient-to-br from-[#EDE7DC] via-[#E0D8CC] to-[#D2C8BA] flex items-center justify-center text-[#1F1D1B]/20"
          aria-hidden
        >
          <Store size={48} strokeWidth={1.25} />
        </div>
      )}
    </div>
  );
}

export default function AboutUs() {
  const { language } = useLanguage();
  const isEn = language === 'en';
  const [subcategoriesData, setSubcategoriesData] = useState(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { data } = await bigBazarApi.from('site_settings').select('*');
        if (cancelled || !data) return;
        if (data.subcategories && typeof data.subcategories === 'object') {
          setSubcategoriesData(data.subcategories);
          return;
        }
        if (Array.isArray(data)) {
          const settingsMap = {};
          data.forEach((row) => {
            if (row?.key) settingsMap[row.key] = row.value;
          });
          if (settingsMap.subcategories && typeof settingsMap.subcategories === 'object') {
            setSubcategoriesData(settingsMap.subcategories);
          }
        }
      } catch (_) {}
    })();
    return () => { cancelled = true; };
  }, []);

  const showcaseSubs = getAllSubcategories(subcategoriesData, 48);

  const stats = [
    {
      value: isEn ? '100K+' : '১ লক্ষ+',
      label: isEn ? 'Social Community' : 'সোশ্যাল পরিবার',
      sub: isEn ? 'Trusted followers & shoppers' : 'আস্থাশীল ফলোয়ার ও ক্রেতা',
    },
    {
      value: isEn ? '100% Fixed' : '১০০% ফিক্সড',
      label: isEn ? 'Honest Pricing' : 'স্বচ্ছ ও ন্যায্য মূল্য',
      sub: isEn ? 'No tiresome bargaining' : 'দরদামের ঝামেলামুক্ত কেনাকাটা',
    },
    {
      value: isEn ? '64 Districts' : '৬৪ জেলায়',
      label: isEn ? 'Nationwide Delivery' : 'ক্যাশ অন ডেলিভারি',
      sub: isEn ? 'Safe doorstep delivery' : 'দ্রুত ও নিরাপদ হোম ডেলিভারি',
    },
    {
      value: isEn ? 'Free Delivery' : 'ফ্রি ডেলিভারি',
      label: isEn ? 'Across Mirsarai' : 'মীরসরাই উপজেলায়',
      sub: isEn ? 'Zero shipping cost locally' : 'স্থানীয় অর্ডারে কোনো চার্জ নেই',
    },
  ];

  const pillars = [
    {
      icon: <ShieldCheck size={22} className="text-[#B3122B]" />,
      title: isEn ? 'Uncompromising Quality' : 'সেরা মানের নিশ্চয়তা',
      desc: isEn
        ? 'Every fabric, stitch, and design is hand-inspected to guarantee lasting color, durability, and comfort for your family.'
        : 'প্রতিটি সুতা, সেলাই ও ফিনিশিং আমরা নিজস্বভাবে যাচাই করি, যাতে আপনার পরিবার পায় টেকসই, আরামদায়ক ও নিখুঁত পোশাক।',
    },
    {
      icon: <Tag size={22} className="text-[#B3122B]" />,
      title: isEn ? 'Transparent Fixed Pricing' : 'স্বচ্ছ ফিক্সড প্রাইস পলিসি',
      desc: isEn
        ? 'No inflated price tags, no uncomfortable bargaining. Every customer enjoys our genuine best price with total peace of mind.'
        : 'অতিরিক্ত দাম হাঁকিয়ে দরদামের কোনো সুযোগ নেই। প্রতিটি ক্রেতার জন্য সমান, সৎ ও ন্যায্য মূল্য নির্ধারণ করাই আমাদের নীতি।',
    },
    {
      icon: <Store size={22} className="text-[#B3122B]" />,
      title: isEn ? 'Omnichannel Shopping' : 'শোরুম ও অনলাইন সুবিধা',
      desc: isEn
        ? 'Touch and try fabrics in our Baraiyarhat showroom, or order effortlessly online from anywhere in Bangladesh.'
        : 'বারইয়ারহাটের বৃহৎ শোরুমে এসে কাপড়ের মান পরখ করুন, অথবা ঘরে বসেই onlinebigbazar.com থেকে সহজে অর্ডার করুন।',
    },
    {
      icon: <Truck size={22} className="text-[#B3122B]" />,
      title: isEn ? 'Reliable Fast Shipping' : 'দ্রুত ও নিরাপদ ডেলিভারি',
      desc: isEn
        ? 'Carefully packaged parcels with full product inspection support upon Cash on Delivery delivery anywhere in the country.'
        : 'মীরসরাইতে ১-২ দিনে ফ্রি ডেলিভারি এবং দেশের প্রতিটি প্রান্তে বিশ্বস্ত ক্যাশ অন ডেলিভারি ও সহজে এক্সচেঞ্জের সুবিধা।',
    },
  ];

  return (
    <div
      className="about-page min-h-screen bg-[#FAF7F2] text-[#1F1D1B]"
      style={bnFont}
    >
      <div className="max-w-[1120px] mx-auto px-5 sm:px-8 pt-8 md:pt-12 pb-20 md:pb-28">
        {/* Navigation Breadcrumb */}
        <Link
          to="/"
          className={`${btnBase} text-[#5C574F] hover:text-[#1F1D1B] px-0 gap-1.5 mb-10 md:mb-14 min-h-[44px]`}
        >
          <ArrowLeft size={16} strokeWidth={1.75} />
          {isEn ? 'Back to Shop' : 'হোমে ফিরুন'}
        </Link>

        {/* 1. HERO SECTION */}
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-10 lg:gap-16 items-center">
          <Reveal>
            <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-[#B3122B]/10 text-[#B3122B] text-[11px] font-bold uppercase tracking-wider mb-5">
              <Sparkles size={13} />
              <span>{isEn ? 'Trusted Fashion Brand · Bariarhat' : 'বিশ্বস্ত ফ্যাশন ব্র্যান্ড · বারইয়ারহাট'}</span>
            </div>

            <h1
              className="text-[2.15rem] sm:text-[2.75rem] md:text-[3.35rem] leading-[1.18] font-bold tracking-tight text-[#1F1D1B] mb-6"
              style={bnFont}
            >
              {isEn ? (
                <>
                  One Destination. The Whole Family.{' '}
                  <span className="text-[#B3122B]">Fixed Price.</span>
                </>
              ) : (
                <>
                  এক ছাদের নিচে পুরো পরিবার।{' '}
                  <span className="text-[#B3122B]">ফিক্সড প্রাইস.</span>
                </>
              )}
            </h1>

            <p className="text-[16px] md:text-[17.5px] leading-[1.8] text-[#3D3A36] max-w-xl mb-8">
              {isEn
                ? 'Welcome to Big Bazar — Baraiyarhat’s hallmark fashion landmark at Jomidar Plaza (2nd Floor), Mirsarai, Chattogram. Founded on uncompromised quality, genuine hospitality, and complete price transparency, we bring you curated collections for weddings, festivals, and everyday elegance. Shop in-store or order online with equal confidence.'
                : 'চট্টগ্রামের মীরসরাই, বারইয়ারহাটের জমিদার প্লাজা (২য় তলা)-এর শীর্ষস্থানীয় ফ্যাশন শোরুম Big Bazar। দরদামের ক্লান্তি ও অসততা দূর করে—সততা, স্বচ্ছতা ও প্রিমিয়াম কাপড়ের নিশ্চয়তা নিয়ে আমরা সাজিয়েছি পুরো পরিবারের ফ্যাশন। শোরুমে এসে দেখুন অথবা অনলাইনে অর্ডার করুন—একই মান, একই বিশ্বাস।'}
            </p>

            <div className="flex flex-wrap gap-3">
              <a
                href={STORE.whatsappUrl}
                target="_blank"
                rel="noopener noreferrer"
                className={`${btnBase} bg-[#B3122B] text-[#FAF7F2] hover:bg-[#961022] shadow-sm`}
              >
                <MessageCircle size={18} strokeWidth={1.75} />
                {isEn ? 'WhatsApp Consultation' : 'WhatsApp-এ কথা বলুন'}
              </a>
              <a
                href={STORE.mapsUrl}
                target="_blank"
                rel="noopener noreferrer"
                className={`${btnBase} border border-[#1F1D1B]/20 text-[#1F1D1B] hover:border-[#1F1D1B]/50 bg-white/60`}
              >
                <MapPin size={18} strokeWidth={1.75} />
                {isEn ? 'Showroom on Google Maps' : 'শোরুমের লোকেশন দেখুন'}
              </a>
            </div>
          </Reveal>

          <Reveal className="lg:pl-4">
            <PhotoSlot
              src={ABOUT_MEDIA.hero}
              alt="Big Bazar বারইয়ারহাট শোরুম — জমিদার প্লাজা"
              aspect="aspect-[4/3] lg:aspect-[5/4]"
              className="w-full max-w-md mx-auto lg:max-w-none rounded-2xl shadow-lg border border-[#1F1D1B]/10"
            />
          </Reveal>
        </section>

        {/* 2. STATS & TRUST BADGES */}
        <Reveal className="mt-16 md:mt-24">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 p-6 sm:p-8 bg-white/70 rounded-2xl border border-[#1F1D1B]/10 shadow-xs">
            {stats.map((stat, idx) => (
              <div key={idx} className="text-center p-3">
                <p
                  className="text-2xl sm:text-3xl md:text-4xl font-extrabold text-[#B3122B] mb-1"
                  style={bnFont}
                >
                  {stat.value}
                </p>
                <p className="text-[14px] font-bold text-[#1F1D1B] leading-tight mb-0.5">{stat.label}</p>
                <p className="text-[11px] text-[#5C574F]">{stat.sub}</p>
              </div>
            ))}
          </div>
        </Reveal>

        {/* 3. BRAND ETHOS / PULL QUOTE */}
        <Reveal className="mt-16 md:mt-24 max-w-3xl mx-auto text-center px-4">
          <span className="text-[#B3122B] text-4xl leading-none font-serif select-none">“</span>
          <blockquote
            className="text-[1.35rem] sm:text-[1.65rem] md:text-[1.85rem] leading-[1.6] font-medium text-[#1F1D1B] -mt-3 mb-4"
            style={bnFont}
          >
            {isEn
              ? 'With the trust of over 100,000 families across social media and our showroom, we are committed to making premium fashion honest, accessible, and joyful.'
              : 'এক লক্ষেরও বেশি সোশ্যাল ফলোয়ার ও পরিবারের আস্থা নিয়ে আমরা প্রতিদিন প্রতিটি প্রজন্মকে সৎ ও আধুনিক পোশাকে সাজাতে সাহায্য করি।'}
          </blockquote>
          <p className="text-[13px] font-bold uppercase tracking-widest text-[#5C574F]">
            — Big Bazar Family · Baraiyarhat
          </p>
        </Reveal>

        {/* 4. CORE VALUES / PILLARS */}
        <section className="mt-16 md:mt-24">
          <Reveal className="text-center max-w-xl mx-auto mb-10 md:mb-14">
            <p className="text-[12px] font-bold uppercase tracking-[0.2em] text-[#B3122B] mb-2">
              {isEn ? 'Our Core Values' : 'আমাদের মূল ভিত্তি'}
            </p>
            <h2 className="text-2xl sm:text-3xl md:text-4xl font-bold text-[#1F1D1B]" style={bnFont}>
              {isEn ? 'Why Shoppers Choose Big Bazar' : 'যে কারণে বিগ বাজারে আস্থা রাখবেন'}
            </h2>
          </Reveal>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
            {pillars.map((item, idx) => (
              <Reveal key={idx}>
                <div className="h-full p-6 bg-white/80 rounded-2xl border border-[#1F1D1B]/10 hover:border-[#B3122B]/30 hover:shadow-md transition-all flex flex-col justify-between">
                  <div>
                    <div className="w-12 h-12 rounded-xl bg-[#B3122B]/10 flex items-center justify-center mb-5">
                      {item.icon}
                    </div>
                    <h3 className="text-[17px] font-bold text-[#1F1D1B] mb-2 leading-snug" style={bnFont}>
                      {item.title}
                    </h3>
                    <p className="text-[14px] leading-[1.7] text-[#5C574F]">{item.desc}</p>
                  </div>
                </div>
              </Reveal>
            ))}
          </div>
        </section>

        {/* 5. FEATURED SIGNATURE: বিয়ের সাজনি */}
        <section className="mt-16 md:mt-24 -mx-5 sm:-mx-8 px-5 sm:px-8 py-14 md:py-20 bg-[#B3122B]/[0.05] border-y border-[#B3122B]/15">
          <div className="max-w-[1120px] mx-auto grid grid-cols-1 lg:grid-cols-2 gap-10 lg:gap-14 items-center">
            <Reveal>
              <PhotoSlot
                src={ABOUT_MEDIA.bridal}
                alt="বিয়ের সাজনি — Big Bazar ব্রাইডাল কালেকশন"
                aspect="aspect-[4/5]"
                className="w-full max-w-md mx-auto lg:max-w-none rounded-2xl shadow-xl border border-[#B3122B]/20"
              />
            </Reveal>
            <Reveal>
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-[#B3122B] text-white text-[11px] font-bold uppercase tracking-wider mb-4">
                <Sparkles size={12} />
                <span>{isEn ? 'Signature Bridal Heritage' : 'সিগনেচার ওয়েডিং লাউঞ্জ'}</span>
              </div>
              <h2
                className="text-3xl md:text-4xl lg:text-5xl font-bold text-[#1F1D1B] mb-5 leading-tight"
                style={bnFont}
              >
                {isEn ? 'Biyer Sajani (বিয়ের সাজনি)' : 'বিয়ের সাজনি'}
              </h2>
              <p className="text-[16px] md:text-[17.5px] leading-[1.8] text-[#3D3A36] mb-6">
                {isEn
                  ? 'Your dream wedding wardrobe under one roof. From traditional Jamdani, Katan, and heavy zardozi bridal sarees to contemporary party lehengas, as well as groom sherwanis, premium punjabis, blazers, and matching sets.'
                  : 'বিয়ের শুভলগ্নে কনে ও বরের পূর্ণাঙ্গ সাজ এক জায়গায়। ঐতিহ্যবাহী জামদানি, কাতান, জর্জেট, টিস্যু ও স্টোন ওয়ার্ক ব্রাইডাল শাড়ি থেকে স্টাইলিশ লেহেঙ্গা, গাউন এবং বরের শেরওয়ানি, প্রিমিয়াম পাঞ্জাবি ও ব্লেজার—আমাদের সমৃদ্ধ ওয়েডিং কালেকশন।'}
              </p>
              <div className="space-y-2.5 mb-7">
                {[
                  isEn ? 'Dedicated bridal consultation & color matching' : 'কনে ও বরের ম্যাচিং কালার সেট ও সাইজ গাইডেন্স',
                  isEn ? 'Pre-order & trial assistance at showroom' : 'শোরুমে সরাসরি ট্রায়াল ও এক্সক্লুসিভ বুকিং সুবিধা',
                  isEn ? 'WhatsApp personalized photo showcase' : 'হোয়াটসঅ্যাপে সরাসরি লাইভ ফটো ও ভিডিও সাপোর্ট',
                ].map((point, pIdx) => (
                  <div key={pIdx} className="flex items-center gap-2.5 text-[14.5px] font-medium text-[#1F1D1B]">
                    <CheckCircle2 size={16} className="text-[#B3122B] shrink-0" />
                    <span>{point}</span>
                  </div>
                ))}
              </div>
              <a
                href={STORE.whatsappUrl}
                target="_blank"
                rel="noopener noreferrer"
                className={`${btnBase} bg-[#B3122B] text-[#FAF7F2] hover:bg-[#961022] shadow-sm`}
              >
                <MessageCircle size={18} strokeWidth={1.75} />
                {isEn ? 'Ask on WhatsApp' : 'WhatsApp-এ ছবি ও স্টক জানুন'}
              </a>
            </Reveal>
          </div>
        </section>

        {/* 6. SUBCATEGORIES SHOWCASE */}
        <section className="mt-16 md:mt-24">
          <Reveal>
            <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-8 md:mb-10">
              <div>
                <p className="text-[12px] font-bold uppercase tracking-[0.2em] text-[#B3122B] mb-2">
                  {isEn ? 'Department Highlights' : 'এক ছাদের নিচে যা পাবেন'}
                </p>
                <h2
                  className="text-2xl md:text-3xl lg:text-4xl font-bold text-[#1F1D1B]"
                  style={bnFont}
                >
                  {isEn ? 'Explore Our Curated Departments' : 'আমাদের প্রতিটি কালেকশন অন্বেষণ করুন'}
                </h2>
              </div>
              <Link
                to="/products"
                className="text-xs font-bold uppercase tracking-wider text-[#B3122B] hover:text-[#961022] inline-flex items-center gap-1.5 transition-colors"
              >
                <span>{isEn ? 'View all products' : 'সব প্রোডাক্ট দেখুন'}</span>
                <span>→</span>
              </Link>
            </div>
          </Reveal>

          {showcaseSubs.length === 0 ? (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
              {Array.from({ length: 4 }).map((_, i) => (
                <div
                  key={i}
                  className="aspect-[3/4] rounded-xl bg-[#E8E2D9] animate-pulse"
                  aria-hidden
                />
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-4">
              {showcaseSubs.map((sub) => {
                const label = isEn
                  ? (sub.name_en || sub.name_bn || sub.id)
                  : (sub.name_bn || sub.name_en || sub.id);
                const imgSrc = resolveSubcategoryImage(sub);
                const cat = sub._category;
                const to =
                  cat && cat !== 'All'
                    ? `/products?category=${encodeURIComponent(cat)}&subcategory=${encodeURIComponent(sub.id)}`
                    : `/products?subcategory=${encodeURIComponent(sub.id)}`;

                return (
                  <Reveal key={sub.id}>
                    <Link
                      to={to}
                      className="group relative block overflow-hidden rounded-xl bg-[#E8E2D9] aspect-[3/4] shadow-xs hover:shadow-md transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-[#B3122B]/50"
                    >
                      {imgSrc ? (
                        <img
                          src={getOptimizedUrl(imgSrc, mediaSizes.subcat)}
                          alt={label}
                          loading="lazy"
                          decoding="async"
                          width={280}
                          height={360}
                          className="absolute inset-0 w-full h-full object-cover transition-transform duration-700 ease-out group-hover:scale-108"
                        />
                      ) : (
                        <div
                          className="absolute inset-0 bg-gradient-to-br from-[#EDE7DC] via-[#DDD5C8] to-[#C9BFB0] flex items-center justify-center"
                          aria-hidden
                        >
                          <span className="text-3xl font-bold text-[#1F1D1B]/25">
                            {(label || '?')[0]}
                          </span>
                        </div>
                      )}
                      <div className="absolute inset-0 bg-gradient-to-t from-[#1F1D1B]/85 via-[#1F1D1B]/20 to-transparent" />
                      <p className="absolute bottom-0 left-0 right-0 p-3 sm:p-4 text-[14px] sm:text-[15px] font-bold text-[#FAF7F2] leading-snug drop-shadow-sm">
                        {label}
                      </p>
                    </Link>
                  </Reveal>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* 7. PROMISE STATEMENT — Full bleed dark section */}
      <section className="bg-[#1F1D1B] text-[#FAF7F2]">
        <div className="max-w-[1120px] mx-auto px-5 sm:px-8 py-16 md:py-24">
          <Reveal>
            <div className="flex items-center gap-2 text-[12px] font-bold uppercase tracking-[0.2em] text-[#B3122B] mb-4">
              <HeartHandshake size={16} />
              <span>{isEn ? 'Our Guarantee' : 'আমাদের প্রতিশ্রুতি'}</span>
            </div>
            <p
              className="text-2xl sm:text-3xl md:text-4xl font-semibold leading-[1.4] mb-5 max-w-2xl"
              style={bnFont}
            >
              {isEn
                ? 'Authentic products. Fair transparent prices. Friendly, dependable service.'
                : 'মানসম্মত পণ্য, সৎ ও পরিষ্কার দাম, দ্রুত এবং নির্ভরযোগ্য সার্ভিস।'}
            </p>
            <p className="text-[16px] md:text-[17.5px] leading-[1.8] text-[#D4CFC6] max-w-2xl">
              {isEn
                ? 'Enjoy Free Home Delivery across Mirsarai Upazila on all orders. For the rest of Bangladesh, enjoy fast, insured Cash on Delivery with full parcel checking support.'
                : 'মীরসরাই উপজেলায় যেকোনো অনলাইন অর্ডারে হোম ডেলিভারি সম্পূর্ণ ফ্রি। চট্টগ্রাম ও ঢাকা সহ সারাদেশের ৬৪ জেলায় দ্রুত ক্যাশ অন ডেলিভারি সুবিধা।'}
            </p>
          </Reveal>
        </div>
      </section>

      {/* 8. VISIT OUR SHOWROOM CTA */}
      <section className="bg-[#FAF7F2]">
        <div className="max-w-[1120px] mx-auto px-5 sm:px-8 py-16 md:py-24">
          <Reveal>
            <div className="p-8 sm:p-12 bg-white rounded-3xl border border-[#1F1D1B]/10 shadow-sm max-w-4xl mx-auto">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-8">
                <div className="space-y-4 max-w-lg">
                  <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-[#B3122B]/10 text-[#B3122B] text-xs font-bold uppercase tracking-wider">
                    <Store size={14} />
                    <span>{isEn ? 'Flagship Store' : 'প্রধান শোরুম'}</span>
                  </div>
                  <h2 className="text-2xl sm:text-3xl md:text-4xl font-bold text-[#1F1D1B]" style={bnFont}>
                    {isEn ? 'Visit Big Bazar Showroom' : 'সরাসরি শোরুমে আসুন'}
                  </h2>
                  <p className="text-[15px] sm:text-[16px] text-[#3D3A36] leading-relaxed flex items-start gap-2.5">
                    <MapPin size={18} strokeWidth={2} className="text-[#B3122B] shrink-0 mt-1" />
                    <span>{isEn ? STORE.addressEn : STORE.address}</span>
                  </p>
                  <p className="text-[14px] text-[#5C574F] flex items-center gap-2.5">
                    <Clock size={16} strokeWidth={2} className="text-[#B3122B] shrink-0" />
                    <span>{isEn ? STORE.hoursEn : STORE.hours}</span>
                  </p>
                  <p className="text-[14px] text-[#5C574F] flex items-center gap-2.5">
                    <Phone size={16} strokeWidth={2} className="text-[#B3122B] shrink-0" />
                    <a href={STORE.helplineTel} className="hover:text-[#B3122B] font-semibold transition-colors">
                      {STORE.helpline}
                    </a>
                  </p>
                </div>

                <div className="flex flex-col sm:flex-row md:flex-col gap-3 shrink-0">
                  <a
                    href={STORE.mapsUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={`${btnBase} bg-[#B3122B] text-[#FAF7F2] hover:bg-[#961022] shadow-sm`}
                  >
                    <MapPin size={18} strokeWidth={1.75} />
                    {isEn ? 'Open in Google Maps' : 'Google Maps-এ দেখুন'}
                  </a>
                  <a
                    href={STORE.whatsappUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={`${btnBase} border border-[#1F1D1B]/20 text-[#1F1D1B] hover:border-[#1F1D1B]/45 bg-transparent`}
                  >
                    <MessageCircle size={18} strokeWidth={1.75} />
                    {isEn ? 'Message on WhatsApp' : 'WhatsApp-এ যোগাযোগ'}
                  </a>
                </div>
              </div>
            </div>
          </Reveal>
        </div>
      </section>
    </div>
  );
}
