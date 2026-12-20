import {
  supabase,
  supabaseUrl,
  supabaseAnonKey,
  readNativeSupabaseStorageSession,
  syncClientSessionSafely,
  refreshSupabaseSessionLocked,
  hasRecentSdkSyncFailure,
} from '@/lib/supabase';
import { getUserTimeZone, getCurrentMonthKey } from '@/lib/dateUtils';
import { queryClientInstance } from '@/lib/query-client';
import { syncQuotaAcrossApp, getCachedMessageStats } from '@/lib/messageLimit';
import { isLogo } from '@/lib/avatarUtils';
import {
  enforceUserSubscriptionState,
  isActiveSubscriptionStatus,
  isExplicitlyCanceled,
  normalizePlan,
  getPlanRank,
  getRedirectUpgradeReceipt,
  clearRedirectUpgradeReceipt,
  syncSubscriptionStorageKeys,
} from '@/lib/subscription';
import {
  fetchServerEntitlement,
  resolveValidSupabaseSession,
  syncStripeSubscription,
} from '@/lib/stripeCheckout';
import {
  getCachedProgramsList,
  setCachedLogs,
  setCachedLastWorkout,
  setCachedNutrition,
  setCachedSavedMeals,
  getCachedSavedMeals,
  removeCachedSavedMeal,
  getDeletedSavedMealIds,
  clearGenericEntityCaches,
} from '@/lib/cacheStore';
import {
  storePhotoData,
  getPhotoData,
  storePhotoRecord,
  getAllPhotoRecords,
  deletePhotoData,
  clearAllPhotoData,
  pruneLegacyLocalStoragePhotos,
} from '@/lib/photoDb';

const MEDIA_BUCKET =
  import.meta.env.VITE_SUPABASE_MEDIA_BUCKET ||
  'user-media';

const AI_FUNCTION =
  import.meta.env.VITE_SUPABASE_AI_FUNCTION ||
  'ai-generate';

const EMAIL_FUNCTION =
  import.meta.env.VITE_SUPABASE_EMAIL_FUNCTION ||
  'send-contact-email';


function errorFrom(
  error,
  fallback = 'Supabase request failed.'
) {
  if (!error) {
    return new Error(fallback);
  }

  if (error instanceof Error) {
    return error;
  }

  return new Error(
    error.message ||
    error.details ||
    error.hint ||
    fallback
  );
}


export function ensureValidUuid(str) {
  if (!str || typeof str !== 'string') return null;
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (uuidRegex.test(str)) return str;

  // Convert non-UUID (e.g. Firebase alphanumeric UID) deterministically to standard UUID format
  let hash = 0;
  let hash2 = 0;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) - hash + str.charCodeAt(i)) | 0;
    hash2 = ((hash2 << 7) - hash2 + str.charCodeAt(i)) | 0;
  }
  const hex1 = Math.abs(hash).toString(16).padStart(8, '0');
  const hex2 = Math.abs(hash2).toString(16).padStart(8, '0');
  const combined = (hex1 + hex2 + hex1 + hex2).slice(0, 32);
  return `${combined.slice(0, 8)}-${combined.slice(8, 12)}-4${combined.slice(13, 16)}-a${combined.slice(17, 20)}-${combined.slice(20, 32)}`;
}

const ONBOARDED_ACCOUNTS_KEY = 'washek_onboarded_accounts';

export function markUserOnboarded(userId, email) {
  if (typeof localStorage === 'undefined') return;
  try {
    const raw = localStorage.getItem(ONBOARDED_ACCOUNTS_KEY);
    const map = raw ? JSON.parse(raw) : {};
    if (userId) map[`id:${String(userId).trim()}`] = true;
    if (email) map[`email:${String(email).trim().toLowerCase()}`] = true;
    localStorage.setItem(ONBOARDED_ACCOUNTS_KEY, JSON.stringify(map));
  } catch {
    // ignore storage write error
  }
}

export function isUserMarkedOnboarded(userId, email) {
  if (typeof localStorage === 'undefined') return false;
  try {
    const raw = localStorage.getItem(ONBOARDED_ACCOUNTS_KEY);
    if (!raw) return false;
    const map = JSON.parse(raw);
    if (userId && map[`id:${String(userId).trim()}`]) return true;
    if (email && map[`email:${String(email).trim().toLowerCase()}`]) return true;
  } catch {
    // ignore parse error
  }
  return false;
}

export function clearUserOnboardedMark(userId, email) {
  if (typeof localStorage === 'undefined') return;
  try {
    const raw = localStorage.getItem(ONBOARDED_ACCOUNTS_KEY);
    if (!raw) return;
    const map = JSON.parse(raw);
    if (userId) delete map[`id:${String(userId).trim()}`];
    if (email) delete map[`email:${String(email).trim().toLowerCase()}`];
    localStorage.setItem(ONBOARDED_ACCOUNTS_KEY, JSON.stringify(map));
  } catch {
    // ignore storage write error
  }
}

const SIGNUP_ONBOARDING_PENDING_KEY = 'washek_signup_onboarding_pending';

export function setSignupOnboardingPending(userId, email) {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(
      SIGNUP_ONBOARDING_PENDING_KEY,
      JSON.stringify({
        pending: true,
        userId: userId ? String(userId).trim() : null,
        email: email ? String(email).trim().toLowerCase() : null,
        ts: Date.now(),
      })
    );
  } catch {
    // ignore storage write error
  }
}

export function clearSignupOnboardingPending() {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(SIGNUP_ONBOARDING_PENDING_KEY);
  } catch {
    // ignore storage remove error
  }
}

export function isSignupOnboardingPending(user = null) {
  if (typeof localStorage === 'undefined') return false;
  try {
    const raw = localStorage.getItem(SIGNUP_ONBOARDING_PENDING_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    if (!parsed?.pending) return false;
    if (!user) return true;
    const userEmail = user?.email ? String(user.email).trim().toLowerCase() : '';
    const userId = user?.id ? String(user.id).trim() : '';
    if (parsed.email && userEmail && parsed.email !== userEmail) return false;
    if (parsed.userId && userId && parsed.userId !== userId && !userEmail) return false;
    return true;
  } catch {
    return false;
  }
}

/*
 * ------------------------------------------------------------
 * AUTH
 * ------------------------------------------------------------
 */

function isVaultTokenString(tok) {
  return Boolean(tok && (tok.startsWith('vault_tok_') || tok.startsWith('washek_sess_')));
}

function buildCachedUserObject(parsed) {
  const validId = ensureValidUuid(parsed.id || parsed.uid || parsed.email);
  return {
    id: validId,
    uid: parsed.uid || parsed.id || validId,
    raw_id: parsed.id || parsed.uid || validId,
    email: parsed.email || '',
    _isLocalVault: true,
    user_metadata: {
      first_name: parsed.first_name || '',
      last_name: parsed.last_name || '',
      full_name: parsed.full_name || parsed.email || 'Athlete',
      email: parsed.email || '',
      role: parsed.role || 'athlete',
    },
  };
}

async function requireUser() {
  // 1. Inspect stored token and cached user first so explicit Vault sessions
  //    are never hijacked by a leftover native Supabase session from another account.
  let parsedStored = null;
  let storedTok = '';
  let storedEmail = '';
  try {
    storedTok = localStorage.getItem('washek_auth_token') || '';
    const stored = localStorage.getItem('washek_user');
    if (stored) {
      const parsed = JSON.parse(stored);
      if (parsed?.id || parsed?.uid || parsed?.email) {
        parsedStored = parsed;
        storedEmail = parsed?.email ? String(parsed.email).toLowerCase().trim() : '';
      }
    }
  } catch (err) {
    console.debug('[supabaseApi] localStorage check note:', err);
  }

  const isLegacyVaultToken = Boolean(
    isVaultTokenString(storedTok) || (parsedStored && String(parsedStored.id || '').startsWith('usr_'))
  );

  if (isLegacyVaultToken) {
    try {
      localStorage.removeItem('washek_auth_token');
      localStorage.removeItem('washek_user');
    } catch {
      // ignore storage cleanup errors
    }
    throw new Error('Please sign in with your email and password to continue.');
  }

  // 2. Check active Supabase local session (only if it matches storedEmail when storedEmail is present)
  try {
    const { data: sessionData } = await supabase.auth.getSession();
    const sUser = sessionData?.session?.user || null;
    if (sUser) {
      const sEmail = sUser.email ? String(sUser.email).toLowerCase().trim() : '';
      if (!storedEmail || !sEmail || sEmail === storedEmail) {
        return sUser;
      }
    }
  } catch (err) {
    console.warn('[supabaseApi] getSession check warning:', err);
  }

  // 3. Recover/refresh Supabase session before ever falling back to cached vault mode
  try {
    const recoveredSession = await ensureSupabaseSessionReady();
    if (recoveredSession?.user?.id) {
      const rEmail = recoveredSession.user.email
        ? String(recoveredSession.user.email).toLowerCase().trim()
        : '';
      if (!storedEmail || !rEmail || rEmail === storedEmail) {
        return recoveredSession.user;
      }
    }
  } catch (err) {
    console.debug('[supabaseApi] session recovery warning in requireUser:', err);
  }

  // 4. Query Supabase server only when a genuine JWT session may exist
  if (storedTok && storedTok.split('.').length === 3) {
    try {
      const {
        data,
        error
      } = await supabase.auth.getUser();

      if (!error && data?.user) {
        const uEmail = data.user.email ? String(data.user.email).toLowerCase().trim() : '';
        if (!storedEmail || !uEmail || uEmail === storedEmail) {
          return data.user;
        }
      }
    } catch (err) {
      console.warn('[supabaseApi] getUser network error:', err);
    }

    // Offline fallback only when a genuine 3-part JWT session is cached
    if (parsedStored) {
      return buildCachedUserObject(parsedStored);
    }
  }

  if (parsedStored?.email) {
    return buildCachedUserObject(parsedStored);
  }

  throw new Error(
    'Please sign in to continue.'
  );
}


/*
 * ------------------------------------------------------------
 * PROFILE
 * ------------------------------------------------------------
 */

async function getProfile(userId, preferredToken = '') {
  try {
    const activeSession = await ensureSupabaseSessionReady();
    if (activeSession?.user?.id && !activeSession?._sdkNotSynced) {
      const {
        data,
        error
      } =
        await supabase
          .from('profiles')
          .select('*')
          .eq('id', activeSession.user.id || userId)
          .maybeSingle();

      if (!error && data) {
        return data;
      }
    }
    const synced = await callServerEntitySync('profiles', 'list', {
      limit: 1,
      preferredToken: preferredToken || activeSession?.access_token || '',
    });
    if (synced?.success && Array.isArray(synced.data) && synced.data[0]) {
      return synced.data[0];
    }
  } catch (err) {
    console.warn('[supabaseApi] getProfile network or query warning:', err);
  }

  return null;
}


function normalizeUser(authUser, profile = {}) {
  const safeProfile = profile || {};
  const meta = authUser?.user_metadata || {};
  const firstName =
    safeProfile.first_name ||
    meta.first_name ||
    '';

  const lastName =
    safeProfile.last_name ||
    meta.last_name ||
    '';

  const fullName =
    safeProfile.full_name ||
    [firstName, lastName]
      .filter(Boolean)
      .join(' ') ||
    meta.full_name ||
    authUser.email ||
    'Athlete';

  const detectedTz = getUserTimeZone();
  const effectiveTz = safeProfile.timezone || meta.timezone || detectedTz;

  // Auto-sync detected timezone to profile in background if missing (only for genuine Supabase sessions)
  if (
    !authUser?._isLocalVault &&
    !String(authUser?.id || '').startsWith('usr_') &&
    (!safeProfile.timezone || safeProfile.timezone === 'UTC') &&
    authUser?.id &&
    detectedTz &&
    detectedTz !== 'UTC'
  ) {
    supabase
      .from('profiles')
      .update({ timezone: detectedTz })
      .eq('id', authUser.id)
      .then(() => {})
      .catch(() => {});
  }

  // Resolve avatar_url across profiles table and auth user_metadata using timestamp precedence
  const metaAvatarTs = meta.avatar_updated_at ? new Date(meta.avatar_updated_at).getTime() : 0;
  const profUpdatedTs = safeProfile.updated_at ? new Date(safeProfile.updated_at).getTime() : 0;
  const hasProfileAvatarCol = Object.prototype.hasOwnProperty.call(safeProfile, 'avatar_url');
  const hasMetaAvatar = Object.prototype.hasOwnProperty.call(meta, 'avatar_url');
  let rawAvatar = null;
  if (hasMetaAvatar && metaAvatarTs > profUpdatedTs) {
    rawAvatar = meta.avatar_url;
  } else if (hasProfileAvatarCol && safeProfile.avatar_url !== undefined) {
    rawAvatar = safeProfile.avatar_url;
  } else if (hasMetaAvatar) {
    rawAvatar = meta.avatar_url;
  }
  const cleansedAvatar = rawAvatar && !isLogo(rawAvatar) ? rawAvatar : null;

  const metaMergedFields = {};
  const syncableMetaKeys = [
    'theme',
    'country',
    'language',
    'unit',
    'manual_rest_days',
    'settings_updated_at',
    'training_type',
    'fitness_level',
    'primary_goal',
    'goal_timeframe',
    'available_equipment',
    'training_requirements',
    'weight_goals',
    'fitness_goals',
    'current_skills',
    'age',
    'gender',
    'weight_lbs',
    'height_inches',
    'height_cm',
    'training_days',
    'session_minutes',
    'active_program_id',
    'last_program_generated_at',
    'calorie_target',
    'protein_target',
    'carbs_target',
    'fat_target',
    'washek_kael_meta',
  ];
  for (const key of syncableMetaKeys) {
    if (safeProfile[key] !== undefined && safeProfile[key] !== null) {
      metaMergedFields[key] = safeProfile[key];
    } else if (meta[key] !== undefined && meta[key] !== null) {
      metaMergedFields[key] = meta[key];
    }
  }
  // If user_metadata holds a newer settings_updated_at timestamp (e.g. theme/manual_rest_days or language changed on another device), prefer its settings
  const metaSettingsTs = meta.settings_updated_at ? new Date(meta.settings_updated_at).getTime() : 0;
  if (metaSettingsTs >= profUpdatedTs) {
    for (const sk of ['theme', 'country', 'language', 'unit', 'manual_rest_days', 'settings_updated_at']) {
      if (meta[sk] !== undefined && meta[sk] !== null) {
        metaMergedFields[sk] = meta[sk];
      }
    }
  }

  return enforceUserSubscriptionState({
    ...metaMergedFields,
    ...safeProfile,
    ...metaMergedFields,
    id: authUser.id,
    email: authUser.email,
    role: safeProfile.role || meta.role || 'user',
    onboarded: safeProfile.onboarded ?? meta.onboarded ?? false,
    subscription_plan: safeProfile.subscription_plan || safeProfile.plan || 'free',
    subscription_status: safeProfile.subscription_status || 'inactive',
    avatar_url: cleansedAvatar,
    photo_url: cleansedAvatar,
    timezone: effectiveTz,
    first_name: firstName,
    last_name: lastName,
    full_name: fullName,
  });
}


/*
 * ------------------------------------------------------------
 * CURRENT USER
 * ------------------------------------------------------------
 */

let inFlightMePromise = null;
let lastMeResult = null;
let lastMeFetchedAt = 0;
let lastBgPaidVerifyAt = 0;
const ME_FRESH_TTL_MS = 3000;
const PAID_BG_VERIFY_TTL_MS = 60000;

export function broadcastProfileSync(type = 'PROFILE_UPDATED', detail = {}) {
  if (typeof window === 'undefined') return;
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const bc = new BroadcastChannel('washek_profile_sync');
      bc.postMessage({ type, ...detail, ts: Date.now() });
      bc.close();
    }
  } catch {
    // ignore BroadcastChannel failures
  }
}

export function invalidateCurrentUserCache() {
  lastMeFetchedAt = 0;
  lastMeResult = null;
}

export function resetClientAccountState(options = {}) {
  // Only clear transient auth session tokens, plus optional generic/shared caches when switching accounts.
  if (typeof localStorage !== 'undefined') {
    try {
      const authKeysToRemove = [
        'washek_user',
        'washek_auth_token',
        'washek_refresh_token',
        'washek_srv_session',
        'washek_has_used_trial',
        'washek_trial_used_progress',
        'washek_trial_used_performance',
        'washek_trial_used_elite',
      ];
      authKeysToRemove.forEach((k) => localStorage.removeItem(k));

      if (options?.clearEntityCaches) {
        clearGenericEntityCaches();
      }

      if (options?.clearSettingsTimestamp) {
        const rawSettings = localStorage.getItem('washek_app_settings');
        if (rawSettings) {
          const parsed = JSON.parse(rawSettings);
          if (parsed && typeof parsed === 'object') {
            delete parsed.settings_updated_at;
            parsed.manualRestDays = {};
            localStorage.setItem('washek_app_settings', JSON.stringify(parsed));
          }
        }
      }
    } catch {
      // ignore
    }
  }
  try {
    queryClientInstance.clear();
  } catch {
    // ignore
  }
  invalidateEnsureSessionCache();
  invalidateCurrentUserCache();
}

if (typeof window !== 'undefined') {
  window.addEventListener('washek_subscription_updated', invalidateCurrentUserCache);
  window.addEventListener('washek_session_recovered', () => {
    invalidateEnsureSessionCache();
    invalidateCurrentUserCache();
  });
}

async function currentUser(forceFresh = false) {
  try {
    localStorage.removeItem('washek_recent_upgrade');
  } catch {
    // ignore
  }

  const rawStoredStatus = (() => {
    try {
      return String(localStorage.getItem('washek_subscription_status') || '').toLowerCase().trim();
    } catch {
      return '';
    }
  })();

  // If stored in localStorage and not forceFresh, return cached washek_user quickly
  if (!forceFresh) {
    try {
      const stored = localStorage.getItem('washek_user');
      if (stored) {
        const parsed = enforceUserSubscriptionState(JSON.parse(stored));
        if (parsed?.email) {
          if (isLogo(parsed.avatar_url) || isLogo(parsed.photo_url)) {
            parsed.avatar_url = null;
            parsed.photo_url = null;
          }
          if (
            parsed.onboarded === false &&
            (isUserMarkedOnboarded(parsed.id, parsed.email) ||
              Boolean(parsed.active_program_id || parsed.last_program_generated_at))
          ) {
            parsed.onboarded = true;
          }
          const redirectReceipt = getRedirectUpgradeReceipt(parsed);
          const parsedStatus = String(parsed.subscription_status || rawStoredStatus || '').toLowerCase().trim();
          const parsedGrace = parsed.subscription_grace_until || null;
          const parsedPlan = normalizePlan(
            parsed.subscription_plan || parsed.plan || parsed.tier || parsed.subscription_tier || 'free'
          );
          const isParsedActive =
            isActiveSubscriptionStatus(parsedStatus, parsedGrace) &&
            parsedPlan !== 'free';

          const parsedRank = isParsedActive ? getPlanRank(parsedPlan) : 0;
          const redirectRank = redirectReceipt ? getPlanRank(redirectReceipt.plan) : 0;

          if (redirectReceipt && (!isParsedActive || redirectRank > parsedRank)) {
            parsed.subscription_plan = redirectReceipt.plan;
            parsed.subscription_status = redirectReceipt.status;
            parsed.subscription_grace_until = redirectReceipt.graceUntil || null;
            parsed.tier = redirectReceipt.plan;
            parsed.plan = redirectReceipt.plan;
            parsed.subscription_tier = redirectReceipt.plan;
            syncSubscriptionStorageKeys(parsed);
            return parsed;
          } else if (!isParsedActive) {
            parsed.subscription_plan = 'free';
            parsed.subscription_status =
              rawStoredStatus === 'canceled' || rawStoredStatus === 'cancelled'
                ? 'canceled'
                : (parsedStatus || rawStoredStatus || 'inactive');
            parsed.subscription_grace_until = null;
            parsed.tier = 'free';
            parsed.plan = 'free';
            parsed.subscription_tier = 'free';
            // If cached user appears free and NOT explicitly canceled, allow a periodic fresh check (>15s stale)
            // instead of returning stale 'free' indefinitely across page navigations.
            const canceledLocally = isExplicitlyCanceled(parsed.subscription_status, parsedGrace) || isExplicitlyCanceled(rawStoredStatus, parsedGrace);
            const staleCheckWindow = !lastMeFetchedAt || Date.now() - lastMeFetchedAt > 15000;
            if (!canceledLocally && staleCheckWindow) {
              // Fall through to remote/entitlement check below
            } else {
              return parsed;
            }
          } else {
            syncSubscriptionStorageKeys(parsed);
            if (Date.now() - lastBgPaidVerifyAt > PAID_BG_VERIFY_TTL_MS && typeof window !== 'undefined') {
              lastBgPaidVerifyAt = Date.now();
              window.setTimeout(() => {
                currentUser(true).catch(() => {});
              }, 0);
            }
            return parsed;
          }
        }
      }
    } catch (err) {
      console.debug('[supabaseApi] localStorage parse note:', err);
    }
  }

  // Return recently fetched authoritative user within short TTL window unless forceFresh requested
  if (!forceFresh && lastMeResult && Date.now() - lastMeFetchedAt < ME_FRESH_TTL_MS) {
    return lastMeResult;
  }

  // Deduplicate concurrent remote currentUser fetches across mounting components
  if (inFlightMePromise) {
    return inFlightMePromise;
  }

  inFlightMePromise = (async () => {
    // Query live Supabase auth user and profile
    try {
      let user = await requireUser();
      const isLocalVault =
        Boolean(user?._isLocalVault) || String(user?.uid || user?.id || '').startsWith('usr_');

      let storedProfile = null;
      try {
        const rawStored = localStorage.getItem('washek_user');
        if (rawStored) storedProfile = JSON.parse(rawStored);
      } catch {
        storedProfile = null;
      }

      let hasRemoteProfile = false;
      let profile = null;
      if (isLocalVault) {
        profile = storedProfile ? { ...storedProfile } : null;
      } else {
        const [freshAuthRes, fetchedProfile] = await Promise.all([
          forceFresh
            ? supabase.auth.getUser().catch(() => ({ data: { user: null } }))
            : Promise.resolve({ data: { user: null } }),
          getProfile(user.id),
        ]);
        if (freshAuthRes?.data?.user?.id && freshAuthRes.data.user.id === user.id) {
          user = freshAuthRes.data.user;
        }
        profile = fetchedProfile;
        hasRemoteProfile = Boolean(profile);
      }

      if (!profile) {
        const storedMatchesUser =
          storedProfile &&
          ((storedProfile.id && storedProfile.id === user.id) ||
            (storedProfile.email &&
              user.email &&
              String(storedProfile.email).toLowerCase().trim() === String(user.email).toLowerCase().trim()));

        const isStoredCancelled = rawStoredStatus === 'canceled' || rawStoredStatus === 'cancelled';
        const profileInsert = {
          id: user.id,
          first_name: user.user_metadata?.first_name || '',
          last_name: user.user_metadata?.last_name || '',
          full_name:
            user.user_metadata?.full_name ||
            user.user_metadata?.first_name ||
            user.email ||
            'Athlete',
          role: user.user_metadata?.role || 'athlete',
          onboarded: storedMatchesUser && storedProfile?.onboarded !== undefined ? storedProfile.onboarded : false,
          training_type: user.user_metadata?.training_type || 'calisthenics',
          fitness_level: user.user_metadata?.fitness_level || 'intermediate',
          subscription_plan: storedMatchesUser && storedProfile?.subscription_plan ? storedProfile.subscription_plan : 'free',
          subscription_status:
            storedMatchesUser && storedProfile?.subscription_status
              ? storedProfile.subscription_status
              : isStoredCancelled
                ? rawStoredStatus
                : 'inactive',
        };

        profile = {
          ...(storedMatchesUser ? storedProfile : {}),
          ...profileInsert,
          email: user.email,
        };

        if (!isLocalVault && !storedMatchesUser) {
          supabase
            .from('profiles')
            .upsert(
              {
                ...profileInsert,
                subscription_plan: 'free',
                subscription_status: 'inactive',
              },
              { onConflict: 'id', ignoreDuplicates: true }
            )
            .then(() => {}, () => {});
        }
      }

    const normalized = normalizeUser(user, profile);
    if (user?.raw_id) {
      normalized.id = user.raw_id;
    }
    const dbStatus = String(profile.subscription_status || '').toLowerCase().trim();
    const dbGraceUntil = profile.subscription_grace_until || null;
    const dbPlan = normalizePlan(profile.subscription_plan || 'free');
    let dbActive =
      (hasRemoteProfile || isLocalVault) &&
      isActiveSubscriptionStatus(dbStatus, dbGraceUntil) &&
      dbPlan !== 'free';
    const PLAN_RANK = { free: 0, progress: 1, performance: 2, elite: 3 };
    let redirectReceipt = getRedirectUpgradeReceipt(profile);
    let serverEnt = null;
    if (dbActive || !redirectReceipt || (PLAN_RANK[normalizePlan(redirectReceipt.plan)] || 0) < PLAN_RANK.elite) {
      try {
        serverEnt = await fetchServerEntitlement({
          userId: user.id,
          email: user.email,
          cancelledAtIso: profile?.subscription_cancelled_at || null,
        });
        if (serverEnt?.downgraded) {
          dbActive = false;
          redirectReceipt = null;
          clearRedirectUpgradeReceipt();
        } else if (serverEnt?.active) {
          const srvPlan = normalizePlan(serverEnt.plan);
          const curRank = redirectReceipt ? (PLAN_RANK[normalizePlan(redirectReceipt.plan)] || 0) : 0;
          if ((PLAN_RANK[srvPlan] || 0) >= curRank) {
            redirectReceipt = {
              plan: srvPlan,
              status: serverEnt.status,
              graceUntil: serverEnt.graceUntil || null,
              timestamp: serverEnt.timestamp,
              verifiedBy: serverEnt.verifiedBy,
            };
          }
        }
      } catch {
        // ignore server entitlement lookup error
      }
    }

    if (serverEnt?.trialUsedByPlan) {
      normalized.trial_used_progress = Boolean(
        normalized.trial_used_progress || serverEnt.trialUsedByPlan.progress
      );
      normalized.trial_used_performance = Boolean(
        normalized.trial_used_performance || serverEnt.trialUsedByPlan.performance
      );
      normalized.trial_used_elite = Boolean(
        normalized.trial_used_elite || serverEnt.trialUsedByPlan.elite
      );
    }

    const redirectHigherOrMissingDb = Boolean(
      redirectReceipt &&
        redirectReceipt.plan !== 'free' &&
        (!dbActive || (PLAN_RANK[normalizePlan(redirectReceipt.plan)] || 0) >= (PLAN_RANK[dbPlan] || 0))
    );

    if (redirectHigherOrMissingDb && (!dbActive || normalizePlan(redirectReceipt.plan) !== dbPlan)) {
      normalized.subscription_plan = redirectReceipt.plan;
      normalized.subscription_status = redirectReceipt.status;
      normalized.subscription_grace_until = redirectReceipt.graceUntil || null;
      normalized.tier = redirectReceipt.plan;
      normalized.plan = redirectReceipt.plan;
      normalized.subscription_tier = redirectReceipt.plan;
      normalized.subscription_cancelled_at = null;
      try {
        localStorage.setItem('washek_subscription_plan', redirectReceipt.plan);
        localStorage.setItem('washek_subscription_status', redirectReceipt.status);
        localStorage.removeItem('washek_subscription_cancelled_at');
      } catch {
        // ignore
      }
    } else if (dbActive) {
      if (redirectReceipt && dbPlan === normalizePlan(redirectReceipt.plan)) {
        clearRedirectUpgradeReceipt();
      }
      normalized.subscription_plan = dbPlan;
      normalized.subscription_status = dbStatus;
      normalized.subscription_grace_until = dbGraceUntil;
      normalized.tier = dbPlan;
      normalized.plan = dbPlan;
      normalized.subscription_tier = dbPlan;
      normalized.subscription_cancelled_at = null;
      try {
        localStorage.setItem('washek_subscription_plan', dbPlan);
        localStorage.setItem('washek_subscription_status', dbStatus);
        localStorage.removeItem('washek_subscription_cancelled_at');
      } catch {
        // ignore
      }
    } else {
      if (redirectReceipt) {
        normalized.subscription_plan = redirectReceipt.plan;
        normalized.subscription_status = redirectReceipt.status;
        normalized.subscription_grace_until = redirectReceipt.graceUntil || null;
        normalized.tier = redirectReceipt.plan;
        normalized.plan = redirectReceipt.plan;
        normalized.subscription_tier = redirectReceipt.plan;
        normalized.subscription_cancelled_at = null;
        try {
          localStorage.setItem('washek_subscription_plan', redirectReceipt.plan);
          localStorage.setItem('washek_subscription_status', redirectReceipt.status);
          localStorage.removeItem('washek_subscription_cancelled_at');
        } catch {
          // ignore
        }
      } else if (!isLocalVault && !hasRemoteProfile && !serverEnt?.downgraded) {
        // Remote profile fetch failed transiently: preserve valid cached active subscription instead of flashing Free
        const cachedPlan = normalizePlan(
          storedProfile?.subscription_plan || localStorage.getItem('washek_subscription_plan') || 'free'
        );
        const cachedStatus = String(
          storedProfile?.subscription_status || rawStoredStatus || ''
        )
          .toLowerCase()
          .trim();
        const cachedGrace = storedProfile?.subscription_grace_until || null;
        if (cachedPlan !== 'free' && isActiveSubscriptionStatus(cachedStatus, cachedGrace)) {
          normalized.subscription_plan = cachedPlan;
          normalized.subscription_status = cachedStatus;
          normalized.subscription_grace_until = cachedGrace;
          normalized.tier = cachedPlan;
          normalized.plan = cachedPlan;
          normalized.subscription_tier = cachedPlan;
        } else {
          normalized.subscription_plan = 'free';
          normalized.subscription_status = cachedStatus || 'inactive';
          normalized.subscription_grace_until = null;
          normalized.tier = 'free';
          normalized.plan = 'free';
          normalized.subscription_tier = 'free';
        }
      } else {
        // Authoritative DB or Stripe shows free / canceled / unpaid / expired grace / inactive
        const finalDownStatus = serverEnt?.downgraded
          ? (serverEnt.status || 'canceled')
          : ((dbStatus === 'past_due' && !isActiveSubscriptionStatus(dbStatus, dbGraceUntil))
              ? 'unpaid'
              : (dbStatus || 'inactive'));
        clearRedirectUpgradeReceipt();
        normalized.subscription_plan = 'free';
        normalized.subscription_status = finalDownStatus;
        normalized.subscription_grace_until = null;
        normalized.tier = 'free';
        normalized.plan = 'free';
        normalized.subscription_tier = 'free';
        try {
          localStorage.removeItem('washek_subscription_plan');
          localStorage.removeItem('washek_subscription_grace_until');
          localStorage.removeItem('washek_recent_upgrade');
          localStorage.setItem('washek_subscription_status', finalDownStatus);
        } catch {
          // ignore
        }
      }
    }

    // Prevent returning athletes from being misclassified as onboarded=false
    if (normalized.onboarded === true) {
      markUserOnboarded(user.id, user.email);
    } else {
      const expectedUuid = ensureValidUuid(user.id);
      const localProgramsForUser = getLocalEntityRecords('workout_programs', expectedUuid);
      const cachedProgramsForUser = getCachedProgramsList(user.email || user.id).filter(
        (prog) => !prog?.user_id || ensureValidUuid(prog.user_id) === expectedUuid
      );
      let hasExistingHistory =
        isUserMarkedOnboarded(user.id, user.email) ||
        Boolean(normalized.active_program_id || normalized.last_program_generated_at) ||
        localProgramsForUser.length > 0 ||
        cachedProgramsForUser.length > 0;

      if (!hasExistingHistory && user.id) {
        try {
          let foundHistory = false;
          if (!isLocalVault) {
            const [{ data: progRows }, { data: logRows }] = await Promise.all([
              supabase.from('workout_programs').select('id').eq('user_id', user.id).limit(1),
              supabase.from('workout_logs').select('id').eq('user_id', user.id).limit(1),
            ]);
            if ((Array.isArray(progRows) && progRows.length > 0) || (Array.isArray(logRows) && logRows.length > 0)) {
              foundHistory = true;
            }
          }
          if (!foundHistory) {
            const syncedProg = await callServerEntitySync('workout_programs', 'list', { limit: 1 });
            if (syncedProg?.success && Array.isArray(syncedProg.data) && syncedProg.data.length > 0) {
              foundHistory = true;
            }
          }
          if (foundHistory) {
            hasExistingHistory = true;
          }
        } catch {
          // ignore returning user lookup note
        }
      }

      if (hasExistingHistory) {
        normalized.onboarded = true;
        markUserOnboarded(user.id, user.email);
        if (!isLocalVault) {
          supabase
            .from('profiles')
            .update({ onboarded: true, updated_at: new Date().toISOString() })
            .eq('id', user.id)
            .then(() => {})
            .catch(() => {});
        }
      }
    }

    // Guarantee same-month Kael message count never regresses to 0 on profile refresh
    const effectiveQuotaTz = getUserTimeZone(normalized);
    const currentMonthKey = getCurrentMonthKey(new Date(), effectiveQuotaTz);
    const normalizedSameMonthCount =
      normalized.kael_msg_month === currentMonthKey
        ? Math.max(0, Number(normalized.kael_msg_count || 0))
        : 0;
    const cachedQuota = getCachedMessageStats(
      normalized,
      normalized.subscription_plan,
      effectiveQuotaTz
    );
    const localSameMonthCount =
      cachedQuota?.monthKey === currentMonthKey
        ? Math.max(0, Number(cachedQuota.used || 0))
        : 0;
    normalized.kael_msg_count = Math.max(normalizedSameMonthCount, localSameMonthCount);
    normalized.kael_msg_month = currentMonthKey;

    try {
      localStorage.setItem('washek_user', JSON.stringify(normalized));
      syncSubscriptionStorageKeys(normalized);
      const prevPlan = storedProfile ? normalizePlan(storedProfile.subscription_plan) : 'free';
      const prevWasActivePaid =
        prevPlan !== 'free' &&
        isActiveSubscriptionStatus(storedProfile?.subscription_status, storedProfile?.subscription_grace_until);
      const nextPlan = normalizePlan(normalized.subscription_plan);
      const nextIsActivePaid =
        nextPlan !== 'free' &&
        isActiveSubscriptionStatus(normalized.subscription_status, normalized.subscription_grace_until);
      if (
        typeof window !== 'undefined' &&
        ((nextIsActivePaid && (prevPlan !== nextPlan || !prevWasActivePaid)) ||
          (prevWasActivePaid && !nextIsActivePaid))
      ) {
        window.dispatchEvent(
          new CustomEvent('washek_subscription_updated', {
            detail: {
              plan: nextPlan,
              status: normalized.subscription_status || (nextIsActivePaid ? 'active' : 'inactive'),
              graceUntil: normalized.subscription_grace_until || null,
            },
          })
        );
      }
    } catch (_err) {
      // ignore
    }
    lastMeResult = normalized;
    lastMeFetchedAt = Date.now();
    return normalized;
    } catch {
      return null;
    } finally {
      inFlightMePromise = null;
    }
  })();

  return inFlightMePromise;
}


/*
 * ------------------------------------------------------------
 * FILTERING
 * ------------------------------------------------------------
 */

const ORDER_ALIASES = {
  created_date: 'created_at',
  updated_date: 'updated_at',
};


function applyFilters(query, filters = {}, userId) {
  let q = query;

  for (const [key, value] of Object.entries(filters || {})) {
    if (key === 'created_by') continue;
    if (value === undefined || value === null) continue;

    if (Array.isArray(value)) {
      q = q.in(key, value);
    } else {
      q = q.eq(key, value);
    }
  }

  if (userId) {
    const validUuid = ensureValidUuid(userId);
    if (validUuid) {
      q = q.eq('user_id', validUuid);
    }
  }

  return q;
}


/*
 * ------------------------------------------------------------
 * ENTITY LOCAL STORAGE & PERSISTENCE HELPERS
 * ------------------------------------------------------------
 */

function getEntityStorageKey(table, userId) {
  return `washek_entity_${table}_${userId || 'guest'}`;
}

function getLocalEntityRecords(table, userId) {
  if (typeof localStorage === 'undefined') return [];
  const results = [];
  const seen = new Set();
  const expectedUuid = userId ? ensureValidUuid(userId) : null;
  const keys = userId
    ? [getEntityStorageKey(table, userId)]
    : [
        getEntityStorageKey(table, 'guest'),
        getEntityStorageKey(table, 'athlete'),
        `washek_entity_${table}_all`,
      ];

  for (const key of keys) {
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (item && item.id && !seen.has(item.id)) {
              if (expectedUuid && item.user_id && ensureValidUuid(item.user_id) !== expectedUuid) {
                continue;
              }
              seen.add(item.id);
              results.push(item);
            }
          }
        }
      }
    } catch (_err) {
      // Ignore parse errors
    }
  }
  return results;
}

function compactRecordForLocalStorage(table, record) {
  if (!record || typeof record !== 'object') return record;
  const copy = { ...record };

  if (table === 'progress_photos' || copy.photo_url || copy.resolved_photo_url) {
    if (
      typeof copy.resolved_photo_url === 'string' &&
      (copy.resolved_photo_url.startsWith('data:') || copy.resolved_photo_url.startsWith('blob:')) &&
      copy.resolved_photo_url.length > 4096
    ) {
      delete copy.resolved_photo_url;
    }
    if (
      typeof copy.photo_url === 'string' &&
      (copy.photo_url.startsWith('data:') || copy.photo_url.startsWith('blob:')) &&
      copy.photo_url.length > 4096 &&
      copy.id
    ) {
      copy.photo_url = `idb://${copy.id}`;
    }
  }

  return copy;
}

function writeCompactLocalArray(key, list, table) {
  const compacted = list.slice(0, 1000).map((item) => compactRecordForLocalStorage(table, item));
  try {
    localStorage.setItem(key, JSON.stringify(compacted));
  } catch (err) {
    if (err?.name === 'QuotaExceededError' || String(err?.message || '').toLowerCase().includes('quota')) {
      try {
        for (let i = localStorage.length - 1; i >= 0; i--) {
          const k = localStorage.key(i);
          if (k && k.startsWith('washek_photo_')) {
            localStorage.removeItem(k);
          }
        }
        localStorage.setItem(key, JSON.stringify(compacted));
      } catch {
        // Ignore quota errors after cleanup
      }
    }
  }
}

function saveLocalEntityRecord(table, userId, record) {
  if (typeof localStorage === 'undefined' || !record?.id) return;
  const compact = compactRecordForLocalStorage(table, record);

  const keys = new Set([
    getEntityStorageKey(table, userId),
    getEntityStorageKey(table, 'guest'),
    getEntityStorageKey(table, 'athlete'),
    `washek_entity_${table}_all`,
  ]);

  for (const key of keys) {
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        const existing = JSON.parse(raw);
        if (Array.isArray(existing)) {
          const idx = existing.findIndex((item) => item?.id === compact.id);
          if (idx >= 0) {
            existing[idx] = compactRecordForLocalStorage(table, { ...existing[idx], ...compact });
            writeCompactLocalArray(key, existing, table);
          }
        }
      }
    } catch (_err) {
      // Ignore parse/quota errors
    }
  }

  // Also ensure primaryKey has the record unshifted if not already in it
  const primaryKey = getEntityStorageKey(table, userId);
  try {
    const existing = JSON.parse(localStorage.getItem(primaryKey) || '[]');
    const safeList = Array.isArray(existing) ? existing : [];
    const idx = safeList.findIndex((item) => item?.id === compact.id);
    if (idx >= 0) {
      safeList[idx] = compactRecordForLocalStorage(table, { ...safeList[idx], ...compact });
    } else {
      safeList.unshift(compact);
    }
    writeCompactLocalArray(primaryKey, safeList, table);
  } catch (_err) {
    // Ignore quota errors
  }
}

function removeLocalEntityRecord(table, userId, recordId) {
  if (typeof localStorage === 'undefined' || !recordId) return;
  const idStr = String(recordId);
  const keys = new Set([
    getEntityStorageKey(table, userId),
    getEntityStorageKey(table, 'guest'),
    getEntityStorageKey(table, 'athlete'),
    `washek_entity_${table}_all`,
  ]);
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(`washek_entity_${table}_`)) {
        keys.add(k);
      }
    }
  } catch {
    // ignore key enumeration errors
  }
  for (const key of keys) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const existing = JSON.parse(raw);
      if (Array.isArray(existing)) {
        const filtered = existing.filter((item) => item && String(item.id) !== idStr);
        if (filtered.length !== existing.length) {
          writeCompactLocalArray(key, filtered, table);
        }
      }
    } catch (_err) {
      // Ignore
    }
  }
}

async function getEffectiveFbUser() {
  return null;
}

async function syncToFirestore(_table, _record, _action = 'set') {
  return;
}

async function fetchFromFirestore(_table) {
  return [];
}

/*
 * ------------------------------------------------------------
 * GENERIC ENTITIES & SUPABASE SCHEMA SANITIZATION
 * ------------------------------------------------------------
 */

const KNOWN_TABLE_COLUMNS = {
  progress_photos: new Set([
    'id',
    'user_id',
    'created_by',
    'photo_url',
    'date',
    'weight_lbs',
    'body_fat_estimate',
    'body_fat_numeric',
    'label',
    'custom_label',
    'tags',
    'ai_insights',
    'created_at',
    'updated_at',
  ]),
  workout_programs: new Set([
    'id',
    'user_id',
    'created_by',
    'program_name',
    'duration_weeks',
    'macrocycle',
    'mesocycles',
    'microcycles',
    'adaptation_history',
    'training_type',
    'fitness_level',
    'goal',
    'current_week',
    'status',
    'created_at',
    'updated_at',
  ]),
  workout_logs: new Set([
    'id',
    'user_id',
    'created_by',
    'program_id',
    'date',
    'week_number',
    'day_name',
    'exercises_completed',
    'duration_minutes',
    'post_workout_checkin',
    'ai_adjustment_notes',
    'created_at',
  ]),
  nutrition_entries: new Set([
    'id',
    'user_id',
    'created_by',
    'date',
    'meal_type',
    'food_name',
    'serving_size',
    'calories',
    'protein_g',
    'carbs_g',
    'fat_g',
    'created_at',
  ]),
  saved_meals: new Set([
    'id',
    'user_id',
    'created_by',
    'name',
    'meal_type',
    'calories',
    'protein_g',
    'carbs_g',
    'fat_g',
    'serving_size',
    'items',
    'notes',
    'created_at',
    'updated_at',
  ]),
  movement_baselines: new Set([
    'id',
    'user_id',
    'created_by',
    'recorded_date',
    'custom_entries',
    'created_at',
    'updated_at',
  ]),
  form_analyses: new Set([
    'id',
    'user_id',
    'created_by',
    'video_url',
    'exercise_name',
    'exercise_category',
    'score',
    'rep_count',
    'hold_time_seconds',
    'analysis',
    'issues',
    'priority_focus',
    'date',
    'created_at',
  ]),
  kael_messages: new Set([
    'id',
    'user_id',
    'created_by',
    'role',
    'content',
    'is_edit',
    'created_at',
  ]),
};

function sanitizeForSupabase(table, payload) {
  const allowed = KNOWN_TABLE_COLUMNS[table];
  if (!allowed) {
    const copy = { ...payload };
    delete copy.resolved_photo_url;
    delete copy._pendingRemoteSync;
    delete copy._remoteSyncError;
    delete copy._remoteSyncCode;
    delete copy._synced;
    return copy;
  }
  const clean = {};
  for (const [key, val] of Object.entries(payload)) {
    if (allowed.has(key) && val !== undefined) {
      clean[key] = val;
    }
  }
  if (table === 'progress_photos') {
    if (typeof clean.photo_url === 'string') {
      const trimmedUrl = clean.photo_url.trim();
      if (
        (trimmedUrl.startsWith('data:') || trimmedUrl.startsWith('blob:')) &&
        trimmedUrl.length > 512
      ) {
        clean.photo_url = clean.id ? `idb://${clean.id}` : '';
      }
    }
    if ('weight_lbs' in clean) {
      if (clean.weight_lbs === '' || clean.weight_lbs === null) {
        clean.weight_lbs = null;
      } else {
        const wNum = Number(clean.weight_lbs);
        clean.weight_lbs = Number.isFinite(wNum) && wNum > 0 ? wNum : null;
      }
    }
    if ('body_fat_numeric' in clean) {
      if (clean.body_fat_numeric === '' || clean.body_fat_numeric === null) {
        clean.body_fat_numeric = null;
      } else {
        const bfNum = Number(clean.body_fat_numeric);
        clean.body_fat_numeric = Number.isFinite(bfNum) ? bfNum : null;
      }
    }
  }
  return clean;
}

function extractUnknownColumnName(err) {
  const msg = String(err?.message || err?.details || '');
  const match =
    msg.match(/Could not find the ['"]([^'"]+)['"] column/i) ||
    msg.match(/column ['"]?([a-zA-Z0-9_]+)['"]? of relation/i);
  return match?.[1] || null;
}

const DELETED_PROGRESS_PHOTOS_KEY = 'washek_deleted_progress_photo_ids';

function readDeletedProgressPhotoEntries() {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(DELETED_PROGRESS_PHOTOS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((e) => e && e.id) : [];
  } catch {
    return [];
  }
}

function writeDeletedProgressPhotoEntries(entries) {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(DELETED_PROGRESS_PHOTOS_KEY, JSON.stringify((entries || []).slice(0, 250)));
  } catch {
    // ignore storage write errors
  }
}

export function isProgressPhotoDeleted(id) {
  if (!id) return false;
  const idStr = String(id);
  return readDeletedProgressPhotoEntries().some((entry) => String(entry.id) === idStr);
}

function getDeletedProgressPhotoSet() {
  return new Set(readDeletedProgressPhotoEntries().map((entry) => String(entry.id)));
}

function markProgressPhotoDeleted(id, storagePaths = [], syncedRemote = false) {
  if (!id) return;
  const idStr = String(id);
  const existing = readDeletedProgressPhotoEntries();
  const prev = existing.find((e) => String(e.id) === idStr);
  const mergedPaths = Array.from(
    new Set([
      ...(Array.isArray(prev?.storagePaths) ? prev.storagePaths : []),
      ...(Array.isArray(storagePaths) ? storagePaths : []),
    ].filter(Boolean))
  );
  const next = [
    {
      id: idStr,
      storagePaths: mergedPaths,
      deletedAt: prev?.deletedAt || Date.now(),
      syncedRemote: Boolean(syncedRemote || prev?.syncedRemote),
    },
    ...existing.filter((e) => String(e.id) !== idStr),
  ];
  writeDeletedProgressPhotoEntries(next);
}

function markProgressPhotoRemoteSynced(id) {
  if (!id) return;
  const idStr = String(id);
  const existing = readDeletedProgressPhotoEntries();
  const next = existing.map((e) =>
    String(e.id) === idStr ? { ...e, syncedRemote: true, storagePaths: [] } : e
  );
  writeDeletedProgressPhotoEntries(next);
}

function isJwtExpiredSoon(jwt) {
  if (!jwt || isVaultTokenString(jwt) || String(jwt).split('.').length !== 3) return true;
  try {
    const payloadPart = String(jwt).split('.')[1];
    const decoded = JSON.parse(atob(payloadPart.replace(/-/g, '+').replace(/_/g, '/')));
    return Boolean(decoded?.exp && decoded.exp * 1000 <= Date.now() + 30000);
  } catch {
    return false;
  }
}

function isFreshSupabaseSession(sess) {
  if (!sess?.access_token || !sess?.user?.id) return false;
  const expMs = Number(sess.expires_at || 0) * 1000;
  if (expMs) return expMs - Date.now() > 30000;
  return !isJwtExpiredSoon(sess.access_token);
}

async function applyRecoveredServerSession(recoveredSession) {
  if (!recoveredSession?.access_token) return null;
  try {
    localStorage.setItem('washek_auth_token', recoveredSession.access_token);
    if (recoveredSession.refresh_token) {
      localStorage.setItem('washek_refresh_token', recoveredSession.refresh_token);
    }
  } catch {
    // ignore storage errors
  }
  try {
    const synced = await syncClientSessionSafely(recoveredSession);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('washek_session_recovered', { detail: { session: synced || recoveredSession } }));
    }
    return synced || recoveredSession;
  } catch {
    return recoveredSession;
  }
}

let inFlightEnsureSessionPromise = null;
let lastEnsuredSession = null;
let lastEnsuredAt = 0;
const ENSURE_SESSION_TTL_MS = 2500;

export function invalidateEnsureSessionCache() {
  lastEnsuredSession = null;
  lastEnsuredAt = 0;
}

async function ensureSupabaseSessionReady() {
  if (
    lastEnsuredSession?.access_token &&
    Date.now() - lastEnsuredAt < ENSURE_SESSION_TTL_MS &&
    !isJwtExpiredSoon(lastEnsuredSession.access_token)
  ) {
    return lastEnsuredSession;
  }

  if (inFlightEnsureSessionPromise) {
    return inFlightEnsureSessionPromise;
  }

  const run = (async () => {
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      if (isFreshSupabaseSession(sessionData?.session)) {
        lastEnsuredSession = sessionData.session;
        lastEnsuredAt = Date.now();
        return sessionData.session;
      }

      const nativeSession = readNativeSupabaseStorageSession();
      let parsedUser = null;
      try {
        parsedUser = JSON.parse(typeof localStorage !== 'undefined' ? localStorage.getItem('washek_user') || 'null' : 'null');
      } catch {
        parsedUser = null;
      }
      const refreshTok =
        sessionData?.session?.refresh_token ||
        nativeSession?.refresh_token ||
        (typeof localStorage !== 'undefined' ? localStorage.getItem('washek_refresh_token') || '' : '');
      const storedTok =
        typeof localStorage !== 'undefined' ? localStorage.getItem('washek_auth_token') || '' : '';

      if (storedTok && !isVaultTokenString(storedTok) && storedTok.split('.').length === 3 && !isJwtExpiredSoon(storedTok)) {
        const fallbackUser =
          nativeSession?.user?.id
            ? nativeSession.user
            : parsedUser?.id
              ? { id: ensureValidUuid(parsedUser.id), email: parsedUser.email || '' }
              : undefined;

        if (hasRecentSdkSyncFailure(storedTok)) {
          const fastFallback = {
            access_token: storedTok,
            refresh_token: refreshTok,
            _sdkNotSynced: true,
            ...(fallbackUser ? { user: fallbackUser } : {}),
          };
          lastEnsuredSession = fastFallback;
          lastEnsuredAt = Date.now();
          return fastFallback;
        }

        const synced = await syncClientSessionSafely({
          access_token: storedTok,
          refresh_token: refreshTok,
          ...(fallbackUser ? { user: fallbackUser } : {}),
        });
        if (synced?.access_token && (synced?._sdkNotSynced || isFreshSupabaseSession(synced))) {
          lastEnsuredSession = synced;
          lastEnsuredAt = Date.now();
          return synced;
        }
      }

      if (refreshTok) {
        const refreshed = await refreshSupabaseSessionLocked(refreshTok);
        if (isFreshSupabaseSession(refreshed)) {
          lastEnsuredSession = refreshed;
          lastEnsuredAt = Date.now();
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('washek_session_recovered'));
          }
          return refreshed;
        }
      }

      const srvTok =
        typeof localStorage !== 'undefined' ? localStorage.getItem('washek_srv_session') || '' : '';
      if (srvTok || (storedTok && !isVaultTokenString(storedTok) && storedTok.split('.').length === 3)) {
        try {
          const res = await fetch('/api/auth/refresh-supabase-session', {
            method: 'POST',
            credentials: 'include',
            headers: {
              'Content-Type': 'application/json',
              ...(storedTok ? { Authorization: `Bearer ${storedTok}` } : {}),
              ...(srvTok ? { 'x-washek-server-session': srvTok } : {}),
            },
            body: JSON.stringify({
              email: parsedUser?.email || undefined,
              userId: parsedUser?.id || undefined,
              ...(refreshTok ? { refreshToken: refreshTok } : {}),
            }),
          });
          const data = await res.json().catch(() => null);
          if (res.ok && data?.serverSessionToken) {
            try {
              localStorage.setItem('washek_srv_session', data.serverSessionToken);
            } catch {
              // ignore
            }
          }
          if (res.ok && data?.session?.access_token) {
            const synced = await applyRecoveredServerSession(data.session);
            const resultSession = synced?.access_token ? synced : data.session;
            lastEnsuredSession = resultSession;
            lastEnsuredAt = Date.now();
            return resultSession;
          }
        } catch {
          // ignore backend recovery note
        }
      }

      if (sessionData?.session?.user?.id && !isJwtExpiredSoon(sessionData.session.access_token)) {
        lastEnsuredSession = sessionData.session;
        lastEnsuredAt = Date.now();
        return sessionData.session;
      }
    } catch {
      // Non-blocking session hydration
    }
    return null;
  })().finally(() => {
    if (inFlightEnsureSessionPromise === run) {
      inFlightEnsureSessionPromise = null;
    }
  });

  inFlightEnsureSessionPromise = run;
  return run;
}

const SERVER_SYNC_TABLES = new Set([
  'progress_photos',
  'form_analyses',
  'saved_meals',
  'profiles',
  'workout_programs',
  'workout_logs',
  'nutrition_entries',
  'movement_baselines',
  'kael_messages',
  'weight_history',
]);

async function getAuthenticatedServerHeaders(extra = {}, preferredToken = '') {
  let token = '';
  let srvTok = '';
  let refreshTok = '';
  const nativeSession = readNativeSupabaseStorageSession();
  try {
    token = (typeof localStorage !== 'undefined' ? localStorage.getItem('washek_auth_token') : '') || '';
    srvTok = (typeof localStorage !== 'undefined' ? localStorage.getItem('washek_srv_session') : '') || '';
    refreshTok =
      nativeSession?.refresh_token ||
      (typeof localStorage !== 'undefined' ? localStorage.getItem('washek_refresh_token') : '') ||
      '';
  } catch {
    // ignore storage errors
  }

  if (preferredToken && !isVaultTokenString(preferredToken) && !isJwtExpiredSoon(preferredToken)) {
    token = preferredToken;
  } else if (nativeSession?.access_token && !isJwtExpiredSoon(nativeSession.access_token)) {
    token = nativeSession.access_token;
  } else if (!token || isVaultTokenString(token) || isJwtExpiredSoon(token)) {
    try {
      const { data } = await supabase.auth.getSession();
      if (data?.session?.access_token && !isJwtExpiredSoon(data.session.access_token)) {
        token = data.session.access_token;
      } else if (refreshTok && !isVaultTokenString(token)) {
        const refreshed = await refreshSupabaseSessionLocked(data?.session?.refresh_token || refreshTok);
        if (refreshed?.access_token) {
          token = refreshed.access_token;
        }
      }
    } catch {
      // ignore session check
    }
  }

  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(srvTok ? { 'x-washek-server-session': srvTok } : {}),
    ...extra,
  };
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    try {
      const reader = new FileReader();
      reader.onloadend = () => {
        if (typeof reader.result === 'string' && reader.result.startsWith('data:')) {
          resolve(reader.result);
        } else {
          reject(new Error('Could not read file as data URL.'));
        }
      };
      reader.onerror = () => reject(new Error('Failed to read upload file.'));
      reader.readAsDataURL(file);
    } catch (err) {
      reject(err);
    }
  });
}

async function callServerEntitySync(table, operation, { id, payload, limit, preferredToken } = {}) {
  if (!SERVER_SYNC_TABLES.has(table)) return null;
  try {
    let storedUserId = null;
    let refreshToken = '';
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem('washek_user') : null;
      const parsed = raw ? JSON.parse(raw) : null;
      storedUserId = parsed?.id || null;
      refreshToken = (typeof localStorage !== 'undefined' ? localStorage.getItem('washek_refresh_token') : '') || '';
    } catch {
      // ignore
    }
    const headers = await getAuthenticatedServerHeaders({}, preferredToken || '');
    const res = await fetch('/api/entity/sync', {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify({
        table,
        operation,
        id,
        payload,
        limit,
        userId: storedUserId,
        ...(refreshToken ? { refreshToken } : {}),
      }),
    });
    const json = await res.json().catch(() => null);
    if (json?.recoveredSession?.access_token) {
      await applyRecoveredServerSession(json.recoveredSession);
    }
    if (res.ok && json?.success) {
      return json;
    }
    if (json?.error || res.status >= 400) {
      return {
        success: false,
        status: res.status,
        code: json?.code || null,
        error: json?.error || `Server sync failed (${res.status})`,
      };
    }
  } catch (err) {
    console.debug(`[supabaseApi] /api/entity/sync fallback note (${table}.${operation}):`, err?.message || err);
    return {
      success: false,
      status: 0,
      code: 'NETWORK_ERROR',
      error: err?.message || 'Network error during cloud sync.',
    };
  }
  return null;
}

async function deleteProgressPhotoFromRemote(id, { user = null, validUserId = null, storagePaths = [] } = {}) {
  const idStr = String(id || '').trim();
  if (!idStr) return { deleted: true, storagePaths };

  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const isUuidId = uuidRegex.test(idStr);
  const extraPaths = new Set((Array.isArray(storagePaths) ? storagePaths : []).map(getStoragePath).filter(Boolean));

  let activeSession = null;
  if (!user?._isLocalVault) {
    activeSession = await ensureSupabaseSessionReady();
  }

  // Query Supabase DB before deleting the row so we never miss a remote photo_url that wasn't cached locally
  if (isUuidId && activeSession?.user?.id && !activeSession?._sdkNotSynced) {
    try {
      const { data: existingRow } = await supabase
        .from('progress_photos')
        .select('id, photo_url')
        .eq('id', idStr)
        .maybeSingle();
      const dbPath = getStoragePath(existingRow?.photo_url);
      if (dbPath) extraPaths.add(dbPath);
    } catch {
      // ignore pre-delete lookup failure
    }
  }

  const allPaths = Array.from(extraPaths);
  const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
  if (allPaths.length > 0 && isOnline && !user?._isLocalVault) {
    const deleteResults = await Promise.all(allPaths.map((p) => deleteFile(p).catch(() => false)));
    const anyFailed = deleteResults.some((ok) => !ok);
    if (anyFailed) {
      throw new Error('Could not remove photo file from private cloud storage. Please try again.');
    }
  } else if (allPaths.length > 0) {
    await Promise.all(allPaths.map((p) => deleteFile(p).catch(() => false)));
  }

  if (!isUuidId) {
    return { deleted: true, storagePaths: allPaths };
  }

  let remoteRowDeleted = false;
  if (!user?._isLocalVault && activeSession?.user?.id && !activeSession?._sdkNotSynced) {
    const queryUserId = activeSession.user.id || validUserId;
    try {
      let q = supabase.from('progress_photos').delete().eq('id', idStr);
      if (queryUserId) {
        q = q.eq('user_id', queryUserId);
      }
      const { data: deletedRows, error } = await q.select('id');
      if (!error && Array.isArray(deletedRows) && deletedRows.length > 0) {
        remoteRowDeleted = true;
      } else if (!error) {
        // Verify if the row still exists under RLS (e.g. legacy row with differing user_id format)
        const { data: remaining, error: checkErr } = await supabase
          .from('progress_photos')
          .select('id')
          .eq('id', idStr)
          .maybeSingle();
        if (!checkErr && !remaining) {
          remoteRowDeleted = true;
        } else if (!checkErr && remaining) {
          const { data: rlsDeleted, error: rlsErr } = await supabase
            .from('progress_photos')
            .delete()
            .eq('id', idStr)
            .select('id');
          if (!rlsErr && Array.isArray(rlsDeleted) && rlsDeleted.length > 0) {
            remoteRowDeleted = true;
          }
        }
      }
    } catch (err) {
      console.warn('[supabaseApi] Supabase delete note on progress_photos:', err?.message || err);
    }
  }

  if (!remoteRowDeleted) {
    const synced = await callServerEntitySync('progress_photos', 'delete', {
      id: idStr,
      payload: { storagePaths: allPaths },
      preferredToken: activeSession?.access_token || '',
    });
    if (synced?.success) {
      remoteRowDeleted = true;
    }
  }

  return { deleted: remoteRowDeleted, storagePaths: allPaths };
}

let flushDeletedPhotosInFlight = null;
async function flushPendingProgressPhotoDeletes(user = null, validUserId = null) {
  const pending = readDeletedProgressPhotoEntries().filter((e) => !e.syncedRemote);
  if (pending.length === 0) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  if (flushDeletedPhotosInFlight) return flushDeletedPhotosInFlight;

  flushDeletedPhotosInFlight = (async () => {
    for (const entry of pending.slice(0, 15)) {
      try {
        const res = await deleteProgressPhotoFromRemote(entry.id, {
          user,
          validUserId,
          storagePaths: entry.storagePaths || [],
        });
        if (res.deleted) {
          markProgressPhotoRemoteSynced(entry.id);
        }
      } catch {
        // retry on next sync
      }
    }
  })().finally(() => {
    flushDeletedPhotosInFlight = null;
  });

  return flushDeletedPhotosInFlight;
}

function entity(table) {
  return {
    async list(sort = '-created_at', limit = 100) {
      let validUserId = null;
      let user = null;
      try {
        user = await requireUser();
        validUserId = ensureValidUuid(user.id);
      } catch (_authErr) {
        // Guest or unauthenticated session
      }

      if (table === 'progress_photos') {
        await pruneLegacyLocalStoragePhotos();
        await flushPendingProgressPhotoDeletes(user, validUserId);
      }

      const deletedPhotoIds = table === 'progress_photos' ? getDeletedProgressPhotoSet() : null;
      const userEmailLower = user?.email ? String(user.email).toLowerCase().trim() : '';
      const matchesPhotoOwner = (rec) => {
        if (!rec) return false;
        if (!validUserId && !userEmailLower) return true;
        const recUuid = rec.user_id ? ensureValidUuid(rec.user_id) : null;
        if (validUserId && recUuid && recUuid === validUserId) return true;
        const recEmail = rec.created_by ? String(rec.created_by).toLowerCase().trim() : '';
        if (userEmailLower && recEmail && recEmail === userEmailLower) return true;
        return !recUuid && !recEmail;
      };

      const localRecords = getLocalEntityRecords(table, validUserId).filter(
        (item) => !deletedPhotoIds || !deletedPhotoIds.has(String(item?.id))
      );
      if (table === 'progress_photos') {
        const idbRecords = await getAllPhotoRecords();
        const existingMap = new Map(localRecords.map((r) => [r.id, r]));
        idbRecords.forEach((rec) => {
          if (rec?.id && !deletedPhotoIds?.has(String(rec.id)) && matchesPhotoOwner(rec)) {
            const prev = existingMap.get(rec.id) || {};
            existingMap.set(rec.id, { ...prev, ...rec });
          }
        });
        localRecords.length = 0;
        localRecords.push(...existingMap.values());
      }

      let remoteRecords = [];
      let directRemoteFetched = false;
      let activeSession = null;

      if (!user?._isLocalVault) {
        try {
          activeSession = await ensureSupabaseSessionReady();
          if (
            activeSession?.user?.id &&
            activeSession?.access_token &&
            !activeSession?._sdkNotSynced &&
            !isJwtExpiredSoon(activeSession.access_token)
          ) {
            const queryUserId = activeSession.user.id;
            const rawColumn = sort.replace(/^-/, '');
            const column = ORDER_ALIASES[rawColumn] || rawColumn;
            const ascending = !sort.startsWith('-');

            let q = supabase.from(table).select('*').eq('user_id', queryUserId);
            q = q.order(column, { ascending });
            if (Number.isFinite(limit)) q = q.limit(limit);

            const { data, error } = await q;
            if (!error && Array.isArray(data)) {
              remoteRecords = deletedPhotoIds
                ? data.filter((item) => item?.id && !deletedPhotoIds.has(String(item.id)))
                : data;
              directRemoteFetched = true;
              remoteRecords.forEach((item) => {
                const cleanItem = { ...item };
                delete cleanItem._pendingRemoteSync;
                delete cleanItem._remoteSyncError;
                delete cleanItem._remoteSyncCode;
                saveLocalEntityRecord(table, validUserId, cleanItem);
                if (queryUserId && queryUserId !== validUserId) {
                  saveLocalEntityRecord(table, queryUserId, cleanItem);
                }
              });
            }
          }
        } catch (_dbErr) {
          // Fallback to local and server sync
        }
      }

      if (!directRemoteFetched && SERVER_SYNC_TABLES.has(table)) {
        const synced = await callServerEntitySync(table, 'list', {
          limit,
          preferredToken: activeSession?.access_token || '',
        });
        if (synced?.success && Array.isArray(synced.data)) {
          remoteRecords = deletedPhotoIds
            ? synced.data.filter((item) => item?.id && !deletedPhotoIds.has(String(item.id)))
            : synced.data;
          remoteRecords.forEach((item) => {
            const cleanItem = { ...item };
            delete cleanItem._pendingRemoteSync;
            delete cleanItem._remoteSyncError;
            delete cleanItem._remoteSyncCode;
            saveLocalEntityRecord(table, validUserId, cleanItem);
          });
        }
      }

      let firestoreRecords = [];
      if (remoteRecords.length === 0) {
        firestoreRecords = (await fetchFromFirestore(table)).filter(
          (item) => !deletedPhotoIds || !deletedPhotoIds.has(String(item?.id))
        );
        firestoreRecords.forEach((item) => saveLocalEntityRecord(table, validUserId, item));
      }

      const map = new Map();
      const remoteIdSet = new Set();
      remoteRecords.forEach((item) => {
        if (item?.id) {
          remoteIdSet.add(item.id);
          const cleanItem = { ...item };
          delete cleanItem._pendingRemoteSync;
          delete cleanItem._remoteSyncError;
          delete cleanItem._remoteSyncCode;
          map.set(item.id, cleanItem);
        }
      });
      firestoreRecords.forEach((item) => {
        if (item?.id) map.set(item.id, { ...(map.get(item.id) || {}), ...item });
      });
      localRecords.forEach((item) => {
        if (item?.id) {
          const prev = map.get(item.id) || {};
          const mergedItem = {
            ...prev,
            ...item,
            photo_url:
              prev.photo_url && !String(prev.photo_url).startsWith('idb://')
                ? prev.photo_url
                : item.photo_url,
            resolved_photo_url: prev.resolved_photo_url || undefined,
            weight_lbs: item.weight_lbs !== undefined && item.weight_lbs !== null ? item.weight_lbs : prev.weight_lbs,
            label: item.label !== undefined ? item.label : prev.label,
            custom_label: item.custom_label !== undefined ? item.custom_label : prev.custom_label,
            tags: Array.isArray(item.tags) && item.tags.length > 0 ? item.tags : prev.tags,
          };
          if (remoteIdSet.has(item.id)) {
            delete mergedItem._pendingRemoteSync;
            delete mergedItem._remoteSyncError;
            delete mergedItem._remoteSyncCode;
          }
          map.set(item.id, mergedItem);
        }
      });

      const merged = Array.from(map.values()).filter(
        (item) => !deletedPhotoIds || !deletedPhotoIds.has(String(item?.id))
      );
      const rawColumn = sort.replace(/^-/, '');
      const column = ORDER_ALIASES[rawColumn] || rawColumn;
      const ascending = !sort.startsWith('-');
      merged.sort((a, b) => {
        const vA = a[column] || a.created_at || a.created_date || a.date || '';
        const vB = b[column] || b.created_at || b.created_date || b.date || '';
        if (vA < vB) return ascending ? -1 : 1;
        if (vA > vB) return ascending ? 1 : -1;
        return 0;
      });

      return merged.slice(0, limit);
    },

    async filter(filters = {}, sort = '-created_at', limit = 100) {
      let validUserId = null;
      let user = null;
      try {
        user = await requireUser();
        validUserId = ensureValidUuid(user.id);
      } catch (_authErr) {
        // Guest or unauthenticated session
      }

      if (table === 'progress_photos') {
        await pruneLegacyLocalStoragePhotos();
        await flushPendingProgressPhotoDeletes(user, validUserId);
      }

      const deletedPhotoIds = table === 'progress_photos' ? getDeletedProgressPhotoSet() : null;
      const userEmailLower = user?.email ? String(user.email).toLowerCase().trim() : '';
      const matchesPhotoOwner = (rec) => {
        if (!rec) return false;
        if (!validUserId && !userEmailLower) return true;
        const recUuid = rec.user_id ? ensureValidUuid(rec.user_id) : null;
        if (validUserId && recUuid && recUuid === validUserId) return true;
        const recEmail = rec.created_by ? String(rec.created_by).toLowerCase().trim() : '';
        if (userEmailLower && recEmail && recEmail === userEmailLower) return true;
        return !recUuid && !recEmail;
      };

      const allLocal = getLocalEntityRecords(table, validUserId).filter(
        (item) => !deletedPhotoIds || !deletedPhotoIds.has(String(item?.id))
      );
      if (table === 'progress_photos') {
        const idbRecords = await getAllPhotoRecords();
        const existingMap = new Map(allLocal.map((r) => [r.id, r]));
        idbRecords.forEach((rec) => {
          if (rec?.id && !deletedPhotoIds?.has(String(rec.id)) && matchesPhotoOwner(rec)) {
            const prev = existingMap.get(rec.id) || {};
            existingMap.set(rec.id, { ...prev, ...rec });
          }
        });
        allLocal.length = 0;
        allLocal.push(...existingMap.values());
      }

      const localFiltered = allLocal.filter((item) => {
        for (const [key, value] of Object.entries(filters || {})) {
          if (value === undefined || value === null) continue;
          if (key === 'created_by') {
            const itemCb = item.created_by ? String(item.created_by).toLowerCase().trim() : '';
            const valStr = String(value).toLowerCase().trim();
            if (itemCb && itemCb !== valStr && item.user_id !== validUserId) {
              return false;
            }
            continue;
          }
          if (key === 'date') {
            const itemDate = item.date || item.created_date || (typeof item.created_at === 'string' ? item.created_at.slice(0, 10) : null);
            if (itemDate !== value) return false;
            continue;
          }
          if (Array.isArray(value)) {
            if (!value.includes(item[key])) return false;
          } else if (item[key] !== value) {
            return false;
          }
        }
        return true;
      });

      let remoteRecords = [];
      let directRemoteFetched = false;
      let activeSession = null;
      if (!user?._isLocalVault) {
        try {
          activeSession = await ensureSupabaseSessionReady();
          if (
            activeSession?.user?.id &&
            activeSession?.access_token &&
            !activeSession?._sdkNotSynced &&
            !isJwtExpiredSoon(activeSession.access_token)
          ) {
            const queryUserId = activeSession.user.id;
            const rawColumn = sort.replace(/^-/, '');
            const column = ORDER_ALIASES[rawColumn] || rawColumn;
            const ascending = !sort.startsWith('-');

            let q = applyFilters(supabase.from(table).select('*'), filters, queryUserId).order(column, { ascending });
            if (Number.isFinite(limit)) q = q.limit(limit);

            const { data, error } = await q;
            if (!error && Array.isArray(data)) {
              remoteRecords = deletedPhotoIds
                ? data.filter((item) => item?.id && !deletedPhotoIds.has(String(item.id)))
                : data;
              directRemoteFetched = true;
              remoteRecords.forEach((item) => {
                const cleanItem = { ...item };
                delete cleanItem._pendingRemoteSync;
                delete cleanItem._remoteSyncError;
                delete cleanItem._remoteSyncCode;
                saveLocalEntityRecord(table, validUserId, cleanItem);
                if (queryUserId && queryUserId !== validUserId) {
                  saveLocalEntityRecord(table, queryUserId, cleanItem);
                }
              });
            }
          }
        } catch (_dbErr) {
          // Supabase error fallback
        }
      }

      if (!directRemoteFetched && SERVER_SYNC_TABLES.has(table)) {
        const synced = await callServerEntitySync(table, 'list', {
          limit,
          preferredToken: activeSession?.access_token || '',
        });
        if (synced?.success && Array.isArray(synced.data)) {
          remoteRecords = synced.data.filter((item) => {
            if (deletedPhotoIds?.has(String(item?.id))) return false;
            for (const [key, value] of Object.entries(filters || {})) {
              if (value === undefined || value === null || key === 'created_by') continue;
              if (key === 'date') {
                const itemDate = item.date || item.created_date || (typeof item.created_at === 'string' ? item.created_at.slice(0, 10) : null);
                if (itemDate !== value) return false;
                continue;
              }
              if (Array.isArray(value)) {
                if (!value.includes(item[key])) return false;
              } else if (item[key] !== value) {
                return false;
              }
            }
            return true;
          });
          remoteRecords.forEach((item) => {
            const cleanItem = { ...item };
            delete cleanItem._pendingRemoteSync;
            delete cleanItem._remoteSyncError;
            delete cleanItem._remoteSyncCode;
            saveLocalEntityRecord(table, validUserId, cleanItem);
          });
        }
      }

      let firestoreRecords = [];
      if (remoteRecords.length === 0) {
        firestoreRecords = (await fetchFromFirestore(table)).filter(
          (item) => !deletedPhotoIds || !deletedPhotoIds.has(String(item?.id))
        );
        if (filters && Object.keys(filters).length > 0) {
          firestoreRecords = firestoreRecords.filter((item) => {
            for (const [key, value] of Object.entries(filters)) {
              if (value === undefined || value === null) continue;
              if (key === 'created_by') continue;
              if (key === 'date') {
                const itemDate = item.date || item.created_date || (typeof item.created_at === 'string' ? item.created_at.slice(0, 10) : null);
                if (itemDate !== value) return false;
                continue;
              }
              if (Array.isArray(value)) {
                if (!value.includes(item[key])) return false;
              } else if (item[key] !== value) {
                return false;
              }
            }
            return true;
          });
        }
        firestoreRecords.forEach((item) => saveLocalEntityRecord(table, validUserId, item));
      }

      const map = new Map();
      const remoteIdSet = new Set();
      remoteRecords.forEach((item) => {
        if (item?.id) {
          remoteIdSet.add(item.id);
          const cleanItem = { ...item };
          delete cleanItem._pendingRemoteSync;
          delete cleanItem._remoteSyncError;
          delete cleanItem._remoteSyncCode;
          map.set(item.id, cleanItem);
        }
      });
      firestoreRecords.forEach((item) => {
        if (item?.id) {
          const existing = map.get(item.id);
          if (!existing || (item.updated_at && (!existing.updated_at || item.updated_at >= existing.updated_at))) {
            map.set(item.id, { ...(existing || {}), ...item });
          }
        }
      });
      localFiltered.forEach((item) => {
        if (item?.id) {
          const existing = map.get(item.id);
          if (!existing || !item.updated_at || !existing.updated_at || item.updated_at >= existing.updated_at) {
            const mergedItem = {
              ...(existing || {}),
              ...item,
              photo_url:
                existing?.photo_url && !String(existing.photo_url).startsWith('idb://')
                  ? existing.photo_url
                  : item.photo_url,
              resolved_photo_url: existing?.resolved_photo_url || undefined,
              weight_lbs: item.weight_lbs !== undefined && item.weight_lbs !== null ? item.weight_lbs : (existing?.weight_lbs ?? item.weight_lbs),
              label: item.label !== undefined ? item.label : (existing?.label ?? item.label),
              custom_label: item.custom_label !== undefined ? item.custom_label : (existing?.custom_label ?? item.custom_label),
              tags: Array.isArray(item.tags) && item.tags.length > 0 ? item.tags : (existing?.tags ?? item.tags),
            };
            if (remoteIdSet.has(item.id)) {
              delete mergedItem._pendingRemoteSync;
              delete mergedItem._remoteSyncError;
              delete mergedItem._remoteSyncCode;
            }
            map.set(item.id, mergedItem);
          }
        }
      });

      const merged = Array.from(map.values()).filter(
        (item) => !deletedPhotoIds || !deletedPhotoIds.has(String(item?.id))
      );
      const rawColumn = sort.replace(/^-/, '');
      const column = ORDER_ALIASES[rawColumn] || rawColumn;
      const ascending = !sort.startsWith('-');
      merged.sort((a, b) => {
        const vA = a[column] || a.created_at || a.created_date || a.date || '';
        const vB = b[column] || b.created_at || b.created_date || b.date || '';
        if (vA < vB) return ascending ? -1 : 1;
        if (vA > vB) return ascending ? 1 : -1;
        return 0;
      });

      return merged.slice(0, limit);
    },

    async create(payload = {}) {
      let validUserId = null;
      let user = null;
      try {
        user = await requireUser();
        validUserId = ensureValidUuid(user?.id);
      } catch (_authErr) {
        // Fallback
      }

      const generatedId =
        payload.id ||
        (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `${table.slice(0, 4)}_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`);
      const nowIso = new Date().toISOString();
      const todayDate = nowIso.slice(0, 10);

      const row = {
        ...payload,
        id: generatedId,
        user_id: validUserId || payload.user_id || '00000000-0000-4000-a000-000000000000',
        created_at: payload.created_at || nowIso,
        created_date: payload.created_date || payload.date || todayDate,
        date: payload.date || todayDate,
      };

      if (payload.created_by && typeof payload.created_by === 'string' && payload.created_by.trim()) {
        row.created_by = payload.created_by.trim();
      } else if (user?.email) {
        row.created_by = user.email;
      } else if (user?.id) {
        row.created_by = user.id;
      } else {
        row.created_by = 'athlete';
      }

      if (table === 'nutrition_entries') {
        row.calories = Number(payload.calories) || 0;
        row.protein_g = Number(payload.protein_g) || 0;
        row.carbs_g = Number(payload.carbs_g) || 0;
        row.fat_g = Number(payload.fat_g) || 0;
        row.meal_type = payload.meal_type || 'snack';
        row.food_name = payload.food_name || 'Food item';
      }

      if (table === 'saved_meals') {
        row.name = payload.name || payload.food_name || 'My Saved Meal';
        row.calories = Number(payload.calories) || 0;
        row.protein_g = Number(payload.protein_g) || 0;
        row.carbs_g = Number(payload.carbs_g) || 0;
        row.fat_g = Number(payload.fat_g) || 0;
        row.meal_type = payload.meal_type || 'snack';
        row.serving_size = payload.serving_size || '1 serving';
        row.items = Array.isArray(payload.items) ? payload.items : [];
      }

      // 1. Persist image bytes and metadata in IndexedDB for progress_photos
      if (table === 'progress_photos') {
        if (typeof row.photo_url === 'string' && row.photo_url.startsWith('data:')) {
          await storePhotoData(row.id, row.photo_url);
        } else if (typeof row.resolved_photo_url === 'string' && row.resolved_photo_url.startsWith('data:')) {
          await storePhotoData(row.id, row.resolved_photo_url);
        }
        await storePhotoRecord(row);
      }

      // 2. Immediately persist compact record in local storage cache
      saveLocalEntityRecord(table, validUserId, row);

      // 3. Persist to Firestore (await to ensure consistency)
      await syncToFirestore(table, row, 'set');

      // 4. Attempt Supabase insert with schema-safe columns and automatic unknown-column retry,
      //    with verified backend /api/entity/sync fallback if client session is unavailable or vault-bridged.
      let directInserted = false;
      let lastRemoteError = null;
      let activeSession = null;
      if (!user?._isLocalVault) {
        activeSession = await ensureSupabaseSessionReady();
      }
      const authUid = activeSession?.user?.id || validUserId;
      let candidatePayload = sanitizeForSupabase(table, {
        ...row,
        ...(authUid ? { user_id: authUid } : {}),
      });

      if (!user?._isLocalVault && activeSession?.user?.id && !activeSession?._sdkNotSynced) {
        try {
          for (let attempt = 0; attempt < 24; attempt++) {
            const { data, error } = await supabase
              .from(table)
              .insert(candidatePayload)
              .select()
              .single();
            if (!error && data) {
              directInserted = true;
              const merged = { ...row, ...data };
              delete merged._pendingRemoteSync;
              delete merged._remoteSyncError;
              delete merged._remoteSyncCode;
              if (table === 'progress_photos') {
                await storePhotoRecord(merged);
              }
              saveLocalEntityRecord(table, validUserId, merged);
              return merged;
            }
            if (error) {
              if (String(error.code || '') === '23505') {
                const { data: upData, error: upErr } = await supabase
                  .from(table)
                  .upsert(candidatePayload, { onConflict: 'id' })
                  .select()
                  .single();
                if (!upErr && upData) {
                  directInserted = true;
                  const merged = { ...row, ...upData };
                  delete merged._pendingRemoteSync;
                  delete merged._remoteSyncError;
                  delete merged._remoteSyncCode;
                  if (table === 'progress_photos') {
                    await storePhotoRecord(merged);
                  }
                  saveLocalEntityRecord(table, validUserId, merged);
                  return merged;
                }
                const upUnknownCol = upErr ? extractUnknownColumnName(upErr) : null;
                if (upUnknownCol && upUnknownCol in candidatePayload) {
                  delete candidatePayload[upUnknownCol];
                  continue;
                }
              }
              const unknownCol = extractUnknownColumnName(error);
              if (unknownCol && unknownCol in candidatePayload) {
                delete candidatePayload[unknownCol];
                continue;
              }
              lastRemoteError = error;
              console.warn(`[supabaseApi] Supabase insert note on ${table}:`, error.message);
              break;
            }
          }
        } catch (err) {
          lastRemoteError = err;
          console.warn(`[supabaseApi] Supabase insert network note on ${table}:`, err?.message || err);
        }
      }

      if (!directInserted && SERVER_SYNC_TABLES.has(table)) {
        const synced = await callServerEntitySync(table, 'insert', {
          payload: candidatePayload,
          preferredToken: activeSession?.access_token || '',
        });
        if (synced?.success && synced?.data) {
          const merged = { ...row, ...synced.data };
          delete merged._pendingRemoteSync;
          delete merged._remoteSyncError;
          delete merged._remoteSyncCode;
          if (table === 'progress_photos') {
            await storePhotoRecord(merged);
          }
          saveLocalEntityRecord(table, validUserId, merged);
          return merged;
        }
        if (synced && !synced.success) {
          lastRemoteError = {
            message: synced.error || lastRemoteError?.message || 'Cloud sync failed.',
            code: synced.code || (synced.status === 401 ? 'SUPABASE_SESSION_EXPIRED' : null),
          };
        }
      }

      // Persist explicit pending-sync marker locally so UI & background retry know this row has NOT reached Supabase
      const pendingRow = {
        ...row,
        _pendingRemoteSync: true,
        _remoteSyncError: lastRemoteError?.message || 'Cloud session unavailable.',
        _remoteSyncCode:
          lastRemoteError?.code ||
          (user?._isLocalVault ? 'SUPABASE_SESSION_EXPIRED' : 'REMOTE_INSERT_FAILED'),
      };
      if (table === 'progress_photos') {
        await storePhotoRecord(pendingRow);
      }
      saveLocalEntityRecord(table, validUserId, pendingRow);
      return pendingRow;
    },

    async update(id, payload = {}) {
      if (table === 'progress_photos' && isProgressPhotoDeleted(id)) {
        return null;
      }

      let validUserId = null;
      let user = null;
      try {
        user = await requireUser();
        validUserId = ensureValidUuid(user?.id);
      } catch (_authErr) {
        // Fallback
      }

      // Merge with existing record first so we keep all original fields (photo_url, created_at, created_by, etc.)
      const localRecords = getLocalEntityRecords(table, validUserId);
      let existing = localRecords.find((item) => item?.id === id);
      if (!existing && table === 'progress_photos') {
        const idbRecords = await getAllPhotoRecords();
        existing = idbRecords.find((item) => item?.id === id);
      }

      // Strip undefined values so they don't overwrite existing fields
      const cleanPayload = {};
      for (const [key, val] of Object.entries(payload || {})) {
        if (val !== undefined) {
          cleanPayload[key] = val;
        }
      }

      const row = {
        ...(existing || {}),
        ...cleanPayload,
        id,
        updated_at: new Date().toISOString(),
      };
      if (validUserId && !row.user_id) {
        row.user_id = validUserId;
      }
      if (!row.created_by) {
        row.created_by = user?.email || user?.id || 'athlete';
      }

      if (table === 'nutrition_entries') {
        if (cleanPayload.meal_type !== undefined && cleanPayload.meal_type) {
          row.meal_type = String(cleanPayload.meal_type).toLowerCase().trim();
        }
        if (cleanPayload.food_name !== undefined && cleanPayload.food_name) {
          row.food_name = cleanPayload.food_name;
        }
        if (cleanPayload.calories !== undefined) row.calories = Number(cleanPayload.calories) || 0;
        if (cleanPayload.protein_g !== undefined) row.protein_g = Number(cleanPayload.protein_g) || 0;
        if (cleanPayload.carbs_g !== undefined) row.carbs_g = Number(cleanPayload.carbs_g) || 0;
        if (cleanPayload.fat_g !== undefined) row.fat_g = Number(cleanPayload.fat_g) || 0;
      }

      if (table === 'saved_meals') {
        if (cleanPayload.name !== undefined && cleanPayload.name) row.name = cleanPayload.name;
        if (cleanPayload.meal_type !== undefined && cleanPayload.meal_type) row.meal_type = String(cleanPayload.meal_type).toLowerCase().trim();
        if (cleanPayload.serving_size !== undefined) row.serving_size = cleanPayload.serving_size;
        if (cleanPayload.calories !== undefined) row.calories = Number(cleanPayload.calories) || 0;
        if (cleanPayload.protein_g !== undefined) row.protein_g = Number(cleanPayload.protein_g) || 0;
        if (cleanPayload.carbs_g !== undefined) row.carbs_g = Number(cleanPayload.carbs_g) || 0;
        if (cleanPayload.fat_g !== undefined) row.fat_g = Number(cleanPayload.fat_g) || 0;
        if (Array.isArray(cleanPayload.items)) row.items = cleanPayload.items;
      }

      if (table === 'progress_photos') {
        if (isProgressPhotoDeleted(id)) return null;
        await storePhotoRecord(row);
      }

      // 1. Immediately update in local storage across all keys
      saveLocalEntityRecord(table, validUserId, row);

      // 2. Update in Firestore with merge (awaited so immediate invalidations read the fresh state)
      await syncToFirestore(table, row, 'set');

      // 3. Attempt Supabase update with schema-safe columns and verified backend fallback
      let directUpdated = false;
      let cleanForDb = sanitizeForSupabase(table, row);
      delete cleanForDb.id;
      delete cleanForDb.user_id;

      let activeSession = null;
      if (!user?._isLocalVault) {
        activeSession = await ensureSupabaseSessionReady();
      }

      if (!user?._isLocalVault && activeSession?.user?.id && !activeSession?._sdkNotSynced) {
        try {
          const queryUserId = activeSession.user.id || validUserId;
          for (let attempt = 0; attempt < 24; attempt++) {
            let q = supabase.from(table).update(cleanForDb).eq('id', id);
            if (queryUserId) {
              q = q.eq('user_id', queryUserId);
            }
            const { data, error } = await q.select().maybeSingle();
            if (!error && data) {
              directUpdated = true;
              const merged = { ...row, ...data };
              delete merged._pendingRemoteSync;
              delete merged._remoteSyncError;
              delete merged._remoteSyncCode;
              if (table === 'progress_photos') {
                if (isProgressPhotoDeleted(id)) return null;
                await storePhotoRecord(merged);
              }
              saveLocalEntityRecord(table, validUserId, merged);
              return merged;
            }
            if (!error && !data && table === 'progress_photos') {
              // Row didn't exist yet in Supabase (e.g. initial insert failed or offline) — upsert full row now
              const upsertPayload = sanitizeForSupabase(table, {
                ...row,
                id,
                user_id: queryUserId,
                photo_url: row.photo_url || `idb://${id}`,
              });
              const { data: upData, error: upErr } = await supabase
                .from('progress_photos')
                .upsert(upsertPayload, { onConflict: 'id' })
                .select()
                .maybeSingle();
              if (!upErr && upData) {
                directUpdated = true;
                const merged = { ...row, ...upData };
                delete merged._pendingRemoteSync;
                delete merged._remoteSyncError;
                delete merged._remoteSyncCode;
                if (isProgressPhotoDeleted(id)) return null;
                await storePhotoRecord(merged);
                saveLocalEntityRecord(table, validUserId, merged);
                return merged;
              }
            }
            if (error) {
              const unknownCol = extractUnknownColumnName(error);
              if (unknownCol && unknownCol in cleanForDb) {
                delete cleanForDb[unknownCol];
                continue;
              }
              console.warn(`[supabaseApi] Supabase update note on ${table}:`, error.message);
              break;
            }
            break;
          }
        } catch (err) {
          console.warn(`[supabaseApi] Supabase update note on ${table}:`, err?.message || err);
        }
      }

      if (!directUpdated && SERVER_SYNC_TABLES.has(table)) {
        if (table === 'progress_photos' && isProgressPhotoDeleted(id)) return null;
        const synced = await callServerEntitySync(table, 'update', {
          id,
          payload: cleanForDb,
          preferredToken: activeSession?.access_token || '',
        });
        if (synced?.success && synced?.data) {
          const merged = { ...row, ...synced.data };
          delete merged._pendingRemoteSync;
          delete merged._remoteSyncError;
          delete merged._remoteSyncCode;
          if (table === 'progress_photos') {
            if (isProgressPhotoDeleted(id)) return null;
            await storePhotoRecord(merged);
          }
          saveLocalEntityRecord(table, validUserId, merged);
          return merged;
        }
        if (synced && !synced.success) {
          const pendingRow = {
            ...row,
            _pendingRemoteSync: true,
            _remoteSyncError: synced.error || 'Cloud sync failed.',
            _remoteSyncCode: synced.code || 'REMOTE_UPDATE_FAILED',
          };
          saveLocalEntityRecord(table, validUserId, pendingRow);
          return pendingRow;
        }
      }

      return row;
    },

    async delete(id, options = {}) {
      let validUserId = null;
      let user = null;
      try {
        user = await requireUser();
        validUserId = ensureValidUuid(user?.id);
      } catch (_authErr) {
        // Fallback
      }

      const idStr = String(id || '').trim();
      if (!idStr) return true;

      // 0. Collect any media storage paths from passed record, localStorage, and IndexedDB BEFORE removing local caches
      const candidateStoragePaths = new Set();
      const addPathCandidate = (val) => {
        const clean = getStoragePath(val);
        if (clean) candidateStoragePaths.add(clean);
      };

      if (table === 'progress_photos' || table === 'form_analyses') {
        try {
          const supplied = options?.record;
          if (supplied && typeof supplied === 'object') {
            addPathCandidate(supplied.storage_path);
            addPathCandidate(supplied.path);
            addPathCandidate(supplied.photo_url);
            addPathCandidate(supplied.video_url);
            addPathCandidate(supplied.resolved_photo_url);
          }

          const localList = getLocalEntityRecords(table, validUserId);
          const match = localList.find((item) => item && String(item.id) === idStr) || null;
          if (match) {
            addPathCandidate(match.storage_path);
            addPathCandidate(match.path);
            addPathCandidate(match.photo_url);
            addPathCandidate(match.video_url);
            addPathCandidate(match.resolved_photo_url);
          }

          if (table === 'progress_photos') {
            const idbRecords = await getAllPhotoRecords();
            const idbMatch = idbRecords.find((item) => item && String(item.id) === idStr) || null;
            if (idbMatch) {
              addPathCandidate(idbMatch.storage_path);
              addPathCandidate(idbMatch.path);
              addPathCandidate(idbMatch.photo_url);
              addPathCandidate(idbMatch.resolved_photo_url);
            }
          }
        } catch {
          // Non-blocking pre-lookup
        }
      }

      const initialPaths = Array.from(candidateStoragePaths);

      // 1. Delete from remote storage + DB FIRST while preserving tombstone state safely
      if (table === 'progress_photos') {
        const result = await deleteProgressPhotoFromRemote(idStr, {
          user,
          validUserId,
          storagePaths: initialPaths,
        });
        markProgressPhotoDeleted(idStr, initialPaths, Boolean(result.deleted));
        removeLocalEntityRecord(table, validUserId, idStr);
        await deletePhotoData(idStr);
        await syncToFirestore(table, { id: idStr }, 'delete');
        return true;
      }

      // Remove from local caches & Firestore for other tables
      removeLocalEntityRecord(table, validUserId, idStr);
      await syncToFirestore(table, { id: idStr }, 'delete');

      // 4. Delete media files + row for other tables (verify deleted count with .select('id'))
      const otherPaths = Array.from(candidateStoragePaths);
      if (otherPaths.length > 0) {
        await Promise.all(otherPaths.map((p) => deleteFile(p).catch(() => false)));
      }

      let directDeleted = false;
      const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      if (!uuidRegex.test(idStr)) {
        return true;
      }

      let activeSession = null;
      if (!user?._isLocalVault) {
        try {
          activeSession = await ensureSupabaseSessionReady();
          const queryUserId = activeSession?.user?.id || validUserId;
          if (activeSession?.user?.id && !activeSession?._sdkNotSynced) {
            let q = supabase.from(table).delete().eq('id', idStr);
            if (queryUserId) {
              q = q.eq('user_id', queryUserId);
            }
            const { data: deletedRows, error } = await q.select('id');
            if (!error && Array.isArray(deletedRows) && deletedRows.length > 0) {
              directDeleted = true;
            } else if (!error) {
              const { data: remaining, error: checkErr } = await supabase
                .from(table)
                .select('id')
                .eq('id', idStr)
                .maybeSingle();
              if (!checkErr && !remaining) {
                directDeleted = true;
              }
            }
          }
        } catch (err) {
          console.warn(`[supabaseApi] Supabase delete note on ${table}:`, err?.message || err);
        }
      }

      if (!directDeleted && SERVER_SYNC_TABLES.has(table)) {
        await callServerEntitySync(table, 'delete', {
          id: idStr,
          payload: { storagePaths: otherPaths },
          preferredToken: activeSession?.access_token || '',
        });
      }

      return true;
    },
  };
}


/*
 * ------------------------------------------------------------
 * STORAGE helpers
 * ------------------------------------------------------------
 */

function getStoragePath(value) {
  if (!value) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  if (raw.startsWith('data:') || raw.startsWith('blob:') || raw.startsWith('idb://')) return null;

  if (!raw.startsWith('http://') && !raw.startsWith('https://')) {
    // Already a storage path
    return raw.replace(/^\/+/, '');
  }

  try {
    const url = new URL(raw);
    const marker = '/storage/v1/object/';
    const markerIndex = url.pathname.indexOf(marker);
    if (markerIndex === -1) return null;
    const afterMarker = url.pathname.slice(markerIndex + marker.length);
    const parts = afterMarker.split('/').filter(Boolean);
    if (parts.length < 2) return null;
    const accessType = parts.shift(); // 'public' | 'sign' | 'authenticated'
    if (accessType !== 'public' && accessType !== 'sign' && accessType !== 'authenticated') return null;
    const bucket = parts.shift();
    // Allow any storage bucket (user-media, media, etc.)
    const cleanPath = decodeURIComponent(parts.join('/'));
    return cleanPath || null;
  } catch {
    return null;
  }
}

async function validateOwnStoragePath(value) {
  const path = getStoragePath(value);
  if (!path) throw new Error('A valid media storage path is required.');

  try {
    const user = await requireUser();
    return { path, user };
  } catch (_userErr) {
    // Allow guest or session resolution
    return { path, user: null };
  }
}

async function createSignedUrl(value, expiresIn = 60) {
  const { path } = await validateOwnStoragePath(value);
  if (!path) throw new Error('A valid media storage path is required.');

  const bucketsToTry = Array.from(
    new Set([MEDIA_BUCKET, 'user-media', 'washek-media', 'media', 'avatars'].filter(Boolean))
  );
  let lastErr = null;

  try {
    const activeSession = await ensureSupabaseSessionReady();
    if (
      activeSession?.user?.id &&
      activeSession?.access_token &&
      !activeSession._sdkNotSynced &&
      !isJwtExpiredSoon(activeSession.access_token)
    ) {
      for (const bucket of bucketsToTry) {
        try {
          let clean = path;
          if (clean.startsWith(`${bucket}/`)) {
            clean = clean.slice(bucket.length + 1);
          }
          const { data, error } = await supabase.storage.from(bucket).createSignedUrl(clean, expiresIn);
          if (!error && data?.signedUrl) {
            return data.signedUrl;
          }
          if (error) lastErr = error;
        } catch (err) {
          lastErr = err;
        }
      }
    }
  } catch {
    // ignore client session check and try backend signer below
  }

  // Fallback: verified server route handles vault sessions, refresh tokens, and signing
  try {
    const headers = await getAuthenticatedServerHeaders();
    const refreshTok =
      typeof localStorage !== 'undefined' ? localStorage.getItem('washek_refresh_token') || '' : '';
    const res = await fetch('/api/storage/signed-url', {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify({
        path,
        expiresIn,
        ...(refreshTok ? { refreshToken: refreshTok } : {}),
      }),
    });
    const json = await res.json().catch(() => null);
    if (json?.recoveredSession?.access_token) {
      await applyRecoveredServerSession(json.recoveredSession);
    }
    if (res.ok && json?.signedUrl) {
      return json.signedUrl;
    }
  } catch (srvErr) {
    lastErr = srvErr;
  }

  // Do NOT fabricate broken /object/public/ URLs for the private user-media bucket
  if (lastErr) throw errorFrom(lastErr, 'Unable to create a secure media URL.');
  throw new Error('Unable to create a secure media URL.');
}

async function createSignedUrls(values = [], expiresIn = 60) {
  if (!Array.isArray(values) || values.length === 0) return [];
  const cleanPaths = values.map(getStoragePath);
  const uniquePaths = Array.from(new Set(cleanPaths.filter(Boolean)));
  if (uniquePaths.length === 0) return values.map(() => null);

  let urlMap = {};
  try {
    const activeSession = await ensureSupabaseSessionReady().catch(() => null);
    const headers = await getAuthenticatedServerHeaders({}, activeSession?.access_token || '');
    const refreshTok =
      activeSession?.refresh_token ||
      (typeof localStorage !== 'undefined' ? localStorage.getItem('washek_refresh_token') || '' : '');
    const res = await fetch('/api/storage/signed-urls', {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify({
        paths: uniquePaths.slice(0, 150),
        expiresIn,
        ...(refreshTok ? { refreshToken: refreshTok } : {}),
      }),
    });
    const json = await res.json().catch(() => null);
    if (json?.recoveredSession?.access_token) {
      await applyRecoveredServerSession(json.recoveredSession);
    }
    if (res.ok && json?.urls && typeof json.urls === 'object') {
      urlMap = json.urls;
    }
  } catch {
    // Fall back cleanly if batch endpoint is temporarily unreachable
  }

  const missingPaths = uniquePaths.filter((p) => !urlMap[p]);
  if (missingPaths.length > 0 && missingPaths.length <= 12) {
    await Promise.all(
      missingPaths.map(async (p) => {
        try {
          const url = await createSignedUrl(p, expiresIn);
          if (url) urlMap[p] = url;
        } catch {
          // ignore single path error
        }
      })
    );
  }

  return cleanPaths.map((p) => (p ? urlMap[p] || null : null));
}

async function resolveMediaUrl(value, expiresIn = 60) {
  if (!value) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  if (raw.startsWith('data:') || raw.startsWith('blob:')) return raw;
  if (raw.startsWith('idb://')) {
    const idbId = raw.slice('idb://'.length).trim();
    return idbId ? await getPhotoData(idbId) : null;
  }

  const path = getStoragePath(raw);
  if (!path) {
    if (raw.startsWith('http://') || raw.startsWith('https://')) return raw;
    return null;
  }

  try {
    return await createSignedUrl(path, expiresIn);
  } catch (err) {
    console.debug('[Storage] Signed URL fallback for path:', path, err?.message || err);
    return null;
  }
}

async function uploadFile(input, folder = 'uploads') {
  const file = input?.file || input;
  const actualFolder = input?.folder || folder;
  if (!file) throw new Error('No file was provided.');

  const user = await requireUser();
  const activeSession = user?._isLocalVault ? null : await ensureSupabaseSessionReady();
  const ownerId = activeSession?.user?.id || ensureValidUuid(user?.id) || user?.id || 'athlete';
  const safeName = String(file.name || 'upload').replace(/[^a-zA-Z0-9._-]/g, '_');
  const path = `${ownerId}/${actualFolder}/${crypto.randomUUID()}-${safeName}`;

  const bucketsToTry = Array.from(
    new Set([MEDIA_BUCKET, 'user-media', 'washek-media', 'media'].filter(Boolean))
  );

  let uploadErr = null;
  let uploadedBucket = null;

  // 1. Direct browser upload only when an active, non-expired Supabase auth session is synchronized in SDK
  const directSessionExpMs = Number(activeSession?.expires_at || 0) * 1000;
  const isDirectSessionFresh = Boolean(
    !user?._isLocalVault &&
      !activeSession?._sdkNotSynced &&
      activeSession?.user?.id &&
      activeSession?.access_token &&
      (!directSessionExpMs || directSessionExpMs - Date.now() > 15000)
  );

  if (isDirectSessionFresh) {
    for (const bucket of bucketsToTry) {
      try {
        const { error } = await supabase.storage.from(bucket).upload(path, file, {
          upsert: false,
          contentType: file.type || 'application/octet-stream',
        });
        if (!error) {
          uploadedBucket = bucket;
          uploadErr = null;
          break;
        }
        uploadErr = error;
      } catch (err) {
        uploadErr = err;
      }
    }
  }

  // 2. Reliable backend proxy upload (handles refresh tokens, expired JWTs, RLS, and returns any recovered session)
  if (!uploadedBucket) {
    try {
      const fileDataUrl = await fileToDataUrl(file);
      const headers = await getAuthenticatedServerHeaders({}, activeSession?.access_token || '');
      const refreshTok =
        activeSession?.refresh_token ||
        (typeof localStorage !== 'undefined' ? localStorage.getItem('washek_refresh_token') || '' : '');
      const res = await fetch('/api/storage/upload', {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({
          fileDataUrl,
          fileName: safeName,
          contentType: file.type || 'application/octet-stream',
          folder: actualFolder,
          userId: user?.id || ownerId,
          ...(refreshTok ? { refreshToken: refreshTok } : {}),
        }),
      });
      const json = await res.json().catch(() => null);
      if (json?.recoveredSession?.access_token) {
        await applyRecoveredServerSession(json.recoveredSession);
      }
      if (res.ok && json?.success && json?.path) {
        return {
          file_url: json.file_url || null,
          path: json.path,
          bucket: json.bucket || MEDIA_BUCKET,
        };
      }
      if (json?.error || res.status >= 400) {
        const err = new Error(json?.error || `Storage upload failed (${res.status})`);
        err.status = res.status;
        if (json?.code) err.code = json.code;
        uploadErr = err;
      }
    } catch (srvErr) {
      uploadErr = uploadErr || srvErr;
    }
  }

  if (uploadErr || !uploadedBucket) {
    const finalErr = errorFrom(uploadErr, 'File upload failed.');
    if (uploadErr?.status) finalErr.status = uploadErr.status;
    if (uploadErr?.code) finalErr.code = uploadErr.code;
    throw finalErr;
  }

  let fileUrl = null;
  try {
    const { data, error: signErr } = await supabase.storage.from(uploadedBucket).createSignedUrl(path, 60);
    if (!signErr && data?.signedUrl) {
      fileUrl = data.signedUrl;
    } else {
      fileUrl = await createSignedUrl(path, 60);
    }
  } catch {
    // ignore signing failures
  }

  return { file_url: fileUrl, path, bucket: uploadedBucket };
}

async function deleteFile(value) {
  const path = getStoragePath(value);
  if (!path) return false;

  const bucketsToTry = Array.from(
    new Set([MEDIA_BUCKET, 'user-media', 'washek-media', 'media', 'avatars'].filter(Boolean))
  );

  let removedDirectly = false;
  try {
    const activeSession = await ensureSupabaseSessionReady();
    if (activeSession?.user?.id && !activeSession?._sdkNotSynced) {
      for (const bucket of bucketsToTry) {
        try {
          let clean = path;
          if (clean.startsWith(`${bucket}/`)) {
            clean = clean.slice(bucket.length + 1);
          }
          const { data, error } = await supabase.storage.from(bucket).remove([clean]);
          if (!error && Array.isArray(data) && data.length > 0) {
            removedDirectly = true;
          }
        } catch {
          // try next bucket
        }
      }
    }
  } catch {
    // fall through to server delete
  }

  if (removedDirectly) return true;

  try {
    const nativeRefresh = readNativeSupabaseStorageSession()?.refresh_token || '';
    const headers = await getAuthenticatedServerHeaders();
    const refreshTok =
      nativeRefresh ||
      (typeof localStorage !== 'undefined' ? localStorage.getItem('washek_refresh_token') || '' : '');
    const res = await fetch('/api/storage/delete', {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify({
        path,
        ...(refreshTok ? { refreshToken: refreshTok } : {}),
      }),
    });
    const json = await res.json().catch(() => null);
    if (json?.recoveredSession?.access_token) {
      await applyRecoveredServerSession(json.recoveredSession);
    }
    if (res.ok && json?.success) return true;
  } catch {
    // ignore server delete error
  }

  return false;
}

const EPHEMERAL_STORAGE_FOLDERS = {
  form_analysis: ['form-analysis', 'form_analyses', 'form-lab', 'formlab'],
  food_scan: ['food-scan', 'food-scans', 'food-barcode', 'nutrition-scans'],
};

function isProgressPhotoPath(p) {
  const lower = String(p || '').toLowerCase();
  return (
    lower.includes('/progress-photos/') ||
    lower.includes('/progress_photos/') ||
    lower.startsWith('progress-photos/') ||
    lower.startsWith('progress_photos/')
  );
}

async function removeStorageFolderRecursive(bucket, prefix, { keepPath = null, depth = 0, maxDepth = 4 } = {}) {
  if (!bucket || !prefix || depth > maxDepth || isProgressPhotoPath(prefix)) return false;
  const stripBucketPrefix = (p) => (p && p.startsWith(`${bucket}/`) ? p.slice(bucket.length + 1) : p);
  const keepTarget = keepPath ? stripBucketPrefix(keepPath) : null;
  let sweptAny = false;
  let offset = 0;
  const pageSize = 200;
  const subFolders = [];
  const victims = [];

  while (true) {
    try {
      const { data: items, error } = await supabase.storage.from(bucket).list(prefix, { limit: pageSize, offset });
      if (error || !Array.isArray(items) || items.length === 0) break;
      for (const item of items) {
        const name = String(item?.name || '').trim();
        if (!name || name === '.' || name === '..' || name.includes('/')) continue;
        const full = `${prefix}/${name}`;
        if (isProgressPhotoPath(full)) continue;
        if (!item?.id) {
          subFolders.push(full);
        } else if (!keepTarget || full !== keepTarget) {
          victims.push(full);
        }
      }
      if (items.length < pageSize) break;
      offset += pageSize;
    } catch {
      break;
    }
  }

  for (let i = 0; i < victims.length; i += 100) {
    try {
      const { error: remErr } = await supabase.storage.from(bucket).remove(victims.slice(i, i + 100));
      if (!remErr) sweptAny = true;
    } catch {
      // ignore missing bucket/file
    }
  }

  for (const sub of subFolders) {
    const subSwept = await removeStorageFolderRecursive(bucket, sub, {
      keepPath,
      depth: depth + 1,
      maxDepth,
    });
    if (subSwept) sweptAny = true;
  }

  return sweptAny;
}

async function cleanupOldAvatars({ keepPath = null, previousPath = null, previousPaths = [] } = {}) {
  const cleanKeep = keepPath ? getStoragePath(keepPath) : null;
  const allPrevPaths = Array.from(
    new Set(
      [previousPath, ...(Array.isArray(previousPaths) ? previousPaths : [])]
        .map((p) => (p ? getStoragePath(p) : null))
        .filter((p) => Boolean(p) && p !== cleanKeep && !isProgressPhotoPath(p))
    )
  );

  for (const cleanPrev of allPrevPaths) {
    await deleteFile(cleanPrev).catch(() => false);
  }

  const mediaBuckets = Array.from(
    new Set([MEDIA_BUCKET, 'user-media', 'washek-media', 'media'].filter(Boolean))
  );

  let sweptDirectly = false;
  try {
    const activeSession = await ensureSupabaseSessionReady();
    const uid = activeSession?.user?.id;
    if (uid && !activeSession?._sdkNotSynced) {
      for (const bucket of mediaBuckets) {
        const res = await removeStorageFolderRecursive(bucket, `${uid}/avatars`, { keepPath: cleanKeep });
        if (res) sweptDirectly = true;
      }
      const rootAvatarRes = await removeStorageFolderRecursive('avatars', uid, { keepPath: cleanKeep });
      if (rootAvatarRes) sweptDirectly = true;
      const nestedAvatarRes = await removeStorageFolderRecursive('avatars', `${uid}/avatars`, { keepPath: cleanKeep });
      if (nestedAvatarRes) sweptDirectly = true;
    }
  } catch {
    // fall through to backend cleanup endpoint
  }

  try {
    const nativeRefresh = readNativeSupabaseStorageSession()?.refresh_token || '';
    const headers = await getAuthenticatedServerHeaders();
    const refreshTok =
      nativeRefresh ||
      (typeof localStorage !== 'undefined' ? localStorage.getItem('washek_refresh_token') || '' : '');
    const res = await fetch('/api/storage/cleanup-avatars', {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify({
        keepPath: cleanKeep || null,
        previousPath: allPrevPaths[0] || null,
        previousPaths: allPrevPaths,
        ...(refreshTok ? { refreshToken: refreshTok } : {}),
      }),
    });
    const json = await res.json().catch(() => null);
    if (json?.recoveredSession?.access_token) {
      await applyRecoveredServerSession(json.recoveredSession);
    }
    if (res.ok && json?.success) return true;
  } catch {
    // non-fatal if offline or SDK sweep already succeeded
  }

  return sweptDirectly;
}

async function cleanupEphemeral(type, { paths = [], keepalive = false } = {}) {
  const cleanType = String(type || '').trim().toLowerCase();
  const folders = EPHEMERAL_STORAGE_FOLDERS[cleanType];
  if (!folders) return false;

  const cleanPaths = Array.from(
    new Set(
      (Array.isArray(paths) ? paths : [paths])
        .map((p) => (p ? getStoragePath(p) : null))
        .filter((p) => {
          if (!p || isProgressPhotoPath(p)) return false;
          const lower = p.toLowerCase();
          if (lower.includes('/avatars/')) return false;
          return folders.some((f) => lower.includes(`/${f}/`));
        })
    )
  );

  // For Form Analysis, clear any cached local form_analyses records right away
  if (cleanType === 'form_analysis') {
    try {
      const uid =
        readNativeSupabaseStorageSession()?.user?.id ||
        (() => {
          try {
            return JSON.parse(localStorage.getItem('washek_user') || 'null')?.id || '';
          } catch {
            return '';
          }
        })();
      const validId = uid ? ensureValidUuid(uid) : '';
      if (validId) {
        localStorage.removeItem(getEntityStorageKey('form_analyses', validId));
      }
      if (uid && uid !== validId) {
        localStorage.removeItem(getEntityStorageKey('form_analyses', uid));
      }
    } catch {
      // ignore local cache cleanup error
    }
  }

  // On page leave/unmount (keepalive), fire the server request immediately so it finishes before teardown
  const sendServerCleanup = async (activeToken = '', activeRefresh = '') => {
    const nativeSession = readNativeSupabaseStorageSession();
    const token = activeToken || nativeSession?.access_token || '';
    const refreshTok =
      activeRefresh ||
      nativeSession?.refresh_token ||
      (typeof localStorage !== 'undefined' ? localStorage.getItem('washek_refresh_token') || '' : '');

    const headers = keepalive
      ? {
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        }
      : await getAuthenticatedServerHeaders({}, token);

    const res = await fetch('/api/storage/cleanup-ephemeral', {
      method: 'POST',
      credentials: 'include',
      keepalive: Boolean(keepalive),
      headers,
      body: JSON.stringify({
        type: cleanType,
        paths: cleanPaths,
        ...(refreshTok ? { refreshToken: refreshTok } : {}),
      }),
    });

    if (keepalive) return res.ok;
    const json = await res.json().catch(() => null);
    if (json?.recoveredSession?.access_token) {
      await applyRecoveredServerSession(json.recoveredSession);
    }
    return Boolean(res.ok && json?.success);
  };

  if (keepalive) {
    try {
      return await sendServerCleanup();
    } catch {
      return false;
    }
  }

  let sweptDirectly = false;
  let activeSession = null;
  try {
    activeSession = await ensureSupabaseSessionReady();
    const uid = activeSession?.user?.id;
    if (uid && !activeSession?._sdkNotSynced) {
      const mediaBuckets = Array.from(
        new Set([MEDIA_BUCKET, 'user-media', 'washek-media', 'media'].filter(Boolean))
      );
      for (const bucket of mediaBuckets) {
        for (const folder of folders) {
          const ok = await removeStorageFolderRecursive(bucket, `${uid}/${folder}`);
          if (ok) sweptDirectly = true;
        }
      }
      if (cleanType === 'form_analysis') {
        try {
          await supabase.from('form_analyses').delete().eq('user_id', uid);
          sweptDirectly = true;
        } catch {
          // ignore if table absent or RLS blocks direct delete
        }
      }
    }
  } catch {
    // fall through to backend cleanup
  }

  try {
    const serverOk = await sendServerCleanup(
      activeSession?.access_token || '',
      activeSession?.refresh_token || ''
    );
    if (serverOk) return true;
  } catch {
    // non-fatal if offline
  }

  return sweptDirectly;
}

async function purgeUserFiles(extraPrefixes = []) {
  const bucketsToTry = Array.from(
    new Set([MEDIA_BUCKET, 'user-media', 'washek-media', 'media', 'avatars'].filter(Boolean))
  );

  const prefixSet = new Set(
    (Array.isArray(extraPrefixes) ? extraPrefixes : [])
      .map((p) => String(p || '').trim().replace(/^\/+|\/+$/g, ''))
      .filter(Boolean)
  );

  let activeUid = '';
  try {
    const activeSession = await ensureSupabaseSessionReady();
    if (activeSession?.user?.id) {
      activeUid = String(activeSession.user.id).trim();
      prefixSet.add(activeUid);
    }
  } catch {
    // ignore session check
  }

  try {
    const user = await requireUser().catch(() => null);
    if (user?.id) {
      prefixSet.add(String(user.id).trim());
      prefixSet.add(ensureValidUuid(user.id));
    }
    if (user?.uid) prefixSet.add(String(user.uid).trim());
  } catch {
    // ignore
  }

  const explicitPaths = new Set();
  if (activeUid) {
    const collectTablePaths = async (table, col) => {
      try {
        const { data } = await supabase.from(table).select(col).eq(table === 'profiles' ? 'id' : 'user_id', activeUid);
        if (Array.isArray(data)) {
          for (const row of data) {
            const p = getStoragePath(row?.[col]);
            if (p) explicitPaths.add(p);
          }
        }
      } catch {
        // ignore missing table/column
      }
    };
    await Promise.all([
      collectTablePaths('progress_photos', 'photo_url'),
      collectTablePaths('form_analyses', 'video_url'),
      collectTablePaths('profiles', 'avatar_url'),
    ]);
  }

  for (const bucket of bucketsToTry) {
    const pathsToRemove = new Set();
    for (const rawPath of explicitPaths) {
      let clean = rawPath;
      if (clean.startsWith(`${bucket}/`)) clean = clean.slice(bucket.length + 1);
      if (clean) pathsToRemove.add(clean);
    }

    const collectUnderPrefix = async (prefix, depth = 0) => {
      if (!prefix || depth > 5) return;
      let offset = 0;
      const pageSize = 100;
      while (true) {
        try {
          const { data: items, error } = await supabase.storage
            .from(bucket)
            .list(prefix, { limit: pageSize, offset });
          if (error || !Array.isArray(items) || items.length === 0) break;
          for (const item of items) {
            if (!item?.name) continue;
            const fullPath = `${prefix}/${item.name}`;
            if (!item.id) {
              await collectUnderPrefix(fullPath, depth + 1);
            } else {
              pathsToRemove.add(fullPath);
            }
          }
          if (items.length < pageSize) break;
          offset += pageSize;
        } catch {
          break;
        }
      }
    };

    for (const prefix of prefixSet) {
      await collectUnderPrefix(prefix);
    }

    const batchList = Array.from(pathsToRemove);
    for (let i = 0; i < batchList.length; i += 100) {
      try {
        await supabase.storage.from(bucket).remove(batchList.slice(i, i + 100));
      } catch {
        // best-effort batch delete
      }
    }
  }

  return true;
}

/*
 * ------------------------------------------------------------
 * AI
 *
 * invokeAI returns structured result on success OR object { __ai_error: true, ... } on failure.
 * This avoids throwing on transient Edge/502/504 errors so callers can reliably fallback.
 * ------------------------------------------------------------
 */

async function resolveFastAiSession({ plan = 'free', user_id = null, email = null, forceRefresh = false } = {}) {
  let currentUserId = user_id || lastMeResult?.id || null;
  let currentUserEmail = email || lastMeResult?.email || null;
  const tz = getUserTimeZone(lastMeResult);
  let currentUsed = getCachedMessageStats(lastMeResult, lastMeResult?.subscription_plan || plan, tz).used;
  let storedToken = null;
  let refreshToken = null;

  try {
    const rawUser = typeof localStorage !== 'undefined' ? localStorage.getItem('washek_user') : null;
    if (rawUser) {
      const parsedUser = JSON.parse(rawUser);
      currentUserId = currentUserId || parsedUser?.id || null;
      currentUserEmail = currentUserEmail || parsedUser?.email || null;
      currentUsed = Math.max(
        currentUsed,
        getCachedMessageStats(parsedUser, parsedUser?.subscription_plan || plan, tz).used
      );
    }
    storedToken = typeof localStorage !== 'undefined' ? localStorage.getItem('washek_auth_token') || null : null;
    refreshToken = typeof localStorage !== 'undefined' ? localStorage.getItem('washek_refresh_token') || null : null;
  } catch {
    // Ignore storage read error
  }

  let authToken = null;
  let sessionUser = null;
  const isStoredVaultToken = Boolean(storedToken && isVaultTokenString(storedToken));

  if (!isStoredVaultToken) {
    if (!forceRefresh) {
      // Fast synchronous read of native Supabase storage token only when genuinely fresh (>45s remaining)
      try {
        const nativeSess = typeof readNativeSupabaseStorageSession === 'function'
          ? readNativeSupabaseStorageSession()
          : null;
        if (!refreshToken && nativeSess?.refresh_token) {
          refreshToken = nativeSess.refresh_token;
        }
        const nUser = nativeSess?.user || null;
        const nEmail = nUser?.email ? String(nUser.email).toLowerCase().trim() : '';
        const targetEmail = currentUserEmail ? String(currentUserEmail).toLowerCase().trim() : '';
        if (
          nativeSess?.access_token &&
          !isJwtExpiredSoon(nativeSess.access_token) &&
          isFreshSupabaseSession(nativeSess) &&
          (!targetEmail || !nEmail || nEmail === targetEmail)
        ) {
          authToken = nativeSess.access_token;
          sessionUser = nUser;
        }
      } catch {
        // Ignore native session parse error
      }
    }

    if (!authToken) {
      try {
        await Promise.race([
          (async () => {
            if (forceRefresh) {
              const forced = await resolveValidSupabaseSession(true).catch(() => null);
              if (forced?.access_token && !isJwtExpiredSoon(forced.access_token)) {
                authToken = forced.access_token;
                sessionUser = forced.user || sessionUser;
                refreshToken = forced.refresh_token || refreshToken;
                return;
              }
            }
            if (!storedToken && !currentUserEmail) {
              await requireUser().catch(() => null);
            }
            const ready = await ensureSupabaseSessionReady();
            const rUser = ready?.user || null;
            const rEmail = rUser?.email ? String(rUser.email).toLowerCase().trim() : '';
            const targetEmail = currentUserEmail ? String(currentUserEmail).toLowerCase().trim() : '';
            if (
              ready?.access_token &&
              !isJwtExpiredSoon(ready.access_token) &&
              (!targetEmail || !rEmail || rEmail === targetEmail)
            ) {
              authToken = ready.access_token;
              sessionUser = rUser;
              refreshToken = ready.refresh_token || refreshToken;
            }
          })(),
          new Promise((resolve) => setTimeout(resolve, 4000)),
        ]);
      } catch {
        // Ignore
      }
    }
  }

  if (!authToken && storedToken && !isVaultTokenString(storedToken)) {
    authToken = storedToken;
  }
  if (!authToken && !isStoredVaultToken) {
    try {
      const nativeSess = typeof readNativeSupabaseStorageSession === 'function'
        ? readNativeSupabaseStorageSession()
        : null;
      if (nativeSess?.access_token && !isVaultTokenString(nativeSess.access_token)) {
        authToken = nativeSess.access_token;
        sessionUser = sessionUser || nativeSess.user || null;
        refreshToken = refreshToken || nativeSess.refresh_token || null;
      }
    } catch {
      // ignore
    }
  }

  currentUserId = currentUserId || sessionUser?.id || null;
  currentUserEmail = currentUserEmail || sessionUser?.email || null;

  return { authToken, refreshToken, currentUserId, currentUserEmail, currentUsed };
}

function resolveClientLocalPlanHint(planProp = 'free') {
  let resolvedPlan = normalizePlan(planProp);
  try {
    if (typeof localStorage !== 'undefined') {
      const storedPlan = localStorage.getItem('washek_subscription_plan');
      const storedStatus = localStorage.getItem('washek_subscription_status');
      const storedGrace = localStorage.getItem('washek_subscription_grace_until');
      if (
        storedPlan &&
        normalizePlan(storedPlan) !== 'free' &&
        isActiveSubscriptionStatus(storedStatus, storedGrace)
      ) {
        const normStored = normalizePlan(storedPlan);
        if (getPlanRank(normStored) >= getPlanRank(resolvedPlan)) {
          resolvedPlan = normStored;
        }
      } else {
        const rawUser = localStorage.getItem('washek_user');
        if (rawUser) {
          const pu = JSON.parse(rawUser);
          const puPlan = normalizePlan(pu?.subscription_plan || pu?.plan || pu?.tier || pu?.subscription_tier);
          if (
            puPlan !== 'free' &&
            isActiveSubscriptionStatus(pu?.subscription_status, pu?.subscription_grace_until)
          ) {
            if (getPlanRank(puPlan) >= getPlanRank(resolvedPlan)) {
              resolvedPlan = puPlan;
            }
          }
        }
      }
      const receipt = getRedirectUpgradeReceipt();
      if (receipt?.plan && getPlanRank(receipt.plan) > getPlanRank(resolvedPlan)) {
        resolvedPlan = normalizePlan(receipt.plan);
      }
    }
  } catch {
    // ignore storage read error
  }
  return resolvedPlan;
}

function buildAiRequestHeaders({ authToken, refreshToken, userTz }) {
  const headers = {
    'Content-Type': 'application/json',
    'x-timezone': userTz,
  };
  if (authToken) {
    headers['Authorization'] = `Bearer ${authToken}`;
  }
  if (refreshToken) {
    headers['x-washek-refresh-token'] = refreshToken;
  }
  try {
    const srvTok = typeof localStorage !== 'undefined' ? localStorage.getItem('washek_srv_session') : '';
    if (srvTok) headers['x-washek-server-session'] = srvTok;
  } catch {
    // ignore
  }
  return headers;
}

async function tryRecoverAiAuthAndEntitlement({ previousToken, resolvedPlanHint, userId, email, type }) {
  try {
    const previousSrvToken = (() => {
      try {
        return localStorage.getItem('washek_srv_session') || '';
      } catch {
        return '';
      }
    })();
    const refreshedSession = await resolveValidSupabaseSession(true).catch(() => null);
    const nextToken =
      refreshedSession?.access_token && !isJwtExpiredSoon(refreshedSession.access_token)
        ? refreshedSession.access_token
        : (() => {
            try {
              const tok = localStorage.getItem('washek_auth_token') || '';
              return tok && !isJwtExpiredSoon(tok) ? tok : '';
            } catch {
              return '';
            }
          })();
    const nextSrvToken = (() => {
      try {
        return localStorage.getItem('washek_srv_session') || '';
      } catch {
        return '';
      }
    })();

    let entitlementVerified = false;
    if (resolvedPlanHint !== 'free' || getRedirectUpgradeReceipt()) {
      const ent = await fetchServerEntitlement({
        userId: userId || refreshedSession?.user?.id || '',
        email: email || refreshedSession?.user?.email || '',
      }).catch(() => null);
      if (ent?.active && ent.plan && ent.plan !== 'free') {
        entitlementVerified = true;
      } else if (type !== 'kael') {
        const synced = await syncStripeSubscription({
          planKey: resolvedPlanHint !== 'free' ? resolvedPlanHint : '',
        }).catch(() => null);
        if (synced?.verified && synced.plan && synced.plan !== 'free') {
          entitlementVerified = true;
        }
      }
    }

    const tokenChanged = Boolean(nextToken && nextToken !== previousToken);
    const srvChanged = Boolean(nextSrvToken && nextSrvToken !== previousSrvToken);
    if (!tokenChanged && !srvChanged && !entitlementVerified) {
      return null;
    }

    const latestRefresh =
      refreshedSession?.refresh_token ||
      (() => {
        try {
          return localStorage.getItem('washek_refresh_token') || '';
        } catch {
          return '';
        }
      })();

    return {
      authToken: nextToken || previousToken,
      refreshToken: latestRefresh,
    };
  } catch {
    return null;
  }
}

async function streamAI({
  prompt,
  file_urls = [],
  model = null,
  response_json_schema = null,
  schema = null,
  type = 'general',
  plan = 'free',
  onChunk = null,
} = {}) {
  const normalizedFileUrls = Array.isArray(file_urls)
    ? file_urls.map((value) => {
        const path = getStoragePath(value);
        return path || value;
      })
    : [];

  const {
    authToken,
    refreshToken,
    currentUserId,
    currentUserEmail,
    currentUsed,
  } = await resolveFastAiSession({ plan });

  const userTz = getUserTimeZone();
  let headers = buildAiRequestHeaders({ authToken, refreshToken, userTz });
  const resolvedPlan = resolveClientLocalPlanHint(plan);

  const getActiveAppLanguage = () => {
    try {
      if (typeof localStorage !== 'undefined') {
        const rawSettings = localStorage.getItem('washek_app_settings');
        if (rawSettings) {
          const parsed = JSON.parse(rawSettings);
          if (parsed?.language && String(parsed.language).trim()) {
            return String(parsed.language).trim();
          }
        }
        const rawUser = localStorage.getItem('washek_user');
        if (rawUser) {
          const pu = JSON.parse(rawUser);
          if (pu?.language && String(pu.language).trim()) {
            return String(pu.language).trim();
          }
        }
      }
    } catch {
      // ignore storage read error
    }
    return 'English';
  };

  const requestBody = JSON.stringify({
    type,
    prompt,
    file_urls: normalizedFileUrls,
    model: model || 'gemini-3.5-flash-lite',
    schema: schema || response_json_schema || null,
    response_json_schema: response_json_schema || schema || null,
    plan: resolvedPlan,
    timezone: userTz,
    language: getActiveAppLanguage(),
    user_id: currentUserId,
    email: currentUserEmail,
    current_used: currentUsed,
  });

  const streamController = new AbortController();
  const isHeavyStreamType = ['microcycle', 'structure', 'form_analysis', 'progress_photo'].includes(String(type || ''));
  const isKaelStream = String(type || '') === 'kael';
  let abortReason = null;
  let streamHardTimer = setTimeout(() => {
    abortReason = 'hard';
    streamController.abort();
  }, isKaelStream ? 130000 : isHeavyStreamType ? 95000 : 80000);
  let stallTimer = null;
  const resetStallTimer = () => {
    if (stallTimer) clearTimeout(stallTimer);
    stallTimer = setTimeout(() => {
      abortReason = 'stall';
      streamController.abort();
    }, isKaelStream ? 45000 : 35000);
  };
  let lastStreamFailure = null;
  let partialStreamText = '';

  const NON_RETRYABLE_CODES = new Set([
    'GEMINI_API_KEY_MISSING',
    'GEMINI_API_KEY_INVALID',
    'GEMINI_PERMISSION_DENIED',
    'SUBSCRIPTION_REQUIRED',
    'FEATURE_REQUIRES_PLAN',
    'KAEL_LIMIT_REACHED',
    'AGE_RESTRICTED_18_PLUS',
    'RATE_LIMIT_EXCEEDED',
    'AUTH_REQUIRED',
    'INVALID_MEDIA_INPUT',
    'INVALID_REQUEST',
  ]);

  try {
    resetStallTimer();
    let res = await fetch('/api/ai-stream', {
      method: 'POST',
      credentials: 'include',
      headers,
      body: requestBody,
      signal: streamController.signal,
    });

    let peekErrData = null;
    if (res.status === 403) {
      peekErrData = await res.clone().json().catch(() => null);
    }
    const isAgeRestriction403 = peekErrData?.error_code === 'AGE_RESTRICTED_18_PLUS';

    if (res.status === 401 || (res.status === 403 && !isAgeRestriction403 && resolvedPlan !== 'free')) {
      const recovered = await tryRecoverAiAuthAndEntitlement({
        previousToken: authToken,
        resolvedPlanHint: resolvedPlan,
        userId: currentUserId,
        email: currentUserEmail,
        type,
      });
      if (recovered?.authToken) {
        headers = buildAiRequestHeaders({
          authToken: recovered.authToken,
          refreshToken: recovered.refreshToken || refreshToken,
          userTz,
        });
        resetStallTimer();
        res = await fetch('/api/ai-stream', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: requestBody,
          signal: streamController.signal,
        });
      }
    }

    if (res.status === 400) {
      const errData = await res.json().catch(() => ({}));
      return {
        __ai_error: true,
        message: errData?.error || 'Invalid AI request.',
        code: errData?.error_code || 'INVALID_REQUEST',
        details: errData,
      };
    }

    if (res.status === 401) {
      const errData = await res.json().catch(() => ({}));
      return {
        __ai_error: true,
        message: errData?.error || 'Could not reach your account session. Please try again in a moment.',
        code: errData?.error_code || 'AUTH_REQUIRED',
        details: errData,
      };
    }

    if (res.status === 403) {
      const errData = (await res.json().catch(() => peekErrData)) || {};
      return {
        __ai_error: true,
        message: errData?.error || 'An upgraded plan is required to access this feature.',
        code: errData?.error_code || 'SUBSCRIPTION_REQUIRED',
        details: errData,
      };
    }

    if (res.status === 429) {
      const errData = await res.json().catch(() => ({}));
      if (errData?.quota && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('kael-quota-updated', { detail: errData.quota }));
      }
      const isDailyRateLimit = errData?.error_code === 'RATE_LIMIT_EXCEEDED';
      return {
        __ai_error: true,
        message:
          errData?.error ||
          (isDailyRateLimit
            ? 'Daily AI usage limit reached. Please try again tomorrow.'
            : 'You have reached your monthly message limit for Coach Kael.'),
        code: errData?.error_code || 'KAEL_LIMIT_REACHED',
        details: errData,
      };
    }

    if (res.status === 500 || res.status === 502 || res.status === 503 || res.status === 504) {
      const errData = await res.json().catch(() => ({}));
      const code =
        errData?.error_code ||
        (res.status === 503 ? 'AI_HIGH_DEMAND' : res.status === 504 ? 'AI_TIMEOUT' : 'AI_GENERATION_FAILED');
      if (NON_RETRYABLE_CODES.has(code) || (res.status === 500 && errData?.error && errData?.retryable === false)) {
        return {
          __ai_error: true,
          message: errData?.error || 'AI service error.',
          code,
          details: errData,
        };
      }
      lastStreamFailure = {
        __ai_error: true,
        message: errData?.error || 'Streaming failed.',
        code,
        details: errData,
      };
    }

    if (res.ok && res.body) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let fullText = '';
      let quota = null;
      let buffer = '';
      let fatalStreamError = null;
      let receivedDone = false;
      let streamIncomplete = false;
      let streamFinishReason = null;

      const processSseLine = (rawLine) => {
        const trimmed = String(rawLine || '').trim();
        if (!trimmed.startsWith('data:')) return;
        let parsedChunk = null;
        try {
          parsedChunk = JSON.parse(trimmed.slice(5).trim());
        } catch (_parseErr) {
          return;
        }
        if (parsedChunk?.error) {
          fatalStreamError = parsedChunk;
          return;
        }
        if (parsedChunk?.done === true) {
          receivedDone = true;
          if (parsedChunk?.incomplete) {
            streamIncomplete = true;
          }
          if (parsedChunk?.finishReason) {
            streamFinishReason = parsedChunk.finishReason;
          }
        }
        if (parsedChunk?.chunk) {
          fullText = parsedChunk.full || (fullText + parsedChunk.chunk);
          partialStreamText = fullText;
          if (typeof onChunk === 'function') {
            onChunk(parsedChunk.chunk, fullText);
          }
        } else if (parsedChunk?.done === true && typeof parsedChunk.full === 'string' && parsedChunk.full.length >= fullText.length) {
          fullText = parsedChunk.full;
          partialStreamText = fullText;
          if (typeof onChunk === 'function') {
            onChunk('', fullText);
          }
        }
        if (parsedChunk?.quota) {
          quota = parsedChunk.quota;
          syncQuotaAcrossApp(quota);
        }
      };

      while (true) {
        resetStallTimer();
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          processSseLine(line);
          if (fatalStreamError) break;
        }
        if (fatalStreamError) break;
      }

      buffer += decoder.decode();
      if (!fatalStreamError && buffer.trim()) {
        for (const leftoverLine of buffer.split('\n')) {
          processSseLine(leftoverLine);
          if (fatalStreamError) break;
        }
      }

      if (fatalStreamError) {
        if (NON_RETRYABLE_CODES.has(fatalStreamError.error_code)) {
          return {
            __ai_error: true,
            message: fatalStreamError.error,
            code: fatalStreamError.error_code,
            details: fatalStreamError,
          };
        }
        lastStreamFailure = {
          __ai_error: true,
          message: fatalStreamError.error,
          code: fatalStreamError.error_code || 'AI_GENERATION_FAILED',
          details: fatalStreamError,
        };
        if (fatalStreamError.error_code === 'AI_TIMEOUT') {
          return lastStreamFailure;
        }
      } else if (fullText.trim()) {
        const isIncomplete = streamIncomplete || (isKaelStream && !receivedDone);
        return {
          content: fullText.trim(),
          quota,
          result: fullText.trim(),
          incomplete: isIncomplete,
          finishReason: streamFinishReason,
        };
      }
    }
  } catch (streamErr) {
    console.warn('[streamAI] Stream error:', streamErr);
    if (partialStreamText.trim()) {
      return {
        content: partialStreamText.trim(),
        quota: null,
        result: partialStreamText.trim(),
        incomplete: true,
      };
    }
    if (streamErr?.name === 'AbortError') {
      lastStreamFailure = {
        __ai_error: true,
        message: 'Coach Kael took longer than expected to respond. Please tap Retry.',
        code: 'AI_TIMEOUT',
      };
      if (abortReason === 'hard') {
        return lastStreamFailure;
      }
    }
  } finally {
    clearTimeout(streamHardTimer);
    if (stallTimer) clearTimeout(stallTimer);
  }

  const fallback = await invokeAI({
    prompt,
    file_urls,
    model: model || 'gemini-3.5-flash-lite',
    response_json_schema,
    schema,
    type,
    plan: resolvedPlan,
  });

  if (fallback && fallback.__ai_error) {
    return fallback.code ? fallback : (lastStreamFailure || fallback);
  }

  const text =
    typeof fallback === 'string'
      ? fallback
      : (fallback?.result || fallback?.content || fallback?.text || '');

  if (typeof onChunk === 'function' && text) {
    onChunk(text, text);
  }

  return {
    content: text,
    result: text,
    quota: fallback?.quota,
    incomplete: Boolean(fallback?.incomplete),
    finishReason: fallback?.finishReason || null,
  };
}

async function invokeAI({
  prompt,
  file_urls = [],
  model = null,
  response_json_schema = null,
  schema = null,
  type = 'general',
  plan = 'free',
  email = null,
  user_id = null,
  onChunk = null,
} = {}) {
  if (typeof onChunk === 'function') {
    return streamAI({
      prompt,
      file_urls,
      model,
      response_json_schema,
      schema,
      type,
      plan,
      onChunk,
    });
  }

  const normalizedFileUrls = Array.isArray(file_urls)
    ? file_urls.map((value) => {
        const path = getStoragePath(value);
        return path || value;
      })
    : [];

  const {
    authToken,
    refreshToken,
    currentUserId,
    currentUserEmail,
    currentUsed,
  } = await resolveFastAiSession({ plan, user_id, email });

  // Primary: Google Gemini Server Backend
  try {
    const userTz = getUserTimeZone();
    let headers = buildAiRequestHeaders({ authToken, refreshToken, userTz });
    const resolvedPlan = resolveClientLocalPlanHint(plan);

    const activeAppLanguage = (() => {
      try {
        if (typeof localStorage !== 'undefined') {
          const rawSettings = localStorage.getItem('washek_app_settings');
          if (rawSettings) {
            const parsed = JSON.parse(rawSettings);
            if (parsed?.language && String(parsed.language).trim()) {
              return String(parsed.language).trim();
            }
          }
          const rawUser = localStorage.getItem('washek_user');
          if (rawUser) {
            const pu = JSON.parse(rawUser);
            if (pu?.language && String(pu.language).trim()) {
              return String(pu.language).trim();
            }
          }
        }
      } catch {
        // ignore
      }
      return 'English';
    })();

    const requestBody = JSON.stringify({
      type,
      prompt,
      file_urls: normalizedFileUrls,
      model: model || 'gemini-3.5-flash-lite',
      schema: schema || response_json_schema || null,
      response_json_schema: response_json_schema || schema || null,
      plan: resolvedPlan,
      timezone: userTz,
      language: activeAppLanguage,
      user_id: currentUserId,
      email: currentUserEmail,
      current_used: currentUsed,
    });

    const invokeController = new AbortController();
    const isHeavyInvokeType = ['microcycle', 'structure', 'form_analysis', 'progress_photo'].includes(String(type || ''));
    const invokeTimer = setTimeout(() => invokeController.abort(), isHeavyInvokeType ? 95000 : 75000);
    let res;
    try {
      res = await fetch('/api/ai-generate', {
        method: 'POST',
        credentials: 'include',
        headers,
        signal: invokeController.signal,
        body: requestBody,
      });

      let peekErrData = null;
      if (res.status === 403) {
        peekErrData = await res.clone().json().catch(() => null);
      }
      const isAgeRestriction403 = peekErrData?.error_code === 'AGE_RESTRICTED_18_PLUS';

      if (res.status === 401 || (res.status === 403 && !isAgeRestriction403 && resolvedPlan !== 'free')) {
        const recovered = await tryRecoverAiAuthAndEntitlement({
          previousToken: authToken,
          resolvedPlanHint: resolvedPlan,
          userId: currentUserId,
          email: currentUserEmail,
          type,
        });
        if (recovered?.authToken) {
          headers = buildAiRequestHeaders({
            authToken: recovered.authToken,
            refreshToken: recovered.refreshToken || refreshToken,
            userTz,
          });
          res = await fetch('/api/ai-generate', {
            method: 'POST',
            credentials: 'include',
            headers,
            signal: invokeController.signal,
            body: requestBody,
          });
        }
      }
    } finally {
      clearTimeout(invokeTimer);
    }

    // Authoritative backend tier, age-gate & quota enforcement
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      if (errData?.error_code === 'AGE_RESTRICTED_18_PLUS') {
        return {
          __ai_error: true,
          message:
            errData?.error ||
            'AI progress photo analysis is available to athletes aged 18 and older.',
          code: 'AGE_RESTRICTED_18_PLUS',
          details: errData,
        };
      }
      if (res.status === 401 || errData?.error_code === 'AUTH_REQUIRED') {
        return {
          __ai_error: true,
          message: errData?.error || 'Could not reach your account session. Please try again in a moment.',
          code: 'AUTH_REQUIRED',
          details: errData,
        };
      }
      if (
        errData?.error_code === 'SUBSCRIPTION_REQUIRED' ||
        errData?.error_code === 'FEATURE_REQUIRES_PLAN' ||
        (res.status === 403 && !errData?.error_code)
      ) {
        return {
          __ai_error: true,
          message: errData?.error || 'An upgraded plan is required to access this feature.',
          code: 'SUBSCRIPTION_REQUIRED',
          details: errData,
        };
      }
      if (
        res.status === 429 ||
        errData?.error_code === 'KAEL_LIMIT_REACHED' ||
        errData?.error_code === 'RATE_LIMIT_EXCEEDED'
      ) {
        if (errData?.quota && typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('kael-quota-updated', { detail: errData.quota })
          );
        }
        const isDailyRateLimit = errData?.error_code === 'RATE_LIMIT_EXCEEDED';
        return {
          __ai_error: true,
          message:
            errData?.error ||
            (isDailyRateLimit
              ? 'Daily AI usage limit reached. Please try again tomorrow.'
              : 'You have reached your monthly message limit for Coach Kael.'),
          code: errData?.error_code || 'KAEL_LIMIT_REACHED',
          details: errData,
        };
      }
      return {
        __ai_error: true,
        message:
          errData?.error ||
          (res.status === 503
            ? 'Coach Kael is temporarily experiencing high demand from our AI provider. Please wait a moment and try again.'
            : res.status === 504
              ? 'Coach Kael took longer than expected to respond. Please tap Retry.'
              : 'AI generation failed.'),
        code:
          errData?.error_code ||
          (res.status === 503 ? 'AI_HIGH_DEMAND' : res.status === 504 ? 'AI_TIMEOUT' : 'AI_ERROR'),
        details: errData,
      };
    }

    if (res.ok) {
      const data = await res.json();
      if (data?.success) {
        if (data.quota) {
          syncQuotaAcrossApp(data.quota);
          return {
            content:
              typeof data.result === 'string'
                ? data.result
                : data.result?.content || data.result?.response || data.result?.text || data.result,
            quota: data.quota,
            result: data.result,
            incomplete: Boolean(data.incomplete),
            finishReason: data.finishReason || null,
            ...(typeof data.result === 'object' && data.result !== null ? data.result : {}),
          };
        }
        if (data.result === null || data.result === undefined || data.result === '') {
          return {
            __ai_error: true,
            message: 'Coach Kael returned an empty response. Please try again.',
            code: 'EMPTY_AI_RESPONSE',
            details: data,
          };
        }
        return data.result;
      }
      if (data?.error) {
        return {
          __ai_error: true,
          message: data.error,
          code: data.error_code || 'GEMINI_ERROR',
          details: data,
        };
      }
    }
  } catch (geminiError) {
    if (geminiError?.name === 'AbortError') {
      return {
        __ai_error: true,
        message: 'Coach Kael took longer than expected to respond. Please tap Retry.',
        code: 'AI_TIMEOUT',
        details: geminiError,
      };
    }
    console.warn('[invokeAI] Local Google Gemini endpoint error, falling back to Supabase function:', geminiError);
  }

  const maxAttempts = 2;
  const baseBackoffMs = 800;

  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const { data, error } = await supabase.functions.invoke(AI_FUNCTION, {
        body: {
          type,
          prompt,
          file_urls: normalizedFileUrls,
          model,
          schema: schema || response_json_schema || null,
          plan: plan || 'free',
        },
      });

      if (error) {
        lastError = error;
        let parsedContext = null;
        try {
          if (error?.context && typeof error.context.json === 'function') {
            parsedContext = await error.context.clone().json().catch(() => null);
          }
        } catch {
          parsedContext = null;
        }

        const rawErrMessage = parsedContext?.error || error?.message || 'AI generation failed.';
        const errCode = parsedContext?.error_code || error?.code || null;
        const cleanErrMessage = /edge function/i.test(String(rawErrMessage))
          ? 'Unable to reach the AI service right now. Please check your connection and try again.'
          : rawErrMessage;

        const isTransient =
          String(rawErrMessage).toLowerCase().includes('edge_function') ||
          String(rawErrMessage).toLowerCase().includes('timeout') ||
          String(rawErrMessage).includes('504') ||
          String(rawErrMessage).includes('502');

        if (isTransient && attempt < maxAttempts) {
          await new Promise((res) => setTimeout(res, baseBackoffMs * Math.pow(2, attempt - 1)));
          continue;
        }

        return {
          __ai_error: true,
          message: cleanErrMessage,
          code: errCode,
          details: parsedContext || error,
        };
      }

      if (data?.success === false) {
        return {
          __ai_error: true,
          message: data.error || 'AI generation failed.',
          code: data.error_code || null,
          status: data.status || null,
          details: data,
        };
      }

      const result = data?.result ?? data;
      if (result == null) {
        return {
          __ai_error: true,
          message: 'AI generation returned no result.',
          details: data,
        };
      }

      if (type === 'kael') {
        return {
          content:
            typeof result === 'string'
              ? result
              : result?.content || result?.response || result?.text || result,
          result,
          quota: data?.quota || null,
          incomplete: Boolean(data?.incomplete),
          finishReason: data?.finishReason || null,
        };
      }

      return result;
    } catch (err) {
      lastError = err;
      const msg = String(err?.message || '').toLowerCase();
      const isTransient = msg.includes('openrouter') || msg.includes('edge_function') || msg.includes('timeout') || msg.includes('502') || msg.includes('504');

      if (isTransient && attempt < maxAttempts) {
        await new Promise((res) => setTimeout(res, baseBackoffMs * Math.pow(2, attempt - 1)));
        continue;
      }

      const safeErrMessage = /edge function/i.test(String(err?.message || ''))
        ? 'Unable to reach the AI service right now. Please check your connection and try again.'
        : (err?.message || 'AI generation failed unexpectedly.');

      return {
        __ai_error: true,
        message: safeErrMessage,
        details: err,
      };
    }
  }

  return {
    __ai_error: true,
    message: /edge function/i.test(String(lastError?.message || ''))
      ? 'Unable to reach the AI service right now. Please check your connection and try again.'
      : (lastError?.message || 'AI generation failed after retries.'),
    details: lastError,
  };
}

/*
 * ------------------------------------------------------------
 * EMAIL
 * ------------------------------------------------------------
 */

async function sendEmail({ name, email, message } = {}) {
  const cleanName = typeof name === 'string' ? name.trim() : '';
  const cleanEmail = typeof email === 'string' ? email.trim() : '';
  const cleanMessage = typeof message === 'string' ? message.trim() : '';

  if (!cleanName) throw new Error('Your name is required.');
  if (!cleanEmail) throw new Error('Your email address is required.');
  if (!cleanMessage) throw new Error('Your message is required.');

  // Validate or identify authenticated user
  let user = null;
  try {
    user = await requireUser();
  } catch (authErr) {
    console.warn('[supabaseApi.email.send] Session lookup note:', authErr?.message || authErr);
  }

  // Persist to contact_messages in Supabase if authenticated
  if (user?.id) {
    try {
      await supabase.from('contact_messages').insert({
        user_id: user.id,
        name: cleanName,
        email: cleanEmail,
        message: cleanMessage,
      });
    } catch (dbErr) {
      console.warn('[supabaseApi.email.send] contact_messages table insert note:', dbErr?.message || dbErr);
    }
  }

  const subject = `WASHEK Contact Message from ${cleanName}`;
  const bodyText = `Name: ${cleanName}\nEmail: ${cleanEmail}\n\nMessage:\n${cleanMessage}`;

  const payload = {
    name: cleanName,
    email: cleanEmail,
    message: cleanMessage,
    subject,
    body: bodyText,
    to: 'washekfitness@gmail.com',
    reply_to: cleanEmail,
  };

  let responseData = null;
  let lastError = null;

  const isConfirmedDelivery = (resObj) =>
    Boolean(resObj && resObj.success === true && (resObj.id || resObj.delivered === true));

  // 1. Invoke Supabase Edge Function via client SDK
  try {
    const { data, error } = await supabase.functions.invoke(EMAIL_FUNCTION, {
      body: payload,
    });

    if (error) {
      throw error;
    }

    if (data?.success === false) {
      throw new Error(data.error || 'Contact email could not be sent.');
    }

    if (isConfirmedDelivery(data)) {
      responseData = data;
    } else {
      throw new Error('Contact email provider did not confirm delivery.');
    }
  } catch (edgeErr) {
    lastError = edgeErr;
    console.warn('[supabaseApi.email.send] Edge SDK invoke failed, trying server & anon edge relay:', edgeErr?.message || edgeErr);

    // 2. Try backend /api/send-contact-email (handles direct Resend + clean Supabase relay)
    try {
      const serverRes = await fetch('/api/send-contact-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const serverData = await serverRes.json().catch(() => ({}));
      if (serverRes.ok && isConfirmedDelivery(serverData)) {
        responseData = serverData;
        lastError = null;
      } else {
        lastError = new Error(serverData?.error || lastError?.message || 'Unable to send contact email.');
      }
    } catch (fallbackErr) {
      lastError = fallbackErr;
      console.warn('[supabaseApi.email.send] Server fallback error:', fallbackErr?.message || fallbackErr);
    }

    // 3. Direct anon-key call to Supabase Edge Function if server route was unreachable
    if (!responseData && supabaseUrl && supabaseAnonKey) {
      try {
        const directRes = await fetch(`${supabaseUrl.replace(/\/+$/, '')}/functions/v1/${EMAIL_FUNCTION}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: supabaseAnonKey,
            Authorization: `Bearer ${supabaseAnonKey}`,
          },
          body: JSON.stringify(payload),
        });
        const directData = await directRes.json().catch(() => ({}));
        if (directRes.ok && isConfirmedDelivery(directData)) {
          responseData = directData;
          lastError = null;
        } else if (directData?.error) {
          lastError = new Error(directData.error);
        }
      } catch (directErr) {
        lastError = directErr;
      }
    }
  }

  if (!responseData) {
    throw errorFrom(lastError, 'Unable to send message right now. Please email washekfitness@gmail.com directly.');
  }

  return responseData;
}

/*
 * ------------------------------------------------------------
 * EXPORTED API
 * ------------------------------------------------------------
 */

export const supabaseApi = {
  auth: {
    me: currentUser,
    updateMe: async (patch) => {
      let user = await requireUser();
      const safePatch = { ...patch };
      delete safePatch.id;
      delete safePatch.user_id;
      delete safePatch.subscription_plan;
      delete safePatch.subscription_status;
      delete safePatch.subscription_tier;
      delete safePatch.plan;
      delete safePatch.tier;
      delete safePatch.stripe_customer_id;
      delete safePatch.stripe_subscription_id;
      delete safePatch.stripe_price_id;
      delete safePatch.subscription_cancelled_at;
      delete safePatch.subscription_grace_until;
      delete safePatch.subscription_updated_at;
      delete safePatch.has_used_trial;
      delete safePatch.trial_used;
      delete safePatch.trial_used_progress;
      delete safePatch.trial_used_performance;
      delete safePatch.trial_used_elite;
      delete safePatch.role;
      delete safePatch.is_admin;

      // Guard against saving large inline data/blob URLs to remote DB or auth metadata
      for (const mediaCol of ['avatar_url', 'photo_url']) {
        if (typeof safePatch[mediaCol] === 'string') {
          const val = safePatch[mediaCol].trim();
          if ((val.startsWith('data:') || val.startsWith('blob:')) && val.length > 512) {
            delete safePatch[mediaCol];
          }
        }
      }

      const nowIso = new Date().toISOString();
      const dbPatch = { ...safePatch, updated_at: nowIso };

      let data = null;
      let directErr = null;
      let activeSession = null;
      if (!user?._isLocalVault) {
        activeSession = await ensureSupabaseSessionReady();
        if (activeSession?.user?.id && !activeSession?._sdkNotSynced) {
          let attemptPatch = { ...dbPatch };
          for (let attempt = 0; attempt < 24; attempt++) {
            const res = await supabase
              .from('profiles')
              .update(attemptPatch)
              .eq('id', activeSession.user.id)
              .select()
              .maybeSingle();
            if (!res.error) {
              data = res.data;
              directErr = null;
              break;
            }
            const unknownCol = extractUnknownColumnName(res.error);
            if (unknownCol && unknownCol in attemptPatch) {
              delete attemptPatch[unknownCol];
              continue;
            }
            directErr = res.error;
            break;
          }
        }
      }

      if (!data) {
        const synced = await callServerEntitySync('profiles', 'update', {
          id: user.id,
          payload: dbPatch,
          preferredToken: activeSession?.access_token || '',
        });
        if (synced?.data) {
          data = synced.data;
        } else if (directErr && !user?._isLocalVault && synced?.success === false) {
          throw errorFrom(directErr, 'Unable to update your profile.');
        }
      }

      // Mirror safe profile/preference updates to Supabase Auth user_metadata so fields like theme,
      // manual_rest_days, washek_kael_meta, avatar_url, calorie targets, etc. sync reliably across every device.
      if (!user?._isLocalVault) {
        try {
          const metaPatch = { ...safePatch, profile_updated_at: nowIso };
          delete metaPatch.photo_url;
          if ('avatar_url' in safePatch) {
            metaPatch.avatar_updated_at = nowIso;
          }
          if (
            'theme' in safePatch ||
            'country' in safePatch ||
            'language' in safePatch ||
            'unit' in safePatch ||
            'manual_rest_days' in safePatch
          ) {
            metaPatch.settings_updated_at = safePatch.settings_updated_at || nowIso;
          }
          if (Object.keys(metaPatch).length > 0) {
            let metaUpdated = false;
            if (activeSession?.user?.id && !activeSession?._sdkNotSynced) {
              try {
                const { data: updAuthData, error: updAuthErr } = await supabase.auth.updateUser({ data: metaPatch });
                if (!updAuthErr && updAuthData?.user) {
                  user = updAuthData.user;
                  metaUpdated = true;
                }
              } catch {
                // fallback to server metadata sync below
              }
            }
            if (!metaUpdated) {
              const nativeRefresh = readNativeSupabaseStorageSession()?.refresh_token || '';
              const headers = await getAuthenticatedServerHeaders({}, activeSession?.access_token || '');
              const refreshTok =
                nativeRefresh ||
                activeSession?.refresh_token ||
                (typeof localStorage !== 'undefined' ? localStorage.getItem('washek_refresh_token') || '' : '');
              const metaRes = await fetch('/api/auth/update-metadata', {
                method: 'POST',
                credentials: 'include',
                headers,
                body: JSON.stringify({
                  metadata: metaPatch,
                  ...(refreshTok ? { refreshToken: refreshTok } : {}),
                }),
              });
              const metaJson = await metaRes.json().catch(() => null);
              if (metaRes.ok && metaJson?.user?.id) {
                user = metaJson.user;
              }
            }
          }
        } catch {
          // Non-blocking user_metadata mirror
        }
      }

      const storedPrev = (() => {
        try {
          return JSON.parse(localStorage.getItem('washek_user') || 'null') || {};
        } catch {
          return {};
        }
      })();
      const updatedUser = normalizeUser(user, { ...storedPrev, ...(data || {}), ...safePatch });
      if (updatedUser.onboarded) {
        markUserOnboarded(user.id, user.email);
      }
      lastMeResult = updatedUser;
      lastMeFetchedAt = Date.now();
      try {
        localStorage.setItem('washek_user', JSON.stringify(updatedUser));
      } catch {
        // ignore storage error
      }
      try {
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('washek-profile-updated', { detail: { profile: updatedUser } }));
          window.dispatchEvent(new Event('washek_user_changed'));
        }
        broadcastProfileSync('PROFILE_UPDATED', { user: updatedUser });
      } catch {
        // ignore event broadcast errors
      }
      return updatedUser;
    },
    logout: async () => {
      const { error } = await supabase.auth.signOut();
      if (error) throw errorFrom(error, 'Unable to sign out.');
    },
    redirectToLogin: () => {
      window.location.assign('/login');
    },
  },

  entities: {
    WorkoutProgram: entity('workout_programs'),
    WorkoutLog: entity('workout_logs'),
    NutritionEntry: entity('nutrition_entries'),
    SavedMeal: {
      ...entity('saved_meals'),

      async list(sort = '-created_at', limit = 200) {
        let validUserId = null;
        let user = null;
        try {
          user = await requireUser();
          validUserId = ensureValidUuid(user.id);
        } catch (_err) {
          // ignore
        }
        const userKey = user?.email || user?.id || null;
        let queryUserId = validUserId;
        let activeSession = null;
        try {
          activeSession = user?._isLocalVault ? null : await ensureSupabaseSessionReady();
          queryUserId = activeSession?.user?.id || validUserId;
        } catch (_err) {
          // ignore
        }

        // 1. Get cached meals immediately (0ms), pre-filtered by deleted IDs
        const local = getCachedSavedMeals(userKey);
        let remote = [];

        // 2. Fetch from Firestore if available
        try {
          const fsRecords = await fetchFromFirestore('saved_meals');
          if (Array.isArray(fsRecords) && fsRecords.length > 0) {
            remote = fsRecords.filter((m) => !queryUserId || !m.user_id || m.user_id === queryUserId);
          }
        } catch (fsErr) {
          console.debug('[SavedMeal.list] Firestore fetch note:', fsErr);
        }

        // 3. Fetch from Supabase with explicit user_id filter (or verified server fallback)
        let directFetched = false;
        if (!user?._isLocalVault && activeSession?.user?.id && !activeSession?._sdkNotSynced) {
          try {
            let q = supabase.from('saved_meals').select('*');
            if (queryUserId) {
              q = q.eq('user_id', queryUserId);
            }
            const { data, error } = await q.limit(limit);
            if (!error && Array.isArray(data)) {
              directFetched = true;
              remote = [...remote, ...data];
            }
          } catch (_sbErr) {
            // Ignore
          }
        }

        if (!directFetched) {
          const synced = await callServerEntitySync('saved_meals', 'list', {
            limit,
            preferredToken: activeSession?.access_token || '',
          });
          if (synced && Array.isArray(synced.data)) {
            remote = [...remote, ...synced.data];
          }
        }

        const deletedIds = getDeletedSavedMealIds();
        const map = new Map();

        // Add local first
        local.forEach((m) => {
          if (m?.id && !deletedIds.has(String(m.id))) {
            map.set(String(m.id), m);
          }
        });

        // Add remote records
        remote.forEach((m) => {
          if (m?.id && !deletedIds.has(String(m.id))) {
            const idStr = String(m.id);
            const existing = map.get(idStr);
            map.set(idStr, { ...(existing || {}), ...m });
          }
        });

        const merged = Array.from(map.values()).sort((a, b) => {
          const tA = a.created_at || a.date || '';
          const tB = b.created_at || b.date || '';
          return String(tB).localeCompare(String(tA));
        });

        setCachedSavedMeals(merged, userKey, merged.length === 0);

        return merged.slice(0, limit);
      },

      async filter(_filters = {}, sort = '-created_at', limit = 200) {
        return this.list(sort, limit);
      },

      async create(payload = {}) {
        let validUserId = null;
        let user = null;
        try {
          user = await requireUser();
          validUserId = ensureValidUuid(user?.id);
        } catch (_err) {
          // ignore
        }
        const userKey = user?.email || user?.id || payload.created_by || null;
        let queryUserId = validUserId;
        let activeSession = null;
        try {
          activeSession = user?._isLocalVault ? null : await ensureSupabaseSessionReady();
          queryUserId = activeSession?.user?.id || validUserId;
        } catch (_err) {
          // ignore
        }

        const generatedId =
          payload.id ||
          (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `meal_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`);
        const nowIso = new Date().toISOString();

        const row = {
          ...payload,
          id: generatedId,
          user_id: queryUserId || payload.user_id || '00000000-0000-4000-a000-000000000000',
          name: payload.name || payload.food_name || 'My Saved Meal',
          food_name: payload.name || payload.food_name || 'My Saved Meal',
          meal_type: payload.meal_type || 'snack',
          serving_size: payload.serving_size || '1 serving',
          calories: Number(payload.calories) || 0,
          protein_g: Number(payload.protein_g) || 0,
          carbs_g: Number(payload.carbs_g) || 0,
          fat_g: Number(payload.fat_g) || 0,
          items: Array.isArray(payload.items) ? payload.items : [],
          created_at: payload.created_at || nowIso,
          updated_at: nowIso,
        };

        // 1. Immediately cache locally so user sees it in 0ms
        const currentMeals = getCachedSavedMeals(userKey);
        const updatedMeals = [row, ...currentMeals.filter((m) => String(m.id) !== String(row.id))];
        setCachedSavedMeals(updatedMeals, userKey);

        // 2. Sync to Firestore in background
        syncToFirestore('saved_meals', row, 'set').catch((e) => console.debug('[SavedMeal.create] FS sync note:', e));

        // 3. Sync to Supabase (with verified backend fallback)
        let directSaved = false;
        const clean = sanitizeForSupabase('saved_meals', row);
        if (!user?._isLocalVault && activeSession?.user?.id && !activeSession?._sdkNotSynced) {
          try {
            const { error } = await supabase.from('saved_meals').insert(clean);
            if (!error) directSaved = true;
          } catch (_err) {
            // fallback below
          }
        }
        if (!directSaved) {
          const synced = await callServerEntitySync('saved_meals', 'insert', {
            payload: clean,
            preferredToken: activeSession?.access_token || '',
          });
          if (!synced?.success) {
            const pendingRow = { ...row, _pendingRemoteSync: true };
            setCachedSavedMeals([pendingRow, ...currentMeals.filter((m) => String(m.id) !== String(row.id))], userKey);
            return pendingRow;
          }
        }

        return row;
      },

      async update(id, patch = {}) {
        if (!id) throw new Error('Meal ID required for update');
        let validUserId = null;
        let user = null;
        try {
          user = await requireUser();
          validUserId = ensureValidUuid(user?.id);
        } catch (_err) {
          // ignore
        }
        const userKey = user?.email || user?.id || null;
        let queryUserId = validUserId;
        let activeSession = null;
        try {
          activeSession = user?._isLocalVault ? null : await ensureSupabaseSessionReady();
          queryUserId = activeSession?.user?.id || validUserId;
        } catch (_err) {
          // ignore
        }

        const nowIso = new Date().toISOString();
        const currentMeals = getCachedSavedMeals(userKey);
        const existing = currentMeals.find((m) => String(m.id) === String(id)) || {};

        const updatedRow = {
          ...existing,
          ...patch,
          id,
          user_id: queryUserId || existing.user_id,
          name: patch.name || patch.food_name || existing.name || 'Saved Meal',
          food_name: patch.name || patch.food_name || existing.food_name || existing.name || 'Saved Meal',
          calories: patch.calories !== undefined ? Number(patch.calories) : existing.calories,
          protein_g: patch.protein_g !== undefined ? Number(patch.protein_g) : existing.protein_g,
          carbs_g: patch.carbs_g !== undefined ? Number(patch.carbs_g) : existing.carbs_g,
          fat_g: patch.fat_g !== undefined ? Number(patch.fat_g) : existing.fat_g,
          updated_at: nowIso,
        };

        // 1. Update local cache immediately
        const nextMeals = currentMeals.map((m) => (String(m.id) === String(id) ? updatedRow : m));
        if (!nextMeals.some((m) => String(m.id) === String(id))) {
          nextMeals.unshift(updatedRow);
        }
        setCachedSavedMeals(nextMeals, userKey);

        // 2. Sync to Firestore
        syncToFirestore('saved_meals', updatedRow, 'set').catch((e) => console.debug('[SavedMeal.update] FS sync note:', e));

        // 3. Sync to Supabase with user_id enforcement
        let directUpdated = false;
        const clean = sanitizeForSupabase('saved_meals', updatedRow);
        if (!user?._isLocalVault && activeSession?.user?.id && !activeSession?._sdkNotSynced) {
          try {
            let q = supabase.from('saved_meals').update(clean).eq('id', id);
            if (queryUserId) {
              q = q.eq('user_id', queryUserId);
            }
            const { error } = await q;
            if (!error) directUpdated = true;
          } catch (_err) {
            // fallback below
          }
        }
        if (!directUpdated) {
          await callServerEntitySync('saved_meals', 'update', {
            id,
            payload: clean,
            preferredToken: activeSession?.access_token || '',
          });
        }

        return updatedRow;
      },

      async delete(id) {
        if (!id) return true;
        let validUserId = null;
        let user = null;
        try {
          user = await requireUser();
          validUserId = ensureValidUuid(user?.id);
        } catch (_err) {
          // ignore
        }
        const userKey = user?.email || user?.id || null;
        let queryUserId = validUserId;
        let activeSession = null;
        try {
          activeSession = user?._isLocalVault ? null : await ensureSupabaseSessionReady();
          queryUserId = activeSession?.user?.id || validUserId;
        } catch (_err) {
          // ignore
        }

        // 1. Mark deliberately deleted and remove from all local storage saved-meal + entity keys immediately
        removeCachedSavedMeal(id, userKey);
        removeLocalEntityRecord('saved_meals', validUserId, id);

        // 2. Delete from Firestore
        syncToFirestore('saved_meals', { id }, 'delete').catch((e) => console.debug('[SavedMeal.delete] FS sync note:', e));

        // 3. Delete from Supabase with user_id enforcement (and server sync fallback)
        let directDeleted = false;
        if (!user?._isLocalVault && activeSession?.user?.id && !activeSession?._sdkNotSynced) {
          try {
            let q = supabase.from('saved_meals').delete().eq('id', id);
            if (queryUserId) {
              q = q.eq('user_id', queryUserId);
            }
            const { error } = await q;
            if (!error) directDeleted = true;
          } catch (_err) {
            // Ignore & try server fallback below
          }
        }
        if (!directDeleted) {
          await callServerEntitySync('saved_meals', 'delete', {
            id,
            preferredToken: activeSession?.access_token || '',
          });
        }

        return true;
      },
    },
    ProgressPhoto: entity('progress_photos'),
    MovementBaseline: entity('movement_baselines'),
    FormAnalysis: entity('form_analyses'),
    WeightHistory: entity('weight_history'),
    KaelMessage: {
      ...entity('kael_messages'),

      async create(payload = {}) {
        let validUserId = null;
        try {
          const user = await requireUser();
          validUserId = ensureValidUuid(user.id);
        } catch (_userErr) {
          // Guest or non-logged-in session
        }

        const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
        const hashSeedToUuid = (seed) => {
          const str = String(seed || '');
          const hashes = [0x811c9dc5, 0x9e3779b1, 0x85ebca77, 0xc2b2ae3d];
          for (let h = 0; h < 4; h++) {
            let hash = hashes[h];
            for (let i = 0; i < str.length; i++) {
              hash ^= str.charCodeAt(i) + h * 31;
              hash = Math.imul(hash, 0x01000193);
            }
            hashes[h] = hash >>> 0;
          }
          const hex = hashes.map((n) => n.toString(16).padStart(8, '0')).join('');
          const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
          return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
        };
        const generatedId =
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
                const r = (Math.random() * 16) | 0;
                const v = c === 'x' ? r : (r & 0x3) | 0x8;
                return v.toString(16);
              });

        const safeId =
          typeof payload.id === 'string' && uuidRegex.test(payload.id.trim())
            ? payload.id.trim().toLowerCase()
            : payload.id
              ? hashSeedToUuid(payload.id)
              : generatedId;

        const row = {
          ...payload,
          id: safeId,
          user_id: validUserId,
          created_at: payload.created_at || new Date().toISOString(),
        };

        // Cache message locally across user-specific and universal keys so history is never lost
        const targetKeys = new Set([
          `washek_kael_messages_${validUserId || 'guest'}`,
          'washek_kael_messages_all',
          'washek_kael_messages_guest',
        ]);
        if (validUserId) {
          targetKeys.add(`washek_kael_messages_${validUserId}`);
        }

        targetKeys.forEach((storageKey) => {
          try {
            const existing = JSON.parse(localStorage.getItem(storageKey) || '[]');
            const idx = existing.findIndex((m) => m?.id === row.id);
            if (idx >= 0) {
              existing[idx] = { ...existing[idx], ...row };
            } else {
              existing.push(row);
            }
            localStorage.setItem(storageKey, JSON.stringify(existing.slice(-1000)));
          } catch (_storageErr) {
            // Ignore localStorage cache errors
          }
        });

        // Sync to Firestore in background
        syncToFirestore('kael_messages', row, 'set').catch(() => {});

        // Attempt Supabase upsert if a valid Supabase auth session exists (or verified backend fallback)
        let directSaved = false;
        let activeSession = null;
        let user = null;
        try {
          user = await requireUser().catch(() => null);
          if (!user?._isLocalVault) {
            activeSession = await ensureSupabaseSessionReady();
          }
          const authUid = ensureValidUuid(activeSession?.user?.id) || validUserId;
          const dbRow = sanitizeForSupabase('kael_messages', {
            ...row,
            ...(authUid ? { user_id: authUid } : {}),
          });

          if (!user?._isLocalVault && activeSession?.user?.id && !activeSession?._sdkNotSynced && authUid) {
            const { data, error } = await supabase
              .from('kael_messages')
              .upsert(dbRow, { onConflict: 'id' })
              .select()
              .maybeSingle();

            if (!error && data) {
              directSaved = true;
              return { ...data, _synced: true };
            }
          }

          if (!directSaved) {
            const synced = await callServerEntitySync('kael_messages', 'insert', {
              payload: dbRow,
              preferredToken: activeSession?.access_token || '',
            });
            if (synced?.success && synced?.data) {
              return { ...row, ...synced.data, _synced: true };
            }
          }
        } catch (_dbErr) {
          // If RLS policy or network blocks insert, locally cached row is returned
        }

        return { ...row, _synced: false, _pendingRemoteSync: true };
      },

      async filter(filters = {}, sort = 'created_at', limit = 1000) {
        let dbMessages = [];
        let validUserId = null;
        let user = null;
        let activeSession = null;
        let directFetched = false;

        try {
          user = await requireUser();
          validUserId = ensureValidUuid(user.id);
          if (!user?._isLocalVault) {
            activeSession = await ensureSupabaseSessionReady();
          }
          const authUid = ensureValidUuid(activeSession?.user?.id) || validUserId;
          if (!user?._isLocalVault && activeSession?.user?.id && !activeSession?._sdkNotSynced && authUid) {
            const rawColumn = sort.replace(/^-/, '');
            const column = ORDER_ALIASES[rawColumn] || rawColumn;
            const ascending = !sort.startsWith('-');

            let q = applyFilters(supabase.from('kael_messages').select('*'), filters, authUid).order(column, { ascending });
            if (Number.isFinite(limit)) q = q.limit(limit);

            const { data, error } = await q;
            if (!error && Array.isArray(data)) {
              directFetched = true;
              dbMessages = data.map((m) => ({ ...m, _synced: true }));
            }
          }
        } catch (_err) {
          // Ignore remote query errors and fallback to server sync or local cache
        }

        if (!directFetched) {
          try {
            const synced = await callServerEntitySync('kael_messages', 'list', {
              limit,
              preferredToken: activeSession?.access_token || '',
            });
            if (synced?.success && Array.isArray(synced.data)) {
              dbMessages = synced.data
                .filter((item) => {
                  for (const [key, value] of Object.entries(filters || {})) {
                    if (value === undefined || value === null) continue;
                    if (item[key] !== value) return false;
                  }
                  return true;
                })
                .map((m) => ({ ...m, _synced: true }));
            }
          } catch {
            // fallback to local cache below
          }
        }

        // Fetch from Firestore
        let firestoreMessages = [];
        try {
          firestoreMessages = await fetchFromFirestore('kael_messages');
        } catch (_fsErr) {
          // Ignore Firestore fetch errors
        }

        // Read all local messages across all relevant localStorage keys
        const localMessages = [];
        const seenLocalIds = new Set();
        try {
          const keysToScan = new Set([
            `washek_kael_messages_${validUserId || 'guest'}`,
            'washek_kael_messages_all',
            'washek_kael_messages_guest',
            'washek_kael_messages_athlete',
          ]);

          if (typeof localStorage !== 'undefined') {
            for (let i = 0; i < localStorage.length; i++) {
              const k = localStorage.key(i);
              if (k && k.startsWith('washek_kael_messages_')) {
                keysToScan.add(k);
              }
            }
          }

          keysToScan.forEach((storageKey) => {
            try {
              const raw = localStorage.getItem(storageKey);
              if (raw) {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) {
                  parsed.forEach((m) => {
                    if (m?.id && !seenLocalIds.has(m.id)) {
                      seenLocalIds.add(m.id);
                      localMessages.push(m);
                    }
                  });
                }
              }
            } catch (_e) {
              // Ignore parse errors
            }
          });
        } catch (_storageErr) {
          // Ignore localStorage read errors
        }

        const map = new Map();
        localMessages.forEach((m) => {
          if (m?.id) map.set(m.id, { ...m, _synced: Boolean(m._synced) });
        });
        firestoreMessages.forEach((m) => {
          if (m?.id) map.set(m.id, { ...(map.get(m.id) || {}), ...m });
        });
        dbMessages.forEach((m) => {
          if (m?.id) map.set(m.id, { ...(map.get(m.id) || {}), ...m, _synced: true });
        });

        let merged = Array.from(map.values());

        // Apply filters if any
        if (filters && Object.keys(filters).length > 0) {
          merged = merged.filter((item) => {
            for (const [key, value] of Object.entries(filters)) {
              if (value === undefined || value === null) continue;
              if (item[key] !== value) return false;
            }
            return true;
          });
        }

        merged.sort((a, b) => {
          const tA = new Date(a.created_at || a.created_date || 0).getTime();
          const tB = new Date(b.created_at || b.created_date || 0).getTime();
          return tA - tB;
        });

        return merged.slice(0, limit);
      },

      async deleteChat(chatId) {
        if (!chatId || typeof chatId !== 'string') return true;
        let validUserId = null;
        let user = null;
        try {
          user = await requireUser();
          validUserId = ensureValidUuid(user.id);
        } catch (_userErr) {
          // Guest session
        }

        // Clean all localStorage keys containing messages
        const matchingIds = [];
        try {
          const keysToClean = new Set([
            `washek_kael_messages_${validUserId || 'guest'}`,
            'washek_kael_messages_all',
            'washek_kael_messages_guest',
            'washek_kael_messages_athlete',
          ]);
          if (typeof localStorage !== 'undefined') {
            for (let i = 0; i < localStorage.length; i++) {
              const k = localStorage.key(i);
              if (k && k.startsWith('washek_kael_messages_')) {
                keysToClean.add(k);
              }
            }
          }

          keysToClean.forEach((storageKey) => {
            try {
              const existing = JSON.parse(localStorage.getItem(storageKey) || '[]');
              const filtered = existing.filter((m) => {
                const mChat = m.created_by || 'chat_initial';
                const matches = chatId === 'chat_initial' ? (mChat === 'chat_initial' || mChat === null) : mChat === chatId;
                if (matches && m?.id) matchingIds.push(m.id);
                return !matches;
              });
              localStorage.setItem(storageKey, JSON.stringify(filtered));
            } catch (_err) {
              // Ignore
            }
          });
        } catch (_err) {
          // Ignore localStorage delete errors
        }

        try {
          const activeSession = user?._isLocalVault ? null : await ensureSupabaseSessionReady();
          const authUid = ensureValidUuid(activeSession?.user?.id) || validUserId;
          let directDeleted = false;
          if (!user?._isLocalVault && activeSession?.user && !activeSession?._sdkNotSynced && authUid) {
            if (chatId === 'chat_initial') {
              const { error } = await supabase
                .from('kael_messages')
                .delete()
                .eq('user_id', authUid)
                .or('created_by.eq.chat_initial,created_by.is.null');
              if (!error) directDeleted = true;
            } else {
              const { error } = await supabase
                .from('kael_messages')
                .delete()
                .eq('user_id', authUid)
                .eq('created_by', chatId);
              if (!error) directDeleted = true;
            }
          }
          if (!directDeleted && matchingIds.length > 0) {
            await Promise.all(
              Array.from(new Set(matchingIds))
                .slice(0, 100)
                .map((mid) =>
                  callServerEntitySync('kael_messages', 'delete', {
                    id: mid,
                    preferredToken: activeSession?.access_token || '',
                  }).catch(() => null)
                )
            );
          }
        } catch (_dbErr) {
          // Ignore remote delete errors
        }

        return true;
      },

      async deleteDuplicateIds(ids = []) {
        if (!Array.isArray(ids) || ids.length === 0) return true;
        try {
          const activeSession = await ensureSupabaseSessionReady();
          const authUid = ensureValidUuid(activeSession?.user?.id);
          let directDeleted = false;
          if (activeSession?.user && !activeSession?._sdkNotSynced && authUid) {
            const { error } = await supabase
              .from('kael_messages')
              .delete()
              .eq('user_id', authUid)
              .in('id', ids.slice(0, 100));
            if (!error) directDeleted = true;
          }
          if (!directDeleted) {
            await Promise.all(
              ids.slice(0, 100).map((mid) =>
                callServerEntitySync('kael_messages', 'delete', {
                  id: mid,
                  preferredToken: activeSession?.access_token || '',
                }).catch(() => null)
              )
            );
          }
        } catch (_dbErr) {
          // Ignore duplicate prune error
        }
        return true;
      },
    },
  },

  storage: {
    uploadFile,
    deleteFile,
    cleanupOldAvatars,
    cleanupEphemeral,
    purgeUserFiles,
    createSignedUrl,
    createSignedUrls,
    resolveMediaUrl,
    getStoragePath,
  },

  ai: {
    invoke: invokeAI,
    stream: streamAI,
  },

  email: {
    send: sendEmail,
  },
};

export async function hydrateEntityRecordsBatch(table, remoteRows = [], validUserId = null) {
  if (!table || !Array.isArray(remoteRows)) return [];
  const deletedPhotoIds = table === 'progress_photos' ? getDeletedProgressPhotoSet() : null;
  const filteredRemote = deletedPhotoIds
    ? remoteRows.filter((item) => item?.id && !deletedPhotoIds.has(String(item.id)))
    : remoteRows.filter((item) => item?.id);

  for (const item of filteredRemote) {
    const cleanItem = { ...item };
    delete cleanItem._pendingRemoteSync;
    delete cleanItem._remoteSyncError;
    delete cleanItem._remoteSyncCode;
    if (table === 'progress_photos') {
      await storePhotoRecord(cleanItem).catch(() => {});
    }
    if (validUserId) {
      saveLocalEntityRecord(table, validUserId, cleanItem);
    }
    const rowUid = cleanItem.user_id ? ensureValidUuid(cleanItem.user_id) : null;
    if (rowUid && rowUid !== validUserId) {
      saveLocalEntityRecord(table, rowUid, cleanItem);
    }
  }
  return filteredRemote;
}

let inFlightEntityFlushPromise = null;

export async function flushPendingEntitySync() {
  if (typeof localStorage === 'undefined') return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  if (inFlightEntityFlushPromise) return inFlightEntityFlushPromise;

  inFlightEntityFlushPromise = (async () => {
    let user = null;
    let validUserId = null;
    try {
      user = await requireUser();
      validUserId = ensureValidUuid(user?.id);
    } catch {
      return;
    }

    // Flush any pending remote progress photo deletes first
    await flushPendingProgressPhotoDeletes(user, validUserId).catch(() => {});

    const tablesToSync = [
      'workout_programs',
      'workout_logs',
      'nutrition_entries',
      'movement_baselines',
      'saved_meals',
      'progress_photos',
      'kael_messages',
      'form_analyses',
      'weight_history',
    ];
    const seen = new Set();
    const pendingItems = [];

    for (const table of tablesToSync) {
      const records = getLocalEntityRecords(table, validUserId);
      for (const rec of records) {
        if (rec?.id && rec._pendingRemoteSync === true && !seen.has(`${table}:${rec.id}`)) {
          seen.add(`${table}:${rec.id}`);
          pendingItems.push({ table, record: rec });
        }
      }
    }

    // Also inspect Kael message local caches for unsynced messages
    try {
      const kaelKeys = new Set([
        `washek_kael_messages_${validUserId || 'guest'}`,
        'washek_kael_messages_all',
        'washek_kael_messages_guest',
      ]);
      for (const kKey of kaelKeys) {
        const rawK = localStorage.getItem(kKey);
        if (!rawK) continue;
        const arrK = JSON.parse(rawK);
        if (!Array.isArray(arrK)) continue;
        for (const msg of arrK) {
          if (
            msg?.id &&
            !msg._synced &&
            !msg.isStreaming &&
            !msg.isError &&
            typeof msg.content === 'string' &&
            msg.content.trim().length > 0 &&
            !seen.has(`kael_messages:${msg.id}`)
          ) {
            seen.add(`kael_messages:${msg.id}`);
            pendingItems.push({ table: 'kael_messages', record: msg, fromKaelCache: true });
          }
        }
      }
    } catch {
      // ignore kael cache scan error
    }

    // Also include IndexedDB-stored progress_photos that still have local idb:// photo_url or _pendingRemoteSync
    try {
      const idbPhotos = await getAllPhotoRecords();
      const deletedSet = getDeletedProgressPhotoSet();
      for (const pRec of idbPhotos) {
        if (!pRec?.id || deletedSet.has(String(pRec.id))) continue;
        const isLocalOnlyPhotoUrl =
          !pRec.photo_url ||
          String(pRec.photo_url).startsWith('idb://') ||
          String(pRec.photo_url).startsWith('data:');
        if ((pRec._pendingRemoteSync === true || isLocalOnlyPhotoUrl) && !seen.has(`progress_photos:${pRec.id}`)) {
          seen.add(`progress_photos:${pRec.id}`);
          pendingItems.push({ table: 'progress_photos', record: pRec });
        }
      }
    } catch {
      // ignore idb scan error
    }

    // Check active program fallback cache in case it never synced remotely or used a non-UUID wp- id
    try {
      const rawActive = localStorage.getItem('washek_active_program');
      if (rawActive) {
        const activeProg = JSON.parse(rawActive);
        if (activeProg?.id) {
          const isLegacyWpId = String(activeProg.id).startsWith('wp-');
          if ((activeProg._pendingRemoteSync === true || isLegacyWpId) && !seen.has(`workout_programs:${activeProg.id}`)) {
            seen.add(`workout_programs:${activeProg.id}`);
            pendingItems.push({ table: 'workout_programs', record: activeProg, fromActiveProg: true });
          }
        }
      }
    } catch {
      // ignore active program cache parse note
    }

    if (pendingItems.length === 0) return;

    const activeSession = await ensureSupabaseSessionReady().catch(() => null);
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    const processItem = async ({ table, record, fromActiveProg }) => {
      try {
        let workingRecord = { ...record };

        // Upload inline / IndexedDB progress photo binary to Supabase Storage before syncing the DB row
        if (table === 'progress_photos') {
          const rawUrl = String(workingRecord.photo_url || '');
          const needsBinaryUpload = !rawUrl || rawUrl.startsWith('idb://') || rawUrl.startsWith('data:');
          if (needsBinaryUpload && workingRecord.id) {
            try {
              const idbDataUrl = rawUrl.startsWith('data:') ? rawUrl : await getPhotoData(workingRecord.id);
              if (idbDataUrl && idbDataUrl.startsWith('data:')) {
                const resp = await fetch(idbDataUrl);
                const blob = await resp.blob();
                const ext = (blob.type && blob.type.split('/')[1]) || 'jpg';
                const uploadObj = new File([blob], `progress_${workingRecord.id}.${ext}`, {
                  type: blob.type || 'image/jpeg',
                });
                const uploaded = await uploadFile({ file: uploadObj, folder: 'progress-photos' });
                if (uploaded?.path) {
                  workingRecord.photo_url = uploaded.path;
                }
              }
            } catch {
              // If upload fails now, still sync metadata or retry next online event
            }
          }
        }

        const targetId =
          uuidRegex.test(String(workingRecord.id))
            ? String(workingRecord.id)
            : typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
              ? crypto.randomUUID()
              : ensureValidUuid(String(workingRecord.id));
        const cleanPayload = sanitizeForSupabase(table, {
          ...workingRecord,
          id: targetId,
          user_id: activeSession?.user?.id || validUserId || workingRecord.user_id,
        });

        let syncedRow = null;
        if (activeSession?.user?.id && !activeSession?._sdkNotSynced) {
          try {
            const { data, error } = await supabase
              .from(table)
              .upsert(cleanPayload, { onConflict: 'id' })
              .select()
              .maybeSingle();
            if (!error && data) syncedRow = data;
          } catch {
            // fallback to server sync below
          }
        }

        if (!syncedRow && SERVER_SYNC_TABLES.has(table)) {
          const synced = await callServerEntitySync(table, 'insert', {
            payload: cleanPayload,
            preferredToken: activeSession?.access_token || '',
          });
          if (synced?.success && synced?.data) {
            syncedRow = synced.data;
          }
        }

        if (syncedRow) {
          const cleanedMerged = { ...workingRecord, ...syncedRow };
          delete cleanedMerged._pendingRemoteSync;
          delete cleanedMerged._remoteSyncError;
          delete cleanedMerged._remoteSyncCode;
          if (table === 'kael_messages') {
            cleanedMerged._synced = true;
          }
          if (String(workingRecord.id) !== String(cleanedMerged.id)) {
            removeLocalEntityRecord(table, validUserId, workingRecord.id);
          }
          if (table === 'progress_photos') {
            await storePhotoRecord(cleanedMerged);
          }
          saveLocalEntityRecord(table, validUserId, cleanedMerged);
          if (fromActiveProg) {
            try {
              localStorage.setItem('washek_active_program', JSON.stringify(cleanedMerged));
            } catch {
              // ignore
            }
          }
        }
      } catch {
        // retry on next recovery/online/sync event
      }
    };

    const itemsToProcess = pendingItems.slice(0, 150);
    for (let i = 0; i < itemsToProcess.length; i += 4) {
      const batch = itemsToProcess.slice(i, i + 4);
      await Promise.all(batch.map(processItem));
    }
  })().finally(() => {
    inFlightEntityFlushPromise = null;
  });

  return inFlightEntityFlushPromise;
}

if (typeof window !== 'undefined') {
  window.addEventListener('washek_session_recovered', () => {
    flushPendingEntitySync().catch(() => {});
  });
  window.addEventListener('online', () => {
    flushPendingEntitySync().catch(() => {});
  });
}

export {
  requireUser,
  currentUser,
  getLocalEntityRecords,
  saveLocalEntityRecord,
  getAuthenticatedServerHeaders,
  applyRecoveredServerSession,
  getDeletedProgressPhotoSet,
};
