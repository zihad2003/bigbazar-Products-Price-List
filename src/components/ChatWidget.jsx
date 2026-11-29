import React, { useState, useEffect, useRef } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { 
  X, Send, ShoppingBag, Sparkles, ChevronRight, MessageCircle, 
  ShoppingCart, ExternalLink, RefreshCw, 
  ShieldCheck, CheckCircle, Package, ArrowRight, Tag, Layers,
  Phone, Copy, Check, Info, HelpCircle, Truck, RotateCcw,
  Ruler, CreditCard, MapPin, Store, ChevronLeft, AlertCircle,
  Shirt, User, Users, Lock, Loader2, Gift
} from 'lucide-react';
import { useCart } from '../contexts/CartContext';
import { useLanguage } from '../contexts/LanguageContext';
import { getOptimizedUrl, mediaSizes } from '../utils/media';
import { API_URL, getCustomerToken, bigBazarApi } from '../api/client';
import { useBodyScrollLock } from '../hooks/useBodyScrollLock';
import { useAuth } from '../contexts/AuthContext';
import { allDistricts, formatLocation, FREE_UPAZILA, CHATTOGRAM_DISTRICT, getDeliveryInfo, localityName, placeLabel } from '../data/bdLocations';
import { localityOptionList, localityPrompt } from './LocalityOptions';
import PlaceSelect from './PlaceSelect';
import { TOP_CATEGORIES, getSubcategoriesForCategory } from '../data/categories';
import './ChatWidget.css';

function useGoogleScript() {
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (window.google?.accounts?.id) {
      setLoaded(true);
      return;
    }
    const existing = document.querySelector('script[src="https://accounts.google.com/gsi/client"]');
    if (existing) {
      existing.addEventListener('load', () => setLoaded(true));
      if (window.google?.accounts?.id) setLoaded(true);
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = () => setLoaded(true);
    document.head.appendChild(script);
  }, []);
  return loaded;
}

const BKASH_NUMBER = '01857045449';

const CHAT_COPY = {
  bn: {
    fab: 'চ্যাট করুন',
    subtitle: 'শপিং সহকারী',
    welcome: 'আসসালামু আলাইকুম। কালেকশন দেখতে চান, নাকি অর্ডার কনফার্ম হয়েছে কিনা আর কবে পাবেন সেটা জানতে চান?',
    loginRequired: 'চ্যাট করতে লগইন করুন',
    loginHint: 'লগইন করলে আগের চ্যাট থাকবে।',
    loginBtn: 'লগইন করুন',
    loginWelcome: 'লগইন করুন',
    loginSub: '',
    continueGoogle: 'Google দিয়ে চালিয়ে যান',
    orEmail: 'অথবা',
    mobilePh: 'মোবাইল বা ইমেইল',
    passwordPh: 'পাসওয়ার্ড',
    loginNow: 'লগইন',
    newHere: 'নতুন? অ্যাকাউন্ট তৈরি',
    googleMissing: 'গুগল লগইন কনফিগার করা নেই',
    authError: 'চ্যাট করতে লগইন প্রয়োজন।',
    fallbackReply: 'আমি বুঝতে পেরেছি। আর কীভাবে সহায়তা করতে পারি?',
    connectionError: 'সাময়িক সংযোগে সমস্যা হয়েছে। অনুগ্রহ করে কিছুক্ষণ পর আবার চেষ্টা করুন বা হেল্পলাইনে কল দিন।',
    categories: 'ক্যাটাগরি',
    quickInfo: 'প্রয়োজনীয় তথ্য',
    pickSubcategory: 'সাব-ক্যাটাগরি বেছে নিন',
    productList: (n) => `পণ্য তালিকা (${n} টি)`,
    orderNow: 'অর্ডার করুন',
    details: 'বিস্তারিত',
    loadMore: 'আরও কালেকশন দেখুন',
    loading: 'লোড হচ্ছে...',
    placeholder: 'পোশাক বা অর্ডার সম্পর্কে লিখুন...',
    resetTitle: 'চ্যাট রিসেট করুন',
    closeTitle: 'বন্ধ করুন',
    orderInChat: 'চ্যাটে সরাসরি অর্ডার',
    qty: 'পরিমাণ:',
    pickSize: 'সাইজ বেছে নিন:',
    pickColor: 'কালার বেছে নিন:',
    addressSection: 'ডেলিভারির ঠিকানা ও তথ্য',
    namePh: 'আপনার পুরো নাম *',
    phonePh: 'মোবাইল নম্বর (১১ ডিজিট) *',
    upazilaPh: 'উপজেলা / থানা',
    addressPh: 'বাসা, রোড, মাহল্লা *',
    productPrice: 'পণ্য মূল্য:',
    deliveryCharge: 'ডেলিভারি চার্জ:',
    freeDelivery: 'Tk০ (ফ্রি)',
    totalBill: 'সর্বমোট বিল:',
    addToBag: 'ব্যাগে যোগ করুন',
    nextPayment: 'পরবর্তী: পেমেন্ট',
    confirmOrder: 'অর্ডার সাবমিট',
    backDetails: 'ঠিকানায় ফিরুন',
    advancePay: 'অগ্রিম পেমেন্ট',
    confirmationFee: 'কনফার্মেশন ফি',
    sendBkash: (amt, due) => `বিকাশে Tk${amt} সেন্ড মানি করুন। বাকি Tk${due} ডেলিভারিতে দিবেন।`,
    copyNumber: 'নম্বর কপি',
    copied: 'কপি হয়েছে',
    senderPh: 'যে নম্বর থেকে পাঠিয়েছেন *',
    advanceNote: 'সার্ভার শুধু অগ্রিম হিসেবে মার্ক করবে — সম্পূর্ণ পেমেন্ট অ্যাডমিন ভেরিফাই করবে।',
    errName: 'অনুগ্রহ করে আপনার পুরো নাম লিখুন।',
    errPhone: 'অনুগ্রহ করে সঠিক ১১ ডিজিটের মোবাইল নম্বর দিন।',
    errAddress: 'অনুগ্রহ করে বিস্তারিত ডেলিভারি ঠিকানা দিন।',
    errSender: 'অনুগ্রহ করে যে নম্বর থেকে টাকা পাঠিয়েছেন তা লিখুন।',
    orderSuccess: 'অর্ডার সফলভাবে গৃহীত হয়েছে',
    orderId: 'অর্ডার আইডি:',
    product: 'পণ্য:',
    size: 'সাইজ:',
    color: 'কালার:',
    quantity: 'পরিমাণ:',
    thankYou: 'ধন্যবাদ! আপনার অর্ডারটি সফলভাবে গৃহীত হয়েছে। বিগ বাজার টিম থেকে খুব শীঘ্রই আপনার সাথে ফোনে যোগাযোগ করা হবে। অনুগ্রহ করে আপনার মোবাইল নম্বরটি এক্টিভ রাখবেন।',
    shopMore: 'আরও শপিং করুন',
    cartAdded: (name) => `${name} সফলভাবে ব্যাগে যুক্ত করা হয়েছে! আপনি আরও পোশাক দেখতে পারেন বা সরাসরি চেকআউট করতে পারেন।`,
    catCollection: (name) => `${name} কালেকশন`,
    subPickPrompt: (name) => `${name} কালেকশনের কোন ধরনের পোশাক দেখতে চান? নিচের সাব-ক্যাটাগরি বেছে নিন:`,
    emptyCat: (name) => `আমাদের শপে এই মুহূর্তে ${name} বিভাগের অনলাইন কালেকশন আপডেট করা হচ্ছে। খুব শীঘ্রই নতুন কালেকশন যুক্ত করা হবে। আপনি আমাদের শোরুমে (২য় তলা, জমিদারের প্লাজা, বারইয়ারহাট) সরাসরি ভিজিট করে পণ্যগুলো নিতে পারবেন অথবা অন্য কোনো কালেকশন দেখতে পারেন।`,
    showCollection: (name) => `${name} কালেকশন দেখাও`,
    loadMoreQuery: 'আরও কালেকশন দেখাও',
    deliveryFree: 'মীরসরাই উপজেলায় ফ্রি ডেলিভারি (১০০ টাকা কনফার্মেশন ফি অগ্রিম, যা মোট বিল থেকে বাদ যাবে)',
    deliveryCtg: 'চট্টগ্রাম জেলা ডেলিভারি চার্জ ১০০ টাকা (১-২ দিন)',
    deliveryOut: 'সারা বাংলাদেশ ডেলিভারি চার্জ ১৫০ টাকা (২-৫ দিন)',
    typing: 'লিখছে',
  },
  en: {
    fab: 'Chat with us',
    subtitle: 'Shopping assistant',
    welcome: 'Assalamu Alaikum. Browse a collection, or ask whether your order is confirmed and when it will arrive.',
    loginRequired: 'Login to chat',
    loginHint: 'Sign in to keep your chat history.',
    loginBtn: 'Log in',
    loginWelcome: 'Sign in',
    loginSub: '',
    continueGoogle: 'Continue with Google',
    orEmail: 'or',
    mobilePh: 'Mobile or email',
    passwordPh: 'Password',
    loginNow: 'Log in',
    newHere: 'New? Create account',
    googleMissing: 'Google login is not configured',
    authError: 'Please log in to use the shopping assistant.',
    fallbackReply: 'Got it. How else can I help?',
    connectionError: 'Temporary connection issue. Please try again shortly or call the helpline.',
    categories: 'Categories',
    quickInfo: 'Quick info',
    pickSubcategory: 'Pick a subcategory',
    productList: (n) => `Products (${n})`,
    orderNow: 'Order',
    details: 'Details',
    loadMore: 'Show more',
    loading: 'Loading...',
    placeholder: 'Ask about products or orders...',
    resetTitle: 'Reset chat',
    closeTitle: 'Close',
    orderInChat: 'Order in chat',
    qty: 'Qty:',
    pickSize: 'Select size:',
    pickColor: 'Select color:',
    addressSection: 'Delivery details',
    namePh: 'Full name *',
    phonePh: 'Mobile (11 digits) *',
    upazilaPh: 'Upazila / Thana',
    addressPh: 'House, road, area *',
    productPrice: 'Subtotal:',
    deliveryCharge: 'Delivery:',
    freeDelivery: 'Tk0 (Free)',
    totalBill: 'Total:',
    addToBag: 'Add to bag',
    nextPayment: 'Next: Payment',
    confirmOrder: 'Submit order',
    backDetails: 'Back to address',
    advancePay: 'Advance payment',
    confirmationFee: 'Confirmation fee',
    sendBkash: (amt, due) => `Send Tk${amt} via bKash. Pay remaining Tk${due} on delivery.`,
    copyNumber: 'Copy number',
    copied: 'Copied',
    senderPh: 'Sender mobile number *',
    advanceNote: 'Marked as advance only — admin verifies full payment after transfer check.',
    errName: 'Please enter your full name.',
    errPhone: 'Please enter a valid 11-digit mobile number.',
    errAddress: 'Please enter a detailed delivery address.',
    errSender: 'Please enter the number you sent money from.',
    orderSuccess: 'Order received successfully',
    orderId: 'Order ID:',
    product: 'Product:',
    size: 'Size:',
    color: 'Color:',
    quantity: 'Qty:',
    thankYou: 'Thank you! Your order was received. The Big Bazar team will call you soon — please keep your phone on.',
    shopMore: 'Continue shopping',
    cartAdded: (name) => `${name} was added to your bag. Browse more or checkout anytime.`,
    catCollection: (name) => `${name} collection`,
    subPickPrompt: (name) => `Which style in ${name} would you like? Pick a subcategory:`,
    emptyCat: (name) => `The ${name} online collection is being updated. Visit our showroom (2nd floor, Zamindar Plaza, Bariahat) or browse another category.`,
    showCollection: (name) => `Show ${name} collection`,
    loadMoreQuery: 'Show more collection',
    deliveryFree: 'Free delivery in Mirsarai (Tk100 confirmation fee in advance, deducted from total)',
    deliveryCtg: 'Chattogram district delivery Tk100 (1–2 days)',
    deliveryOut: 'Nationwide delivery Tk150 (2–5 days)',
    typing: 'Typing',
  }
};

const QUICK_INFO_TOPICS = [
  { id: 'delivery', bn: 'ডেলিভারি চার্জ ও সময়', en: 'Delivery charge & time', icon: <Truck size={14} className="text-[#ce112d]" />, query: 'delivery charge' },
  { id: 'size', bn: 'সাইজ গাইড ও মেজারমেন্ট', en: 'Size guide', icon: <Ruler size={14} className="text-zinc-600" />, query: 'size guide' },
  { id: 'payment', bn: 'পেমেন্ট ও অগ্রিম পদ্ধতি', en: 'Payment & advance', icon: <CreditCard size={14} className="text-zinc-600" />, query: 'payment method' },
  { id: 'location', bn: 'শোরুম লোকেশন ও সময়', en: 'Showroom location', icon: <Store size={14} className="text-zinc-600" />, query: 'showroom location' }
];

export default function ChatWidget({ onOpenAuth: _onOpenAuth, hidden = false }) {
  const navigate = useNavigate();
  const location = useLocation();
  const { addToCart } = useCart();
  const { language } = useLanguage();
  const { isLoggedIn, user, loading: authLoading, loginWithGoogle, loginWithPassword } = useAuth();
  const c = CHAT_COPY[language] || CHAT_COPY.bn;
  const [isOpen, setIsOpen] = useState(false);
  const [inputMessage, setInputMessage] = useState('');
  const [messages, setMessages] = useState([]);
  const [isLoading, setIsLoading] = useState(false);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [subcategoriesData, setSubcategoriesData] = useState(null);
  const [selectedCategory, setSelectedCategory] = useState(null);
  const [activeProduct, setActiveProduct] = useState(null);
  const [loadingMoreMsgId, setLoadingMoreMsgId] = useState(null);
  const [copiedNumber, setCopiedNumber] = useState(false);
  const [authForm, setAuthForm] = useState({ identifier: '', password: '' });
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState('');
  const googleBtnRef = useRef(null);
  const googleScriptLoaded = useGoogleScript();
  const googleClientId = import.meta.env.VITE_GOOGLE_CLIENT_ID;
  const onProductPage = location.pathname.startsWith('/product/');

  // In-Chat Active Order State
  const [orderModalProduct, setOrderModalProduct] = useState(null);
  const [orderForm, setOrderForm] = useState({
    name: '',
    phone: '',
    email: '',
    district: CHATTOGRAM_DISTRICT,
    upazila: `u:${FREE_UPAZILA}`,
    address: '',
    size: '',
    color: '',
    quantity: 1,
    senderNumber: '',
    notes: '',
    isGift: false,
    recipientName: '',
    recipientPhone: '',
  });
  const [orderStep, setOrderStep] = useState('details'); // 'details' | 'payment' | 'submitting'
  const [orderError, setOrderError] = useState('');

  const messagesEndRef = useRef(null);
  const inputRef = useRef(null);

  // Fetch dynamic active subcategories from site_settings
  useEffect(() => {
    const fetchSubcategories = async () => {
      try {
        const { data, error } = await bigBazarApi.from('site_settings').select('*');
        if (!error && data) {
          const isArray = Array.isArray(data);
          const subcats = isArray 
            ? data.find(s => s.key === 'subcategories')?.value 
            : data.subcategories;
          let parsedSubcats = subcats;
          if (typeof parsedSubcats === 'string') {
            try { parsedSubcats = JSON.parse(parsedSubcats); } catch (_) {}
          }
          if (parsedSubcats && typeof parsedSubcats === 'object') {
            setSubcategoriesData(parsedSubcats);
          }
        }
      } catch (_) {}
    };
    fetchSubcategories();
  }, []);

  const getAssistantEndpoint = () => {
    if (!API_URL || API_URL === '/') return '/api/assistant';
    return `${API_URL.replace(/\/$/, '')}/api/assistant`;
  };

  // Fire and forget: record client-side chat events in the admin transcript
  const logChatEvent = (messages, extra = {}) => {
    const token = getCustomerToken();
    if (!token) return;
    fetch(`${getAssistantEndpoint()}/log`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ session_id: sessionId, messages, ...extra }),
    }).catch(() => {});
  };

  const [sessionId, setSessionId] = useState(() => {
    let saved = localStorage.getItem('bb_ai_session_id');
    if (!saved) {
      saved = 'session-' + crypto.randomUUID();
      localStorage.setItem('bb_ai_session_id', saved);
    }
    return saved;
  });

  const getWelcomeMessage = () => ({
    id: 'welcome-' + Date.now(),
    role: 'assistant',
    timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    content: (CHAT_COPY[language] || CHAT_COPY.bn).welcome,
    type: 'welcome',
    products: []
  });

  const pendingOpenRef = useRef(false);

  const handleFabClick = () => {
    if (authLoading) return;
    setIsOpen(true);
  };

  useEffect(() => {
    if (isLoggedIn && pendingOpenRef.current) {
      pendingOpenRef.current = false;
      setIsOpen(true);
    }
  }, [isLoggedIn]);

  useEffect(() => {
    if (isLoggedIn) setAuthError('');
  }, [isLoggedIn]);

  useEffect(() => {
    if (!isOpen || isLoggedIn || !googleScriptLoaded || !googleClientId || !googleBtnRef.current) return;
    if (!window.google?.accounts?.id) return;

    window.google.accounts.id.initialize({
      client_id: googleClientId,
      callback: async (response) => {
        setAuthError('');
        setAuthBusy(true);
        try {
          const result = await loginWithGoogle(response.credential);
          if (result.error) setAuthError(result.error);
        } finally {
          setAuthBusy(false);
        }
      },
      auto_select: false,
      cancel_on_tap_outside: true,
      context: 'signin',
    });

    googleBtnRef.current.innerHTML = '';
    window.google.accounts.id.renderButton(googleBtnRef.current, {
      theme: 'outline',
      size: 'large',
      text: 'continue_with',
      shape: 'pill',
      width: Math.min(320, Math.max(240, (googleBtnRef.current.parentElement?.clientWidth || 280) - 8)),
    });

    // Button-only UX — dismiss One Tap / FedCM overlays that cover the chat sheet
    try {
      window.google.accounts.id.cancel();
      window.google.accounts.id.disableAutoSelect();
    } catch (_) {}
  }, [isOpen, isLoggedIn, googleScriptLoaded, googleClientId, loginWithGoogle]);

  const handleChatPasswordLogin = async (e) => {
    e.preventDefault();
    setAuthError('');
    setAuthBusy(true);
    try {
      const raw = (authForm.identifier || '').trim();
      const isEmail = raw.includes('@');
      const result = await loginWithPassword({
        email: isEmail ? raw : '',
        mobile: isEmail ? '' : raw,
        password: authForm.password,
      });
      if (result.error) setAuthError(result.error);
      else setAuthForm({ identifier: '', password: '' });
    } finally {
      setAuthBusy(false);
    }
  };

  const loadChatHistory = async () => {
    const token = getCustomerToken();
    if (!token || !isLoggedIn) return;
    try {
      const base = (!API_URL || API_URL === '/') ? '' : API_URL.replace(/\/$/, '');
      const res = await fetch(`${base}/api/assistant/history`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return;
      const data = await res.json();
      if (data.session_id) {
        setSessionId(data.session_id);
        try { localStorage.setItem('bb_ai_session_id', data.session_id); } catch (_) {}
      }
      const rows = data.data || [];
      if (rows.length > 0) {
        const mapped = rows.map((m) => ({
          id: m.id,
          role: m.role,
          content: m.content,
          products: m.products || [],
          category_query: m.category_query || '',
          timestamp: m.created_at
            ? new Date(m.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
            : '',
        }));
        setMessages(mapped);
      } else {
        setMessages([getWelcomeMessage()]);
      }
    } catch (_) {
      setMessages([getWelcomeMessage()]);
    } finally {
      setHistoryLoaded(true);
    }
  };

  useEffect(() => {
    if (!isLoggedIn) {
      setHistoryLoaded(false);
      setMessages([]);
      return;
    }
    // Stable session key tied to user id
    if (user?.id) {
      const uidSession = `user-${user.id}`;
      setSessionId(uidSession);
      try { localStorage.setItem('bb_ai_session_id', uidSession); } catch (_) {}
    }
  }, [isLoggedIn, user?.id]);

  useEffect(() => {
    if (isOpen && isLoggedIn && !historyLoaded) {
      loadChatHistory();
    }
  }, [isOpen, isLoggedIn, historyLoaded]);

  useEffect(() => {
    if (messages.length === 0 && isLoggedIn && historyLoaded) {
      setMessages([getWelcomeMessage()]);
    }
  }, [messages.length, isLoggedIn, historyLoaded]);

  // Refresh welcome-only thread when site language toggles
  useEffect(() => {
    setMessages(prev => {
      if (prev.length === 1 && prev[0]?.type === 'welcome') {
        return [getWelcomeMessage()];
      }
      return prev;
    });
  }, [language]);

  useBodyScrollLock(isOpen && typeof window !== 'undefined' && window.innerWidth < 640);

  useEffect(() => {
    if (isOpen) {
      setTimeout(() => inputRef.current?.focus(), 300);
    }
  }, [isOpen]);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  useEffect(() => {
    if (isOpen) {
      scrollToBottom();
    }
  }, [messages, isOpen, isLoading, selectedCategory, orderModalProduct, orderStep]);

  const handleResetChat = () => {
    setSelectedCategory(null);
    setOrderModalProduct(null);
    setOrderStep('details');
    setOrderError('');
    setHistoryLoaded(true);
    setMessages([getWelcomeMessage()]);
  };

  const handleCopyNumber = (num) => {
    navigator.clipboard.writeText(num);
    setCopiedNumber(true);
    setTimeout(() => setCopiedNumber(false), 2000);
  };

  // Align with Checkout: charge + advance (Mirsarai confirmation fee)
  const calculateDelivery = (district, upazila) => {
    const info = getDeliveryInfo(district, localityName(upazila));
    const copy = CHAT_COPY[language] || CHAT_COPY.bn;
    const note =
      info.area === 'mirsarai' ? copy.deliveryFree :
      info.area === 'chattogram' ? copy.deliveryCtg :
      copy.deliveryOut;
    return {
      charge: info.charge,
      advance: info.advance ?? info.charge,
      area: info.area,
      isFree: info.charge === 0,
      note
    };
  };

  const getAdvanceAmount = (product, deliveryInfo) => {
    if (product?.is_exclusive) return 500;
    return deliveryInfo.advance ?? deliveryInfo.charge ?? 0;
  };

  const handleSendMessage = async (textToSend, options = {}) => {
    const text = (textToSend || inputMessage).trim();
    if (!text || isLoading) return;

    if (!isLoggedIn || !getCustomerToken()) {
      setAuthError(c.authError);
      return;
    }

    const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const userMsg = { id: 'msg-' + Date.now(), role: 'user', content: text, timestamp: timeStr };
    setMessages(prev => [...prev, userMsg]);
    setInputMessage('');
    setIsLoading(true);

    try {
      const endpoint = getAssistantEndpoint();
      const headers = { 'Content-Type': 'application/json' };
      const token = getCustomerToken();
      if (token) headers['Authorization'] = `Bearer ${token}`;

      const payload = {
        session_id: sessionId,
        message: text,
        language: language === 'en' ? 'en' : 'bn',
        offset: options.offset || 0,
        category_query: options.category_query || null,
        current_product: activeProduct || orderModalProduct || options.current_product || null
      };

      const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload)
      });

      let data = {};
      try {
        data = await res.json();
      } catch (_) {
        throw new Error('Invalid assistant response');
      }

      if (res.status === 401 || data.code === 'AUTH_REQUIRED') {
        setMessages(prev => prev.filter(m => m.id !== userMsg.id));
        setAuthError(c.authError);
        throw new Error(c.authError);
      }

      if (!res.ok && !data.reply) {
        throw new Error(data.error || `Assistant HTTP ${res.status}`);
      }

      // Keep guest session stable when server mints/echoes session_id
      if (data.session_id && data.session_id !== sessionId) {
        setSessionId(data.session_id);
        try { localStorage.setItem('bb_ai_session_id', data.session_id); } catch (_) {}
      }

      if (data.order_intent && data.order_intent.product) {
        startInChatOrder(data.order_intent.product, data.order_intent.quantity || 1);
      }

      const assistantMsg = {
        id: 'reply-' + Date.now(),
        role: 'assistant',
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        content: data.reply || c.fallbackReply,
        products: data.products || [],
        total_count: data.total_count || 0,
        has_more: data.has_more || false,
        current_offset: data.current_offset || 0,
        category_query: data.category_query || '',
        quick_replies: data.quick_replies || [],
        handoff: data.handoff || false
      };

      setMessages(prev => [...prev, assistantMsg]);
    } catch (err) {
      setMessages(prev => [
        ...prev,
        {
          id: 'err-' + Date.now(),
          role: 'assistant',
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          content: c.connectionError,
          products: [],
          handoff: true
        }
      ]);
    } finally {
      setIsLoading(false);
    }
  };

  // Seamlessly load 5 more products and append directly to the existing collection list
  const handleLoadMoreProducts = async (msgId, categoryQuery, currentCount) => {
    if (loadingMoreMsgId) return;
    setLoadingMoreMsgId(msgId);

    try {
      const endpoint = getAssistantEndpoint();
      const headers = { 'Content-Type': 'application/json' };
      const token = getCustomerToken();
      if (token) headers['Authorization'] = `Bearer ${token}`;

      const payload = {
        session_id: sessionId,
        message: c.loadMoreQuery,
        language: language === 'en' ? 'en' : 'bn',
        offset: currentCount,
        category_query: categoryQuery || null
      };

      const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload)
      });
      const data = await res.json();

      if (data.products && data.products.length > 0) {
        setMessages(prev => prev.map(m => {
          if (m.id === msgId) {
            const existingIds = new Set((m.products || []).map(p => p.id));
            const freshProducts = data.products.filter(p => !existingIds.has(p.id));
            return {
              ...m,
              products: [...(m.products || []), ...freshProducts],
              has_more: data.has_more,
              total_count: data.total_count
            };
          }
          return m;
        }));
      } else {
        setMessages(prev => prev.map(m => m.id === msgId ? { ...m, has_more: false } : m));
      }
    } catch (err) {
      console.error('Failed to load more collection:', err);
    } finally {
      setLoadingMoreMsgId(null);
    }
  };

  const getSubcategories = (catId) => {
    let dynamic = subcategoriesData?.[catId];
    if (typeof dynamic === 'string') {
      try { dynamic = JSON.parse(dynamic); } catch (_) {}
    }
    if (Array.isArray(dynamic) && dynamic.length > 0) {
      return dynamic.map(s => ({
        id: s.id || s.name_en || s.name || '',
        name: language === 'en'
          ? (s.name_en || s.en || s.name || s.name_bn || s.id)
          : (s.name_bn || s.bn || s.name || s.name_en || s.id)
      })).filter(s => s.id && s.name);
    }
    const fallback = getSubcategoriesForCategory(catId, subcategoriesData) || [];
    return fallback.map(s => ({
      id: s.id || s.name_en || '',
      name: language === 'en' ? (s.name_en || s.en || s.name_bn) : (s.name_bn || s.bn || s.name_en)
    })).filter(s => s.id && s.name);
  };

  const handleSelectCategory = (cat) => {
    setSelectedCategory(cat);
    const subs = getSubcategories(cat.id);
    const catLabel = language === 'en' ? cat.en : cat.bn;

    const userMsg = {
      id: 'user-' + Date.now(),
      role: 'user',
      content: c.catCollection(catLabel),
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    };

    if (subs.length > 0) {
      const assistantMsg = {
        id: 'subcats-' + Date.now(),
        role: 'assistant',
        type: 'subcategory_picker',
        category: cat,
        subcategories: subs,
        content: c.subPickPrompt(catLabel),
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      };
      setMessages(prev => [...prev, userMsg, assistantMsg]);
      logChatEvent([
        { role: 'user', content: userMsg.content },
        { role: 'assistant', content: assistantMsg.content },
      ]);
    } else {
      const assistantMsg = {
        id: 'subcats-empty-' + Date.now(),
        role: 'assistant',
        content: c.emptyCat(catLabel),
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      };
      setMessages(prev => [...prev, userMsg, assistantMsg]);
      logChatEvent([
        { role: 'user', content: userMsg.content },
        { role: 'assistant', content: assistantMsg.content },
      ]);
    }
  };

  const handleSelectSubcategory = (cat, sub) => {
    const subName = sub.name || sub.id;
    handleSendMessage(c.showCollection(subName), {
      category_query: sub.id || subName
    });
  };

  // Trigger conversational ordering flow for a specific product
  const startInChatOrder = (product, customQuantity = 1) => {
    setActiveProduct(product);
    const initialColor = product.available_colors?.[0]?.name || (typeof product.available_colors?.[0] === 'string' ? product.available_colors[0] : '');
    const rawSize = product.available_sizes?.[0];
    const initialSize = typeof rawSize === 'object' ? (rawSize?.name || '') : (rawSize || '');
    
    setOrderModalProduct(product);
    setOrderForm({
      name: '',
      phone: '',
      email: '',
      district: CHATTOGRAM_DISTRICT,
      upazila: `u:${FREE_UPAZILA}`,
      address: '',
      size: initialSize,
      color: initialColor,
      quantity: Math.max(1, customQuantity || 1),
      senderNumber: '',
      notes: '',
      isGift: false,
      recipientName: '',
      recipientPhone: '',
    });
    setOrderStep('details');
    setOrderError('');
  };

  // Submit in-chat order to database
  const handleCompleteOrder = async () => {
    if (!orderForm.name.trim()) {
      setOrderError(c.errName);
      return;
    }
    const cleanPhone = orderForm.phone.replace(/\D/g, '');
    if (!cleanPhone || cleanPhone.length < 11) {
      setOrderError(c.errPhone);
      return;
    }
    if (!orderForm.address.trim()) {
      setOrderError(c.errAddress);
      return;
    }
    if (orderForm.isGift) {
      if (!String(orderForm.recipientName || '').trim() || !String(orderForm.recipientPhone || '').replace(/\D/g, '')) {
        setOrderError(language === 'bn' ? 'প্রাপকের নাম ও মোবাইল নম্বর দিন।' : "Enter the recipient's name and mobile.");
        return;
      }
      const recvPhone = String(orderForm.recipientPhone || '').replace(/\D/g, '');
      if (recvPhone.length < 11) {
        setOrderError(language === 'bn' ? 'প্রাপকের সঠিক মোবাইল নম্বর দিন।' : 'Enter a valid recipient mobile number.');
        return;
      }
    }
    if (!orderForm.upazila) {
      setOrderError('উপজেলা বা থানা নির্বাচন করুন।');
      return;
    }
    if (orderStep === 'payment') {
      const sender = orderForm.senderNumber.replace(/\D/g, '');
      if (!sender || sender.length < 11) {
        setOrderError(c.errSender);
        return;
      }
    }

    if (orderStep === 'details') {
      setOrderError('');
      setOrderStep('payment');
      return;
    }

    // Submit Order
    setIsLoading(true);
    setOrderStep('submitting');
    setOrderError('');

    const deliveryInfo = calculateDelivery(orderForm.district, orderForm.upazila);
    const productPrice = parseFloat(orderModalProduct.price) || 0;
    const subtotal = productPrice * orderForm.quantity;
    const totalAmount = subtotal + deliveryInfo.charge;
    const advanceAmount = getAdvanceAmount(orderModalProduct, deliveryInfo);
    const senderDigits = orderForm.senderNumber.replace(/\D/g, '');

    // Match Checkout product_name tokens so cancel restore uses Qty (not default 1)
    const orderQty = Math.max(1, parseInt(orderForm.quantity, 10) || 1);
    let chatProductName = orderModalProduct.name || 'Item';
    if (orderForm.color) chatProductName += ` (Color: ${orderForm.color})`;
    if (orderForm.size) chatProductName += ` (Size: ${orderForm.size})`;
    chatProductName += ` (Qty: ${orderQty})`;
    chatProductName += ` (PID: ${orderModalProduct.id})`;

    // Payment ref only — admin confirms Advance Paid after verifying transfer
    const orderPayload = {
      product_id: orderModalProduct.id,
      product_name: chatProductName.substring(0, 1000),
      product_price: productPrice,
      customer_name: orderForm.name.trim(),
      customer_phone: cleanPhone,
      customer_email: String(orderForm.email || '').trim() || null,
      customer_address: `${orderForm.address.trim()} | ${formatLocation(orderForm.district, orderForm.upazila)}`,
      customer_note: orderForm.notes || `Chat order · advance Tk${advanceAmount} via bKash`,
      delivery_area: deliveryInfo.area || 'outside',
      delivery_charge: deliveryInfo.charge,
      total_amount: totalAmount,
      last_four_digits: senderDigits ? `bKash: ${senderDigits}` : 'COD',
      status: 'Pending',
      size: orderForm.size || null,
      color: orderForm.color || null,
      quantity: orderQty,
      is_advance_paid: 0,
      payment_status: 'Unpaid',
      is_exclusive_order: Boolean(orderModalProduct.is_exclusive),
      is_gift: orderForm.isGift ? 1 : 0,
      recipient_name: orderForm.isGift ? String(orderForm.recipientName || '').trim() : null,
      recipient_phone: orderForm.isGift ? String(orderForm.recipientPhone || '').replace(/\D/g, '') : null,
      items: [{
        id: orderModalProduct.id,
        quantity: orderQty,
        selectedColor: orderForm.color || null,
        selectedSize: orderForm.size || null
      }]
    };

    try {
      const orderEndpoint = (!API_URL || API_URL === '/') ? '/api/orders' : `${API_URL.replace(/\/$/, '')}/api/orders`;
      const res = await fetch(orderEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(orderPayload)
      });
      const data = await res.json();

      if (data.success || data.order_id) {
        const confirmedId = data.order_id || 'BB-' + crypto.randomUUID().substring(0, 6).toUpperCase();
        
        // Add order confirmation message to chat
        const successMessage = {
          id: 'order-success-' + Date.now(),
          role: 'assistant',
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          type: 'order_success',
          orderData: {
            orderId: confirmedId,
            product: orderModalProduct,
            form: orderForm,
            deliveryInfo,
            totalAmount,
            advanceAmount
          }
        };

        setMessages(prev => [...prev, successMessage]);
        logChatEvent(
          [{
            role: 'system',
            content: `Order placed #${String(confirmedId).slice(-8).toUpperCase()}: ${orderModalProduct.name} x${orderForm.quantity}, total Tk${totalAmount}, ${orderForm.name.trim()} (${cleanPhone})`,
            meta: { order_id: confirmedId, product_id: orderModalProduct.id },
          }],
          { order_id: data.order_id || null }
        );
        setOrderModalProduct(null);
        setOrderStep('details');
      } else {
        setOrderError(data.error || (language === 'en' ? 'Could not submit order. Please try again.' : 'অর্ডার সাবমিট করতে সমস্যা হয়েছে। অনুগ্রহ করে আবার চেষ্টা করুন।'));
        setOrderStep('payment');
      }
    } catch (err) {
      console.error('Order submission error:', err);
      setOrderError(language === 'en' ? 'Temporary server issue. Please try again.' : 'সার্ভারে সাময়িক সমস্যা হয়েছে। অনুগ্রহ করে আবার চেষ্টা করুন।');
      setOrderStep('payment');
    } finally {
      setIsLoading(false);
    }
  };

  if (hidden) return null;

  return (
    <>
      {/* Floating Trigger FAB Button - Minimalist Clean Light Button */}
      {!isOpen && (
        <button
          onClick={handleFabClick}
          className={`chat-widget-fab bg-white text-zinc-900 px-4 py-3 sm:px-4.5 sm:py-3.5 rounded-full flex items-center gap-2.5 hover:shadow-xl hover:scale-[1.03] active:scale-95 transition-all duration-300 border border-zinc-200${onProductPage ? ' chat-widget-fab--product' : ''}`}
          aria-label={c.fab}
        >
          <div className="hidden sm:flex w-7 h-7 rounded-full bg-[#ce112d] items-center justify-center text-white shrink-0">
            <MessageCircle size={15} strokeWidth={2.25} />
          </div>
          <MessageCircle className="sm:hidden text-white" size={16} strokeWidth={2.25} />
          <span className="text-xs font-bold leading-none sm:text-zinc-900">
            {c.fab}
          </span>
        </button>
      )}

      {/* Backdrop overlay for Mobile */}
      {isOpen && (
        <div
          className="sm:hidden fixed inset-0 bg-black/60 backdrop-blur-xs z-[1045] transition-opacity animate-fade-in"
          onClick={() => setIsOpen(false)}
        />
      )}

      {/* Main Chat Panel Container - Strict Pure Light Theme */}
      {isOpen && (
        <div className="chat-panel-container flex flex-col bg-white text-zinc-900 border border-zinc-200 shadow-2xl overflow-hidden font-sans">
          
          {/* Mobile Sheet Drag Handle Bar */}
          <div className="w-10 h-1 bg-zinc-300 rounded-full mx-auto my-1.5 sm:hidden shrink-0" />

          {/* Header - Ultra Modern Minimalist with Clear Website Branding */}
          <div className="px-4 py-2.5 sm:py-3 bg-white border-b border-zinc-100 flex items-center justify-between gap-2 shrink-0 z-10">
            <div className="flex items-center gap-2 min-w-0">
              <div className="w-8 h-8 rounded-xl bg-red-50 border border-red-100 flex items-center justify-center text-[#ce112d] shrink-0">
                <Sparkles size={16} />
              </div>
              <div>
                <h3 className="text-sm font-black italic tracking-tight leading-none brand-logo">
                  <span className="text-[#ce112d]">BIG</span>
                  <span className="text-zinc-900 ml-0.5">BAZAR</span>
                </h3>
                <p className="text-[10px] text-zinc-500 font-bold mt-1 leading-none">
                  {c.subtitle}
                </p>
              </div>
            </div>

            {/* Quick Actions in Header */}
            <div className="flex items-center gap-1 shrink-0">
              <button
                onClick={handleResetChat}
                title={c.resetTitle}
                className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-700 hover:bg-zinc-100 active:scale-95 transition-all"
              >
                <RefreshCw size={14} />
              </button>
              <button
                onClick={() => setIsOpen(false)}
                title={c.closeTitle}
                className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-700 hover:bg-zinc-100 active:scale-95 transition-all"
              >
                <X size={16} />
              </button>
            </div>
          </div>

          {/* Messages Canvas - Strict Light Theme */}
          <div className="flex-1 overflow-y-auto p-4 space-y-4 chat-canvas-bg chat-scrollbar bg-[#f8fafc]">
            {!isLoggedIn ? (
              <div className="h-full min-h-[240px] flex flex-col justify-center px-2 py-4">
                <div className="w-full max-w-[300px] mx-auto space-y-5">
                  <div className="text-center space-y-1">
                    <h4 className="text-base font-semibold text-zinc-900 tracking-tight">{c.loginWelcome}</h4>
                    <p className="text-[12px] text-zinc-500 leading-relaxed">{c.loginHint}</p>
                  </div>

                  {authError && (
                    <div className="px-3 py-2 rounded-lg bg-red-50 text-red-600 text-[11px] font-medium flex items-start gap-2">
                      <AlertCircle size={13} className="shrink-0 mt-0.5" />
                      <span>{typeof authError === 'object' ? (authError?.message || c.authError) : String(authError)}</span>
                    </div>
                  )}

                  {/* Google first — primary path */}
                  <div className="space-y-2">
                    {googleClientId ? (
                      <div ref={googleBtnRef} className="min-h-[40px] w-full flex justify-center overflow-hidden" />
                    ) : (
                      <p className="text-[11px] text-zinc-400 text-center py-2">{c.googleMissing}</p>
                    )}
                  </div>

                  <div className="flex items-center gap-3">
                    <div className="flex-1 h-px bg-zinc-200/80" />
                    <span className="text-[11px] text-zinc-400">{c.orEmail}</span>
                    <div className="flex-1 h-px bg-zinc-200/80" />
                  </div>

                  <form onSubmit={handleChatPasswordLogin} className="space-y-2">
                    <div className="relative">
                      <Phone className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" size={14} />
                      <input
                        type="text"
                        autoComplete="username"
                        placeholder={c.mobilePh}
                        value={authForm.identifier}
                        onChange={(e) => setAuthForm((prev) => ({ ...prev, identifier: e.target.value }))}
                        className="w-full bg-white border border-zinc-200 focus:border-zinc-400 rounded-xl py-2.5 pl-9 pr-3 text-[13px] text-zinc-900 placeholder:text-zinc-400 outline-none transition-colors"
                      />
                    </div>
                    <div className="relative">
                      <Lock className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" size={14} />
                      <input
                        type="password"
                        autoComplete="current-password"
                        placeholder={c.passwordPh}
                        value={authForm.password}
                        onChange={(e) => setAuthForm((prev) => ({ ...prev, password: e.target.value }))}
                        className="w-full bg-white border border-zinc-200 focus:border-zinc-400 rounded-xl py-2.5 pl-9 pr-3 text-[13px] text-zinc-900 placeholder:text-zinc-400 outline-none transition-colors"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={authBusy || !authForm.identifier.trim() || !authForm.password}
                      className="w-full h-10 bg-zinc-900 text-white rounded-xl text-[13px] font-medium flex items-center justify-center gap-1.5 hover:bg-zinc-800 active:scale-[0.99] transition-all disabled:opacity-40"
                    >
                      {authBusy ? <Loader2 className="animate-spin" size={15} /> : (
                        <>
                          <span>{c.loginNow}</span>
                          <ArrowRight size={14} strokeWidth={2} />
                        </>
                      )}
                    </button>
                  </form>

                  <button
                    type="button"
                    onClick={() => {
                      setIsOpen(false);
                      navigate('/account');
                    }}
                    className="w-full text-center text-[12px] text-zinc-400 hover:text-zinc-700 transition-colors"
                  >
                    {c.newHere}
                  </button>
                </div>
              </div>
            ) : (
              messages.map((msg) => (
              <div
                key={msg.id}
                className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'} animate-message-in`}
              >
                {/* Assistant Message Bubble */}
                {msg.role === 'assistant' && (
                  <div className="max-w-[94%] space-y-3">
                    <div className="bg-white border border-zinc-200/90 text-zinc-800 p-3.5 rounded-2xl rounded-tl-xs shadow-xs text-xs leading-relaxed font-medium">
                      {msg.type === 'order_success' ? (
                        /* Order Success Summary Card */
                        <div className="space-y-3 text-zinc-800">
                          <div className="flex items-center gap-2 text-emerald-600 font-bold text-sm pb-2 border-b border-zinc-100">
                            <CheckCircle size={18} className="shrink-0" />
                            <span>{c.orderSuccess}</span>
                          </div>

                          <div className="p-3 bg-slate-50 rounded-xl border border-zinc-200/80 space-y-1.5 text-xs">
                            <div className="flex justify-between">
                              <span className="text-zinc-500 font-bold">{c.orderId}</span>
                              <span className="font-mono font-bold text-zinc-900">#{msg.orderData.orderId.slice(0, 8)}</span>
                            </div>
                            <div className="flex justify-between">
                              <span className="text-zinc-500 font-bold">{c.product}</span>
                              <span className="font-bold text-zinc-800 truncate max-w-[170px]">{msg.orderData.product.name}</span>
                            </div>
                            {msg.orderData.form.size && (
                              <div className="flex justify-between">
                                <span className="text-zinc-500">{c.size}</span>
                                <span className="font-bold">{msg.orderData.form.size}</span>
                              </div>
                            )}
                            {msg.orderData.form.color && (
                              <div className="flex justify-between">
                                <span className="text-zinc-500">{c.color}</span>
                                <span className="font-bold">{msg.orderData.form.color}</span>
                              </div>
                            )}
                            <div className="flex justify-between">
                              <span className="text-zinc-500">{c.quantity}</span>
                              <span className="font-bold">{msg.orderData.form.quantity}</span>
                            </div>
                            {msg.orderData.form.isGift && (
                              <>
                                <div className="flex justify-between items-center pt-1.5 border-t border-zinc-200">
                                  <span className="inline-flex items-center gap-1 text-[#ce112d] font-bold">
                                    <Gift size={11} />
                                    {language === 'bn' ? 'গিফট' : 'Gift'}
                                  </span>
                                  <span className="font-bold text-zinc-800 truncate max-w-[150px]">
                                    {msg.orderData.form.recipientName || '—'}
                                  </span>
                                </div>
                                <div className="flex justify-between">
                                  <span className="text-zinc-500">{language === 'bn' ? 'প্রাপকের নম্বর' : 'Recipient phone'}</span>
                                  <span className="font-bold">{msg.orderData.form.recipientPhone || '—'}</span>
                                </div>
                                <div className="flex justify-between">
                                  <span className="text-zinc-500">{language === 'bn' ? 'যোগাযোগ' : 'Your contact'}</span>
                                  <span className="font-bold">{msg.orderData.form.phone || '—'}</span>
                                </div>
                              </>
                            )}
                            <div className="flex justify-between pt-1.5 border-t border-zinc-200 font-black text-zinc-900">
                              <span>{c.totalBill}</span>
                              <span className="text-[#ce112d]">Tk{msg.orderData.totalAmount}</span>
                            </div>
                          </div>

                          <div className="p-2.5 bg-zinc-50 rounded-xl border border-zinc-200 text-[11px] leading-relaxed text-zinc-700 font-medium">
                            {msg.orderData.form.isGift
                              ? (language === 'bn'
                                  ? 'গিফট অর্ডার পেয়েছি। কনফার্মেশন কল আপনার নম্বরে যাবে; পণ্য প্রাপকের ঠিকানায় যাবে।'
                                  : 'Gift order received. We’ll confirm on your number; delivery goes to the recipient.')
                              : c.thankYou}
                          </div>

                          <div className="pt-1">
                            <button
                              onClick={handleResetChat}
                              className="w-full py-2 px-3 rounded-xl bg-zinc-900 hover:bg-zinc-800 text-white text-center font-bold text-xs transition-all shadow-xs"
                            >
                              {c.shopMore}
                            </button>
                          </div>
                        </div>
                      ) : (
                        /* Standard Text Message with Markdown line breaks */
                        <div className="space-y-2 whitespace-pre-line">
                          {msg.content}
                        </div>
                      )}
                    </div>

                    {/* Welcoming Category Grid — Only Real Active Categories on the Site */}
                    {msg.type === 'welcome' && (
                      <div className="space-y-3 pt-1">
                        <label className="text-[10px] font-bold uppercase tracking-wider text-zinc-400 block px-1">
                          {c.categories}
                        </label>
                        <div className="grid grid-cols-2 gap-2">
                          {TOP_CATEGORIES.map((cat) => (
                            <button
                              key={cat.id}
                              onClick={() => handleSelectCategory(cat)}
                              className="p-2.5 bg-white hover:bg-red-50/60 hover:border-[#ce112d]/40 border border-zinc-200/90 rounded-xl text-left transition-all group flex items-center gap-2 shadow-2xs active:scale-95"
                            >
                              <div className="w-6 h-6 rounded-lg bg-zinc-100 group-hover:bg-[#ce112d]/10 text-zinc-600 group-hover:text-[#ce112d] flex items-center justify-center shrink-0 transition-colors">
                                {cat.id === 'Women' ? <Shirt size={14} /> : cat.id === 'Men' ? <User size={14} /> : <Users size={14} />}
                              </div>
                              <div className="min-w-0 flex-1">
                                <p className="text-xs font-bold text-zinc-800 group-hover:text-[#ce112d] transition-colors leading-tight truncate">
                                  {language === 'en' ? cat.en : cat.bn}
                                </p>
                              </div>
                            </button>
                          ))}
                        </div>

                        {/* Quick Policy & Info Chips */}
                        <div className="pt-1.5">
                          <label className="text-[10px] font-bold uppercase tracking-wider text-zinc-400 block px-1 mb-2">
                            {c.quickInfo}
                          </label>
                          <div className="flex flex-wrap gap-1.5">
                            {QUICK_INFO_TOPICS.map((item) => (
                              <button
                                key={item.id}
                                onClick={() => handleSendMessage(language === 'en' ? item.en : item.bn)}
                                className="px-2.5 py-1.5 bg-white hover:bg-zinc-50 border border-zinc-200 text-zinc-700 hover:text-zinc-900 rounded-lg text-[11px] font-bold flex items-center gap-1.5 transition-all shadow-2xs active:scale-95"
                              >
                                {item.icon}
                                <span>{language === 'en' ? item.en : item.bn}</span>
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Subcategory Picker Chips */}
                    {msg.type === 'subcategory_picker' && msg.subcategories && msg.subcategories.length > 0 && (
                      <div className="space-y-2 pt-1 w-full animate-message-in">
                        <label className="text-[10px] font-bold uppercase tracking-wider text-zinc-400 block px-1">
                          {c.pickSubcategory}
                        </label>
                        <div className="flex flex-wrap gap-1.5">
                          {msg.subcategories.map((sub, idx) => (
                            <button
                              key={idx}
                              onClick={() => handleSelectSubcategory(msg.category, sub)}
                              className="py-2 px-3 bg-white hover:bg-[#ce112d] hover:text-white border border-zinc-200/90 hover:border-[#ce112d] rounded-xl text-xs font-bold text-zinc-800 transition-all flex items-center gap-1.5 shadow-2xs active:scale-95 group"
                            >
                              <Tag size={12} className="text-[#ce112d] group-hover:text-white transition-colors" />
                              <span>{sub.name}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Product Cards Carousel / Grid inside Chat */}
                    {msg.products && msg.products.length > 0 && (
                      <div className="space-y-2.5 pt-1 w-full">
                        <div className="flex items-center justify-between px-1">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                            {c.productList(msg.products.length)}
                          </span>
                        </div>
                        
                        <div className="space-y-2.5">
                          {msg.products.map((p) => (
                            <div
                              key={p.id}
                              className="p-3 bg-white border border-zinc-200/90 rounded-2xl flex gap-3 shadow-2xs hover:shadow-sm transition-all group"
                            >
                              <div className="w-20 h-26 sm:w-24 sm:h-30 bg-slate-100 rounded-xl overflow-hidden shrink-0 relative border border-zinc-100">
                                <img
                                  src={getOptimizedUrl(p.image_url || p.images?.[0], { w: 200, h: 260 })}
                                  alt={p.name}
                                  className="w-full h-full object-cover object-top group-hover:scale-105 transition-transform duration-300"
                                  onError={(e) => { e.target.src = 'https://placehold.co/200x260/ffffff/ce112d?text=BigBazar'; }}
                                />
                              </div>

                              <div className="flex-1 min-w-0 flex flex-col justify-between py-0.5">
                                <div>
                                  <h4 className="text-xs sm:text-sm font-bold text-zinc-900 line-clamp-2 group-hover:text-[#ce112d] transition-colors leading-snug">
                                    {p.name}
                                  </h4>
                                  <div className="flex items-baseline gap-2 mt-1.5">
                                    <span className="text-xs sm:text-sm font-black text-[#ce112d]">
                                      Tk{p.price}
                                    </span>
                                    {p.original_price && p.original_price > p.price && (
                                      <span className="text-[10px] sm:text-xs text-zinc-400 line-through">
                                        Tk{p.original_price}
                                      </span>
                                    )}
                                  </div>
                                </div>

                                <div className="flex items-center gap-2 mt-2.5">
                                  <button
                                    onClick={() => startInChatOrder(p)}
                                    className="flex-1 py-2 px-2.5 bg-[#ce112d] hover:bg-[#b30e25] text-white rounded-xl text-[11px] font-bold uppercase tracking-wider flex items-center justify-center gap-1 shadow-2xs active:scale-95 transition-all"
                                  >
                                    <ShoppingBag size={12} /> {c.orderNow}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      navigate(`/product/${p.id}`);
                                      setIsOpen(false);
                                    }}
                                    className="px-3 py-2 bg-zinc-100 hover:bg-zinc-200 text-zinc-700 rounded-xl text-[11px] font-bold flex items-center justify-center gap-1 transition-all active:scale-95"
                                    title={c.details}
                                  >
                                    <span>{c.details}</span>
                                    <ChevronRight size={12} />
                                  </button>
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>

                        {/* Append 5 More Products Button directly into this collection */}
                        {msg.has_more !== false && (
                          <div className="pt-2">
                            <button
                              type="button"
                              disabled={loadingMoreMsgId === msg.id}
                              onClick={() => handleLoadMoreProducts(msg.id, msg.category_query, (msg.products || []).length)}
                              className="w-full py-2.5 px-3 bg-zinc-100 hover:bg-zinc-200 text-zinc-800 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 border border-zinc-200 active:scale-95 disabled:opacity-60"
                            >
                              {loadingMoreMsgId === msg.id ? (
                                <>
                                  <div className="w-3.5 h-3.5 border-2 border-zinc-400 border-t-[#ce112d] rounded-full animate-spin" />
                                  <span>{c.loading}</span>
                                </>
                              ) : (
                                <>
                                  <span className="text-sm font-black text-[#ce112d]">＋</span>
                                  <span>{c.loadMore}</span>
                                </>
                              )}
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    {msg.quick_replies?.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {msg.quick_replies.map((qr, i) => (
                          <button
                            key={i}
                            type="button"
                            onClick={() => handleSendMessage(typeof qr === 'string' ? qr : (qr.label || qr.text || ''))}
                            className="px-2.5 py-1.5 bg-white border border-zinc-200 hover:border-[#ce112d]/40 text-zinc-700 rounded-lg text-[11px] font-bold transition-all active:scale-95"
                          >
                            {typeof qr === 'string' ? qr : (qr.label || qr.text)}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* User Message Bubble */}
                {msg.role === 'user' && (
                  <div className="max-w-[85%] bg-zinc-900 text-white p-3 rounded-2xl rounded-tr-xs shadow-xs text-xs leading-relaxed font-medium">
                    {msg.content}
                  </div>
                )}

                <span className="text-[9px] text-zinc-400 mt-1 px-1">
                  {msg.timestamp}
                </span>
              </div>
            ))
            )}

            {/* In-Chat Direct Order Form Drawer */}
            {isLoggedIn && orderModalProduct && (
              <div className="bg-white border border-zinc-200 rounded-2xl p-3.5 shadow-lg space-y-3 animate-message-in">
                <div className="flex items-center justify-between pb-2 border-b border-zinc-100">
                  <div className="flex items-center gap-1.5 text-xs font-black text-zinc-900">
                    <ShoppingBag size={15} className="text-[#ce112d]" />
                    <span>{c.orderInChat}</span>
                  </div>
                  <button
                    onClick={() => { setOrderModalProduct(null); setOrderStep('details'); setOrderError(''); }}
                    className="text-zinc-400 hover:text-zinc-700 w-6 h-6 rounded-lg bg-zinc-100 flex items-center justify-center transition-all"
                  >
                    <X size={13} />
                  </button>
                </div>

                {/* Product Snapshot */}
                <div className="flex gap-3 p-2 bg-slate-50 rounded-xl border border-zinc-100">
                  <div className="w-14 h-16 bg-white rounded-lg overflow-hidden shrink-0 border border-zinc-200">
                    <img
                      src={getOptimizedUrl(orderModalProduct.image_url || orderModalProduct.images?.[0], { w: 100, h: 120 })}
                      alt=""
                      className="w-full h-full object-cover object-top"
                      onError={(e) => { e.target.src = 'https://placehold.co/100x120/ffffff/ce112d?text=BB'; }}
                    />
                  </div>
                  <div className="min-w-0 flex-1 flex flex-col justify-between py-0.5">
                    <div>
                      <h5 className="text-xs font-bold text-zinc-900 truncate">{orderModalProduct.name}</h5>
                      <p className="text-xs font-black text-[#ce112d] mt-0.5">Tk{orderModalProduct.price}</p>
                    </div>

                    {/* Quantity Increment/Decrement Counter */}
                    <div className="flex items-center justify-between pt-1">
                      <span className="text-[10px] font-bold text-zinc-500">{c.qty}</span>
                      <div className="flex items-center border border-zinc-200 rounded-lg bg-white overflow-hidden shadow-2xs">
                        <button
                          type="button"
                          onClick={() => setOrderForm(prev => ({ ...prev, quantity: Math.max(1, prev.quantity - 1) }))}
                          className="w-6 h-6 flex items-center justify-center hover:bg-zinc-100 text-zinc-700 text-xs font-bold transition-all"
                        >
                          -
                        </button>
                        <span className="w-7 text-center text-xs font-black text-zinc-900 select-none">
                          {orderForm.quantity}
                        </span>
                        <button
                          type="button"
                          onClick={() => setOrderForm(prev => ({ ...prev, quantity: prev.quantity + 1 }))}
                          className="w-6 h-6 flex items-center justify-center hover:bg-zinc-100 text-zinc-700 text-xs font-bold transition-all"
                        >
                          +
                        </button>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Size Selector */}
                {orderModalProduct.available_sizes && orderModalProduct.available_sizes.length > 0 && (
                  <div>
                    <label className="text-[10px] font-bold text-zinc-500 block mb-1">{c.pickSize}</label>
                    <div className="flex flex-wrap gap-1.5">
                      {orderModalProduct.available_sizes.map((sz, i) => {
                        const sizeName = typeof sz === 'object' ? (sz.name || `Size ${i + 1}`) : sz;
                        return (
                        <button
                          key={sizeName}
                          type="button"
                          onClick={() => setOrderForm(prev => ({ ...prev, size: sizeName }))}
                          className={`px-3 py-1 rounded-lg text-xs font-bold transition-all ${
                            orderForm.size === sizeName
                              ? 'bg-zinc-900 text-white shadow-2xs'
                              : 'bg-zinc-100 text-zinc-700 hover:bg-zinc-200'
                          }`}
                        >
                          {sizeName}
                        </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Color Selector */}
                {orderModalProduct.available_colors && orderModalProduct.available_colors.length > 0 && (
                  <div>
                    <label className="text-[10px] font-bold text-zinc-500 block mb-1">{c.pickColor}</label>
                    <div className="flex flex-wrap gap-1.5">
                      {orderModalProduct.available_colors.map((c, i) => {
                        const colorName = typeof c === 'string' ? c : (c.name || `Color ${i+1}`);
                        return (
                          <button
                            key={i}
                            type="button"
                            onClick={() => setOrderForm(prev => ({ ...prev, color: colorName }))}
                            className={`px-3 py-1 rounded-lg text-xs font-bold transition-all ${
                              orderForm.color === colorName
                                ? 'bg-[#ce112d] text-white shadow-2xs'
                                : 'bg-zinc-100 text-zinc-700 hover:bg-zinc-200'
                            }`}
                          >
                            {colorName}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* In-Chat Customer Information Inputs */}
                {orderStep === 'details' && (
                <div className="space-y-2 pt-1 border-t border-zinc-100">
                  <label className="text-[10px] font-bold uppercase tracking-wider text-zinc-500 block">
                    {c.addressSection}
                  </label>

                  <label className="flex items-start gap-2.5 rounded-xl border border-zinc-200 bg-white px-3 py-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={orderForm.isGift}
                      onChange={e => setOrderForm(prev => ({
                        ...prev,
                        isGift: e.target.checked,
                        ...(e.target.checked ? {} : { recipientName: '', recipientPhone: '' }),
                      }))}
                      className="mt-0.5 h-4 w-4 accent-[#ce112d] shrink-0"
                    />
                    <span className="min-w-0">
                      <span className="flex items-center gap-1 text-sm font-bold text-zinc-900">
                        <Gift size={13} className="text-[#ce112d]" />
                        {language === 'bn' ? 'প্রিয়জনকে গিফট পাঠাচ্ছি' : 'Sending a gift to someone special'}
                      </span>
                      <span className="block text-[11px] text-zinc-500 leading-snug mt-0.5">
                        {language === 'bn'
                          ? 'প্রাপকের তথ্য আলাদা; কনফার্ম কল আপনার নম্বরে।'
                          : 'Recipient separate; confirmation calls go to you.'}
                      </span>
                    </span>
                  </label>
                  
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                      type="text"
                      placeholder={orderForm.isGift ? (language === 'bn' ? 'আপনার নাম' : 'Your name') : c.namePh}
                      value={orderForm.name}
                      onChange={e => setOrderForm(prev => ({ ...prev, name: e.target.value }))}
                      className="w-full px-3 py-2.5 bg-slate-50 border border-zinc-200 rounded-xl text-[16px] font-medium focus:outline-none focus:border-[#ce112d]"
                    />
                    <input
                      type="tel"
                      placeholder={orderForm.isGift ? (language === 'bn' ? 'যোগাযোগের নম্বর' : 'Your number') : c.phonePh}
                      value={orderForm.phone}
                      onChange={e => setOrderForm(prev => ({ ...prev, phone: e.target.value }))}
                      className="w-full px-3 py-2.5 bg-slate-50 border border-zinc-200 rounded-xl text-[16px] font-medium focus:outline-none focus:border-[#ce112d]"
                    />
                  </div>
                  <input
                    type="email"
                    inputMode="email"
                    autoComplete="email"
                    placeholder={language === 'bn' ? 'ইমেইল (ঐচ্ছিক) — অর্ডার কনফার্মেশন' : 'Email (optional) — order confirmation'}
                    value={orderForm.email}
                    onChange={e => setOrderForm(prev => ({ ...prev, email: e.target.value }))}
                    className="w-full px-3 py-2.5 bg-slate-50 border border-zinc-200 rounded-xl text-[16px] font-medium focus:outline-none focus:border-[#ce112d]"
                  />

                  {orderForm.isGift && (
                    <div className="space-y-2 rounded-xl border border-[#ce112d]/20 bg-[#ce112d]/5 p-2.5">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-[#ce112d]">
                        {language === 'bn' ? 'প্রাপকের তথ্য' : 'Recipient'}
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <input
                          type="text"
                          placeholder={language === 'bn' ? 'প্রাপকের নাম' : "Recipient's name"}
                          value={orderForm.recipientName}
                          onChange={e => setOrderForm(prev => ({ ...prev, recipientName: e.target.value }))}
                          className="w-full px-3 py-2.5 bg-white border border-zinc-200 rounded-xl text-[16px] font-medium focus:outline-none focus:border-[#ce112d]"
                        />
                        <input
                          type="tel"
                          placeholder={language === 'bn' ? 'প্রাপকের মোবাইল' : "Recipient's mobile"}
                          value={orderForm.recipientPhone}
                          onChange={e => setOrderForm(prev => ({ ...prev, recipientPhone: e.target.value.replace(/[^0-9+]/g, '') }))}
                          className="w-full px-3 py-2.5 bg-white border border-zinc-200 rounded-xl text-[16px] font-medium focus:outline-none focus:border-[#ce112d]"
                        />
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <PlaceSelect
                      value={orderForm.district}
                      onChange={(district) => setOrderForm(prev => ({ ...prev, district, upazila: '' }))}
                      placeholder={language === 'bn' ? 'জেলা নির্বাচন করুন' : 'Select District'}
                      options={allDistricts.map(d => ({ value: d, label: placeLabel(d, language) }))}
                      className="w-full px-3 py-2.5 bg-slate-50 border border-zinc-200 rounded-xl text-[16px] font-medium text-left"
                    />
                    <PlaceSelect
                      value={orderForm.upazila}
                      onChange={(upazila) => setOrderForm(prev => ({ ...prev, upazila }))}
                      placeholder={localityPrompt(orderForm.district, language)}
                      options={localityOptionList(orderForm.district, language)}
                      className="w-full px-3 py-2.5 bg-slate-50 border border-zinc-200 rounded-xl text-[16px] font-medium text-left"
                    />
                  </div>

                  {orderForm.district && orderForm.upazila && (
                    <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-white border border-zinc-200">
                      <MapPin size={13} className="text-zinc-500 shrink-0" />
                      <span className="text-xs font-semibold text-zinc-800 leading-snug">
                        {formatLocation(orderForm.district, orderForm.upazila, language)}
                      </span>
                    </div>
                  )}

                  <textarea
                    rows={2}
                    placeholder={orderForm.isGift
                      ? (language === 'bn' ? 'প্রাপকের ঠিকানা' : "Recipient's address")
                      : c.addressPh}
                    value={orderForm.address}
                    onChange={e => setOrderForm(prev => ({ ...prev, address: e.target.value }))}
                    className="w-full px-3 py-2.5 bg-slate-50 border border-zinc-200 rounded-xl text-[16px] font-medium focus:outline-none focus:border-[#ce112d] resize-none"
                  />
                </div>
                )}

                {/* Delivery Note & Bill Calculation */}
                {(() => {
                  const deliveryInfo = calculateDelivery(orderForm.district, orderForm.upazila);
                  const subtotal = (parseFloat(orderModalProduct.price) || 0) * orderForm.quantity;
                  const total = subtotal + deliveryInfo.charge;
                  const advanceAmount = getAdvanceAmount(orderModalProduct, deliveryInfo);
                  return (
                    <>
                    <div className="p-2.5 bg-slate-50 rounded-xl border border-zinc-100 text-xs space-y-1">
                      <div className="flex justify-between items-center text-zinc-600 font-medium">
                        <span>{c.productPrice}</span>
                        <span>Tk{subtotal}</span>
                      </div>
                      <div className="flex justify-between items-center text-zinc-600 font-medium">
                        <span>{c.deliveryCharge}</span>
                        <span className={deliveryInfo.isFree ? "text-emerald-600 font-bold" : ""}>
                          {deliveryInfo.isFree ? c.freeDelivery : `Tk${deliveryInfo.charge}`}
                        </span>
                      </div>
                      <div className="flex justify-between items-center pt-1 border-t border-zinc-200 font-black text-[#ce112d]">
                        <span>{c.totalBill}</span>
                        <span className="text-sm">Tk{total}</span>
                      </div>
                      <p className="text-[10px] text-zinc-500 pt-1 leading-relaxed">{deliveryInfo.note}</p>
                    </div>

                    {orderStep === 'payment' && (
                      <div className="space-y-2 p-3 rounded-xl border border-[#ce112d]/25 bg-red-50/40">
                        <button
                          type="button"
                          onClick={() => { setOrderStep('details'); setOrderError(''); }}
                          className="text-[10px] font-bold text-zinc-500 hover:text-zinc-800 flex items-center gap-1"
                        >
                          <ChevronLeft size={12} /> {c.backDetails}
                        </button>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[10px] font-black uppercase tracking-wider text-[#ce112d]">
                            {orderModalProduct.is_exclusive
                              ? c.advancePay
                              : (deliveryInfo.isFree ? c.confirmationFee : c.advancePay)}
                          </span>
                          <span className="text-sm font-black text-[#ce112d]">Tk{advanceAmount}</span>
                        </div>
                        <p className="text-[11px] font-medium text-zinc-700 leading-relaxed">
                          {c.sendBkash(advanceAmount, Math.max(0, total - advanceAmount))}
                        </p>
                        <div className="flex items-center justify-between gap-2 p-2.5 bg-white rounded-xl border border-zinc-200">
                          <div className="flex items-center gap-2 min-w-0">
                            <Phone size={14} className="text-[#ce112d] shrink-0" />
                            <span className="font-mono font-black text-zinc-900 text-sm tracking-wide">{BKASH_NUMBER}</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleCopyNumber(BKASH_NUMBER)}
                            className={`shrink-0 px-2 py-1 rounded-lg text-[10px] font-bold flex items-center gap-1 transition-all ${
                              copiedNumber ? 'bg-emerald-500 text-white' : 'bg-zinc-100 text-zinc-700 hover:bg-zinc-200'
                            }`}
                          >
                            {copiedNumber ? <Check size={12} /> : <Copy size={12} />}
                            {copiedNumber ? c.copied : c.copyNumber}
                          </button>
                        </div>
                        <input
                          type="tel"
                          placeholder={c.senderPh}
                          value={orderForm.senderNumber}
                          onChange={e => setOrderForm(prev => ({ ...prev, senderNumber: e.target.value }))}
                          className="w-full px-3 py-2 bg-white border border-zinc-200 rounded-xl text-xs font-medium focus:outline-none focus:border-[#ce112d]"
                        />
                        <p className="text-[10px] text-zinc-500 flex items-start gap-1.5">
                          <Info size={12} className="shrink-0 mt-0.5" />
                          <span>{c.advanceNote}</span>
                        </p>
                      </div>
                    )}
                    </>
                  );
                })()}

                {orderError && (
                  <p className="text-[11px] font-bold text-red-600 bg-red-50 p-2 rounded-lg">
                    {orderError}
                  </p>
                )}

                {/* Two Action Buttons: Add to Bag & Direct Confirm In-Chat Order */}
                <div className="grid grid-cols-2 gap-2 pt-1">
                  {orderStep === 'details' ? (
                  <button
                    type="button"
                    onClick={() => {
                      addToCart(orderModalProduct, orderForm.color, orderForm.size, orderForm.quantity);
                      setOrderModalProduct(null);
                      setMessages(prev => [
                        ...prev,
                        {
                          id: 'cart-added-' + Date.now(),
                          role: 'assistant',
                          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
                          content: c.cartAdded(orderModalProduct.name)
                        }
                      ]);
                    }}
                    className="py-2.5 px-3 bg-zinc-100 hover:bg-zinc-200 text-zinc-800 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 active:scale-95 border border-zinc-200"
                  >
                    <ShoppingCart size={14} />
                    <span>{c.addToBag}</span>
                  </button>
                  ) : (
                  <button
                    type="button"
                    onClick={() => { setOrderStep('details'); setOrderError(''); }}
                    className="py-2.5 px-3 bg-zinc-100 hover:bg-zinc-200 text-zinc-800 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 active:scale-95 border border-zinc-200"
                  >
                    <ChevronLeft size={14} />
                    <span>{c.backDetails}</span>
                  </button>
                  )}

                  <button
                    type="button"
                    disabled={isLoading}
                    onClick={handleCompleteOrder}
                    className="py-2.5 px-3 bg-[#ce112d] hover:bg-[#b00e26] text-white rounded-xl text-xs font-black uppercase tracking-wider transition-all shadow-md shadow-red-900/20 flex items-center justify-center gap-1.5 active:scale-95 disabled:opacity-50"
                  >
                    {isLoading ? (
                      <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                    ) : (
                      <>
                        <ShoppingBag size={14} />
                        <span>{orderStep === 'payment' ? c.confirmOrder : c.nextPayment}</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            )}

            {/* Assistant Typing Indicator */}
            {isLoading && !orderModalProduct && (
              <div className="flex items-center gap-2.5 px-3.5 py-2.5 bg-white border border-zinc-200 rounded-2xl rounded-tl-xs shadow-2xs w-fit max-w-[70%]" aria-live="polite" aria-label={c.typing}>
                <span className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider">{c.typing}</span>
                <div className="flex items-center gap-1">
                  <span className="w-1.5 h-1.5 bg-[#ce112d] rounded-full typing-dot" />
                  <span className="w-1.5 h-1.5 bg-[#ce112d] rounded-full typing-dot" />
                  <span className="w-1.5 h-1.5 bg-[#ce112d] rounded-full typing-dot" />
                </div>
              </div>
            )}

            <div ref={messagesEndRef} />
          </div>

          {/* Footer Input Area - Ultra Minimalist Clean with Mobile Safe Area */}
          <div className="p-3 bg-white border-t border-zinc-100 shrink-0 chat-panel-footer">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleSendMessage();
              }}
              className="flex items-center gap-2"
            >
              <input
                ref={inputRef}
                type="text"
                value={inputMessage}
                onChange={(e) => setInputMessage(e.target.value)}
                placeholder={isLoggedIn ? c.placeholder : c.loginRequired}
                disabled={isLoading || !isLoggedIn}
                className="flex-1 px-4 py-2.5 bg-slate-50 border border-zinc-200 rounded-full text-xs font-medium focus:outline-none focus:border-[#ce112d] focus:bg-white transition-all disabled:opacity-50"
              />
              <button
                type="submit"
                disabled={!isLoggedIn || !inputMessage.trim() || isLoading}
                className="w-10 h-10 bg-[#ce112d] hover:bg-[#b30e25] text-white rounded-full flex items-center justify-center transition-all shadow-2xs active:scale-95 disabled:opacity-40 disabled:pointer-events-none shrink-0"
              >
                <Send size={15} />
              </button>
            </form>
          </div>

        </div>
      )}
    </>
  );
}
