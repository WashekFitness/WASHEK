import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import {
  Camera,
  Image as ImageIcon,
  Scan,
  Trash2,
  Weight,
  TrendingDown,
  Sparkles,
  Lock,
  X,
  AlertCircle,
  Loader2,
  ArrowLeftRight,
  Check,
  Tag,
  Tags,
  Calendar,
  Search,
  Filter,
  Edit3,
  Plus,
  Download,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';

import {
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';

import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
} from 'recharts';

import {
  Card,
} from '@/components/ui/card';

import {
  Button,
} from '@/components/ui/button';

import {
  Input,
} from '@/components/ui/input';

import {
  Badge,
} from '@/components/ui/badge';

import {
  toast,
} from 'sonner';

import {
  cn,
} from '@/lib/utils';

import {
  supabaseApi,
  isProgressPhotoDeleted,
} from '@/lib/supabaseApi';

import { useAuth } from '@/lib/AuthContext';
import {
  fetchServerEntitlement,
  resolveValidSupabaseSession,
  syncStripeSubscription,
} from '@/lib/stripeCheckout';

import {
  applySubscriptionUpgrade,
  canAccess,
  getPlanRank,
  resolveEffectivePlan,
  normalizePlan,
  isActiveSubscriptionStatus,
  isExplicitlyCanceled,
  pickHighestEffectiveUser,
} from '@/lib/subscription';

import {
  useAppSettings,
  displayWeight,
  weightUnit,
} from '@/lib/AppSettingsContext';

import {
  getProgressPhotoPrompt,
} from '@/lib/trainingTypes';

import PageHeader from '@/components/layout/PageHeader';
import PhotoTagModal from '@/components/photos/PhotoTagModal';
import {
  getPhotoData,
  storePhotoData,
  pruneLegacyLocalStoragePhotos,
} from '@/lib/photoDb';


/* ==========================================================
   AI SCHEMA
   ========================================================== */

const PROGRESS_PHOTO_SCHEMA = {
  type: 'object',

  additionalProperties: false,

  properties: {
    insights: {
      type: 'string',
    },
  },

  required: [
    'insights',
  ],
};

function resolveProgressPhotoUserAge(profile) {
  if (!profile || typeof profile !== 'object') return null;
  if (profile.age !== undefined && profile.age !== null && profile.age !== '') {
    const n = Number(profile.age);
    if (Number.isFinite(n) && n > 0 && n < 130) return Math.floor(n);
  }
  if (profile.birth_year !== undefined && profile.birth_year !== null && profile.birth_year !== '') {
    const by = Number(profile.birth_year);
    const curYear = new Date().getFullYear();
    if (Number.isFinite(by) && by >= 1900 && by <= curYear) {
      return curYear - Math.floor(by);
    }
  }
  if (profile.dob) {
    const d = new Date(profile.dob);
    if (!Number.isNaN(d.getTime())) {
      const now = new Date();
      let computed = now.getUTCFullYear() - d.getUTCFullYear();
      const mDiff = now.getUTCMonth() - d.getUTCMonth();
      if (mDiff < 0 || (mDiff === 0 && now.getUTCDate() < d.getUTCDate())) {
        computed -= 1;
      }
      return computed;
    }
  }
  return null;
}


/* ==========================================================
   PHOTO HELPERS
   ========================================================== */

function getPhotoTimestamp(photo) {
  const raw =
    photo?.date ||
    photo?.created_at ||
    photo?.created_date ||
    '';

  if (!raw) {
    return 0;
  }

  const normalized =
    String(raw).length === 10
      ? `${raw}T23:59:59`
      : String(raw);

  const timestamp =
    Date.parse(normalized);

  return Number.isFinite(
    timestamp
  )
    ? timestamp
    : 0;
}


function sortPhotosNewestFirst(
  list
) {
  return [
    ...(list || []),
  ].sort(
    (
      a,
      b
    ) => {
      const timestampDifference =
        getPhotoTimestamp(b) -
        getPhotoTimestamp(a);

      if (
        timestampDifference !==
        0
      ) {
        return timestampDifference;
      }

      const createdA =
        Date.parse(
          String(
            a?.created_at ||
            a?.created_date ||
            ''
          )
        ) || 0;

      const createdB =
        Date.parse(
          String(
            b?.created_at ||
            b?.created_date ||
            ''
          )
        ) || 0;

      return (
        createdB -
        createdA
      );
    }
  );
}


function getPhotoDate(
  photo
) {
  return (
    photo?.date ||
    String(
      photo?.created_at ||
      photo?.created_date ||
      ''
    ).slice(0, 10)
  );
}


function formatPhotoDate(
  photo
) {
  const date =
    getPhotoDate(
      photo
    );

  if (!date) {
    return 'Unknown date';
  }

  const parsed =
    new Date(
      `${date}T12:00:00`
    );

  if (
    Number.isNaN(
      parsed.getTime()
    )
  ) {
    return date;
  }

  return parsed.toLocaleDateString(
    'en',
    {
      month:
        'short',

      day:
        'numeric',

      year:
        'numeric',
    }
  );
}


function formatPhotoDateHeading(
  date
) {
  if (!date) {
    return 'Unknown date';
  }

  const parsed =
    new Date(
      `${date}T12:00:00`
    );

  if (
    Number.isNaN(
      parsed.getTime()
    )
  ) {
    return date;
  }

  return parsed.toLocaleDateString(
    'en',
    {
      weekday:
        'long',

      month:
        'long',

      day:
        'numeric',

      year:
        'numeric',
    }
  );
}


/* ==========================================================
   PHOTO COMPRESSION FOR INSTANT UPLOAD & RAPID AI ANALYSIS
   ========================================================== */

async function compressImageFile(file, maxDimension = 1080, quality = 0.78) {
  if (!file || (file.type && !file.type.startsWith('image/'))) return file;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => finish(file), 8000);

    try {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => {
        URL.revokeObjectURL(url);
        let { width, height } = img;
        if (width <= maxDimension && height <= maxDimension && file.size < 160 * 1024 && (file.type === 'image/webp' || file.type === 'image/jpeg')) {
          finish(file);
          return;
        }
        if (width > maxDimension || height > maxDimension) {
          if (width > height) {
            height = Math.round((height * maxDimension) / width);
            width = maxDimension;
          } else {
            width = Math.round((width * maxDimension) / height);
            height = maxDimension;
          }
        }
        try {
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, width);
          canvas.height = Math.max(1, height);
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            finish(file);
            return;
          }
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          // Prefer WebP when supported (~35-50% smaller than JPEG at identical visual detail), else JPEG
          const supportsWebp = (() => {
            try {
              return canvas.toDataURL('image/webp', quality).startsWith('data:image/webp');
            } catch {
              return false;
            }
          })();
          const targetMime = supportsWebp ? 'image/webp' : 'image/jpeg';
          const ext = supportsWebp ? 'webp' : 'jpg';
          canvas.toBlob(
            (blob) => {
              if (!blob) {
                finish(file);
                return;
              }
              const cleanName = (file.name || 'photo').replace(/\.[^/.]+$/, '') + `.${ext}`;
              finish(new File([blob], cleanName, { type: targetMime }));
            },
            targetMime,
            quality
          );
        } catch {
          finish(file);
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        finish(file);
      };
      img.src = url;
    } catch {
      finish(file);
    }
  });
}

async function compactDataUrlForAI(dataUrl, maxDimension = 960, quality = 0.82) {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
    return dataUrl;
  }
  return new Promise((resolve) => {
    try {
      const img = new Image();
      img.onload = () => {
        let { width, height } = img;
        if (width <= maxDimension && height <= maxDimension) {
          resolve(dataUrl);
          return;
        }
        if (width > height) {
          height = Math.round((height * maxDimension) / width);
          width = maxDimension;
        } else {
          width = Math.round((width * maxDimension) / height);
          height = maxDimension;
        }
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, width);
        canvas.height = Math.max(1, height);
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(dataUrl);
          return;
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.onerror = () => resolve(dataUrl);
      img.src = dataUrl;
    } catch {
      resolve(dataUrl);
    }
  });
}

/* ==========================================================
   PAGE
   ========================================================== */

function isSupabaseStorageObjectUrl(str) {
  return typeof str === 'string' && str.includes('/storage/v1/object/');
}

function isBrokenOrExpiredMediaUrl(str) {
  if (!str || typeof str !== 'string') return true;
  const trimmed = str.trim();
  if (!trimmed || trimmed.startsWith('idb://')) return true;
  if (trimmed.startsWith('data:') || trimmed.startsWith('blob:')) return false;
  if (trimmed.includes('/storage/v1/object/public/user-media/')) return true;
  if (trimmed.includes('/storage/v1/object/sign/')) {
    try {
      const parsed = new URL(trimmed);
      const token = parsed.searchParams.get('token');
      if (token && token.split('.').length === 3) {
        const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
        if (payload?.exp && payload.exp * 1000 <= Date.now() + 30000) {
          return true;
        }
      }
    } catch {
      return true;
    }
  }
  return false;
}

function getCandidatePhotoUrl(photo, localMap = {}) {
  if (!photo) return null;
  if (typeof photo === 'string') return photo.trim();

  // 1. Check in-memory/IndexedDB hydrated map
  if (photo?.id && localMap[photo.id]) {
    return localMap[photo.id];
  }

  // 2. Check local dedicated photo cache if photo has an id
  if (photo?.id && typeof localStorage !== 'undefined') {
    try {
      const cached = localStorage.getItem(`washek_photo_${photo.id}`);
      if (cached && (cached.startsWith('data:') || cached.startsWith('http') || cached.startsWith('blob:'))) {
        if (!isBrokenOrExpiredMediaUrl(cached)) {
          return cached;
        }
      }
    } catch {
      // ignore
    }
  }

  if (photo.resolved_photo_url && !isBrokenOrExpiredMediaUrl(photo.resolved_photo_url)) {
    return String(photo.resolved_photo_url).trim();
  }

  const raw =
    photo.photo_url ||
    photo.photoUrl ||
    photo.data_url ||
    photo.dataUrl ||
    photo.image_url ||
    photo.imageUrl ||
    photo.url ||
    photo.file_url ||
    photo.fileUrl ||
    photo.media_url ||
    photo.mediaUrl ||
    photo.storage_path ||
    photo.storagePath ||
    photo.path ||
    photo.file_path ||
    photo.filePath ||
    photo.media_path ||
    photo.mediaPath ||
    photo.src ||
    photo.image;

  if (!raw) return null;
  const str = String(raw).trim();
  if (!str || str.startsWith('idb://')) return null;
  return str;
}

function getPhotoDisplayUrl(photo, localMap = {}) {
  const str = getCandidatePhotoUrl(photo, localMap);
  if (!str) return null;

  if (str.startsWith('idb://')) {
    const idbId = str.slice('idb://'.length).trim();
    return (idbId && localMap[idbId]) || null;
  }

  if (
    str.startsWith('data:') ||
    str.startsWith('blob:')
  ) {
    return str;
  }

  if (str.startsWith('http://') || str.startsWith('https://')) {
    if (str.includes('/storage/v1/object/public/user-media/')) {
      return null;
    }
    return str;
  }

  // Raw storage path inside private 'user-media' bucket cannot be loaded via /object/public/;
  // wait for signed URL resolution instead of triggering a doomed 400 that marks the photo failed.
  return null;
}

function resolveFallbackPhotoUrl(currentSrc, photo, localMap = {}) {
  if (!photo) return null;
  const id = photo?.id;
  if (id && localMap[id] && localMap[id] !== currentSrc) {
    return localMap[id];
  }

  if (id && typeof localStorage !== 'undefined') {
    try {
      const cached = localStorage.getItem(`washek_photo_${id}`);
      if (
        cached &&
        cached !== currentSrc &&
        !isBrokenOrExpiredMediaUrl(cached) &&
        (cached.startsWith('data:') || cached.startsWith('blob:') || cached.startsWith('http'))
      ) {
        return cached;
      }
    } catch (_err) {
      // Ignore cache read errors
    }
  }

  const candidate = getCandidatePhotoUrl(photo, localMap);
  if (
    candidate &&
    candidate !== currentSrc &&
    !candidate.startsWith('idb://') &&
    (candidate.startsWith('data:') || candidate.startsWith('blob:') || candidate.startsWith('http')) &&
    !isBrokenOrExpiredMediaUrl(candidate)
  ) {
    return candidate;
  }
  return null;
}

export default function ProgressPhotos() {
  const queryClient =
    useQueryClient();

  const {
    settings,
  } =
    useAppSettings();

  const unit =
    settings?.unit ||
    'imperial';

  const today =
    new Date()
      .toISOString()
      .split('T')[0];

  const { user: authUser, isLoadingAuth } = useAuth() || {};

  const [
    user,
    setUser,
  ] =
    useState(() => {
      try {
        const raw = localStorage.getItem('washek_user');
        return raw ? JSON.parse(raw) : null;
      } catch {
        return null;
      }
    });

  const storedUser = (() => {
    try {
      const raw = localStorage.getItem('washek_user');
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  })();

  const effectiveUser = pickHighestEffectiveUser(
    pickHighestEffectiveUser(authUser, user),
    storedUser
  );
  const userKey = effectiveUser?.email || effectiveUser?.id || 'athlete';

  const [failedPhotoIds, setFailedPhotoIds] = useState(() => new Set());
  const retriedSignIdsRef = useRef(new Set());

  const markPhotoFailed = useCallback((photoId) => {
    if (!photoId) return;
    setFailedPhotoIds((prev) => {
      if (prev.has(photoId)) return prev;
      const next = new Set(prev);
      next.add(photoId);
      return next;
    });
  }, []);

  const clearPhotoFailed = useCallback((photoId) => {
    if (!photoId) return;
    setFailedPhotoIds((prev) => {
      if (!prev.has(photoId)) return prev;
      const next = new Set(prev);
      next.delete(photoId);
      return next;
    });
  }, []);

  const [cachedPhotoMap, setCachedPhotoMap] = useState({});

  const retrySignPhoto = useCallback(async (photo) => {
    if (!photo?.id) return false;
    if (retriedSignIdsRef.current.has(photo.id)) return false;
    const rawTarget = photo.photo_url || photo.resolved_photo_url;
    if (!rawTarget || String(rawTarget).startsWith('idb://') || String(rawTarget).startsWith('data:')) {
      return false;
    }
    retriedSignIdsRef.current.add(photo.id);
    // Allow re-signing cleanly if the 60s signed URL expires while gallery remains open
    window.setTimeout(() => {
      retriedSignIdsRef.current.delete(photo.id);
    }, 50_000);
    try {
      const signed = await supabaseApi.storage.resolveMediaUrl(rawTarget, 60);
      if (signed && !isBrokenOrExpiredMediaUrl(signed)) {
        clearPhotoFailed(photo.id);
        setCachedPhotoMap((prev) => ({ ...prev, [photo.id]: signed }));
        if (typeof window !== 'undefined' && signed.startsWith('http')) {
          fetch(signed)
            .then((res) => (res.ok ? res.blob() : null))
            .then((blob) => {
              if (!blob || !blob.type.startsWith('image/') || isProgressPhotoDeleted(photo.id)) return;
              const reader = new FileReader();
              reader.onloadend = () => {
                if (
                  !isProgressPhotoDeleted(photo.id) &&
                  typeof reader.result === 'string' &&
                  reader.result.startsWith('data:image/')
                ) {
                  storePhotoData(photo.id, reader.result).catch(() => {});
                  setCachedPhotoMap((prev) => ({ ...prev, [photo.id]: reader.result }));
                }
              };
              reader.readAsDataURL(blob);
            })
            .catch(() => {});
        }
        return true;
      }
    } catch {
      // fall through
    }
    return false;
  }, [clearPhotoFailed]);


  const [
    uploading,
    setUploading,
  ] =
    useState(false);


  const [
    analyzing,
    setAnalyzing,
  ] =
    useState(null);


  const [
    analysisError,
    setAnalysisError,
  ] =
    useState({});

  const [
    collapsedAnalyses,
    setCollapsedAnalyses,
  ] = useState(() => {
    try {
      const saved = localStorage.getItem('washek_collapsed_photo_analyses');
      return saved ? JSON.parse(saved) : {};
    } catch {
      return {};
    }
  });

  const toggleCollapseAnalysis = (photoId) => {
    setCollapsedAnalyses((previous) => {
      const next = {
        ...previous,
        [photoId]: !previous[photoId],
      };
      try {
        localStorage.setItem(
          'washek_collapsed_photo_analyses',
          JSON.stringify(next)
        );
      } catch (_err) {
        // Storage write fallback
      }
      return next;
    });
  };


  const [
    pendingWeight,
    setPendingWeight,
  ] =
    useState({});


  const [
    lightboxUrl,
    setLightboxUrl,
  ] =
    useState(null);

  const [
    lightboxPhoto,
    setLightboxPhoto,
  ] =
    useState(null);

  const [
    lightboxDragY,
    setLightboxDragY,
  ] =
    useState(0);

  const [
    isLightboxDragging,
    setIsLightboxDragging,
  ] =
    useState(false);

  const lightboxStartYRef = useRef(0);
  const lightboxDragYRef = useRef(0);
  const isLightboxDraggingRef = useRef(false);

  const [
    editingPhoto,
    setEditingPhoto,
  ] =
    useState(null);

  const [
    uploadModalOpen,
    setUploadModalOpen,
  ] =
    useState(false);

  const [
    pendingFile,
    setPendingFile,
  ] =
    useState(null);

  const [
    pendingFilePreview,
    setPendingFilePreview,
  ] =
    useState(null);

  const [
    activeTagFilter,
    setActiveTagFilter,
  ] =
    useState('all');

  const [
    searchQuery,
    setSearchQuery,
  ] =
    useState('');

  const [
    photoToDelete,
    setPhotoToDelete,
  ] =
    useState(null);

  const [
    pendingAiConsentPhoto,
    setPendingAiConsentPhoto,
  ] =
    useState(null);

  const [
    savingAiConsent,
    setSavingAiConsent,
  ] =
    useState(false);

  const [
    under18AiNoticePhotoId,
    setUnder18AiNoticePhotoId,
  ] =
    useState(null);


  /*
   * ---------------------------------------------------------
   * COMPARE STATE
   * ---------------------------------------------------------
   */

  const [
    compareMode,
    setCompareMode,
  ] =
    useState(false);


  const [
    compareLeftId,
    setCompareLeftId,
  ] =
    useState(null);


  const [
    compareRightId,
    setCompareRightId,
  ] =
    useState(null);


  const cameraInputRef =
    useRef(null);


  const galleryInputRef =
    useRef(null);


  /* ==========================================================
     LOAD USER & SUBSCRIPTION SYNC
     ========================================================== */

  useEffect(() => {
    if (authUser) {
      setUser((prev) => {
        if (!prev) return authUser;
        const authRank = getPlanRank(resolveEffectivePlan(authUser));
        const prevRank = getPlanRank(resolveEffectivePlan(prev));
        return authRank >= prevRank ? { ...prev, ...authUser } : prev;
      });
    }
  }, [authUser]);

  useEffect(
    () => {
      let mounted =
        true;

      supabaseApi.auth
        .me(true)
        .then(
          async (
            currentUser
          ) => {
            if (!mounted) return;
            if (currentUser) {
              setUser((prev) => {
                if (!prev) return currentUser;
                const prevEmail = prev?.email ? String(prev.email).toLowerCase().trim() : '';
                const uEmail = currentUser?.email ? String(currentUser.email).toLowerCase().trim() : '';
                if (prevEmail && uEmail && prevEmail !== uEmail) {
                  return currentUser;
                }
                const uRank = getPlanRank(resolveEffectivePlan(currentUser));
                const prevRank = getPlanRank(resolveEffectivePlan(prev));
                const uExplicitlyCanceled =
                  isExplicitlyCanceled(currentUser.subscription_status) && uRank === 0;
                if (uRank >= prevRank) {
                  return currentUser;
                }
                if (uExplicitlyCanceled && !canAccess(prev, 'progress_photos')) {
                  return currentUser;
                }
                return {
                  ...currentUser,
                  subscription_plan: prev.subscription_plan,
                  subscription_status: prev.subscription_status,
                  plan: prev.subscription_plan,
                  tier: prev.subscription_plan,
                  subscription_tier: prev.subscription_plan,
                  subscription_cancelled_at: null,
                };
              });
            }

            const targetUser = currentUser || effectiveUser;
            if (targetUser && !canAccess(targetUser, 'progress_graph') && (targetUser.id || targetUser.email)) {
              try {
                const ent = await fetchServerEntitlement({
                  userId: targetUser.id,
                  email: targetUser.email,
                  cancelledAtIso: targetUser.subscription_cancelled_at || null,
                });
                if (mounted && ent?.active && ent.plan && ent.plan !== 'free') {
                  const curRank = getPlanRank(resolveEffectivePlan(targetUser));
                  const entRank = getPlanRank(ent.plan);
                  if (entRank > curRank) {
                    applySubscriptionUpgrade(ent.plan, ent.status, {
                      persistReceipt: true,
                      timestamp: ent.timestamp,
                      syncServer: false,
                    });
                    setUser((prev) => ({
                      ...(prev || targetUser),
                      subscription_plan: ent.plan,
                      subscription_status: ent.status,
                      plan: ent.plan,
                      tier: ent.plan,
                      subscription_tier: ent.plan,
                      subscription_cancelled_at: null,
                    }));
                  }
                }
              } catch {
                // ignore entitlement probe error
              }
            }
          }
        )
        .catch(
          (
            error
          ) => {
            console.error(
              '[ProgressPhotos] User load failed:',
              error
            );
          }
        );

      return () => {
        mounted =
          false;
      };
    },
    []
  );

  useEffect(() => {
    const handleSubUpdated = (e) => {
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
    window.addEventListener('washek_subscription_updated', handleSubUpdated);
    window.addEventListener('washek_user_changed', handleSubUpdated);
    return () => {
      window.removeEventListener('washek_subscription_updated', handleSubUpdated);
      window.removeEventListener('washek_user_changed', handleSubUpdated);
    };
  }, []);


  /* ==========================================================
     PLAN
     ========================================================== */

  const plan = resolveEffectivePlan(effectiveUser);

  const firstName =
    effectiveUser?.first_name ||
    effectiveUser?.full_name
      ?.split(' ')[0] ||
    'there';


  const canCompare =
    canAccess(
      effectiveUser || plan,
      'progress_photos'
    );


  const canAnalyze =
    canAccess(
      effectiveUser || plan,
      'ai_body_analysis'
    );


  const canSeeGraph =
    canAccess(
      effectiveUser || plan,
      'progress_graph'
    );


  /* ==========================================================
     LOAD PHOTOS
     ========================================================== */

  useEffect(() => {
    const handleRecovered = () => {
      retriedSignIdsRef.current.clear();
      syncedCloudIdsRef.current.clear();
      setFailedPhotoIds(new Set());
      queryClient.invalidateQueries({ queryKey: ['progress-photos'] });
    };
    window.addEventListener('washek_session_recovered', handleRecovered);
    window.addEventListener('online', handleRecovered);
    return () => {
      window.removeEventListener('washek_session_recovered', handleRecovered);
      window.removeEventListener('online', handleRecovered);
    };
  }, [queryClient]);

  const {
    data: photos = [],
    isLoading: isLoadingPhotos,
  } =
    useQuery({
      queryKey: [
        'progress-photos',
        userKey,
        effectiveUser?.id || 'pending',
      ],

      queryFn: async () => {
        await pruneLegacyLocalStoragePhotos();

        const rows = await supabaseApi.entities.ProgressPhoto.filter({}, '-date', 100);

        const safeRows = (Array.isArray(rows) ? rows : []).filter(
          (photo) => photo?.id && !isProgressPhotoDeleted(photo.id)
        );

        const idbEntries = await Promise.all(
          safeRows.map((photo) => getPhotoData(photo.id).catch(() => null))
        );

        const pathsToBatchSign = [];
        safeRows.forEach((photo, idx) => {
          if (idbEntries[idx]) return;
          if (photo?.resolved_photo_url && !isBrokenOrExpiredMediaUrl(photo.resolved_photo_url)) return;
          const rawSource =
            (photo?.photo_url && !String(photo.photo_url).startsWith('idb://')
              ? String(photo.photo_url).trim()
              : '') || getCandidatePhotoUrl(photo, cachedPhotoMap);
          if (
            rawSource &&
            !rawSource.startsWith('data:') &&
            !rawSource.startsWith('blob:') &&
            !rawSource.startsWith('idb://') &&
            (!rawSource.startsWith('http') || isSupabaseStorageObjectUrl(rawSource))
          ) {
            pathsToBatchSign.push(rawSource);
          }
        });

        const uniquePaths = Array.from(new Set(pathsToBatchSign));
        const signedMap = {};
        if (uniquePaths.length > 0) {
          const signedResults = await supabaseApi.storage
            .createSignedUrls(uniquePaths, 60)
            .catch(() => []);
          uniquePaths.forEach((rawPath, idx) => {
            if (signedResults?.[idx]) {
              signedMap[rawPath] = signedResults[idx];
            }
          });
        }

        return Promise.all(
          safeRows.map(async (photo, idx) => {
            const idbData = idbEntries[idx] || null;
            const rawSource =
              (photo?.photo_url && !String(photo.photo_url).startsWith('idb://') ? String(photo.photo_url).trim() : '') ||
              getCandidatePhotoUrl(photo, cachedPhotoMap);

            let resolved = idbData || null;
            if (!resolved && photo?.resolved_photo_url && !isBrokenOrExpiredMediaUrl(photo.resolved_photo_url)) {
              resolved = photo.resolved_photo_url;
            }

            if (!resolved && rawSource && (rawSource.startsWith('data:') || rawSource.startsWith('blob:'))) {
              resolved = rawSource;
            } else if (
              !resolved &&
              rawSource &&
              !rawSource.startsWith('idb://') &&
              (!rawSource.startsWith('http') || isSupabaseStorageObjectUrl(rawSource))
            ) {
              resolved = signedMap[rawSource] || null;
            } else if (!resolved && rawSource && rawSource.startsWith('http') && !isBrokenOrExpiredMediaUrl(rawSource)) {
              resolved = rawSource;
            }

            const finalUrl =
              idbData ||
              (resolved && !isBrokenOrExpiredMediaUrl(resolved) && (resolved.startsWith('data:') || resolved.startsWith('blob:') || resolved.startsWith('http'))
                ? resolved
                : null);

            if (photo?.id && !isProgressPhotoDeleted(photo.id) && finalUrl && finalUrl.startsWith('data:')) {
              await storePhotoData(photo.id, finalUrl);
            } else if (photo?.id && !isProgressPhotoDeleted(photo.id) && !idbData && finalUrl && finalUrl.startsWith('http')) {
              // Hybrid hydration: cache remote Supabase Storage image locally in IndexedDB for offline/instant loads
              fetch(finalUrl)
                .then((res) => (res.ok ? res.blob() : null))
                .then((blob) => {
                  if (!blob || !blob.type.startsWith('image/') || isProgressPhotoDeleted(photo.id)) return;
                  const reader = new FileReader();
                  reader.onloadend = () => {
                    if (
                      !isProgressPhotoDeleted(photo.id) &&
                      typeof reader.result === 'string' &&
                      reader.result.startsWith('data:image/')
                    ) {
                      storePhotoData(photo.id, reader.result).catch(() => {});
                      setCachedPhotoMap((prev) =>
                        prev[photo.id] ? prev : { ...prev, [photo.id]: reader.result }
                      );
                    }
                  };
                  reader.readAsDataURL(blob);
                })
                .catch(() => {});
            }
            if (photo?.id && finalUrl) {
              clearPhotoFailed(photo.id);
            }

            return {
              ...photo,
              photo_url: photo?.photo_url || (photo?.id ? `idb://${photo.id}` : finalUrl),
              resolved_photo_url: resolved || finalUrl || undefined,
            };
          })
        );
      },

      enabled: !isLoadingAuth && Boolean(effectiveUser?.email || effectiveUser?.id),
      staleTime: 30 * 1000,
      refetchOnMount: 'always',
    });

  const syncedCloudIdsRef = useRef(new Set());

  /*
   * Hydrate photo data from IndexedDB into in-memory cachedPhotoMap, re-sign any remote
   * photos whose signed URL wasn't resolved yet, and backfill local-only (idb://) photos.
   */
  useEffect(() => {
    if (!Array.isArray(photos) || photos.length === 0) return;
    let active = true;

    photos.forEach(async (p) => {
      if (!p?.id || isProgressPhotoDeleted(p.id)) return;
      let stored = await getPhotoData(p.id);
      if (!active || isProgressPhotoDeleted(p.id)) return;
      if (stored && active) {
        clearPhotoFailed(p.id);
        setCachedPhotoMap((prev) => (prev[p.id] === stored ? prev : { ...prev, [p.id]: stored }));
      } else {
        const candidate = getCandidatePhotoUrl(p, cachedPhotoMap);
        if (candidate && candidate.startsWith('data:')) {
          stored = candidate;
          if (!isProgressPhotoDeleted(p.id)) {
            await storePhotoData(p.id, candidate);
          }
          if (active && !isProgressPhotoDeleted(p.id)) {
            clearPhotoFailed(p.id);
            setCachedPhotoMap((prev) => (prev[p.id] === candidate ? prev : { ...prev, [p.id]: candidate }));
          }
        } else if (
          (!p.resolved_photo_url || isBrokenOrExpiredMediaUrl(p.resolved_photo_url)) &&
          p.photo_url &&
          !String(p.photo_url).startsWith('idb://') &&
          !String(p.photo_url).startsWith('data:')
        ) {
          retrySignPhoto(p);
        }
      }

      if (!active || isProgressPhotoDeleted(p.id)) return;
      const rawPhotoUrl = String(p?.photo_url || '').trim();
      const needsCloudUpload =
        Boolean(stored && stored.startsWith('data:image/')) &&
        (!rawPhotoUrl || rawPhotoUrl.startsWith('idb://') || rawPhotoUrl.startsWith('data:'));
      const needsDbRowSync = Boolean(p?._pendingRemoteSync);

      if (
        (needsCloudUpload || needsDbRowSync) &&
        typeof navigator !== 'undefined' &&
        navigator.onLine !== false &&
        !syncedCloudIdsRef.current.has(p.id)
      ) {
        syncedCloudIdsRef.current.add(p.id);
        try {
          let targetPhotoUrl = rawPhotoUrl;
          let targetSignedUrl = null;
          if (needsCloudUpload) {
            const res = await fetch(stored);
            const rawBlob = await res.blob();
            const rawFile = new File([rawBlob], `progress-${p.id}.jpg`, {
              type: rawBlob.type || 'image/jpeg',
            });
            const compressedFile = await compressImageFile(rawFile, 1080, 0.78);
            if (!active || isProgressPhotoDeleted(p.id)) return;
            const uploaded = await supabaseApi.storage.uploadFile({
              file: compressedFile,
              folder: 'progress-photos',
            });
            if (uploaded?.path) {
              if (isProgressPhotoDeleted(p.id)) {
                await supabaseApi.storage.deleteFile?.(uploaded.path).catch(() => {});
                return;
              }
              targetPhotoUrl = uploaded.path;
              targetSignedUrl = uploaded.file_url || null;
            }
          }

          if (targetPhotoUrl && !targetPhotoUrl.startsWith('idb://') && !targetPhotoUrl.startsWith('data:')) {
            const syncedResult = await supabaseApi.entities.ProgressPhoto.update(p.id, {
              photo_url: targetPhotoUrl,
              date: p.date || today,
              created_date: p.created_date || p.date || today,
              label: p.label || '',
              custom_label: p.custom_label || p.label || '',
              tags: Array.isArray(p.tags) ? p.tags : [],
              weight_lbs: p.weight_lbs ?? null,
              body_fat_estimate: p.body_fat_estimate ?? null,
              body_fat_numeric: p.body_fat_numeric ?? null,
              ai_insights: p.ai_insights ?? null,
              created_by: p.created_by || userKey,
            });
            if (!syncedResult || syncedResult._pendingRemoteSync) {
              syncedCloudIdsRef.current.delete(p.id);
            } else {
              queryClient.setQueriesData({ queryKey: ['progress-photos'] }, (old) => {
                if (!Array.isArray(old)) return old;
                return old.map((item) =>
                  item?.id === p.id
                    ? {
                        ...item,
                        ...syncedResult,
                        photo_url: targetPhotoUrl,
                        resolved_photo_url: targetSignedUrl || item.resolved_photo_url,
                        _pendingRemoteSync: false,
                        _remoteSyncError: undefined,
                        _remoteSyncCode: undefined,
                      }
                    : item
                );
              });
            }
          } else {
            syncedCloudIdsRef.current.delete(p.id);
          }
        } catch {
          // Will retry on next mount/online sync if upload or row upsert failed
          syncedCloudIdsRef.current.delete(p.id);
        }
      }
    });

    return () => {
      active = false;
    };
  }, [photos, clearPhotoFailed, queryClient, today, userKey]);


  /*
   * Newest photos first.
   */

  const recentPhotos =
    useMemo(
      () =>
        sortPhotosNewestFirst(
          photos
        ),
      [photos]
    );

  /*
   * Collect all unique tags and their counts across the user's photos.
   */
  const allTags = useMemo(() => {
    const counts = new Map();
    photos.forEach((photo) => {
      let photoTags = [];
      if (Array.isArray(photo?.tags)) {
        photoTags = photo.tags;
      } else if (typeof photo?.tag === 'string' && photo.tag.trim()) {
        photoTags = [photo.tag.trim()];
      }
      photoTags.forEach((rawTag) => {
        const tag = String(rawTag).trim();
        if (tag) {
          counts.set(tag, (counts.get(tag) || 0) + 1);
        }
      });
    });
    return Array.from(counts.entries()).map(([tag, count]) => ({ tag, count }));
  }, [photos]);

  /*
   * Filtered photos based on active tag filter and search query.
   */
  const filteredPhotos = useMemo(() => {
    return recentPhotos.filter((photo) => {
      // 1. Tag filter
      if (activeTagFilter !== 'all') {
        let photoTags = [];
        if (Array.isArray(photo?.tags)) {
          photoTags = photo.tags.map((t) => String(t).toLowerCase());
        } else if (typeof photo?.tag === 'string' && photo.tag.trim()) {
          photoTags = [photo.tag.trim().toLowerCase()];
        }
        if (!photoTags.includes(activeTagFilter.toLowerCase())) {
          return false;
        }
      }

      // 2. Search query filter
      if (searchQuery.trim()) {
        const query = searchQuery.trim().toLowerCase();
        const labelText = String(photo?.label || photo?.custom_label || '').toLowerCase();
        const dateText = String(photo?.date || '').toLowerCase();
        const tagsText = Array.isArray(photo?.tags) ? photo.tags.join(' ').toLowerCase() : '';
        if (!labelText.includes(query) && !dateText.includes(query) && !tagsText.includes(query)) {
          return false;
        }
      }

      return true;
    });
  }, [recentPhotos, activeTagFilter, searchQuery]);


  /* ==========================================================
     INITIALIZE COMPARE PHOTOS
     ========================================================== */

  useEffect(
    () => {
      if (
        !canCompare
      ) {
        setCompareMode(
          false
        );

        return;
      }

      if (
        recentPhotos.length ===
        0
      ) {
        setCompareLeftId(
          null
        );

        setCompareRightId(
          null
        );

        return;
      }

      setCompareLeftId(
        (
          current
        ) =>
          recentPhotos.some(
            (
              photo
            ) =>
              photo.id ===
              current
          )
            ? current
            : recentPhotos[0]
                ?.id ||
              null
      );


      setCompareRightId(
        (
          current
        ) => {
          if (
            recentPhotos.some(
              (
                photo
              ) =>
                photo.id ===
                current
            )
          ) {
            return current;
          }

          return (
            recentPhotos[1]
              ?.id ||
            recentPhotos[0]
              ?.id ||
            null
          );
        }
      );
    },
    [
      recentPhotos,
      canCompare,
    ]
  );


  /* ==========================================================
     MUTATIONS
     ========================================================== */

  const createMutation =
    useMutation({
      mutationFn:
        (
          data
        ) =>
          supabaseApi.entities.ProgressPhoto.create(
            data
          ),

      onMutate:
        async (newRecord) => {
          await queryClient.cancelQueries({
            queryKey: ['progress-photos'],
          });
          const previous = queryClient.getQueryData(['progress-photos', userKey]);
          queryClient.setQueriesData(
            { queryKey: ['progress-photos'] },
            (old) => {
              const list = Array.isArray(old) ? old : [];
              return [newRecord, ...list.filter((x) => x?.id !== newRecord?.id)];
            }
          );
          return { previous };
        },

      onSuccess:
        (savedRecord) => {
          if (savedRecord?.id) {
            queryClient.setQueriesData(
              { queryKey: ['progress-photos'] },
              (old) => {
                const list = Array.isArray(old) ? old : [];
                return [savedRecord, ...list.filter((x) => x?.id !== savedRecord.id)];
              }
            );
          }
          queryClient.invalidateQueries(
            {
              queryKey: [
                'progress-photos',
              ],
            }
          );
        },

      onError:
        (err, _variables, context) => {
          if (context?.previous !== undefined) {
            queryClient.setQueryData(['progress-photos', userKey], context.previous);
          }
          queryClient.invalidateQueries({
            queryKey: ['progress-photos'],
          });
          toast.error(err?.message || 'Could not save progress photo.');
        },
    });


  const deleteMutation =
    useMutation({
      mutationFn:
        (
          arg
        ) => {
          const photoId = typeof arg === 'object' && arg !== null ? arg.id : arg;
          const record = typeof arg === 'object' && arg !== null ? arg.record : null;
          return supabaseApi.entities.ProgressPhoto.delete(
            photoId,
            record ? { record } : undefined
          );
        },

      onMutate:
        async (arg) => {
          const id = typeof arg === 'object' && arg !== null ? arg.id : arg;
          await queryClient.cancelQueries({
            queryKey: ['progress-photos'],
          });
          queryClient.setQueriesData(
            { queryKey: ['progress-photos'] },
            (old) => {
              if (!Array.isArray(old)) return [];
              return old.filter((item) => item?.id !== id);
            }
          );
          if (id) {
            setCachedPhotoMap((prev) => {
              if (!prev[id]) return prev;
              const next = { ...prev };
              delete next[id];
              return next;
            });
          }
        },

      onSuccess:
        () => {
          queryClient.invalidateQueries(
            {
              queryKey: [
                'progress-photos',
              ],
            }
          );
          toast.success('Progress photo deleted.');
        },

      onError:
        (err) => {
          queryClient.invalidateQueries({
            queryKey: [
              'progress-photos',
            ],
          });
          toast.error(
            err?.message || 'Failed to delete photo.'
          );
        },
    });


  const updateMutation =
    useMutation({
      mutationFn:
        ({
          id,
          data,
        }) =>
          supabaseApi.entities.ProgressPhoto.update(
            id,
            data
          ),

      onSuccess:
        (updatedPhoto, variables) => {
          const mergedItem = { ...(variables?.data || {}), ...(updatedPhoto || {}), id: variables.id };

          // 1. Instantly update all matching React Query caches
          queryClient.setQueriesData(
            { queryKey: ['progress-photos'] },
            (oldData) => {
              if (!Array.isArray(oldData)) return oldData;
              return oldData.map((item) =>
                item.id === variables.id ? { ...item, ...mergedItem } : item
              );
            }
          );

          // 2. Instantly update lightbox preview if open
          setLightboxPhoto((prev) => {
            if (prev && prev.id === variables.id) {
              return { ...prev, ...mergedItem };
            }
            return prev;
          });

          // 3. Invalidate to guarantee background sync
          queryClient.invalidateQueries(
            {
              queryKey: [
                'progress-photos',
              ],
            }
          );
        },

      onError:
        (err) => {
          toast.error(err?.message || 'Could not update photo details.');
        },
    });


  /* ==========================================================
     UPLOAD & TAGGING HANDLERS
     ========================================================== */

  const handleFileSelected = async (event) => {
    const file = event.target?.files?.[0];
    if (!file) return;

    const hasImageExt = /\.(jpe?g|png|webp|gif|heic|heif|bmp|avif)$/i.test(file.name || '');
    if ((file.type && !file.type.startsWith('image/')) || (!file.type && !hasImageExt)) {
      toast.error('Please select an image file.');
      event.target.value = '';
      return;
    }

    try {
      const preview = await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(reader.result);
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(file);
      });

      setPendingFile(file);
      setPendingFilePreview(preview || URL.createObjectURL(file));
      setUploadModalOpen(true);
    } catch {
      setPendingFile(file);
      setPendingFilePreview(null);
      setUploadModalOpen(true);
    } finally {
      event.target.value = '';
    }
  };

  const handleSaveNewPhoto = async ({ date, label, custom_label, tags, weight_lbs }) => {
    if (!pendingFile) return;

    setUploading(true);
    try {
      const fileToUpload = await compressImageFile(pendingFile, 1080, 0.78);

      // Convert compressed image to durable data URL so it displays instantaneously from IndexedDB (offline & online)
      let durableDataUrl = await new Promise((resolve) => {
        try {
          const reader = new FileReader();
          reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null);
          reader.onerror = () => resolve(null);
          reader.readAsDataURL(fileToUpload);
        } catch {
          resolve(null);
        }
      });

      if (!durableDataUrl && typeof pendingFilePreview === 'string' && pendingFilePreview.startsWith('data:')) {
        durableDataUrl = pendingFilePreview;
      }

      const newPhotoId =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `00000000-0000-4000-a000-${Date.now().toString(16).padStart(12, '0').slice(-12)}`;

      if (durableDataUrl && durableDataUrl.startsWith('data:')) {
        await storePhotoData(newPhotoId, durableDataUrl);
        clearPhotoFailed(newPhotoId);
        setCachedPhotoMap((prev) => ({ ...prev, [newPhotoId]: durableDataUrl }));
      }

      // Upload compressed binary to Supabase Storage (private per-user bucket); retry automatically on next open if offline
      let uploadedPath = null;
      let uploadedUrl = null;
      let remoteUploadError = null;
      try {
        const uploaded = await supabaseApi.storage.uploadFile({
          file: fileToUpload,
          folder: 'progress-photos',
        });
        uploadedPath = uploaded?.path || null;
        uploadedUrl = uploaded?.file_url || null;
      } catch (uploadErr) {
        remoteUploadError = uploadErr;
        console.warn('[ProgressPhotos] Remote storage upload note:', uploadErr?.message || uploadErr);
      }

      if (!uploadedPath && remoteUploadError) {
        console.warn('[ProgressPhotos] Cloud upload deferred:', remoteUploadError?.message || remoteUploadError);
      }

      const parsedWeight =
        weight_lbs !== '' && weight_lbs !== null && weight_lbs !== undefined && Number.isFinite(Number(weight_lbs))
          ? Number(weight_lbs)
          : null;

      // Never store raw base64 data URLs inside the Supabase Postgres table — always store the storage path (or idb:// pointer if offline)
      const recordPhotoUrl = uploadedPath || `idb://${newPhotoId}`;
      const recordResolvedUrl = uploadedUrl || (durableDataUrl && durableDataUrl.startsWith('data:') ? durableDataUrl : null);

      const savedRecord = await createMutation.mutateAsync({
        id: newPhotoId,
        photo_url: recordPhotoUrl,
        resolved_photo_url: recordResolvedUrl,
        created_by: userKey,
        date: date || today,
        created_date: date || today,
        label: label || '',
        custom_label: custom_label || label || '',
        tags: Array.isArray(tags) ? tags : [],
        weight_lbs: parsedWeight,
      });

      if (parsedWeight && userKey) {
        try {
          await supabaseApi.entities.WeightHistory?.create?.({
            weight_lbs: parsedWeight,
            date: date || today,
            created_by: userKey,
            note: label ? `Progress photo: ${label}` : 'Progress photo check-in',
          });
        } catch {
          // ignore
        }
      }

      setUploadModalOpen(false);
      setPendingFile(null);
      setPendingFilePreview(null);

      const syncCode = remoteUploadError?.code || savedRecord?._remoteSyncCode || '';
      const syncStatus = remoteUploadError?.status || 0;
      const isAuthExpired = syncCode === 'SUPABASE_SESSION_EXPIRED' || syncStatus === 401;
      const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;

      if (isAuthExpired) {
        toast.error('Saved on your device, but your cloud session expired. Please sign out and sign back in to sync new photos to Supabase.');
      } else if (isOffline) {
        toast.warning('Photo saved on this device (offline). It will sync to Supabase once connected.');
      } else if (!uploadedPath || savedRecord?._pendingRemoteSync) {
        toast.warning('Photo saved on this device; Supabase sync is pending and will retry automatically.');
      } else {
        toast.success('Progress photo saved!');
      }
    } catch (error) {
      console.error('[ProgressPhotos] Upload failed:', error);
      toast.error(error?.message || 'The photo could not be saved.');
    } finally {
      setUploading(false);
    }
  };

  const handleSaveEditPhoto = async ({ date, label, custom_label, tags, weight_lbs }) => {
    if (!editingPhoto?.id) return;

    try {
      const updatedFields = {
        date: date || editingPhoto.date || today,
        created_date: date || editingPhoto.date || today,
        label: label !== undefined ? label : (editingPhoto.label || ''),
        custom_label: custom_label !== undefined ? custom_label : (editingPhoto.custom_label || ''),
        tags: Array.isArray(tags) ? tags : (editingPhoto.tags || []),
        weight_lbs: weight_lbs !== undefined ? weight_lbs : (editingPhoto.weight_lbs ?? null),
        created_by: editingPhoto.created_by || userKey,
      };

      await updateMutation.mutateAsync({
        id: editingPhoto.id,
        data: updatedFields,
      });

      // If weight was updated, record in weight history as well
      if (weight_lbs && Number.isFinite(Number(weight_lbs)) && userKey) {
        try {
          await supabaseApi.entities.WeightHistory?.create?.({
            date: date || editingPhoto.date || today,
            weight_lbs: Number(weight_lbs),
            created_by: userKey,
          });
        } catch (_wErr) {
          console.debug('[ProgressPhotos] WeightHistory sync note:', _wErr);
        }
      }

      setEditingPhoto(null);
      toast.success('Photo details saved!');
    } catch (error) {
      toast.error(error?.message || 'Could not update photo details.');
    }
  };

  const handleDownloadPhoto = async (url, photo) => {
    try {
      const response = await fetch(url);
      const blob = await response.blob();
      const blobUrl = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = blobUrl;
      const fileName = `washek-progress-${photo?.date || new Date().toISOString().slice(0, 10)}.jpg`;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(blobUrl);
    } catch (err) {
      console.warn('[ProgressPhotos] Download note:', err);
      // Direct fallback without window.open
      const link = document.createElement('a');
      link.href = url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.download = `washek-progress-${photo?.date || new Date().toISOString().slice(0, 10)}.jpg`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    }
  };


  /* ==========================================================
     AI ANALYSIS
     ========================================================== */

  const handleAnalyze =
    async (
      photo
    ) => {
      if (
        analyzing
      ) {
        return;
      }

      setAnalyzing(
        photo.id
      );

      setAnalysisError(
        (
          previous
        ) => ({
          ...previous,

          [photo.id]:
            '',
        })
      );

      try {
        const chronological =
          [...recentPhotos].sort(
            (
              a,
              b
            ) =>
              getPhotoTimestamp(
                a
              ) -
              getPhotoTimestamp(
                b
              )
          );

        const index =
          chronological.findIndex(
            (
              item
            ) =>
              item.id ===
              photo.id
          );

        const previousPhoto =
          index > 0
            ? [
                ...chronological.slice(
                  0,
                  index
                ),
              ]
                .reverse()
                .find(
                  (
                    item
                  ) =>
                    item.ai_insights
                )
            : null;


        const previousContext =
          previousPhoto
            ? `Previous coaching note from ${formatPhotoDate(
                previousPhoto
              )} is on file for visual consistency comparison.`
            : '';


        const trainingType =
          effectiveUser?.training_type ||
          'calisthenics';


        const equipment =
          effectiveUser?.available_equipment ||
          '';


        const prompt =
          `${getProgressPhotoPrompt(
            trainingType,
            firstName,
            previousContext,
            equipment
          )}

IMPORTANT OUTPUT REQUIREMENT:

Return ONLY this JSON object:

{
  "insights": "Your personalized fitness coaching observations on posture, lighting/pose consistency, muscular symmetry, conditioning, and training recommendations..."
}

insights must contain specific, practical, non-medical coaching feedback.
`;


        let photoUrl =
          getPhotoDisplayUrl(photo, cachedPhotoMap);

        if (!photoUrl && photo?.id) {
          photoUrl = await getPhotoData(photo.id);
        }

        if (!photoUrl && photo?.photo_url && !String(photo.photo_url).startsWith('idb://')) {
          try {
            photoUrl = await supabaseApi.storage.resolveMediaUrl(photo.photo_url, 60);
          } catch (resErr) {
            console.warn('[ProgressPhotos] Failed to resolve photo URL:', resErr);
          }
        }

        if (!photoUrl && photo?.photo_url && !String(photo.photo_url).startsWith('idb://')) {
          photoUrl = photo.photo_url;
        }

        if (!photoUrl) {
          throw new Error(
            'This progress photo does not have a valid image URL.'
          );
        }

        if (photoUrl.startsWith('blob:')) {
          const blobRes = await fetch(photoUrl);
          const imgBlob = await blobRes.blob();
          photoUrl = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onloadend = () => resolve(String(reader.result || ''));
            reader.onerror = () => reject(new Error('Could not read photo data for analysis.'));
            reader.readAsDataURL(imgBlob);
          });
        }

        if (photoUrl.startsWith('data:image/')) {
          photoUrl = await compactDataUrlForAI(photoUrl, 960, 0.82);
        }

        let rawResult =
          await supabaseApi.ai.invoke(
            {
              type:
                'progress_photo',

              prompt,

              file_urls: [
                photoUrl,
              ],

              response_json_schema:
                PROGRESS_PHOTO_SCHEMA,

              plan: plan || 'free',

              email: effectiveUser?.email || null,

              user_id: effectiveUser?.id || null,
            }
          );

        const isPlanDeniedError = (resObj) =>
          Boolean(resObj?.__ai_error) &&
          resObj.code !== 'AGE_RESTRICTED_18_PLUS' &&
          (resObj.code === 'SUBSCRIPTION_REQUIRED' ||
            resObj.code === 'FEATURE_REQUIRES_PLAN' ||
            /requires the (performance|elite) plan/i.test(String(resObj.message || '')));

        if (isPlanDeniedError(rawResult)) {
          let verifiedPlan = null;
          let verifiedStatus = 'active';
          let verifiedTs = Date.now();

          const ent = await fetchServerEntitlement({
            userId: effectiveUser?.id,
            email: effectiveUser?.email,
          }).catch(() => null);

          if (ent?.active && canAccess(ent.plan, 'ai_body_analysis')) {
            verifiedPlan = ent.plan;
            verifiedStatus = ent.status || 'active';
            verifiedTs = ent.timestamp || Date.now();
          } else {
            const synced = await syncStripeSubscription({
              planKey: plan && plan !== 'free' ? plan : 'elite',
            }).catch(() => null);
            if (synced?.verified && canAccess(synced.plan, 'ai_body_analysis')) {
              verifiedPlan = synced.plan;
              verifiedStatus = synced.status || 'active';
            }
          }

          if (verifiedPlan) {
            applySubscriptionUpgrade(verifiedPlan, verifiedStatus, {
              persistReceipt: true,
              timestamp: verifiedTs,
              syncServer: false,
            });
            setUser((prev) => ({
              ...(prev || effectiveUser || {}),
              subscription_plan: verifiedPlan,
              subscription_status: verifiedStatus,
              plan: verifiedPlan,
              tier: verifiedPlan,
              subscription_tier: verifiedPlan,
              subscription_cancelled_at: null,
            }));
            await resolveValidSupabaseSession(true).catch(() => null);
            rawResult = await supabaseApi.ai.invoke({
              type: 'progress_photo',
              prompt,
              file_urls: [photoUrl],
              response_json_schema: PROGRESS_PHOTO_SCHEMA,
              plan: verifiedPlan,
              email: effectiveUser?.email || null,
              user_id: effectiveUser?.id || null,
            });
          }
        }

        if (rawResult?.__ai_error) {
          const aiErr = new Error(rawResult.message || 'Progress photo analysis failed.');
          aiErr.code = rawResult.code;
          throw aiErr;
        }

        let parsed = rawResult;
        if (typeof parsed === 'string') {
          try {
            const clean = parsed
              .replace(/^\uFEFF/, '')
              .replace(/^```(?:json)?\s*/i, '')
              .replace(/\s*```$/i, '')
              .trim();
            parsed = JSON.parse(clean);
          } catch {
            const firstBrace = parsed.indexOf('{');
            const lastBrace = parsed.lastIndexOf('}');
            if (firstBrace >= 0 && lastBrace > firstBrace) {
              try {
                parsed = JSON.parse(parsed.slice(firstBrace, lastBrace + 1));
              } catch {
                // Keep
              }
            }
          }
        }

        if (parsed?.error || parsed?.message) {
          throw new Error(parsed.error || parsed.message);
        }

        const insights =
          String(
            parsed?.insights ||
              parsed?.coaching_insights ||
              parsed?.summary ||
              (typeof parsed === 'string' ? parsed : '')
          ).trim();

        if (
          !insights
        ) {
          throw new Error(
            'The AI did not return coaching insights.'
          );
        }


        await updateMutation.mutateAsync(
          {
            id:
              photo.id,

            data: {
              ai_insights:
                insights,
            },
          }
        );


        setAnalysisError(
          (
            previous
          ) => ({
            ...previous,

            [photo.id]:
              '',
          })
        );

        setCollapsedAnalyses((previous) => ({
          ...previous,
          [photo.id]: false,
        }));
      } catch (
        error
      ) {
        console.error(
          '[ProgressPhotos] AI analysis failed:',
          error
        );

        if (
          error?.code === 'AGE_RESTRICTED_18_PLUS' ||
          /18 and older|age[_\s-]*restricted|under 18|under-18/i.test(String(error?.message || ''))
        ) {
          setUnder18AiNoticePhotoId(photo.id);
          setAnalysisError((previous) => ({
            ...previous,
            [photo.id]: '',
          }));
          toast.info(
            'AI Progress Photo Analysis is restricted to users 18 and older. Manual progress photo storage and workout/macro tracking remain available.'
          );
          return;
        }

        setAnalysisError(
          (
            previous
          ) => ({
            ...previous,

            [photo.id]:
              error?.message ||
              'AI analysis failed. Please try again.',
          })
        );

        toast.error(
          error?.message ||
            'AI analysis failed. Please try again.'
        );
      } finally {
        setAnalyzing(
          null
        );
      }
    };

  const handleRequestAnalyze = (photo) => {
    if (!photo || analyzing) return;
    const resolvedAge = resolveProgressPhotoUserAge(effectiveUser);
    if (resolvedAge !== null && resolvedAge < 18) {
      setUnder18AiNoticePhotoId(photo.id);
      toast.info('AI Progress Photo Analysis is restricted to users 18 and older. Manual progress photo storage and workout/macro tracking remain available.');
      return;
    }

    const consentKey = `washek_ai_photo_consent_${userKey}`;
    const hasLocalConsent = (() => {
      try {
        return Boolean(localStorage.getItem(consentKey));
      } catch {
        return false;
      }
    })();

    if (!effectiveUser?.ai_photo_consent_at && !hasLocalConsent) {
      setPendingAiConsentPhoto(photo);
      return;
    }

    handleAnalyze(photo);
  };

  const handleConfirmAiPhotoConsent = async () => {
    if (!pendingAiConsentPhoto || savingAiConsent) return;
    const targetPhoto = pendingAiConsentPhoto;
    const consentTimestamp = new Date().toISOString();
    const consentKey = `washek_ai_photo_consent_${userKey}`;
    setSavingAiConsent(true);
    try {
      try {
        localStorage.setItem(consentKey, consentTimestamp);
      } catch {
        // ignore storage write failure
      }
      setUser((prev) => (prev ? { ...prev, ai_photo_consent_at: consentTimestamp } : prev));
      await supabaseApi.auth.updateMe({ ai_photo_consent_at: consentTimestamp }).catch(() => {});
      setPendingAiConsentPhoto(null);
      handleAnalyze(targetPhoto);
    } finally {
      setSavingAiConsent(false);
    }
  };


  /* ==========================================================
     WEIGHT
     ========================================================== */

  const handleLogWeight = async (photo) => {
    const clean = String(pendingWeight[photo.id] || '').replace(',', '.').trim();
    const raw = parseFloat(clean);

    if (!Number.isFinite(raw) || raw <= 0) {
      toast.error('Enter a valid weight first.');
      return;
    }

    const weightLbs =
      unit === 'metric'
        ? Math.round((raw / 0.453592) * 10) / 10
        : Math.round(raw * 10) / 10;

    try {
      await updateMutation.mutateAsync({
        id: photo.id,
        data: {
          weight_lbs: weightLbs,
          created_by: photo.created_by || userKey,
        },
      });

      if (userKey) {
        try {
          await supabaseApi.entities.WeightHistory?.create?.({
            date: photo.date || today,
            weight_lbs: weightLbs,
            created_by: userKey,
          });
        } catch (_wErr) {
          console.debug('[ProgressPhotos] WeightHistory log note:', _wErr);
        }
      }

      setPendingWeight((previous) => ({
        ...previous,
        [photo.id]: '',
      }));
    } catch (error) {
      toast.error(error?.message || 'Weight could not be saved.');
    }
  };


  /* ==========================================================
     DELETE HANDLERS (NO WINDOW.CONFIRM)
     ========================================================== */

  const handleDelete = (photo) => {
    if (!photo?.id || deleteMutation.isPending) {
      return;
    }
    setPhotoToDelete(photo);
  };

  const handleConfirmDelete = async () => {
    if (!photoToDelete?.id) return;
    const target = photoToDelete;
    const id = target.id;
    setPhotoToDelete(null);

    if (lightboxPhoto?.id === id) {
      setLightboxUrl(null);
      setLightboxPhoto(null);
    }

    if (editingPhoto?.id === id) {
      setEditingPhoto(null);
    }

    try {
      await deleteMutation.mutateAsync({ id, record: target });
    } catch {
      // Handled in onError
    }
  };


  /* ==========================================================
     GROUP BY DATE
     ========================================================== */

  const grouped =
    useMemo(
      () => {
        const groups =
          {};

        filteredPhotos.forEach(
          (
            photo
          ) => {
            const date =
              getPhotoDate(
                photo
              ) ||
              today;

            if (
              !groups[date]
            ) {
              groups[date] =
                [];
            }

            groups[date].push(
              photo
            );
          }
        );

        return groups;
      },
      [
        filteredPhotos,
        today,
      ]
    );

  const photosWithAnalysis = useMemo(() => {
    return filteredPhotos.filter((p) => Boolean(p.ai_insights));
  }, [filteredPhotos]);

  const allAnalysesCollapsed = useMemo(() => {
    if (photosWithAnalysis.length === 0) return false;
    return photosWithAnalysis.every((p) => Boolean(collapsedAnalyses[p.id]));
  }, [photosWithAnalysis, collapsedAnalyses]);

  const toggleAllAnalyses = () => {
    const shouldCollapse = !allAnalysesCollapsed;
    setCollapsedAnalyses((previous) => {
      const next = { ...previous };
      for (const p of photosWithAnalysis) {
        next[p.id] = shouldCollapse;
      }
      try {
        localStorage.setItem(
          'washek_collapsed_photo_analyses',
          JSON.stringify(next)
        );
      } catch (_err) {
        // storage fallback
      }
      return next;
    });
  };


  /* ==========================================================
     GRAPH DATA
     ========================================================== */

  const bodyFatGraphData =
    useMemo(
      () =>
        [...photos]
          .filter(
            (
              photo
            ) =>
              photo?.body_fat_numeric &&
              photo?.date
          )
          .sort(
            (
              a,
              b
            ) =>
              String(
                a.date
              ).localeCompare(
                String(
                  b.date
                )
              )
          )
          .map(
            (
              photo
            ) => ({
              date:
                String(
                  photo.date
                ).slice(
                  5
                ),

              bf:
                Number(
                  photo.body_fat_numeric
                ),
            })
          ),
      [photos]
    );


  const weightGraphData =
    useMemo(
      () =>
        [...photos]
          .filter(
            (
              photo
            ) =>
              photo?.weight_lbs &&
              photo?.date
          )
          .sort(
            (
              a,
              b
            ) =>
              String(
                a.date
              ).localeCompare(
                String(
                  b.date
                )
              )
          )
          .map(
            (
              photo
            ) => ({
              date:
                String(
                  photo.date
                ).slice(
                  5
                ),

              weight:
                unit ===
                'metric'
                  ? Number(
                      (
                        Number(
                          photo.weight_lbs
                        ) *
                        0.453592
                      ).toFixed(
                        1
                      )
                    )
                  : Number(
                      photo.weight_lbs
                    ),
            })
          ),
      [
        photos,
        unit,
      ]
    );


  /* ==========================================================
     COMPARE PHOTOS
     ========================================================== */

  const compareLeft =
    recentPhotos.find(
      (
        photo
      ) =>
        photo.id ===
        compareLeftId
    ) ||
    null;


  const compareRight =
    recentPhotos.find(
      (
        photo
      ) =>
        photo.id ===
        compareRightId
    ) ||
    null;


  /* ==========================================================
     LOADING
     ========================================================== */

  if (!user) {
    return (
      <div className="
        flex
        items-center
        justify-center
        min-h-[50vh]
      ">
        <Loader2 className="
          w-7
          h-7
          animate-spin
          text-primary
        " />
      </div>
    );
  }


  /* ==========================================================
     RENDER
     ========================================================== */

  return (
    <div className="
      px-5
      pb-4
    ">

      {/* =====================================================
          PHOTO LIGHTBOX (WITH LOWERED CLOSE BUTTON & DETAILS)
          ===================================================== */}

      {lightboxUrl && (
        <div
          className="
            fixed
            inset-0
            z-[1000]
            bg-black/92
            backdrop-blur-md
            flex
            flex-col
            items-center
            justify-between
            p-4
            sm:p-6
          "
          style={{
            transform:
              lightboxDragY > 0
                ? `translateY(${lightboxDragY}px)`
                : undefined,
            opacity:
              lightboxDragY > 0
                ? Math.max(0.15, 1 - lightboxDragY / 350)
                : 1,
            transition: isLightboxDragging
              ? 'none'
              : 'transform 0.22s cubic-bezier(0.2, 0.8, 0.2, 1), opacity 0.2s ease-out',
          }}
          onClick={() => {
            setLightboxUrl(null);
            setLightboxPhoto(null);
          }}
        >
          {/* Pull Down Handle Bar for Lightbox (Interactive on touch, mouse, and click) */}
          <div
            role="button"
            tabIndex={0}
            aria-label="Pull down to close photo"
            className="w-full max-w-4xl pt-4 pb-2 flex flex-col items-center justify-center cursor-grab active:cursor-grabbing touch-none select-none z-40 group hover:bg-white/5 transition-colors"
            onTouchStart={(e) => {
              lightboxStartYRef.current = e.touches[0].clientY;
              lightboxDragYRef.current = 0;
              isLightboxDraggingRef.current = true;
              setIsLightboxDragging(true);
            }}
            onTouchMove={(e) => {
              if (!isLightboxDraggingRef.current) return;
              const delta = e.touches[0].clientY - lightboxStartYRef.current;
              const val = delta > 0 ? delta : 0;
              lightboxDragYRef.current = val;
              setLightboxDragY(val);
              if (e.cancelable) e.preventDefault();
            }}
            onTouchEnd={() => {
              if (!isLightboxDraggingRef.current) return;
              isLightboxDraggingRef.current = false;
              setIsLightboxDragging(false);
              if (lightboxDragYRef.current > 35) {
                setLightboxUrl(null);
                setLightboxPhoto(null);
              }
              setLightboxDragY(0);
              lightboxDragYRef.current = 0;
            }}
            onMouseDown={(e) => {
              lightboxStartYRef.current = e.clientY;
              lightboxDragYRef.current = 0;
              isLightboxDraggingRef.current = true;
              setIsLightboxDragging(true);
              const onMouseMove = (ev) => {
                if (!isLightboxDraggingRef.current) return;
                const delta = ev.clientY - lightboxStartYRef.current;
                const val = delta > 0 ? delta : 0;
                lightboxDragYRef.current = val;
                setLightboxDragY(val);
              };
              const onMouseUp = () => {
                if (!isLightboxDraggingRef.current) return;
                isLightboxDraggingRef.current = false;
                setIsLightboxDragging(false);
                window.removeEventListener('mousemove', onMouseMove);
                window.removeEventListener('mouseup', onMouseUp);
                if (lightboxDragYRef.current > 35) {
                  setLightboxUrl(null);
                  setLightboxPhoto(null);
                }
                setLightboxDragY(0);
                lightboxDragYRef.current = 0;
              };
              window.addEventListener('mousemove', onMouseMove);
              window.addEventListener('mouseup', onMouseUp);
            }}
            onClick={() => {
              setLightboxUrl(null);
              setLightboxPhoto(null);
              setLightboxDragY(0);
              lightboxDragYRef.current = 0;
            }}
          >
            <div className="w-16 h-1.5 rounded-full bg-white/50 group-hover:bg-white/80 active:bg-primary transition-all duration-150" />
            <span className="text-[11px] text-white/60 group-hover:text-white/90 mt-1 select-none font-medium">
              pull down or tap to close
            </span>
          </div>

          {/* Top Header Bar with Save Photo, Edit, Delete and Close buttons */}
          <div
            className="
              w-full
              max-w-4xl
              flex
              items-center
              justify-between
              pt-2
              sm:pt-3
              pb-3
              px-2
              z-30
            "
            onTouchStart={(e) => {
              if (e.target.tagName !== 'BUTTON' && !e.target.closest('button')) {
                lightboxStartYRef.current = e.touches[0].clientY;
                lightboxDragYRef.current = 0;
                isLightboxDraggingRef.current = true;
                setIsLightboxDragging(true);
              }
            }}
            onTouchMove={(e) => {
              if (!isLightboxDraggingRef.current) return;
              if (e.target.tagName !== 'BUTTON' && !e.target.closest('button')) {
                const delta = e.touches[0].clientY - lightboxStartYRef.current;
                const val = delta > 0 ? delta : 0;
                lightboxDragYRef.current = val;
                setLightboxDragY(val);
                if (e.cancelable) e.preventDefault();
              }
            }}
            onTouchEnd={() => {
              if (!isLightboxDraggingRef.current) return;
              isLightboxDraggingRef.current = false;
              setIsLightboxDragging(false);
              if (lightboxDragYRef.current > 35) {
                setLightboxUrl(null);
                setLightboxPhoto(null);
              }
              setLightboxDragY(0);
              lightboxDragYRef.current = 0;
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="min-w-0 pr-3">
              {lightboxPhoto?.label || lightboxPhoto?.custom_label ? (
                <p className="font-bold text-white text-sm sm:text-base truncate">
                  {lightboxPhoto?.label || lightboxPhoto?.custom_label}
                </p>
              ) : null}
              <p className="text-xs text-white/75 flex items-center gap-1.5 mt-0.5">
                <Calendar className="w-3.5 h-3.5 text-primary" />
                <span>
                  {lightboxPhoto
                    ? formatPhotoDate(lightboxPhoto)
                    : 'Progress Photo'}
                </span>
                {lightboxPhoto?.weight_lbs ? (
                  <span className="text-white/60">
                    • {displayWeight(lightboxPhoto.weight_lbs, unit)}
                  </span>
                ) : null}
              </p>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {/* Prominent Save / Download Photo button */}
              <button
                type="button"
                aria-label="Save photo to device"
                onClick={(e) => {
                  e.stopPropagation();
                  handleDownloadPhoto(lightboxUrl, lightboxPhoto);
                }}
                className="
                  h-9
                  px-3.5
                  rounded-full
                  bg-primary
                  text-primary-foreground
                  hover:bg-primary/90
                  flex
                  items-center
                  gap-1.5
                  font-bold
                  text-xs
                  shadow-lg
                  shadow-primary/30
                  transition-all
                  hover:scale-105
                  active:scale-95
                  cursor-pointer
                "
              >
                <Download className="w-3.5 h-3.5" />
                <span>Save</span>
              </button>

              {/* Edit Details */}
              <button
                type="button"
                aria-label="Edit photo details"
                className="
                  h-9
                  px-3
                  rounded-full
                  bg-white/15
                  hover:bg-white/25
                  border
                  border-white/20
                  text-white
                  flex
                  items-center
                  gap-1.5
                  font-semibold
                  text-xs
                  shadow-md
                  transition-all
                  hover:scale-105
                  active:scale-95
                  cursor-pointer
                "
                onClick={(e) => {
                  e.stopPropagation();
                  if (lightboxPhoto) {
                    setEditingPhoto(lightboxPhoto);
                    setLightboxUrl(null);
                    setLightboxPhoto(null);
                  }
                }}
              >
                <Tag className="w-3.5 h-3.5 text-primary" />
                <span className="hidden xs:inline">Edit</span>
              </button>

              {/* Delete button */}
              <button
                type="button"
                aria-label="Delete photo"
                className="
                  w-9
                  h-9
                  rounded-full
                  bg-white/10
                  hover:bg-destructive/80
                  border
                  border-white/20
                  text-white/80
                  hover:text-white
                  flex
                  items-center
                  justify-center
                  cursor-pointer
                  shadow-md
                  transition-all
                  hover:scale-105
                  active:scale-95
                "
                onClick={() => {
                  if (lightboxPhoto) handleDelete(lightboxPhoto);
                }}
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>

              {/* Close button (X) */}
              <button
                type="button"
                aria-label="Close photo"
                className="
                  w-9
                  h-9
                  rounded-full
                  bg-white/15
                  hover:bg-white/25
                  border
                  border-white/20
                  text-white
                  flex
                  items-center
                  justify-center
                  cursor-pointer
                  shadow-md
                  transition-all
                  hover:scale-105
                  active:scale-95
                "
                onClick={() => {
                  setLightboxUrl(null);
                  setLightboxPhoto(null);
                }}
              >
                <X className="w-4 h-4 text-white" />
              </button>
            </div>
          </div>

          {/* Center Image */}
          <div className="flex-1 flex items-center justify-center w-full max-w-4xl py-2 overflow-hidden">
            {lightboxUrl && !failedPhotoIds.has(lightboxPhoto?.id) ? (
              <img
                src={lightboxUrl}
                alt="Progress photo preview"
                className="
                  max-w-full
                  max-h-[76vh]
                  object-contain
                  rounded-xl
                  shadow-2xl
                "
                onClick={(event) => event.stopPropagation()}
                onError={async (e) => {
                  console.warn('[ProgressPhotos] Lightbox image fallback for:', lightboxUrl);
                  const nextUrl = resolveFallbackPhotoUrl(e.currentTarget.src, lightboxPhoto, cachedPhotoMap);
                  if (nextUrl && nextUrl !== e.currentTarget.src) {
                    e.currentTarget.src = nextUrl;
                  } else {
                    const resigned = await retrySignPhoto(lightboxPhoto);
                    if (!resigned) {
                      markPhotoFailed(lightboxPhoto?.id);
                    }
                  }
                }}
              />
            ) : (
              <div
                className="flex flex-col items-center justify-center p-8 bg-zinc-900/90 border border-white/10 rounded-2xl text-center max-w-sm text-zinc-300"
                onClick={(event) => event.stopPropagation()}
              >
                <div className="w-14 h-14 rounded-2xl bg-primary/20 text-primary flex items-center justify-center mb-3">
                  <Camera className="w-7 h-7" />
                </div>
                <p className="font-bold text-white text-base">Progress Check-in</p>
                <p className="text-xs text-zinc-400 mt-1">{formatPhotoDate(lightboxPhoto)}</p>
                {lightboxPhoto?.weight_lbs ? (
                  <span className="mt-3 text-xs font-bold px-3 py-1 rounded-full bg-primary/20 text-primary">
                    {lightboxPhoto.weight_lbs} {unit === 'metric' ? 'kg' : 'lbs'}
                  </span>
                ) : null}
              </div>
            )}
          </div>

          {/* Bottom Bar: Tags */}
          {lightboxPhoto && Array.isArray(lightboxPhoto.tags) && lightboxPhoto.tags.length > 0 && (
            <div
              className="
                w-full
                max-w-4xl
                flex
                flex-wrap
                items-center
                justify-center
                gap-1.5
                pt-2
                pb-4
                z-20
              "
              onClick={(e) => e.stopPropagation()}
            >
              {lightboxPhoto.tags.map((tag) => (
                <span
                  key={tag}
                  className="text-xs font-semibold px-2.5 py-1 rounded-full bg-white/20 text-white backdrop-blur-sm"
                >
                  #{tag}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* =====================================================
          PHOTO TAG & DETAILS MODALS
          ===================================================== */}

      <PhotoTagModal
        isOpen={uploadModalOpen}
        onClose={() => {
          if (uploading) return;
          setUploadModalOpen(false);
          setPendingFile(null);
          setPendingFilePreview(null);
        }}
        previewUrl={pendingFilePreview}
        onSave={handleSaveNewPhoto}
        isSaving={uploading}
        unit={unit}
      />

      <PhotoTagModal
        isOpen={!!editingPhoto}
        onClose={() => setEditingPhoto(null)}
        photo={editingPhoto}
        previewUrl={editingPhoto ? getPhotoDisplayUrl(editingPhoto, cachedPhotoMap) : null}
        onSave={handleSaveEditPhoto}
        onDelete={handleDelete}
        isSaving={updateMutation.isPending}
        unit={unit}
      />

      {/* =====================================================
          DELETE CONFIRMATION MODAL (IN-APP DIALOG)
          ===================================================== */}

      {photoToDelete && (
        <div
          className="fixed inset-0 z-[1100] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in-50"
          onClick={() => !deleteMutation.isPending && setPhotoToDelete(null)}
        >
          <div
            className="w-full max-w-sm bg-card border border-border rounded-2xl shadow-2xl p-5 text-card-foreground animate-in zoom-in-95"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3 mb-3">
              <div className="w-10 h-10 rounded-full bg-destructive/15 text-destructive flex items-center justify-center shrink-0">
                <Trash2 className="w-5 h-5" />
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="font-heading font-bold text-base leading-tight">
                  Delete Progress Photo?
                </h3>
                <p className="text-xs text-muted-foreground truncate mt-0.5">
                  {formatPhotoDate(photoToDelete)}
                  {photoToDelete.label || photoToDelete.custom_label
                    ? ` • ${photoToDelete.label || photoToDelete.custom_label}`
                    : ''}
                </p>
              </div>
            </div>

            <p className="text-xs text-muted-foreground leading-relaxed mb-5">
              Are you sure you want to delete this progress photo? This action cannot be undone.
            </p>

            <div className="flex items-center justify-end gap-2.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setPhotoToDelete(null)}
                disabled={deleteMutation.isPending}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={handleConfirmDelete}
                disabled={deleteMutation.isPending}
                className="gap-1.5"
              >
                {deleteMutation.isPending ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Deleting…</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete Photo</span>
                  </>
                )}
              </Button>
            </div>
          </div>
        </div>
      )}

      {pendingAiConsentPhoto && (
        <div
          className="fixed inset-0 z-[1100] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in-50"
          onClick={() => !savingAiConsent && setPendingAiConsentPhoto(null)}
        >
          <div
            className="w-full max-w-sm bg-card border border-border rounded-2xl shadow-2xl p-5 text-card-foreground animate-in zoom-in-95"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3 mb-3">
              <div className="w-10 h-10 rounded-full bg-primary/15 text-primary flex items-center justify-center shrink-0">
                <Sparkles className="w-5 h-5" />
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="font-heading font-bold text-base leading-tight">
                  AI Progress Photo Consent
                </h3>
              </div>
            </div>

            <p className="text-xs text-muted-foreground leading-relaxed mb-5">
              Your selected photo will be sent through our server to Google&apos;s Gemini API to generate general fitness feedback. Under Google&apos;s free API tier terms, submitted content may be handled under Google&apos;s applicable data-use policies—only agree if you are comfortable with that. Do you agree?
            </p>

            <div className="flex items-center justify-end gap-2.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setPendingAiConsentPhoto(null)}
                disabled={savingAiConsent}
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={handleConfirmAiPhotoConsent}
                disabled={savingAiConsent}
                className="gap-1.5"
              >
                {savingAiConsent ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Starting…</span>
                  </>
                ) : (
                  <span>I Agree &amp; Analyze</span>
                )}
              </Button>
            </div>
          </div>
        </div>
      )}


      {/* =====================================================
          HEADER
          ===================================================== */}

      <PageHeader
        title="Progress Photos"
        subtitle="Track your transformation visually"
      />


      <div className="mb-5" />


      {/* =====================================================
          PLAN BADGES
          ===================================================== */}

      <div className="
        flex
        flex-wrap
        gap-2
        mb-5
      ">

        <span
          className={cn(
            `
              text-[10px]
              font-bold
              px-2.5
              py-1
              rounded-full
              border
            `,

            canCompare
              ? `
                border-primary/40
                bg-primary/10
                text-primary
              `
              : `
                border-border
                bg-muted
                text-muted-foreground
              `
          )}
        >

          {canCompare
            ? '✓'
            : '🔒'}{' '}

          Compare photos —
          Progress+

        </span>


        <span
          className={cn(
            `
              text-[10px]
              font-bold
              px-2.5
              py-1
              rounded-full
              border
            `,

            canAnalyze
              ? `
                border-primary/40
                bg-primary/10
                text-primary
              `
              : `
                border-border
                bg-muted
                text-muted-foreground
              `
          )}
        >

          {canAnalyze
            ? '✓'
            : '🔒'}{' '}

          AI Analysis —
          Performance+

        </span>


        <span
          className={cn(
            `
              text-[10px]
              font-bold
              px-2.5
              py-1
              rounded-full
              border
            `,

            canSeeGraph
              ? `
                border-chart-4/40
                bg-chart-4/10
                text-chart-4
              `
              : `
                border-border
                bg-muted
                text-muted-foreground
              `
          )}
        >

          {canSeeGraph
            ? '✓'
            : '🔒'}{' '}

          Progress Graph —
          Elite

        </span>

      </div>


      {/* =====================================================
          UPLOAD
          ===================================================== */}

      <div className="mb-5">

        {uploading ? (

          <div className="
            flex
            items-center
            justify-center
            gap-3
            p-4
            rounded-2xl
            border-2
            border-dashed
            border-border
            bg-card
          ">

            <Loader2 className="
              w-5
              h-5
              animate-spin
              text-primary
            " />

            <span className="
              font-medium
              text-sm
            ">
              Uploading…
            </span>

          </div>

        ) : (

          <div className="
            grid
            grid-cols-2
            gap-3
          ">

            <button
              type="button"
              className="
                flex
                flex-col
                items-center
                gap-2
                p-4
                rounded-2xl
                border-2
                border-dashed
                border-border
                bg-card
                transition-colors
                hover:border-primary/50
                cursor-pointer
              "
              onClick={() => cameraInputRef.current?.click()}
            >

              <Camera className="w-5 h-5 text-primary" />

              <span className="
                font-medium
                text-sm
              ">
                Take Photo
              </span>

            </button>


            <button
              type="button"
              className="
                flex
                flex-col
                items-center
                gap-2
                p-4
                rounded-2xl
                border-2
                border-dashed
                border-border
                bg-card
                transition-colors
                hover:border-accent/50
                cursor-pointer
              "
              onClick={() => galleryInputRef.current?.click()}
            >

              <ImageIcon className="w-5 h-5 text-accent" />

              <span className="
                font-medium
                text-sm
              ">
                Upload Photo
              </span>

            </button>

          </div>

        )}


        <input
          ref={
            cameraInputRef
          }
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={
            handleFileSelected
          }
          disabled={
            uploading
          }
        />


        <input
          ref={
            galleryInputRef
          }
          type="file"
          accept="image/*"
          className="hidden"
          onChange={
            handleFileSelected
          }
          disabled={
            uploading
          }
        />

      </div>


      {/* =====================================================
          SIDE-BY-SIDE COMPARISON
          ===================================================== */}

      {!canCompare && recentPhotos.length >= 2 && (
        <Card className="p-4 mb-6 border-dashed">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-lg bg-muted flex items-center justify-center shrink-0">
                <Lock className="w-4 h-4 text-muted-foreground" />
              </div>
              <div className="min-w-0">
                <p className="font-heading font-bold text-sm">
                  Compare Progress
                </p>
                <p className="text-[11px] text-muted-foreground">
                  Upgrade to Progress+ to compare two different dates side by side.
                </p>
              </div>
            </div>
            <span className="text-[10px] font-bold px-2 py-1 rounded-full bg-muted border border-border text-muted-foreground shrink-0">
              Progress+
            </span>
          </div>
        </Card>
      )}

      {canCompare &&
        recentPhotos.length >=
          2 && (

        <Card className="
          p-4
          mb-6
        ">

          <div className="
            flex
            items-center
            justify-between
            gap-3
            mb-3
          ">

            <div className="
              flex
              items-center
              gap-2
              min-w-0
            ">

              <ArrowLeftRight className="
                w-4
                h-4
                text-primary
                shrink-0
              " />


              <div className="min-w-0">

                <p className="
                  font-heading
                  font-bold
                  text-sm
                ">
                  Compare Progress
                </p>

                <p className="
                  text-[10px]
                  text-muted-foreground
                ">
                  Put two different dates side by side.
                </p>

              </div>

            </div>


            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() =>
                setCompareMode(
                  (
                    current
                  ) =>
                    !current
                )
              }
            >
              {
                compareMode
                  ? 'Hide'
                  : 'Compare'
              }
            </Button>

          </div>


          {compareMode && (
            <div className="
              space-y-4
            ">

              {/* Photo selectors */}

              <div className="
                grid
                grid-cols-2
                gap-2
              ">

                <label className="
                  text-[10px]
                  text-muted-foreground
                ">

                  Earlier photo

                  <select
                    value={
                      compareLeftId ||
                      ''
                    }
                    onChange={(
                      event
                    ) =>
                      setCompareLeftId(
                        event.target.value ||
                          null
                      )
                    }
                    className="
                      mt-1
                      w-full
                      h-10
                      rounded-xl
                      border
                      border-border
                      bg-background
                      px-2
                      text-xs
                      text-foreground
                      outline-none
                    "
                  >

                    {recentPhotos.map(
                      (
                        photo
                      ) => (
                        <option
                          key={
                            photo.id
                          }
                          value={
                            photo.id
                          }
                        >
                          {formatPhotoDate(photo)}
                          {photo.label || photo.custom_label
                            ? ` — ${photo.label || photo.custom_label}`
                            : Array.isArray(photo.tags) && photo.tags.length > 0
                            ? ` — ${photo.tags[0]}`
                            : ''}
                        </option>
                      )
                    )}

                  </select>

                </label>


                <label className="
                  text-[10px]
                  text-muted-foreground
                ">

                  Later photo

                  <select
                    value={
                      compareRightId ||
                      ''
                    }
                    onChange={(
                      event
                    ) =>
                      setCompareRightId(
                        event.target.value ||
                          null
                      )
                    }
                    className="
                      mt-1
                      w-full
                      h-10
                      rounded-xl
                      border
                      border-border
                      bg-background
                      px-2
                      text-xs
                      text-foreground
                      outline-none
                    "
                  >

                    {recentPhotos.map(
                      (
                        photo
                      ) => (
                        <option
                          key={
                            photo.id
                          }
                          value={
                            photo.id
                          }
                        >
                          {formatPhotoDate(photo)}
                          {photo.label || photo.custom_label
                            ? ` — ${photo.label || photo.custom_label}`
                            : Array.isArray(photo.tags) && photo.tags.length > 0
                            ? ` — ${photo.tags[0]}`
                            : ''}
                        </option>
                      )
                    )}

                  </select>

                </label>

              </div>


              {compareLeftId ===
                compareRightId && (
                <p className="
                  text-[10px]
                  text-amber-500
                  text-center
                ">
                  Choose two different photos to see a comparison.
                </p>
              )}


              {/* Side-by-side images */}

              <div className="
                grid
                grid-cols-2
                gap-2
              ">

                <div className="min-w-0">

                  <p className="
                    text-[10px]
                    font-bold
                    text-muted-foreground
                    uppercase
                    tracking-wider
                    mb-2
                  ">
                    Earlier
                  </p>


                  {getPhotoDisplayUrl(compareLeft, cachedPhotoMap) && !failedPhotoIds.has(compareLeft?.id) ? (

                    <button
                      type="button"
                      className="
                        block
                        w-full
                        overflow-hidden
                        rounded-xl
                        border
                        border-border
                        bg-black
                      "
                      onClick={() => {
                        setLightboxUrl(
                          getPhotoDisplayUrl(compareLeft, cachedPhotoMap)
                        );
                        setLightboxPhoto(compareLeft);
                      }}
                    >

                      <img
                        src={
                          getPhotoDisplayUrl(compareLeft, cachedPhotoMap)
                        }
                        alt="Earlier progress"
                        className="
                          w-full
                          aspect-[3/4]
                          object-contain
                        "
                        onError={async (e) => {
                          const nextUrl = resolveFallbackPhotoUrl(e.currentTarget.src, compareLeft, cachedPhotoMap);
                          if (nextUrl && nextUrl !== e.currentTarget.src) {
                            e.currentTarget.src = nextUrl;
                          } else {
                            const resigned = await retrySignPhoto(compareLeft);
                            if (!resigned) {
                              markPhotoFailed(compareLeft?.id);
                            }
                          }
                        }}
                      />

                    </button>

                  ) : (

                    <div className="
                      aspect-[3/4]
                      rounded-xl
                      bg-muted/30
                      border
                      border-border/40
                      flex
                      flex-col
                      items-center
                      justify-center
                      gap-2
                      p-3
                      text-center
                      text-xs
                      text-muted-foreground
                    ">
                      <Camera className="w-5 h-5 text-primary opacity-60" />
                      <span className="text-[11px] font-medium text-foreground">
                        {compareLeft?.label || 'Check-in'}
                      </span>
                      {compareLeft?.weight_lbs ? (
                        <span className="text-[10px] font-bold text-primary">
                          {compareLeft.weight_lbs} {unit === 'metric' ? 'kg' : 'lbs'}
                        </span>
                      ) : null}
                    </div>

                  )}


                  <p className="
                    text-[10px]
                    text-muted-foreground
                    text-center
                    mt-2
                  ">
                    {
                      compareLeft
                        ? formatPhotoDate(
                            compareLeft
                          )
                        : '—'
                    }
                  </p>

                </div>


                <div className="min-w-0">

                  <p className="
                    text-[10px]
                    font-bold
                    text-muted-foreground
                    uppercase
                    tracking-wider
                    mb-2
                  ">
                    Later
                  </p>


                  {getPhotoDisplayUrl(compareRight, cachedPhotoMap) && !failedPhotoIds.has(compareRight?.id) ? (

                    <button
                      type="button"
                      className="
                        block
                        w-full
                        overflow-hidden
                        rounded-xl
                        border
                        border-border
                        bg-black
                      "
                      onClick={() => {
                        setLightboxUrl(
                          getPhotoDisplayUrl(compareRight, cachedPhotoMap)
                        );
                        setLightboxPhoto(compareRight);
                      }}
                    >

                      <img
                        src={
                          getPhotoDisplayUrl(compareRight, cachedPhotoMap)
                        }
                        alt="Later progress"
                        className="
                          w-full
                          aspect-[3/4]
                          object-contain
                        "
                        onError={async (e) => {
                          const nextUrl = resolveFallbackPhotoUrl(e.currentTarget.src, compareRight, cachedPhotoMap);
                          if (nextUrl && nextUrl !== e.currentTarget.src) {
                            e.currentTarget.src = nextUrl;
                          } else {
                            const resigned = await retrySignPhoto(compareRight);
                            if (!resigned) {
                              markPhotoFailed(compareRight?.id);
                            }
                          }
                        }}
                      />

                    </button>

                  ) : (

                    <div className="
                      aspect-[3/4]
                      rounded-xl
                      bg-muted/30
                      border
                      border-border/40
                      flex
                      flex-col
                      items-center
                      justify-center
                      gap-2
                      p-3
                      text-center
                      text-xs
                      text-muted-foreground
                    ">
                      <Camera className="w-5 h-5 text-primary opacity-60" />
                      <span className="text-[11px] font-medium text-foreground">
                        {compareRight?.label || 'Check-in'}
                      </span>
                      {compareRight?.weight_lbs ? (
                        <span className="text-[10px] font-bold text-primary">
                          {compareRight.weight_lbs} {unit === 'metric' ? 'kg' : 'lbs'}
                        </span>
                      ) : null}
                    </div>

                  )}


                  <p className="
                    text-[10px]
                    text-muted-foreground
                    text-center
                    mt-2
                  ">
                    {
                      compareRight
                        ? formatPhotoDate(
                            compareRight
                          )
                        : '—'
                    }
                  </p>

                </div>

              </div>


              {/* Compare weight / body-fat data when available */}

              {compareLeft &&
                compareRight && (

                <div className="
                  grid
                  grid-cols-2
                  gap-2
                ">

                  <div className="
                    rounded-xl
                    border
                    border-border
                    bg-muted/30
                    p-3
                  ">

                    <p className="
                      text-[10px]
                      text-muted-foreground
                      uppercase
                      tracking-wider
                      mb-2
                    ">
                      Earlier
                    </p>


                    <div className="
                      space-y-1
                    ">

                      {compareLeft.weight_lbs ? (
                        <p className="text-xs font-semibold">
                          Weight: {
                            displayWeight(
                              compareLeft.weight_lbs,
                              unit
                            )
                          }
                        </p>
                      ) : (
                        <p className="
                          text-[10px]
                          text-muted-foreground
                        ">
                          Weight not logged
                        </p>
                      )}


                      {compareLeft.body_fat_estimate && (
                        <p className="
                          text-xs
                          font-semibold
                        ">
                          AI BF: {
                            compareLeft.body_fat_estimate
                          }
                        </p>
                      )}

                    </div>

                  </div>


                  <div className="
                    rounded-xl
                    border
                    border-border
                    bg-muted/30
                    p-3
                  ">

                    <p className="
                      text-[10px]
                      text-muted-foreground
                      uppercase
                      tracking-wider
                      mb-2
                    ">
                      Later
                    </p>


                    <div className="
                      space-y-1
                    ">

                      {compareRight.weight_lbs ? (
                        <p className="text-xs font-semibold">
                          Weight: {
                            displayWeight(
                              compareRight.weight_lbs,
                              unit
                            )
                          }
                        </p>
                      ) : (
                        <p className="
                          text-[10px]
                          text-muted-foreground
                        ">
                          Weight not logged
                        </p>
                      )}


                      {compareRight.body_fat_estimate && (
                        <p className="
                          text-xs
                          font-semibold
                        ">
                          AI BF: {
                            compareRight.body_fat_estimate
                          }
                        </p>
                      )}

                    </div>

                  </div>

                </div>

              )}

            </div>
          )}

        </Card>
      )}


      {/* =====================================================
          GRAPHS
          ===================================================== */}

      {canSeeGraph &&
        (
          bodyFatGraphData.length >=
            2 ||
          weightGraphData.length >=
            2
        ) && (

        <div className="
          space-y-4
          mb-6
        ">

          {bodyFatGraphData.length >=
            2 && (

            <Card className="p-4">

              <div className="
                flex
                items-center
                gap-2
                mb-1
              ">

                <TrendingDown className="
                  w-4
                  h-4
                  text-primary
                " />

                <p className="
                  font-heading
                  font-bold
                  text-sm
                ">
                  Body Fat Trend
                </p>

              </div>


              <p className="
                text-[10px]
                text-muted-foreground
                mb-3
              ">
                AI estimates only — useful for tracking direction over time.
              </p>


              <ResponsiveContainer
                width="100%"
                height={170}
              >

                <LineChart
                  data={
                    bodyFatGraphData
                  }
                >

                  <CartesianGrid
                    stroke="hsl(var(--border))"
                    strokeDasharray="3 3"
                  />


                  <XAxis
                    dataKey="date"
                    tick={{
                      fontSize:
                        10,

                      fill:
                        'hsl(var(--muted-foreground))',
                    }}
                    axisLine={false}
                    tickLine={false}
                  />


                  <YAxis
                    tick={{
                      fontSize:
                        10,

                      fill:
                        'hsl(var(--muted-foreground))',
                    }}
                    axisLine={false}
                    tickLine={false}
                  />


                  <Tooltip
                    contentStyle={{
                      background:
                        'hsl(var(--card))',

                      border:
                        '1px solid hsl(var(--border))',

                      borderRadius:
                        '8px',

                      fontSize:
                        12,
                    }}
                  />


                  <Line
                    type="monotone"
                    dataKey="bf"
                    stroke="hsl(var(--primary))"
                    strokeWidth={2}
                    dot={{
                      r: 3,
                    }}
                    activeDot={{
                      r: 5,
                    }}
                  />

                </LineChart>

              </ResponsiveContainer>

            </Card>
          )}


          {weightGraphData.length >=
            2 && (

            <Card className="p-4">

              <div className="
                flex
                items-center
                gap-2
                mb-1
              ">

                <Weight className="
                  w-4
                  h-4
                  text-accent
                " />

                <p className="
                  font-heading
                  font-bold
                  text-sm
                ">
                  Weight Trend
                </p>

              </div>


              <ResponsiveContainer
                width="100%"
                height={170}
              >

                <LineChart
                  data={
                    weightGraphData
                  }
                >

                  <CartesianGrid
                    stroke="hsl(var(--border))"
                    strokeDasharray="3 3"
                  />


                  <XAxis
                    dataKey="date"
                    tick={{
                      fontSize:
                        10,

                      fill:
                        'hsl(var(--muted-foreground))',
                    }}
                    axisLine={false}
                    tickLine={false}
                  />


                  <YAxis
                    tick={{
                      fontSize:
                        10,

                      fill:
                        'hsl(var(--muted-foreground))',
                    }}
                    axisLine={false}
                    tickLine={false}
                  />


                  <Tooltip
                    contentStyle={{
                      background:
                        'hsl(var(--card))',

                      border:
                        '1px solid hsl(var(--border))',

                      borderRadius:
                        '8px',

                      fontSize:
                        12,
                    }}
                  />


                  <Line
                    type="monotone"
                    dataKey="weight"
                    stroke="hsl(var(--accent))"
                    strokeWidth={2}
                    dot={{
                      r: 3,
                    }}
                    activeDot={{
                      r: 5,
                    }}
                  />

                </LineChart>

              </ResponsiveContainer>

            </Card>
          )}

        </div>
      )}


      {/* =====================================================
          EMPTY STATE
          ===================================================== */}

      {(isLoadingAuth || isLoadingPhotos) && recentPhotos.length === 0 ? (
        <div className="flex items-center justify-center py-16">
          <Loader2 className="w-7 h-7 animate-spin text-primary" />
        </div>
      ) : recentPhotos.length ===
        0 && (

        <div className="
          text-center
          py-16
          text-muted-foreground
        ">

          <Camera className="
            w-12
            h-12
            mx-auto
            mb-3
            opacity-30
          " />


          <p className="text-sm">
            No photos yet. Add your first one!
          </p>

        </div>
      )}


      {/* =====================================================
          RECENT-FIRST PHOTO HISTORY & TAG FILTER
          ===================================================== */}

      {recentPhotos.length > 0 && (
        <div className="space-y-3 mb-6 bg-card border border-border/70 rounded-2xl p-3.5 shadow-sm">
          {/* Search Input */}
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <Input
              type="text"
              placeholder="Search by label, tag, or date..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="pl-9 pr-8 h-9 text-xs bg-background"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground p-0.5"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Tag Filter Pills */}
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
            <button
              type="button"
              onClick={() => setActiveTagFilter('all')}
              className={cn(
                'text-xs px-3 py-1.5 rounded-full font-medium transition-all shrink-0 border',
                activeTagFilter === 'all'
                  ? 'bg-primary text-primary-foreground border-primary shadow-sm font-semibold'
                  : 'bg-muted/60 text-muted-foreground border-border hover:bg-muted hover:text-foreground'
              )}
            >
              All ({recentPhotos.length})
            </button>

            {allTags.map(({ tag, count }) => {
              const isSelected = activeTagFilter.toLowerCase() === tag.toLowerCase();
              return (
                <button
                  key={tag}
                  type="button"
                  onClick={() => setActiveTagFilter(isSelected ? 'all' : tag)}
                  className={cn(
                    'text-xs px-3 py-1.5 rounded-full font-medium transition-all shrink-0 border flex items-center gap-1.5',
                    isSelected
                      ? 'bg-primary text-primary-foreground border-primary shadow-sm font-semibold'
                      : 'bg-muted/60 text-muted-foreground border-border hover:bg-muted hover:text-foreground'
                  )}
                >
                  <span>#{tag}</span>
                  <span className="text-[10px] opacity-80 font-bold">({count})</span>
                </button>
              );
            })}
          </div>

          {/* Active filter summary */}
          {(activeTagFilter !== 'all' || searchQuery) && (
            <div className="flex items-center justify-between text-xs text-muted-foreground pt-1 border-t border-border/40">
              <span>
                Showing {filteredPhotos.length} of {recentPhotos.length} photos
                {activeTagFilter !== 'all' && (
                  <>
                    {' '}tagged <strong className="text-primary font-semibold">#{activeTagFilter}</strong>
                  </>
                )}
              </span>
              <button
                type="button"
                onClick={() => {
                  setActiveTagFilter('all');
                  setSearchQuery('');
                }}
                className="text-primary hover:underline font-medium text-[11px]"
              >
                Reset filters
              </button>
            </div>
          )}
        </div>
      )}

      {/* Filtered empty state */}
      {recentPhotos.length > 0 && filteredPhotos.length === 0 && (
        <div className="text-center py-12 text-muted-foreground border border-dashed border-border rounded-2xl bg-card/50 my-6">
          <Filter className="w-8 h-8 mx-auto mb-2 opacity-30" />
          <p className="text-sm font-medium">No progress photos match your filter</p>
          <p className="text-xs text-muted-foreground mt-1">
            Try a different tag or search keyword.
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-3 text-xs"
            onClick={() => {
              setActiveTagFilter('all');
              setSearchQuery('');
            }}
          >
            Clear Filters
          </Button>
        </div>
      )}

      <div className="
        space-y-6
      ">

        {photosWithAnalysis.length > 0 && (
          <div className="flex items-center justify-between px-1 py-0.5">
            <span className="text-xs text-muted-foreground font-medium">
              {photosWithAnalysis.length}{' '}
              {photosWithAnalysis.length === 1 ? 'photo analysis' : 'photo analyses'}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={toggleAllAnalyses}
              className="h-7 px-2.5 text-xs text-muted-foreground hover:text-foreground gap-1.5"
            >
              <Sparkles className="w-3.5 h-3.5 text-primary" />
              <span>{allAnalysesCollapsed ? 'Expand All Analyses' : 'Collapse All Analyses'}</span>
              {allAnalysesCollapsed ? (
                <ChevronDown className="w-3.5 h-3.5" />
              ) : (
                <ChevronUp className="w-3.5 h-3.5" />
              )}
            </Button>
          </div>
        )}

        {Object.entries(
          grouped
        )
          .sort(
            (
              [a],
              [b]
            ) =>
              String(b).localeCompare(
                String(a)
              )
          )
          .map(
            (
              [
                date,
                dayPhotos,
              ]
            ) => (

              <section
                key={
                  date
                }
              >

                <div className="
                  flex
                  items-center
                  justify-between
                  mb-3
                ">

                  <p className="
                    text-xs
                    font-bold
                    text-muted-foreground
                    uppercase
                    tracking-widest
                  ">
                    {
                      formatPhotoDateHeading(
                        date
                      )
                    }
                  </p>


                  <span className="
                    text-[10px]
                    text-muted-foreground
                  ">
                    {
                      dayPhotos.length
                    }{' '}

                    photo
                    {
                      dayPhotos.length ===
                      1
                        ? ''
                        : 's'
                    }
                  </span>

                </div>


                <div className="
                  space-y-4
                ">

                  {dayPhotos.map(
                    (
                      photo
                    ) => (

                      <Card
                        key={
                          photo.id
                        }
                        className="
                          overflow-hidden
                        "
                      >

                        {/* Photo */}

                        <button
                          type="button"
                          className="
                            block
                            w-full
                            bg-black
                            cursor-pointer
                            group
                            relative
                          "
                          onClick={async () => {
                            let url = getPhotoDisplayUrl(photo, cachedPhotoMap);
                            if (!url && photo?.id) {
                              url = await getPhotoData(photo.id);
                            }
                            if (
                              !url ||
                              (
                                !url.startsWith('http://') &&
                                !url.startsWith('https://') &&
                                !url.startsWith('data:') &&
                                !url.startsWith('blob:')
                              )
                            ) {
                              if (photo?.photo_url && !String(photo.photo_url).startsWith('idb://')) {
                                try {
                                  const resolved =
                                    await supabaseApi.storage.resolveMediaUrl(
                                      photo.photo_url,
                                      60
                                    );
                                  if (resolved) url = resolved;
                                } catch {
                                  // keep url
                                }
                              }
                            }
                            if (url) {
                              setLightboxUrl(url);
                              setLightboxPhoto(photo);
                            } else if (photo) {
                              setLightboxUrl(null);
                              setLightboxPhoto(photo);
                            }
                          }}
                        >

                          {getPhotoDisplayUrl(photo, cachedPhotoMap) && !failedPhotoIds.has(photo.id) ? (
                            <img
                              src={
                                getPhotoDisplayUrl(photo, cachedPhotoMap)
                              }
                              alt="Progress"
                              className="
                                w-full
                                object-contain
                                max-h-72
                                transition-transform
                                duration-200
                                group-hover:scale-[1.01]
                              "
                              onError={async (e) => {
                                const nextUrl = resolveFallbackPhotoUrl(e.currentTarget.src, photo, cachedPhotoMap);
                                if (nextUrl && nextUrl !== e.currentTarget.src) {
                                  e.currentTarget.src = nextUrl;
                                } else {
                                  const resigned = await retrySignPhoto(photo);
                                  if (!resigned) {
                                    markPhotoFailed(photo?.id);
                                  }
                                }
                              }}
                            />
                          ) : (
                            <div className="w-full h-64 bg-gradient-to-br from-card via-muted/20 to-card flex flex-col items-center justify-center gap-2.5 text-muted-foreground p-5 text-center select-none border-b border-border/40">
                              <div className="w-12 h-12 rounded-xl bg-primary/10 border border-primary/20 flex items-center justify-center text-primary">
                                <Camera className="w-6 h-6" />
                              </div>
                              <div>
                                <span className="text-xs font-semibold text-foreground block">
                                  {photo?.label || photo?.custom_label || 'Progress Check-in'}
                                </span>
                                <span className="text-[11px] text-muted-foreground mt-0.5 block">
                                  {formatPhotoDate(photo)}
                                </span>
                              </div>
                              {photo?.weight_lbs ? (
                                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-primary/15 text-primary border border-primary/20">
                                  {photo.weight_lbs} {unit === 'metric' ? 'kg' : 'lbs'}
                                </span>
                              ) : null}
                            </div>
                          )}

                        </button>


                        <div className="
                          p-4
                          space-y-3
                        ">

                          {/* Custom Label, Date Tag & Edit Button */}
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0 flex-1">
                              {photo.label || photo.custom_label ? (
                                <h3 className="font-bold text-sm text-foreground leading-tight truncate">
                                  {photo.label || photo.custom_label}
                                </h3>
                              ) : null}
                              <p className="text-[11px] text-muted-foreground flex items-center gap-1.5 mt-0.5">
                                <Calendar className="w-3 h-3 text-primary" />
                                <span>{formatPhotoDate(photo)}</span>
                              </p>
                            </div>

                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground gap-1.5 shrink-0"
                              onClick={() => setEditingPhoto(photo)}
                            >
                              <Tags className="w-3.5 h-3.5 text-primary" />
                              <span>Edit Tags</span>
                            </Button>
                          </div>

                          {/* Tag Badges */}
                          {Array.isArray(photo.tags) && photo.tags.length > 0 ? (
                            <div className="flex flex-wrap gap-1.5 pt-0.5">
                              {photo.tags.map((t) => (
                                <Badge
                                  key={t}
                                  variant="secondary"
                                  className="text-[11px] font-medium px-2 py-0.5 bg-primary/10 text-primary border-primary/20 hover:bg-primary/20 cursor-pointer transition-colors"
                                  onClick={() => setActiveTagFilter(t)}
                                >
                                  #{t}
                                </Badge>
                              ))}
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setEditingPhoto(photo)}
                              className="text-[11px] text-muted-foreground hover:text-primary flex items-center gap-1 transition-colors pt-0.5"
                            >
                              <Plus className="w-3 h-3" />
                              <span>Add label or tags</span>
                            </button>
                          )}

                          {/* Weight */}

                          {photo.weight_lbs ? (
                            <button
                              type="button"
                              onClick={() => setEditingPhoto(photo)}
                              title="Click to edit weight or photo details"
                              className="flex items-center gap-1.5 text-sm text-foreground hover:text-primary transition-colors cursor-pointer group text-left"
                            >
                              <Weight className="w-4 h-4 text-primary group-hover:scale-110 transition-transform" />
                              <span className="font-semibold">
                                {displayWeight(photo.weight_lbs, unit)}
                              </span>
                              <span className="text-[10px] text-muted-foreground group-hover:text-primary underline decoration-dotted ml-1">
                                edit
                              </span>
                            </button>
                          ) : (

                            <div className="
                              flex
                              gap-2
                            ">

                              <Input
                                type="number"
                                inputMode="decimal"
                                placeholder={`Log weight (${weightUnit(
                                  unit
                                )})`}
                                className="
                                  h-9
                                  text-sm
                                "
                                value={
                                  pendingWeight[
                                    photo.id
                                  ] ||
                                  ''
                                }
                                onChange={(
                                  event
                                ) =>
                                  setPendingWeight(
                                    (
                                      previous
                                    ) => ({
                                      ...previous,

                                      [photo.id]:
                                        event.target.value,
                                    })
                                  )
                                }
                              />


                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() =>
                                  handleLogWeight(
                                    photo
                                  )
                                }
                              >
                                Save
                              </Button>

                            </div>

                          )}


                          {/* AI analysis */}

                          {canAnalyze ? (

                            photo.ai_insights ? (
                              (() => {
                                const isCollapsed = Boolean(
                                  collapsedAnalyses[photo.id]
                                );

                                return (
                                  <div className="
                                    bg-primary/8
                                    rounded-xl
                                    p-3
                                    border
                                    border-primary/15
                                    transition-all
                                  ">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        toggleCollapseAnalysis(photo.id)
                                      }
                                      aria-expanded={!isCollapsed}
                                      title={
                                        isCollapsed
                                          ? 'Expand analysis'
                                          : 'Collapse analysis'
                                      }
                                      className="
                                        w-full
                                        flex
                                        items-center
                                        justify-between
                                        gap-2
                                        text-left
                                        cursor-pointer
                                        select-none
                                        group
                                      "
                                    >
                                      <div className="flex items-center gap-2 min-w-0">
                                        <Sparkles className="
                                          w-3.5
                                          h-3.5
                                          text-primary
                                          shrink-0
                                          group-hover:scale-110
                                          transition-transform
                                        " />

                                        <p className="
                                          text-xs
                                          font-bold
                                          text-primary
                                          uppercase
                                          tracking-wider
                                        ">
                                          Kael's Take
                                        </p>

                                        {photo.body_fat_estimate && (
                                          <span className="
                                            text-xs
                                            font-semibold
                                            text-muted-foreground
                                          ">
                                            ~{photo.body_fat_estimate} BF
                                          </span>
                                        )}
                                      </div>

                                      <div className="flex items-center gap-1.5 shrink-0 text-muted-foreground group-hover:text-primary transition-colors">
                                        <span className="text-[11px] font-medium">
                                          {isCollapsed ? 'Show' : 'Collapse'}
                                        </span>
                                        {isCollapsed ? (
                                          <ChevronDown className="w-3.5 h-3.5 transition-transform" />
                                        ) : (
                                          <ChevronUp className="w-3.5 h-3.5 transition-transform" />
                                        )}
                                      </div>
                                    </button>

                                    {!isCollapsed && (
                                      <div className="space-y-2 pt-2.5 mt-2 border-t border-primary/10">
                                        <p className="
                                          text-sm
                                          leading-relaxed
                                        ">
                                          {photo.ai_insights}
                                        </p>

                                        <p className="
                                          text-[10px]
                                          text-muted-foreground
                                          italic
                                        ">
                                          ⚠️ AI estimate only — not medically precise
                                        </p>
                                      </div>
                                    )}
                                  </div>
                                );
                              })()
                            ) : (

                              <div className="
                                space-y-2
                              ">

                                {analysisError[
                                  photo.id
                                ] && (

                                  <div className="
                                    flex
                                    items-start
                                    gap-2
                                    p-3
                                    rounded-xl
                                    border
                                    border-destructive/30
                                    bg-destructive/5
                                  ">

                                    <AlertCircle className="
                                      w-4
                                      h-4
                                      text-destructive
                                      shrink-0
                                      mt-0.5
                                    " />


                                    <p className="
                                      text-xs
                                      text-destructive
                                      leading-relaxed
                                    ">
                                      {
                                        analysisError[
                                          photo.id
                                        ]
                                      }
                                    </p>

                                  </div>

                                )}


                                {under18AiNoticePhotoId === photo.id && (
                                  <div className="flex items-start gap-2 p-3 rounded-xl border border-amber-500/30 bg-amber-500/10">
                                    <Lock className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
                                    <p className="text-xs text-muted-foreground leading-relaxed">
                                      AI Progress Photo Analysis is restricted to users 18 and older. Your manual progress photo storage and workout/macro tracking remain available.
                                    </p>
                                  </div>
                                )}

                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  className="
                                    w-full
                                    gap-2
                                  "
                                  disabled={
                                    analyzing ===
                                    photo.id
                                  }
                                  onClick={() =>
                                    handleRequestAnalyze(
                                      photo
                                    )
                                  }
                                >

                                  {analyzing ===
                                  photo.id ? (

                                    <>

                                      <Loader2 className="
                                        w-4
                                        h-4
                                        animate-spin
                                      " />

                                      Analyzing…

                                    </>

                                  ) : (

                                    <>

                                      <Scan className="
                                        w-4
                                        h-4
                                      " />

                                      {
                                        analysisError[
                                          photo.id
                                        ]
                                          ? 'Try Analysis Again'
                                          : "Get Kael's Analysis"
                                      }

                                    </>

                                  )}

                                </Button>

                              </div>

                            )

                          ) : (

                            <div className="
                              flex
                              items-center
                              gap-2
                              p-3
                              rounded-xl
                              bg-muted/50
                              border
                              border-border
                            ">

                              <Lock className="
                                w-4
                                h-4
                                text-muted-foreground
                                shrink-0
                              " />


                              <p className="
                                text-xs
                                text-muted-foreground
                              ">

                                AI body analysis is available on the{' '}

                                <span className="
                                  font-semibold
                                  text-primary
                                ">
                                  Performance
                                </span>{' '}

                                plan and above.

                              </p>

                            </div>

                          )}


                          {/* Delete */}

                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="
                              w-full
                              text-destructive
                              hover:text-destructive
                              gap-2
                            "
                            onClick={() =>
                              handleDelete(
                                photo
                              )
                            }
                            disabled={
                              deleteMutation.isPending
                            }
                          >

                            <Trash2 className="
                              w-4
                              h-4
                            " />

                            Delete

                          </Button>

                        </div>

                      </Card>

                    )
                  )}

                </div>

              </section>

            )
          )}

      </div>


      {/* =====================================================
          PROGRESS+ EXPLANATION
          ===================================================== */}

      {canCompare &&
        recentPhotos.length >=
          2 && (

        <div className="
          mt-6
          mb-4
          flex
          items-start
          gap-2
          rounded-xl
          border
          border-primary/15
          bg-primary/5
          p-3
        ">

          <Check className="
            w-4
            h-4
            text-primary
            shrink-0
            mt-0.5
          " />


          <p className="
            text-xs
            text-muted-foreground
            leading-relaxed
          ">

            Progress+ lets you compare two different dates side by side so you can
            clearly see how your physique has changed.

          </p>

        </div>
      )}

    </div>
  );
}
