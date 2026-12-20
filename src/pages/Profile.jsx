import {
  useState,
  useEffect,
  useRef,
  useCallback,
} from 'react';

import {
  useNavigate,
} from 'react-router-dom';

import {
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';

import {
  Card,
} from '@/components/ui/card';

import {
  Button,
} from '@/components/ui/button';

import {
  Badge,
} from '@/components/ui/badge';

import {
  Skeleton,
} from '@/components/ui/skeleton';

import {
  User,
  Camera,
  Trash2,
  Dumbbell,
  Target,
  Zap,
  Move,
} from 'lucide-react';

import AvatarAdjustModal from '@/components/profile/AvatarAdjustModal';
import AppSettingsModal from '@/components/AppSettingsModal';

import ExpandableText from '@/components/ExpandableText';

import PricingSection from '@/components/profile/PricingSection';

import QuickAccess from '@/components/layout/QuickAccess';

import { useAuth } from '@/lib/AuthContext';
import { isLogo, cleanseAvatarUrl } from '@/lib/avatarUtils';
import { getCachedActiveProgram, getCachedLogs } from '@/lib/cacheStore';

import {
  supabaseApi,
} from '@/lib/supabaseApi';

import {
  supabase,
} from '@/lib/supabase';

import {
  getCachedMessageStats,
  getServerMessageStats,
  getPlanLimit,
} from '@/lib/messageLimit';
import { resolveEffectivePlan, isActiveSubscriptionStatus, normalizePlan } from '@/lib/subscription';
import { useMidnightSync } from '@/hooks/useMidnightSync';

import {
  toast,
} from 'sonner';



export default function Profile() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user: authUser, setUser: setAuthUser } = useAuth();

  const [user, setUser] = useState(() => authUser);

  useEffect(() => {
    if (authUser) {
      setUser((prev) => {
        if (!prev) return authUser;
        try {
          if (JSON.stringify(prev) === JSON.stringify(authUser)) {
            return prev;
          }
        } catch {
          // fallback to shallow replace
        }
        return { ...prev, ...authUser };
      });
    }
  }, [authUser]);

  const avatarUploadInFlightRef = useRef(false);

  const fileInputRef = useRef(null);

  // Filter out any app logo from avatar URL so only custom photos are loaded
  const [avatarUrl, setAvatarUrl] = useState(() => {
    try {
      if (localStorage.getItem('washek_avatar_explicitly_removed') === 'true') {
        return null;
      }
      const stored = localStorage.getItem('washek_custom_avatar');
      if (stored && !isLogo(stored)) {
        return stored;
      }
      return null;
    } catch {
      return null;
    }
  });

  // Modal state for fine-grained image cropping, framing & positioning
  const [adjustModalOpen, setAdjustModalOpen] = useState(false);
  const [imageToAdjust, setImageToAdjust] = useState(null);

  const { timeZone } = useMidnightSync(user || authUser);

  const avatarKey = `${user?.id || user?.email || 'default'}_${user?.avatar_url || ''}_${user?.photo_url || ''}`;

  // Resolve avatarUrl with Supabase user.avatar_url as authoritative cross-device source of truth
  useEffect(() => {
    let cancelled = false;
    if (!(user?.id || user?.email)) return;

    const userKey = user.id || user.email;
    const remoteAvatar = user.avatar_url || (user.photo_url && !String(user.photo_url).startsWith('data:') ? user.photo_url : null) || null;

    if (avatarUploadInFlightRef.current) {
      return;
    }

    // If Supabase cleared avatar_url (e.g. removed on another device/window), clear local avatar caches immediately
    if (!remoteAvatar) {
      try {
        localStorage.removeItem(`washek_custom_avatar_${userKey}`);
        localStorage.removeItem(`washek_custom_avatar_src_${userKey}`);
        localStorage.removeItem('washek_custom_avatar');
      } catch {
        // ignore storage cleanup error
      }
      setAvatarUrl(null);
      return;
    }

    if (isLogo(remoteAvatar)) {
      try {
        localStorage.removeItem(`washek_custom_avatar_${userKey}`);
        localStorage.removeItem(`washek_custom_avatar_src_${userKey}`);
        localStorage.removeItem('washek_custom_avatar');
        const stored = localStorage.getItem('washek_user');
        if (stored) {
          const parsed = JSON.parse(stored);
          parsed.avatar_url = null;
          parsed.photo_url = null;
          localStorage.setItem('washek_user', JSON.stringify(parsed));
        }
      } catch {
        // Ignore storage cleanup error
      }
      if (user?.id) {
        supabaseApi.auth.updateMe({ avatar_url: null }).catch(() => {});
      }
      setAvatarUrl(null);
      return;
    }

    try {
      localStorage.removeItem('washek_avatar_explicitly_removed');
      const cachedSrc = localStorage.getItem(`washek_custom_avatar_src_${userKey}`) || '';
      const cachedImg = localStorage.getItem(`washek_custom_avatar_${userKey}`) || '';
      // Reuse local cropped data URL cache only when it matches the exact current remote avatar path
      if (cachedSrc === remoteAvatar && cachedImg && cachedImg.startsWith('data:') && !isLogo(cachedImg)) {
        setAvatarUrl(cachedImg);
        return;
      }
    } catch {
      // ignore local cache check error
    }

    const isRawStoragePath =
      !String(remoteAvatar).startsWith('data:') &&
      !String(remoteAvatar).startsWith('blob:') &&
      !String(remoteAvatar).startsWith('http://') &&
      !String(remoteAvatar).startsWith('https://');

    if (isRawStoragePath) {
      supabaseApi.storage
        .resolveMediaUrl(remoteAvatar, 60)
        .then((resolved) => {
          if (!cancelled) {
            setAvatarUrl(resolved || null);
          }
        })
        .catch(() => {
          if (!cancelled) setAvatarUrl(null);
        });
    } else {
      setAvatarUrl(remoteAvatar);
    }

    return () => {
      cancelled = true;
    };
  }, [avatarKey]);

  const handleImageUpload = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      toast.error('Please upload an image file (PNG, JPG, WEBP).');
      return;
    }

    if (file.size > 15 * 1024 * 1024) {
      toast.error('Image is too large. Please select an image under 15MB.');
      return;
    }

    const reader = new FileReader();
    reader.onload = (event) => {
      const rawDataUrl = event.target.result;
      // Open adjuster modal so user can adjust what part of the picture shows
      setImageToAdjust(rawDataUrl);
      setAdjustModalOpen(true);
    };
    reader.onerror = () => {
      toast.error('Could not load image file.');
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleSaveAdjustedAvatar = async (croppedDataUrl) => {
    const userKey = user?.id || user?.email || 'default';
    let cachedPreviousSrc = null;
    try {
      cachedPreviousSrc = localStorage.getItem(`washek_custom_avatar_src_${userKey}`) || null;
    } catch {
      cachedPreviousSrc = null;
    }
    const previousAvatarCandidates = Array.from(
      new Set(
        [
          user?.avatar_url,
          user?.photo_url,
          authUser?.avatar_url,
          authUser?.photo_url,
          cachedPreviousSrc && cachedPreviousSrc !== 'pending' ? cachedPreviousSrc : null,
        ].filter(Boolean)
      )
    );
    const previousAvatar = previousAvatarCandidates[0] || null;

    avatarUploadInFlightRef.current = true;

    try {
      localStorage.removeItem('washek_avatar_explicitly_removed');
      localStorage.setItem(`washek_custom_avatar_${userKey}`, croppedDataUrl);
      localStorage.setItem(`washek_custom_avatar_src_${userKey}`, 'pending');
      localStorage.setItem('washek_custom_avatar', croppedDataUrl);
    } catch (storageErr) {
      console.warn('LocalStorage error storing avatar:', storageErr);
    }

    setAvatarUrl(croppedDataUrl);
    setAdjustModalOpen(false);
    setImageToAdjust(null);
    window.dispatchEvent(new CustomEvent('washek_avatar_changed', { detail: { avatarUrl: croppedDataUrl } }));

    // Upload avatar to Supabase Storage and persist path to Supabase profiles & user_metadata
    try {
      const blobRes = await fetch(croppedDataUrl);
      const blob = await blobRes.blob();
      const ext = (blob.type || 'image/jpeg').includes('png') ? 'png' : 'jpg';
      const avatarFile = new File([blob], `avatar.${ext}`, { type: blob.type || 'image/jpeg' });
      const uploaded = await supabaseApi.storage.uploadFile({
        file: avatarFile,
        folder: 'avatars',
      });
      const remoteAvatarValue = uploaded?.path || uploaded?.file_url;
      if (!remoteAvatarValue) {
        throw new Error('Missing uploaded avatar path.');
      }

      try {
        localStorage.setItem(`washek_custom_avatar_src_${userKey}`, remoteAvatarValue);
      } catch {
        // ignore
      }

      const updatedRemoteUser = await supabaseApi.auth.updateMe({ avatar_url: remoteAvatarValue });
      const nextAvatarField = updatedRemoteUser?.avatar_url || remoteAvatarValue;

      setUser((prev) => (prev ? { ...prev, ...(updatedRemoteUser || {}), avatar_url: nextAvatarField, photo_url: nextAvatarField } : prev));
      if (setAuthUser) {
        setAuthUser((prev) => (prev ? { ...prev, ...(updatedRemoteUser || {}), avatar_url: nextAvatarField, photo_url: nextAvatarField } : prev));
      }

      // Delete the replaced avatar & any older stale avatar files in Supabase Storage to prevent storage buildup
      await supabaseApi.storage
        .cleanupOldAvatars?.({
          keepPath: nextAvatarField,
          previousPath: previousAvatar,
          previousPaths: previousAvatarCandidates,
        })
        .catch(() => false);

      toast.success('Profile picture synced across your devices.');
    } catch (uploadErr) {
      console.warn('[Profile] Remote avatar upload note:', uploadErr?.message || uploadErr);
      toast.error('Saved locally, but could not sync profile picture to cloud. Check your connection and try again.');
    } finally {
      avatarUploadInFlightRef.current = false;
    }
  };

  const handleRemoveAvatar = async (e) => {
    e?.stopPropagation();
    const userKey = user?.id || user?.email || 'default';
    let cachedPreviousSrc = null;
    try {
      cachedPreviousSrc = localStorage.getItem(`washek_custom_avatar_src_${userKey}`) || null;
    } catch {
      cachedPreviousSrc = null;
    }
    const previousAvatarCandidates = Array.from(
      new Set(
        [
          user?.avatar_url,
          user?.photo_url,
          authUser?.avatar_url,
          authUser?.photo_url,
          cachedPreviousSrc && cachedPreviousSrc !== 'pending' ? cachedPreviousSrc : null,
        ].filter(Boolean)
      )
    );
    const previousAvatar = previousAvatarCandidates[0] || null;

    try {
      localStorage.setItem('washek_avatar_explicitly_removed', 'true');
      localStorage.removeItem(`washek_custom_avatar_${userKey}`);
      localStorage.removeItem(`washek_custom_avatar_src_${userKey}`);
      localStorage.removeItem('washek_custom_avatar');
      const stored = localStorage.getItem('washek_user');
      if (stored) {
        const parsed = JSON.parse(stored);
        parsed.avatar_url = null;
        parsed.photo_url = null;
        localStorage.setItem('washek_user', JSON.stringify(parsed));
      }
    } catch (err) {
      console.warn('LocalStorage remove error:', err);
    }

    setUser((prev) => (prev ? { ...prev, avatar_url: null, photo_url: null } : prev));
    if (setAuthUser) {
      setAuthUser((prev) => (prev ? { ...prev, avatar_url: null, photo_url: null } : prev));
    }

    setAvatarUrl(null);
    window.dispatchEvent(new CustomEvent('washek_avatar_changed', { detail: { avatarUrl: null } }));

    if (user?.id || authUser?.id) {
      try {
        await supabaseApi.auth.updateMe({ avatar_url: null, photo_url: null });
        await supabaseApi.storage
          .cleanupOldAvatars?.({
            keepPath: null,
            previousPath: previousAvatar,
            previousPaths: previousAvatarCandidates,
          })
          .catch(() => false);
      } catch (err) {
        toast.error(err?.message || 'Could not remove profile picture in cloud.');
      }
    } else if (previousAvatarCandidates.length > 0) {
      await Promise.all(
        previousAvatarCandidates
          .filter((p) => !String(p).startsWith('data:') && !String(p).startsWith('blob:'))
          .map((p) => supabaseApi.storage.deleteFile?.(p).catch(() => {}))
      );
    }
  };


  useEffect(() => {
    let active = true;

    supabaseApi.auth
      .me(true)
      .then((currentUser) => {
        if (active && currentUser) {
          if (isLogo(currentUser.avatar_url) || isLogo(currentUser.photo_url)) {
            currentUser.avatar_url = null;
            currentUser.photo_url = null;
          }
          setUser((prev) => {
            if (!prev) return currentUser;
            const prevPlan = normalizePlan(prev.subscription_plan);
            const nextPlan = normalizePlan(currentUser.subscription_plan);
            const prevActive = prevPlan !== 'free' && isActiveSubscriptionStatus(prev.subscription_status);
            const nextActive = nextPlan !== 'free' && isActiveSubscriptionStatus(currentUser.subscription_status);
            const explicitCancel =
              currentUser.subscription_status === 'canceled' ||
              Boolean(currentUser.subscription_cancelled_at);
            // Keep existing active plan if fetched user defaulted transiently to free/inactive without explicit cancel
            const mergedSub =
              prevActive && !nextActive && !explicitCancel
                ? {
                    subscription_plan: prev.subscription_plan,
                    subscription_status: prev.subscription_status,
                    tier: prev.subscription_plan,
                    plan: prev.subscription_plan,
                    subscription_tier: prev.subscription_plan,
                  }
                : {};
            const nextUser = { ...currentUser, ...mergedSub };
            try {
              if (JSON.stringify(prev) === JSON.stringify(nextUser)) {
                return prev;
              }
            } catch {
              // proceed with nextUser update
            }
            return nextUser;
          });
        }
      })
      .catch((error) => {
        console.debug('[PROFILE] Notice checking profile:', error?.message || error);
      });

    return () => {
      active = false;
    };
  }, [authUser?.id]);

  // Synchronize profile data and program state whenever a new program is generated or profile is saved across tabs/devices
  useEffect(() => {
    const handleProgramOrProfileUpdate = (e) => {
      try {
        if (e?.type === 'storage' && e.key && !['washek_user', 'washek_active_program', 'washek_app_settings'].includes(e.key)) {
          return;
        }
        const stored = localStorage.getItem('washek_user');
        if (stored) {
          const parsed = JSON.parse(stored);
          setUser((prev) => ({ ...(prev || {}), ...parsed }));
        }
      } catch {
        // ignore
      }
      queryClient.invalidateQueries({ queryKey: ['programs'] });
      queryClient.invalidateQueries({ queryKey: ['profile'] });
      queryClient.invalidateQueries({ queryKey: ['kael-usage'] });
    };

    window.addEventListener('washek-program-updated', handleProgramOrProfileUpdate);
    window.addEventListener('washek-profile-updated', handleProgramOrProfileUpdate);
    window.addEventListener('washek_user_changed', handleProgramOrProfileUpdate);
    window.addEventListener('storage', handleProgramOrProfileUpdate);

    return () => {
      window.removeEventListener('washek-program-updated', handleProgramOrProfileUpdate);
      window.removeEventListener('washek-profile-updated', handleProgramOrProfileUpdate);
      window.removeEventListener('washek_user_changed', handleProgramOrProfileUpdate);
      window.removeEventListener('storage', handleProgramOrProfileUpdate);
    };
  }, [queryClient]);

  const userKey = user?.id || user?.uid || user?.email || 'guest';

  const {
    data: programs = [],
    isLoading: isLoadingPrograms,
  } = useQuery({
    queryKey: [
      'programs',
      userKey,
    ],

    queryFn: async () => {
      try {
        const remote = await supabaseApi.entities.WorkoutProgram.filter(
          {
            status: 'active',
          },
          '-created_at',
          10
        );
        if (remote && remote.length > 0) {
          const match = remote.find((p) =>
            p.user_id === user?.id ||
            p.user_id === user?.uid ||
            p.created_by === user?.email ||
            p.created_by === user?.id ||
            !p.user_id
          );
          if (match) return [match];
        }
      } catch (err) {
        console.debug('Failed to fetch remote workout programs:', err);
      }
      const cached = getCachedActiveProgram(userKey);
      return cached ? [cached] : [];
    },

    initialData: () => {
      const cached = getCachedActiveProgram(userKey);
      return cached ? [cached] : [];
    },
  });

  const {
    data: logs = [],
    isLoading: isLoadingLogs,
  } = useQuery({
    queryKey: [
      'logs',
      user?.email || userKey,
    ],

    queryFn: () =>
      supabaseApi.entities.WorkoutLog.filter(
        {
          created_by: user.email,
        },
        '-date',
        999
      ),

    initialData: () => getCachedLogs(user?.email || userKey),
    staleTime: 5 * 60 * 1000,
    enabled: !!user?.email,
  });

  const activeProgram = programs[0] || getCachedActiveProgram(userKey);

  const plan = resolveEffectivePlan(user);

  // Listen for real-time subscription plan upgrades / cancellations
  useEffect(() => {
    const handleSubUpdated = (e) => {
      const rawPlan = String(e.detail?.plan || 'free').toLowerCase().trim();
      const rawStatus = String(e.detail?.status || (rawPlan === 'free' ? 'canceled' : 'active')).toLowerCase().trim();
      const isActive = rawPlan !== 'free' && ['active', 'trialing', 'past_due'].includes(rawStatus);
      const effectivePlan = isActive ? rawPlan : 'free';
      if (e.detail?.plan || e.detail?.status) {
        setUser((prev) => prev ? {
          ...prev,
          subscription_plan: effectivePlan,
          subscription_status: rawStatus,
          tier: effectivePlan,
          plan: effectivePlan,
        } : prev);
        if (setAuthUser) {
          setAuthUser((prev) => prev ? {
            ...prev,
            subscription_plan: effectivePlan,
            subscription_status: rawStatus,
            tier: effectivePlan,
            plan: effectivePlan,
          } : prev);
        }
      }
    };
    window.addEventListener('washek_subscription_updated', handleSubUpdated);
    return () => window.removeEventListener('washek_subscription_updated', handleSubUpdated);
  }, [setAuthUser]);

  const handlePlanChange = useCallback((newPlan) => {
    const normalized = String(newPlan || 'free').toLowerCase().trim() || 'free';
    const patchUser = (prev) => {
      if (!prev || (prev.subscription_plan === normalized && (normalized !== 'free' || prev.subscription_status === 'canceled'))) return prev;
      return {
        ...prev,
        subscription_plan: normalized,
        subscription_status: normalized === 'free' ? 'canceled' : (['active', 'trialing', 'past_due'].includes(String(prev.subscription_status || '').toLowerCase()) ? prev.subscription_status : 'active'),
        tier: normalized,
        plan: normalized,
        subscription_tier: normalized,
      };
    };
    setUser(patchUser);
    if (setAuthUser) {
      setAuthUser(patchUser);
    }
  }, [setAuthUser]);

  // Immediate local-cached stats + live server-authoritative Kael monthly quota stats
  const immediateCachedStats = user ? getCachedMessageStats(user, plan, timeZone) : null;

  const {
    data: serverKaelStats,
    isLoading: isLoadingKaelStats,
  } = useQuery({
    queryKey: ['kael-usage', user?.id, timeZone],
    queryFn: async () => {
      const live = await getServerMessageStats(timeZone);
      if (live && typeof live.used === 'number') {
        return live;
      }
      return null;
    },
    initialData: () => immediateCachedStats || undefined,
    enabled: !!user?.id,
    staleTime: 10000,
    refetchOnWindowFocus: false,
  });

  // Listen for real-time quota broadcast events from Kael chat or API
  useEffect(() => {
    const handleQuotaUpdate = (e) => {
      if (e?.detail) {
        queryClient.setQueryData(['kael-usage', user?.id, timeZone], e.detail);
      }
    };

    window.addEventListener('kael-quota-updated', handleQuotaUpdate);
    return () => {
      window.removeEventListener('kael-quota-updated', handleQuotaUpdate);
    };
  }, [user?.id, timeZone, queryClient]);

  const stats = (() => {
    const base = serverKaelStats || immediateCachedStats;
    if (!base) return null;
    const effectiveLimit = getPlanLimit(plan);
    const cachedUsed = immediateCachedStats?.monthKey === base.monthKey
      ? Number(immediateCachedStats.used || 0)
      : 0;
    const rawUsed = Number(base.used || 0);
    const used = Math.max(rawUsed, cachedUsed);
    return {
      ...base,
      plan,
      used,
      limit: effectiveLimit,
      remaining: Math.max(0, effectiveLimit - used),
    };
  })();


  const planLabels = {
    free: 'Free',
    progress: 'Progress',
    performance: 'Performance',
    elite: 'Elite',
  };


  const planColors = {
    free:
      'bg-muted text-muted-foreground',

    progress:
      'bg-accent/15 text-accent',

    performance:
      'bg-primary/15 text-primary',

    elite:
      'bg-chart-4/15 text-chart-4',
  };



  if (!user) {
    return (
      <div className="relative z-0 w-full px-5 pb-4 space-y-4 pt-2">
        <div className="flex items-center justify-between min-h-12">
          <Skeleton className="h-7 w-24 rounded-lg" />
          <Skeleton className="h-9 w-9 rounded-xl" />
        </div>

        <Card className="p-5">
          <div className="flex items-center gap-4">
            <Skeleton className="w-16 h-16 rounded-2xl shrink-0" />
            <div className="flex-1 space-y-2">
              <Skeleton className="h-5 w-36 rounded-md" />
              <Skeleton className="h-3.5 w-48 rounded-md" />
              <Skeleton className="h-5 w-24 rounded-full" />
            </div>
          </div>
          <div className="mt-4 pt-4 border-t border-border space-y-2">
            <div className="flex justify-between">
              <Skeleton className="h-3.5 w-24" />
              <Skeleton className="h-3.5 w-14" />
            </div>
            <Skeleton className="h-2 w-full rounded-full" />
            <Skeleton className="h-3 w-52" />
          </div>
        </Card>

        <Card className="p-4 space-y-3">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-5/6" />
          <Skeleton className="h-4 w-3/4" />
        </Card>

        <Card className="p-4 space-y-2.5">
          <Skeleton className="h-4 w-28" />
          <Skeleton className="h-5 w-48" />
          <Skeleton className="h-3.5 w-28" />
          <Skeleton className="h-2 w-full rounded-full mt-2" />
        </Card>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {[0, 1, 2].map((i) => (
            <Card key={i} className="p-4 rounded-3xl space-y-3">
              <Skeleton className="w-10 h-10 rounded-2xl" />
              <div className="space-y-1.5">
                <Skeleton className="h-4 w-28" />
                <Skeleton className="h-3 w-24" />
              </div>
            </Card>
          ))}
        </div>

        <div className="space-y-4 pt-2">
          {[0, 1].map((i) => (
            <Card key={i} className="p-5 rounded-3xl space-y-3">
              <div className="flex justify-between items-center">
                <Skeleton className="h-6 w-32" />
                <Skeleton className="h-7 w-16" />
              </div>
              <Skeleton className="h-3.5 w-full" />
              <Skeleton className="h-3.5 w-5/6" />
              <Skeleton className="h-3.5 w-4/5" />
              <Skeleton className="h-11 w-full rounded-xl" />
            </Card>
          ))}
        </div>
      </div>
    );
  }


  return (
    <div
      className="
        relative
        z-0
        w-full
        px-5
        pb-4
        space-y-4
        pt-2
      "
    >

      {/* ====================================================
          PROFILE HEADER
          ==================================================== */}

      <div
        className="
          relative
          z-[80]
          flex
          items-center
          justify-between
          min-h-12
          pointer-events-auto
        "
      >

        <h1
          className="
            relative
            z-10
            font-heading
            text-2xl
            font-bold
          "
        >
          Profile
        </h1>


        <div
          className="
            relative
            z-[90]
            flex
            items-center
            pointer-events-auto
          "
        >
          <AppSettingsModal />
        </div>

      </div>


      {/* ====================================================
          USER CARD
          ==================================================== */}

      <Card className="
        relative
        z-0
        p-5
      ">

        <div className="
          flex
          items-center
          gap-4
        ">

          {/* Custom Picture or Default Avatar Box */}
          <div className="relative shrink-0">
            <input
              type="file"
              ref={fileInputRef}
              onChange={handleImageUpload}
              accept="image/*"
              className="hidden"
              id="avatar-image-upload"
            />

            <button
              type="button"
              onClick={() => {
                if (avatarUrl) {
                  setImageToAdjust(avatarUrl);
                  setAdjustModalOpen(true);
                } else {
                  fileInputRef.current?.click();
                }
              }}
              className="
                group
                relative
                block
                p-0.5
                rounded-2xl
                bg-gradient-to-br
                from-primary/40
                via-primary/15
                to-transparent
                border
                border-primary/30
                shrink-0
                shadow-sm
                shadow-primary/20
                hover:border-primary/60
                transition-all
                cursor-pointer
                focus:outline-none
                focus:ring-2
                focus:ring-primary/40
                text-left
              "
              title={avatarUrl ? "Click to adjust framing or reposition picture" : "Click to upload a custom profile picture"}
              aria-label={avatarUrl ? "Adjust profile picture framing" : "Upload custom profile picture"}
            >
              <div className="w-14 h-14 rounded-[14px] bg-card/90 flex items-center justify-center overflow-hidden relative">
                {avatarUrl ? (
                  <img
                    src={avatarUrl}
                    alt={user.full_name || 'Profile'}
                    className="w-full h-full object-cover rounded-[14px]"
                    onError={async () => {
                      const rawTarget = user?.avatar_url || user?.photo_url;
                      if (
                        rawTarget &&
                        !String(rawTarget).startsWith('data:') &&
                        !String(rawTarget).startsWith('blob:')
                      ) {
                        const refreshed = await supabaseApi.storage.resolveMediaUrl(rawTarget, 60).catch(() => null);
                        if (refreshed && refreshed !== avatarUrl) {
                          setAvatarUrl(refreshed);
                          return;
                        }
                      }
                      setAvatarUrl(null);
                    }}
                  />
                ) : (
                  <User className="
                    w-7
                    h-7
                    text-primary
                  " />
                )}

                {/* Subtle hover overlay */}
                <div className="
                  absolute
                  inset-0
                  bg-black/55
                  opacity-0
                  group-hover:opacity-100
                  transition-opacity
                  flex
                  flex-col
                  items-center
                  justify-center
                  rounded-[14px]
                ">
                  {avatarUrl ? (
                    <>
                      <Move className="w-4 h-4 text-white drop-shadow" />
                      <span className="text-[9px] font-semibold text-white/90 leading-tight mt-0.5">
                        Adjust
                      </span>
                    </>
                  ) : (
                    <>
                      <Camera className="w-4 h-4 text-white drop-shadow" />
                      <span className="text-[9px] font-semibold text-white/90 leading-tight mt-0.5">
                        Upload
                      </span>
                    </>
                  )}
                </div>
              </div>
            </button>

            {/* Camera corner badge - click to upload/change */}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                fileInputRef.current?.click();
              }}
              className="
                absolute
                -bottom-1
                -right-1
                w-5
                h-5
                rounded-full
                bg-primary
                text-primary-foreground
                flex
                items-center
                justify-center
                shadow-md
                border-2
                border-background
                hover:scale-110
                active:scale-95
                transition-transform
                cursor-pointer
                z-10
              "
              title={avatarUrl ? "Choose a different picture file" : "Upload picture"}
              aria-label={avatarUrl ? "Choose different picture" : "Upload picture"}
            >
              <Camera className="w-2.5 h-2.5" />
            </button>
          </div>


          <div className="
            flex-1
            min-w-0
          ">

            <h2 className="
              font-heading
              font-bold
              text-lg
              truncate
            ">
              {user.full_name || 'Athlete'}
            </h2>


            <p className="
              text-sm
              text-muted-foreground
              truncate
            ">
              {user.email}
            </p>


            <div className="flex items-center gap-2 mt-1.5 flex-wrap">
              <Badge
                className={`
                  border-0
                  text-xs
                  ${planColors[plan] || planColors.free}
                `}
              >
                {planLabels[plan] || 'Free'} Plan
              </Badge>

              {avatarUrl ? (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setImageToAdjust(avatarUrl);
                      setAdjustModalOpen(true);
                    }}
                    className="
                      inline-flex
                      items-center
                      gap-1
                      text-[11px]
                      font-medium
                      text-primary
                      hover:text-primary/80
                      transition-colors
                      px-2
                      py-0.5
                      rounded-md
                      hover:bg-primary/10
                    "
                    title="Adjust framing, zoom, or reposition what part shows"
                  >
                    <Move className="w-3 h-3" />
                    Adjust crop
                  </button>

                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="
                      inline-flex
                      items-center
                      gap-1
                      text-[11px]
                      font-medium
                      text-muted-foreground
                      hover:text-foreground
                      transition-colors
                      px-2
                      py-0.5
                      rounded-md
                      hover:bg-muted/60
                    "
                    title="Select a different photo file"
                  >
                    <Camera className="w-3 h-3" />
                    Change
                  </button>

                  <button
                    type="button"
                    onClick={handleRemoveAvatar}
                    className="
                      inline-flex
                      items-center
                      gap-1
                      text-[11px]
                      font-medium
                      text-muted-foreground
                      hover:text-destructive
                      transition-colors
                      px-2
                      py-0.5
                      rounded-md
                      hover:bg-destructive/10
                    "
                    title="Remove custom picture and revert to default avatar"
                  >
                    <Trash2 className="w-3 h-3" />
                    Remove
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="
                    inline-flex
                    items-center
                    gap-1
                    text-[11px]
                    font-medium
                    text-primary
                    hover:text-primary/80
                    transition-colors
                    px-2
                    py-0.5
                    rounded-md
                    hover:bg-primary/10
                  "
                >
                  <Camera className="w-3 h-3" />
                  Upload picture
                </button>
              )}
            </div>

          </div>

        </div>


        {/* =================================================
            KAEL MESSAGE USAGE
            ================================================= */}

        {stats ? (
          <div className="
            mt-4
            pt-4
            border-t
            border-border
          ">

            <div className="
              flex
              items-center
              justify-between
              mb-1.5
            ">

              <span className="
                text-xs
                text-muted-foreground
                flex
                items-center
                gap-1.5
              ">
                <Zap className="
                  w-3.5
                  h-3.5
                " />

                Kael Messages
              </span>


              <span className="
                text-xs
                font-semibold
              ">
                {stats.used} / {stats.limit}
              </span>

            </div>


            <div className="
              w-full
              h-2
              bg-muted/80
              rounded-full
              overflow-hidden
            ">

              <div
                className={`
                  h-full
                  rounded-full
                  transition-all
                  ${
                    stats.remaining === 0
                      ? 'bg-destructive'
                      : 'bg-gradient-to-r from-primary to-accent'
                  }
                `}
                style={{
                  width:
                    `${Math.min(
                      (
                        stats.used /
                        Math.max(
                          stats.limit,
                          1
                        )
                      ) *
                        100,
                      100
                    )}%`,
                }}
              />

            </div>


            <p className="
              text-[10px]
              text-muted-foreground
              mt-1
            ">
              {stats.remaining} messages remaining · resets on the 1st at 12:00 AM ({timeZone})
            </p>

          </div>
        ) : isLoadingKaelStats ? (
          <div className="mt-4 pt-4 border-t border-border space-y-2">
            <div className="flex items-center justify-between">
              <Skeleton className="h-3.5 w-24" />
              <Skeleton className="h-3.5 w-14" />
            </div>
            <Skeleton className="w-full h-2 rounded-full" />
            <Skeleton className="h-3 w-48" />
          </div>
        ) : null}

      </Card>


      {/* ====================================================
          TRAINING PROFILE
          ==================================================== */}

      <Card className="
        relative
        z-0
        p-4
      ">

        <h3 className="
          font-heading
          font-bold
          text-sm
          mb-3
          text-muted-foreground
          uppercase
          tracking-wider
        ">
          Training Profile
        </h3>


        <div className="
          space-y-3
        ">

          <div className="
            flex
            items-center
            justify-between
          ">

            <div className="
              flex
              items-center
              gap-2
            ">

              <Dumbbell className="
                w-4
                h-4
                text-muted-foreground
              " />

              <span className="text-sm">
                Level
              </span>

            </div>


            <span className="
              text-sm
              font-medium
              capitalize
            ">
              {user.fitness_level || '—'}
            </span>

          </div>


          <div className="
            flex
            flex-col
            gap-1
          ">

            <div className="
              flex
              items-center
              gap-2
            ">

              <Target className="
                w-4
                h-4
                text-muted-foreground
              " />

              <span className="text-sm">
                Primary Goal
              </span>

            </div>


            <div className="pl-6">

              <ExpandableText
                text={
                  user.primary_goal
                }
                limit={80}
                className="
                  text-sm
                  font-medium
                  text-foreground/80
                "
              />

            </div>

          </div>


          <div className="
            flex
            items-center
            justify-between
          ">

            <div className="
              flex
              items-center
              gap-2
            ">

              <Zap className="
                w-4
                h-4
                text-muted-foreground
              " />

              <span className="text-sm">
                Total Workouts
              </span>

            </div>


            <span className="
              text-sm
              font-medium
            ">
              {isLoadingLogs && logs.length === 0 ? (
                <Skeleton className="h-4 w-8 inline-block align-middle" />
              ) : (
                logs.length
              )}
            </span>

          </div>

        </div>

      </Card>


      {/* ====================================================
          ACTIVE PROGRAM
          ==================================================== */}

      {activeProgram ? (
        <Card className="
          relative
          z-0
          p-4
        ">

          <h3 className="
            font-heading
            font-bold
            text-sm
            mb-3
            text-muted-foreground
            uppercase
            tracking-wider
          ">
            Active Program
          </h3>


          <p className="
            font-heading
            font-bold
          ">
            {activeProgram.program_name}
          </p>


          <p className="
            text-sm
            text-muted-foreground
            mt-1
          ">
            Week {activeProgram.current_week || 1} of{' '}
            {activeProgram.duration_weeks || 12}
          </p>


          <div className="
            w-full
            h-2
            bg-muted
            rounded-full
            mt-3
            overflow-hidden
          ">

            <div
              className="
                h-full
                bg-primary
                rounded-full
              "
              style={{
                width:
                  `${
                    (
                      (
                        activeProgram.current_week ||
                        1
                      ) /
                      (
                        activeProgram.duration_weeks ||
                        12
                      )
                    ) *
                    100
                  }%`,
              }}
            />

          </div>

        </Card>
      ) : isLoadingPrograms ? (
        <Card className="relative z-0 p-4 space-y-2.5">
          <Skeleton className="h-4 w-28" />
          <Skeleton className="h-5 w-48" />
          <Skeleton className="h-3.5 w-28" />
          <Skeleton className="h-2 w-full rounded-full mt-2" />
        </Card>
      ) : null}


      {/* ====================================================
          QUICK ACCESS
          ==================================================== */}

      <div className="
        relative
        z-0
      ">
        <QuickAccess />
      </div>


      {/* ====================================================
          PRICING
          ==================================================== */}

      <div className="
        relative
        z-0
        pt-2
      ">
        <PricingSection onPlanChange={handlePlanChange} currentPlanProp={plan} />
      </div>

      {/* ====================================================
          AVATAR FRAMING & POSITION ADJUSTMENT MODAL
          ==================================================== */}
      <AvatarAdjustModal
        isOpen={adjustModalOpen}
        onClose={() => {
          setAdjustModalOpen(false);
          setImageToAdjust(null);
        }}
        imageSrc={imageToAdjust}
        onSave={handleSaveAdjustedAvatar}
        onSelectNewImage={(newUrl) => setImageToAdjust(newUrl)}
      />

    </div>
  );
}
