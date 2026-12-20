import { createClient } from '@supabase/supabase-js';

export const supabaseUrl =
  import.meta.env.VITE_SUPABASE_URL || 'https://edvvwnaxmjuvwnxineph.supabase.co';
export const supabaseAnonKey =
  import.meta.env.VITE_SUPABASE_ANON_KEY || 'sb_publishable_hR5RWMT6qfPKbONf3G783A_Log5r61I';

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
});

let inFlightRefreshPromise = null;

/**
 * Finds the stored Supabase native auth token entry across any sb-*-auth-token localStorage key.
 */
export function readNativeSupabaseStorageSession() {
  if (typeof localStorage === 'undefined') return null;
  try {
    const preferredKey = 'sb-edvvwnaxmjuvwnxineph-auth-token';
    const rawPreferred = localStorage.getItem(preferredKey);
    if (rawPreferred) {
      const parsed = JSON.parse(rawPreferred);
      if (parsed?.access_token || parsed?.refresh_token) return parsed;
    }
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('sb-') && k.endsWith('-auth-token')) {
        const raw = localStorage.getItem(k);
        if (!raw) continue;
        try {
          const parsed = JSON.parse(raw);
          if (parsed?.access_token || parsed?.refresh_token) return parsed;
        } catch {
          // ignore malformed entry
        }
      }
    }
  } catch {
    // ignore storage access errors
  }
  return null;
}

function isJwtFresh(token = '', minRemainingMs = 60_000) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length !== 3) return false;
    const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
    const expMs = Number(payload?.exp || 0) * 1000;
    return Boolean(expMs && expMs > Date.now() + minRemainingMs);
  } catch {
    return false;
  }
}

/**
 * Deduplicates concurrent Supabase refreshSession() calls so single-use refresh tokens are never raced.
 * Always prefers the latest native Supabase SDK token over older cached mirrors to prevent Reuse Detection.
 */
export async function refreshSupabaseSessionLocked(explicitRefreshToken = '') {
  if (inFlightRefreshPromise) {
    return await inFlightRefreshPromise;
  }

  inFlightRefreshPromise = (async () => {
    try {
      const nativeSession = readNativeSupabaseStorageSession();

      // If Supabase SDK autoRefreshToken already rotated to a fresh JWT, reuse it immediately without burning a refresh token.
      if (nativeSession?.access_token && isJwtFresh(nativeSession.access_token, 60_000)) {
        try {
          localStorage.setItem('washek_auth_token', nativeSession.access_token);
          if (nativeSession.refresh_token) {
            localStorage.setItem('washek_refresh_token', nativeSession.refresh_token);
          }
        } catch {
          // ignore storage errors
        }
        return nativeSession;
      }

      const storedRefresh = (() => {
        try {
          return localStorage.getItem('washek_refresh_token') || '';
        } catch {
          return '';
        }
      })();
      // Prefer the Supabase SDK's own latest refresh_token FIRST so stale mirrors never trigger Refresh Token Reuse Detection.
      const candidates = Array.from(
        new Set([nativeSession?.refresh_token, explicitRefreshToken, storedRefresh].filter(Boolean))
      );

      for (const candidateRefresh of candidates) {
        try {
          const { data, error } = await supabase.auth.refreshSession({
            refresh_token: candidateRefresh,
          });
          if (!error && data?.session?.access_token) {
            try {
              localStorage.setItem('washek_auth_token', data.session.access_token);
              if (data.session.refresh_token) {
                localStorage.setItem('washek_refresh_token', data.session.refresh_token);
              }
            } catch {
              // ignore storage errors
            }
            return data.session;
          }
        } catch {
          // try next distinct refresh token candidate
        }
      }

      if (candidates.length === 0) {
        const { data, error } = await supabase.auth.refreshSession();
        if (!error && data?.session?.access_token) {
          try {
            localStorage.setItem('washek_auth_token', data.session.access_token);
            if (data.session.refresh_token) {
              localStorage.setItem('washek_refresh_token', data.session.refresh_token);
            }
          } catch {
            // ignore storage errors
          }
          return data.session;
        }
      }
      return null;
    } catch {
      return null;
    } finally {
      inFlightRefreshPromise = null;
    }
  })();

  return await inFlightRefreshPromise;
}

let inFlightSyncPromise = null;
let inFlightSyncToken = '';
const timedOutSyncTokens = new Map();
const SDK_SYNC_COOLDOWN_MS = 60_000;

export function hasRecentSdkSyncFailure(token = '') {
  if (!token) return false;
  const ts = timedOutSyncTokens.get(token);
  if (!ts) return false;
  if (Date.now() - ts < SDK_SYNC_COOLDOWN_MS) return true;
  timedOutSyncTokens.delete(token);
  return false;
}

/**
 * Persists Supabase session tokens and synchronizes the client SDK without risking lock deadlocks.
 */
export async function syncClientSessionSafely(session, timeoutMs = 1200) {
  if (!session?.access_token) return null;
  try {
    localStorage.setItem('washek_auth_token', session.access_token);
    if (session.refresh_token) {
      localStorage.setItem('washek_refresh_token', session.refresh_token);
    }
  } catch {
    // ignore storage write errors
  }

  const refreshTok =
    session.refresh_token ||
    (() => {
      try {
        return localStorage.getItem('washek_refresh_token') || '';
      } catch {
        return '';
      }
    })();

  if (!refreshTok || hasRecentSdkSyncFailure(session.access_token)) {
    return { ...session, _sdkNotSynced: true };
  }

  if (inFlightSyncPromise && inFlightSyncToken === session.access_token) {
    return await inFlightSyncPromise;
  }

  inFlightSyncToken = session.access_token;
  inFlightSyncPromise = (async () => {
    try {
      const result = await Promise.race([
        supabase.auth.setSession({
          access_token: session.access_token,
          refresh_token: refreshTok,
        }),
        new Promise((resolve) =>
          setTimeout(() => resolve({ data: { session }, error: null, timedOut: true }), timeoutMs)
        ),
      ]);
      if (result?.timedOut || result?.error || !result?.data?.session?.access_token) {
        timedOutSyncTokens.set(session.access_token, Date.now());
        if (timedOutSyncTokens.size > 20) {
          const oldestKey = timedOutSyncTokens.keys().next().value;
          if (oldestKey) timedOutSyncTokens.delete(oldestKey);
        }
        return { ...session, _sdkNotSynced: true };
      }
      timedOutSyncTokens.delete(session.access_token);
      return result.data.session;
    } catch {
      timedOutSyncTokens.set(session.access_token, Date.now());
      return { ...session, _sdkNotSynced: true };
    } finally {
      if (inFlightSyncToken === session.access_token) {
        inFlightSyncPromise = null;
        inFlightSyncToken = '';
      }
    }
  })();

  return await inFlightSyncPromise;
}


