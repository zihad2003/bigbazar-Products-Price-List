import React, { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { X, ShoppingBag, Truck, CreditCard, Box, Check, Play, Image as ImageIcon, Share2, Award, Zap, AlertCircle, ShoppingCart, ChevronLeft } from 'lucide-react';
import { generateShareMessage } from '../../utils/messageTemplates';
import { calculatePrice } from '../../utils/pricing';
import { trackAddToCart } from '../../utils/analytics';
import ProductModalMedia from '../ProductModalMedia';
import AlertModal from './AlertModal';
import DeliveryModal from './DeliveryModal';
import { useCart } from '../../contexts/CartContext';
import { useLanguage } from '../../contexts/LanguageContext';

// Spring preset shared across all CTA buttons
const SPRING = { type: 'spring', stiffness: 450, damping: 28 };

const ProductModal = ({ product, flashSale, isOpen, onClose }) => {
  const navigate = useNavigate();
  const { t, language } = useLanguage();
  const { cartItems, addToCart } = useCart();
  const [showCartSuccess, setShowCartSuccess] = useState(false);
  const [currentImageIndex, setCurrentImageIndex] = useState(0);
  const [showDeliveryModal, setShowDeliveryModal] = useState(false);
  const [selectedSize, setSelectedSize] = useState('');
  const [selectedColor, setSelectedColor] = useState('');
  const [validationError, setValidationError] = useState('');
  const [showVideo, setShowVideo] = useState(false);
  const [showAlert, setShowAlert] = useState(false);
  const [quantity, setQuantity] = useState(1);

  useEffect(() => {
    if (isOpen && product) {
      const getValidOptions = (arr) => (arr || []).filter(item => {
        const name = typeof item === 'object' ? item.name : item;
        const isAvailable = typeof item === 'object' ? item.is_available !== false : true;
        return name && String(name).trim() !== '' && isAvailable;
      });

      const validColors = getValidOptions(product.available_colors);
      if (validColors.length === 1) setSelectedColor(typeof validColors[0] === 'object' ? validColors[0].name : validColors[0]);
      else setSelectedColor('');

      const validSizes = getValidOptions(product.available_sizes);
      if (validSizes.length === 1) setSelectedSize(typeof validSizes[0] === 'object' ? validSizes[0].name : validSizes[0]);
      else setSelectedSize('');

      setValidationError('');
      setCurrentImageIndex(0);
      setShowVideo(false);
      setQuantity(1);

      // Back button support: Push state when opening (only if not already pushed)
      if (window.history.state?.modal !== 'product') {
        window.history.pushState({ modal: 'product' }, '');
      }
    }
  }, [product, isOpen]);

  // Listen for back button to close
  useEffect(() => {
    const handlePopState = () => {
      if (isOpen) onClose();
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [isOpen, onClose]);

  const handleManualClose = () => {
    onClose();
    if (window.history.state?.modal === 'product') {
      window.history.back();
    }
  };

  // Stable master size list across all colors so switching colors never reorders sizes
  const selectedColorObj = useMemo(() => {
    if (!product || !selectedColor || !Array.isArray(product.available_colors)) return null;
    return product.available_colors.find(c => (typeof c === 'object' ? c.name : c) === selectedColor) || null;
  }, [product, selectedColor]);

  const masterSizes = useMemo(() => {
    if (!product) return [];
    const seen = new Set();
    const list = [];
    if (Array.isArray(product.available_colors)) {
      for (const c of product.available_colors) {
        if (c && Array.isArray(c.sizes)) {
          for (const s of c.sizes) {
            const name = typeof s === 'object' ? s.name : s;
            if (name && String(name).trim() !== '' && !seen.has(name)) {
              seen.add(name);
              list.push(s);
            }
          }
        }
      }
    }
    for (const s of (product.available_sizes || [])) {
      const name = typeof s === 'object' ? s.name : s;
      if (name && String(name).trim() !== '' && !seen.has(name)) {
        seen.add(name);
        list.push(s);
      }
    }
    return list;
  }, [product]);

  const activeSizes = useMemo(() => {
    if (!product) return [];
    const colorSizes = selectedColorObj && Array.isArray(selectedColorObj.sizes) && selectedColorObj.sizes.length > 0
      ? selectedColorObj.sizes
      : null;
    if (!colorSizes) {
      return masterSizes.length > 0 ? masterSizes : (product.available_sizes || []);
    }
    const colorMap = new Map();
    for (const s of colorSizes) {
      const name = typeof s === 'object' ? s.name : s;
      if (name) colorMap.set(name, s);
    }
    return masterSizes.map(masterEntry => {
      const name = typeof masterEntry === 'object' ? masterEntry.name : masterEntry;
      if (colorMap.has(name)) return colorMap.get(name);
      return typeof masterEntry === 'object'
        ? { ...masterEntry, is_available: false, stock: 0 }
        : { name: masterEntry, is_available: false, stock: 0 };
    });
  }, [product, selectedColorObj, masterSizes]);

  // Reset selectedSize if unavailable for the newly selected color
  useEffect(() => {
    if (selectedColor && activeSizes.length > 0 && selectedSize) {
      const sizeObj = activeSizes.find(s => (typeof s === 'object' ? s.name : s) === selectedSize);
      const isAvail = sizeObj && (typeof sizeObj === 'object' ? sizeObj.is_available !== false : true);
      if (!isAvail) setSelectedSize('');
    }
  }, [selectedColor, activeSizes, selectedSize]);

  if (!isOpen || !product) return null;

  const { price, originalPrice, hasDiscount } = calculatePrice(product, flashSale);
  const images = (product.images && Array.isArray(product.images) && product.images.length > 0)
    ? product.images
    : [product.image || product.image_url].filter(Boolean);

  const hasValidColors = product.available_colors?.some(c => {
    const name = typeof c === 'object' ? c.name : c;
    return name && String(name).trim() !== '';
  });
  const hasValidSizes = activeSizes.some(s => {
    const name = typeof s === 'object' ? s.name : s;
    return name && String(name).trim() !== '';
  });

  const handleAddToCart = () => {
    if (product.is_sold_out) return;
    if (hasValidColors && !selectedColor) { setValidationError('color'); return; }
    if (hasValidSizes && !selectedSize) { setValidationError('size'); return; }
    addToCart({ ...product, price }, selectedColor, selectedSize, quantity);
    trackAddToCart({ ...product, price }, quantity);
    setShowCartSuccess(true);
    setTimeout(() => setShowCartSuccess(false), 2000);
    setValidationError('');
  };

  const handleMainOrder = () => {
    if (product.is_sold_out) return;
    if (hasValidColors && !selectedColor) { setValidationError('color'); return; }
    if (hasValidSizes && !selectedSize) { setValidationError('size'); return; }
    setValidationError('');
    const params = new URLSearchParams({ product: String(product.id), qty: String(quantity) });
    if (selectedColor) params.set('color', selectedColor);
    if (selectedSize) params.set('size', selectedSize);
    navigate(`/checkout?${params.toString()}`);
    onClose();
  };

  const isInCart = cartItems.some(item =>
    item.id === product.id &&
    (item.selectedColor === selectedColor || (!item.selectedColor && !selectedColor)) &&
    (item.selectedSize === selectedSize || (!item.selectedSize && !selectedSize))
  );

  return (
    <AnimatePresence>
      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
        className="fixed inset-0 z-[1100] bg-white md:bg-black/60 md:backdrop-blur-xl flex items-center justify-center overflow-hidden"
      >
        <motion.div
          initial={{ x: "100%" }} animate={{ x: 0 }} exit={{ x: "100%" }}
          transition={{ type: "spring", damping: 30, stiffness: 200 }}
          className="relative w-full h-full md:h-auto md:max-h-[85vh] md:max-w-5xl bg-white md:rounded-[40px] overflow-y-auto no-scrollbar flex flex-col md:flex-row shadow-2xl"
        >
          {/* Mobile Sticky Header */}
          <div className="md:hidden sticky top-0 z-[1200] w-full bg-white/95 backdrop-blur-xl border-b border-neutral-100 flex items-center justify-between px-4 h-16 shrink-0">
             <button onClick={handleManualClose} className="p-3 -ml-2 text-neutral-800 active:scale-95 transition-all">
                <ChevronLeft size={24} />
             </button>
             <h1 className="text-sm font-black uppercase tracking-widest truncate max-w-[200px]">{product.name}</h1>
             <div className="w-10"></div>
          </div>

          <button onClick={handleManualClose} className="hidden md:flex absolute top-8 right-8 z-[1200] p-4 bg-black/5 rounded-full hover:bg-[#ce112d] hover:text-white transition-all shadow-sm">
             <X size={24} />
          </button>

          {/* Media Section */}
          <div className="w-full md:w-[48%] relative flex flex-col shrink-0 bg-neutral-50 overflow-hidden min-h-[40vh] md:min-h-0">
             <ProductModalMedia
                images={images}
                videoUrl={product.video_url}
                showVideo={showVideo}
                setShowVideo={setShowVideo}
                currentIndex={currentImageIndex}
                setIndex={setCurrentImageIndex}
             />

             {/* Photo/Video Toggle */}
             {product.video_url && (
               <div className="absolute bottom-6 left-1/2 -translate-x-1/2 flex items-center bg-white/90 backdrop-blur-md rounded-full p-1 shadow-2xl border border-neutral-200 z-[10]">
                 <button
                  onClick={() => setShowVideo(false)}
                  className={`flex items-center gap-2 px-4 md:px-6 py-2.5 rounded-full text-[9px] md:text-[10px] font-black uppercase tracking-widest transition-all ${!showVideo ? 'bg-[#ce112d] text-white' : 'text-neutral-500'}`}
                 >
                   <ImageIcon size={14} />
                   <span className="hidden sm:inline">{language === 'bn' ? 'ছবি দেখুন' : 'See Photo'}</span>
                   <span className="sm:hidden">{language === 'bn' ? 'ছবি' : 'Photo'}</span>
                 </button>
                 <button
                  onClick={() => setShowVideo(true)}
                  className={`flex items-center gap-2 px-4 md:px-6 py-2.5 rounded-full text-[9px] md:text-[10px] font-black uppercase tracking-widest transition-all ${showVideo ? 'bg-[#ce112d] text-white' : 'text-neutral-500'}`}
                 >
                   <Play size={14} />
                   <span className="hidden sm:inline">{language === 'bn' ? 'ভিডিও দেখুন' : 'See Video'}</span>
                   <span className="sm:hidden">{language === 'bn' ? 'ভিডিও' : 'Video'}</span>
                 </button>
               </div>
             )}

             <div className="absolute top-20 md:top-6 left-6 pointer-events-none flex flex-col gap-2 z-[20]">
                <span className="px-5 py-1.5 bg-[#ce112d] text-white text-[10px] font-black uppercase tracking-[0.2em] rounded-sm">
                  {language === 'bn' ? 'এক্সক্লুসিভ' : 'Selective'}
                </span>
             </div>
          </div>

          {/* Details Panel */}
          <div className="flex-1 p-6 md:p-12 lg:p-14 bg-white flex flex-col gap-8 md:gap-10">
            <div className="space-y-4">
               {/* Breadcrumb Path Tag */}
               <div className="flex items-center gap-2 text-[10px] md:text-xs font-black uppercase tracking-widest text-neutral-400">
                  <button type="button" onClick={handleManualClose} className="hover:text-black transition-colors">Home</button>
                  <span>/</span>
                  <span className="text-[#ce112d] font-bold">{product.category || 'Women'}</span>
                  <span>/</span>
                  <span className="text-neutral-700 truncate max-w-[180px] md:max-w-[280px] capitalize">{product.name}</span>
               </div>
               <h2 className="text-2xl md:text-5xl font-black text-neutral-900 italic leading-tight capitalize">{product.name}</h2>
               <div className="flex flex-wrap items-baseline gap-3">
                  <span className="text-2xl sm:text-3xl md:text-6xl font-black text-[#ce112d] italic whitespace-nowrap">Tk{price}</span>
                  {hasDiscount && (
                    <span className="text-base sm:text-lg md:text-xl text-neutral-400 line-through font-bold whitespace-nowrap">Tk{originalPrice}</span>
                  )}
               </div>
            </div>

            {/* Selection & Actions */}
            <div className="space-y-8">
               {/* Color Picker */}
               {hasValidColors && (
                 <div className="space-y-4">
                    <p className="text-[10px] font-black uppercase tracking-widest text-neutral-400">
                      {language === 'bn' ? 'কালার সিলেক্ট করুন' : 'Select Color'}
                    </p>
                    <div className="flex flex-wrap gap-3">
                       {product.available_colors?.filter(c => {
                         const name = typeof c === 'object' ? c.name : c;
                         return name && String(name).trim() !== '';
                       }).map((c, i) => {
                         const name = typeof c === 'object' ? c.name : c;
                         const hex = typeof c === 'object' ? c.hex : null;
                         const isColorAvail = typeof c === 'object' ? c.is_available !== false : true;
                         return (
                           <motion.button key={i}
                             onClick={() => { if (!isColorAvail) return; setSelectedColor(name); setValidationError(''); }}
                             whileHover={isColorAvail ? { scale: 1.04 } : {}}
                             whileTap={isColorAvail ? { scale: 0.95 } : {}}
                             transition={SPRING}
                             disabled={!isColorAvail}
                             className={`group relative flex items-center gap-3 px-4 py-2 border-[2px] rounded-xl transition-colors
                               ${selectedColor === name ? 'border-neutral-900 bg-neutral-900 text-white' : 'border-neutral-100 hover:border-neutral-200'}
                               ${!isColorAvail ? 'opacity-35 cursor-not-allowed' : ''}`}>
                             {hex && (
                               <span className="w-4 h-4 rounded-full border border-white/20 shadow-sm" style={{ backgroundColor: hex }}></span>
                             )}
                             <span className={`text-[10px] font-black uppercase tracking-widest ${!isColorAvail ? 'line-through' : ''}`}>{name}</span>
                             {selectedColor === name && <Check size={12} className="ml-1" />}
                           </motion.button>
                         );
                       })}
                    </div>
                 </div>
               )}

               {/* Size Picker */}
               {hasValidSizes && (
                 <div className="space-y-4">
                    <p className="text-[10px] font-black uppercase tracking-widest text-neutral-400">
                      {language === 'bn' ? 'সাইজ সিলেক্ট করুন' : 'Select Size'}
                    </p>
                    <div className="grid grid-cols-4 gap-2">
                       {activeSizes.filter(s => {
                         const name = typeof s === 'object' ? s.name : s;
                         return name && String(name).trim() !== '';
                       }).map((s, i) => {
                         const name = typeof s === 'object' ? s.name : s;
                         const isSizeAvail = typeof s === 'object' ? s.is_available !== false : true;
                         return (
                           <motion.button key={name || i}
                             onClick={() => { if (!isSizeAvail) return; setSelectedSize(name); setValidationError(''); }}
                             whileHover={isSizeAvail ? { scale: 1.06 } : {}}
                             whileTap={isSizeAvail ? { scale: 0.93 } : {}}
                             transition={SPRING}
                             disabled={!isSizeAvail}
                             className={`py-3 border-[2px] text-[10px] md:text-xs font-black tracking-widest transition-colors rounded-xl
                               ${selectedSize === name ? 'bg-neutral-900 text-white border-neutral-900 shadow-xl' : 'border-neutral-100 text-neutral-500'}
                               ${!isSizeAvail ? 'opacity-35 cursor-not-allowed line-through' : ''}`}>
                             {name}
                           </motion.button>
                         );
                       })}
                    </div>
                 </div>
               )}

               <div className="space-y-4 pt-4">
                 <AnimatePresence>
                   {validationError && (
                     <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="text-[#ce112d] text-[10px] font-bold uppercase tracking-widest flex items-center gap-2">
                       <AlertCircle size={14} /> {
                          validationError === 'size'
                            ? (language === 'bn' ? 'দয়া করে সাইজ বেছে নিন' : 'Please select size first')
                            : (language === 'bn' ? 'দয়া করে কালার বেছে নিন' : 'Please select color first')
                        }
                     </motion.div>
                   )}
                 </AnimatePresence>

                 {product.is_sold_out ? (
                   <div className="w-full py-5 bg-neutral-50 text-neutral-400 text-center rounded-2xl font-black uppercase tracking-widest text-xs">
                     {language === 'bn' ? 'স্টক নেই' : 'Currently Out of Stock'}
                   </div>
                 ) : (
                   <div className="flex flex-col gap-5">
                     {/* Quantity Selector */}
                     <div className="flex items-center justify-between p-2 bg-neutral-50 rounded-2xl border border-neutral-100">
                       <p className="pl-4 text-[10px] font-black uppercase tracking-widest text-neutral-400">
                         {language === 'bn' ? 'পরিমাণ' : 'Quantity'}
                       </p>
                       <div className="flex items-center gap-6 pr-2">
                         <motion.button
                           onClick={() => setQuantity(Math.max(1, quantity - 1))}
                           whileTap={{ scale: 0.9 }}
                           transition={SPRING}
                           className="w-10 h-10 rounded-xl bg-white border border-neutral-100 flex items-center justify-center text-neutral-900 hover:bg-neutral-900 hover:text-white transition-colors shadow-sm"
                         >
                           <span className="text-xl font-bold">-</span>
                         </motion.button>
                         <span className="text-base font-black text-neutral-900 w-4 text-center">{quantity}</span>
                         <motion.button
                           onClick={() => setQuantity(quantity + 1)}
                           whileTap={{ scale: 0.9 }}
                           transition={SPRING}
                           className="w-10 h-10 rounded-xl bg-white border border-neutral-100 flex items-center justify-center text-neutral-900 hover:bg-neutral-900 hover:text-white transition-colors shadow-sm"
                         >
                           <span className="text-xl font-bold">+</span>
                         </motion.button>
                       </div>
                     </div>

                     {/* CTA Buttons */}
                     <div className="flex flex-col gap-3">
                       {/* Order Now */}
                       <motion.button onClick={handleMainOrder}
                         whileHover={{ y: -2, boxShadow: '0 20px 40px rgba(206,17,45,0.25)' }}
                         whileTap={{ scale: 0.97 }}
                         transition={SPRING}
                         className="w-full py-5 bg-[#ce112d] text-white text-[11px] md:text-xs font-black uppercase tracking-[0.2em] rounded-2xl shadow-[0_15px_35px_rgba(206,17,45,0.15)]">
                         {language === 'bn' ? 'অর্ডার করুন' : 'Order Now'}
                       </motion.button>

                       {/* Add to Bag — animated label */}
                       <motion.button onClick={handleAddToCart}
                         whileHover={!isInCart && !showCartSuccess ? { y: -1 } : {}}
                         whileTap={{ scale: 0.97 }}
                         transition={SPRING}
                         className={`w-full py-5 border-2 text-[11px] md:text-xs font-black uppercase tracking-[0.2em] rounded-2xl transition-colors flex items-center justify-center gap-3
                           ${showCartSuccess
                             ? 'bg-emerald-50 border-emerald-400 text-emerald-600'
                             : isInCart
                               ? 'bg-neutral-100 border-neutral-100 text-[#ce112d]'
                               : 'border-neutral-900 text-neutral-900'}`}>
                         <AnimatePresence mode="wait">
                           {showCartSuccess ? (
                             <motion.span key="added" className="flex items-center gap-2"
                               initial={{ opacity: 0, scale: 0.7 }}
                               animate={{ opacity: 1, scale: 1 }}
                               exit={{ opacity: 0, scale: 0.7 }}
                               transition={{ type: 'spring', stiffness: 500, damping: 30 }}>
                               <Check size={18} strokeWidth={3} />
                               {language === 'bn' ? 'যোগ হয়েছে ✓' : 'Added! ✓'}
                             </motion.span>
                           ) : isInCart ? (
                             <motion.span key="inbag" className="flex items-center gap-2"
                               initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                               <Check size={18} />
                               {language === 'bn' ? 'ব্যাগে আছে' : 'In Bag'}
                             </motion.span>
                           ) : (
                             <motion.span key="add" className="flex items-center gap-2"
                               initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                               <ShoppingCart size={18} />
                               {language === 'bn' ? 'ব্যাগে যোগ করুন' : 'Add to Bag'}
                             </motion.span>
                           )}
                         </AnimatePresence>
                       </motion.button>
                     </div>
                   </div>
                 )}
               </div>
            </div>

            {/* Description */}
            <div className="space-y-3 pt-6 border-t border-neutral-100">
               <p className="text-[10px] font-black uppercase tracking-[0.3em] text-neutral-300">Description</p>
               <p className="text-sm leading-relaxed text-neutral-500 font-medium whitespace-pre-wrap">{product.description}</p>
            </div>

            {/* Service Grid */}
            <div className="grid grid-cols-2 gap-6 pt-10 pb-32 md:pb-12">
                {[
                  { icon: Truck, label: language === 'bn' ? 'ডেলিভারি' : 'Delivery', desc: language === 'bn' ? 'দ্রুত হোম ডেলিভারি' : 'Fast Shipping' },
                  { icon: Award, label: language === 'bn' ? 'কোয়ালিটি' : 'Quality', desc: language === 'bn' ? 'সেরা ফেব্রিক গ্যারান্টি' : 'Guaranteed' },
                  { icon: CreditCard, label: language === 'bn' ? 'নিরাপদ' : 'Safe', desc: language === 'bn' ? 'ক্যাশ অন ডেলিভারি' : 'Cash on Delivery' },
                  { icon: Zap, label: language === 'bn' ? 'সাপোর্ট' : 'Support', desc: language === 'bn' ? 'মেসেঞ্জার সহায়তা' : '24/7 Care' }
                ].map((item, i) => (
                  <div key={i} className="flex gap-4 items-center">
                    <div className="w-10 h-10 rounded-xl bg-neutral-50 flex items-center justify-center text-[#ce112d] shadow-sm">
                      <item.icon size={20} strokeWidth={2.5} />
                    </div>
                    <div>
                      <p className="text-[10px] font-black uppercase tracking-tight text-neutral-900 leading-tight">{item.label}</p>
                      <p className="text-[9px] text-neutral-400 font-medium">{item.desc}</p>
                    </div>
                  </div>
                ))}
            </div>
          </div>
        </motion.div>
      </motion.div>

      <DeliveryModal isOpen={showDeliveryModal} onClose={() => setShowDeliveryModal(false)} product={{ ...product, price, selectedColor, selectedSize, quantity }} selectedColor={selectedColor} selectedSize={selectedSize} />
      <AlertModal isOpen={showAlert} onClose={() => setShowAlert(false)} type="success" title="Copied!" message="Link copied to clipboard!" />

      {/* Cart success toast — only show when no other modal is on top */}
      <AnimatePresence>
        {showCartSuccess && !showDeliveryModal && !showAlert && (
          <motion.div initial={{ opacity: 0, y: 50 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 50 }}
            className="fixed bottom-10 left-1/2 -translate-x-1/2 z-[1210] bg-zinc-950 text-white px-8 py-4 rounded-[30px] flex items-center gap-4 shadow-2xl"
          >
            <Check size={18} strokeWidth={3} className="text-green-400" />
            <span className="text-[11px] font-black uppercase tracking-widest">{language === 'bn' ? 'ব্যাগে যোগ করা হয়েছে' : 'Added to bag!'}</span>
          </motion.div>
        )}
      </AnimatePresence>
    </AnimatePresence>
  );
};

export default ProductModal;
