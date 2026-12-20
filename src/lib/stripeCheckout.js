import {
  supabase,
  readNativeSupabaseStorageSession,
  refreshSupabaseSessionLocked,
  syncClientSessionSafely,
} from '@/lib/supabase';
import {
  STRIPE_DEFAULT_PRICES,
  getTierByKey,
  getTierKey,
} from '@/lib/stripeTiers';
import { setRedirectUpgradeReceipt, clearRedirectUpgradeReceipt, normalizePlan, isActiveSubscriptionStatus, hasUsedTrialForPlan } from '@/lib/subscription';

function makeAuthExpiredError(message = 'Could not reach your billing session right now. Please try again in a moment, or sign in once to open Stripe Checkout.') {
  const err = new Error(message);
  err.code = 'AUTH_SESSION_EXPIRED';
  return err;
}

function withTimeout(promise, ms, fallbackOrTimeoutError, isError = false) {
  let timerId = null;
  const timeoutPromise = new Promise((resolve, reject) => {
    timerId = setTimeout(() => {
      if (isError) {
        reject(fallbackOrTimeoutError instanceof Error ? fallbackOrTimeoutError : new Error(String(fallbackOrTimeoutError)));
      } else {
        resolve(fallbackOrTimeoutError);
      }
    }, ms);
  });
  return Promise.race([
    Promise.resolve(promise).finally(() => {
      if (timerId) clearTimeout(timerId);
    }),
    timeoutPromise,
  ]);
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 12000) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timerId = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    return await fetch(url, {
      ...options,
      ...(controller ? { signal: controller.signal } : {}),
    });
  } finally {
    if (timerId) clearTimeout(timerId);
  }
}

export function isNonJwtToken(token) {
  return !token || token.startsWith('vault_tok_') || token.startsWith('washek_sess_') || token.split('.').length !== 3;
}

function parseJwtPayload(token) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length !== 3) return null;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='));
    return JSON.parse(json);
  } catch {
    return null;
  }
}

function parseJwtExpMs(token) {
  const payload = parseJwtPayload(token);
  return Number(payload?.exp || 0) * 1000;
}

export function getStoredUserObject() {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem('washek_user');
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function getStoredUserEmail() {
  const parsed = getStoredUserObject();
  return parsed?.email ? String(parsed.email).trim().toLowerCase() : '';
}

export function applyRecoveredSessionToStorage(session, profileData = null, serverSessionToken = '') {
  if (!session?.access_token) return;
  try {
    localStorage.setItem('washek_auth_token', session.access_token);
    if (session.refresh_token) {
      localStorage.setItem('washek_refresh_token', session.refresh_token);
    }
    if (serverSessionToken) {
      localStorage.setItem('washek_srv_session', serverSessionToken);
    }
    const rawUser = localStorage.getItem('washek_user');
    const prevUser = rawUser ? JSON.parse(rawUser) : {};
    const mergedUser =
      session.user?.id || profileData?.id || prevUser?.id
        ? {
            ...prevUser,
            ...(profileData || {}),
            id: session.user?.id || profileData?.id || prevUser?.id,
            email: session.user?.email || profileData?.email || prevUser?.email || '',
            onboarded:
              prevUser?.onboarded === true
                ? true
                : profileData?.onboarded ?? prevUser?.onboarded ?? true,
          }
        : null;
    if (mergedUser) {
      localStorage.setItem('washek_user', JSON.stringify(mergedUser));
    }
    window.dispatchEvent(
      new CustomEvent('washek_session_recovered', {
        detail: { session, profile: profileData || mergedUser },
      })
    );
  } catch {
    // ignore storage write errors
  }
}

async function getSessionTokenUser(token) {
  if (isNonJwtToken(token)) return null;
  try {
    const { data, error } = await supabase.auth.getUser(token);
    return !error && data?.user?.id ? data.user : null;
  } catch {
    return null;
  }
}

async function tryServerSessionRecovery(storedAccess = '', storedRefresh = '', extraRefreshTokens = []) {
  const storedObj = getStoredUserObject();
  const email = storedObj?.email ? String(storedObj.email).trim().toLowerCase() : '';
  const userId = storedObj?.id || storedObj?.uid || '';
  const srvToken = (() => {
    try {
      return localStorage.getItem('washek_srv_session') || '';
    } catch {
      return '';
    }
  })();

  const refreshTokens = Array.from(
    new Set([storedRefresh, ...(Array.isArray(extraRefreshTokens) ? extraRefreshTokens : [])].filter(Boolean))
  );

  if (!email && !userId && !storedAccess && refreshTokens.length === 0 && !srvToken) {
    return { session: null, syncNeeded: false };
  }

  try {
    const res = await fetchWithTimeout('/api/auth/refresh-supabase-session', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...(storedAccess ? { Authorization: `Bearer ${storedAccess}` } : {}),
        ...(srvToken ? { 'x-washek-server-session': srvToken } : {}),
      },
      body: JSON.stringify({
        email: email || undefined,
        userId: userId || undefined,
        refreshToken: refreshTokens[0] || undefined,
        ...(refreshTokens.length > 0 ? { refreshTokens } : {}),
      }),
    }, 5000);

    const data = await res.json().catch(() => null);
    if (res.ok && data?.serverSessionToken) {
      try {
        localStorage.setItem('washek_srv_session', data.serverSessionToken);
      } catch {
        // ignore storage error
      }
    }
    if (res.ok && data?.success && data?.session?.access_token) {
      await syncClientSessionSafely(data.session);
      applyRecoveredSessionToStorage(data.session, data.profile || null, data.serverSessionToken || '');
      return { session: data.session, syncNeeded: false };
    }

    if (res.status === 409 || data?.code === 'VAULT_SUPABASE_SYNC_NEEDED') {
      return { session: null, syncNeeded: true };
    }
  } catch {
    // ignore network/timeout failure
  }

  return { session: null, syncNeeded: Boolean(email) };
}

export async function resolveValidSupabaseSession(forceRefresh = false) {
  let session = null;
  const nativeSession = readNativeSupabaseStorageSession();

  const storedAccess = (() => {
    try {
      const direct = localStorage.getItem('washek_auth_token') || '';
      if (!isNonJwtToken(direct)) return direct;
      if (nativeSession?.access_token && !isNonJwtToken(nativeSession.access_token)) {
        return nativeSession.access_token;
      }
      return direct;
    } catch {
      return '';
    }
  })();

  const storedRefresh = (() => {
    try {
      // Always prefer the Supabase SDK's latest native refresh_token over older localStorage mirrors
      if (nativeSession?.refresh_token) return nativeSession.refresh_token;
      return localStorage.getItem('washek_refresh_token') || '';
    } catch {
      return '';
    }
  })();

  const candidateRefreshTokens = Array.from(
    new Set([nativeSession?.refresh_token || '', storedRefresh].filter(Boolean))
  );

  const storedObj = getStoredUserObject();
  const storedUserEmail = storedObj?.email ? String(storedObj.email).toLowerCase().trim() : '';

  const checkFreshJwt = (tok) => {
    if (!tok || isNonJwtToken(tok)) return { fresh: false, expMs: 0 };
    const payload = parseJwtPayload(tok);
    const expMs = Number(payload?.exp || 0) * 1000;
    const jwtEmail = payload?.email ? String(payload.email).toLowerCase().trim() : '';
    const emailMatches = !storedUserEmail || !jwtEmail || storedUserEmail === jwtEmail;
    return { fresh: Boolean(emailMatches && expMs && expMs > Date.now() + 90_000), expMs };
  };

  const nativeCheck = checkFreshJwt(nativeSession?.access_token || '');
  const storedCheck = checkFreshJwt(storedAccess);

  // Zero-ms fast path before any async getSession() so Chrome keeps user activation fresh for _top checkout redirect
  if (!forceRefresh && (nativeCheck.fresh || storedCheck.fresh)) {
    const chosenToken = nativeCheck.fresh && nativeCheck.expMs >= storedCheck.expMs
      ? nativeSession.access_token
      : storedAccess;
    const chosenExpMs = nativeCheck.fresh && nativeCheck.expMs >= storedCheck.expMs
      ? nativeCheck.expMs
      : storedCheck.expMs;
    return {
      access_token: chosenToken,
      refresh_token: storedRefresh || undefined,
      expires_at: Math.floor(chosenExpMs / 1000),
      ...(nativeSession?.user?.id ? { user: nativeSession.user } : storedObj?.id ? { user: storedObj } : {}),
    };
  }

  if (!forceRefresh) {
    try {
      const sessionRes = await withTimeout(supabase.auth.getSession(), 1200, null);
      session = sessionRes?.data?.session || null;
    } catch {
      session = null;
    }

    if (!session?.access_token && !isNonJwtToken(storedAccess) && storedRefresh) {
      session = await syncClientSessionSafely({
        access_token: storedAccess,
        refresh_token: storedRefresh,
      });
    }
  }

  const refreshToken = session?.refresh_token || storedRefresh || '';
  const expiresAtMs =
    (Number(session?.expires_at || 0) * 1000) ||
    parseJwtExpMs(session?.access_token || storedAccess);
  const nearExpiry = !expiresAtMs || expiresAtMs < Date.now() + 60_000;

  if (
    !forceRefresh &&
    session?.access_token &&
    !isNonJwtToken(session.access_token) &&
    !nearExpiry &&
    session?.user?.id
  ) {
    try {
      localStorage.setItem('washek_auth_token', session.access_token);
      if (session.refresh_token) {
        localStorage.setItem('washek_refresh_token', session.refresh_token);
      }
    } catch {
      // ignore storage write errors
    }
    return session;
  }

  let justRefreshedFromGoTrue = false;
  if (forceRefresh || !session?.access_token || isNonJwtToken(session.access_token) || nearExpiry) {
    const refreshed = await withTimeout(refreshSupabaseSessionLocked(refreshToken), 4500, null);
    if (refreshed?.access_token) {
      session = refreshed;
      justRefreshedFromGoTrue = true;
    }
  }

  if ((!session?.access_token || isNonJwtToken(session.access_token)) && !isNonJwtToken(storedAccess)) {
    const tokenUser = await withTimeout(getSessionTokenUser(storedAccess), 3500, null);
    if (tokenUser) {
      session = {
        access_token: storedAccess,
        refresh_token: storedRefresh || undefined,
        user: tokenUser,
      };
    }
  }

  if (!session?.access_token || isNonJwtToken(session.access_token)) {
    const serverRecovery = await tryServerSessionRecovery(storedAccess, storedRefresh, candidateRefreshTokens);
    if (serverRecovery.session?.access_token) {
      session = serverRecovery.session;
      justRefreshedFromGoTrue = true;
    } else {
      throw makeAuthExpiredError();
    }
  }

  const latestExpMs =
    (Number(session?.expires_at || 0) * 1000) ||
    parseJwtExpMs(session?.access_token || '');
  const sessionIsFreshNow = Boolean(latestExpMs && latestExpMs > Date.now() + 60_000);

  if (
    session?.access_token &&
    !isNonJwtToken(session.access_token) &&
    session?.user?.id &&
    (justRefreshedFromGoTrue || (!forceRefresh && sessionIsFreshNow))
  ) {
    applyRecoveredSessionToStorage(session);
    return session;
  }

  let verifiedUser = await withTimeout(getSessionTokenUser(session.access_token), 3500, null);
  const latestRefreshTok = session?.refresh_token || refreshToken;
  if (!verifiedUser && latestRefreshTok && !justRefreshedFromGoTrue) {
    const refreshed = await withTimeout(refreshSupabaseSessionLocked(latestRefreshTok), 4500, null);
    if (refreshed?.access_token) {
      session = refreshed;
      justRefreshedFromGoTrue = true;
      verifiedUser = refreshed.user || await withTimeout(getSessionTokenUser(session.access_token), 3500, null);
    }
  }

  if (!verifiedUser && !justRefreshedFromGoTrue) {
    const serverRecovery = await tryServerSessionRecovery(session.access_token, latestRefreshTok, candidateRefreshTokens);
    if (serverRecovery.session?.access_token) {
      session = serverRecovery.session;
      verifiedUser = serverRecovery.session.user || await withTimeout(getSessionTokenUser(session.access_token), 3500, null);
    }
  }

  if (!verifiedUser && !session?.user?.id && sessionIsFreshNow) {
    // Do not discard a fresh 3-part JWT just because getUser() transiently timed out
    applyRecoveredSessionToStorage(session);
    return session;
  }

  if (!verifiedUser || !session?.access_token) {
    throw makeAuthExpiredError();
  }

  if (!session.user) {
    session = { ...session, user: verifiedUser };
  }

  applyRecoveredSessionToStorage(session);
  return session;
}

export async function extractInvokeErrorMessage(error) {
  let detailedMessage = error?.message || 'Unable to contact the billing service.';
  try {
    if (error?.context && typeof error.context.json === 'function') {
      const errBody = await error.context.json();
      if (errBody?.error) {
        detailedMessage = errBody.error;
      } else if (errBody?.message) {
        detailedMessage = errBody.message;
      }
    } else if (error?.context && typeof error.context.text === 'function') {
      const rawText = await error.context.text();
      if (rawText) {
        try {
          const parsed = JSON.parse(rawText);
          if (parsed?.error || parsed?.message) {
            detailedMessage = parsed.error || parsed.message;
          }
        } catch {
          detailedMessage = rawText;
        }
      }
    }
  } catch {
    // ignore context parse failure
  }
  return detailedMessage;
}

export async function fetchStripeTierPrices() {
  try {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutId = controller ? window.setTimeout(() => controller.abort(), 5000) : null;
    const res = await fetch('/api/stripe/prices', {
      method: 'GET',
      credentials: 'include',
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (timeoutId) window.clearTimeout(timeoutId);
    const data = await res.json().catch(() => null);
    if (res.ok && data?.success && data?.pricesByTier) {
      return {
        pricesByTier: {
          ...STRIPE_DEFAULT_PRICES,
          ...data.pricesByTier,
        },
        currencyCode: data.currencyCode || 'USD',
      };
    }
  } catch {
    // Fall back gracefully to canonical Stripe catalog USD prices
  }

  return {
    pricesByTier: { ...STRIPE_DEFAULT_PRICES },
    currencyCode: 'USD',
  };
}

function looksLikeAuthFailure(msg) {
  return /(^|\b)(401|unauthorized|jwt|missing authorization|invalid claim|invalid token|not authenticated|signed in)(\b|$)/i.test(
    String(msg || '')
  );
}

function navigateToStripeUrl(checkoutUrl) {
  try {
    if (typeof window !== 'undefined' && window.top && window.top !== window.self) {
      try {
        window.top.location.href = checkoutUrl;
        return;
      } catch {
        // Cross-origin sandboxed iframe: attempt _top anchor click (will only succeed if user activation is still fresh)
        try {
          const a = document.createElement('a');
          a.href = checkoutUrl;
          a.target = '_top';
          a.rel = 'noopener noreferrer';
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          return;
        } catch {
          return;
        }
      }
    }
  } catch {
    // fall through
  }

  window.location.assign(checkoutUrl);
}

/**
 * Starts Stripe Checkout in the same browser tab for any signed-in user.
 * Never prompts for re-verification or extra sign-in when the athlete is already logged in.
 */
export async function startStripeCheckout({
  planKey,
  email = '',
  userId = '',
}) {
  const cleanPlanKey = getTierKey(planKey);
  const tier = getTierByKey(cleanPlanKey);
  if (!tier) {
    throw new Error('Invalid subscription tier.');
  }

  const storedUser = getStoredUserObject();
  const resolvedEmail = String(email || storedUser?.email || '').trim().toLowerCase();
  const resolvedUserId = String(userId || storedUser?.id || storedUser?.uid || '').trim();
  const appUrl = typeof window !== 'undefined' ? window.location.origin : '';
  const initialSrvTok = (() => {
    try {
      return localStorage.getItem('washek_srv_session') || '';
    } catch {
      return '';
    }
  })();
  const initialStoredAccess = (() => {
    try {
      return localStorage.getItem('washek_auth_token') || '';
    } catch {
      return '';
    }
  })();

  // Silently try to obtain/refresh a live Supabase JWT without failing if the user uses a local/vault/expired session
  let session = null;
  try {
    session = await resolveValidSupabaseSession(false);
  } catch {
    session = null;
  }

  const effectiveEmail = resolvedEmail || String(session?.user?.email || '').trim().toLowerCase();
  const effectiveUserId = resolvedUserId || String(session?.user?.id || '').trim();
  const hasSignedInIdentity = Boolean(
    effectiveEmail || effectiveUserId || session?.access_token || initialStoredAccess || initialSrvTok
  );

  if (!hasSignedInIdentity) {
    throw makeAuthExpiredError('Please sign in to your account before subscribing.');
  }

  let data = null;
  let error = null;
  let detailedMessage = '';

  const invokeCheckoutEdge = (activeSession) =>
    withTimeout(
      supabase.functions.invoke('create-checkout-session', {
        body: {
          plan: cleanPlanKey,
          ...(appUrl ? { app_url: appUrl } : {}),
        },
        headers: {
          Authorization: `Bearer ${activeSession.access_token}`,
        },
      }),
      12_000,
      { data: null, error: new Error('Checkout request timed out. Please try again.') }
    );

  // 1. Primary path: Supabase Edge Function when a valid non-vault JWT exists
  if (session?.access_token && !isNonJwtToken(session.access_token)) {
    ({ data, error } = await invokeCheckoutEdge(session));
    detailedMessage = error
      ? await extractInvokeErrorMessage(error)
      : data?.success === false && data?.error
        ? String(data.error)
        : '';

    if (
      (error && (looksLikeAuthFailure(error.message) || looksLikeAuthFailure(detailedMessage))) ||
      (data?.success === false && looksLikeAuthFailure(data?.error))
    ) {
      let refreshedSession = null;
      try {
        refreshedSession = await resolveValidSupabaseSession(true);
      } catch {
        refreshedSession = null;
      }

      if (refreshedSession?.access_token && !isNonJwtToken(refreshedSession.access_token)) {
        session = refreshedSession;
        ({ data, error } = await invokeCheckoutEdge(session));
        detailedMessage = error
          ? await extractInvokeErrorMessage(error)
          : data?.success === false && data?.error
            ? String(data.error)
            : '';
      }
    }
  }

  // Skip redundant Express proxy round-trip if Edge Function already gave an explicit non-auth, non-transport error
  const edgeHadTransportFailure =
    !detailedMessage ||
    looksLikeAuthFailure(detailedMessage) ||
    /failed to send a request|timed out|network|fetch|abort/i.test(detailedMessage);

  // 2. Fallback to Express backend route (recovers expired JWTs, accepts server session cookie/header, or proxies to Edge Function)
  let serverFallbackCode = '';
  if (!data?.url && data?.action !== 'already_active' && edgeHadTransportFailure) {
    try {
      const srvTok = (() => {
        try {
          return localStorage.getItem('washek_srv_session') || initialSrvTok || '';
        } catch {
          return initialSrvTok || '';
        }
      })();
      const storedAccess = (() => {
        try {
          return localStorage.getItem('washek_auth_token') || initialStoredAccess || '';
        } catch {
          return initialStoredAccess || '';
        }
      })();
      const nativeSess = readNativeSupabaseStorageSession();
      const mirroredRefresh = (() => {
        try {
          return localStorage.getItem('washek_refresh_token') || '';
        } catch {
          return '';
        }
      })();
      const refreshTok = nativeSess?.refresh_token || session?.refresh_token || mirroredRefresh || '';
      const refreshTokCandidates = Array.from(
        new Set([nativeSess?.refresh_token || '', session?.refresh_token || '', mirroredRefresh].filter(Boolean))
      );
      const bearerToken =
        (nativeSess?.access_token && !isNonJwtToken(nativeSess.access_token) ? nativeSess.access_token : '') ||
        session?.access_token ||
        storedAccess;

      const proxyRes = await fetchWithTimeout('/api/create-checkout-session', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...(bearerToken ? { Authorization: `Bearer ${bearerToken}` } : {}),
          ...(srvTok ? { 'x-washek-server-session': srvTok } : {}),
        },
        body: JSON.stringify({
          plan: cleanPlanKey,
          app_url: appUrl || undefined,
          email: effectiveEmail || undefined,
          userId: effectiveUserId || undefined,
          refreshToken: refreshTok || undefined,
          ...(refreshTokCandidates.length > 0 ? { refreshTokens: refreshTokCandidates } : {}),
        }),
      }, 15_000);
      const proxyData = await proxyRes.json().catch(() => null);
      if (proxyData?.code) {
        serverFallbackCode = String(proxyData.code);
      }
      if (proxyData?.refreshedSession?.access_token) {
        session = proxyData.refreshedSession;
        await syncClientSessionSafely(proxyData.refreshedSession);
        applyRecoveredSessionToStorage(
          proxyData.refreshedSession,
          proxyData.profile || null,
          proxyData.serverSessionToken || ''
        );
      } else if (proxyData?.serverSessionToken) {
        try {
          localStorage.setItem('washek_srv_session', proxyData.serverSessionToken);
        } catch {
          // ignore
        }
      }

      if (proxyRes.ok && proxyData?.success && (proxyData?.url || proxyData?.action === 'already_active')) {
        data = proxyData;
        error = null;
        detailedMessage = '';
      } else if (proxyData?.error && (!detailedMessage || looksLikeAuthFailure(detailedMessage) || proxyData?.code === 'CHECKOUT_SESSION_ERROR' || proxyData?.code === 'AUTH_SESSION_EXPIRED')) {
        detailedMessage = proxyData.error;
      }
    } catch {
      // keep error reporting below
    }
  }

  if (data?.action === 'already_active') {
    return {
      action: 'already_active',
      plan: cleanPlanKey,
    };
  }

  if (serverFallbackCode === 'AUTH_SESSION_EXPIRED' && !data?.url) {
    throw makeAuthExpiredError(
      detailedMessage || 'Could not refresh your billing session right now. Please tap Sign in once to open Stripe Checkout.'
    );
  }

  if (error || data?.success === false || (!data?.url && detailedMessage)) {
    throw new Error(
      detailedMessage ||
        data?.error ||
        error?.message ||
        'Unable to start Stripe Checkout.'
    );
  }

  if (!data?.url) {
    throw new Error('Stripe did not return a checkout URL.');
  }

  const srvTok = (() => {
    try {
      return localStorage.getItem('washek_srv_session') || '';
    } catch {
      return '';
    }
  })();

  try {
    const startedAt = String(Date.now());
    sessionStorage.setItem('washek_pending_checkout_plan', cleanPlanKey);
    sessionStorage.setItem('washek_pending_checkout_started_at', startedAt);
    localStorage.setItem('washek_pending_checkout_plan', cleanPlanKey);
    localStorage.setItem('washek_pending_checkout_started_at', startedAt);
    if (data.session_id) {
      sessionStorage.setItem('washek_pending_checkout_session_id', data.session_id);
      localStorage.setItem('washek_pending_checkout_session_id', data.session_id);
    } else {
      sessionStorage.removeItem('washek_pending_checkout_session_id');
      localStorage.removeItem('washek_pending_checkout_session_id');
    }
    document.cookie = `washek_pending_checkout_plan=${cleanPlanKey}; path=/; max-age=86400; SameSite=Lax`;
  } catch {
    // ignore storage errors
  }

  // Persist pending checkout server-side in background (keepalive) so redirect runs immediately while user activation is fresh
  try {
    const hasUsedTrialLocal = hasUsedTrialForPlan(cleanPlanKey, storedUser);
    const pendingRefreshTok =
      session?.refresh_token ||
      (() => {
        try {
          return localStorage.getItem('washek_refresh_token') || '';
        } catch {
          return '';
        }
      })();
    fetch('/api/checkout/pending', {
      method: 'POST',
      credentials: 'include',
      keepalive: true,
      headers: {
        'Content-Type': 'application/json',
        ...(srvTok ? { 'x-washek-server-session': srvTok } : {}),
      },
      body: JSON.stringify({
        plan: cleanPlanKey,
        userId: effectiveUserId || undefined,
        email: effectiveEmail || undefined,
        sessionId: data.session_id || null,
        trial: !hasUsedTrialLocal,
        serverSessionToken: srvTok || undefined,
        refreshToken: pendingRefreshTok || undefined,
      }),
    }).catch(() => {});
  } catch {
    // non-fatal
  }

  navigateToStripeUrl(data.url);

  return {
    action: 'checkout',
    plan: cleanPlanKey,
    url: data.url,
    sessionId: data.session_id || null,
  };
}

/**
 * Reconciles the signed-in user's Stripe Customer & active/trialing Subscription directly with Supabase.
 * Safe against abandoned checkouts: only unlocks when Stripe confirms an active/trialing subscription
 * or a completed paid/no_payment_required Checkout Session on that customer.
 */
export async function syncStripeSubscription({ planKey = '' } = {}) {
  const hintedPlan = planKey ? getTierKey(planKey) : '';
  let session = null;
  try {
    session = await resolveValidSupabaseSession(false);
  } catch {
    session = null;
  }

  const storedUser = getStoredUserObject();
  const effectiveEmail = String(session?.user?.email || storedUser?.email || '').trim().toLowerCase();
  const effectiveUserId = String(session?.user?.id || storedUser?.id || storedUser?.uid || '').trim();

  if (session?.access_token && !isNonJwtToken(session.access_token)) {
    const invokeSync = (activeSession) =>
      supabase.functions.invoke('create-checkout-session', {
        body: {
          action: 'sync_subscription',
          ...(hintedPlan ? { plan: hintedPlan } : {}),
        },
        headers: {
          Authorization: `Bearer ${activeSession.access_token}`,
        },
      });

    try {
      let { data, error } = await invokeSync(session);
      const detailedMessage = error ? await extractInvokeErrorMessage(error) : '';

      if (
        (error && (looksLikeAuthFailure(error.message) || looksLikeAuthFailure(detailedMessage))) ||
        (data?.success === false && looksLikeAuthFailure(data?.error))
      ) {
        const refreshed = await resolveValidSupabaseSession(true).catch(() => null);
        if (refreshed?.access_token && !isNonJwtToken(refreshed.access_token)) {
          session = refreshed;
          ({ data, error } = await invokeSync(session));
        }
      }

      if (!error && data?.verified) {
        return {
          verified: true,
          dbSynced: Boolean(data?.db_synced ?? true),
          plan: data.plan,
          status: data.status || 'active',
          customerFound: Boolean(data.customer_found ?? true),
          customerId: data.customer_id || null,
          subscriptionId: data.subscription_id || null,
        };
      }

      if (!error && data && data.verified === false) {
        return {
          verified: false,
          downgraded: Boolean(data.downgraded),
          plan: data.plan || 'free',
          status: data.status || 'inactive',
          customerFound: Boolean(data.customer_found),
          reason: data.reason || '',
        };
      }
    } catch {
      // fall through to Express fallback
    }
  }

  try {
    const bearerToken = session?.access_token || localStorage.getItem('washek_auth_token') || '';
    const srvTok = localStorage.getItem('washek_srv_session') || '';
    const res = await fetch('/api/stripe/verify-session', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...(bearerToken ? { Authorization: `Bearer ${bearerToken}` } : {}),
        ...(srvTok ? { 'x-washek-server-session': srvTok } : {}),
      },
      body: JSON.stringify({
        plan: hintedPlan || undefined,
        userId: effectiveUserId || undefined,
        email: effectiveEmail || undefined,
      }),
    });
    const data = await res.json().catch(() => null);
    if (res.ok && data?.verified) {
      return {
        verified: true,
        dbSynced: Boolean(data?.dbSynced),
        plan: data.plan,
        status: data.status || 'active',
        customerFound: true,
      };
    }
  } catch {
    // ignore fallback error
  }

  return {
    verified: false,
    dbSynced: false,
    customerFound: false,
    reason: 'Could not confirm an active Stripe subscription or trial yet.',
  };
}

let inFlightEntitlementPromise = null;
let lastEntitlementResult = null;
let lastEntitlementFetchedAt = 0;
const ENTITLEMENT_TTL_MS = 3000;

export function invalidateServerEntitlementCache() {
  lastEntitlementResult = null;
  lastEntitlementFetchedAt = 0;
}

if (typeof window !== 'undefined') {
  window.addEventListener('washek_subscription_updated', invalidateServerEntitlementCache);
}

export async function clearPendingCheckoutOnServer(userId = '', email = '') {
  try {
    const storedUser = getStoredUserObject();
    const uid = String(userId || storedUser?.id || storedUser?.uid || '').trim();
    const cleanEmail = String(email || storedUser?.email || '').trim().toLowerCase();
    await fetch('/api/checkout/pending/clear', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userId: uid || undefined,
        email: cleanEmail || undefined,
      }),
    });
  } catch {
    // non-fatal cleanup error
  }
}

/**
 * Queries Express server for a confirmed redirect subscription entitlement so
 * Chrome-partitioned iframes stay seamlessly synced with top-level /subscription-return completions.
 */
export async function fetchServerEntitlement({ userId = '', email = '', cancelledAtIso = null } = {}) {
  const storedUser = getStoredUserObject();
  const uid = String(userId || storedUser?.id || storedUser?.uid || '').trim();
  const cleanEmail = String(email || storedUser?.email || '').trim().toLowerCase();
  if (!uid && !cleanEmail) {
    return { active: false, plan: 'free', status: 'inactive' };
  }

  const checkNotSupersededByCancel = (entTimestamp) => {
    const ts = Number(entTimestamp || 0);
    let localCancelMs = 0;
    try {
      const localIso = localStorage.getItem('washek_subscription_cancelled_at');
      if (localIso) localCancelMs = Date.parse(localIso) || 0;
    } catch {
      // ignore
    }
    const dbCancelMs = cancelledAtIso ? Date.parse(String(cancelledAtIso)) || 0 : 0;
    if ((localCancelMs && ts && localCancelMs > ts) || (dbCancelMs && ts && dbCancelMs > ts)) {
      return false;
    }
    return true;
  };

  if (lastEntitlementResult && Date.now() - lastEntitlementFetchedAt < ENTITLEMENT_TTL_MS) {
    if (lastEntitlementResult.active && !checkNotSupersededByCancel(lastEntitlementResult.timestamp)) {
      return { active: false, plan: 'free', status: 'canceled' };
    }
    return lastEntitlementResult;
  }

  if (inFlightEntitlementPromise) {
    return inFlightEntitlementPromise;
  }

  inFlightEntitlementPromise = (async () => {
    try {
      const srvTok = (() => {
        try {
          return localStorage.getItem('washek_srv_session') || '';
        } catch {
          return '';
        }
      })();
      let bearerTok = (() => {
        try {
          const t = localStorage.getItem('washek_auth_token') || '';
          return !isNonJwtToken(t) ? t : '';
        } catch {
          return '';
        }
      })();
      if (!bearerTok) {
        try {
          const { data: sessionData } = await supabase.auth.getSession();
          const sTok = sessionData?.session?.access_token || '';
          const sEmail = sessionData?.session?.user?.email ? String(sessionData.session.user.email).trim().toLowerCase() : '';
          if (!isNonJwtToken(sTok) && (!cleanEmail || !sEmail || sEmail === cleanEmail)) {
            bearerTok = sTok;
          }
        } catch {
          // ignore
        }
      }
      const refreshTok = (() => {
        try {
          const nativeRefresh = readNativeSupabaseStorageSession()?.refresh_token || '';
          return nativeRefresh || localStorage.getItem('washek_refresh_token') || '';
        } catch {
          return '';
        }
      })();
      const params = new URLSearchParams();
      if (uid) params.set('userId', uid);
      if (cleanEmail) params.set('email', cleanEmail);
      if (cancelledAtIso) params.set('cancelledAt', String(cancelledAtIso));

      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timerId = controller ? window.setTimeout(() => controller.abort(), 3200) : null;
      const res = await fetch(`/api/stripe/entitlement?${params.toString()}`, {
        method: 'GET',
        credentials: 'include',
        headers: {
          ...(srvTok ? { 'x-washek-server-session': srvTok } : {}),
          ...(bearerTok ? { Authorization: `Bearer ${bearerTok}` } : {}),
          ...(refreshTok ? { 'x-washek-refresh-token': refreshTok } : {}),
        },
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (timerId) window.clearTimeout(timerId);
      const data = await res.json().catch(() => null);
      if (data?.recoveredSession?.access_token) {
        applyRecoveredSessionToStorage(
          data.recoveredSession,
          null,
          data.serverSessionToken || ''
        );
        syncClientSessionSafely(data.recoveredSession).catch(() => {});
      } else if (data?.serverSessionToken) {
        try {
          localStorage.setItem('washek_srv_session', data.serverSessionToken);
        } catch {
          // ignore storage note
        }
      }
      const trialUsedByPlan =
        data?.trialUsedByPlan && typeof data.trialUsedByPlan === 'object'
          ? {
              progress: Boolean(data.trialUsedByPlan.progress),
              performance: Boolean(data.trialUsedByPlan.performance),
              elite: Boolean(data.trialUsedByPlan.elite),
            }
          : null;
      if (trialUsedByPlan) {
        try {
          for (const p of ['progress', 'performance', 'elite']) {
            if (trialUsedByPlan[p]) {
              localStorage.setItem(`washek_trial_used_${p}`, 'true');
            }
          }
        } catch {
          // ignore storage note
        }
      }

      if (res.ok && data?.active) {
        const plan = normalizePlan(data.plan);
        const status = String(data.status || 'trialing').toLowerCase().trim();
        const graceUntil = data.graceUntil || null;
        const ts = Number(data.timestamp || Date.now());
        if (plan !== 'free' && isActiveSubscriptionStatus(status, graceUntil) && checkNotSupersededByCancel(ts)) {
          setRedirectUpgradeReceipt(plan, status, {
            verifiedBy: data.verifiedBy || 'stripe_redirect',
            timestamp: ts,
            graceUntil,
          });
          const result = {
            active: true,
            plan,
            status,
            graceUntil,
            timestamp: ts,
            verifiedBy: data.verifiedBy || 'stripe_redirect',
            downgraded: false,
            trialUsedByPlan,
          };
          lastEntitlementResult = result;
          lastEntitlementFetchedAt = Date.now();
          return result;
        }
      }
      const fallbackStatus = String(data?.status || 'inactive').toLowerCase().trim() || 'inactive';
      const fallbackDowngraded = Boolean(data?.downgraded);
      if (fallbackDowngraded) {
        clearRedirectUpgradeReceipt();
      }
      const fallback = {
        active: false,
        plan: 'free',
        status: fallbackStatus,
        downgraded: fallbackDowngraded,
        graceUntil: null,
        trialUsedByPlan,
      };
      lastEntitlementResult = fallback;
      lastEntitlementFetchedAt = Date.now();
      return fallback;
    } catch {
      return { active: false, plan: 'free', status: 'inactive', downgraded: false, trialUsedByPlan: null };
    } finally {
      inFlightEntitlementPromise = null;
    }
  })();

  return inFlightEntitlementPromise;
}

