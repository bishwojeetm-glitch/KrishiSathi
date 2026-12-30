import { useEffect } from 'react';
import { supabase } from './supabaseClient';

const API_BASE = import.meta.env.VITE_API_BASE || '/api';
const TOKEN_KEY = 'krishi_sathi_auth_token';

async function apiRequest(path, options = {}) {
  const token = localStorage.getItem(TOKEN_KEY);
  const headers = {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(options.headers || {}),
  };
  const res = await fetch(`${API_BASE}${path}`, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

async function syncSupabaseUserToState(session) {
  if (!session?.user || !window.state) return;
  const authUser = session.user;
  localStorage.setItem(TOKEN_KEY, session.access_token);

  // Fetch or create profile in public.profiles
  let { data: profile } = await supabase
    .from('profiles')
    .select('id, name, role, email, phone, location, seller_type, business_name, reg_no, primary_products, verification_status')
    .eq('id', authUser.id)
    .maybeSingle();

  const pendingRole = localStorage.getItem('krishi_pending_oauth_role');
  if (pendingRole) localStorage.removeItem('krishi_pending_oauth_role');

  if (!profile) {
    const assignedRole = pendingRole && pendingRole !== 'customer' ? pendingRole : 'customer';
    const newProfile = {
      id: authUser.id,
      name: authUser.user_metadata?.full_name || authUser.user_metadata?.name || authUser.email?.split('@')[0] || 'Customer',
      role: assignedRole,
      email: authUser.email,
      phone: authUser.phone || null,
      location: null,
    };
    await supabase.from('profiles').upsert(newProfile);
    profile = newProfile;
  } else if (pendingRole && pendingRole !== 'customer' && profile.role === 'customer') {
    await supabase.from('profiles').update({ role: pendingRole }).eq('id', authUser.id);
    profile.role = pendingRole;
  }

  const role = (profile.role || 'customer').toLowerCase();
  window.state.isLoggedIn = true;
  window.state.role = role;
  window.state.user = {
    id: profile.id,
    name: profile.name,
    role,
    identifier: profile.email || profile.phone || '',
  };

  if (typeof window.closeLoginModal === 'function') window.closeLoginModal();
  if (typeof window.closeModal === 'function') {
    window.closeModal('loginModal');
    window.closeModal('registerModal');
  }
  if (typeof window.enterDashboard === 'function') window.enterDashboard(role);
  if (typeof window.saveState === 'function') window.saveState();
  if (typeof window.updateCartBadge === 'function') window.updateCartBadge();

function normalizeOrderRow(o) {
  if (!o) return o;
  return {
    ...o,
    productId: o.productId || o.product_id || null,
    buyerRole: o.buyerRole || o.buyer_role || '',
    buyerId: o.buyerId || o.buyer_id || null,
    buyerPhone: o.buyerPhone || o.buyer_phone || '',
    buyerEmail: o.buyerEmail || o.buyer_email || '',
    sellerId: o.sellerId || o.seller_id || null,
    sellerRole: o.sellerRole || o.seller_role || '',
    deliveryLocation: o.deliveryLocation || o.delivery_location || '',
    paymentMethod: o.paymentMethod || o.payment_method || '',
    paymentInfo: o.paymentInfo || o.payment_info || '',
    createdAt: o.createdAt || o.created_at || '',
  };
}

async function refreshOrdersFromServer() {
  if (!localStorage.getItem(TOKEN_KEY) || !window.state) return [];
  try {
    const orders = await apiRequest('/orders');
    if (Array.isArray(orders) && window.state) {
      window.state.orders = orders.map(normalizeOrderRow);
      if (typeof window.renderOrders === 'function' && document.querySelector('.view-container.active')?.id === 'view-orders') {
        window.renderOrders();
      }
      if (typeof window.renderDashboard === 'function' && document.querySelector('.view-container.active')?.id === 'view-dashboard') {
        window.renderDashboard();
      }
      if (typeof window.saveState === 'function') window.saveState();
      return window.state.orders;
    }
  } catch (err) {
    console.warn('Could not fetch orders from server:', err);
  }
  return [];
}

window.refreshOrdersFromServer = refreshOrdersFromServer;

  // Hydrate orders from Supabase for authenticated user
  refreshOrdersFromServer();

  const isSellerRole = !['customer', 'admin', 'superadmin'].includes(role);
  const isMissingSellerDetails = !profile.phone || !profile.location || !profile.business_name || !profile.reg_no;
  if ((pendingRole && pendingRole !== 'customer') || (isSellerRole && (isMissingSellerDetails || !localStorage.getItem('krishi_seller_profile_' + profile.id)))) {
    if (typeof window.openSellerOnboardingModal === 'function') {
      setTimeout(() => window.openSellerOnboardingModal(profile), 250);
    }
  }
}

export default function App() {
  useEffect(() => {
    const googleAuth = async (intendedRole = 'customer') => {
      if (intendedRole) {
        localStorage.setItem('krishi_pending_oauth_role', intendedRole);
      }
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: window.location.origin,
        },
      });
      if (error && typeof window.showToast === 'function') {
        window.showToast(error.message || 'Google sign-in failed', 'ph-warning-circle');
      }
    };

    window.krishiBackend = {
      apiRequest,
      supabase,
      googleAuth,
      bulkDeleteProducts: (ids) => apiRequest('/products/bulk-delete', { method: 'POST', body: JSON.stringify({ ids }) }),
      initiatePayment: (payload) => apiRequest('/payments/initiate', { method: 'POST', body: JSON.stringify(payload) }),
      getToken: () => localStorage.getItem(TOKEN_KEY),
      setToken: (t) => (t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY)),
    };

    // Wire email/phone login & register to backend -> Supabase
    const origHandleLogin = window.handleLogin;
    window.handleLogin = async function (e) {
      e.preventDefault();
      const idEl = document.getElementById('loginIdentifier');
      const passEl = document.getElementById('loginPassword');
      const identifier = idEl ? idEl.value.trim().toLowerCase() : '';
      const password = passEl ? passEl.value : '';
      if (!identifier || !password) return;

      try {
        const res = await apiRequest('/auth/login', {
          method: 'POST',
          body: JSON.stringify({ identifier, password }),
        });
        if (res?.token) {
          localStorage.setItem(TOKEN_KEY, res.token);
          if (window.state && res.user) {
            window.state.isLoggedIn = true;
            window.state.role = res.user.role;
            window.state.user = {
              id: res.user.id,
              name: res.user.name,
              role: res.user.role,
              identifier: res.user.email || res.user.phone || identifier,
            };
            if (typeof window.closeLoginModal === 'function') window.closeLoginModal();
            if (typeof window.enterDashboard === 'function') window.enterDashboard(res.user.role);
            if (typeof window.saveState === 'function') window.saveState();
            if (typeof window.refreshOrdersFromServer === 'function') window.refreshOrdersFromServer();
            if (typeof window.showToast === 'function') window.showToast(`Welcome, ${res.user.name}!`);
          }
          return;
        }
      } catch (err) {
        if (typeof window.showToast === 'function') {
          window.showToast(err.message || 'Login failed', 'ph-warning-circle');
        }
        return;
      }
      if (typeof origHandleLogin === 'function') origHandleLogin(e);
    };

    const origHandleRegister = window.handleRegister;
    window.handleRegister = async function (e) {
      e.preventDefault();
      const name = document.getElementById('regFullName')?.value?.trim() || 'User';
      const identifier = document.getElementById('regIdentifier')?.value?.trim().toLowerCase() || '';
      const password = document.getElementById('regPassword')?.value || '';
      const confirm = document.getElementById('regConfirmPassword')?.value || '';
      const role = document.getElementById('regRole')?.value || 'customer';
      const location = document.getElementById('regDistrict')?.value?.trim() || null;

      if (!identifier || !password) return;
      if (confirm && password !== confirm) {
        if (typeof window.showToast === 'function') window.showToast('Passwords do not match', 'ph-warning-circle');
        return;
      }

      try {
        const isEmail = identifier.includes('@');
        const res = await apiRequest('/auth/register', {
          method: 'POST',
          body: JSON.stringify({
            name,
            email: isEmail ? identifier : undefined,
            phone: !isEmail ? identifier : undefined,
            password,
            role,
            location,
          }),
        });
        if (res?.token) {
          localStorage.setItem(TOKEN_KEY, res.token);
          if (window.state && res.user) {
            window.state.isLoggedIn = true;
            window.state.role = res.user.role;
            window.state.user = {
              id: res.user.id,
              name: res.user.name,
              role: res.user.role,
              identifier: res.user.email || res.user.phone || identifier,
            };
            if (typeof window.closeModal === 'function') window.closeModal('registerModal');
            if (typeof window.enterDashboard === 'function') window.enterDashboard(res.user.role);
            if (typeof window.saveState === 'function') window.saveState();
            if (typeof window.showToast === 'function') window.showToast(`Account created! Welcome, ${res.user.name}!`);
          }
          return;
        }
      } catch (err) {
        if (typeof window.showToast === 'function') {
          window.showToast(err.message || 'Registration failed', 'ph-warning-circle');
        }
        return;
      }
      if (typeof origHandleRegister === 'function') origHandleRegister(e);
    };

    // Handle OAuth redirect callback & session changes
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (session) syncSupabaseUserToState(session);
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      if (session) syncSupabaseUserToState(session);
    });

    // Hydrate all data strictly from Supabase via backend
    Promise.all([
      apiRequest('/products').catch(() => []),
      apiRequest('/blogs').catch(() => []),
      apiRequest('/brands').catch(() => []),
      apiRequest('/videos').catch(() => []),
      apiRequest('/rent-equipment').catch(() => []),
      apiRequest('/hero-slides').catch(() => []),
      apiRequest('/campaigns').catch(() => []),
    ]).then(([products, blogs, brands, videos, rentEquipment, heroSlides, campaigns]) => {
      if (!window.state) return;
      window.state.products = Array.isArray(products) ? products : [];
      window.state.blogs = Array.isArray(blogs) ? blogs : [];
      window.state.brands = Array.isArray(brands) ? brands : [];
      window.state.videos = Array.isArray(videos) ? videos : [];
      window.state.rentEquipment = Array.isArray(rentEquipment) ? rentEquipment : [];
      window.state.heroSlides = Array.isArray(heroSlides) ? heroSlides : [];
      window.state.campaigns = Array.isArray(campaigns) ? campaigns : [];

      // Keep localStorage lists hydrated from Supabase (authoritative source)
      try {
        if (Array.isArray(blogs)) {
          localStorage.setItem(
            window.KS_BLOGS_KEY || 'krishi_blogs_v1',
            JSON.stringify(blogs.map((b) => ({ ...b, longDesc: b.longDesc || b.body || '', _syncedToSupabase: true })))
          );
        }
        if (Array.isArray(videos)) {
          localStorage.setItem(
            window.KS_VIDEOS_KEY || 'krishi_videos_v1',
            JSON.stringify(videos.map((v) => ({ ...v, _syncedToSupabase: true })))
          );
        }
        if (Array.isArray(rentEquipment)) {
          localStorage.setItem(
            window.KS_RENT_KEY || 'krishi_rent_v1',
            JSON.stringify(rentEquipment.map((r) => ({
              ...r,
              minDays: r.minDays || r.min_days || '',
              ownerName: r.ownerName || r.owner_name || '',
              ownerPhone: r.ownerPhone || r.owner_phone || '',
              ownerEmail: r.ownerEmail || r.owner_email || '',
              _syncedToSupabase: true,
            })))
          );
        }
        if (Array.isArray(brands)) {
          localStorage.setItem(
            window.KS_BRANDS_KEY || 'krishi_brands_v1',
            JSON.stringify(brands.map((b) => ({ ...b, _syncedToSupabase: true })))
          );
          if (typeof window.renderBrandSpotlight === 'function') window.renderBrandSpotlight();
          if (typeof window.renderBrandSpotlightEditor === 'function') window.renderBrandSpotlightEditor();
        }
        if (Array.isArray(campaigns)) {
          localStorage.setItem(
            window.ADS_KEY || 'krishi_ads_v2',
            JSON.stringify(campaigns.map((c) => ({ ...c, expiresAt: c.expiresAt || c.expires_at || '', _syncedToSupabase: true })))
          );
          if (typeof window.renderKrishiAds === 'function') window.renderKrishiAds();
          if (typeof window.renderHomeAdBanner === 'function') window.renderHomeAdBanner();
          if (typeof window.renderAdminAds === 'function') window.renderAdminAds();
        }
        if (Array.isArray(heroSlides)) {
          const normalizedSlides = heroSlides.map((s) => ({
            id: s.id,
            image: s.image || '',
            badge: s.badge || '',
            badgeIcon: s.badgeIcon || s.badge_icon || 'ph-storefront',
            title: s.title || '',
            text: s.text || s.subtitle || '',
            actions: s.actions || 'default',
            sort_order: s.sort_order ?? 0,
          }));
          localStorage.setItem(window.HERO_SLIDES_KEY || 'krishi_hero_slides_v1', JSON.stringify(normalizedSlides));
          if (typeof window.applyHeroSlides === 'function') {
            window.applyHeroSlides(normalizedSlides);
          }
          if (typeof window.renderHeroSlidesEditor === 'function') {
            window.renderHeroSlidesEditor();
          }
        }
      } catch (e) {
        console.warn('Could not hydrate localStorage from Supabase:', e);
      }

      if (typeof window.renderMarketplace === 'function') window.renderMarketplace();
      if (typeof window.renderHomeProducts === 'function') window.renderHomeProducts();
      if (typeof window.renderLandingProducts === 'function') window.renderLandingProducts();
      if (typeof window.renderPublicBlogs === 'function') window.renderPublicBlogs();
      if (typeof window.renderAdminBlogs === 'function') window.renderAdminBlogs();
      if (typeof window.renderBrandSpotlight === 'function') window.renderBrandSpotlight();
      if (typeof window.renderPublicVideos === 'function') window.renderPublicVideos();
      if (typeof window.renderAdminVideos === 'function') window.renderAdminVideos();
      if (typeof window.renderPublicRent === 'function') window.renderPublicRent();
      if (typeof window.renderAdminRent === 'function') window.renderAdminRent();
      if (typeof window.updatePublicContentVisibility === 'function') window.updatePublicContentVisibility();

      // Update live 4-stat bar below hero slider
      const activeListingsEl = document.getElementById('statActiveListings');
      const districtsEl = document.getElementById('statDistrictsServed');
      const rentalEl = document.getElementById('statRentalMachines');
      const networksEl = document.getElementById('statVerifiedNetworks');
      const pList = Array.isArray(products) ? products : [];
      const rList = Array.isArray(rentEquipment) ? rentEquipment : [];
      const bList = Array.isArray(brands) ? brands : [];
      const locs = new Set(
        [...pList, ...rList]
          .map((x) => (x && x.location ? String(x.location).trim().split(',')[0].toLowerCase() : ''))
          .filter(Boolean)
      );
      if (activeListingsEl) activeListingsEl.textContent = String(pList.length);
      if (districtsEl) districtsEl.textContent = String(locs.size || (pList.length || rList.length ? 1 : 0));
      if (rentalEl) rentalEl.textContent = String(rList.length);
      if (networksEl) networksEl.textContent = String(bList.length || (typeof window.getBrands === 'function' ? window.getBrands().length : 0));

      if (typeof window.updateHeroStats === 'function') window.updateHeroStats();
      if (typeof window.animateStatNumbers === 'function') window.animateStatNumbers();
    });

    // Sync ksSaveList (videos, blogs, rent equipment) to Supabase via backend
    if (typeof window.ksSaveList === 'function') {
      const origKsSaveList = window.ksSaveList;
      window.ksSaveList = function (key, list) {
        let endpoint = null;
        if (key === (window.KS_VIDEOS_KEY || 'krishi_videos_v1')) endpoint = '/videos';
        else if (key === (window.KS_BLOGS_KEY || 'krishi_blogs_v1')) endpoint = '/blogs';
        else if (key === (window.KS_RENT_KEY || 'krishi_rent_v1')) endpoint = '/rent-equipment';

        const prevList = endpoint && typeof window.ksLoadList === 'function' ? window.ksLoadList(key) : [];
        origKsSaveList(key, list);

        if (!endpoint || !Array.isArray(list)) return;

        const prevMap = new Map((Array.isArray(prevList) ? prevList : []).map((x) => [String(x.id), x]));
        const nextMap = new Map(list.map((x) => [String(x.id), x]));

        // Deleted items
        prevMap.forEach((_prevItem, id) => {
          if (!nextMap.has(id)) {
            apiRequest(`${endpoint}/${encodeURIComponent(id)}`, { method: 'DELETE' })
              .catch((err) => console.error(`Failed to delete ${endpoint}/${id} in Supabase:`, err));
          }
        });

        // Created or updated items
        list.forEach((item) => {
          if (!item) return;
          const idStr = String(item.id);
          const prevItem = prevMap.get(idStr);
          if (!prevItem) {
            if (item._syncedToSupabase) return;
            item._syncedToSupabase = true;
            const payload = { ...item };
            delete payload._syncedToSupabase;
            apiRequest(endpoint, {
              method: 'POST',
              body: JSON.stringify(payload),
            }).then((created) => {
              if (created && created.id && created.id !== item.id) {
                item.id = created.id;
                origKsSaveList(key, list);
              }
            }).catch((err) => console.error(`Failed to create ${endpoint} in Supabase:`, err));
          } else if (JSON.stringify(prevItem) !== JSON.stringify(item)) {
            const payload = { ...item };
            delete payload._syncedToSupabase;
            apiRequest(`${endpoint}/${encodeURIComponent(item.id)}`, {
              method: 'PUT',
              body: JSON.stringify(payload),
            }).catch((err) => console.error(`Failed to update ${endpoint}/${item.id} in Supabase:`, err));
          }
        });
      };
    }

    // Helper to diff-sync any localStorage list (brands, campaigns/ads) to Supabase
    function attachSupabaseListSync(fnName, storageKey, endpoint) {
      if (typeof window[fnName] !== 'function') return;
      const origFn = window[fnName];
      window[fnName] = function (list) {
        let prevList = [];
        try {
          const raw = localStorage.getItem(storageKey);
          prevList = raw ? JSON.parse(raw) : [];
          if (!Array.isArray(prevList)) prevList = [];
        } catch (_) {
          prevList = [];
        }
        origFn(list);
        if (!Array.isArray(list)) return;

        const prevMap = new Map(prevList.map((x) => [String(x.id), x]));
        const nextMap = new Map(list.map((x) => [String(x.id), x]));

        prevMap.forEach((_prevItem, id) => {
          if (!nextMap.has(id)) {
            apiRequest(`${endpoint}/${encodeURIComponent(id)}`, { method: 'DELETE' })
              .catch((err) => console.error(`Failed to delete ${endpoint}/${id} in Supabase:`, err));
          }
        });

        list.forEach((item) => {
          if (!item) return;
          const idStr = String(item.id);
          const prevItem = prevMap.get(idStr);
          if (!prevItem) {
            if (item._syncedToSupabase) return;
            item._syncedToSupabase = true;
            const payload = { ...item };
            delete payload._syncedToSupabase;
            apiRequest(endpoint, {
              method: 'POST',
              body: JSON.stringify(payload),
            }).then((created) => {
              if (created && created.id && String(created.id) !== String(item.id)) {
                item.id = created.id;
                origFn(list);
              }
            }).catch((err) => console.error(`Failed to create ${endpoint} in Supabase:`, err));
          } else if (JSON.stringify(prevItem) !== JSON.stringify(item)) {
            const payload = { ...item };
            delete payload._syncedToSupabase;
            apiRequest(`${endpoint}/${encodeURIComponent(item.id)}`, {
              method: 'PUT',
              body: JSON.stringify(payload),
            }).catch((err) => console.error(`Failed to update ${endpoint}/${item.id} in Supabase:`, err));
          }
        });
      };
    }

    attachSupabaseListSync('saveBrands', window.KS_BRANDS_KEY || 'krishi_brands_v1', '/brands');
    attachSupabaseListSync('saveKrishiAds', window.ADS_KEY || 'krishi_ads_v2', '/campaigns');

    return () => {
      subscription.unsubscribe();
    };
  }, []);

  return null;
}
