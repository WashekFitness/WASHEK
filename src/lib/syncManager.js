import {
  supabaseApi,
  ensureValidUuid,
  hydrateEntityRecordsBatch,
  flushPendingEntitySync,
  getAuthenticatedServerHeaders,
  applyRecoveredServerSession,
  getDeletedProgressPhotoSet,
  invalidateCurrentUserCache,
} from '@/lib/supabaseApi';
import {
  setCachedProgramsList,
  setCachedActiveProgram,
  setCachedLogs,
  setCachedNutrition,
  setCachedSavedMeals,
} from '@/lib/cacheStore';
import { getLocalDateKey, getUserTimeZone } from '@/lib/dateUtils';
import { queryClientInstance } from '@/lib/query-client';
import { storePhotoRecord } from '@/lib/photoDb';
import { kaelStore } from '@/lib/kaelStore';

let inFlightHydratePromise = null;
let lastHydratedUserId = null;
let lastHydratedAt = 0;
let lastSyncDiagnostics = {
  missingTables: [],
  hydratedAt: null,
  counts: {},
};

const MIN_HYDRATE_INTERVAL_MS = 15_000;

export function getLastSyncDiagnostics() {
  return lastSyncDiagnostics;
}

export function resetSyncManagerState() {
  lastHydratedUserId = null;
  lastHydratedAt = 0;
  inFlightHydratePromise = null;
}

function sortByDateDesc(rows = [], dateField = 'created_at') {
  return [...rows].sort((a, b) => {
    const vA = String(a?.[dateField] || a?.updated_at || a?.created_at || a?.date || '');
    const vB = String(b?.[dateField] || b?.updated_at || b?.created_at || b?.date || '');
    return vB.localeCompare(vA);
  });
}

/**
 * Single-request full account cloud hydration + background pending sync flush.
 * Pulls programs, logs, nutrition, saved meals, progress photos (with batch-signed URLs),
 * Kael messages & chat metadata, weight history, movement baselines, and profile settings.
 */
export async function hydrateUserAccountData(user, { force = false, triggerFlush = true } = {}) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;

  let resolvedUser = user;
  if (!resolvedUser && typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem('washek_user');
      if (raw) resolvedUser = JSON.parse(raw);
    } catch {
      resolvedUser = null;
    }
  }

  const validUserId = ensureValidUuid(resolvedUser?.id);
  if (!validUserId) return null;

  if (
    !force &&
    lastHydratedUserId === validUserId &&
    Date.now() - lastHydratedAt < MIN_HYDRATE_INTERVAL_MS
  ) {
    return null;
  }

  if (inFlightHydratePromise) {
    return inFlightHydratePromise;
  }

  const run = (async () => {
    try {
      const token =
        typeof localStorage !== 'undefined' ? localStorage.getItem('washek_auth_token') || '' : '';
      if (!token || token.startsWith('vault_tok_') || token.startsWith('washek_sess_')) {
        return null;
      }

      // Start flushing any locally queued offline writes concurrently
      const flushPromise = triggerFlush ? flushPendingEntitySync().catch(() => {}) : Promise.resolve();

      const headers = await getAuthenticatedServerHeaders({}, token);
      const refreshTok =
        typeof localStorage !== 'undefined' ? localStorage.getItem('washek_refresh_token') || '' : '';

      const res = await fetch('/api/entity/hydrate', {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({
          ...(refreshTok ? { refreshToken: refreshTok } : {}),
        }),
      });

      const json = await res.json().catch(() => null);
      if (json?.recoveredSession?.access_token) {
        await applyRecoveredServerSession(json.recoveredSession).catch(() => {});
      }

      if (!res.ok || !json?.success || !json?.tables) {
        await flushPromise;
        return null;
      }

      const tables = json.tables;
      const authUserMeta = json.authUserMeta || null;
      const userKey = resolvedUser?.email || resolvedUser?.id || validUserId;
      const tz = getUserTimeZone(resolvedUser);
      const todayKey = getLocalDateKey(new Date(), tz);

      // 1. Hydrate every local entity table cache concurrently
      await Promise.all([
        hydrateEntityRecordsBatch('workout_programs', tables.workout_programs || [], validUserId),
        hydrateEntityRecordsBatch('workout_logs', tables.workout_logs || [], validUserId),
        hydrateEntityRecordsBatch('nutrition_entries', tables.nutrition_entries || [], validUserId),
        hydrateEntityRecordsBatch('saved_meals', tables.saved_meals || [], validUserId),
        hydrateEntityRecordsBatch('weight_history', tables.weight_history || [], validUserId),
        hydrateEntityRecordsBatch('movement_baselines', tables.movement_baselines || [], validUserId),
        hydrateEntityRecordsBatch('form_analyses', tables.form_analyses || [], validUserId),
        hydrateEntityRecordsBatch('kael_messages', tables.kael_messages || [], validUserId),
      ]);

      // 2. Sync Workout Programs into synchronous cacheStore & React Query
      const allPrograms = sortByDateDesc(tables.workout_programs || [], 'created_at');
      const activePrograms = allPrograms.filter((p) => !p?.status || p.status === 'active');
      const programsForDashboard = activePrograms.length > 0 ? activePrograms : allPrograms;
      if (programsForDashboard.length > 0) {
        setCachedProgramsList(programsForDashboard, userKey);
        if (programsForDashboard[0]) {
          setCachedActiveProgram(programsForDashboard[0], userKey);
          try {
            const rawLocalProg = localStorage.getItem('washek_active_program');
            const parsedLocalProg = rawLocalProg ? JSON.parse(rawLocalProg) : null;
            const localUpdated = parsedLocalProg?.updated_at
              ? new Date(parsedLocalProg.updated_at).getTime()
              : 0;
            const remoteUpdated = programsForDashboard[0]?.updated_at
              ? new Date(programsForDashboard[0].updated_at).getTime()
              : 0;
            if (!parsedLocalProg || !parsedLocalProg._pendingRemoteSync || remoteUpdated >= localUpdated) {
              localStorage.setItem('washek_active_program', JSON.stringify(programsForDashboard[0]));
            }
          } catch {
            // ignore cache write note
          }
        }
        queryClientInstance.setQueryData(['programs', userKey], programsForDashboard);
        queryClientInstance.setQueryData(['progress-programs', userKey], programsForDashboard.slice(0, 1));
        if (programsForDashboard[0]) {
          queryClientInstance.setQueryData(['active_program', userKey], programsForDashboard[0]);
        }
      }

      // 3. Sync Workout Logs
      const sortedLogs = sortByDateDesc(tables.workout_logs || [], 'date');
      if (sortedLogs.length > 0) {
        setCachedLogs(sortedLogs, userKey);
        queryClientInstance.setQueryData(['logs', userKey], sortedLogs.slice(0, 30));
        queryClientInstance.setQueryData(['progress-workout-logs', userKey], sortedLogs);
      }

      // 4. Sync Nutrition Entries (date-filtered for today + full history for Progress)
      const sortedNutrition = sortByDateDesc(tables.nutrition_entries || [], 'created_at');
      if (sortedNutrition.length > 0) {
        const todayEntries = sortedNutrition.filter((e) => {
          const entryDate =
            e?.date ||
            e?.created_date ||
            (typeof e?.created_at === 'string' ? e.created_at.slice(0, 10) : null);
          return entryDate === todayKey;
        });
        setCachedNutrition(todayEntries, userKey, todayKey);
        try {
          if (userKey) {
            localStorage.setItem(`washek_nutrition_${userKey}`, JSON.stringify(sortedNutrition));
          }
        } catch {
          // ignore
        }
        queryClientInstance.setQueryData(['nutrition', todayKey, userKey], todayEntries);
        queryClientInstance.setQueryData(['progress-nutrition', userKey], sortedNutrition);
      }

      // 5. Sync Saved Meals
      const remoteMeals = sortByDateDesc(tables.saved_meals || [], 'created_at');
      if (remoteMeals.length > 0) {
        setCachedSavedMeals(remoteMeals, userKey, false);
        queryClientInstance.setQueryData(['saved_meals', userKey], remoteMeals);
      }

      // 6. Sync Progress Photos + batch-sign all remote paths in 1 round-trip
      const deletedPhotoIds = getDeletedProgressPhotoSet();
      const rawPhotos = (tables.progress_photos || []).filter(
        (p) => p?.id && !deletedPhotoIds.has(String(p.id))
      );
      if (rawPhotos.length > 0) {
        const pathsToSign = Array.from(
          new Set(
            rawPhotos
              .map((p) => String(p.photo_url || '').trim())
              .filter(
                (url) =>
                  url &&
                  !url.startsWith('data:') &&
                  !url.startsWith('blob:') &&
                  !url.startsWith('idb://')
              )
          )
        );
        let signedByRaw = {};
        if (pathsToSign.length > 0) {
          const signedList = await supabaseApi.storage
            .createSignedUrls(pathsToSign, 3600)
            .catch(() => []);
          pathsToSign.forEach((rawPath, idx) => {
            if (signedList?.[idx]) {
              signedByRaw[rawPath] = signedList[idx];
            }
          });
        }
        const hydratedPhotos = sortByDateDesc(
          rawPhotos.map((p) => {
            const rawUrl = String(p.photo_url || '').trim();
            const signed = rawUrl && signedByRaw[rawUrl] ? signedByRaw[rawUrl] : p.resolved_photo_url;
            return {
              ...p,
              ...(signed ? { resolved_photo_url: signed } : {}),
            };
          }),
          'date'
        );
        await hydrateEntityRecordsBatch('progress_photos', hydratedPhotos, validUserId);
        await Promise.all(hydratedPhotos.map((p) => storePhotoRecord(p).catch(() => {})));
        queryClientInstance.setQueryData(
          ['progress-photos', userKey, resolvedUser?.id || validUserId],
          hydratedPhotos
        );
        queryClientInstance.setQueryData(['progress-photos', userKey], hydratedPhotos.slice(0, 20));
      }

      // 7. Sync Kael messages + chat titles/deletions immediately on startup/login
      await kaelStore
        .syncWithRemote(validUserId, {
          prefetchedMessages: tables.kael_messages || [],
          remoteMeta: authUserMeta?.washek_kael_meta || resolvedUser?.washek_kael_meta || null,
        })
        .catch(() => {});

      // 8. Refresh active queries cleanly for baselines / profile / active views
      queryClientInstance.invalidateQueries({ queryKey: ['baselines'], refetchType: 'active' });
      queryClientInstance.invalidateQueries({ queryKey: ['kael-usage'], refetchType: 'active' });

      // 9. Keep profile & metadata synced in washek_user if remote auth metadata/profile has updates
      if (authUserMeta || (Array.isArray(tables.profiles) && tables.profiles[0])) {
        invalidateCurrentUserCache();
        try {
          const rawStored = localStorage.getItem('washek_user');
          const parsedStored = rawStored ? JSON.parse(rawStored) : null;
          if (parsedStored && typeof parsedStored === 'object') {
            const remoteProfile = (Array.isArray(tables.profiles) && tables.profiles[0]) || {};
            const metaSettingsTs = authUserMeta?.settings_updated_at
              ? new Date(authUserMeta.settings_updated_at).getTime()
              : 0;
            const localSettingsTs = parsedStored?.settings_updated_at
              ? new Date(parsedStored.settings_updated_at).getTime()
              : 0;
            const mergedProfile = {
              ...parsedStored,
              ...remoteProfile,
              ...(authUserMeta?.washek_kael_meta
                ? { washek_kael_meta: authUserMeta.washek_kael_meta }
                : {}),
              ...(metaSettingsTs >= localSettingsTs && authUserMeta
                ? {
                    ...(authUserMeta.theme ? { theme: authUserMeta.theme } : {}),
                    ...(authUserMeta.country ? { country: authUserMeta.country } : {}),
                    ...(authUserMeta.language ? { language: authUserMeta.language } : {}),
                    ...(authUserMeta.unit ? { unit: authUserMeta.unit } : {}),
                    ...(authUserMeta.manual_rest_days
                      ? { manual_rest_days: authUserMeta.manual_rest_days }
                      : {}),
                    ...(authUserMeta.settings_updated_at
                      ? { settings_updated_at: authUserMeta.settings_updated_at }
                      : {}),
                  }
                : {}),
            };
            localStorage.setItem('washek_user', JSON.stringify(mergedProfile));
            window.dispatchEvent(
              new CustomEvent('washek-profile-updated', { detail: { profile: mergedProfile } })
            );
          }
        } catch {
          // ignore local profile merge note
        }
      }

      lastHydratedUserId = validUserId;
      lastHydratedAt = Date.now();
      lastSyncDiagnostics = {
        missingTables: Array.isArray(json.missingTables) ? json.missingTables : [],
        hydratedAt: new Date().toISOString(),
        counts: Object.fromEntries(
          Object.entries(tables).map(([k, v]) => [k, Array.isArray(v) ? v.length : 0])
        ),
      };

      await flushPromise;
      return lastSyncDiagnostics;
    } catch {
      return null;
    }
  })().finally(() => {
    if (inFlightHydratePromise === run) {
      inFlightHydratePromise = null;
    }
  });

  inFlightHydratePromise = run;
  return run;
}
