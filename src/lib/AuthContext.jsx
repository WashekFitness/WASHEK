import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';

import {
  supabase,
  readNativeSupabaseStorageSession,
  refreshSupabaseSessionLocked,
  syncClientSessionSafely,
} from '@/lib/supabase';
import {
  supabaseApi,
  broadcastProfileSync,
  flushPendingEntitySync,
  invalidateCurrentUserCache,
  resetClientAccountState,
  isUserMarkedOnboarded,
  markUserOnboarded,
  clearUserOnboardedMark,
  setSignupOnboardingPending,
  clearSignupOnboardingPending,
  isSignupOnboardingPending,
} from '@/lib/supabaseApi';
import { isLogo } from '@/lib/avatarUtils';
import { clearAllPhotoData } from '@/lib/photoDb';
import { queryClientInstance } from '@/lib/query-client';
import { evaluateSignupDob } from '@/lib/ageValidation';
import {
  enforceUserSubscriptionState,
  isActiveSubscriptionStatus,
  normalizePlan,
  getPlanRank,
  getRedirectUpgradeReceipt,
  applySubscriptionUpgrade,
  applySubscriptionCancellation,
  syncSubscriptionStorageKeys,
} from '@/lib/subscription';
import { fetchServerEntitlement } from '@/lib/stripeCheckout';
import { getCachedMessageStats } from '@/lib/messageLimit';
import { markNewAccountForQuickStart } from '@/lib/quickStartTutorial';
import { hydrateUserAccountData, resetSyncManagerState } from '@/lib/syncManager';
import { kaelStore } from '@/lib/kaelStore';

function preserveMonthlyKaelCount(nextUser, prevUser = null) {
  if (!nextUser || typeof nextUser !== 'object') return nextUser;
  try {
    const stats = getCachedMessageStats(nextUser);
    const sameUserPrev =
      prevUser &&
      ((prevUser.email && nextUser.email && String(prevUser.email).toLowerCase().trim() === String(nextUser.email).toLowerCase().trim()) ||
        (prevUser.id && nextUser.id && prevUser.id === nextUser.id));
    const prevSameMonth =
      sameUserPrev && prevUser?.kael_msg_month === stats.monthKey
        ? Math.max(0, Number(prevUser?.kael_msg_count || 0))
        : 0;
    const nextSameMonth =
      nextUser?.kael_msg_month === stats.monthKey
        ? Math.max(0, Number(nextUser?.kael_msg_count || 0))
        : 0;
    const mergedCount = Math.max(stats.used, prevSameMonth, nextSameMonth);
    return {
      ...nextUser,
      kael_msg_count: mergedCount,
      kael_msg_month: stats.monthKey,
    };
  } catch {
    return nextUser;
  }
}

const AuthContext = createContext(null);

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(() => {
    try {
      const tok = localStorage.getItem('washek_auth_token') || '';
      if (tok.startsWith('vault_tok_') || tok.startsWith('washek_sess_')) {
        localStorage.removeItem('washek_auth_token');
        localStorage.removeItem('washek_user');
        return null;
      }
      const saved = localStorage.getItem('washek_user');
      if (!saved) return null;
      let parsed = enforceUserSubscriptionState(JSON.parse(saved));
      let modified = false;
      if (parsed && isLogo(parsed.avatar_url)) {
        parsed.avatar_url = null;
        parsed.photo_url = null;
        modified = true;
      }
      if (parsed) {
        const receipt = getRedirectUpgradeReceipt(parsed);
        const parsedActive = isActiveSubscriptionStatus(parsed.subscription_status);
        const parsedRank = parsedActive ? getPlanRank(parsed.subscription_plan) : 0;
        const receiptRank = receipt ? getPlanRank(receipt.plan) : 0;
        if (receipt && (!parsedActive || receiptRank > parsedRank)) {
          parsed = {
            ...parsed,
            subscription_plan: receipt.plan,
            subscription_status: receipt.status,
            plan: receipt.plan,
            tier: receipt.plan,
            subscription_tier: receipt.plan,
          };
          modified = true;
        } else if (!parsedActive) {
          try {
            localStorage.removeItem('washek_subscription_plan');
          } catch (_err) {
            // ignore
          }
          modified = true;
        }
      }
      if (parsed && modified) {
        try {
          localStorage.setItem('washek_user', JSON.stringify(parsed));
        } catch (_err) {
          // Ignore local storage write error
        }
      }
      return parsed;
    } catch {
      return null;
    }
  });

  const [isAuthenticated, setIsAuthenticated] = useState(() => {
    try {
      const tok = localStorage.getItem('washek_auth_token') || '';
      if (tok.startsWith('vault_tok_') || tok.startsWith('washek_sess_')) return false;
      return !!localStorage.getItem('washek_user');
    } catch {
      return false;
    }
  });

  const [isLoadingAuth, setIsLoadingAuth] = useState(() => {
    try {
      const tok = localStorage.getItem('washek_auth_token') || '';
      if (tok.startsWith('vault_tok_') || tok.startsWith('washek_sess_')) return true;
      return !localStorage.getItem('washek_user');
    } catch {
      return true;
    }
  });

  const [isLoadingPublicSettings] = useState(false);
  const [authError, setAuthError] = useState(null);
  const [authChecked, setAuthChecked] = useState(() => {
    try {
      const tok = localStorage.getItem('washek_auth_token') || '';
      if (tok.startsWith('vault_tok_') || tok.startsWith('washek_sess_')) return false;
      return !!localStorage.getItem('washek_user');
    } catch {
      return false;
    }
  });
  const [appPublicSettings] = useState(null);
  const [signupOnboardingPending, setSignupOnboardingPendingState] = useState(() =>
    isSignupOnboardingPending(null)
  );

  const completeSignupOnboarding = useCallback(() => {
    clearSignupOnboardingPending();
    setSignupOnboardingPendingState(false);
  }, []);

  // Safety timeout: Never let auth loading block the app for more than 800ms
  useEffect(() => {
    const safetyTimer = setTimeout(() => {
      setIsLoadingAuth(false);
      setAuthChecked(true);
    }, 800);

    return () => clearTimeout(safetyTimer);
  }, []);

  // Format Supabase user into standard app athlete profile
  const formatAthleteUser = useCallback((supaUser, profileData = {}) => {
    if (!supaUser) return null;
    const meta = supaUser.user_metadata || {};
    const firstName = profileData.first_name || meta.first_name || '';
    const lastName = profileData.last_name || meta.last_name || '';
    const fullName =
      profileData.full_name ||
      meta.full_name ||
      [firstName, lastName].filter(Boolean).join(' ') ||
      supaUser.email?.split('@')[0] ||
      'Athlete';

    const metaAvatarTs = meta.avatar_updated_at ? new Date(meta.avatar_updated_at).getTime() : 0;
    const profUpdatedTs = profileData.updated_at ? new Date(profileData.updated_at).getTime() : 0;
    const hasProfileAvatar = Object.prototype.hasOwnProperty.call(profileData, 'avatar_url');
    const hasMetaAvatar = Object.prototype.hasOwnProperty.call(meta, 'avatar_url');
    let rawAvatar = null;
    if (hasMetaAvatar && metaAvatarTs > profUpdatedTs) {
      rawAvatar = meta.avatar_url;
    } else if (hasProfileAvatar && profileData.avatar_url !== undefined) {
      rawAvatar = profileData.avatar_url;
    } else if (hasMetaAvatar) {
      rawAvatar = meta.avatar_url;
    }
    const cleansedAvatar = rawAvatar && !isLogo(rawAvatar) ? rawAvatar : null;

    const mergedMeta = {};
    for (const key of [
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
      'birth_year',
      'dob',
      'ai_photo_consent_at',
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
    ]) {
      if (profileData[key] !== undefined && profileData[key] !== null) {
        mergedMeta[key] = profileData[key];
      } else if (meta[key] !== undefined && meta[key] !== null) {
        mergedMeta[key] = meta[key];
      }
    }
    const metaSettingsTs = meta.settings_updated_at ? new Date(meta.settings_updated_at).getTime() : 0;
    if (metaSettingsTs >= profUpdatedTs) {
      for (const sk of ['theme', 'country', 'language', 'unit', 'manual_rest_days', 'settings_updated_at']) {
        if (meta[sk] !== undefined && meta[sk] !== null) {
          mergedMeta[sk] = meta[sk];
        }
      }
    }

    return enforceUserSubscriptionState({
      ...mergedMeta,
      ...profileData,
      ...mergedMeta,
      id: supaUser.id,
      email: supaUser.email || meta.email || '',
      first_name: firstName,
      last_name: lastName,
      full_name: fullName,
      role: profileData.role || meta.role || 'athlete',
      subscription_plan: profileData.subscription_plan || profileData.plan || 'free',
      subscription_status: profileData.subscription_status || 'inactive',
      avatar_url: cleansedAvatar,
      photo_url: cleansedAvatar,
      onboarded: profileData.onboarded ?? meta.onboarded ?? false,
      created_at: profileData.created_at || supaUser.created_at || new Date().toISOString(),
    });
  }, []);

  const loadSessionInFlightRef = useRef(null);
  const lastLoadedTokenRef = useRef('');
  const explicitSignOutRef = useRef(false);
  const bridgedJwtRef = useRef('');

  const ensureServerSessionBridge = useCallback(async (session) => {
    const accessTok = session?.access_token || '';
    if (
      !accessTok ||
      accessTok.startsWith('vault_tok_') ||
      accessTok.startsWith('washek_sess_') ||
      accessTok.split('.').length !== 3
    ) {
      return;
    }
    const existingSrv = (() => {
      try {
        return localStorage.getItem('washek_srv_session') || '';
      } catch {
        return '';
      }
    })();
    if (existingSrv && bridgedJwtRef.current === accessTok) {
      return;
    }
    bridgedJwtRef.current = accessTok;
    try {
      const res = await fetch('/api/auth/refresh-supabase-session', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessTok}`,
          ...(existingSrv ? { 'x-washek-server-session': existingSrv } : {}),
        },
        body: JSON.stringify({
          email: session?.user?.email || undefined,
          userId: session?.user?.id || undefined,
          refreshToken: session?.refresh_token || undefined,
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
    } catch {
      // non-fatal bridge error
    }
  }, []);

  // Load user from Supabase session (deduplicated across concurrent mounts/events)
  const loadSupabaseSessionUser = useCallback(() => {
    if (loadSessionInFlightRef.current) {
      return loadSessionInFlightRef.current;
    }
    const promise = (async () => {
    try {
      const storedToken = (() => {
        try {
          return localStorage.getItem('washek_auth_token') || '';
        } catch {
          return '';
        }
      })();
      const storedUserObj = (() => {
        try {
          const raw = localStorage.getItem('washek_user');
          return raw ? JSON.parse(raw) : null;
        } catch {
          return null;
        }
      })();
      const storedEmail = storedUserObj?.email ? String(storedUserObj.email).toLowerCase().trim() : '';
      const isVaultTok =
        storedToken.startsWith('vault_tok_') || storedToken.startsWith('washek_sess_');

      if (isVaultTok) {
        try {
          localStorage.removeItem('washek_auth_token');
          localStorage.removeItem('washek_user');
        } catch {
          // ignore
        }
      }

      let session = null;
      try {
        const { data } = await supabase.auth.getSession();
        const sEmail = data?.session?.user?.email
          ? String(data.session.user.email).toLowerCase().trim()
          : '';
        if (!storedEmail || !sEmail || sEmail === storedEmail) {
          session = data?.session || null;
        }
      } catch (_sErr) {
        // session query note
      }

      // If no active session but genuine JWT/refresh tokens are in localStorage, attempt recovery or refresh
      if (!session) {
        const nativeSession = readNativeSupabaseStorageSession();
        const nativeEmail = nativeSession?.user?.email
          ? String(nativeSession.user.email).toLowerCase().trim()
          : '';
        const token =
          storedToken && !isVaultTok
            ? storedToken
            : (!storedEmail || !nativeEmail || nativeEmail === storedEmail)
              ? nativeSession?.access_token || ''
              : '';
        const refreshToken =
          localStorage.getItem('washek_refresh_token') ||
          (!isVaultTok && (!storedEmail || !nativeEmail || nativeEmail === storedEmail)
            ? nativeSession?.refresh_token
            : '') ||
          '';

        if (!isVaultTok && refreshToken) {
          if (token && !token.startsWith('vault_tok_') && !token.startsWith('washek_sess_')) {
            try {
              session = await syncClientSessionSafely({
                access_token: token,
                refresh_token: refreshToken,
              });
            } catch (_rErr) {
              // recovery note
            }
          }
          if (!session?.access_token) {
            session = await refreshSupabaseSessionLocked(refreshToken);
          }
        }

        if (!session?.access_token && !isVaultTok && !explicitSignOutRef.current && storedUserObj?.email) {
          const srvTok = (() => {
            try {
              return localStorage.getItem('washek_srv_session') || '';
            } catch {
              return '';
            }
          })();
          const isJwtToken = Boolean(storedToken && !isVaultTok && storedToken.split('.').length === 3);
          if (srvTok || isJwtToken) {
            try {
              const bridgeRes = await fetch('/api/auth/refresh-supabase-session', {
                method: 'POST',
                credentials: 'include',
                headers: {
                  'Content-Type': 'application/json',
                  ...(isJwtToken ? { Authorization: `Bearer ${storedToken}` } : {}),
                  ...(srvTok ? { 'x-washek-server-session': srvTok } : {}),
                },
                body: JSON.stringify({
                  email: storedUserObj.email,
                  userId: storedUserObj.id || undefined,
                  refreshToken: refreshToken || undefined,
                }),
              });
              const bridgeData = await bridgeRes.json().catch(() => null);
              if (bridgeData?.serverSessionToken) {
                try {
                  localStorage.setItem('washek_srv_session', bridgeData.serverSessionToken);
                } catch {
                  // ignore
                }
              }
              if (bridgeRes.ok && bridgeData?.session?.access_token) {
                session = await syncClientSessionSafely(bridgeData.session);
              }
            } catch {
              // server bridge startup recovery note
            }
          }
        }
      }

      // Refresh proactively if token is expired or within 60s of expiry
      if (session?.access_token && session.expires_at && session.expires_at * 1000 < Date.now() + 60000) {
        const refreshed = await refreshSupabaseSessionLocked(
          session.refresh_token || localStorage.getItem('washek_refresh_token') || ''
        );
        if (refreshed?.access_token) {
          session = refreshed;
        }
      }

      if (session?.access_token) {
        lastLoadedTokenRef.current = session.access_token;
        try {
          localStorage.setItem('washek_auth_token', session.access_token);
          if (session.refresh_token) {
            localStorage.setItem('washek_refresh_token', session.refresh_token);
          }
        } catch {
          // ignore
        }
        ensureServerSessionBridge(session);
      }

      if (session?.user) {
        try {
          if (session.user.email) {
            try {
              localStorage.setItem('washek_last_photo_owner', String(session.user.email).toLowerCase().trim());
            } catch {
              // ignore
            }
          }
          const profileUser = await supabaseApi.auth.me(true);
          if (profileUser) {
            setUser(profileUser);
            setIsAuthenticated(true);
            hydrateUserAccountData(profileUser).catch(() => {});
            if (typeof window !== 'undefined') {
              window.dispatchEvent(new CustomEvent('washek_session_recovered'));
            }
            try {
              localStorage.setItem('washek_user', JSON.stringify(profileUser));
              syncSubscriptionStorageKeys(profileUser);
              const nextPlan = normalizePlan(profileUser?.subscription_plan);
              if (
                typeof window !== 'undefined' &&
                nextPlan !== 'free' &&
                isActiveSubscriptionStatus(profileUser?.subscription_status)
              ) {
                window.dispatchEvent(
                  new CustomEvent('washek_subscription_updated', {
                    detail: {
                      plan: nextPlan,
                      status: profileUser.subscription_status || 'active',
                    },
                  })
                );
              }
            } catch (err) {
              console.debug('[AUTH] Storage note:', err);
            }
            return profileUser;
          }
        } catch {
          const fallbackProfile =
            storedUserObj &&
            ((storedUserObj.id && storedUserObj.id === session.user.id) ||
              (storedUserObj.email &&
                session.user.email &&
                String(storedUserObj.email).toLowerCase().trim() === String(session.user.email).toLowerCase().trim()))
              ? storedUserObj
              : {};
          const fallbackUser = preserveMonthlyKaelCount(formatAthleteUser(session.user, fallbackProfile), storedUserObj);
          setUser(fallbackUser);
          setIsAuthenticated(true);
          try {
            localStorage.setItem('washek_user', JSON.stringify(fallbackUser));
          } catch (err) {
            console.debug('[AUTH] Storage note:', err);
          }
          return fallbackUser;
        }
      }
    } catch (err) {
      console.debug('[AUTH] Session load note:', err);
    }
    return null;
    })();
    loadSessionInFlightRef.current = promise;
    return promise.finally(() => {
      if (loadSessionInFlightRef.current === promise) {
        loadSessionInFlightRef.current = null;
      }
    });
  }, [formatAthleteUser, ensureServerSessionBridge]);

  const checkUserAuth = useCallback(async () => {
    setIsLoadingAuth(true);
    setAuthError(null);

    try {
      const sessionUser = await loadSupabaseSessionUser();
      if (sessionUser) {
        return sessionUser;
      }

      // Check if local storage has a cached user session - leave user logged in!
      const stored = localStorage.getItem('washek_user');
      if (stored) {
        try {
          const parsed = JSON.parse(stored);
          if (parsed?.email) {
            setUser(parsed);
            setIsAuthenticated(true);
            return parsed;
          }
        } catch {
          // ignore
        }
      }

      setUser(null);
      setIsAuthenticated(false);
      return null;
    } catch (error) {
      console.warn('[AUTH] Auth check error:', error?.message || error);
      return null;
    } finally {
      setIsLoadingAuth(false);
      setAuthChecked(true);
    }
  }, [loadSupabaseSessionUser]);

  // Listen to Supabase auth state changes
  useEffect(() => {
    let mounted = true;

    // Initial check
    loadSupabaseSessionUser().then(async (loaded) => {
      if (!mounted) return;
      let resolvedUser = loaded;
      if (!resolvedUser) {
        const stored = localStorage.getItem('washek_user');
        if (stored) {
          try {
            const parsed = JSON.parse(stored);
            if (parsed?.email) {
              resolvedUser = parsed;
              setUser(parsed);
              setIsAuthenticated(true);

              // Background check - only log out if account was explicitly marked deleted
              fetch('/api/auth/verify-account', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email: parsed.email }),
              })
                .then((r) => r.json())
                .then((d) => {
                  if (mounted && d?.deleted === true) {
                    localStorage.removeItem('washek_user');
                    localStorage.removeItem('washek_auth_token');
                    localStorage.removeItem('washek_refresh_token');
                    setUser(null);
                    setIsAuthenticated(false);
                  }
                })
                .catch(() => {});
            }
          } catch {
            // ignore
          }
        }
      }

      // Cross-partition & Stripe entitlement check for both upgrades AND downgrades (including Elite)
      if (mounted && resolvedUser) {
        try {
          const ent = await fetchServerEntitlement({
            userId: resolvedUser.id,
            email: resolvedUser.email,
            cancelledAtIso: resolvedUser.subscription_cancelled_at || null,
          });
          const curActive = isActiveSubscriptionStatus(
            resolvedUser.subscription_status,
            resolvedUser.subscription_grace_until
          );
          const curPlan = normalizePlan(resolvedUser.subscription_plan);
          const curRank = curActive ? getPlanRank(curPlan) : 0;
          const entRank = ent?.active ? getPlanRank(ent.plan) : 0;
          if (mounted && ent?.downgraded && curPlan !== 'free') {
            applySubscriptionCancellation({
              status: ent.status || 'canceled',
              syncServer: false,
            });
            setUser((prev) =>
              prev
                ? enforceUserSubscriptionState({
                    ...prev,
                    subscription_plan: 'free',
                    subscription_status: ent.status || 'canceled',
                    subscription_grace_until: null,
                    tier: 'free',
                    plan: 'free',
                    subscription_tier: 'free',
                  })
                : prev
            );
          } else if (mounted && ent?.active && ent.plan && ent.plan !== 'free' && (!curActive || entRank > curRank)) {
            applySubscriptionUpgrade(ent.plan, ent.status, {
              persistReceipt: true,
              graceUntil: ent.graceUntil || null,
              timestamp: ent.timestamp,
              syncServer: false,
            });
            setUser((prev) =>
              prev
                ? {
                    ...prev,
                    subscription_plan: ent.plan,
                    subscription_status: ent.status,
                    subscription_grace_until: ent.graceUntil || null,
                    tier: ent.plan,
                    plan: ent.plan,
                    subscription_tier: ent.plan,
                    subscription_cancelled_at: null,
                  }
                : prev
            );
          }
        } catch {
          // ignore server entitlement probe error
        }
      }

      if (mounted) {
        setAuthChecked(true);
        setIsLoadingAuth(false);
      }
    });

    const { data: supaListener } = supabase.auth.onAuthStateChange(
      (event, session) => {
        if (!mounted) return;
        if (event === 'SIGNED_IN' || event === 'USER_UPDATED' || event === 'TOKEN_REFRESHED') {
          const activeToken = (() => {
            try {
              return localStorage.getItem('washek_auth_token') || '';
            } catch {
              return '';
            }
          })();
          const activeEmail = (() => {
            try {
              const raw = localStorage.getItem('washek_user');
              const parsed = raw ? JSON.parse(raw) : null;
              return parsed?.email ? String(parsed.email).toLowerCase().trim() : '';
            } catch {
              return '';
            }
          })();
          const sessionEmail = session?.user?.email
            ? String(session.user.email).toLowerCase().trim()
            : '';
          if (
            (activeToken.startsWith('vault_tok_') || activeToken.startsWith('washek_sess_')) ||
            (activeEmail && sessionEmail && activeEmail !== sessionEmail)
          ) {
            return;
          }

          const incomingToken = session?.access_token || '';
          const tokenUnchanged =
            Boolean(incomingToken) && incomingToken === lastLoadedTokenRef.current;

          if (incomingToken) {
            try {
              localStorage.setItem('washek_auth_token', incomingToken);
              if (session.refresh_token) {
                localStorage.setItem('washek_refresh_token', session.refresh_token);
              }
            } catch {
              // ignore
            }
          }

          if (tokenUnchanged && event !== 'USER_UPDATED') {
            return;
          }

          invalidateCurrentUserCache();
          if (session?.user) {
            ensureServerSessionBridge(session);
            // Defer outside Supabase's internal auth lock callback to prevent getSession/setSession deadlocks
            window.setTimeout(() => {
              if (mounted) {
                loadSupabaseSessionUser();
              }
            }, 0);
          }
        } else if (event === 'SIGNED_OUT') {
          const activeToken = (() => {
            try {
              return localStorage.getItem('washek_auth_token') || '';
            } catch {
              return '';
            }
          })();
          if (activeToken.startsWith('vault_tok_') || activeToken.startsWith('washek_sess_')) {
            return;
          }
          // Supabase JS SDK fires SIGNED_OUT automatically if a background refreshSession() hits a rotated/used token.
          // Unless the user explicitly signed out, preserve their signed-in session and silently recover via server bridge.
          const hasStoredUser = (() => {
            try {
              return Boolean(localStorage.getItem('washek_user'));
            } catch {
              return false;
            }
          })();
          const srvTok = (() => {
            try {
              return localStorage.getItem('washek_srv_session') || '';
            } catch {
              return '';
            }
          })();
          if (!explicitSignOutRef.current && hasStoredUser && (srvTok || activeToken)) {
            const storedParsed = (() => {
              try {
                return JSON.parse(localStorage.getItem('washek_user') || 'null');
              } catch {
                return null;
              }
            })();
            fetch('/api/auth/refresh-supabase-session', {
              method: 'POST',
              credentials: 'include',
              headers: {
                'Content-Type': 'application/json',
                ...(activeToken ? { Authorization: `Bearer ${activeToken}` } : {}),
                ...(srvTok ? { 'x-washek-server-session': srvTok } : {}),
              },
              body: JSON.stringify({
                email: storedParsed?.email || undefined,
                userId: storedParsed?.id || undefined,
                refreshToken: (() => {
                  try {
                    return localStorage.getItem('washek_refresh_token') || undefined;
                  } catch {
                    return undefined;
                  }
                })(),
              }),
            })
              .then((r) => (r.ok ? r.json() : null))
              .then((d) => {
                if (!mounted || !d?.success) return;
                if (d.serverSessionToken) {
                  try {
                    localStorage.setItem('washek_srv_session', d.serverSessionToken);
                  } catch {
                    // ignore
                  }
                }
                if (d.session?.access_token) {
                  lastLoadedTokenRef.current = d.session.access_token;
                  syncClientSessionSafely(d.session).then(() => {
                    try {
                      queryClientInstance.invalidateQueries();
                      if (typeof window !== 'undefined') {
                        window.dispatchEvent(new CustomEvent('washek_session_recovered'));
                      }
                    } catch {
                      // ignore
                    }
                  });
                }
              })
              .catch(() => {});
            return;
          }
          explicitSignOutRef.current = false;
          lastLoadedTokenRef.current = '';
          invalidateCurrentUserCache();
          setUser(null);
          setIsAuthenticated(false);
          try {
            localStorage.removeItem('washek_user');
            localStorage.removeItem('washek_auth_token');
            localStorage.removeItem('washek_refresh_token');
          } catch (_e) {
            // Ignore cleanup error
          }
        }
      }
    );

    return () => {
      mounted = false;
      supaListener?.subscription?.unsubscribe?.();
    };
  }, [loadSupabaseSessionUser, ensureServerSessionBridge]);

  // Listen to avatar changes
  useEffect(() => {
    const handleAvatarChanged = (e) => {
      const newAvatar = e.detail?.avatarUrl ?? null;
      setUser((prev) => {
        if (!prev) return prev;
        const updated = { ...prev, avatar_url: newAvatar, photo_url: newAvatar };
        try {
          localStorage.setItem('washek_user', JSON.stringify(updated));
        } catch (_err) {
          // Ignore local storage error
        }
        return updated;
      });
    };

    window.addEventListener('washek_avatar_changed', handleAvatarChanged);
    return () => {
      window.removeEventListener('washek_avatar_changed', handleAvatarChanged);
    };
  }, []);

  // Listen to subscription plan updates across the app
  useEffect(() => {
    const handleSubUpdated = (e) => {
      const rawPlan = e.detail?.plan ?? e.detail?.subscription_plan;
      const rawStatus = e.detail?.status ?? e.detail?.subscription_status;
      if (rawPlan || rawStatus) {
        const requestedPlan = normalizePlan(rawPlan || 'free');
        const nextStatus = String(
          rawStatus || (requestedPlan === 'free' ? 'canceled' : 'active')
        ).toLowerCase().trim();
        const isActive = requestedPlan !== 'free' && isActiveSubscriptionStatus(nextStatus);
        const effectivePlan = isActive ? requestedPlan : 'free';
        setUser((prev) => {
          if (!prev) return prev;
          const updated = enforceUserSubscriptionState({
            ...prev,
            subscription_plan: effectivePlan,
            subscription_status: nextStatus,
            tier: effectivePlan,
            plan: effectivePlan,
            subscription_tier: effectivePlan,
          });
          try {
            localStorage.setItem('washek_user', JSON.stringify(updated));
            if (!isActive) {
              localStorage.removeItem('washek_subscription_plan');
              localStorage.setItem('washek_subscription_status', updated.subscription_status);
            } else {
              localStorage.setItem('washek_subscription_plan', effectivePlan);
              localStorage.setItem('washek_subscription_status', nextStatus);
            }
          } catch (_err) {
            // ignore
          }
          return updated;
        });
      }
    };

    window.addEventListener('washek_subscription_updated', handleSubUpdated);
    window.addEventListener('washek_user_changed', handleSubUpdated);

    const handleSessionRecovered = (e) => {
      const recoveredUser = e.detail?.session?.user;
      const profileData = e.detail?.profile;
      if (recoveredUser?.id || profileData?.id) {
        setUser((prev) => {
          const updated = preserveMonthlyKaelCount(
            enforceUserSubscriptionState({
              ...(prev || {}),
              ...(profileData || {}),
              id: recoveredUser?.id || profileData?.id || prev?.id,
              email: recoveredUser?.email || profileData?.email || prev?.email || '',
              onboarded:
                prev?.onboarded === true
                  ? true
                  : profileData?.onboarded ?? prev?.onboarded ?? true,
            }),
            prev
          );
          try {
            localStorage.setItem('washek_user', JSON.stringify(updated));
          } catch {
            // ignore
          }
          return updated;
        });
        setIsAuthenticated(true);
      }
    };
    window.addEventListener('washek_session_recovered', handleSessionRecovered);

    return () => {
      window.removeEventListener('washek_subscription_updated', handleSubUpdated);
      window.removeEventListener('washek_user_changed', handleSubUpdated);
      window.removeEventListener('washek_session_recovered', handleSessionRecovered);
    };
  }, []);

  const userRef = useRef(user);
  useEffect(() => {
    userRef.current = user;
  }, [user]);

  // Cross-window/tab synchronization via BroadcastChannel and localStorage storage events
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    let logoutTimer = null;

    const applyIncomingProfile = (incoming) => {
      if (!incoming || (!incoming.id && !incoming.email)) return;
      const nextNormalized = enforceUserSubscriptionState(incoming);
      setUser((prev) => {
        if (!prev) return nextNormalized;
        try {
          if (JSON.stringify(prev) === JSON.stringify(nextNormalized)) {
            return prev;
          }
        } catch {
          // continue
        }
        return nextNormalized;
      });
      setIsAuthenticated(true);
      invalidateCurrentUserCache();
      queryClientInstance.invalidateQueries({ queryKey: ['profile'] });
      queryClientInstance.invalidateQueries({ queryKey: ['user_profile'] });
      queryClientInstance.invalidateQueries({ queryKey: ['kael-usage'] });
    };

    const handleStorage = (e) => {
      if (e.key === 'washek_user') {
        if (!e.newValue) {
          if (logoutTimer) window.clearTimeout(logoutTimer);
          logoutTimer = window.setTimeout(() => {
            try {
              if (!localStorage.getItem('washek_user')) {
                lastLoadedTokenRef.current = '';
                invalidateCurrentUserCache();
                setUser(null);
                setIsAuthenticated(false);
              }
            } catch {
              // ignore
            }
          }, 180);
          return;
        }
        if (logoutTimer) {
          window.clearTimeout(logoutTimer);
          logoutTimer = null;
        }
        try {
          const parsed = JSON.parse(e.newValue);
          if (parsed?.email) {
            applyIncomingProfile(parsed);
          }
        } catch {
          // ignore malformed storage value
        }
      } else if (e.key === 'washek_active_program') {
        queryClientInstance.invalidateQueries({ queryKey: ['programs'] });
        queryClientInstance.invalidateQueries({ queryKey: ['active_program'] });
        queryClientInstance.invalidateQueries({ queryKey: ['workout-program-cooldown'] });
      }
    };

    let bc = null;
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        bc = new BroadcastChannel('washek_profile_sync');
        bc.onmessage = (e) => {
          const msg = e?.data;
          if (!msg || typeof msg !== 'object') return;
          if (msg.type === 'SIGNED_OUT') {
            lastLoadedTokenRef.current = '';
            invalidateCurrentUserCache();
            setUser(null);
            setIsAuthenticated(false);
            return;
          }
          if (msg.type === 'PROFILE_UPDATED' && msg.user) {
            try {
              localStorage.setItem('washek_user', JSON.stringify(msg.user));
            } catch {
              // ignore
            }
            applyIncomingProfile(msg.user);
            window.dispatchEvent(new CustomEvent('washek-profile-updated', { detail: { profile: msg.user } }));
            window.dispatchEvent(new Event('washek_user_changed'));
          } else if (msg.type === 'AVATAR_UPDATED') {
            const cur = userRef.current;
            if (!cur || (msg.userId && cur.id !== msg.userId)) return;
            const nextAvatar = msg.avatarUrl ?? null;
            setUser((prev) => (prev ? { ...prev, avatar_url: nextAvatar, photo_url: nextAvatar } : prev));
            window.dispatchEvent(new CustomEvent('washek_avatar_changed', { detail: { avatarUrl: nextAvatar } }));
          } else if (msg.type === 'PROGRAM_UPDATED') {
            queryClientInstance.invalidateQueries({ queryKey: ['programs'] });
            queryClientInstance.invalidateQueries({ queryKey: ['active_program'] });
            queryClientInstance.invalidateQueries({ queryKey: ['progress-programs'] });
            queryClientInstance.invalidateQueries({ queryKey: ['workout-program-cooldown'] });
            window.dispatchEvent(new CustomEvent('washek-program-updated'));
          }
        };
      }
    } catch {
      // ignore BroadcastChannel failures
    }

    window.addEventListener('storage', handleStorage);
    return () => {
      if (logoutTimer) window.clearTimeout(logoutTimer);
      window.removeEventListener('storage', handleStorage);
      bc?.close();
    };
  }, []);

  // Cross-device live Supabase Realtime + background sync while authenticated
  useEffect(() => {
    const uid = user?.id ? String(user.id) : '';
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!isAuthenticated || !uid || !uuidRegex.test(uid)) return undefined;

    let active = true;
    let debounceTimer = null;
    let kaelSyncTimer = null;
    let lastVisibleHydrateAt = Date.now();

    const refreshFromRemote = async () => {
      if (!active) return;
      try {
        invalidateCurrentUserCache();
        const fresh = await supabaseApi.auth.me(true);
        if (!active || !fresh) return;
        setUser((prev) => {
          if (!prev) return fresh;
          try {
            if (JSON.stringify(prev) === JSON.stringify(fresh)) return prev;
          } catch {
            // continue
          }
          return fresh;
        });
        queryClientInstance.invalidateQueries({ queryKey: ['profile'] });
        queryClientInstance.invalidateQueries({ queryKey: ['user_profile'] });
        queryClientInstance.invalidateQueries({ queryKey: ['kael-usage'] });
      } catch {
        // non-blocking remote sync
      }
    };

    const scheduleRefresh = () => {
      if (debounceTimer) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        refreshFromRemote();
      }, 250);
    };

    const scheduleKaelRemoteSync = () => {
      if (kaelSyncTimer) window.clearTimeout(kaelSyncTimer);
      kaelSyncTimer = window.setTimeout(() => {
        if (active) {
          kaelStore.syncWithRemote(uid).catch(() => {});
        }
      }, 300);
    };

    let channel = null;
    try {
      channel = supabase
        .channel(`washek-profile-sync-${uid}`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'profiles', filter: `id=eq.${uid}` },
          () => {
            scheduleRefresh();
          }
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'workout_programs', filter: `user_id=eq.${uid}` },
          () => {
            queryClientInstance.invalidateQueries({ queryKey: ['programs'] });
            queryClientInstance.invalidateQueries({ queryKey: ['active_program'] });
            queryClientInstance.invalidateQueries({ queryKey: ['progress-programs'] });
            queryClientInstance.invalidateQueries({ queryKey: ['workout-program-cooldown'] });
            scheduleRefresh();
          }
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'workout_logs', filter: `user_id=eq.${uid}` },
          () => {
            queryClientInstance.invalidateQueries({ queryKey: ['logs'] });
            queryClientInstance.invalidateQueries({ queryKey: ['progress-workout-logs'] });
            queryClientInstance.invalidateQueries({ queryKey: ['workout-program-cooldown'] });
          }
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'nutrition_entries', filter: `user_id=eq.${uid}` },
          () => {
            queryClientInstance.invalidateQueries({ queryKey: ['nutrition'] });
            queryClientInstance.invalidateQueries({ queryKey: ['progress-nutrition'] });
          }
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'saved_meals', filter: `user_id=eq.${uid}` },
          () => {
            queryClientInstance.invalidateQueries({ queryKey: ['saved_meals'] });
          }
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'progress_photos', filter: `user_id=eq.${uid}` },
          () => {
            queryClientInstance.invalidateQueries({ queryKey: ['progress-photos'] });
          }
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'kael_messages', filter: `user_id=eq.${uid}` },
          () => {
            scheduleKaelRemoteSync();
          }
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'weight_history', filter: `user_id=eq.${uid}` },
          () => {
            queryClientInstance.invalidateQueries({ queryKey: ['progress-photos'] });
          }
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'movement_baselines', filter: `user_id=eq.${uid}` },
          () => {
            queryClientInstance.invalidateQueries({ queryKey: ['baselines'] });
          }
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'form_analyses', filter: `user_id=eq.${uid}` },
          () => {
            queryClientInstance.invalidateQueries({ queryKey: ['form_analyses'] });
          }
        )
        .subscribe();
    } catch {
      // Realtime optional if unavailable
    }

    const periodicId = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        refreshFromRemote();
      }
    }, 35_000);

    const onOnline = () => {
      refreshFromRemote();
      hydrateUserAccountData(userRef.current, { force: true }).catch(() => {});
    };
    const onVisibilityChange = () => {
      if (
        typeof document !== 'undefined' &&
        document.visibilityState === 'visible' &&
        Date.now() - lastVisibleHydrateAt > 60_000
      ) {
        lastVisibleHydrateAt = Date.now();
        hydrateUserAccountData(userRef.current).catch(() => {});
      }
    };
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      active = false;
      if (debounceTimer) window.clearTimeout(debounceTimer);
      if (kaelSyncTimer) window.clearTimeout(kaelSyncTimer);
      window.clearInterval(periodicId);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (channel) {
        try {
          supabase.removeChannel(channel);
        } catch {
          // ignore
        }
      }
    };
  }, [isAuthenticated, user?.id]);

  const signInWithGoogle = useCallback(async () => {
    explicitSignOutRef.current = false;
    setIsLoadingAuth(true);
    setAuthError(null);
    try {
      const { data, error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: window.location.origin,
        },
      });
      if (error) throw error;
      return data;
    } catch (err) {
      setAuthError({ type: 'google_sign_in', message: err?.message || 'Google sign in failed' });
      throw err;
    } finally {
      setIsLoadingAuth(false);
    }
  }, []);

  const signInWithEmail = useCallback(async (email, password) => {
    explicitSignOutRef.current = false;
    setIsLoadingAuth(true);
    setAuthError(null);
    lastLoadedTokenRef.current = '';

    const cleanEmail = email.trim();
    const nextEmailLower = cleanEmail.toLowerCase();
    const prevPhotoOwner = (() => {
      try {
        const storedU = localStorage.getItem('washek_user');
        if (storedU) {
          const parsed = JSON.parse(storedU);
          if (parsed?.email) return String(parsed.email).toLowerCase().trim();
        }
        return String(localStorage.getItem('washek_last_photo_owner') || '').toLowerCase().trim();
      } catch {
        return '';
      }
    })();
    const isSamePhotoOwner = Boolean(prevPhotoOwner && prevPhotoOwner === nextEmailLower);
    let authSucceeded = false;
    let finalProfile = null;
    let lastError = null;

    const finalizeAuthenticatedSession = async (data) => {
      const u = data.user || {};
      const p = data.profile || {};
      const meta = u.user_metadata || {};
      const fullName =
        p.full_name ||
        meta.full_name ||
        [p.first_name || meta.first_name, p.last_name || meta.last_name].filter(Boolean).join(' ') ||
        cleanEmail.split('@')[0] ||
        'Athlete';

      const isSwitchingAccount = Boolean(prevPhotoOwner && !isSamePhotoOwner);
      resetClientAccountState({
        preservePhotos: isSamePhotoOwner || !prevPhotoOwner,
        clearEntityCaches: isSwitchingAccount,
        clearSettingsTimestamp: isSwitchingAccount,
      });
      resetSyncManagerState();
      clearSignupOnboardingPending();
      setSignupOnboardingPendingState(false);

      finalProfile = enforceUserSubscriptionState({
        ...p,
        id: u.id || p.id,
        email: u.email || p.email || cleanEmail,
        first_name: p.first_name || meta.first_name || '',
        last_name: p.last_name || meta.last_name || '',
        full_name: fullName,
        role: p.role || meta.role || 'athlete',
        subscription_plan: p.subscription_plan || p.plan || 'free',
        subscription_status: p.subscription_status || 'inactive',
        onboarded: p.onboarded ?? true,
      });

      if (finalProfile.onboarded === true) {
        markUserOnboarded(finalProfile.id, cleanEmail);
      } else if (
        finalProfile.onboarded === false &&
        (isUserMarkedOnboarded(finalProfile.id, cleanEmail) ||
          Boolean(finalProfile.active_program_id || finalProfile.last_program_generated_at))
      ) {
        finalProfile.onboarded = true;
      }

      try {
        localStorage.removeItem('washek_subscription_cancelled_at');
        localStorage.removeItem('washek_redirect_upgrade_receipt');
        localStorage.removeItem('washek_recent_upgrade');
        if (
          finalProfile.subscription_plan &&
          finalProfile.subscription_plan !== 'free' &&
          isActiveSubscriptionStatus(finalProfile.subscription_status)
        ) {
          localStorage.setItem('washek_subscription_plan', finalProfile.subscription_plan);
          localStorage.setItem('washek_subscription_status', finalProfile.subscription_status);
        } else {
          localStorage.removeItem('washek_subscription_plan');
          localStorage.setItem(
            'washek_subscription_status',
            finalProfile.subscription_status || 'inactive'
          );
        }
        localStorage.setItem('washek_user', JSON.stringify(finalProfile));
        localStorage.setItem('washek_last_photo_owner', nextEmailLower);
      } catch (err) {
        console.debug('[AUTH] Storage note:', err);
      }

      if (data.serverSessionToken) {
        try {
          localStorage.setItem('washek_srv_session', data.serverSessionToken);
        } catch {
          // ignore
        }
      }

      if (data.session?.access_token) {
        try {
          lastLoadedTokenRef.current = data.session.access_token;
          localStorage.setItem('washek_auth_token', data.session.access_token);
          if (data.session.refresh_token) {
            localStorage.setItem('washek_refresh_token', data.session.refresh_token);
            await Promise.race([
              syncClientSessionSafely({
                ...data.session,
                user: data.session.user || data.user,
              }).catch(() => null),
              new Promise((resolve) => setTimeout(resolve, 300)),
            ]);
          }
        } catch (tokenErr) {
          console.debug('[AUTH] Token storage note:', tokenErr);
        }
      }
      authSucceeded = true;
    };

    try {
      // Authenticate strictly with Supabase via backend proxy
      const response = await fetch('/api/auth/signin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: cleanEmail, password }),
      });
      const data = await response.json().catch(() => null);

      const hasValidSessionToken = Boolean(
        data?.session?.access_token &&
          !String(data.session.access_token).startsWith('vault_tok_') &&
          !String(data.session.access_token).startsWith('washek_sess_') &&
          String(data.session.access_token).split('.').length === 3
      );

      if (response.ok && data?.success && data?.user && hasValidSessionToken) {
        await finalizeAuthenticatedSession(data);
      } else if (response.status >= 500 || !data) {
        // Proxy server transient outage fallback: authenticate directly with Supabase Auth
        const { data: directData, error: directErr } = await supabase.auth.signInWithPassword({
          email: cleanEmail,
          password,
        });
        if (!directErr && directData?.user && directData?.session?.access_token) {
          await finalizeAuthenticatedSession({
            user: directData.user,
            session: directData.session,
            profile: { id: directData.user.id, email: directData.user.email || cleanEmail, onboarded: true },
          });
          ensureServerSessionBridge(directData.session).catch(() => {});
        } else {
          const directMsg = String(directErr?.message || '');
          const srvErr = new Error(
            /email not confirmed/i.test(directMsg)
              ? `The email address ${cleanEmail} has not been confirmed yet. Please check your inbox for the confirmation email.`
              : `Incorrect email or password for ${cleanEmail}. Please double-check your password or use Reset Password if needed.`
          );
          srvErr.code = /email not confirmed/i.test(directMsg)
            ? 'auth/email-not-confirmed'
            : 'auth/invalid-credential';
          srvErr.reason = /email not confirmed/i.test(directMsg)
            ? 'email_not_confirmed'
            : 'invalid_credentials';
          srvErr.targetEmail = cleanEmail;
          lastError = srvErr;
        }
      } else {
        const srvErr = new Error(data?.error || 'Incorrect email or password.');
        srvErr.code = data?.code || 'auth/invalid-credential';
        srvErr.reason = data?.reason || 'invalid_credentials';
        srvErr.suggestion = data?.suggestion;
        srvErr.targetEmail = data?.email || cleanEmail;
        lastError = srvErr;
      }
    } catch (err) {
      console.debug('[AUTH] Signin proxy error, trying direct Supabase password auth:', err);
      try {
        const { data: directData, error: directErr } = await supabase.auth.signInWithPassword({
          email: cleanEmail,
          password,
        });
        if (!directErr && directData?.user && directData?.session?.access_token) {
          await finalizeAuthenticatedSession({
            user: directData.user,
            session: directData.session,
            profile: { id: directData.user.id, email: directData.user.email || cleanEmail, onboarded: true },
          });
          ensureServerSessionBridge(directData.session).catch(() => {});
        } else {
          const directMsg = String(directErr?.message || '');
          const isAuthReject = /invalid login credentials|email not confirmed|invalid email|invalid grant/i.test(directMsg);
          const netErr = new Error(
            isAuthReject
              ? /email not confirmed/i.test(directMsg)
                ? `The email address ${cleanEmail} has not been confirmed yet. Please check your inbox.`
                : `Incorrect email or password for ${cleanEmail}. Please double-check your password or use Reset Password if needed.`
              : 'Unable to reach authentication service right now. Please try again.'
          );
          netErr.code = /email not confirmed/i.test(directMsg)
            ? 'auth/email-not-confirmed'
            : isAuthReject
              ? 'auth/invalid-credential'
              : 'auth/network-error';
          netErr.reason = /email not confirmed/i.test(directMsg)
            ? 'email_not_confirmed'
            : isAuthReject
              ? 'invalid_credentials'
              : 'network_error';
          netErr.targetEmail = cleanEmail;
          lastError = netErr;
        }
      } catch {
        const netErr = new Error('Unable to reach authentication service right now. Please try again.');
        netErr.code = 'auth/network-error';
        netErr.targetEmail = cleanEmail;
        lastError = netErr;
      }
    }

    if (authSucceeded && finalProfile) {
      invalidateCurrentUserCache();
      setUser(finalProfile);
      setIsAuthenticated(true);
      setIsLoadingAuth(false);
      hydrateUserAccountData(finalProfile, { force: true }).catch(() => {});
      try {
        queryClientInstance.invalidateQueries();
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('washek_session_recovered'));
        }
      } catch {
        // ignore query invalidation errors
      }
      return finalProfile;
    }

    setIsLoadingAuth(false);
    const friendlyMsg =
      lastError?.message ||
      'Incorrect email or password. Please verify your credentials or reset your password.';
    const finalErr = new Error(friendlyMsg);
    if (lastError?.code) finalErr.code = lastError.code;
    if (lastError?.reason) finalErr.reason = lastError.reason;
    if (lastError?.suggestion) finalErr.suggestion = lastError.suggestion;
    finalErr.targetEmail = lastError?.targetEmail || cleanEmail;

    setAuthError({
      type: 'email_sign_in',
      message: friendlyMsg,
      code: finalErr.code,
      reason: finalErr.reason,
      suggestion: finalErr.suggestion,
      targetEmail: finalErr.targetEmail,
    });
    throw finalErr;
  }, [ensureServerSessionBridge]);

  const signUpWithEmail = useCallback(async (email, password, metadata = {}) => {
    explicitSignOutRef.current = false;
    setIsLoadingAuth(true);
    setAuthError(null);
    lastLoadedTokenRef.current = '';

    const cleanEmail = email.trim();
    const nextEmailLower = cleanEmail.toLowerCase();
    const prevPhotoOwner = (() => {
      try {
        const storedU = localStorage.getItem('washek_user');
        if (storedU) {
          const parsed = JSON.parse(storedU);
          if (parsed?.email) return String(parsed.email).toLowerCase().trim();
        }
        return String(localStorage.getItem('washek_last_photo_owner') || '').toLowerCase().trim();
      } catch {
        return '';
      }
    })();
    const firstName = (metadata?.firstName || '').trim();
    const lastName = (metadata?.lastName || '').trim();
    const fullName =
      [firstName, lastName].filter(Boolean).join(' ').trim() || cleanEmail.split('@')[0] || 'Athlete';

    try {
      const dobCheck = evaluateSignupDob(metadata?.dob);
      if (dobCheck.status === 'empty') {
        const dobReqErr = new Error(dobCheck.message);
        dobReqErr.code = 'auth/dob-required';
        dobReqErr.reason = 'dob_required';
        dobReqErr.targetEmail = cleanEmail;
        throw dobReqErr;
      }
      if (dobCheck.status === 'invalid') {
        const dobInvErr = new Error(dobCheck.message);
        dobInvErr.code = 'auth/invalid-dob';
        dobInvErr.reason = 'invalid_dob';
        dobInvErr.targetEmail = cleanEmail;
        throw dobInvErr;
      }
      if (dobCheck.status === 'underage') {
        const underageErr = new Error('You must be at least 13 years old to create an account.');
        underageErr.code = 'auth/underage-coppa';
        underageErr.reason = 'underage_coppa';
        underageErr.targetEmail = cleanEmail;
        throw underageErr;
      }

      // Primary signup via server proxy (creates Supabase account, profile, & session)
      const response = await fetch('/api/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: cleanEmail,
          password,
          metadata: {
            firstName,
            lastName,
            fullName,
            dob: dobCheck.dob,
            birthYear: dobCheck.birthYear,
            age: dobCheck.age,
            termsAcceptedAt: metadata?.termsAcceptedAt || null,
            privacyAcceptedAt: metadata?.privacyAcceptedAt || null,
            legalVersion: metadata?.legalVersion || null,
          },
        }),
      });

      const data = await response.json().catch(() => null);

      if (data?.requiresEmailConfirmation) {
        const confirmErr = new Error(
          data?.error || `Please confirm your email address for ${cleanEmail} before signing in.`
        );
        confirmErr.code = 'auth/email-not-confirmed';
        confirmErr.reason = 'email_not_confirmed';
        confirmErr.targetEmail = cleanEmail;
        throw confirmErr;
      }

      const hasValidSessionToken = Boolean(
        data?.session?.access_token &&
          !String(data.session.access_token).startsWith('vault_tok_') &&
          !String(data.session.access_token).startsWith('washek_sess_') &&
          String(data.session.access_token).split('.').length === 3
      );

      if (response.ok && data?.success !== false && (data?.user || data?.profile) && hasValidSessionToken) {
        const sameOwnerSignup = Boolean(prevPhotoOwner && prevPhotoOwner === nextEmailLower);
        const switchingAccountSignup = Boolean(prevPhotoOwner && !sameOwnerSignup);
        resetClientAccountState({
          preservePhotos: sameOwnerSignup || !prevPhotoOwner,
          clearEntityCaches: switchingAccountSignup,
          clearSettingsTimestamp: switchingAccountSignup,
        });
        resetSyncManagerState();

        const u = data.user || {};
        const p = data.profile || {};
        const meta = u.user_metadata || {};
        const resolvedName =
          p.full_name ||
          fullName ||
          meta.full_name ||
          cleanEmail.split('@')[0] ||
          'Athlete';

        const isBrandNewAccount = data?.isNewAccount !== false;
        const resolvedId = u.id || p.id;
        if (isBrandNewAccount) {
          clearUserOnboardedMark(resolvedId, cleanEmail);
          setSignupOnboardingPending(resolvedId, cleanEmail);
          setSignupOnboardingPendingState(true);
        } else {
          clearSignupOnboardingPending();
          setSignupOnboardingPendingState(false);
        }
        const finalProfile = enforceUserSubscriptionState({
          ...p,
          id: resolvedId,
          email: u.email || cleanEmail,
          first_name: firstName || p.first_name || meta.first_name || '',
          last_name: lastName || p.last_name || meta.last_name || '',
          full_name: resolvedName,
          role: p.role || meta.role || 'athlete',
          dob: p.dob ?? meta.dob ?? metadata?.dob ?? null,
          birth_year: p.birth_year ?? meta.birth_year ?? metadata?.birthYear ?? null,
          age: p.age ?? meta.age ?? metadata?.age ?? null,
          onboarded: isBrandNewAccount ? false : (p.onboarded ?? true),
          _justSignedUp: isBrandNewAccount,
          subscription_plan: p.subscription_plan || 'free',
          subscription_status: p.subscription_status || 'inactive',
        });

        if (isBrandNewAccount && finalProfile.onboarded !== true) {
          markNewAccountForQuickStart(finalProfile);
        }

        try {
          localStorage.removeItem('washek_subscription_cancelled_at');
          localStorage.removeItem('washek_redirect_upgrade_receipt');
          localStorage.removeItem('washek_recent_upgrade');
          if (
            finalProfile.subscription_plan &&
            finalProfile.subscription_plan !== 'free' &&
            isActiveSubscriptionStatus(finalProfile.subscription_status)
          ) {
            localStorage.setItem('washek_subscription_plan', finalProfile.subscription_plan);
            localStorage.setItem('washek_subscription_status', finalProfile.subscription_status);
          } else {
            localStorage.removeItem('washek_subscription_plan');
            localStorage.setItem(
              'washek_subscription_status',
              finalProfile.subscription_status || 'inactive'
            );
          }
          localStorage.setItem('washek_user', JSON.stringify(finalProfile));
          localStorage.setItem('washek_last_photo_owner', nextEmailLower);
        } catch {
          // ignore
        }

        if (data.serverSessionToken) {
          try {
            localStorage.setItem('washek_srv_session', data.serverSessionToken);
          } catch {
            // ignore
          }
        }

        try {
          lastLoadedTokenRef.current = data.session.access_token;
          localStorage.setItem('washek_auth_token', data.session.access_token);
          if (data.session.refresh_token) {
            localStorage.setItem('washek_refresh_token', data.session.refresh_token);
            await Promise.race([
              syncClientSessionSafely({
                ...data.session,
                user: data.session.user || data.user,
              }).catch(() => null),
              new Promise((resolve) => setTimeout(resolve, 300)),
            ]);
          }
        } catch (tokenErr) {
          console.debug('[AUTH] Token store note:', tokenErr);
        }

        setUser(finalProfile);
        setIsAuthenticated(true);
        setIsLoadingAuth(false);
        if (!isBrandNewAccount) {
          hydrateUserAccountData(finalProfile, { force: true }).catch(() => {});
        }
        return finalProfile;
      }

      const srvErr = new Error(data?.error || 'Registration failed.');
      srvErr.code = data?.code || 'auth/signup-failed';
      srvErr.reason = data?.reason;
      srvErr.targetEmail = data?.email || cleanEmail;
      throw srvErr;
    } catch (err) {
      setIsLoadingAuth(false);
      setAuthError({
        type: 'email_sign_up',
        message: err?.message || 'Failed to create athlete account.',
        code: err?.code,
        reason: err?.reason,
        targetEmail: err?.targetEmail || cleanEmail,
      });
      throw err;
    }
  }, []);

  const deleteAccount = useCallback(async (options = {}) => {
    const reauthPassword =
      typeof options?.password === 'string' && options.password.length > 0 ? options.password : '';
    setIsLoadingAuth(true);
    try {
      let uid = user?.id || '';
      let email = user?.email || '';
      let srvToken = '';
      let cachedUser = null;
      const candidateAccessTokens = [];
      const candidateRefreshTokens = [];

      const isJwtShape = (tok) =>
        Boolean(
          tok &&
            !String(tok).startsWith('vault_tok_') &&
            !String(tok).startsWith('washek_sess_') &&
            String(tok).split('.').length === 3
        );

      const decodeJwtExpMs = (tok) => {
        if (!isJwtShape(tok)) return 0;
        try {
          const payloadB64 = String(tok).split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
          const padded = payloadB64.padEnd(payloadB64.length + ((4 - (payloadB64.length % 4)) % 4), '=');
          const payload = JSON.parse(atob(padded));
          const exp = Number(payload?.exp || 0);
          return Number.isFinite(exp) && exp > 0 ? exp * 1000 : 0;
        } catch {
          return 0;
        }
      };

      const isJwtExpiredOrExpiring = (tok, bufferMs = 60_000) => {
        if (!isJwtShape(tok)) return true;
        const expMs = decodeJwtExpMs(tok);
        if (!expMs) return true;
        return expMs <= Date.now() + bufferMs;
      };

      const addAccessCandidate = (tok) => {
        const clean = typeof tok === 'string' ? tok.trim() : '';
        if (clean && isJwtShape(clean) && !candidateAccessTokens.includes(clean)) {
          candidateAccessTokens.push(clean);
        }
      };
      const addRefreshCandidate = (tok) => {
        const clean = typeof tok === 'string' ? tok.trim() : '';
        if (clean && !candidateRefreshTokens.includes(clean)) {
          candidateRefreshTokens.push(clean);
        }
      };

      try {
        const { data: sessionData } = await supabase.auth.getSession();
        if (sessionData?.session?.access_token) {
          addAccessCandidate(sessionData.session.access_token);
        }
        if (sessionData?.session?.refresh_token) {
          addRefreshCandidate(sessionData.session.refresh_token);
        }
        if (sessionData?.session?.user) {
          uid = sessionData.session.user.id || uid;
          email = sessionData.session.user.email || email;
        }
      } catch {
        // ignore
      }

      try {
        const nativeSess = readNativeSupabaseStorageSession();
        if (nativeSess?.access_token) addAccessCandidate(nativeSess.access_token);
        if (nativeSess?.refresh_token) addRefreshCandidate(nativeSess.refresh_token);
        if (nativeSess?.user) {
          uid = uid || nativeSess.user.id || '';
          email = email || nativeSess.user.email || '';
        }
        addAccessCandidate(localStorage.getItem('washek_auth_token') || '');
        addRefreshCandidate(localStorage.getItem('washek_refresh_token') || '');
        srvToken = localStorage.getItem('washek_srv_session') || '';
        const rawUser = localStorage.getItem('washek_user');
        if (rawUser) {
          cachedUser = JSON.parse(rawUser);
          uid = uid || cachedUser?.id || '';
          email = email || cachedUser?.email || '';
        }
      } catch {
        // ignore storage read error
      }

      // Prefer whichever candidate JWT has the latest expiration timestamp
      let accessToken =
        candidateAccessTokens.sort((a, b) => decodeJwtExpMs(b) - decodeJwtExpMs(a))[0] || '';
      let refreshToken = candidateRefreshTokens[0] || '';

      // Proactively refresh missing OR expired/expiring JWTs before invoking Edge Functions or backend delete
      if (isJwtExpiredOrExpiring(accessToken, 60_000)) {
        if (candidateRefreshTokens.length > 0) {
          for (const candidateRefresh of candidateRefreshTokens) {
            try {
              const refreshed = await refreshSupabaseSessionLocked(candidateRefresh);
              if (refreshed?.access_token && !isJwtExpiredOrExpiring(refreshed.access_token, 15_000)) {
                accessToken = refreshed.access_token;
                refreshToken = refreshed.refresh_token || candidateRefresh;
                addRefreshCandidate(refreshToken);
                uid = refreshed.user?.id || uid;
                email = refreshed.user?.email || email;
                break;
              }
            } catch {
              // try next refresh token candidate
            }
          }
        }

        // If still expired/missing, ask server bridge to recover a live Supabase session
        if (isJwtExpiredOrExpiring(accessToken, 15_000) && (srvToken || refreshToken || isJwtShape(accessToken))) {
          try {
            const bridgeRes = await fetch('/api/auth/refresh-supabase-session', {
              method: 'POST',
              credentials: 'include',
              headers: {
                'Content-Type': 'application/json',
                ...(isJwtShape(accessToken) ? { Authorization: `Bearer ${accessToken}` } : {}),
                ...(srvToken ? { 'x-washek-server-session': srvToken } : {}),
              },
              body: JSON.stringify({
                email: email || undefined,
                userId: uid || undefined,
                refreshToken: refreshToken || undefined,
              }),
            });
            const bridgeData = await bridgeRes.json().catch(() => null);
            if (bridgeData?.serverSessionToken) {
              srvToken = bridgeData.serverSessionToken;
              try {
                localStorage.setItem('washek_srv_session', srvToken);
              } catch {
                // ignore
              }
            }
            if (bridgeRes.ok && bridgeData?.session?.access_token && !isJwtExpiredOrExpiring(bridgeData.session.access_token, 15_000)) {
              accessToken = bridgeData.session.access_token;
              if (bridgeData.session.refresh_token) {
                refreshToken = bridgeData.session.refresh_token;
                addRefreshCandidate(refreshToken);
              }
              uid = bridgeData.session.user?.id || bridgeData.user?.id || uid;
              email = bridgeData.session.user?.email || bridgeData.user?.email || email;
              syncClientSessionSafely(bridgeData.session).catch(() => null);
            }
          } catch {
            // non-fatal bridge recovery attempt
          }
        }
      }

      if (!uid || !email) {
        try {
          const { data } = await supabase.auth.getUser();
          if (data?.user) {
            uid = data.user.id || uid;
            email = data.user.email || email;
          }
        } catch {
          // ignore
        }
      }

      const localSubId =
        user?.stripe_subscription_id ||
        cachedUser?.stripe_subscription_id ||
        '';
      const localPlan = normalizePlan(
        user?.subscription_plan || cachedUser?.subscription_plan || 'free'
      );
      const localStatus = String(
        user?.subscription_status || cachedUser?.subscription_status || ''
      )
        .toLowerCase()
        .trim();
      const hasLikelyPaidSub =
        (localPlan !== 'free' && isActiveSubscriptionStatus(localStatus)) ||
        Boolean(localSubId);

      // 1. Pre-cancel any Stripe subscription via Supabase Edge Function first when we have a live JWT
      let edgeCancelSucceeded = false;
      let edgeCancelError = '';
      if (!isJwtExpiredOrExpiring(accessToken, 10_000)) {
        const tryEdgeCancel = async (tok) =>
          supabase.functions.invoke('cancel-subscription', {
            body: {
              userId: uid || undefined,
              email: email || undefined,
              subscriptionId: localSubId || undefined,
            },
            headers: {
              Authorization: `Bearer ${tok}`,
            },
          });

        try {
          let { data: cancelData, error: cancelErr } = await tryEdgeCancel(accessToken);
          const cancelHttpStatus = cancelErr?.context?.status;
          const looksLikeAuthReject =
            cancelHttpStatus === 401 ||
            /401|unauthorized|jwt|token|non-2xx/i.test(String(cancelErr?.message || '')) ||
            (cancelData?.success === false && /401|unauthorized|jwt|token/i.test(String(cancelData?.error || '')));
          if (refreshToken && looksLikeAuthReject) {
            const refreshed = await refreshSupabaseSessionLocked(refreshToken).catch(() => null);
            if (refreshed?.access_token) {
              accessToken = refreshed.access_token;
              refreshToken = refreshed.refresh_token || refreshToken;
              addRefreshCandidate(refreshToken);
              ({ data: cancelData, error: cancelErr } = await tryEdgeCancel(accessToken));
            }
          }

          if (!cancelErr && cancelData?.success !== false) {
            edgeCancelSucceeded = true;
          } else {
            edgeCancelError = cancelData?.error || cancelErr?.message || '';
          }
        } catch (preCancelErr) {
          edgeCancelError = preCancelErr?.message || '';
        }
      }

      const buildHeaders = (tok) => ({
        'Content-Type': 'application/json',
        ...(tok ? { Authorization: `Bearer ${tok}` } : {}),
        ...(srvToken ? { 'x-washek-server-session': srvToken } : {}),
        ...(refreshToken ? { 'x-washek-refresh-token': refreshToken } : {}),
      });

      let serverOk = false;
      let serverData = null;

      try {
        const res = await fetch('/api/user/delete-account', {
          method: 'POST',
          credentials: 'include',
          headers: buildHeaders(accessToken),
          body: JSON.stringify({
            userId: uid,
            email,
            refreshToken,
            refreshTokens: candidateRefreshTokens,
            serverSessionToken: srvToken,
            subscriptionId: localSubId || undefined,
            ...(reauthPassword ? { password: reauthPassword } : {}),
          }),
        });
        serverData = await res.json().catch(() => null);
        serverOk = res.ok && serverData?.success === true && serverData?.supabaseDeleted !== false;
      } catch (srvErr) {
        console.debug('[AUTH] Server delete account note:', srvErr);
      }

      // Never fall back to deleting the Auth user if the backend explicitly blocked deletion because Stripe cancel failed
      if (!serverOk && serverData?.subscriptionCanceled === false) {
        throw new Error(
          serverData?.error ||
            'Unable to cancel your active Stripe subscription before deleting your account. Please cancel your subscription first under Profile -> Manage Plan.'
        );
      }

      // If the server explicitly requested password re-verification (or rejected an incorrect password),
      // surface that structured prompt cleanly so the user can confirm inline without signing out.
      if (
        !serverOk &&
        (serverData?.reauthRequired === true ||
          serverData?.code === 'auth/reauth-required' ||
          serverData?.code === 'auth/invalid-password' ||
          serverData?.code === 'auth/reauth-failed')
      ) {
        const reauthErr = new Error(
          serverData?.error ||
            'Please confirm your password to verify your cloud session and permanently delete your account.'
        );
        reauthErr.code = serverData?.code || 'auth/reauth-required';
        reauthErr.reauthRequired = true;
        throw reauthErr;
      }

      let edgeSucceeded = false;
      let edgeErrorMsg = '';

      if (!serverOk && !isJwtExpiredOrExpiring(accessToken, 10_000)) {
        // Before calling the fallback delete-account Edge Function, ensure any active paid subscription is canceled
        if (!edgeCancelSucceeded && hasLikelyPaidSub) {
          try {
            const cancelProxyRes = await fetch('/api/cancel-subscription', {
              method: 'POST',
              credentials: 'include',
              headers: buildHeaders(accessToken),
              body: JSON.stringify({
                userId: uid || undefined,
                email: email || undefined,
                subscriptionId: localSubId || undefined,
                refreshToken: refreshToken || undefined,
              }),
            });
            const cancelProxyData = await cancelProxyRes.json().catch(() => null);
            if (cancelProxyRes.ok && cancelProxyData?.success) {
              edgeCancelSucceeded = true;
            }
          } catch {
            // handled by check below
          }

          if (!edgeCancelSucceeded) {
            throw new Error(
              edgeCancelError ||
                'Unable to cancel your active Stripe subscription before deleting your account. Please cancel your subscription under Profile -> Manage Plan and try again.'
            );
          }
        }

        // Purge all user Supabase Storage uploads (progress photos, avatars, form lab media) BEFORE invoking
        // the Edge delete-account function so the JWT & RLS still grant access to delete Storage objects.
        await supabaseApi.storage.purgeUserFiles?.([uid, email]).catch(() => {});

        try {
          const { data: edgeData, error: edgeErr } = await supabase.functions.invoke('delete-account', {
            headers: {
              Authorization: `Bearer ${accessToken}`,
            },
          });
          if (!edgeErr && edgeData?.success !== false) {
            edgeSucceeded = true;
            // Finalize server vault/cookie/table cleanup now that Supabase Edge deletion succeeded
            await fetch('/api/user/delete-account', {
              method: 'POST',
              credentials: 'include',
              headers: buildHeaders(accessToken),
              body: JSON.stringify({
                userId: uid,
                email,
                refreshToken,
                serverSessionToken: srvToken,
                subscriptionId: localSubId || undefined,
                edgeDeleted: true,
              }),
            }).catch(() => {});
          } else {
            edgeErrorMsg = edgeData?.error || edgeErr?.message || '';
          }
        } catch (edgeErr) {
          edgeErrorMsg = edgeErr?.message || '';
        }
      }

      if (!serverOk && !edgeSucceeded) {
        const failErr = new Error(
          serverData?.error ||
            edgeErrorMsg ||
            'Unable to delete your account from Supabase. Please confirm your password or sign back in and try again.'
        );
        if (serverData?.code) failErr.code = serverData.code;
        if (serverData?.reauthRequired) failErr.reauthRequired = true;
        throw failErr;
      }

      // Mark explicit sign-out and clear all client state + IndexedDB AFTER Supabase deletion succeeds
      explicitSignOutRef.current = true;
      lastLoadedTokenRef.current = '';
      clearUserOnboardedMark(uid, email);
      clearSignupOnboardingPending();
      setSignupOnboardingPendingState(false);
      await clearAllPhotoData().catch(() => {});
      resetClientAccountState();
      try {
        localStorage.clear();
        sessionStorage.clear();
      } catch {
        /* ignore storage error */
      }

      try {
        await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
      } catch (supaErr) {
        console.debug('[AUTH] Supabase cleanup note:', supaErr);
      }

      setUser(null);
      setIsAuthenticated(false);
      setAuthError(null);
      broadcastProfileSync('SIGNED_OUT');
      return true;
    } finally {
      setIsLoadingAuth(false);
    }
  }, [user]);

  const changePassword = useCallback(async ({ newPassword, currentPassword, email, recoveryCode }) => {
    const cleanNewPass = (newPassword || '').trim();
    if (!cleanNewPass || cleanNewPass.length < 6) {
      throw new Error('New password must be at least 6 characters.');
    }

    const token = localStorage.getItem('washek_auth_token') || '';
    const targetEmail = (email || user?.email || '').trim().toLowerCase();

    const response = await fetch('/api/auth/change-password', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        newPassword: cleanNewPass,
        currentPassword: currentPassword ? String(currentPassword) : undefined,
        email: targetEmail || undefined,
        accessToken: token || undefined,
        recoveryCode: recoveryCode ? String(recoveryCode).trim() : undefined,
      }),
    });

    const data = await response.json();
    if (!response.ok || !data?.success) {
      throw new Error(data?.error || 'Unable to update password. Please check your credentials and try again.');
    }

    return data;
  }, [user?.email]);

  const resetPassword = useCallback(async (email) => {
    const cleanEmail = (email || '').trim();
    if (!cleanEmail) {
      throw new Error('Please enter your email address.');
    }

    const response = await fetch('/api/auth/reset-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: cleanEmail }),
    });
    const data = await response.json();
    if (response.ok && data?.success) {
      return true;
    }

    throw new Error(data?.error || 'Password reset request failed.');
  }, []);

  const logout = useCallback(async () => {
    explicitSignOutRef.current = true;
    clearSignupOnboardingPending();
    setSignupOnboardingPendingState(false);
    try {
      const currentEmail = user?.email
        ? String(user.email).toLowerCase().trim()
        : (() => {
            const raw = localStorage.getItem('washek_user');
            const parsed = raw ? JSON.parse(raw) : null;
            return parsed?.email ? String(parsed.email).toLowerCase().trim() : '';
          })();
      if (currentEmail) {
        localStorage.setItem('washek_last_photo_owner', currentEmail);
      }
    } catch {
      // ignore
    }
    try {
      await Promise.race([
        flushPendingEntitySync().catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 2500)),
      ]);
    } catch {
      // non-blocking sync flush prior to clearing local caches
    }
    resetSyncManagerState();
    resetClientAccountState({ preservePhotos: true, clearEntityCaches: true, clearSettingsTimestamp: true });
    try {
      await Promise.allSettled([
        supabase.auth.signOut().catch(() => {}),
        fetch('/api/auth/logout', { method: 'POST', credentials: 'include' }).catch(() => {}),
      ]);
    } catch (err) {
      console.warn('[AUTH] Sign out error:', err);
    } finally {
      lastLoadedTokenRef.current = '';
      invalidateCurrentUserCache();
      setUser(null);
      setIsAuthenticated(false);
      setAuthError(null);
      broadcastProfileSync('SIGNED_OUT');
    }
  }, [user?.email]);

  const syncSupabaseSession = useCallback(async (session, profileData = null, serverSessionToken = '') => {
    if (!session?.access_token) return null;
    explicitSignOutRef.current = false;
    lastLoadedTokenRef.current = session.access_token;
    invalidateCurrentUserCache();
    resetSyncManagerState();
    try {
      localStorage.setItem('washek_auth_token', session.access_token);
      if (session.refresh_token) {
        localStorage.setItem('washek_refresh_token', session.refresh_token);
      }
      if (serverSessionToken) {
        localStorage.setItem('washek_srv_session', serverSessionToken);
      }
      await Promise.race([
        syncClientSessionSafely({
          ...session,
          refresh_token: session.refresh_token || localStorage.getItem('washek_refresh_token') || '',
        }).catch(() => null),
        new Promise((resolve) => setTimeout(resolve, 300)),
      ]);
    } catch {
      // ignore storage/session errors
    }

    const updatedUser = formatAthleteUser(
      session.user || { id: profileData?.id, email: profileData?.email || user?.email },
      profileData || {}
    );
    if (updatedUser) {
      updatedUser.onboarded =
        user?.onboarded === true ? true : profileData?.onboarded ?? user?.onboarded ?? true;
      setUser(updatedUser);
      setIsAuthenticated(true);
      try {
        localStorage.setItem('washek_user', JSON.stringify(updatedUser));
      } catch {
        // ignore
      }
      broadcastProfileSync('PROFILE_UPDATED', { user: updatedUser });
      hydrateUserAccountData(updatedUser, { force: true }).catch(() => {});
    }
    return updatedUser;
  }, [formatAthleteUser, user]);

  const navigateToLogin = useCallback(() => {
    window.location.assign('/login');
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        setUser,
        isAuthenticated,
        isLoadingAuth,
        isLoadingPublicSettings,
        authError,
        appPublicSettings,
        authChecked,
        signupOnboardingPending,
        completeSignupOnboarding,
        signInWithGoogle,
        signInWithEmail,
        signUpWithEmail,
        changePassword,
        deleteAccount,
        resetPassword,
        logout,
        syncSupabaseSession,
        navigateToLogin,
        checkUserAuth,
        checkAppState: checkUserAuth,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);

  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }

  return context;
};
