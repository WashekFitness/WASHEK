import {
  useState,
  useEffect,
  useRef,
  useMemo,
  useCallback,
} from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import {
  supabaseApi,
} from '@/lib/supabaseApi';

import {
  Button,
} from '@/components/ui/button';

import {
  Textarea,
} from '@/components/ui/textarea';

import {
  Send,
  Zap,
  Lock,
  Plus,
  MessagesSquare,
  Trash2,
  Edit2,
  Check,
  X,
  ChevronDown,
  Clock,
} from 'lucide-react';

import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from '@/components/ui/sheet';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';

import {
  cn,
} from '@/lib/utils';

import {
  getServerMessageStats,
  getCachedMessageStats,
  getPlanLimit,
} from '@/lib/messageLimit';
import {
  applySubscriptionUpgrade,
  getPlanRank,
  hasPlan,
  isActiveSubscriptionStatus,
  normalizePlan,
  resolveEffectivePlan,
} from '@/lib/subscription';
import { fetchServerEntitlement } from '@/lib/stripeCheckout';
import {
  kaelStore,
  useKaelStore,
  getMessageChatId,
} from '@/lib/kaelStore';
import { useAuth } from '@/lib/AuthContext';
import { useMidnightSync } from '@/hooks/useMidnightSync';
import { getLocalDateKey, getUserTimeZone } from '@/lib/dateUtils';
import {
  fetchKaelAppContext,
  validateKaelRoute,
} from '@/lib/kaelAppContext';

import {
  useAppSettings,
} from '@/lib/AppSettingsContext';

import MessageBubble from '@/components/kael/MessageBubble';

function formatRelativeTime(dateString) {
  if (!dateString) return '';
  const date = new Date(dateString);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffSec = Math.floor(diffMs / 1000);
  const diffMin = Math.floor(diffSec / 60);
  const diffHours = Math.floor(diffMin / 60);
  const diffDays = Math.floor(diffHours / 24);

  if (diffSec < 60) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  if (diffHours < 24) return `${diffHours}h ago`;
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 7) return `${diffDays}d ago`;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}


function isMobileTouchViewport() {
  if (typeof window === 'undefined') return false;
  return Boolean(
    window.matchMedia?.('(max-width: 639px), (pointer: coarse)')?.matches
  );
}


export default function Kael() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const {
    settings,
    toggleManualRestDay,
    isRestDayMarked,
  } = useAppSettings();

  const [
    user,
    setUser,
  ] = useState(null);

  const {
    messages,
    conversations,
    activeChatId,
    sendingChatIds,
    isSending: loading,
  } = useKaelStore();

  const [
    isHistoryOpen,
    setIsHistoryOpen,
  ] = useState(false);

  const [
    deleteConfirmChatId,
    setDeleteConfirmChatId,
  ] = useState(null);

  const [
    editingChatId,
    setEditingChatId,
  ] = useState(null);

  const [
    editingTitle,
    setEditingTitle,
  ] = useState('');

  const [
    input,
    setInput,
  ] = useState('');

  const [
    stats,
    setStatsRaw,
  ] = useState(() => {
    try {
      const stored = typeof localStorage !== 'undefined' ? localStorage.getItem('washek_user') : null;
      if (stored) {
        const u = JSON.parse(stored);
        const uPlan = resolveEffectivePlan(u);
        return getCachedMessageStats(u, uPlan);
      }
    } catch (_initErr) {
      // Storage read fallback
    }
    return null;
  });

  const setStats = useCallback((nextOrUpdater) => {
    setStatsRaw((prev) => {
      const next = typeof nextOrUpdater === 'function' ? nextOrUpdater(prev) : nextOrUpdater;
      if (!next) return prev;
      const validPrevMonth = /^\d{4}-\d{2}$/.test(String(prev?.monthKey || ''));
      const validNextMonth = /^\d{4}-\d{2}$/.test(String(next?.monthKey || ''));
      const sameAccount =
        !prev?.userId ||
        !next?.userId ||
        String(prev.userId) === String(next.userId) ||
        (prev?.userEmail && next?.userEmail && prev.userEmail === next.userEmail);

      // Never allow message count to decrease mid-month; only reset when monthKey rolls to a new month
      if (
        prev &&
        sameAccount &&
        validPrevMonth &&
        (!validNextMonth || prev.monthKey === next.monthKey) &&
        typeof prev.used === 'number' &&
        typeof next.used === 'number' &&
        next.used < prev.used
      ) {
        const limit = Number(next.limit || prev.limit || 100);
        return {
          ...next,
          used: prev.used,
          limit,
          remaining: Math.max(0, limit - prev.used),
          monthKey: prev.monthKey,
        };
      }
      return next;
    });
  }, []);

  const { user: authUser, setUser: setAuthUser } = useAuth() || {};
  const effectiveUser = (() => {
    if (authUser && user) {
      return getPlanRank(resolveEffectivePlan(authUser)) >= getPlanRank(resolveEffectivePlan(user))
        ? { ...user, ...authUser }
        : { ...authUser, ...user };
    }
    return authUser || user;
  })();

  const { timeZone } = useMidnightSync(effectiveUser);

  const bottomRef =
    useRef(null);

  const messagesContainerRef =
    useRef(null);

  /*
   * Keeps the message box ready for typing so the user does not
   * have to click it again after Kael responds.
   */
  const inputRef =
    useRef(null);

  const lastScrolledChatRef =
    useRef(null);

  const wasLoadingRef =
    useRef(false);

  const appContextTextRef =
    useRef('');

  const executedActionKeysRef =
    useRef(new Set());

  /*
   * Current active conversation metadata
   */
  const activeConversation = useMemo(() => {
    return conversations.find((c) => c.id === activeChatId) || null;
  }, [conversations, activeChatId]);

  /*
   * Current active conversation messages (isolated memory for this chat)
   */
  const activeMessages = useMemo(() => {
    if (!activeChatId) return [];
    return messages.filter((message) => getMessageChatId(message) === activeChatId);
  }, [messages, activeChatId]);

  /*
   * ==========================================================
   * LOAD USER & TIMEZONE SYNCHRONIZATION
   * ==========================================================
   */

  useEffect(() => {
    let active = true;

    supabaseApi.auth
      .me(true)
      .then(async (u) => {
        if (!active) {
          return;
        }

        let loadedUser = u || authUser;
        if (loadedUser) {
          setUser(loadedUser);
        }

        if (loadedUser && !hasPlan(loadedUser, 'elite') && (loadedUser.id || loadedUser.email)) {
          try {
            const ent = await fetchServerEntitlement({
              userId: loadedUser.id,
              email: loadedUser.email,
              cancelledAtIso: loadedUser.subscription_cancelled_at || null,
            });
            if (active && ent?.active && ent.plan && ent.plan !== 'free') {
              const curRank = getPlanRank(resolveEffectivePlan(loadedUser));
              const entRank = getPlanRank(ent.plan);
              if (entRank > curRank) {
                applySubscriptionUpgrade(ent.plan, ent.status, {
                  persistReceipt: true,
                  timestamp: ent.timestamp,
                  syncServer: false,
                });
                loadedUser = {
                  ...loadedUser,
                  subscription_plan: ent.plan,
                  subscription_status: ent.status,
                  plan: ent.plan,
                  tier: ent.plan,
                  subscription_tier: ent.plan,
                  subscription_cancelled_at: null,
                };
                setUser(loadedUser);
                setAuthUser?.(loadedUser);
              }
            }
          } catch {
            // ignore entitlement probe error
          }
        }

        const effectiveTz = timeZone || getUserTimeZone(loadedUser);
        getServerMessageStats(effectiveTz)
          .then((serverStats) => {
            if (active && serverStats) {
              setStats(serverStats);
            }
          })
          .catch((statsError) => {
            console.error(
              '[KAEL] Failed to load server usage:',
              statsError
            );
          });
      })
      .catch((error) => {
        console.error(
          '[KAEL] Failed to load user:',
          error
        );
        const effectiveTz = timeZone || getUserTimeZone(authUser);
        getServerMessageStats(effectiveTz)
          .then((serverStats) => {
            if (active && serverStats) {
              setStats(serverStats);
            }
          })
          .catch(() => {});
      });

    return () => {
      active = false;
    };
  }, [timeZone, authUser?.id]);

  // Real-time listener for quota and subscription updates dispatched anywhere in the app
  useEffect(() => {
    const handleQuotaUpdate = (e) => {
      if (e?.detail) {
        setStats(e.detail);
      }
    };

    const handleSubUpdate = (e) => {
      const rawPlan = normalizePlan(e.detail?.plan || e.detail?.subscription_plan || 'free');
      const rawStatus = String(
        e.detail?.status || e.detail?.subscription_status || (rawPlan === 'free' ? 'canceled' : 'active')
      ).toLowerCase().trim();
      const activeSub = rawPlan !== 'free' && isActiveSubscriptionStatus(rawStatus);
      const nextPlan = activeSub ? rawPlan : 'free';
      if (e.detail?.plan || e.detail?.status || e.detail?.subscription_plan || e.detail?.subscription_status) {
        setUser((prev) =>
          prev
            ? {
                ...prev,
                subscription_plan: nextPlan,
                subscription_status: rawStatus,
                plan: nextPlan,
                tier: nextPlan,
                subscription_tier: nextPlan,
              }
            : prev
        );
      }
    };

    window.addEventListener('kael-quota-updated', handleQuotaUpdate);
    window.addEventListener('washek_subscription_updated', handleSubUpdate);
    window.addEventListener('washek_user_changed', handleSubUpdate);
    return () => {
      window.removeEventListener('kael-quota-updated', handleQuotaUpdate);
      window.removeEventListener('washek_subscription_updated', handleSubUpdate);
      window.removeEventListener('washek_user_changed', handleSubUpdate);
    };
  }, []);

  // Automatically refresh usage when midnight strikes in the user's timezone
  useEffect(() => {
    const handleMidnightReset = () => {
      getServerMessageStats(timeZone)
        .then((serverStats) => {
          if (serverStats) setStats(serverStats);
        })
        .catch(() => {});
    };

    window.addEventListener('calendar-day-reset', handleMidnightReset);
    return () => {
      window.removeEventListener('calendar-day-reset', handleMidnightReset);
    };
  }, [timeZone]);


  /*
   * ==========================================================
   * BACKGROUND REMOTE SYNC (NON-DESTRUCTIVE)
   * ==========================================================
   */

  useEffect(() => {
    const currentUserId = user?.id || authUser?.id || authUser?.uid || authUser?.email || 'guest';
    kaelStore.syncWithRemote(currentUserId);
  }, [
    user?.id,
    authUser?.id,
    authUser?.uid,
    authUser?.email,
  ]);


  // Register live UI callbacks so background Kael execution updates this mounted view seamlessly
  useEffect(() => {
    return kaelStore.registerUICallbacks({
      navigate,
      onQuotaUpdate: (updatedQuota) => {
        setStats(updatedQuota);
      },
      onUserQuotaSync: (newUsed, effectiveMonthKey) => {
        const syncProfile = (prev) => {
          if (!prev) return prev;
          const prevSameMonth =
            prev.kael_msg_month === effectiveMonthKey && typeof prev.kael_msg_count === 'number'
              ? prev.kael_msg_count
              : 0;
          const finalCount = Math.max(prevSameMonth, newUsed);
          return {
            ...prev,
            kael_msg_count: finalCount,
            kael_msg_month: effectiveMonthKey,
          };
        };
        setUser(syncProfile);
        if (setAuthUser) {
          setAuthUser(syncProfile);
        }
      },
      onContextUpdated: (summaryText) => {
        if (summaryText) {
          appContextTextRef.current = summaryText;
        }
      },
      onReplyComplete: () => {
        if (isMobileTouchViewport()) return;
        window.requestAnimationFrame(() => {
          inputRef.current?.focus({ preventScroll: true });
        });
      },
    });
  }, [navigate, setStats, setAuthUser]);


  /*
   * ==========================================================
   * CONVERSATION ACTIONS
   * ==========================================================
   */

  const handleNewChat = () => {
    kaelStore.createNewChat();
    setIsHistoryOpen(false);
    setInput('');
    if (!isMobileTouchViewport()) {
      window.requestAnimationFrame(() => {
        inputRef.current?.focus({ preventScroll: true });
      });
    }
  };

  const handleSelectChat = (chatId) => {
    if (chatId === activeChatId) {
      setIsHistoryOpen(false);
      return;
    }
    kaelStore.selectChat(chatId);
    setIsHistoryOpen(false);
    setInput('');
    if (!isMobileTouchViewport()) {
      window.requestAnimationFrame(() => {
        inputRef.current?.focus({ preventScroll: true });
      });
    }
  };

  const handleDeleteChat = async (chatId) => {
    if (!chatId) {
      setDeleteConfirmChatId(null);
      return;
    }
    setDeleteConfirmChatId(null);
    await kaelStore.deleteChat(chatId);
  };

  const handleRenameChat = (chatId, newTitle) => {
    kaelStore.renameChat(chatId, newTitle);
    setEditingChatId(null);
  };


  /*
   * ==========================================================
   * KEEP BOTTOM VISIBLE
   * ==========================================================
   */

  useEffect(() => {
    const isInitialOrChatSwitch =
      lastScrolledChatRef.current !== activeChatId;
    lastScrolledChatRef.current = activeChatId;
    const el = messagesContainerRef.current;
    if (!el) return undefined;

    if (isInitialOrChatSwitch) {
      el.scrollTop = el.scrollHeight;
      let raf2 = 0;
      const raf1 = window.requestAnimationFrame(() => {
        if (messagesContainerRef.current) {
          messagesContainerRef.current.scrollTop = messagesContainerRef.current.scrollHeight;
        }
        raf2 = window.requestAnimationFrame(() => {
          if (messagesContainerRef.current) {
            messagesContainerRef.current.scrollTop = messagesContainerRef.current.scrollHeight;
          }
        });
      });
      return () => {
        window.cancelAnimationFrame(raf1);
        if (raf2) window.cancelAnimationFrame(raf2);
      };
    }

    el.scrollTo({
      top: el.scrollHeight,
      behavior: 'smooth',
    });
    return undefined;
  }, [
    activeMessages.length,
    loading,
    activeMessages[
      activeMessages.length - 1
    ]?.content,
    activeChatId,
  ]);

  // Keep latest message visible inside the chat scroller when mobile virtual keyboard opens
  useEffect(() => {
    if (typeof window === 'undefined' || !window.visualViewport) return undefined;
    const onVvResize = () => {
      if (document.activeElement !== inputRef.current) return;
      const el = messagesContainerRef.current;
      if (el) {
        el.scrollTo({ top: el.scrollHeight, behavior: 'auto' });
      }
    };
    window.visualViewport.addEventListener('resize', onVvResize);
    return () => {
      window.visualViewport?.removeEventListener('resize', onVvResize);
    };
  }, []);


  /*
   * ==========================================================
   * PLAN / MESSAGE LIMIT
   * ==========================================================
   */

  const plan = resolveEffectivePlan(effectiveUser);

  const effectiveTz = timeZone || getUserTimeZone(effectiveUser);
  const activeLimit = getPlanLimit(plan);

  const baseStats =
    stats ||
    getCachedMessageStats(
      effectiveUser,
      plan,
      effectiveTz
    );

  const displayStats = baseStats
    ? {
        ...baseStats,
        plan,
        limit: activeLimit,
        remaining: Math.max(0, activeLimit - Number(baseStats.used || 0)),
      }
    : null;

  const atLimit =
    displayStats
      ? displayStats.remaining === 0
      : false;


  /*
   * Return focus on desktop only after a reply completes (never steal focus on initial mount or touch devices)
   */
  useEffect(() => {
    const finishedReply = wasLoadingRef.current && !loading;
    wasLoadingRef.current = loading;
    if (
      finishedReply &&
      !atLimit &&
      !isMobileTouchViewport()
    ) {
      window.requestAnimationFrame(() => {
        inputRef.current?.focus({ preventScroll: true });
      });
    }
  }, [
    loading,
    atLimit,
  ]);


  const firstName =
    effectiveUser?.first_name ||
    effectiveUser?.full_name?.split(
      ' '
    )[0] ||
    '';


  /*
   * Preload live app context snapshot (program, today workout/rest day, nutrition, maxes, heatmap)
   */
  useEffect(() => {
    let active = true;
    fetchKaelAppContext({
      user: effectiveUser,
      settings,
      timeZone: effectiveTz,
    })
      .then((ctx) => {
        if (ctx?.summaryText) {
          kaelStore.setCachedContextText(ctx.summaryText);
          if (active) {
            appContextTextRef.current = ctx.summaryText;
          }
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [
    effectiveUser?.id,
    effectiveUser?.email,
    effectiveUser?.subscription_plan,
    effectiveUser?.subscription_status,
    settings?.manualRestDays,
    settings?.unit,
    effectiveTz,
  ]);

  const executeKaelAction = useCallback(
    async (action, { isAuto = false, messageId = null } = {}) => {
      if (!action) return;
      const dedupeKey = messageId ? `${messageId}:${action.id}` : null;
      if (isAuto && dedupeKey && executedActionKeysRef.current.has(dedupeKey)) {
        return;
      }
      if (dedupeKey) {
        executedActionKeysRef.current.add(dedupeKey);
      }

      if (action.type === 'go' || action.type === 'navigate') {
        if (isAuto && action.type !== 'go') return;
        if (!action.route) return;
        const authorizedRoute = validateKaelRoute(action.route, effectiveUser || plan);
        if (!authorizedRoute) {
          if (!isAuto) {
            toast.error('Upgrade your plan to access that feature.');
          }
          return;
        }
        if (isAuto) {
          toast.info(`Taking you to ${action.label}…`);
          window.setTimeout(() => {
            navigate(authorizedRoute);
          }, 600);
        } else {
          navigate(authorizedRoute);
        }
        return;
      }

      if (action.type === 'log_food' || action.type === 'ask_log_food') {
        if (isAuto && action.type !== 'log_food') return;
        const userKey = effectiveUser?.email || effectiveUser?.id || 'athlete';
        const todayKey = getLocalDateKey(new Date(), effectiveTz);
        try {
          await supabaseApi.entities.NutritionEntry.create({
            food_name: action.food_name,
            calories: action.calories,
            protein_g: action.protein_g,
            carbs_g: action.carbs_g,
            fat_g: action.fat_g,
            meal_type: action.meal_type || 'snack',
            serving_size: '1 serving',
            date: todayKey,
            created_by: userKey,
          });
          queryClient.invalidateQueries({ queryKey: ['nutrition'] });
          toast.success(`Logged ${action.food_name} (${action.calories} kcal)`);
          fetchKaelAppContext({ user: effectiveUser, settings, timeZone: effectiveTz })
            .then((ctx) => {
              if (ctx?.summaryText) appContextTextRef.current = ctx.summaryText;
            })
            .catch(() => {});
        } catch (err) {
          toast.error(err?.message || 'Could not log food entry.');
        }
        return;
      }

      if (action.type === 'log_rest_day' || action.type === 'ask_log_rest_day') {
        if (isAuto && action.type !== 'log_rest_day') return;
        const todayKey = getLocalDateKey(new Date(), effectiveTz);
        const alreadyRest = isRestDayMarked?.(todayKey);
        if (isAuto && alreadyRest) {
          return;
        }
        if (!alreadyRest) {
          toggleManualRestDay?.(todayKey);
          queryClient.invalidateQueries({ queryKey: ['logs'] });
          queryClient.invalidateQueries({ queryKey: ['programs'] });
          toast.success('Today has been marked as a Rest Day.');
          fetchKaelAppContext({ user: effectiveUser, settings, timeZone: effectiveTz })
            .then((ctx) => {
              if (ctx?.summaryText) appContextTextRef.current = ctx.summaryText;
            })
            .catch(() => {});
        } else {
          toast.info('Today is already marked as a Rest Day.');
        }
      }
    },
    [effectiveUser, effectiveTz, isRestDayMarked, navigate, queryClient, settings, toggleManualRestDay]
  );

  /*
   * ==========================================================
   * SEND MESSAGE (BACKGROUND-RESILIENT VIA kaelStore)
   * ==========================================================
   */

  const sendMessage = (overrideText = null) => {
    const candidateText =
      typeof overrideText === 'string' ? overrideText : input;
    const trimmed = candidateText.trim();

    if (!trimmed || loading || atLimit) {
      return;
    }

    if (typeof overrideText !== 'string') {
      setInput('');
    }

    kaelStore.sendMessageInBackground({
      text: trimmed,
      effectiveUser,
      plan,
      settings,
      timeZone: effectiveTz,
      cachedContextText: appContextTextRef.current,
      currentStats: displayStats,
    });
  };


  /*
   * ==========================================================
   * KEYBOARD HANDLING
   * ==========================================================
   */

  const handleKeyDown =
    (event) => {

      if (
        event.key ===
          'Enter' &&
        !event.shiftKey
      ) {
        event.preventDefault();

        if (
          !loading &&
          input.trim()
        ) {
          sendMessage();
        }
      }
    };


  /*
   * ==========================================================
   * GREETING
   * ==========================================================
   */

  const greeting = {
    id:
      '_greeting',
    role:
      'assistant',
    content:
      `Hey${
        firstName
          ? `, ${firstName}`
          : ''
      }! I'm **Kael**, your coach. What do you need? 💪`,
  };


  return (
    <div className="
      flex
      flex-col
      flex-1
      h-full
      max-h-full
      w-full
      min-h-0
      min-w-0
      overflow-hidden
      relative
    ">

      {/* ======================================================
          HEADER
          ====================================================== */}

      <div className="
        px-4
        sm:px-6
        py-3
        safe-top-compact
        border-b
        border-border
        bg-card/75
        backdrop-blur-xl
        flex-shrink-0
      ">

        <div className="
          flex
          items-center
          gap-3
          max-w-4xl
          mx-auto
          w-full
        ">

          {/* Avatar */}
          <div className="relative shrink-0">
            <div className="
              w-10
              h-10
              rounded-2xl
              bg-gradient-to-br
              from-primary/30
              to-primary/10
              flex
              items-center
              justify-center
              border
              border-primary/45
              shadow-[0_0_18px_rgba(37,99,235,0.4)]
            ">
              <Zap className="
                w-5
                h-5
                text-primary
              " />
            </div>
            <span
              className="absolute -bottom-0.5 -right-0.5 flex h-2.5 w-2.5"
              title="Kael Active"
            >
              <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-accent ring-2 ring-card" />
            </span>
          </div>


          {/* Title & Active Chat Selector Trigger */}
          <div className="min-w-0 flex-1">

            <div className="flex items-center gap-2">
              <h1 className="
                font-heading
                font-bold
                text-lg
                leading-tight
              ">
                Kael
              </h1>

              <span className="text-[10px] font-semibold text-accent uppercase tracking-wider hidden xs:inline">
                · Performance Coach
              </span>
            </div>

            <button
              type="button"
              onClick={() => setIsHistoryOpen(true)}
              className="
                group
                mt-0.5
                inline-flex
                items-center
                gap-1.5
                text-xs
                bg-muted/40
                hover:bg-muted/80
                px-2.5
                py-0.5
                rounded-md
                border
                border-border/80
                dark:border-white/[0.06]
                text-muted-foreground
                hover:text-foreground
                transition-all
                max-w-[200px]
                sm:max-w-xs
                truncate
              "
              title="Switch or view all conversations"
            >
              <MessagesSquare className="w-3 h-3 text-primary flex-shrink-0" />
              <span className="truncate font-medium text-foreground/90">
                {activeConversation?.title || 'Current Chat'}
              </span>
              <ChevronDown className="w-3 h-3 text-muted-foreground/70 group-hover:text-foreground flex-shrink-0 transition-transform" />
            </button>

          </div>


          {/* Header Action Buttons */}
          <div className="
            ml-auto
            flex
            items-center
            gap-1.5
            flex-shrink-0
          ">

            {/* "+ New Chat" Button */}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleNewChat}
              className="
                h-9
                px-2.5
                text-xs
                font-semibold
                rounded-xl
                border-primary/30
                hover:border-primary/60
                hover:bg-primary/10
                text-primary
                gap-1
              "
              title="Start a new chat (fresh memory)"
            >
              <Plus className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">New Chat</span>
            </Button>

            {/* Quota Indicator */}
            {displayStats && (
              <span
                className={cn(
                  `
                    text-[10px]
                    font-semibold
                    px-2
                    py-0.5
                    rounded-full
                    border
                    whitespace-nowrap
                    shrink-0
                  `,
                  atLimit
                    ? `
                      border-destructive/40
                      text-destructive
                      bg-destructive/10
                    `
                    : `
                      border-border
                      text-muted-foreground
                      bg-muted/50
                    `
                )}
              >
                {
                  displayStats.remaining
                }{' '}
                msg left
              </span>
            )}

          </div>

        </div>

      </div>


      {/* ======================================================
          MESSAGES
          ====================================================== */}

      <div
        ref={messagesContainerRef}
        className="
          flex-1
          min-h-0
          min-w-0
          overflow-y-auto
          overflow-x-hidden
          overscroll-y-contain
          touch-pan-y
          px-4
          sm:px-6
          py-4
        "
        style={{ WebkitOverflowScrolling: 'touch' }}
      >
        <div className="max-w-4xl mx-auto w-full space-y-4">

          {activeMessages.length ===
            0 &&
            !loading && (
              <MessageBubble
                msg={
                  greeting
                }
                isUser={
                  false
                }
                userOrPlan={effectiveUser || plan}
              />
            )}


          {activeMessages.map(
            (message) => {

              const isTypingMessage =
                Boolean(message.isStreaming) ||
                String(
                  message.id
                ).startsWith(
                  '_typing_'
                );

              return (
                <div
                  key={
                    message.id
                  }
                  className={cn(
                    'min-w-0 max-w-full',
                    isTypingMessage ? 'kael-typing-message' : undefined
                  )}
                >

                  <MessageBubble
                    msg={
                      message
                    }
                    isUser={
                      message.role ===
                      'user'
                    }
                    userOrPlan={effectiveUser || plan}
                    onRetry={(retryText) => sendMessage(retryText)}
                    onAction={(action) =>
                      executeKaelAction(action, {
                        isAuto: false,
                        messageId: message.id,
                      })
                    }
                  />

                </div>
              );
            }
          )}


          <div
            ref={
              bottomRef
            }
          />

        </div>

      </div>


      {/* ======================================================
          LIMIT NOTICE
          ====================================================== */}

      {atLimit && (
          <div className="
            mx-4
            sm:mx-6
            mb-2
            p-4
            rounded-2xl
            bg-destructive/10
            border
            border-destructive/30
            flex
            items-start
            gap-3
            flex-shrink-0
            max-w-4xl
            lg:mx-auto
            lg:w-full
          ">

            <Lock className="
              w-4
              h-4
              text-destructive
              mt-0.5
              flex-shrink-0
            " />


            <div>

              <p className="
                text-sm
                font-semibold
                text-destructive
              ">
                Monthly limit reached
              </p>


              <p className="
                text-xs
                text-muted-foreground
                mt-0.5
              ">
                You've used all{' '}
                {
                  displayStats?.limit
                }{' '}
                messages this month.
                Upgrade your plan to keep
                chatting with Kael. Resets
                at the start of next month.
              </p>

            </div>

          </div>
        )}


      {/* ======================================================
          RESET NOTE
          ====================================================== */}

      {displayStats &&
        !atLimit && (
          <p className="
            text-[10px]
            text-muted-foreground
            text-center
            pb-1
            px-4
            flex-shrink-0
          ">
            {
              displayStats.remaining
            }{' '}
            of{' '}
            {
              displayStats.limit
            }{' '}
            messages left · resets monthly
          </p>
        )}


      {/* ======================================================
          INPUT
          ====================================================== */}

      <div
        className="
          px-4
          sm:px-6
          py-2.5
          sm:py-3
          border-t
          border-border/90
          dark:border-white/[0.08]
          bg-card/98
          backdrop-blur-xl
          flex-shrink-0
        "
      >

        <div className="max-w-4xl mx-auto w-full">

          <div className="
            flex
            gap-2
            items-end
            w-full
            min-w-0
          ">

            <Textarea
              ref={
                inputRef
              }
              value={
                input
              }
              onChange={
                (event) =>
                  setInput(
                    event.target.value
                  )
              }
              onKeyDown={
                handleKeyDown
              }
              placeholder={
                atLimit
                  ? 'Upgrade to keep chatting…'
                  : 'Ask Kael anything…'
              }
              disabled={
                atLimit ||
                loading
              }
              className="
                flex-1
                min-w-0
                w-full
                min-h-[44px]
                max-h-32
                resize-none
                rounded-2xl
                border-border/90
                dark:border-white/[0.08]
                bg-background
                focus-visible:border-primary/50
                focus-visible:ring-1
                focus-visible:ring-primary/30
                text-sm
                py-2.5
                px-4
                shadow-inner
                [overflow-wrap:anywhere]
                [word-break:break-word]
              "
              rows={1}
            />

            <Button
              type="button"
              size="icon"
              className="
                h-11
                w-11
                rounded-2xl
                bg-gradient-to-r
                from-primary
                to-blue-600
                hover:from-primary/95
                hover:to-blue-600/95
                text-white
                shadow-[0_0_20px_rgba(37,99,235,0.45)]
                hover:shadow-[0_0_28px_rgba(37,99,235,0.65)]
                disabled:opacity-40
                disabled:shadow-none
                flex-shrink-0
                transition-all
              "
              disabled={
                !input.trim() ||
                loading ||
                atLimit
              }
              onClick={
                () => sendMessage()
              }
            >

              <Send className="w-4 h-4" />

            </Button>

          </div>

          <p className="mt-1 text-center text-[10px] text-muted-foreground/75 leading-tight px-1">
            Educational fitness guidance only — not medical advice. AI can make mistakes.
          </p>

        </div>

      </div>

      {/* ======================================================
          CONVERSATIONS DRAWER (SHEET)
          ====================================================== */}
      <Sheet open={isHistoryOpen} onOpenChange={setIsHistoryOpen}>
        <SheetContent
          side="left"
          className={cn(
            "kael-conversation-dropdown-container w-[88vw] sm:w-[380px] p-0 flex flex-col bg-background/95 backdrop-blur-xl border-r border-border",
            isHistoryOpen && "kael-conversation-dropdown-active active pt-safe-dropdown"
          )}
        >
          <SheetHeader className="p-4 pb-3 safe-sheet-header border-b border-border">
            <div className="flex items-center gap-2">
              <MessagesSquare className="w-5 h-5 text-primary" />
              <SheetTitle className="text-base font-bold">Your Conversations</SheetTitle>
            </div>
            <SheetDescription className="text-xs text-muted-foreground text-left">
              Each chat maintains its own dedicated memory so Kael stays accurately focused on that specific topic.
            </SheetDescription>
            <div className="pt-2">
              <Button
                type="button"
                onClick={handleNewChat}
                className="w-full h-9 rounded-xl font-heading font-semibold text-xs gap-1.5"
              >
                <Plus className="w-3.5 h-3.5" />
                Start New Chat
              </Button>
            </div>
          </SheetHeader>

          {/* List of Chats */}
          <div className="flex-1 overflow-y-auto p-3 space-y-2 pb-[calc(env(safe-area-inset-bottom,0px)+1.5rem)]">
            {conversations.length === 0 ? (
              <div className="text-center py-8 text-xs text-muted-foreground">
                No conversations yet.
              </div>
            ) : (
              conversations.map((chat) => {
                const isActive = chat.id === activeChatId;
                const isEditing = editingChatId === chat.id;

                return (
                  <div
                    key={chat.id}
                    className={cn(
                      'group relative rounded-xl border p-3 transition-all cursor-pointer text-left',
                      isActive
                        ? 'bg-primary/10 border-primary/50 text-foreground'
                        : 'bg-card/50 hover:bg-muted/60 border-border/60 hover:border-border text-foreground/80'
                    )}
                    onClick={() => {
                      if (!isEditing) {
                        handleSelectChat(chat.id);
                      }
                    }}
                  >
                    <div className="flex items-start justify-between gap-2">
                      {isEditing ? (
                        <div
                          className="flex items-center gap-1.5 flex-1"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <input
                            type="text"
                            value={editingTitle}
                            onChange={(e) => setEditingTitle(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                handleRenameChat(chat.id, editingTitle);
                              } else if (e.key === 'Escape') {
                                setEditingChatId(null);
                              }
                            }}
                            className="w-full bg-background border border-primary/50 rounded-lg px-2 py-1 text-xs text-foreground focus:outline-none"
                            autoFocus
                          />
                          <button
                            type="button"
                            onClick={() => handleRenameChat(chat.id, editingTitle)}
                            className="p-1 hover:text-primary rounded text-foreground"
                            title="Save"
                          >
                            <Check className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingChatId(null)}
                            className="p-1 hover:text-destructive rounded text-muted-foreground"
                            title="Cancel"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ) : (
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="font-heading font-semibold text-xs truncate">
                              {chat.title || 'Untitled Chat'}
                            </span>
                            {isActive && (
                              <span className="text-[9px] font-bold uppercase tracking-wider text-primary px-1.5 py-0.2 rounded-full bg-primary/20">
                                Active
                              </span>
                            )}
                            {sendingChatIds?.[chat.id] && (
                              <span className="text-[9px] font-semibold uppercase tracking-wider text-accent px-1.5 py-0.2 rounded-full bg-accent/15">
                                Replying…
                              </span>
                            )}
                          </div>
                          {chat.last_message && (
                            <p className="text-[11px] text-muted-foreground truncate mt-0.5">
                              {chat.last_message}
                            </p>
                          )}
                          <div className="flex items-center gap-1 mt-1 text-[10px] text-muted-foreground/70">
                            <Clock className="w-2.5 h-2.5" />
                            <span>{formatRelativeTime(chat.updated_at || chat.created_at)}</span>
                          </div>
                        </div>
                      )}

                      {!isEditing && (
                        <div
                          className="flex items-center gap-1 opacity-70 group-hover:opacity-100 transition-opacity"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setEditingChatId(chat.id);
                              setEditingTitle(chat.title || '');
                            }}
                            className="p-1 hover:text-foreground text-muted-foreground rounded transition-colors"
                            title="Rename chat"
                          >
                            <Edit2 className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteConfirmChatId(chat.id)}
                            className="p-1 hover:text-destructive text-muted-foreground rounded transition-colors"
                            title="Delete chat"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </SheetContent>
      </Sheet>

      {/* ======================================================
          DELETE CHAT CONFIRMATION DIALOG
          ====================================================== */}
      <AlertDialog
        open={Boolean(deleteConfirmChatId)}
        onOpenChange={(open) => !open && setDeleteConfirmChatId(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this conversation?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently delete the messages in this chat. Kael's memory for this conversation will be cleared.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (deleteConfirmChatId) {
                  handleDeleteChat(deleteConfirmChatId);
                }
              }}
              className="bg-destructive hover:bg-destructive/90 text-destructive-foreground font-semibold"
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

    </div>
  );
}
