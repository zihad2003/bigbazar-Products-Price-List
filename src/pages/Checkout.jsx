import React, { useState, useEffect, useRef } from 'react';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { ArrowLeft, Truck, MapPin, CreditCard, AlertCircle, ShoppingBag, User, Phone, Home, Copy, Check, Package, Gift, Mail } from 'lucide-react';
import { bigBazarApi, API_URL, getCustomerToken } from '../api/client';
import { allDistricts, formatLocation, getDeliveryInfo, localityName, matchLocality, placeLabel } from '../data/bdLocations';
import { localityOptionList, localityPrompt } from '../components/LocalityOptions';
import PlaceSelect from '../components/PlaceSelect';
import { useCart } from '../contexts/CartContext';
import { useAuth } from '../contexts/AuthContext';
import { useLanguage } from '../contexts/LanguageContext';
import { trackInitiateCheckout, trackPurchase } from '../utils/analytics';
import { reportCheckout, reportShopperOrder, flushShopperActivity, rotateShopperId } from '../utils/shopperActivity';
import { getOptimizedUrl } from '../utils/media';
import { PRESET_SWATCHES, COLOR_MAP } from '../utils/colorNames';
import { isValidBdPhone, normalizeBdPhone } from '../utils/phone';
import { rememberGuestOrder } from '../utils/guestOrders';

const getItemImage = (item) => {
    if (item.selectedColor && Array.isArray(item.available_colors)) {
        const matched = item.available_colors.find(c => {
            const name = typeof c === 'object' ? c.name : c;
            return name && String(name).trim().toLowerCase() === String(item.selectedColor).trim().toLowerCase();
        });
        if (matched && typeof matched === 'object' && (matched.image || matched.image_url)) {
            return matched.image || matched.image_url;
        }
    }
    return item.image_url || item.image || (Array.isArray(item.images) ? item.images[0] : null);
};

const getItemColorHex = (item) => {
    if (!item.selectedColor) return null;
    if (Array.isArray(item.available_colors)) {
        const matched = item.available_colors.find(c => {
            const name = typeof c === 'object' ? c.name : c;
            return name && String(name).trim().toLowerCase() === String(item.selectedColor).trim().toLowerCase();
        });
        if (matched && typeof matched === 'object' && matched.hex) {
            return matched.hex;
        }
    }
    const colorLower = item.selectedColor.trim().toLowerCase();
    const preset = PRESET_SWATCHES.find(s => s.en.toLowerCase() === colorLower || s.bn.toLowerCase() === colorLower);
    if (preset) return preset.hex;
    const mapped = COLOR_MAP.find(m => m.en.toLowerCase() === colorLower || m.bn.toLowerCase() === colorLower);
    return mapped ? mapped.hex : null;
};

export default function Checkout() {
    const { t, language } = useLanguage();
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    const { cartItems, cartTotal, clearCart } = useCart();
    const { user, isLoggedIn, updatePhone } = useAuth();

    const productIdQuery = searchParams.get('product');
    const colorQuery = searchParams.get('color') || '';
    const sizeQuery = searchParams.get('size') || '';
    const qtyQuery = parseInt(searchParams.get('qty') || '1', 10);

    const [singleProduct, setSingleProduct] = useState(null);
    const [loadingProduct, setLoadingProduct] = useState(false);
    const [error, setError] = useState('');
    const [fieldError, setFieldError] = useState('');
    const errorRef = useRef(null);
    const fieldRefs = useRef({});
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [copied, setCopied] = useState(false);
    const [formData, setFormData] = useState({
        name: '',
        phone: '',
        email: '',
        address: '',
        district: '',
        upazila: '',
        senderNumber: '',
        note: '',
        paymentMethod: 'cod',
        isGift: false,
        recipientName: '',
        recipientPhone: '',
    });

    const bKashNumber = "01857045449";

    // Fetch product detail if direct checkout
    useEffect(() => {
        if (productIdQuery) {
            setLoadingProduct(true);
            bigBazarApi.from('products').select('*').eq('id', productIdQuery)
                .then(({ data, error }) => {
                    const prod = Array.isArray(data) ? data[0] : data;
                    if (prod) {
                        setSingleProduct(prod);
                    } else if (error) {
                        // Fetch/server failure — NOT a real 404; the product may still exist.
                        setError(language === 'bn'
                            ? "পণ্য লোড করতে সমস্যা হচ্ছে। ইন্টারনেট সংযোগ চেক করে পেজটি রিলোড করুন।"
                            : "Could not load the product. Please check your connection and reload the page.");
                    } else {
                        setError(language === 'bn' ? "পণ্যটি পাওয়া যায়নি।" : "Product not found.");
                    }
                })
                .catch(() => {
                    setError(language === 'bn' ? "পণ্য লোড করতে ব্যর্থ হয়েছে।" : "Failed to load product.");
                })
                .finally(() => {
                    setLoadingProduct(false);
                });
        }
    }, [productIdQuery, language]);

    // Determine checkout items
    const items = productIdQuery
        ? (singleProduct ? [{
            ...singleProduct,
            quantity: qtyQuery,
            selectedColor: colorQuery,
            selectedSize: sizeQuery
        }] : [])
        : cartItems;

    const subtotal = productIdQuery
        ? (singleProduct ? parseFloat(singleProduct.price) * qtyQuery : 0)
        : cartTotal;

    const needsLocality = Boolean(formData.district);
    const areaReady = Boolean(formData.district && formData.upazila);

    const deliveryInfo = areaReady
        ? getDeliveryInfo(formData.district, localityName(formData.upazila))
        : null;

    const deliveryCharge = deliveryInfo?.charge ?? 0;
    const finalTotal = subtotal + deliveryCharge;
    const isExclusiveOrder = items.some(item => item.is_exclusive);
    const advanceAmount = isExclusiveOrder ? 500 : (deliveryInfo?.advance ?? deliveryCharge);
    const isConfirmationFee = !isExclusiveOrder && deliveryCharge === 0 && advanceAmount > 0;

    const checkoutTrackedRef = useRef(false);
    const advanceOkRef = useRef(false);
    const [advancePrompt, setAdvancePrompt] = useState(null);
    useEffect(() => {
        if (!checkoutTrackedRef.current && items.length > 0) {
            checkoutTrackedRef.current = true;
            trackInitiateCheckout(items, subtotal);
            reportCheckout({
                source: productIdQuery ? 'buy_now' : 'cart',
                items,
                phone: formData.phone,
                name: formData.name,
            });
        }
    }, [items, subtotal]);

    const itemsRef = useRef(items);
    itemsRef.current = items;
    const itemKey = items.map((item) => `${item.id}:${item.quantity}`).join('|');
    useEffect(() => {
        if (!itemKey) return;
        reportCheckout({
            source: productIdQuery ? 'buy_now' : 'cart',
            items: itemsRef.current,
            phone: formData.phone,
            name: formData.name,
            form: {
                address: formData.address,
                district: formData.district,
                upazila: formData.upazila,
                note: formData.note,
                paymentMethod: formData.paymentMethod,
                senderNumber: formData.senderNumber,
                isGift: formData.isGift,
                recipientName: formData.recipientName,
                recipientPhone: formData.recipientPhone,
            },
        });
    }, [
        formData.name,
        formData.phone,
        formData.isGift,
        formData.recipientName,
        formData.recipientPhone,
        formData.address,
        formData.district,
        formData.upazila,
        formData.note,
        formData.paymentMethod,
        formData.senderNumber,
        productIdQuery,
        itemKey,
    ]);

    const detailsFilled = useRef(false);
    useEffect(() => {
        if (!isLoggedIn || detailsFilled.current) return undefined;
        detailsFilled.current = true;
        const tidyPhone = (raw) => {
            let d = String(raw || '').replace(/\D/g, '');
            if (d.startsWith('880') && d.length >= 13) d = `0${d.slice(3)}`;
            else if (d.startsWith('88') && d.length === 13) d = `0${d.slice(2)}`;
            return d;
        };
        const token = getCustomerToken();
        (async () => {
            let name = user?.name || '';
            let phone = tidyPhone(user?.phone || '');
            let address = '';
            let district = '';
            let upazila = '';
            try {
                const base = (!API_URL || API_URL === '/') ? '' : String(API_URL).replace(/\/$/, '');
                const res = await fetch(`${base}/api/account/orders?limit=5`, {
                    headers: token ? { Authorization: `Bearer ${token}` } : {},
                });
                const json = await res.json().catch(() => ({}));
                const last = (Array.isArray(json.data) ? json.data : []).find((o) => o?.customer_address || o?.customer_name);
                if (last) {
                    name = last.customer_name || name;
                    phone = tidyPhone(last.customer_phone) || phone;
                    const [street, loc] = String(last.customer_address || '').split('|').map((s) => s.trim());
                    address = street || '';
                    const bits = String(loc || '').split(',').map((s) => s.trim()).filter(Boolean);
                    if (bits.length >= 2) {
                        upazila = bits[0];
                        district = bits[bits.length - 1];
                    } else if (bits.length === 1) {
                        district = bits[0];
                    }
                }
            } catch (_) {}
            const districtOk = allDistricts.includes(district) ? district : '';
            const upazilaOk = matchLocality(districtOk, upazila);
            setFormData((prev) => ({
                ...prev,
                name: prev.name || name,
                phone: prev.phone || phone,
                email: prev.email || user?.email || '',
                address: prev.address || address,
                district: prev.district || districtOk,
                upazila: prev.upazila || upazilaOk,
            }));
        })();
        return undefined;
    }, [isLoggedIn, user]);

    const handleInputChange = (e) => {
        const { name, value, type, checked } = e.target;
        if (type === 'checkbox' && name === 'isGift') {
            setFormData(prev => ({
                ...prev,
                isGift: checked,
                ...(checked ? {} : { recipientName: '', recipientPhone: '' }),
            }));
        } else if (name === 'phone' || name === 'senderNumber' || name === 'recipientPhone') {
            setFormData(prev => ({ ...prev, [name]: value.replace(/[^0-9+]/g, '') }));
        } else {
            setFormData(prev => ({ ...prev, [name]: value }));
        }
        if (error) setError('');
        if (fieldError) setFieldError('');
    };

    const markField = (name) => (node) => {
        fieldRefs.current[name] = node;
    };

    const showFieldError = (name, message) => {
        setFieldError(name);
        setError(message);
        requestAnimationFrame(() => {
            const node = fieldRefs.current[name];
            if (!node) return;
            const top = node.getBoundingClientRect().top + window.scrollY - 96;
            window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
            const focusable = node.matches?.('input, textarea, button')
                ? node
                : node.querySelector('input, textarea, button');
            focusable?.focus?.({ preventScroll: true });
        });
    };

    useEffect(() => {
        if (error && !fieldError) {
            errorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
    }, [error, fieldError]);

    const handleCopyNumber = () => {
        navigator.clipboard.writeText(bKashNumber);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
    };

    const validateBDNumber = (number) => isValidBdPhone(number);

    const handleConfirmOrder = async () => {
        if (items.length === 0) {
            setFieldError('');
            setError(language === 'bn' ? "আপনার ব্যাগটি খালি আছে। কিছু পণ্য ব্যাগে যুক্ত করুন।" : "Your shopping bag is empty. Please add items to proceed.");
            return;
        }
        if (!String(formData.name || '').trim()) {
            showFieldError('name', language === 'bn' ? "আপনার নাম লিখুন।" : "Please enter your name.");
            return;
        }
        if (!String(formData.phone || '').trim()) {
            showFieldError('phone', language === 'bn' ? "মোবাইল নম্বর লিখুন।" : "Please enter your phone number.");
            return;
        }
        if (!validateBDNumber(formData.phone)) {
            showFieldError('phone', language === 'bn' ? "সঠিক মোবাইল নাম্বার দিন (যেমন: 017XXXXXXXX)।" : "Please enter a valid phone number.");
            return;
        }
        if (!formData.district) {
            showFieldError('district', language === 'bn' ? "অনুগ্রহ করে আপনার জেলা নির্বাচন করুন।" : "Please select your district.");
            return;
        }
        if (needsLocality && !formData.upazila) {
            showFieldError('upazila', language === 'bn' ? "অনুগ্রহ করে উপজেলা বা থানা নির্বাচন করুন।" : "Please select an upazila or thana.");
            return;
        }
        if (!String(formData.address || '').trim()) {
            showFieldError('address', language === 'bn'
                ? (formData.isGift ? "প্রাপকের বাসা, রোড, মহল্লার ঠিকানা লিখুন।" : "বাসা, রোড, মহল্লার ঠিকানা লিখুন।")
                : (formData.isGift ? "Please enter the recipient's house address." : "Please enter your house address."));
            return;
        }
        if (formData.isGift) {
            if (!String(formData.recipientName || '').trim()) {
                showFieldError('recipientName', language === 'bn' ? "প্রাপকের নাম লিখুন।" : "Please enter the recipient's name.");
                return;
            }
            if (!String(formData.recipientPhone || '').trim()) {
                showFieldError('recipientPhone', language === 'bn' ? "প্রাপকের মোবাইল নম্বর লিখুন।" : "Please enter the recipient's phone number.");
                return;
            }
            if (!validateBDNumber(formData.recipientPhone)) {
                showFieldError('recipientPhone', language === 'bn' ? "প্রাপকের সঠিক মোবাইল নাম্বার দিন (যেমন: 017XXXXXXXX)।" : "Please enter a valid recipient phone number.");
                return;
            }
        }
        if (formData.paymentMethod === 'bkash' && !formData.senderNumber) {
            showFieldError('senderNumber', language === 'bn' ? "যে নম্বর থেকে টাকা পাঠিয়েছেন সেই নম্বরটি দিন।" : "Please enter the sender number.");
            return;
        }
        if (formData.paymentMethod === 'cod' && advanceAmount > 0 && !formData.senderNumber) {
            const prefix = isExclusiveOrder ? (language === 'bn' ? 'অগ্রিম' : 'Advance') : 
                          (isConfirmationFee ? (language === 'bn' ? 'অর্ডার কনফার্মেশন ফি' : 'Order Confirmation Fee') : (language === 'bn' ? 'ডেলিভারি চার্জ' : 'Delivery Charge'));
            showFieldError('senderNumber', language === 'bn' ? `${prefix} Tk${advanceAmount} বিকাশে পাঠিয়ে প্রেরকের নম্বরটি দিন।` : `Please send Tk${advanceAmount} ${prefix} and enter sender number.`);
            return;
        }
        if ((formData.paymentMethod === 'bkash' || (formData.paymentMethod === 'cod' && advanceAmount > 0)) && formData.senderNumber && !validateBDNumber(formData.senderNumber)) {
            showFieldError('senderNumber', language === 'bn' ? "প্রেরকের সঠিক মোবাইল নম্বর দিন।" : "Please enter a valid sender mobile number.");
            return;
        }

        if (!deliveryInfo) {
            showFieldError('upazila', language === 'bn' ? "অনুগ্রহ করে উপজেলা বা থানা নির্বাচন করুন।" : "Please select an upazila or thana.");
            return;
        }

        if (advanceAmount > 0 && !advanceOkRef.current) {
            setAdvancePrompt('ask');
            return;
        }

        setIsSubmitting(true);
        setError('');
        setFieldError('');

        const locationStr = formatLocation(formData.district, formData.upazila);

        const normalizedPhone = normalizeBdPhone(formData.phone) || formData.phone.trim();
        const normalizedRecipientPhone = formData.isGift
            ? (normalizeBdPhone(formData.recipientPhone) || String(formData.recipientPhone || '').trim())
            : null;
        const normalizedSenderPhone = formData.senderNumber
            ? (normalizeBdPhone(formData.senderNumber) || String(formData.senderNumber).trim())
            : '';

        try {
            const isSingleItem = items.length === 1;
            const combinedName = items.map(item => {
                let name = item.name || 'Item';
                if (item.selectedColor) name += ` (Color: ${item.selectedColor})`;
                if (item.selectedSize) name += ` (Size: ${item.selectedSize})`;
                
                let vSKU = item.platform_id || null;
                if (item.selectedColor && item.available_colors) {
                    const cObj = item.available_colors.find(c => (typeof c === 'object' ? c.name : c) === item.selectedColor);
                    if (cObj && cObj.sizes) {
                        const sObj = cObj.sizes.find(s => (typeof s === 'object' ? s.name : s) === item.selectedSize);
                        if (sObj && sObj.sku) vSKU = sObj.sku;
                    }
                }
                if (vSKU) name += ` (SKU: ${vSKU})`;
                name += ` (Qty: ${item.quantity})`;
                // Bug #5 fix: encode product ID for reliable stock restoration
                name += ` (PID: ${item.id})`;
                return name;
            }).join(' + ');

            const combinedSizes = items.map(item => item.selectedSize).filter(Boolean).join(', ');
            const combinedColors = items.map(item => item.selectedColor).filter(Boolean).join(', ');
            const primaryProductId = items[0].id;

            const { data: insertedData, error: insertError } = await bigBazarApi
                .from('orders')
                .insert([{
                    product_id: primaryProductId,
                    product_name: combinedName.substring(0, 1000),
                    product_price: subtotal,
                    customer_name: formData.name,
                    customer_phone: normalizedPhone,
                    customer_email: String(formData.email || user?.email || '').trim() || null,
                    customer_address: `${formData.address} | ${locationStr}`,
                    delivery_area: deliveryInfo.area,
                    delivery_charge: deliveryCharge,
                    total_amount: finalTotal,
                    last_four_digits: normalizedSenderPhone
                        ? (formData.paymentMethod === 'bkash'
                            ? `bKash: ${normalizedSenderPhone}`
                            : `COD: ${normalizedSenderPhone}`)
                        : (formData.paymentMethod === 'cod' ? 'COD' : ''),
                    status: 'Pending',
                    size: combinedSizes.substring(0, 250) || null,
                    color: combinedColors.substring(0, 250) || null,
                    is_exclusive_order: isExclusiveOrder || false,
                    // Advance/Fully Paid is confirmed by admin only — send payment ref via last_four_digits
                    is_advance_paid: 0,
                    payment_status: 'Unpaid',
                    customer_note: String(formData.note || '').trim().slice(0, 500) || null,
                    is_gift: formData.isGift ? 1 : 0,
                    recipient_name: formData.isGift ? String(formData.recipientName || '').trim() : null,
                    recipient_phone: normalizedRecipientPhone,
                    items: items.map(item => ({
                        id: item.id,
                        quantity: item.quantity,
                        selectedColor: item.selectedColor || null,
                        selectedSize: item.selectedSize || null
                    }))
                }]);

            if (insertError) throw insertError;

            const newOrderId = insertedData?.order_id || insertedData?.id || (Array.isArray(insertedData) ? (insertedData[0]?.order_id || insertedData[0]?.id) : null) || `ORD-${Date.now().toString().slice(-6)}`;
            const trackCode = insertedData?.track_code || (Array.isArray(insertedData) ? insertedData[0]?.track_code : '') || '';

            const orderSnapshot = {
                ...formData,
                phone: normalizedPhone,
                recipientPhone: normalizedRecipientPhone || '',
                senderNumber: normalizedSenderPhone,
                id: newOrderId,
                trackCode,
                items,
                subtotal,
                deliveryCharge,
                finalTotal,
            };

            try {
                sessionStorage.setItem(`bb_order_snapshot_${newOrderId}`, JSON.stringify(orderSnapshot));
            } catch (_) {}

            rememberGuestOrder({
                id: newOrderId,
                phone: normalizedPhone,
                code: trackCode,
                name: items[0]?.name || '',
                total: finalTotal,
            });

            // Bug fix: reportShopperOrder BEFORE clearCart so the order_id flush
            // is not cancelled/delayed by the cart-empty reportCart() debounce.
            reportShopperOrder(newOrderId, {
                phone: normalizedPhone,
                name: formData.name,
                checkout_source: productIdQuery ? 'buy_now' : 'cart',
                checkout_items: items,
                cart: productIdQuery ? undefined : [],
            });
            // Immediately flush so the order_id reaches the server before clearCart()
            // triggers another reportCart([]) which previously reset the debounce timer.
            flushShopperActivity();
            // Rotate shopper ID so future cart/checkout activity from this browser starts as a fresh active cart
            rotateShopperId();

            // Clear Cart AFTER flushing the order activity
            if (!productIdQuery) {
                clearCart();
            }
            trackPurchase(newOrderId, items, finalTotal);
            if (isLoggedIn && normalizedPhone && !user?.phone) {
                updatePhone(normalizedPhone).catch(() => {});
            }
            navigate(`/order-confirmation/${newOrderId}`, { state: { orderDetails: orderSnapshot } });
        } catch (err) {
            const errorMsg = err?.message || (language === 'bn' ? "অর্ডার সাবমিট করতে সমস্যা হয়েছে। আবার চেষ্টা করুন।" : "Order submission failed. Please try again.");
            setFieldError('');
            setError(errorMsg);
            console.error("Order submission Error:", err);
        } finally {
            setIsSubmitting(false);
        }
    };

    const needsAdvancePayment = formData.paymentMethod === 'bkash' ||
        (formData.paymentMethod === 'cod' && deliveryInfo && advanceAmount > 0);

    if (loadingProduct) {
        return (
            <div className="min-h-[60vh] flex flex-col items-center justify-center gap-4">
                <div className="w-12 h-12 border-4 border-[#ce112d] border-t-transparent rounded-full animate-spin" />
                <p className="font-bold text-xs uppercase tracking-widest text-[#ce112d] animate-pulse">Loading items details...</p>
            </div>
        );
    }

    return (
        <>
        <div className="max-w-4xl mx-auto px-4 py-8 md:py-12">
            <Link to="/" className="inline-flex items-center gap-2 mb-6 md:mb-8 text-xs font-black uppercase tracking-widest text-neutral-500 hover:text-neutral-900 transition-colors">
                <ArrowLeft size={16} />
                <span>{language === 'bn' ? 'শপে ফিরে যান' : 'Back to Shop'}</span>
            </Link>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
                {/* Form Billing */}
                <div className="lg:col-span-7 space-y-6">
                    <div className="flex items-center gap-4 mb-4">
                        <div className="w-12 h-12 bg-[#ce112d] rounded-2xl flex items-center justify-center shadow-lg rotate-[-5deg]">
                            <ShoppingBag className="text-white" size={24} />
                        </div>
                        <div>
                            <h2 className="text-2xl font-black italic uppercase leading-none tracking-tight">
                                {language === 'bn' ? 'অর্ডার ফর্ম' : 'Checkout Billing'}
                            </h2>
                            <p className="text-[#ce112d] text-[10px] font-black uppercase tracking-[0.4em] mt-1">
                                {language === 'bn' ? 'দ্রুত চেকআউট' : 'Quick Checkout'}
                            </p>
                        </div>
                    </div>

                    {error && !fieldError && (
                        <div ref={errorRef} className="p-4 bg-[#ce112d]/10 border border-[#ce112d]/20 rounded-2xl flex items-center gap-3 text-[#ce112d] text-xs font-bold">
                            <AlertCircle size={16} className="shrink-0" />
                            <span>{typeof error === 'object' ? (error?.message || JSON.stringify(error)) : String(error)}</span>
                        </div>
                    )}

                    {/* Gift toggle */}
                    <label className="flex items-start gap-3 rounded-3xl border border-neutral-100 bg-zinc-50/50 px-5 py-4 cursor-pointer hover:border-[#ce112d]/30 transition-colors">
                        <input
                            type="checkbox"
                            name="isGift"
                            checked={formData.isGift}
                            onChange={handleInputChange}
                            className="mt-1 h-4 w-4 accent-[#ce112d] shrink-0"
                        />
                        <span className="min-w-0">
                            <span className="flex items-center gap-1.5 text-sm font-bold text-neutral-900">
                                <Gift size={14} className="text-[#ce112d]" />
                                {language === 'bn' ? 'প্রিয়জনকে গিফট পাঠাচ্ছি' : 'Sending a gift to someone special'}
                            </span>
                            <span className="block mt-0.5 text-xs text-neutral-500 leading-snug">
                                {language === 'bn'
                                    ? 'প্রাপকের নাম, নম্বর ও ঠিকানা আলাদা নেওয়া হবে। কনফার্ম কল আপনার নম্বরে যাবে।'
                                    : 'We’ll take the recipient’s details separately. Confirmation calls go to your number.'}
                            </span>
                        </span>
                    </label>

                    {/* Contact */}
                    <div className="space-y-3 bg-zinc-50/50 p-5 sm:p-6 rounded-3xl border border-neutral-100">
                        <h4 className="text-[10px] font-black uppercase tracking-widest text-neutral-400 flex items-center gap-1.5">
                            <User size={13} className="text-neutral-400" />
                            <span>{formData.isGift
                                ? (language === 'bn' ? 'আপনার তথ্য (যোগাযোগ)' : 'Your contact')
                                : (language === 'bn' ? 'আপনার তথ্য' : 'Customer Info')}</span>
                        </h4>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div className="relative" ref={markField('name')}>
                                <User className="absolute left-4 top-1/2 -translate-y-1/2 text-neutral-400" size={16} />
                                <input type="text" name="name" placeholder={formData.isGift
                                    ? (language === 'bn' ? 'আপনার নাম' : 'Your name')
                                    : t('placeholder_name')} value={formData.name} onChange={handleInputChange}
                                    className={`w-full border rounded-xl py-3.5 pl-11 pr-4 text-[16px] sm:text-sm focus:border-[#ce112d] outline-none transition-all bg-white ${fieldError === 'name' ? 'border-[#ce112d] ring-2 ring-[#ce112d]/25' : 'border-neutral-200'}`} />
                                {fieldError === 'name' && <p className="mt-1.5 text-[#ce112d] text-xs font-bold px-1">{String(error)}</p>}
                            </div>
                            <div className="relative" ref={markField('phone')}>
                                <Phone className="absolute left-4 top-1/2 -translate-y-1/2 text-neutral-400" size={16} />
                                <input type="tel" name="phone" placeholder={formData.isGift
                                    ? (language === 'bn' ? 'যোগাযোগের নম্বর' : 'Your number')
                                    : t('placeholder_phone')} value={formData.phone} onChange={handleInputChange}
                                    className={`w-full border rounded-xl py-3.5 pl-11 pr-4 text-[16px] sm:text-sm focus:border-[#ce112d] outline-none transition-all bg-white ${fieldError === 'phone' ? 'border-[#ce112d] ring-2 ring-[#ce112d]/25' : 'border-neutral-200'}`} />
                                {fieldError === 'phone' && <p className="mt-1.5 text-[#ce112d] text-xs font-bold px-1">{String(error)}</p>}
                            </div>
                        </div>
                        <div className="relative">
                            <Mail className="absolute left-4 top-1/2 -translate-y-1/2 text-neutral-400" size={16} />
                            <input type="email" name="email" inputMode="email" autoComplete="email"
                                placeholder={language === 'bn' ? 'ইমেইল (ঐচ্ছিক) — অর্ডার কনফার্মেশন' : 'Email (optional) — order confirmation'}
                                value={formData.email} onChange={handleInputChange}
                                className="w-full border border-neutral-200 rounded-xl py-3.5 pl-11 pr-4 text-[16px] sm:text-sm focus:border-[#ce112d] outline-none transition-all bg-white" />
                        </div>
                    </div>

                    {formData.isGift && (
                        <div className="space-y-3 bg-[#ce112d]/[0.03] p-5 sm:p-6 rounded-3xl border border-[#ce112d]/15">
                            <h4 className="text-[10px] font-black uppercase tracking-widest text-[#ce112d] flex items-center gap-1.5">
                                <Gift size={13} />
                                <span>{language === 'bn' ? 'প্রাপকের তথ্য' : 'Recipient details'}</span>
                            </h4>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                <div className="relative" ref={markField('recipientName')}>
                                    <User className="absolute left-4 top-1/2 -translate-y-1/2 text-neutral-400" size={16} />
                                    <input type="text" name="recipientName"
                                        placeholder={language === 'bn' ? 'প্রাপকের নাম' : "Recipient's name"}
                                        value={formData.recipientName} onChange={handleInputChange}
                                        className={`w-full border rounded-xl py-3.5 pl-11 pr-4 text-[16px] sm:text-sm focus:border-[#ce112d] outline-none transition-all bg-white ${fieldError === 'recipientName' ? 'border-[#ce112d] ring-2 ring-[#ce112d]/25' : 'border-neutral-200'}`} />
                                    {fieldError === 'recipientName' && <p className="mt-1.5 text-[#ce112d] text-xs font-bold px-1">{String(error)}</p>}
                                </div>
                                <div className="relative" ref={markField('recipientPhone')}>
                                    <Phone className="absolute left-4 top-1/2 -translate-y-1/2 text-neutral-400" size={16} />
                                    <input type="tel" name="recipientPhone"
                                        placeholder={language === 'bn' ? 'প্রাপকের মোবাইল' : "Recipient's mobile"}
                                        value={formData.recipientPhone} onChange={handleInputChange}
                                        className={`w-full border rounded-xl py-3.5 pl-11 pr-4 text-[16px] sm:text-sm focus:border-[#ce112d] outline-none transition-all bg-white ${fieldError === 'recipientPhone' ? 'border-[#ce112d] ring-2 ring-[#ce112d]/25' : 'border-neutral-200'}`} />
                                    {fieldError === 'recipientPhone' && <p className="mt-1.5 text-[#ce112d] text-xs font-bold px-1">{String(error)}</p>}
                                </div>
                            </div>
                        </div>
                    )}

                    {/* Location selector */}
                    <div className="space-y-3 bg-zinc-50/50 p-5 sm:p-6 rounded-3xl border border-neutral-100">
                        <h4 className="text-[10px] font-black uppercase tracking-widest text-neutral-400 flex items-center gap-1.5">
                            <MapPin size={13} className="text-neutral-400" />
                            <span>{formData.isGift
                                ? (language === 'bn' ? 'প্রাপকের ডেলিভারি এরিয়া' : 'Recipient delivery area')
                                : (language === 'bn' ? 'ডেলিভারি এরিয়া' : 'Delivery Area')} <span className="text-[#ce112d]">*</span></span>
                        </h4>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div ref={markField('district')}>
                            <PlaceSelect
                                value={formData.district}
                                onChange={(district) => {
                                    setFormData(p => ({ ...p, district, upazila: '' }));
                                    setError('');
                                    setFieldError('');
                                }}
                                placeholder={language === 'bn' ? 'জেলা নির্বাচন করুন' : 'Select District'}
                                options={allDistricts.map(d => ({ value: d, label: placeLabel(d, language) }))}
                                className={`w-full border rounded-xl py-3.5 pl-4 pr-10 text-[16px] sm:text-sm outline-none transition-all cursor-pointer bg-white text-left ${fieldError === 'district' ? 'border-[#ce112d] ring-2 ring-[#ce112d]/25' : 'border-neutral-200'}`}
                            />
                            {fieldError === 'district' && <p className="mt-1.5 text-[#ce112d] text-xs font-bold px-1">{String(error)}</p>}
                            </div>
                            <div ref={markField('upazila')}>
                            <PlaceSelect
                                value={formData.upazila}
                                disabled={!formData.district}
                                onChange={(upazila) => {
                                    setFormData(p => ({ ...p, upazila }));
                                    setError('');
                                    setFieldError('');
                                }}
                                placeholder={localityPrompt(formData.district, language)}
                                options={localityOptionList(formData.district, language)}
                                className={`w-full border rounded-xl py-3.5 pl-4 pr-10 text-[16px] sm:text-sm outline-none transition-all cursor-pointer bg-white text-left disabled:cursor-not-allowed disabled:text-neutral-400 ${fieldError === 'upazila' ? 'border-[#ce112d] ring-2 ring-[#ce112d]/25' : 'border-neutral-200'}`}
                            />
                            {fieldError === 'upazila' && <p className="mt-1.5 text-[#ce112d] text-xs font-bold px-1">{String(error)}</p>}
                            </div>
                        </div>

                        {formData.district && formData.upazila && (
                            <div className="flex items-center gap-2.5 px-4 py-2.5 rounded-xl bg-white border border-neutral-200">
                                <MapPin size={14} className="text-neutral-500 shrink-0" />
                                <span className="text-sm font-semibold text-neutral-800 leading-snug">{formatLocation(formData.district, formData.upazila, language)}</span>
                            </div>
                        )}

                        {deliveryInfo && (
                            <div className="flex items-center gap-2.5 px-4 py-2.5 rounded-xl bg-[#ce112d]/5 border border-[#ce112d]/10">
                                <MapPin size={14} className="text-[#ce112d]" />
                                <span className="text-xs font-black text-[#ce112d]">{deliveryInfo.label}</span>
                            </div>
                        )}

                        <div className="relative" ref={markField('address')}>
                            <Home className="absolute left-4 top-4 text-neutral-400" size={16} />
                            <textarea name="address" placeholder={t('placeholder_address')} value={formData.address} onChange={handleInputChange} rows="2"
                                className={`w-full border rounded-xl py-3.5 pl-11 pr-4 text-[16px] sm:text-sm focus:border-[#ce112d] outline-none transition-all resize-none bg-white ${fieldError === 'address' ? 'border-[#ce112d] ring-2 ring-[#ce112d]/25' : 'border-neutral-200'}`} />
                            {fieldError === 'address' && <p className="mt-1.5 text-[#ce112d] text-xs font-bold px-1">{String(error)}</p>}
                        </div>

                        <div className="pt-2">
                            <input type="text" name="note" placeholder={language === 'bn' ? "বিশেষ নোট (ঐচ্ছিক)" : "Special Note (Optional)"} value={formData.note} onChange={handleInputChange}
                                className="w-full border border-neutral-200 rounded-xl py-3.5 px-4 text-[16px] sm:text-sm focus:border-[#ce112d] outline-none transition-all bg-white" />
                        </div>
                    </div>
                </div>

                {/* Sidebar details — drop below the left “Order form” header on desktop */}
                <div className="lg:col-span-5 space-y-6 lg:mt-16">
                    {/* Order items listing */}
                    <div className="p-6 rounded-3xl border border-neutral-200 bg-white space-y-4 shadow-sm">
                        <div className="flex items-center gap-2 border-b border-neutral-100 pb-3">
                            <Package size={16} className="text-[#ce112d]" />
                            <span className="text-[10px] font-black uppercase tracking-widest text-neutral-400">{t('order_summary')} ({items.length} {t('items')})</span>
                        </div>
                        <div className="max-h-72 overflow-y-auto space-y-3 pr-1 divide-y divide-neutral-100">
                            {items.map((item, idx) => {
                                const itemImg = getItemImage(item);
                                const colorHex = getItemColorHex(item);
                                return (
                                    <div key={idx} className={`flex items-center gap-3.5 ${idx > 0 ? 'pt-3' : ''}`}>
                                        {/* Product Thumbnail with Selected Variant Photo */}
                                        <div className="w-14 h-16 sm:w-16 sm:h-20 rounded-2xl overflow-hidden bg-neutral-100 border border-neutral-200/70 shrink-0 relative shadow-xs">
                                            {itemImg ? (
                                                <img
                                                    src={getOptimizedUrl(itemImg, { w: 160, h: 200 })}
                                                    alt={item.name}
                                                    className="w-full h-full object-cover"
                                                    onError={(e) => { e.target.style.display = 'none'; }}
                                                />
                                            ) : (
                                                <div className="w-full h-full flex items-center justify-center text-neutral-300">
                                                    <Package size={22} />
                                                </div>
                                            )}
                                        </div>

                                        {/* Details & Variant Swatches */}
                                        <div className="flex-1 min-w-0">
                                            <div className="flex justify-between items-start gap-2">
                                                <h4 className="font-bold text-xs sm:text-sm text-neutral-900 leading-snug line-clamp-2" title={item.name}>
                                                    {item.name}
                                                </h4>
                                                <span className="font-black text-xs sm:text-sm text-neutral-900 shrink-0">
                                                    Tk{parseFloat(item.price) * item.quantity}
                                                </span>
                                            </div>

                                            {/* Attributes: Selected Color & Size Badges */}
                                            <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                                                {item.selectedColor && (
                                                    <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-lg bg-neutral-100/90 border border-neutral-200/60 text-[11px] font-bold text-neutral-700 shadow-2xs">
                                                        {colorHex && (
                                                            <span
                                                                className="w-2.5 h-2.5 rounded-full border border-black/20 shrink-0 shadow-2xs"
                                                                style={{ backgroundColor: colorHex }}
                                                            />
                                                        )}
                                                        <span>{item.selectedColor}</span>
                                                    </span>
                                                )}
                                                {item.selectedSize && (
                                                    <span className="px-2 py-0.5 rounded-lg bg-neutral-100/90 border border-neutral-200/60 text-[11px] font-bold text-neutral-700 shadow-2xs">
                                                        {item.selectedSize}
                                                    </span>
                                                )}
                                                <span className="px-2 py-0.5 rounded-lg bg-neutral-50 text-[10px] font-bold text-neutral-400">
                                                    × {item.quantity}
                                                </span>
                                            </div>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>

                        {isExclusiveOrder && (
                            <div className="bg-[#ce112d]/10 border border-[#ce112d]/20 rounded-xl p-3 flex items-start gap-2.5">
                                <AlertCircle className="text-[#ce112d] shrink-0 mt-0.5" size={16} />
                                <p className="text-[#ce112d] text-[10px] font-extrabold leading-relaxed">
                                    {language === 'bn'
                                        ? "এটি একটি এক্সক্লুসিভ প্রোডাক্ট। অরডার টি নিশ্চিত করতে ৫০০ টাকা বিকাশ অগ্রিম পরিশোধ করতে হবে।"
                                        : "This is an Exclusive order. An advance payment of 500 TK is required."}
                                </p>
                            </div>
                        )}

                        <div className="border-t border-neutral-100 pt-4 space-y-2">
                            <div className="flex justify-between text-xs font-bold text-neutral-500">
                                <span>{t('subtotal')}</span>
                                <span>Tk{subtotal}</span>
                            </div>
                            <div className="flex justify-between text-xs font-bold text-neutral-500">
                                <span>{t('delivery_charge')}</span>
                                <span>{!areaReady ? '—' : (deliveryCharge > 0 ? `Tk${deliveryCharge}` : (language === 'bn' ? 'ফ্রি' : 'Free'))}</span>
                            </div>

                            {/* Advance payment deduction if applicable */}
                            {(formData.paymentMethod === 'bkash' || (formData.paymentMethod === 'cod' && advanceAmount > 0)) && (
                                <>
                                    <div className="flex justify-between text-xs font-bold text-neutral-500">
                                        <span>{language === 'bn' ? 'মোট অর্ডার মূল্য' : 'Total Order Value'}</span>
                                        <span>Tk{finalTotal}</span>
                                    </div>
                                    <div className="flex justify-between items-center text-xs font-bold text-orange-600 bg-orange-50 border border-orange-200/60 rounded-lg px-2.5 py-1.5">
                                        <span>{language === 'bn' ? 'অগ্রিম পরিশোধযোগ্য' : 'Advance Payable'}</span>
                                        <span className="font-extrabold text-sm">Tk{advanceAmount}</span>
                                    </div>
                                    <div className="flex justify-between items-end border-t border-neutral-100 pt-3">
                                        <div>
                                            <span className="text-xs font-black uppercase text-[#ce112d] tracking-wider italic block">
                                                {language === 'bn' ? 'হাতে পেয়ে পরিশোধযোগ্য' : 'Due on Delivery'}
                                            </span>
                                            <span className="text-[10px] text-neutral-400 font-medium block">
                                                {language === 'bn' ? '(বাকি টাকা ডেলিভারির সময়)' : '(Remaining upon receipt)'}
                                            </span>
                                        </div>
                                        <span className="text-2xl font-black text-[#ce112d]">Tk{Math.max(0, finalTotal - advanceAmount)}</span>
                                    </div>
                                </>
                            )}

                            {formData.paymentMethod === 'cod' && advanceAmount === 0 && (
                                <div className="flex justify-between items-end border-t border-neutral-100 pt-3">
                                    <span className="text-xs font-black uppercase text-[#ce112d] tracking-wider italic">{language === 'bn' ? 'সর্বমোট' : 'Total Payable'}</span>
                                    <span className="text-2xl font-black text-[#ce112d]">Tk{finalTotal}</span>
                                </div>
                            )}
                        </div>
                    </div>

                    {/* Payment methods choice */}
                    <div className="p-6 rounded-3xl border border-neutral-200 bg-white space-y-4 shadow-sm">
                        <h4 className="text-[10px] font-black uppercase tracking-widest text-neutral-400 flex items-center gap-1.5">
                            <CreditCard size={13} className="text-neutral-400" />
                            <span>{language === 'bn' ? 'পেমেন্ট পদ্ধতি' : 'Payment Method'}</span>
                        </h4>
                        <div className="grid grid-cols-2 gap-2">
                            {[
                                { id: 'cod', label: language === 'bn' ? 'ক্যাশ অন ডেলিভারি' : 'Cash on Delivery', icon: <Truck size={16} /> },
                                { id: 'bkash', label: language === 'bn' ? 'বিকাশ পেমেন্ট' : 'bKash Payment', icon: <CreditCard size={16} /> },
                            ].map(m => (
                                <button key={m.id} type="button" onClick={() => setFormData(p => ({ ...p, paymentMethod: m.id, senderNumber: '' }))}
                                    className={`p-3 rounded-2xl border-2 transition-all text-center flex flex-col items-center gap-1.5 ${formData.paymentMethod === m.id ? 'border-[#ce112d]/80 bg-[#ce112d]/5' : 'bg-white border-neutral-200'}`}>
                                    <div className={`w-8 h-8 rounded-full flex items-center justify-center ${formData.paymentMethod === m.id ? 'bg-[#ce112d] text-white' : 'bg-neutral-100 text-neutral-400'}`}>{m.icon}</div>
                                    <p className={`text-[9px] font-black uppercase tracking-tight leading-none ${formData.paymentMethod === m.id ? 'text-[#ce112d]' : 'text-neutral-500'}`}>{m.label}</p>
                                </button>
                            ))}
                        </div>

                        {needsAdvancePayment && (
                            <div ref={markField('senderNumber')} className="bg-[#ce112d]/5 border border-[#ce112d]/10 rounded-2xl p-4 space-y-3">
                                <p className="text-[11px] leading-relaxed font-bold text-neutral-600">
                                    {formData.paymentMethod === 'cod'
                                        ? <>{isExclusiveOrder ? (language === 'bn' ? 'অগ্রিম পেমেন্ট' : 'Advance Payment') : (isConfirmationFee ? (language === 'bn' ? 'কনফার্মেশন ফি' : 'Confirmation Fee') : (language === 'bn' ? 'ডেলিভারি চার্জ' : 'Delivery Charge'))} <strong className="text-[#ce112d]">Tk{advanceAmount}</strong> {language === 'bn' ? `বিকাশে সেন্ড মানি করুন। বাকি Tk${finalTotal - advanceAmount} হাতে পেয়ে দিবেন।` : `Send money via bKash. Pay due Tk${finalTotal - advanceAmount} on delivery.`}</>
                                        : <>{language === 'bn' ? 'সর্বমোট' : 'Total'} <strong className="text-[#ce112d]">Tk{finalTotal}</strong> {language === 'bn' ? 'আজই সেন্ড মানি করুন।' : 'Send Money to below number.'}</>}
                                </p>
                                <div className="flex items-center gap-3 bg-white border border-neutral-200 p-2.5 rounded-lg justify-between">
                                    <span className="text-sm font-black tracking-widest text-[#ce112d]">{bKashNumber}</span>
                                    <button onClick={handleCopyNumber} className={`p-1.5 rounded-md ${copied ? 'bg-green-500 text-white' : 'bg-neutral-50 text-neutral-400 border border-neutral-100'}`}>
                                        {copied ? <Check size={12} /> : <Copy size={12} />}
                                    </button>
                                </div>
                                <input type="tel" name="senderNumber" placeholder={language === 'bn' ? "বিকাশ নম্বর (যেখান থেকে টাকা পাঠিয়েছেন)" : "Sender bKash number"} value={formData.senderNumber} onChange={handleInputChange}
                                    className={`w-full border rounded-xl py-2.5 px-4 text-xs focus:border-[#ce112d] outline-none bg-white font-bold ${fieldError === 'senderNumber' ? 'border-[#ce112d] ring-2 ring-[#ce112d]/25' : 'border-neutral-200'}`} />
                                {fieldError === 'senderNumber' && <p className="text-[#ce112d] text-xs font-bold px-1">{String(error)}</p>}
                            </div>
                        )}
                    </div>

                    {/* Submit order */}
                    <motion.button
                        type="button"
                        onClick={handleConfirmOrder}
                        disabled={isSubmitting || items.length === 0}
                        whileHover={!(isSubmitting || items.length === 0) ? { y: -1 } : undefined}
                        whileTap={!(isSubmitting || items.length === 0) ? { scale: 0.98 } : undefined}
                        transition={{ type: 'spring', stiffness: 420, damping: 28 }}
                        className="w-full flex items-center justify-center gap-3 py-5 bg-[#ce112d] hover:bg-[#b00e26] text-white rounded-3xl font-black uppercase tracking-widest text-sm shadow-[0_15px_45px_rgba(206,17,45,0.3)] hover:shadow-[0_18px_50px_rgba(206,17,45,0.38)] transition-colors duration-200 disabled:opacity-50"
                    >
                        {isSubmitting ? (
                            <div className="flex items-center gap-3">
                                <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                                <span>{language === 'bn' ? "অর্ডার সাবমিট হচ্ছে..." : "Placing Order..."}</span>
                            </div>
                        ) : (
                            <>{t('confirm_order')} <ShoppingBag size={20} /></>
                        )}
                    </motion.button>
                </div>
            </div>
        </div>

        {advancePrompt && (
            <div className="fixed inset-0 z-[2600] bg-black/50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
                <div className="w-full max-w-md max-h-[min(88dvh,640px)] overflow-y-auto rounded-3xl bg-white p-5 shadow-2xl space-y-4">
                    <p className="text-[11px] font-black uppercase tracking-widest text-[#ce112d]">
                        {language === 'bn' ? 'অর্ডার কনফার্মেশন' : 'Order confirmation'}
                    </p>
                    <h3 className="text-base font-black text-neutral-900 leading-snug">
                        {advancePrompt === 'again'
                            ? (language === 'bn'
                                ? `অর্ডার কনফার্ম হবে না। আগে ${bKashNumber} নম্বরে Tk${advanceAmount} সেন্ড মানি করুন।`
                                : `This order will not be confirmed until you send Tk${advanceAmount} to ${bKashNumber}.`)
                            : (language === 'bn'
                                ? `আপনি কি অর্ডার কনফার্মেশনের জন্য ডেলিভারি চার্জ Tk${advanceAmount} এই নম্বরে পাঠিয়েছেন?`
                                : `Have you sent the delivery charge Tk${advanceAmount} to this number for order confirmation?`)}
                    </h3>
                    <button type="button" onClick={handleCopyNumber} className="w-full flex items-center justify-between gap-3 rounded-2xl border border-neutral-200 bg-neutral-50 px-4 py-3">
                        <span className="text-base font-black tracking-wider text-[#ce112d] min-w-0">{bKashNumber}</span>
                        <span className="shrink-0 text-[11px] font-bold text-neutral-500">{copied ? (language === 'bn' ? 'কপি হয়েছে' : 'Copied') : (language === 'bn' ? 'কপি' : 'Copy')}</span>
                    </button>
                    <div className="flex flex-col gap-2">
                        <button
                            type="button"
                            onClick={() => {
                                advanceOkRef.current = true;
                                setAdvancePrompt(null);
                                handleConfirmOrder();
                            }}
                            className="w-full py-3.5 rounded-2xl bg-[#ce112d] text-white text-sm font-black"
                        >
                            {language === 'bn' ? 'হ্যাঁ, পাঠিয়েছি' : 'Yes, I sent it'}
                        </button>
                        <button
                            type="button"
                            onClick={() => setAdvancePrompt('again')}
                            className="w-full py-3.5 rounded-2xl border border-neutral-200 text-sm font-black text-neutral-700"
                        >
                            {language === 'bn' ? 'না' : 'No'}
                        </button>
                    </div>
                    {advancePrompt === 'again' && (
                        <button type="button" onClick={() => setAdvancePrompt(null)} className="w-full text-xs font-bold text-neutral-500 underline">
                            {language === 'bn' ? 'টাকা পাঠিয়ে আবার অর্ডার করব' : 'I will send the money, then order again'}
                        </button>
                    )}
                </div>
            </div>
        )}
        </>
    );
}
