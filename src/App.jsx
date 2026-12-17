import React, { useEffect, useState, lazy, Suspense } from 'react';
import { BrowserRouter as Router, Routes, Route, useLocation, useNavigate, useNavigationType, Link } from 'react-router-dom';
import { MotionConfig } from 'framer-motion';
import { ThemeProvider } from './contexts/ThemeContext';
import { CartProvider } from './contexts/CartContext';
import { AuthProvider } from './contexts/AuthContext';
import { LanguageProvider } from './contexts/LanguageContext';
import Navbar from './components/layout/Navbar';
import Footer from './components/layout/Footer';
import Home from './pages/Home';
import StaticPage from './pages/StaticPage';
import ErrorBoundary from './components/ErrorBoundary';
import CartDrawer from './components/CartDrawer';
import CustomerMenu from './components/CustomerMenu';
import CategoryModal from './components/modals/CategoryModal';
import LoginModal from './components/modals/LoginModal';
import TickerAnnouncement from './components/TickerAnnouncement';
import PromoPopup from './components/modals/PromoPopup';
import SEOHead from './components/SEOHead';
import ChatWidget from './components/ChatWidget';
import { bigBazarApi, API_URL } from './api/client';
import { initAnalytics, trackPageview } from './utils/analytics';

// If a page file fails to load, try once more, then reload the tab a single time.
// Shoppers never sit on the English crash screen for a blip that a refresh fixes.
function lazyRetry(factory) {
  const load = () => factory();
  return lazy(() =>
    load().catch(() => new Promise((resolve, reject) => {
      setTimeout(() => {
        load().then(resolve).catch((err) => {
          const path = window.location.pathname;
          const key = 'bb_chunk_reload';
          let recent = false;
          try {
            const prev = JSON.parse(sessionStorage.getItem(key) || 'null');
            recent = !!(prev && prev.path === path && Date.now() - prev.at < 20000);
          } catch (_) {}
          if (!recent) {
            try { sessionStorage.setItem(key, JSON.stringify({ path, at: Date.now() })); } catch (_) {}
            window.location.reload();
            return;
          }
          reject(err);
        });
      }, 400);
    }))
  );
}

const Admin = lazyRetry(() => import('./pages/Admin'));
const Products = lazyRetry(() => import('./pages/Products'));
const Checkout = lazyRetry(() => import('./pages/Checkout'));
const OrderConfirmation = lazyRetry(() => import('./pages/OrderConfirmation'));
const ProductDetails = lazyRetry(() => import('./pages/ProductDetails'));
const AccountPage = lazyRetry(() => import('./pages/AccountPage'));

const PageLoadingFallback = () => (
  <div className="min-h-[50vh] flex flex-col items-center justify-center gap-3">
    <div className="w-9 h-9 border-4 border-[#ce112d]/20 border-t-[#ce112d] rounded-full animate-spin" />
    <span className="text-[11px] font-bold text-neutral-400 tracking-wide">খুলছে...</span>
  </div>
);

const NotFound = () => (
  <div className="min-h-[55vh] flex flex-col items-center justify-center gap-5 px-6 text-center">
    <span className="text-6xl font-black tracking-tighter text-[#ce112d]">404</span>
    <p className="text-sm font-bold text-zinc-800">এই পেজটি খুঁজে পাওয়া যায়নি</p>
    <p className="text-xs text-zinc-500 -mt-3">The page you are looking for does not exist.</p>
    <Link
      to="/"
      className="mt-1 px-6 py-3 rounded-full bg-[#ce112d] text-white text-[11px] font-black uppercase tracking-widest shadow-md active:scale-95 transition-all"
    >
      হোমে ফিরুন / Back Home
    </Link>
  </div>
);

function ScrollToTop() {
  const { pathname, search } = useLocation();
  const navType = useNavigationType();
  useEffect(() => {
    // Back/forward keeps the previous place. A new page or product opens at the top.
    if (navType === 'POP') {
      trackPageview(`${pathname}${search || ''}`);
      return undefined;
    }
    const goTop = () => {
      document.documentElement.scrollTop = 0;
      document.body.scrollTop = 0;
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    };
    goTop();
    const frame = requestAnimationFrame(goTop);
    trackPageview(`${pathname}${search || ''}`);
    return () => cancelAnimationFrame(frame);
  }, [pathname, search, navType]);
  return null;
}

function PublicLayout() {
  const [category, setCategory] = useState('All');
  const [searchQuery, setSearchQuery] = useState('');
  const [isCartOpen, setIsCartOpen] = useState(false);
  const [isCategoryOpen, setIsCategoryOpen] = useState(false);
  const [isAuthOpen, setIsAuthOpen] = useState(false);
  const [tickerSettings, setTickerSettings] = useState(null);
  const [promoPopup, setPromoPopup] = useState(null);
  const location = useLocation();
  const navigate = useNavigate();

  const goTrackOrder = () => {
    setIsCartOpen(false);
    setIsCategoryOpen(false);
    setIsAuthOpen(false);
    navigate('/account?track=1');
  };

  const staticPaths = ['/about-us', '/privacy-policy', '/terms', '/refund', '/contact-us', '/faq', '/size-guide', '/shipping', '/returns', '/store-locations'];
  const isStaticPage = staticPaths.includes(location.pathname);
  const isCheckoutPage = location.pathname === '/checkout';
  const isConfirmationPage = location.pathname.startsWith('/order-confirmation');
  const isProductPage = location.pathname.startsWith('/product/');
  const isProductsPage = location.pathname === '/products';
  const isAccountPage = location.pathname === '/account';
  // Anything the router catches via "*" that we don't render explicitly
  const isNotFoundPage = location.pathname !== '/' && !isStaticPage && !isCheckoutPage &&
    !isConfirmationPage && !isProductPage && !isProductsPage && !isAccountPage;

  // --- Back button support for modals ---
  const openModal = (setter) => {
    if (!window.history.state?.modal) {
      window.history.pushState({ modal: true }, '');
    }
    setter(true);
  };

  const closeAllModals = () => {
    setIsCartOpen(false);
    setIsCategoryOpen(false);
    setIsAuthOpen(false);
  };

  // Close open modals cleanly on route change without calling history.back()
  useEffect(() => {
    closeAllModals();
  }, [location.pathname, location.search]);

  useEffect(() => {
    const handlePopState = () => {
      if (isCartOpen || isCategoryOpen || isAuthOpen) {
        closeAllModals();
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [isCartOpen, isCategoryOpen, isAuthOpen]);

  const handleCloseModal = (setter) => {
    setter(false);
    // Pop the history entry we pushed when we opened
    if (window.history.state?.modal === true) {
      window.history.back();
    }
  };
  // --- End back button support ---

  useEffect(() => {
    // Increment visitor count only once per session
    if (!sessionStorage.getItem('visited')) {
      bigBazarApi.auth.onAuthStateChange((_event, session) => {
        sessionStorage.setItem('visited', 'true');
      });
    }

    // Fetch site settings for ticker announcement
    bigBazarApi.from('site_settings').select('*').then(({ data }) => {
      if (data) {
        const isArray = Array.isArray(data);
        const ticker = isArray ? data.find(s => s.key === 'ticker_announcement')?.value : data.ticker_announcement;
        const popup = isArray ? data.find(s => s.key === 'promo_popup')?.value : data.promo_popup;
        if (ticker) setTickerSettings(ticker);
        if (popup) setPromoPopup(popup);
      }
    });
  }, []);

  const isTopTickerActive = tickerSettings?.enabled && tickerSettings?.text && (!tickerSettings?.position || tickerSettings?.position === 'top_navbar');

  return (
    <div className="flex flex-col min-h-screen" style={{ backgroundColor: 'var(--bg-primary)', color: 'var(--text-[#ce112d])' ? 'var(--text-primary)' : 'var(--text-primary)' }}>
      <SEOHead />
      <CartDrawer isOpen={isCartOpen} onClose={() => handleCloseModal(setIsCartOpen)} />
      <LoginModal isOpen={isAuthOpen} onClose={() => handleCloseModal(setIsAuthOpen)} />
      <CategoryModal
        isOpen={isCategoryOpen}
        onClose={() => handleCloseModal(setIsCategoryOpen)}
        selectedCategory={category}
        onSelectCategory={setCategory}
        isTopTickerActive={isTopTickerActive}
      />

      <header className="fixed top-0 left-0 right-0 z-[1010] flex flex-col">
        {isTopTickerActive && (
          <TickerAnnouncement ticker={tickerSettings} />
        )}
        <Navbar
          selectedCategory={category}
          onSelectCategory={setCategory}
          onTrackOrder={goTrackOrder}
          onOpenCart={() => openModal(setIsCartOpen)}
          onOpenAuth={() => openModal(setIsAuthOpen)}
          onOpenCategories={() => {
            if (isCategoryOpen) {
              handleCloseModal(setIsCategoryOpen);
            } else {
              openModal(setIsCategoryOpen);
            }
          }}
          isCategoryOpen={isCategoryOpen}
        />
      </header>

      {/* Main Content — pt must match fixed header (nav h-14/md:h-20 + optional ticker ~36px) */}
      <main className={`flex-grow ${isTopTickerActive ? 'pt-[5.75rem] md:pt-[7.25rem]' : 'pt-14 md:pt-20'} pb-32 lg:pb-0`}>
        <Suspense fallback={<PageLoadingFallback />}>
          {isStaticPage ? (
            <StaticPage path={location.pathname} />
          ) : isCheckoutPage ? (
            <Checkout />
          ) : isConfirmationPage ? (
            <OrderConfirmation />
          ) : isProductPage ? (
            <ProductDetails hasOpenModal={isCartOpen || isAuthOpen || isCategoryOpen} />
          ) : isProductsPage ? (
            <Products />
          ) : isAccountPage ? (
            <AccountPage />
          ) : isNotFoundPage ? (
            <NotFound />
          ) : (
            <Home
              selectedCategory={category}
              setSelectedCategory={setCategory}
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              tickerSettings={tickerSettings}
            />
          )}
        </Suspense>
      </main>

      {!isCheckoutPage && !isConfirmationPage && !isAccountPage && !isNotFoundPage && (
        <Footer onTrackOrder={goTrackOrder} onSelectCategory={setCategory} />
      )}

      {/* Mobile Customer Menu */}
      <CustomerMenu
        onTrackOrder={goTrackOrder}
        onOpenCart={() => openModal(setIsCartOpen)}
        onSelectCategory={setCategory}
        onOpenCategories={() => openModal(setIsCategoryOpen)}
        onOpenAuth={() => openModal(setIsAuthOpen)}
      />

      {!isCheckoutPage && !isConfirmationPage && (
        <ChatWidget
          hidden={isCartOpen || isAuthOpen || isCategoryOpen}
          onOpenAuth={() => openModal(setIsAuthOpen)}
        />
      )}
      {!isCheckoutPage && !isConfirmationPage && promoPopup?.enabled && promoPopup?.image_url && (
        <PromoPopup
          image={promoPopup.image_url}
          link={promoPopup.link}
          hidden={isCartOpen || isAuthOpen || isCategoryOpen}
        />
      )}

    </div>
  );
}

function App() {
  useEffect(() => {
    initAnalytics();
  }, []);

  return (
    <ErrorBoundary>
      <LanguageProvider>
        <ThemeProvider>
          <CartProvider>
            <AuthProvider>
              <MotionConfig reducedMotion="user">
              <Router>
                <ScrollToTop />
                <Suspense fallback={<PageLoadingFallback />}>
                  <Routes>
                    <Route path="/" element={<PublicLayout />} />
                    <Route path="/product/:productId" element={<PublicLayout />} />
                    <Route path="/about-us" element={<PublicLayout />} />
                    <Route path="/privacy-policy" element={<PublicLayout />} />
                    <Route path="/terms" element={<PublicLayout />} />
                    <Route path="/refund" element={<PublicLayout />} />
                    <Route path="/contact-us" element={<PublicLayout />} />
                    <Route path="/faq" element={<PublicLayout />} />
                    <Route path="/size-guide" element={<PublicLayout />} />
                    <Route path="/shipping" element={<PublicLayout />} />
                    <Route path="/returns" element={<PublicLayout />} />
                    <Route path="/store-locations" element={<PublicLayout />} />
                    <Route path="/checkout" element={<PublicLayout />} />
                    <Route path="/order-confirmation/:orderId" element={<PublicLayout />} />
                    <Route path="/products" element={<PublicLayout />} />
                    <Route path="/account" element={<PublicLayout />} />
                    <Route path="/admin" element={<Admin />} />
                    <Route path="*" element={<PublicLayout />} />
                  </Routes>
                </Suspense>
              </Router>
              </MotionConfig>
            </AuthProvider>
          </CartProvider>
        </ThemeProvider>
      </LanguageProvider>
    </ErrorBoundary>
  );
}

export default App;
