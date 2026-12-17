import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { useLanguage } from '../contexts/LanguageContext';
import { API_URL, getToken } from '../api/client';
import GuestTrack from '../components/GuestTrack';
import { Package, LogOut, Phone, ChevronRight, ShoppingBag, Clock, CheckCircle2, Truck, XCircle, User, Bell, BellRing, Mail, Lock, Eye, EyeOff, Loader2 } from 'lucide-react';
import {
  pushSupported,
  enableBrowserPush,
  disableBrowserPush,
  hasActivePushSubscription,
  getPushPermissionState,
} from '../utils/pushNotifications';

// Google Identity Services script loader
function useGoogleScript() {
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (window.google?.accounts?.id) {
      setLoaded(true);
      return;
    }
    const existingScript = document.querySelector('script[src="https://accounts.google.com/gsi/client"]');
    if (existingScript) {
      existingScript.addEventListener('load', () => setLoaded(true));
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

const ORDER_STATUS_CONFIG = {
  'Pending': { icon: Clock, color: 'text-amber-500', bg: 'bg-amber-500/10', label: 'Pending', labelBn: 'অপেক্ষমান' },
  'Confirmed': { icon: CheckCircle2, color: 'text-blue-500', bg: 'bg-blue-500/10', label: 'Confirmed', labelBn: 'নিশ্চিত' },
  'Shipped': { icon: Truck, color: 'text-violet-500', bg: 'bg-violet-500/10', label: 'Shipped', labelBn: 'শিপড' },
  'Delivered': { icon: CheckCircle2, color: 'text-emerald-500', bg: 'bg-emerald-500/10', label: 'Delivered', labelBn: 'ডেলিভারড' },
  'Cancelled': { icon: XCircle, color: 'text-red-500', bg: 'bg-red-500/10', label: 'Cancelled', labelBn: 'বাতিল' },
  'Canceled': { icon: XCircle, color: 'text-red-500', bg: 'bg-red-500/10', label: 'Cancelled', labelBn: 'বাতিল' },
  'Deleted': { icon: XCircle, color: 'text-zinc-500', bg: 'bg-zinc-500/10', label: 'Deleted', labelBn: 'মুছে ফেলা' },
};

export default function AccountPage() {
  const { user, isLoggedIn, loading: authLoading, loginWithGoogle, loginWithPassword, registerWithPassword, logout } = useAuth();
  const { language, t } = useLanguage();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const fromTrackOrder = searchParams.get('track') === '1';
  const googleScriptLoaded = useGoogleScript();
  const googleBtnRef = useRef(null);
  const ordersSectionRef = useRef(null);

  const [authMode, setAuthMode] = useState(() =>
    searchParams.get('mode') === 'signup' ? 'signup' : 'signin'
  );
  const [authForm, setAuthForm] = useState({ name: '', identifier: '', mobile: '', email: '', password: '' });
  const [showPassword, setShowPassword] = useState(false);
  const [authSubmitting, setAuthSubmitting] = useState(false);

  const [orders, setOrders] = useState([]);
  const [loadingOrders, setLoadingOrders] = useState(false);
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [pushEnabled, setPushEnabled] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushMessage, setPushMessage] = useState('');
  const [loginError, setLoginError] = useState('');
  const [phone, setPhone] = useState('');
  const [editingPhone, setEditingPhone] = useState(false);
  const [phoneError, setPhoneError] = useState('');
  const [pushPermission, setPushPermission] = useState(null);
  const [pushAskSkipped, setPushAskSkipped] = useState(() => {
    try { return sessionStorage.getItem('bb_push_ask_skipped') === '1'; } catch (_) { return false; }
  });
  const { updatePhone } = useAuth();

  const googleClientId = import.meta.env.VITE_GOOGLE_CLIENT_ID;

  // Initialize Google Sign-In button
  useEffect(() => {
    if (!googleScriptLoaded || isLoggedIn || !googleClientId || !googleBtnRef.current) return;

    window.google.accounts.id.initialize({
      client_id: googleClientId,
      callback: async (response) => {
        setLoginError('');
        const result = await loginWithGoogle(response.credential);
        if (result.error) {
          setLoginError(result.error);
        }
      }
    });

    window.google.accounts.id.renderButton(googleBtnRef.current, {
      theme: 'outline',
      size: 'large',
      text: 'continue_with',
      shape: 'rectangular',
      width: Math.min(320, Math.max(260, (typeof window !== 'undefined' ? window.innerWidth : 320) - 64)),
    });
  }, [googleScriptLoaded, isLoggedIn, googleClientId, loginWithGoogle]);

  // Fetch orders when logged in
  const fetchOrders = useCallback(async () => {
    const token = getToken();
    if (!token) return;
    setLoadingOrders(true);
    try {
      const res = await fetch(`${API_URL}/api/account/orders`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (res.ok) {
        const data = await res.json();
        setOrders(data.data || []);
      }
    } catch (_) { /* ignore */ }
    finally { setLoadingOrders(false); }
  }, []);

  const fetchNotifications = useCallback(async () => {
    const token = getToken();
    if (!token) return;
    try {
      const res = await fetch(`${API_URL}/api/account/notifications`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const text = await res.text();
      if (!res.ok || !text) {
        setNotifications([]);
        setUnreadCount(0);
        return;
      }
      let data = {};
      try { data = JSON.parse(text); } catch { return; }
      setNotifications(data.data || []);
      setUnreadCount(data.unread || 0);
    } catch (_) { /* ignore */ }
  }, []);

  const markNotificationsRead = async (notificationId) => {
    const token = getToken();
    if (!token) return;
    try {
      await fetch(`${API_URL}/api/account/notifications/read`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(notificationId ? { notification_id: notificationId } : { all: true }),
      });
      await fetchNotifications();
    } catch (_) { /* ignore */ }
  };

  useEffect(() => {
    if (isLoggedIn) {
      fetchOrders();
      fetchNotifications();
      if (user?.phone) setPhone(user.phone);
      hasActivePushSubscription().then(setPushEnabled).catch(() => setPushEnabled(false));
      getPushPermissionState()
        .then((state) => {
          setPushPermission(state);
        })
        .catch(() => setPushPermission('unsupported'));
    }
  }, [isLoggedIn, fetchOrders, fetchNotifications, user]);

  useEffect(() => {
    if (pushPermission !== 'denied' || pushAskSkipped) return;
    const timer = setTimeout(() => {
      try { sessionStorage.setItem('bb_push_ask_skipped', '1'); } catch (_) {}
    }, 0);
    return () => clearTimeout(timer);
  }, [pushPermission, pushAskSkipped]);

  useEffect(() => {
    if (!isLoggedIn || !fromTrackOrder || loadingOrders) return;
    const t = setTimeout(() => {
      ordersSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 150);
    return () => clearTimeout(t);
  }, [isLoggedIn, fromTrackOrder, loadingOrders]);

  const handleTogglePush = async () => {
    setPushBusy(true);
    setPushMessage('');
    try {
      if (pushEnabled) {
        await disableBrowserPush();
        setPushEnabled(false);
        setPushMessage(language === 'bn' ? 'ব্রাউজার নোটিফিকেশন বন্ধ করা হয়েছে' : 'Browser notifications turned off');
      } else {
        const state = await getPushPermissionState();
        if (state === 'unsupported') {
          setPushMessage(language === 'bn' ? 'এই ডিভাইসে সাপোর্ট নেই' : 'Not supported on this device');
          return;
        }
        if (state === 'denied') {
          setPushMessage(
            language === 'bn'
              ? 'ব্রাউজার সেটিংস থেকে নোটিফিকেশন অনুমতি দিন'
              : 'Allow notifications in browser settings first'
          );
          return;
        }
        await enableBrowserPush();
        setPushEnabled(true);
        setPushMessage(
          language === 'bn'
            ? 'ব্রাউজার নোটিফিকেশন চালু হয়েছে'
            : 'Browser notifications enabled'
        );
      }
    } catch (err) {
      setPushMessage(err.message || 'Failed');
    } finally {
      setPushBusy(false);
    }
  };

  const handleSavePhone = async () => {
    const digits = String(phone || '').replace(/\D/g, '');
    const normalized = digits.startsWith('880') && digits.length >= 13 ? `0${digits.slice(3)}` : digits;
    if (!/^01[3-9]\d{8}$/.test(normalized)) {
      setPhoneError(language === 'bn' ? 'সঠিক মোবাইল নম্বর দিন (01XXXXXXXXX)' : 'Enter a valid mobile number (01XXXXXXXXX)');
      return;
    }
    setPhoneError('');
    const result = await updatePhone(normalized);
    if (!result.error) {
      setPhone(normalized);
      setEditingPhone(false);
    } else {
      setPhoneError(language === 'bn' ? 'নম্বর সেভ হয়নি। আবার চেষ্টা করুন।' : 'Could not save the number. Try again.');
    }
  };

  const handleEnableFromSetup = async () => {
    setPushBusy(true);
    setPushMessage('');
    try {
      const state = await getPushPermissionState();
      if (state === 'unsupported') {
        setPushPermission('unsupported');
        return;
      }
      if (state === 'denied') {
        setPushPermission('denied');
        setPushMessage(language === 'bn' ? 'ব্রাউজার সেটিংস থেকে নোটিফিকেশন অনুমতি দিন' : 'Allow notifications in browser settings first');
        return;
      }
      await enableBrowserPush();
      setPushEnabled(true);
      setPushPermission('granted');
    } catch (err) {
      const state = await getPushPermissionState().catch(() => 'default');
      setPushPermission(state);
      setPushMessage(
        state === 'denied'
          ? (language === 'bn' ? 'ব্রাউজার সেটিংস থেকে নোটিফিকেশন অনুমতি দিন' : 'Allow notifications in browser settings first')
          : (err.message || 'Failed')
      );
    } finally {
      setPushBusy(false);
    }
  };

  const formatDate = (dateStr) => {
    if (!dateStr) return '';
    const d = new Date(dateStr);
    return d.toLocaleDateString(language === 'bn' ? 'bn-BD' : 'en-US', {
      day: 'numeric', month: 'short', year: 'numeric'
    });
  };

  // Loading state
  if (authLoading) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center">
        <div className="w-8 h-8 border-3 border-zinc-300 border-t-[#ce112d] rounded-full animate-spin" />
      </div>
    );
  }

  if (!isLoggedIn && fromTrackOrder) {
    return <GuestTrack />;
  }

  const handleAuthSubmit = async (e) => {
    e.preventDefault();
    if (authSubmitting) return;
    setLoginError('');

    if (authMode === 'signin') {
      const idVal = authForm.identifier.trim();
      if (!idVal || !authForm.password) {
        setLoginError(
          language === 'bn'
            ? 'মোবাইল নম্বর/ইমেইল এবং পাসওয়ার্ড দিন।'
            : 'Please enter your mobile/email and password.'
        );
        return;
      }
      setAuthSubmitting(true);
      const isEmail = idVal.includes('@');
      const res = await loginWithPassword({
        email: isEmail ? idVal : '',
        mobile: isEmail ? '' : idVal,
        password: authForm.password,
      });
      setAuthSubmitting(false);
      if (res?.error) setLoginError(res.error);
      return;
    }

    // Sign Up
    const cleanName = authForm.name.trim();
    const cleanMobile = authForm.mobile.trim();
    const cleanEmail = authForm.email.trim();
    if (!cleanName || !cleanMobile || !authForm.password) {
      setLoginError(
        language === 'bn'
          ? 'নাম, মোবাইল নম্বর এবং পাসওয়ার্ড দিন।'
          : 'Name, mobile number, and password are required.'
      );
      return;
    }
    if (authForm.password.length < 6) {
      setLoginError(
        language === 'bn'
          ? 'পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।'
          : 'Password must be at least 6 characters.'
      );
      return;
    }
    setAuthSubmitting(true);
    const res = await registerWithPassword({
      name: cleanName,
      mobile: cleanMobile,
      email: cleanEmail,
      password: authForm.password,
    });
    setAuthSubmitting(false);
    if (res?.error) setLoginError(res.error);
  };

  // Not logged in — show professional Sign In / Sign Up card
  if (!isLoggedIn) {
    const isSignUp = authMode === 'signup';
    return (
      <div className="min-h-[70vh] flex items-center justify-center px-4 py-10 md:py-14">
        <div className="w-full max-w-md bg-white border border-zinc-200/80 rounded-3xl p-6 sm:p-8 shadow-xl shadow-black/5 space-y-6">
          {/* Header */}
          <div className="text-center space-y-2">
            <div className={`w-14 h-14 mx-auto rounded-2xl flex items-center justify-center ${fromTrackOrder ? 'bg-[#ce112d]/10' : 'bg-zinc-100'}`}>
              {fromTrackOrder ? (
                <Package size={26} className="text-[#ce112d]" />
              ) : (
                <User size={26} className="text-[#ce112d]" />
              )}
            </div>
            <h1 className="text-xl sm:text-2xl font-extrabold text-zinc-900 tracking-tight">
              {fromTrackOrder
                ? (language === 'bn' ? 'অর্ডার ট্র্যাক করতে সাইন ইন করুন' : 'Sign in to track your order')
                : isSignUp
                  ? (language === 'bn' ? 'নতুন অ্যাকাউন্ট তৈরি করুন' : 'Create your account')
                  : (language === 'bn' ? 'স্বাগতম! সাইন ইন করুন' : 'Welcome back')}
            </h1>
            <p className="text-xs sm:text-sm text-zinc-500 leading-relaxed">
              {fromTrackOrder
                ? (language === 'bn'
                  ? 'আপনার প্রোফাইলের সাথে যুক্ত অর্ডারগুলো দেখতে সাইন ইন করুন।'
                  : 'Sign in to view orders linked to your account.')
                : (language === 'bn'
                  ? 'অর্ডার ট্র্যাক করতে এবং দ্রুত চেকআউট করতে লগইন করুন'
                  : 'Track orders and enjoy faster checkout')}
            </p>
          </div>

          {/* Sign In / Sign Up Tabs */}
          <div className="grid grid-cols-2 p-1 rounded-2xl bg-zinc-100 border border-zinc-200/70">
            {[
              { id: 'signin', label: language === 'bn' ? 'সাইন ইন' : 'Sign In' },
              { id: 'signup', label: language === 'bn' ? 'সাইন আপ' : 'Sign Up' },
            ].map((tab) => {
              const active = authMode === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setAuthMode(tab.id);
                    setLoginError('');
                  }}
                  className={`h-10 rounded-xl text-xs font-bold transition-all ${
                    active
                      ? 'bg-white text-zinc-900 shadow-sm'
                      : 'text-zinc-500 hover:text-zinc-800'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {/* Password / Mobile Form */}
          <form onSubmit={handleAuthSubmit} className="space-y-3">
            {isSignUp && (
              <>
                <div className="relative">
                  <User size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-zinc-400" />
                  <input
                    type="text"
                    required
                    value={authForm.name}
                    onChange={(e) => setAuthForm((p) => ({ ...p, name: e.target.value }))}
                    placeholder={language === 'bn' ? 'আপনার পুরো নাম' : 'Full name'}
                    className="w-full h-11 pl-10 pr-3.5 rounded-xl bg-zinc-50 border border-zinc-200 text-sm text-zinc-900 placeholder:text-zinc-400 outline-none focus:border-[#ce112d] focus:bg-white transition-colors"
                  />
                </div>
                <div className="relative">
                  <Phone size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-zinc-400" />
                  <input
                    type="tel"
                    inputMode="numeric"
                    required
                    value={authForm.mobile}
                    onChange={(e) => setAuthForm((p) => ({ ...p, mobile: e.target.value.replace(/[^0-9+]/g, '') }))}
                    placeholder="01XXXXXXXXX"
                    className="w-full h-11 pl-10 pr-3.5 rounded-xl bg-zinc-50 border border-zinc-200 text-sm text-zinc-900 placeholder:text-zinc-400 outline-none focus:border-[#ce112d] focus:bg-white transition-colors"
                  />
                </div>
                <div className="relative">
                  <Mail size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-zinc-400" />
                  <input
                    type="email"
                    value={authForm.email}
                    onChange={(e) => setAuthForm((p) => ({ ...p, email: e.target.value }))}
                    placeholder={language === 'bn' ? 'ইমেইল (ঐচ্ছিক)' : 'Email (optional)'}
                    className="w-full h-11 pl-10 pr-3.5 rounded-xl bg-zinc-50 border border-zinc-200 text-sm text-zinc-900 placeholder:text-zinc-400 outline-none focus:border-[#ce112d] focus:bg-white transition-colors"
                  />
                </div>
              </>
            )}

            {!isSignUp && (
              <div className="relative">
                <User size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-zinc-400" />
                <input
                  type="text"
                  required
                  value={authForm.identifier}
                  onChange={(e) => setAuthForm((p) => ({ ...p, identifier: e.target.value }))}
                  placeholder={language === 'bn' ? 'মোবাইল নম্বর বা ইমেইল' : 'Mobile number or email'}
                  className="w-full h-11 pl-10 pr-3.5 rounded-xl bg-zinc-50 border border-zinc-200 text-sm text-zinc-900 placeholder:text-zinc-400 outline-none focus:border-[#ce112d] focus:bg-white transition-colors"
                />
              </div>
            )}

            <div className="relative">
              <Lock size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-zinc-400" />
              <input
                type={showPassword ? 'text' : 'password'}
                required
                value={authForm.password}
                onChange={(e) => setAuthForm((p) => ({ ...p, password: e.target.value }))}
                placeholder={
                  isSignUp
                    ? (language === 'bn' ? 'পাসওয়ার্ড (কমপক্ষে ৬ অক্ষর)' : 'Password (min 6 characters)')
                    : (language === 'bn' ? 'পাসওয়ার্ড' : 'Password')
                }
                className="w-full h-11 pl-10 pr-10 rounded-xl bg-zinc-50 border border-zinc-200 text-sm text-zinc-900 placeholder:text-zinc-400 outline-none focus:border-[#ce112d] focus:bg-white transition-colors"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700 p-1"
              >
                {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>

            {loginError && (
              <p className="text-xs font-medium text-red-600 bg-red-50 border border-red-200/80 px-3 py-2.5 rounded-xl text-left">
                {loginError}
              </p>
            )}

            <button
              type="submit"
              disabled={authSubmitting}
              className="w-full h-11 rounded-xl bg-[#ce112d] hover:bg-[#b00e26] text-white text-xs font-bold uppercase tracking-wider shadow-md shadow-red-600/15 transition-all flex items-center justify-center gap-2 disabled:opacity-60 active:scale-[0.99]"
            >
              {authSubmitting && <Loader2 size={15} className="animate-spin" />}
              <span>
                {isSignUp
                  ? (language === 'bn' ? 'অ্যাকাউন্ট খুলুন' : 'Create Account')
                  : (language === 'bn' ? 'সাইন ইন করুন' : 'Sign In')}
              </span>
            </button>
          </form>

          {/* Divider */}
          {googleClientId && (
            <>
              <div className="flex items-center gap-3">
                <div className="flex-1 h-px bg-zinc-200" />
                <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                  {language === 'bn' ? 'অথবা' : 'or'}
                </span>
                <div className="flex-1 h-px bg-zinc-200" />
              </div>

              {/* Google Sign-In Button */}
              <div className="flex justify-center w-full">
                <div ref={googleBtnRef} className="min-h-[44px] w-full max-w-[320px] flex justify-center" />
              </div>
            </>
          )}

          {/* Continue as guest */}
          <div className="text-center pt-1">
            <button
              type="button"
              onClick={() => navigate('/')}
              className="text-xs font-semibold text-zinc-500 hover:text-zinc-900 transition-colors"
            >
              {language === 'bn' ? '← কেনাকাটা চালিয়ে যান' : '← Continue shopping as guest'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const needsPhone = !String(user?.phone || '').trim();
  const needsPush = pushSupported() && !pushAskSkipped && (pushPermission === 'default' || pushPermission === 'denied');
  const checkingPush = !needsPhone && pushSupported() && !pushAskSkipped && pushPermission == null;

  if (needsPhone || needsPush || checkingPush) {
    return (
      <div className="max-w-md mx-auto px-4 py-10">
        <div className="bg-surface-card border border-[var(--border-color)] rounded-2xl p-6 shadow-card space-y-5">
          <div className="flex items-center gap-3">
            {user?.avatar_url ? (
              <img src={user.avatar_url} alt="" className="w-12 h-12 rounded-full object-cover ring-2 ring-zinc-200" referrerPolicy="no-referrer" />
            ) : (
              <div className="w-12 h-12 rounded-full bg-[#ce112d] flex items-center justify-center text-white text-lg font-bold">
                {user?.name?.charAt(0)?.toUpperCase() || '?'}
              </div>
            )}
            <div className="min-w-0">
              <h1 className="text-lg font-bold text-content-primary truncate">{user?.name}</h1>
              <p className="text-xs text-content-secondary truncate">{user?.email}</p>
            </div>
          </div>

          {needsPhone ? (
            <div className="space-y-3">
              <p className="text-sm font-bold text-content-primary flex items-center gap-2">
                <Phone size={16} className="text-[#ce112d]" />
                {language === 'bn' ? 'মোবাইল নম্বর দিন' : 'Add your mobile number'}
              </p>
              <p className="text-xs text-content-secondary leading-relaxed">
                {language === 'bn'
                  ? 'অর্ডার আপডেট এই একাউন্টের সাথে মেলাতে মোবাইল নম্বর দিন।'
                  : 'Add your mobile number so order updates stay on this account.'}
              </p>
              <input
                type="tel"
                inputMode="numeric"
                value={phone}
                onChange={(e) => {
                  setPhone(e.target.value.replace(/[^0-9+]/g, ''));
                  if (phoneError) setPhoneError('');
                }}
                placeholder="01XXXXXXXXX"
                className="w-full text-sm px-3 py-3 rounded-xl border border-[var(--border-color)] bg-surface-input text-content-primary"
              />
              {phoneError && <p className="text-[11px] text-[#ce112d]">{phoneError}</p>}
              <button
                type="button"
                onClick={handleSavePhone}
                className="w-full px-4 py-3 rounded-xl text-[11px] font-black uppercase tracking-wider bg-[#ce112d] text-white"
              >
                {language === 'bn' ? 'নম্বর সেভ করুন' : 'Save number'}
              </button>
            </div>
          ) : checkingPush ? (
            <div className="flex items-center justify-center py-8">
              <div className="w-6 h-6 border-2 border-zinc-300 border-t-[#ce112d] rounded-full animate-spin" />
            </div>
          ) : (
            <div className="space-y-3">
              <p className="text-sm font-bold text-content-primary flex items-center gap-2">
                <BellRing size={16} className="text-[#ce112d]" />
                {language === 'bn' ? 'নোটিফিকেশন চালু করুন' : 'Turn on notifications'}
              </p>
              <p className="text-xs text-content-secondary leading-relaxed">
                {pushPermission === 'denied'
                  ? (language === 'bn'
                    ? 'ব্রাউজার সেটিংস থেকে নোটিফিকেশন অনুমতি দিন। তারপর এখানে আবার চালু করতে পারবেন।'
                    : 'Allow notifications in your browser settings, then turn them on here.')
                  : (language === 'bn'
                    ? 'নতুন প্রোডাক্ট এলে ফোনে খবর পেতে নোটিফিকেশন চালু করুন। Allow চাপুন।'
                    : 'Turn on notifications to hear when a new product arrives. Tap Allow.')}
              </p>
              {pushMessage && <p className="text-[11px] text-[#ce112d] font-medium">{pushMessage}</p>}
              {pushPermission === 'denied' ? (
                <button
                  type="button"
                  onClick={() => {
                    try { sessionStorage.setItem('bb_push_ask_skipped', '1'); } catch (_) {}
                    setPushAskSkipped(true);
                  }}
                  className="w-full px-4 py-3 rounded-xl text-[11px] font-black uppercase tracking-wider bg-[#ce112d] text-white"
                >
                  {language === 'bn' ? 'একাউন্ট দেখুন' : 'View account'}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={pushBusy}
                  onClick={handleEnableFromSetup}
                  className="w-full px-4 py-3 rounded-xl text-[11px] font-black uppercase tracking-wider bg-[#ce112d] text-white disabled:opacity-50"
                >
                  {pushBusy ? '...' : (language === 'bn' ? 'চালু করুন' : 'Turn on')}
                </button>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={() => navigate('/')}
            className="text-sm text-content-tertiary hover:text-content-primary transition-colors"
          >
            {language === 'bn' ? '← কেনাকাটা চালিয়ে যান' : '← Continue shopping'}
          </button>
        </div>
      </div>
    );
  }

  // Logged in — show account page
  return (
    <div className="max-w-3xl mx-auto px-4 py-8 space-y-8">
      {/* Profile Card */}
      <div className="bg-surface-card border border-[var(--border-color)] rounded-2xl p-6 shadow-card">
        <div className="flex items-center gap-4">
          {user?.avatar_url ? (
            <img
              src={user.avatar_url}
              alt={user.name}
              className="w-16 h-16 rounded-full object-cover ring-2 ring-zinc-200"
              referrerPolicy="no-referrer"
            />
          ) : (
            <div className="w-16 h-16 rounded-full bg-[#ce112d] flex items-center justify-center text-white text-2xl font-bold">
              {user?.name?.charAt(0)?.toUpperCase() || '?'}
            </div>
          )}
          <div className="flex-1 min-w-0">
            <h2 className="text-xl font-bold text-content-primary truncate">{user?.name}</h2>
            <p className="text-sm text-content-secondary truncate">{user?.email}</p>

            {/* Phone number */}
            {editingPhone ? (
              <div className="flex items-center gap-2 mt-2">
                <input
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value.replace(/[^0-9+]/g, ''))}
                  placeholder="01XXXXXXXXX"
                  className="text-sm px-3 py-1.5 rounded-lg border border-[var(--border-color)] bg-surface-input text-content-primary w-40"
                />
                <button onClick={handleSavePhone} className="text-xs font-bold text-[#ce112d] hover:underline">
                  {language === 'bn' ? 'সেভ' : 'Save'}
                </button>
                <button onClick={() => setEditingPhone(false)} className="text-xs text-content-muted hover:underline">
                  {language === 'bn' ? 'বাতিল' : 'Cancel'}
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-2 mt-1">
                <Phone size={14} className="text-content-muted" />
                <span className="text-sm text-content-tertiary">
                  {user?.phone || (language === 'bn' ? 'ফোন নম্বর যোগ করুন' : 'Add phone number')}
                </span>
                <button onClick={() => setEditingPhone(true)} className="text-xs text-[#ce112d] hover:underline ml-1">
                  {language === 'bn' ? 'সম্পাদনা' : 'Edit'}
                </button>
              </div>
            )}
            {phoneError && editingPhone && (
              <p className="text-[11px] text-[#ce112d] mt-1">{phoneError}</p>
            )}
          </div>
        </div>

        <button
          onClick={() => { logout(); navigate('/'); }}
          className="mt-4 flex items-center gap-2 text-sm text-content-muted hover:text-red-500 transition-colors"
        >
          <LogOut size={16} />
          {language === 'bn' ? 'লগ আউট' : 'Sign out'}
        </button>
      </div>

      {/* Notifications */}
      <div>
        <div className="flex items-center justify-between gap-3 mb-4">
          <h3 className="text-lg font-bold text-content-primary flex items-center gap-2">
            <Bell size={20} />
            {language === 'bn' ? 'বিজ্ঞপ্তি' : 'Notifications'}
            {unreadCount > 0 && (
              <span className="text-[10px] font-black bg-[#ce112d] text-white px-2 py-0.5 rounded-full">
                {unreadCount}
              </span>
            )}
          </h3>
          {unreadCount > 0 && (
            <button
              type="button"
              onClick={() => markNotificationsRead(null)}
              className="text-[11px] font-bold text-[#ce112d] hover:underline"
            >
              {language === 'bn' ? 'সব পঠিত' : 'Mark all read'}
            </button>
          )}
        </div>

        {pushSupported() && (
          <div className="mb-4 p-4 rounded-xl border border-[var(--border-color)] bg-surface-card flex flex-col sm:flex-row sm:items-center gap-3 justify-between">
            <div className="min-w-0">
              <p className="text-sm font-bold text-content-primary flex items-center gap-2">
                <BellRing size={16} className="text-[#ce112d]" />
                {language === 'bn' ? 'ব্রাউজার নোটিফিকেশন' : 'Browser notifications'}
              </p>
              <p className="text-[11px] text-content-muted mt-1">
                {language === 'bn'
                  ? 'নতুন প্রোডাক্ট এলে ফোন/কম্পিউটারে পপ-আপ দেখাবে (Allow চাপুন)'
                  : 'Get a system popup when a new product is published'}
              </p>
              {pushMessage && (
                <p className="text-[11px] text-[#ce112d] mt-1 font-medium">{pushMessage}</p>
              )}
            </div>
            <button
              type="button"
              disabled={pushBusy}
              onClick={handleTogglePush}
              className={`shrink-0 px-4 py-2.5 rounded-xl text-[11px] font-black uppercase tracking-wider transition-all disabled:opacity-50 ${
                pushEnabled
                  ? 'bg-zinc-100 text-zinc-700 border border-zinc-200'
                  : 'bg-[#ce112d] text-white shadow-sm'
              }`}
            >
              {pushBusy
                ? '...'
                : pushEnabled
                  ? (language === 'bn' ? 'বন্ধ করুন' : 'Turn off')
                  : (language === 'bn' ? 'চালু করুন' : 'Enable')}
            </button>
          </div>
        )}

        {notifications.length === 0 ? (
          <div className="text-center py-8 text-sm text-content-muted border border-dashed border-[var(--border-color)] rounded-xl">
            {language === 'bn' ? 'কোনো বিজ্ঞপ্তি নেই' : 'No notifications yet'}
          </div>
        ) : (
          <div className="space-y-2">
            {notifications.map((n) => (
              <button
                key={n.id}
                type="button"
                onClick={() => {
                  if (!n.is_read) markNotificationsRead(n.id);
                  if (n.product_id) navigate(`/product/${n.product_id}`);
                }}
                className={`w-full text-left p-4 rounded-xl border transition-all ${
                  n.is_read
                    ? 'bg-surface-card border-[var(--border-color)]'
                    : 'bg-[#ce112d]/5 border-[#ce112d]/20'
                }`}
              >
                <p className="text-sm font-bold text-content-primary">{n.title}</p>
                <p className="text-xs text-content-secondary mt-1">{n.body}</p>
                <p className="text-[10px] text-content-muted mt-2">
                  {formatDate(n.created_at)}
                  {!n.is_read && (
                    <span className="ml-2 text-[#ce112d] font-bold">
                      {language === 'bn' ? 'নতুন' : 'New'}
                    </span>
                  )}
                </p>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Orders Section */}
      <div ref={ordersSectionRef}>
        <h3 className="text-lg font-bold text-content-primary mb-4 flex items-center gap-2">
          <Package size={20} />
          {language === 'bn' ? 'আপনার অর্ডারসমূহ' : 'Your Orders'}
        </h3>

        {loadingOrders ? (
          <div className="flex items-center justify-center py-12">
            <div className="w-6 h-6 border-2 border-zinc-300 border-t-[#ce112d] rounded-full animate-spin" />
          </div>
        ) : orders.length === 0 ? (
          <div className="text-center py-12 space-y-4">
            <ShoppingBag size={48} className="mx-auto text-content-faint" />
            <p className="text-content-muted">
              {language === 'bn' ? 'আপনার কোনো অর্ডার নেই' : 'No orders yet'}
            </p>
            <button
              onClick={() => navigate('/products')}
              className="px-6 py-2.5 bg-[#ce112d] text-white rounded-xl text-sm font-bold hover:bg-[#b00e26] transition-colors"
            >
              {language === 'bn' ? 'কেনাকাটা শুরু করুন' : 'Start Shopping'}
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            {orders.map(order => {
              const statusConfig = ORDER_STATUS_CONFIG[order.status] || ORDER_STATUS_CONFIG['Pending'];
              const StatusIcon = statusConfig.icon;
              return (
                <div key={order.id} className="bg-surface-card border border-[var(--border-color)] rounded-xl p-4 shadow-sm hover:shadow-card transition-shadow">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold text-content-primary truncate">
                        {order.product_name?.split(' + ')[0]?.replace(/\s*\(PID:\s*[^)]*\)/gi, '') || 'Order'}
                      </p>
                      <p className="text-xs text-content-muted mt-0.5">
                        {formatDate(order.created_at)} • ID: {order.id?.substring(0, 8)}...
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className={`text-xs font-bold px-2.5 py-1 rounded-full ${statusConfig.bg} ${statusConfig.color} flex items-center gap-1`}>
                        <StatusIcon size={12} />
                        {language === 'bn' ? statusConfig.labelBn : statusConfig.label}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center justify-between mt-3 pt-3 border-t border-[var(--border-color)]">
                    <span className="text-sm font-bold text-content-primary">
                      Tk{Number(order.total_amount || 0).toLocaleString()}
                    </span>
                    <span className="text-xs text-content-muted">
                      {order.delivery_area === 'mirsarai'
                        ? (language === 'bn' ? 'ফ্রি ডেলিভারি' : 'Free Delivery')
                        : `${language === 'bn' ? 'ডেলিভারি' : 'Delivery'}: Tk${order.delivery_charge || 0}`}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
