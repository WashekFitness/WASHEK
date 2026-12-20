/**
 * WASHEK subscription feature gates.
 *
 * Plans:
 * free < progress < performance < elite
 *
 * IMPORTANT:
 * Keep feature access centralized here.
 * UI components should use canAccess()/hasPlan() instead
 * of inventing their own subscription rules.
 */


export const PLAN_HIERARCHY = [
  'free',
  'progress',
  'performance',
  'elite',
];


/**
 * Monthly Kael message allowances.
 */
export const AI_MESSAGE_LIMITS = {
  free: 100,
  progress: 300,
  performance: 800,
  elite: 2000,
};


export const ACTIVE_SUBSCRIPTION_STATUSES = [
  'active',
  'trialing',
  'past_due',
];

export function isActiveSubscriptionStatus(status, graceUntil = undefined) {
  const normalized = String(status || '').toLowerCase().trim();
  if (normalized === 'active' || normalized === 'trialing') {
    return true;
  }
  if (normalized === 'past_due' || normalized === 'unpaid') {
    if (graceUntil === undefined || graceUntil === null || graceUntil === '') {
      return normalized === 'past_due';
    }
    const graceMs = Date.parse(String(graceUntil));
    return Number.isFinite(graceMs) && graceMs > Date.now();
  }
  return false;
}

/**
 * Resolve the effective subscription plan authoritatively.
 * Requires both a paid plan AND an active subscription_status ('active', 'trialing', or in-grace 'past_due'/'unpaid').
 * Missing, 'inactive', 'canceled', 'cancelled', 'paused', 'unpaid' (without grace), or 'expired' statuses ALWAYS resolve to 'free'.
 */
export function isExplicitlyCanceled(status, graceUntil = undefined) {
  const norm = String(status || '').toLowerCase().trim();
  if (['canceled', 'cancelled', 'incomplete_expired', 'expired'].includes(norm)) {
    return true;
  }
  if (norm === 'unpaid') {
    return !isActiveSubscriptionStatus('unpaid', graceUntil);
  }
  if (norm === 'past_due' && graceUntil !== undefined && graceUntil !== null && graceUntil !== '') {
    return !isActiveSubscriptionStatus('past_due', graceUntil);
  }
  return false;
}

/**
 * Resolve the effective subscription plan authoritatively.
 * Requires both a paid plan AND an active subscription_status ('active', 'trialing', or in-grace 'past_due'/'unpaid').
 */
export function resolveEffectivePlan(userOrPlan, explicitStatus, explicitGraceUntil) {
  if (userOrPlan && typeof userOrPlan === 'object') {
    const status =
      explicitStatus !== undefined
        ? explicitStatus
        : userOrPlan.subscription_status;
    const graceUntil =
      explicitGraceUntil !== undefined
        ? explicitGraceUntil
        : userOrPlan.subscription_grace_until;

    if (!isActiveSubscriptionStatus(status, graceUntil)) {
      return 'free';
    }

    const rawPlan =
      userOrPlan.subscription_plan ||
      userOrPlan.plan ||
      userOrPlan.tier ||
      userOrPlan.subscription_tier ||
      'free';

    return normalizePlan(rawPlan);
  }

  if (typeof userOrPlan === 'string' && userOrPlan.trim() !== '') {
    const normPlan = normalizePlan(userOrPlan);
    if (normPlan === 'free') {
      return 'free';
    }

    if (explicitStatus !== undefined) {
      return isActiveSubscriptionStatus(explicitStatus, explicitGraceUntil) ? normPlan : 'free';
    }

    try {
      if (typeof localStorage !== 'undefined') {
        const storedStatus = String(localStorage.getItem('washek_subscription_status') || '').toLowerCase().trim();
        const storedGrace = localStorage.getItem('washek_subscription_grace_until') || null;
        const storedUser = localStorage.getItem('washek_user');
        let parsed = null;
        if (storedUser) {
          try {
            parsed = JSON.parse(storedUser);
          } catch {
            parsed = null;
          }
        }
        const activeReceipt = getRedirectUpgradeReceipt(parsed);
        if (isExplicitlyCanceled(storedStatus, parsed?.subscription_grace_until || storedGrace) && !activeReceipt) {
          return 'free';
        }
        if (parsed && typeof parsed === 'object') {
          const parsedStatus = String(parsed.subscription_status || storedStatus || '').toLowerCase().trim();
          const parsedGrace = parsed.subscription_grace_until ?? storedGrace;
          if (isExplicitlyCanceled(parsedStatus, parsedGrace) && !activeReceipt) {
            return 'free';
          }
          if (isActiveSubscriptionStatus(parsedStatus, parsedGrace)) {
            const parsedPlan = normalizePlan(
              parsed.subscription_plan ||
              parsed.plan ||
              parsed.tier ||
              parsed.subscription_tier ||
              'free'
            );
            return getPlanRank(parsedPlan) >= getPlanRank(normPlan) ? parsedPlan : normPlan;
          }
          return 'free';
        }
        return normPlan;
      }
    } catch {
      return normPlan;
    }

    return normPlan;
  }

  // Fallback when caller passed null/undefined: strictly require active status in localStorage / stored user
  try {
    if (typeof localStorage !== 'undefined') {
      const storedStatus = String(localStorage.getItem('washek_subscription_status') || '').toLowerCase().trim();
      const storedGrace = localStorage.getItem('washek_subscription_grace_until') || null;
      const storedUser = localStorage.getItem('washek_user');
      if (storedUser) {
        const parsed = JSON.parse(storedUser);
        if (parsed && typeof parsed === 'object') {
          const userStatus = parsed.subscription_status || storedStatus;
          const userGrace = parsed.subscription_grace_until ?? storedGrace;
          if (!isActiveSubscriptionStatus(userStatus, userGrace)) {
            return 'free';
          }
          const p =
            parsed.subscription_plan ||
            parsed.plan ||
            parsed.tier ||
            parsed.subscription_tier ||
            'free';
          return normalizePlan(p);
        }
      }
      if (!isActiveSubscriptionStatus(storedStatus, storedGrace)) {
        return 'free';
      }
      if (isActiveSubscriptionStatus(storedStatus, storedGrace)) {
        const storedPlan = localStorage.getItem('washek_subscription_plan');
        return normalizePlan(storedPlan);
      }
    }
  } catch {
    // Storage access fallback
  }

  return 'free';
}

/**
 * Normalize subscription fields on any cached/loaded user object so inactive/canceled/unpaid
 * accounts can never retain stale paid tier fields.
 */
export function enforceUserSubscriptionState(userObj) {
  if (!userObj || typeof userObj !== 'object') return userObj;
  const rawStatus = String(userObj.subscription_status || '').toLowerCase().trim();
  const effectiveStatus = rawStatus || 'inactive';
  const graceUntil = userObj.subscription_grace_until || null;
  const activeWithinGrace = isActiveSubscriptionStatus(effectiveStatus, graceUntil);
  const effectivePlan = activeWithinGrace
    ? normalizePlan(
        userObj.subscription_plan ||
          userObj.plan ||
          userObj.tier ||
          userObj.subscription_tier ||
          'free'
      )
    : 'free';

  const normalizedStatus =
    effectivePlan === 'free'
      ? (effectiveStatus === 'past_due' && !activeWithinGrace
          ? 'unpaid'
          : (activeWithinGrace ? 'inactive' : effectiveStatus))
      : effectiveStatus;

  return {
    ...userObj,
    plan: effectivePlan,
    tier: effectivePlan,
    subscription_plan: effectivePlan,
    subscription_tier: effectivePlan,
    subscription_status: normalizedStatus,
    subscription_grace_until: activeWithinGrace ? graceUntil : null,
  };
}

/**
 * Synchronize legacy localStorage subscription keys with a resolved user object
 * so components/API helpers reading those keys stay consistent.
 */
export function syncSubscriptionStorageKeys(userObj) {
  if (!userObj || typeof userObj !== 'object' || typeof localStorage === 'undefined') return;
  try {
    const plan = resolveEffectivePlan(userObj);
    const status = String(userObj.subscription_status || '').toLowerCase().trim();
    const graceUntil = userObj.subscription_grace_until || null;
    if (plan !== 'free' && isActiveSubscriptionStatus(status, graceUntil)) {
      localStorage.setItem('washek_subscription_plan', plan);
      localStorage.setItem('washek_subscription_status', status);
      if (graceUntil) {
        localStorage.setItem('washek_subscription_grace_until', String(graceUntil));
      } else {
        localStorage.removeItem('washek_subscription_grace_until');
      }
      localStorage.removeItem('washek_subscription_cancelled_at');
    } else if (isExplicitlyCanceled(status, graceUntil) || status === 'inactive') {
      localStorage.removeItem('washek_subscription_plan');
      localStorage.removeItem('washek_subscription_grace_until');
      localStorage.setItem('washek_subscription_status', status || 'inactive');
    }
  } catch {
    // ignore storage write error
  }
}

/**
 * Merge two user objects while preserving whichever has the higher verified
 * active subscription tier (when both belong to the same account).
 */
export function pickHighestEffectiveUser(primaryUser, secondaryUser) {
  if (primaryUser && secondaryUser) {
    const emailA = primaryUser?.email ? String(primaryUser.email).toLowerCase().trim() : '';
    const emailB = secondaryUser?.email ? String(secondaryUser.email).toLowerCase().trim() : '';
    if (emailA && emailB && emailA !== emailB) {
      return secondaryUser;
    }
    const rankA = getPlanRank(resolveEffectivePlan(primaryUser));
    const rankB = getPlanRank(resolveEffectivePlan(secondaryUser));
    return rankA >= rankB
      ? { ...secondaryUser, ...primaryUser }
      : { ...primaryUser, ...secondaryUser };
  }
  return primaryUser || secondaryUser || null;
}


/**
 * Return true when the user's plan is equal to or higher
 * than the required plan.
 */
export function hasPlan(
  userPlan,
  requiredPlan
) {
  const normalizedUserPlan = resolveEffectivePlan(userPlan);
  const normalizedRequiredPlan = normalizePlan(requiredPlan);

  const userIndex =
    PLAN_HIERARCHY.indexOf(
      normalizedUserPlan
    );

  const requiredIndex =
    PLAN_HIERARCHY.indexOf(
      normalizedRequiredPlan
    );

  if (
    userIndex < 0 ||
    requiredIndex < 0
  ) {
    return false;
  }

  return (
    userIndex >=
    requiredIndex
  );
}


/**
 * Central feature map.
 *
 * FREE
 * ─────────────────────────────────────────────────────────
 * live_workout
 *
 * PROGRESS
 * ────────────────────────────────────────────────────────
 * snap_food
 * scan_barcode
 * progress_photos
 * custom_workout_adjustments
 * advanced_macro_tracking
 *
 * PERFORMANCE
 * ────────────────────────────────────────────────────────
 * ai_body_analysis
 * workout_analytics
 * nutrition_insights
 *
 * ELITE
 * ────────────────────────────────────────────────────────
 * elite_realtime_adjustments
 * live_workout_adjustments
 * form_analysis
 * kael_elite_tips
 * deep_recovery_insights
 * progress_graph
 */
export const FEATURE_PLANS = {

  /*
   * ========================================================
   * PROGRESS
   * ========================================================
   */

  /**
   * AI food-photo scanning.
   */
  snap_food:
    'progress',

  /**
   * Nutrition-label/package scanning.
   */
  scan_barcode:
    'progress',

  /**
   * Compare progress photos side by side.
   */
  progress_photos:
    'progress',

  /**
   * Adaptive programming — Kael learns from your workout edits
   * and post-workout check-ins to calibrate progression.
   */
  adaptive_programming:
    'progress',

  /**
   * Manually edit programmed workouts.
   *
   * This is the custom workout editor in WeeklyPlan.
   */
  custom_workout_adjustments:
    'progress',

  /**
   * Workout-adaptive calorie & macro fueling (beyond basic daily macro logging & targets).
   */
  advanced_macro_tracking:
    'progress',


  /*
   * ========================================================
   * PERFORMANCE
   * ========================================================
   */

  /**
   * AI body-fat estimate from progress photos.
   */
  ai_body_analysis:
    'performance',

  /**
   * Detailed workout-performance analytics.
   */
  workout_analytics:
    'performance',

  /**
   * AI-assisted nutrition insights and recommendations.
   */
  nutrition_insights:
    'performance',


  /*
   * ========================================================
   * ELITE
   * ========================================================
   */

  /**
   * Canonical name for Elite real-time workout adjustments.
   */
  elite_realtime_adjustments:
    'elite',

  /**
   * Backward-compatible alias used by LiveWorkout.
   *
   * LiveWorkout currently checks this feature name directly.
   * Keep both names pointing to Elite so the feature remains
   * correctly gated without changing the working tracker.
   */
  live_workout_adjustments:
    'elite',

  /**
   * AI video-based movement/form analysis.
   */
  form_analysis:
    'elite',

  /**
   * Personalized advanced coaching tips.
   */
  kael_elite_tips:
    'elite',

  /**
   * Deeper fatigue, recovery and deload guidance.
   */
  deep_recovery_insights:
    'elite',

  /**
   * Advanced progress graphing/comparison.
   */
  progress_graph:
    'elite',


  /*
   * ========================================================
   * FREE
   * ========================================================
   */

  /**
   * Basic workout tracking is free for everyone.
   *
   * This includes:
   * - starting workouts
   * - tracking sets
   * - tracking reps
   * - using the rest timer
   * - saving workout logs
   * - viewing My Maxes
   *
   * It does NOT unlock Elite's AI workout adjustments.
   */
  live_workout:
    'free',
};


/**
 * Check whether a user can access a named feature.
 */
export function canAccess(
  userPlan,
  feature
) {
  const requiredPlan =
    FEATURE_PLANS[
      feature
    ];

  if (!requiredPlan) {
    return false;
  }

  return hasPlan(
    userPlan,
    requiredPlan
  );
}


/**
 * Get the monthly Kael message allowance.
 */
export function getPlanAiLimit(
  plan
) {
  const normalizedPlan =
    String(
      plan || 'free'
    )
      .toLowerCase()
      .trim();

  return (
    AI_MESSAGE_LIMITS[
      normalizedPlan
    ] ??
    AI_MESSAGE_LIMITS.free
  );
}


/**
 * Return the user's normalized plan name.
 *
 * Useful when UI/API data may contain unexpected casing.
 */
export function normalizePlan(
  plan
) {
  const normalized =
    String(
      plan || 'free'
    )
      .toLowerCase()
      .trim();

  return PLAN_HIERARCHY.includes(
    normalized
  )
    ? normalized
    : 'free';
}


export const PLAN_LABELS = {
  free: 'Free',
  progress: 'Progress',
  performance: 'Performance',
  elite: 'Elite',
};

/**
 * Return a human-readable plan name.
 */
export function getPlanLabel(
  plan
) {
  const normalized =
    normalizePlan(
      plan
    );

  return (
    PLAN_LABELS[
      normalized
    ] ||
    'Free'
  );
}

/**
 * Centrally applies a subscription upgrade across all client state,
 * local storage caches, and fires window notification events so all
 * UI components unlock instantly.
 */
const RECENT_UPGRADE_KEY = 'washek_recent_upgrade';
const REDIRECT_RECEIPT_KEY = 'washek_redirect_upgrade_receipt';
const REDIRECT_RECEIPT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export function getPlanRank(plan) {
  const idx = PLAN_HIERARCHY.indexOf(normalizePlan(plan));
  return idx >= 0 ? idx : 0;
}

export function getRecentUpgradeGrace() {
  clearRecentUpgradeGrace();
  return null;
}

export function clearRecentUpgradeGrace() {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(RECENT_UPGRADE_KEY);
  } catch {
    // ignore
  }
}

export function setRedirectUpgradeReceipt(plan, status = 'active', details = {}) {
  if (typeof localStorage === 'undefined') return null;
  const normPlan = normalizePlan(plan);
  const normStatus = String(status || 'active').toLowerCase().trim();
  const graceUntil = details?.graceUntil || null;
  if (normPlan === 'free' || !isActiveSubscriptionStatus(normStatus, graceUntil)) {
    return null;
  }
  const parsedTs = Number(details?.timestamp);
  const receipt = {
    plan: normPlan,
    status: normStatus,
    graceUntil,
    timestamp: Number.isFinite(parsedTs) && parsedTs > 0 ? parsedTs : Date.now(),
    verifiedBy: details?.verifiedBy || 'stripe_redirect',
  };
  try {
    localStorage.setItem(REDIRECT_RECEIPT_KEY, JSON.stringify(receipt));
  } catch {
    // ignore storage errors
  }
  return receipt;
}

export function clearRedirectUpgradeReceipt() {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(REDIRECT_RECEIPT_KEY);
  } catch {
    // ignore
  }
}

export function getRedirectUpgradeReceipt(profileOrCancelInfo = null) {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(REDIRECT_RECEIPT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const plan = normalizePlan(parsed?.plan);
    const status = String(parsed?.status || 'active').toLowerCase().trim();
    const graceUntil = parsed?.graceUntil || null;
    const ts = Number(parsed?.timestamp || 0);

    if (plan === 'free' || !isActiveSubscriptionStatus(status, graceUntil) || !ts) {
      clearRedirectUpgradeReceipt();
      return null;
    }

    if (Date.now() - ts > REDIRECT_RECEIPT_MAX_AGE_MS) {
      clearRedirectUpgradeReceipt();
      return null;
    }

    // Invalidate if user canceled either locally OR in Postgres AFTER this receipt was issued
    const localCancelIso = localStorage.getItem('washek_subscription_cancelled_at');
    const dbCancelIso =
      profileOrCancelInfo && typeof profileOrCancelInfo === 'object'
        ? profileOrCancelInfo.subscription_cancelled_at || null
        : typeof profileOrCancelInfo === 'string'
          ? profileOrCancelInfo
          : null;

    const dbUpdatedIso =
      profileOrCancelInfo && typeof profileOrCancelInfo === 'object'
        ? profileOrCancelInfo.subscription_updated_at || null
        : null;
    const dbStatus =
      profileOrCancelInfo && typeof profileOrCancelInfo === 'object'
        ? String(profileOrCancelInfo.subscription_status || '').toLowerCase().trim()
        : '';
    const dbGrace =
      profileOrCancelInfo && typeof profileOrCancelInfo === 'object'
        ? profileOrCancelInfo.subscription_grace_until || null
        : null;

    const localCancelMs = localCancelIso ? Date.parse(localCancelIso) : 0;
    const dbCancelMs = dbCancelIso ? Date.parse(String(dbCancelIso)) : 0;
    const dbUpdatedMs = dbUpdatedIso ? Date.parse(String(dbUpdatedIso)) : 0;

    if (
      (localCancelMs && localCancelMs > ts) ||
      (dbCancelMs && dbCancelMs > ts) ||
      (isExplicitlyCanceled(dbStatus, dbGrace) && (!dbUpdatedMs || dbUpdatedMs >= ts))
    ) {
      clearRedirectUpgradeReceipt();
      return null;
    }

    return {
      plan,
      status,
      graceUntil,
      timestamp: ts,
      verifiedBy: parsed?.verifiedBy || 'stripe_redirect',
    };
  } catch {
    return null;
  }
}

export const TRIAL_FIELD_BY_PLAN = {
  progress: 'trial_used_progress',
  performance: 'trial_used_performance',
  elite: 'trial_used_elite',
};

export function hasUsedTrialForPlan(planKey, userObj = null, extraTrialMap = null) {
  const norm = normalizePlan(planKey);
  if (norm === 'free') return false;
  if (extraTrialMap && typeof extraTrialMap === 'object' && extraTrialMap[norm] === true) {
    return true;
  }
  const field = TRIAL_FIELD_BY_PLAN[norm];
  if (userObj && typeof userObj === 'object') {
    if (field && userObj[field] === true) return true;
    const rawUserPlan = normalizePlan(
      userObj.subscription_plan || userObj.plan || userObj.tier || userObj.subscription_tier || 'free'
    );
    if (rawUserPlan === norm) return true;
  }
  try {
    if (typeof localStorage !== 'undefined') {
      if (localStorage.getItem(`washek_trial_used_${norm}`) === 'true') {
        return true;
      }
    }
  } catch {
    // ignore storage errors
  }
  return false;
}

export function applySubscriptionUpgrade(plan, status = 'active', details = {}) {
  const normPlan = normalizePlan(plan);
  const normStatus = String(status || 'active').toLowerCase().trim();
  const graceUntil = details?.graceUntil || null;
  const isActive = isActiveSubscriptionStatus(normStatus, graceUntil);
  if (normPlan === 'free' || !isActive) return 'free';

  try {
    localStorage.setItem('washek_subscription_plan', normPlan);
    localStorage.setItem('washek_subscription_status', normStatus);
    if (graceUntil) {
      localStorage.setItem('washek_subscription_grace_until', String(graceUntil));
    } else {
      localStorage.removeItem('washek_subscription_grace_until');
    }
    localStorage.removeItem('washek_subscription_cancelled_at');
    localStorage.removeItem(RECENT_UPGRADE_KEY);
    localStorage.setItem('washek_has_used_trial', 'true');
    localStorage.setItem(`washek_trial_used_${normPlan}`, 'true');

    if (details?.dbConfirmed) {
      clearRedirectUpgradeReceipt();
    } else if (details?.persistReceipt) {
      setRedirectUpgradeReceipt(normPlan, normStatus, details);
    }

    const storedUser = localStorage.getItem('washek_user');
    let userObj = {};
    if (storedUser) {
      try {
        userObj = JSON.parse(storedUser) || {};
      } catch (_parseErr) {
        // ignore parse error
      }
    }

    userObj.subscription_plan = normPlan;
    userObj.subscription_status = normStatus;
    userObj.subscription_grace_until = graceUntil;
    userObj.tier = normPlan;
    userObj.plan = normPlan;
    userObj.subscription_tier = normPlan;
    userObj.has_used_trial = true;
    userObj.trial_used = true;
    const trialCol = TRIAL_FIELD_BY_PLAN[normPlan];
    if (trialCol) userObj[trialCol] = true;
    delete userObj.subscription_cancelled_at;

    localStorage.setItem('washek_user', JSON.stringify(userObj));
  } catch (err) {
    console.debug('[subscription] LocalStorage upgrade sync note:', err);
  }

  // Dispatch global events for instant reactive UI updates
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('washek_subscription_updated', {
        detail: {
          plan: normPlan,
          status: normStatus,
          graceUntil,
          ...details,
        },
      })
    );
    window.dispatchEvent(
      new CustomEvent('washek_user_changed', {
        detail: {
          subscription_plan: normPlan,
          subscription_status: normStatus,
          subscription_grace_until: graceUntil,
        },
      })
    );
  }

  return normPlan;
}

/**
 * Centrally applies a subscription cancellation across all client state,
 * cleans up local storage/session/cookie caches, and fires window notification events so all
 * UI components update to Free plan immediately.
 */
export function applySubscriptionCancellation(details = {}) {
  const cancelledAt = new Date().toISOString();
  const nextStatus = String(details?.status || 'canceled').toLowerCase().trim() || 'canceled';
  try {
    const prevStoredPlan = normalizePlan(localStorage.getItem('washek_subscription_plan') || 'free');
    const storedUser = localStorage.getItem('washek_user');
    let userObj = {};
    if (storedUser) {
      try {
        userObj = JSON.parse(storedUser) || {};
      } catch (_parseErr) {
        // ignore parse error
      }
    }

    const canceledPlan = normalizePlan(
      details?.plan || userObj.subscription_plan || userObj.plan || prevStoredPlan
    );

    localStorage.removeItem('washek_subscription_plan');
    localStorage.removeItem('washek_subscription_grace_until');
    localStorage.removeItem(RECENT_UPGRADE_KEY);
    localStorage.removeItem(REDIRECT_RECEIPT_KEY);
    localStorage.removeItem('washek_pending_checkout_plan');
    localStorage.removeItem('washek_pending_checkout_session_id');
    localStorage.removeItem('washek_pending_checkout_started_at');
    localStorage.removeItem('washek_subscription_success_event');
    localStorage.setItem('washek_subscription_status', nextStatus);
    localStorage.setItem('washek_subscription_cancelled_at', cancelledAt);
    localStorage.setItem('washek_has_used_trial', 'true');
    if (canceledPlan !== 'free') {
      localStorage.setItem(`washek_trial_used_${canceledPlan}`, 'true');
    }

    const serverMap = details?.trialUsedByPlan;
    if (serverMap && typeof serverMap === 'object') {
      for (const p of ['progress', 'performance', 'elite']) {
        if (serverMap[p]) {
          localStorage.setItem(`washek_trial_used_${p}`, 'true');
          userObj[TRIAL_FIELD_BY_PLAN[p]] = true;
        }
      }
    }

    try {
      sessionStorage.removeItem('washek_pending_checkout_plan');
      sessionStorage.removeItem('washek_pending_checkout_session_id');
      sessionStorage.removeItem('washek_pending_checkout_started_at');
    } catch {
      // ignore sessionStorage error
    }

    if (typeof document !== 'undefined') {
      document.cookie = 'washek_pending_checkout_plan=; path=/; max-age=0;';
    }

    userObj.subscription_plan = 'free';
    userObj.subscription_status = nextStatus;
    userObj.subscription_grace_until = null;
    userObj.tier = 'free';
    userObj.plan = 'free';
    userObj.subscription_tier = 'free';
    userObj.stripe_subscription_id = null;
    userObj.stripe_price_id = null;
    userObj.has_used_trial = true;
    userObj.trial_used = true;
    if (canceledPlan !== 'free' && TRIAL_FIELD_BY_PLAN[canceledPlan]) {
      userObj[TRIAL_FIELD_BY_PLAN[canceledPlan]] = true;
    }
    userObj.subscription_cancelled_at = cancelledAt;

    localStorage.setItem('washek_user', JSON.stringify(userObj));
  } catch (err) {
    console.debug('[subscription] LocalStorage cancellation sync note:', err);
  }

  // Dispatch global events for instant reactive UI updates
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('washek_subscription_updated', {
        detail: {
          plan: 'free',
          status: nextStatus,
          graceUntil: null,
          ...details,
        },
      })
    );
    window.dispatchEvent(
      new CustomEvent('washek_user_changed', {
        detail: {
          subscription_plan: 'free',
          subscription_status: nextStatus,
          subscription_grace_until: null,
        },
      })
    );
  }

  return 'free';
}
