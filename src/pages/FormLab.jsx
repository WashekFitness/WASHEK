import {
  useState,
  useEffect,
  useRef,
} from 'react';

import {
  useNavigate,
  useSearchParams,
} from 'react-router-dom';

import {
  supabaseApi,
} from '@/lib/supabaseApi';

import {
  Button,
} from '@/components/ui/button';

import {
  Card,
} from '@/components/ui/card';

import {
  Crown,
  Eye,
  Sparkles,
  Video,
  Scissors,
  RotateCcw,
  Loader2,
  AlertCircle,
} from 'lucide-react';

import { useAuth } from '@/lib/AuthContext';
import {
  fetchServerEntitlement,
  resolveValidSupabaseSession,
  syncStripeSubscription,
} from '@/lib/stripeCheckout';
import VideoInput from '@/components/formlab/VideoInput';

import AnalysisResults from '@/components/formlab/AnalysisResults';
import PageHeader from '@/components/layout/PageHeader';
import {
  applySubscriptionUpgrade,
  canAccess,
  getPlanRank,
  hasPlan,
  isActiveSubscriptionStatus,
  isExplicitlyCanceled,
  normalizePlan,
  pickHighestEffectiveUser,
  resolveEffectivePlan,
} from '@/lib/subscription';

import {
  Input,
} from '@/components/ui/input';

import {
  FORM_EXERCISES,
  buildFormAnalysisPrompt,
  calibrateFormAnalysisResult,
  computeKinematicMetrics,
  isStaticHoldExercise,
  prioritizeKeyframeIndices,
} from '@/lib/formAnalysis';

const MAX_RAW_VIDEO_SECONDS = 60;
const MAX_RAW_VIDEO_BYTES = 100 * 1024 * 1024;
const MAX_ANALYSIS_WINDOW_SECONDS = 30;


/*
 * ============================================================
 * HELPERS
 * ============================================================
 */

/**
 * Parse ordinary-text JSON returned by a free OpenRouter model.
 *
 * Form Analysis intentionally does NOT use response_json_schema.
 * This keeps the multimodal request compatible with the free router.
 */
function parseAiJson(value) {
  if (value && typeof value === 'object') {
    if (value.result !== undefined) {
      if (typeof value.result === 'object') return value.result;
      if (typeof value.result === 'string') value = value.result;
    } else if (typeof value.content === 'string') {
      value = value.content;
    } else {
      return value;
    }
  }

  if (typeof value !== 'string') {
    return null;
  }

  let text = value.trim();

  text = text
    .replace(/^\uFEFF/, '')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    return JSON.parse(text);
  } catch {
    const firstBrace =
      text.indexOf('{');

    const lastBrace =
      text.lastIndexOf('}');

    if (
      firstBrace >= 0 &&
      lastBrace > firstBrace
    ) {
      try {
        return JSON.parse(
          text.slice(
            firstBrace,
            lastBrace + 1
          )
        );
      } catch {
        return null;
      }
    }
  }

  return null;
}


/**
 * Extract chronological JPEG frames from the selected video range.
 *
 * IMPORTANT:
 * The MP4 itself is never sent to OpenRouter.
 */
async function extractVideoFrames(
  file,
  startTime,
  endTime,
  category = 'dynamic'
) {
  if (!file) {
    throw new Error(
      'No video file is available for analysis.'
    );
  }

  const objectUrl =
    URL.createObjectURL(file);

  const video =
    document.createElement('video');

  video.src =
    objectUrl;

  video.preload =
    'auto';

  video.muted =
    true;

  video.playsInline =
    true;

  try {
    await new Promise(
      (
        resolve,
        reject
      ) => {
        let settled = false;
        let metaTimer = null;

        const cleanupMeta = () => {
          if (metaTimer !== null) {
            window.clearTimeout(metaTimer);
            metaTimer = null;
          }
          video.removeEventListener(
            'loadedmetadata',
            handleLoaded
          );
          video.removeEventListener(
            'error',
            handleError
          );
        };

        const done = () => {
          if (settled) {
            return;
          }
          settled = true;
          cleanupMeta();
          resolve();
        };

        const handleLoaded = () => {
          done();
        };

        const handleError = () => {
          if (settled) {
            return;
          }
          settled = true;
          cleanupMeta();
          reject(
            new Error(
              'Your browser could not read the video.'
            )
          );
        };

        if (video.readyState >= 1 && Number.isFinite(video.duration) && video.duration > 0) {
          done();
          return;
        }

        metaTimer = window.setTimeout(() => {
          if (settled) return;
          settled = true;
          cleanupMeta();
          reject(
            new Error(
              'Loading video metadata took too long. Please try a shorter or standard MP4/MOV clip.'
            )
          );
        }, 10000);

        video.addEventListener(
          'loadedmetadata',
          handleLoaded,
          {
            once: true,
          }
        );

        video.addEventListener(
          'error',
          handleError,
          {
            once: true,
          }
        );

        video.load();
      }
    );

    const duration =
      Number.isFinite(
        video.duration
      )
        ? video.duration
        : 0;

    if (
      duration <= 0
    ) {
      throw new Error(
        'The video duration could not be determined.'
      );
    }

    const safeStart =
      Math.max(
        0,
        Math.min(
          Number(
            startTime
          ) || 0,
          duration
        )
      );

    const rawEnd =
      Math.max(
        safeStart + 0.1,
        Math.min(
          Number(
            endTime
          ) || duration,
          duration
        )
      );

    const safeEnd =
      Math.min(
        rawEnd,
        safeStart + MAX_ANALYSIS_WINDOW_SECONDS
      );

    const windowDuration =
      Math.max(
        0.1,
        safeEnd - safeStart
      );

    /*
     * Balanced temporal candidate pass (~2 fps, clamped 16-28 samples)
     * captures turnarounds, peaks, and full-set progression without long seek stalls.
     */
    const candidateCount = Math.max(
      16,
      Math.min(28, Math.round(windowDuration * 2.0))
    );

    const candidateTimestamps = [];
    for (let i = 0; i < candidateCount; i += 1) {
      const ratio =
        candidateCount === 1
          ? 0
          : i / (candidateCount - 1);

      candidateTimestamps.push(
        safeStart + windowDuration * ratio
      );
    }

    const sourceWidth =
      video.videoWidth ||
      1280;

    const sourceHeight =
      video.videoHeight ||
      720;

    const maxDimension = 448;
    let targetWidth = sourceWidth;
    let targetHeight = sourceHeight;

    if (targetWidth > maxDimension || targetHeight > maxDimension) {
      if (targetWidth > targetHeight) {
        targetHeight = Math.round((targetHeight * maxDimension) / targetWidth);
        targetWidth = maxDimension;
      } else {
        targetWidth = Math.round((targetWidth * maxDimension) / targetHeight);
        targetHeight = maxDimension;
      }
    }

    // Motion canvas for central vs peripheral pixel deltas, luminance & trajectory tracking
    const motionCanvas = document.createElement('canvas');
    motionCanvas.width = 48;
    motionCanvas.height = 48;
    const motionCtx = motionCanvas.getContext('2d', { willReadFrequently: true });
    let prevImageData = null;

    const candidateSamples = [];
    const extractionDeadline = Date.now() + 14000;
    let consecutiveSeekTimeouts = 0;

    for (let i = 0; i < candidateTimestamps.length; i += 1) {
      if (i >= 6 && (Date.now() > extractionDeadline || consecutiveSeekTimeouts >= 3)) {
        break;
      }

      const timestamp = candidateTimestamps[i];
      const seekTimedOut = await seekVideo(video, timestamp);
      consecutiveSeekTimeouts = seekTimedOut ? consecutiveSeekTimeouts + 1 : 0;

      // Fast capture of decoded video frame without JPEG compression
      let frameSource = null;
      if (typeof window.createImageBitmap === 'function') {
        try {
          frameSource = await window.createImageBitmap(video, {
            resizeWidth: targetWidth,
            resizeHeight: targetHeight,
            resizeQuality: 'medium',
          });
        } catch {
          frameSource = null;
        }
      }

      if (!frameSource) {
        const offCanvas = document.createElement('canvas');
        offCanvas.width = targetWidth;
        offCanvas.height = targetHeight;
        const offCtx = offCanvas.getContext('2d');
        if (offCtx) {
          offCtx.drawImage(video, 0, 0, targetWidth, targetHeight);
          frameSource = offCanvas;
        }
      }

      let motionEnergy = 0;
      let centerEnergy = 0;
      let borderEnergy = 0;
      let verticalCentroid = 0.5;
      let luminanceMean = 0.5;

      if (motionCtx) {
        motionCtx.drawImage(video, 0, 0, 48, 48);
        const currData = motionCtx.getImageData(0, 0, 48, 48).data;
        let lumaSum = 0;
        for (let p = 0; p < currData.length; p += 4) {
          lumaSum += (currData[p] + currData[p + 1] + currData[p + 2]) / (3 * 255);
        }
        luminanceMean = lumaSum / (48 * 48);

        if (prevImageData) {
          let diffSum = 0;
          let centerSum = 0;
          let centerCount = 0;
          let borderSum = 0;
          let borderCount = 0;
          let weightedY = 0;
          let totalWeight = 0;
          for (let p = 0; p < currData.length; p += 4) {
            const pxIndex = p / 4;
            const px = pxIndex % 48;
            const py = Math.floor(pxIndex / 48);
            const inCenter = px >= 9 && px <= 38 && py >= 6 && py <= 41;

            const dR = Math.abs(currData[p] - prevImageData[p]);
            const dG = Math.abs(currData[p + 1] - prevImageData[p + 1]);
            const dB = Math.abs(currData[p + 2] - prevImageData[p + 2]);
            const pixelDiff = (dR + dG + dB) / 3;

            diffSum += pixelDiff;
            if (inCenter) {
              centerSum += pixelDiff;
              centerCount++;
              // Weight vertical centroid toward central region so background bystanders bias less
              const pixelY = py / 48;
              weightedY += pixelDiff * pixelY;
              totalWeight += pixelDiff;
            } else {
              borderSum += pixelDiff;
              borderCount++;
            }
          }
          motionEnergy = diffSum / (48 * 48 * 255);
          centerEnergy = centerCount > 0 ? centerSum / (centerCount * 255) : motionEnergy;
          borderEnergy = borderCount > 0 ? borderSum / (borderCount * 255) : motionEnergy;
          verticalCentroid = totalWeight > 0 ? weightedY / totalWeight : 0.5;
        }
        prevImageData = currData;
      }

      candidateSamples.push({
        index: i,
        timestamp,
        motionEnergy,
        centerEnergy,
        borderEnergy,
        verticalCentroid,
        luminanceMean,
        frameSource,
      });
    }

    // Kinematic metrics based on complete candidate sampling
    const kinematics = computeKinematicMetrics(
      candidateSamples,
      category,
      windowDuration
    );

    /*
     * INTELLIGENT KEYFRAME SELECTION:
     * Preserve start/end boundaries, movement peaks/turnarounds, and regular temporal coverage
     * across early, middle, and late set execution (up to 14 dynamic / 12 hold keyframes).
     */
    const prioritizedKeyframes = prioritizeKeyframeIndices(
      candidateSamples,
      category,
      windowDuration,
      category === 'hold' ? 12 : 14
    );

    // Selected sample index set for quick lookup
    const selectedIndices = new Set(prioritizedKeyframes.map((k) => k.sampleIndex));

    // Cleanup unused bitmaps immediately to minimize memory usage
    for (let i = 0; i < candidateSamples.length; i += 1) {
      if (!selectedIndices.has(i)) {
        const src = candidateSamples[i].frameSource;
        if (src && typeof src.close === 'function') {
          src.close();
        }
      }
    }

    // Target canvas for encoding prioritized keyframes
    const canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx = canvas.getContext('2d');

    if (!ctx) {
      throw new Error('Your browser could not prepare the video frames.');
    }

    const frames = [];
    const totalKeyframes = prioritizedKeyframes.length;

    for (let k = 0; k < totalKeyframes; k += 1) {
      const keyInfo = prioritizedKeyframes[k];
      const sample = candidateSamples[keyInfo.sampleIndex];
      const { timestamp, frameSource } = sample;
      const phase = keyInfo.phase || 'Movement Phase';

      if (frameSource) {
        ctx.drawImage(frameSource, 0, 0, canvas.width, canvas.height);
        if (typeof frameSource.close === 'function') {
          frameSource.close();
        }
      }

      // Draw crisp timestamp & neutral motion-phase badge directly on the frame image
      const labelText = `Keyframe ${k + 1}/${totalKeyframes} · ${timestamp.toFixed(2)}s · ${phase}`;
      ctx.save();
      ctx.font = 'bold 12px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
      const textMetrics = ctx.measureText(labelText);
      const bgWidth = Math.min(canvas.width - 16, textMetrics.width + 16);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.82)';
      ctx.fillRect(8, 8, bgWidth, 22);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(labelText, 14, 23);
      ctx.restore();

      // Encode JPEG ONLY for prioritized keyframes
      const dataUrl = canvas.toDataURL('image/jpeg', 0.68);

      frames.push({
        index: k + 1,
        timestamp,
        phase,
        dataUrl,
      });
    }

    return {
      frames,
      duration,
      start: safeStart,
      end: safeEnd,
      kinematics,
    };
  } finally {
    try {
      video.removeAttribute('src');
      video.load();
    } catch {
      // ignore decoder cleanup errors
    }
    URL.revokeObjectURL(
      objectUrl
    );
  }
}


/**
 * Seek with a bounded timeout so a broken/corrupt/VFR video cannot leave
 * the Form Analysis screen loading forever. Returns true if timed out.
 */
function seekVideo(
  video,
  time
) {
  return new Promise(
    (resolve) => {
      if (!video || !Number.isFinite(time)) {
        resolve(false);
        return;
      }

      // If already at or within 0.04s of requested time, avoid redundant seek that might not trigger 'seeked'
      if (Math.abs(video.currentTime - time) < 0.04) {
        resolve(false);
        return;
      }

      let settled = false;

      const timeout = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        console.warn(`[FormLab] Video seek to ${time.toFixed(1)}s timed out; proceeding with current frame.`);
        resolve(true);
      }, 900);

      const cleanup = () => {
        window.clearTimeout(timeout);
        video.removeEventListener('seeked', handleSeeked);
        video.removeEventListener('error', handleError);
      };

      const handleSeeked = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(false);
      };

      const handleError = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(false);
      };

      video.addEventListener('seeked', handleSeeked, { once: true });
      video.addEventListener('error', handleError, { once: true });

      try {
        video.currentTime = time;
      } catch {
        settled = true;
        cleanup();
        resolve(false);
      }
    }
  );
}


/**
 * Make sure the model's result matches the shape expected by AnalysisResults,
 * applying weighted 1-100 scoring, strict cycle-based rep verification, and
 * confirmed hold-time validation without artificial floors or ceilings.
 */
function normalizeResult(
  value,
  fallbackStart,
  fallbackEnd,
  kinematics = null,
  category = 'dynamic',
  exercise = ''
) {
  return calibrateFormAnalysisResult(value, {
    fallbackStart,
    fallbackEnd,
    kinematics,
    category,
    exercise,
  });
}


/**
 * Build multimodal prompt with chronological frame timeline and auxiliary telemetry.
 */
function buildFrameAnalysisPrompt(
  exercise,
  category,
  user,
  start,
  end,
  frameTimeline,
  kinematics = null
) {
  const kinematicSummary = kinematics?.summary
    ? `AUXILIARY PIXEL-MOTION SUMMARY:\n- ${kinematics.summary}\n- Pixel-motion candidate cycles: ${kinematics.detectedReps ?? 'N/A'} (${kinematics.repConfidence || 'n/a'} confidence${kinematics.partialCycles ? `, ${kinematics.partialCycles} incomplete excursion` : ''})\n- Pixel-motion stable hold window: ${kinematics.detectedHoldSeconds != null ? kinematics.detectedHoldSeconds + 's' : 'N/A'}${kinematics.holdConfidence ? ` (${kinematics.holdConfidence} confidence)` : ''}`
    : '';

  const basePrompt =
    buildFormAnalysisPrompt(
      exercise,
      category,
      user,
      start,
      end,
      kinematicSummary
    );

  return `
${basePrompt}

CHRONOLOGICAL KEYFRAME TIMELINE (${start.toFixed(2)}s to ${end.toFixed(2)}s):

${frameTimeline}

FINAL EXECUTION & ACCURACY RULES:
1. FULL-VIDEO & REP-BY-REP EVALUATION: Inspect ALL supplied frames from start to finish. Evaluate every identifiable repetition individually (early, middle, and late reps) or early/mid/late hold quality, accounting for fatigue breakdown or inconsistency without judging from one favorable frame.
2. STRICT REPETITION CYCLE DETECTION: For dynamic movements, count ONLY legitimate repetitions whose full movement cycle (start -> turnaround -> completion endpoint) is confirmed in the frames. Exclude partial/incomplete reps, movement reversals that do not complete the cycle, setup shifts, shaking, duplicates, and background/bystander motion. Set "rep_count" to 0 if no completed rep can be confirmed.
3. HOLD QUALITY VS DURATION: For static holds, measure ONLY confirmed time actively maintaining valid position alignment within [${start.toFixed(2)}s, ${end.toFixed(2)}s]. Never award form points merely for holding a bad position for a long time; judge alignment, stability, and control independently of duration.
4. ZERO-SUGARCOATING 1–100 SCORING: Your priority is accuracy, not encouragement. Never award free points for effort, heavy weight, or completed reps with poor mechanics. Score across the entire 1–100 scale with zero minimum floor and zero artificial ceiling (1 and 100 are both reachable): Good = 80–84, Very Good = 85–89, Excellent = 90–94, Exceptional = 95–97, Virtually Flawless = 98–100. Never pad poor/average reviews with fake praise.
5. UNCERTAINTY HONESTY: Never fabricate counts, hold times, or unobservable errors when camera angle or frame visibility is insufficient.

OUTPUT RULE:
Return ONLY valid JSON matching the requested structure. Do not use markdown or backticks.
`;
}


/*
 * ============================================================
 * COMPONENT
 * ============================================================
 */

export default function FormLab() {
  const navigate =
    useNavigate();

  const { user: authUser } = useAuth() || {};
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

  const effectiveUser = pickHighestEffectiveUser(authUser, user);

  /*
   * Keep the actual File object.
   * We need it later to extract browser-side frames.
   */
  const [
    videoFile,
    setVideoFile,
  ] =
    useState(null);

  const [
    exercise,
    setExercise,
  ] =
    useState('');

  const [
    videoUrl,
    setVideoUrl,
  ] =
    useState(null);

  const [
    videoPath,
    setVideoPath,
  ] =
    useState(null);

  const [
    uploading,
    setUploading,
  ] =
    useState(false);

  const [
    analyzing,
    setAnalyzing,
  ] =
    useState(false);

  const [
    analysisStatus,
    setAnalysisStatus,
  ] =
    useState('');

  const [
    errorMessage,
    setErrorMessage,
  ] =
    useState('');

  const [
    result,
    setResult,
  ] =
    useState(null);

  const [
    videoDuration,
    setVideoDuration,
  ] =
    useState(0);

  const [
    trimStart,
    setTrimStart,
  ] =
    useState(0);

  const [
    trimEnd,
    setTrimEnd,
  ] =
    useState(0);

  const [
    autoDetected,
    setAutoDetected,
  ] =
    useState(false);

  const videoRef =
    useRef(null);

  const containerRef =
    useRef(null);

  const videoUrlRef = useRef(null);
  const videoPathRef = useRef(null);
  const hasResultRef = useRef(false);
  const cleanupSentRef = useRef(false);

  const [
    searchParams,
    setSearchParams,
  ] =
    useSearchParams();

  const step =
    searchParams.get(
      'step'
    ) ||
    'select';

  useEffect(() => {
    videoUrlRef.current = videoUrl;
  }, [videoUrl]);

  useEffect(() => {
    videoPathRef.current = videoPath;
  }, [videoPath]);

  useEffect(() => {
    hasResultRef.current = Boolean(result);
    if (result) {
      cleanupSentRef.current = false;
    }
  }, [result]);

  useEffect(() => {
    // Sweep any orphaned Form Analysis files/rows from a previous interrupted session
    supabaseApi.storage.cleanupEphemeral?.('form_analysis')?.catch?.(() => false);

    const handleLeave = () => {
      const currentPath = videoPathRef.current;
      const hasRemotePath =
        Boolean(currentPath) && !String(currentPath).startsWith('local/');
      if ((hasResultRef.current || hasRemotePath) && !cleanupSentRef.current) {
        cleanupSentRef.current = true;
        supabaseApi.storage
          .cleanupEphemeral?.('form_analysis', {
            paths: hasRemotePath ? [currentPath] : [],
            keepalive: true,
          })
          ?.catch?.(() => false);
      }
    };

    window.addEventListener('pagehide', handleLeave);
    return () => {
      window.removeEventListener('pagehide', handleLeave);
      const url = videoUrlRef.current;
      if (url && String(url).startsWith('blob:')) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // ignore
        }
      }
      handleLeave();
    };
  }, []);

  /*
   * Ensure page is scrolled to top and fully visible whenever
   * step transitions (e.g. video upload, trimming, results).
   */
  useEffect(() => {
    if (containerRef.current) {
      let parent = containerRef.current.parentElement;
      while (parent) {
        if (
          parent.scrollHeight > parent.clientHeight &&
          (getComputedStyle(parent).overflowY === 'auto' ||
            getComputedStyle(parent).overflowY === 'scroll')
        ) {
          parent.scrollTo({ top: 0, behavior: 'smooth' });
          break;
        }
        parent = parent.parentElement;
      }
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [step, Boolean(result)]);


  /*
   * ==========================================================
   * USER
   * ==========================================================
   */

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
          async currentUser => {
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
                if (uExplicitlyCanceled && !canAccess(prev, 'form_analysis')) {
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
            if (targetUser && !canAccess(targetUser, 'form_analysis') && (targetUser.id || targetUser.email)) {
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
          error => {
            console.error(
              '[FormLab] Failed to load user:',
              error
            );

            if (
              mounted && !effectiveUser
            ) {
              setErrorMessage(
                error?.message ||
                  'Unable to load your account.'
              );
            }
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

  const plan = resolveEffectivePlan(effectiveUser);

  const isElite = hasPlan(effectiveUser || plan, 'elite');

  const selectedEx =
    FORM_EXERCISES.find(
      e =>
        e.name.toLowerCase() ===
        exercise.trim().toLowerCase()
    );

  const exCategory =
    selectedEx?.category ||
    (isStaticHoldExercise(exercise) ? 'hold' : 'dynamic');


  /*
   * ==========================================================
   * LOADING
   * ==========================================================
   */

  if (!effectiveUser) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="w-8 h-8 border-4 border-muted border-t-primary rounded-full animate-spin" />
      </div>
    );
  }


  /*
   * ==========================================================
   * ELITE LOCK
   * ==========================================================
   */

  if (!isElite) {
    return (
      <div className="px-5 pb-4 pt-2 sm:pt-4">
        <PageHeader
          title="Form Analysis"
          subtitle="AI form analysis · Elite feature"
        />
        <div className="pt-8 pb-24 flex flex-col items-center justify-center min-h-[60vh] text-center">
          <div className="w-20 h-20 rounded-3xl bg-chart-4/15 flex items-center justify-center mb-5 border border-chart-4/20">
            <Crown className="w-10 h-10 text-chart-4" />
          </div>

          <h1 className="font-heading text-2xl font-bold mb-2">
            Form Analysis is Elite-only
          </h1>

          <p className="text-muted-foreground text-sm max-w-xs mb-6">
            AI-powered form analysis with frame-level
            analysis. Record any calisthenics or weightlifting movement
            and get a score, rep/hold assessment,
            and corrective drills.
          </p>

          <Button
            type="button"
            onClick={() =>
              navigate('/profile')
            }
            className="h-12 px-8 font-heading font-semibold"
          >
            <Crown className="w-4 h-4 mr-2" />
            Upgrade to Elite
          </Button>
        </div>
      </div>
    );
  }


  /*
   * ==========================================================
   * VIDEO SELECTED
   * ==========================================================
   */

  const handleVideoSelected =
    async (
      file
    ) => {
      if (!file) {
        return;
      }

      setUploading(
        true
      );

      setErrorMessage(
        ''
      );

      setResult(
        null
      );

      setVideoFile(
        file
      );

      setAutoDetected(
        false
      );

      try {
        if (
          !file.type.startsWith(
            'video/'
          )
        ) {
          throw new Error(
            'Please select a video file.'
          );
        }

        if (file.size > MAX_RAW_VIDEO_BYTES) {
          throw new Error(
            'Video file is too large (100 MB max). Please upload a shorter clip.'
          );
        }

        if (videoUrl && videoUrl.startsWith('blob:')) {
          try {
            URL.revokeObjectURL(videoUrl);
          } catch {
            // ignore
          }
        }

        // Instant local preview object URL (keep Form Lab clips strictly session-local, not uploaded to Supabase)
        const localBlobUrl = URL.createObjectURL(file);
        setVideoUrl(localBlobUrl);
        setVideoPath(`local/${file.name}`);

        const nextParams =
          new URLSearchParams(
            searchParams
          );

        nextParams.set(
          'step',
          'preview'
        );

        setSearchParams(
          nextParams
        );
      } catch (
        error
      ) {
        console.error(
          '[FormLab] Video selection note:',
          error
        );

        setErrorMessage(
          error?.message ||
            'Unable to load the selected video.'
        );

        setVideoFile(
          null
        );

        setVideoUrl(
          null
        );

        setVideoPath(
          null
        );
      } finally {
        setUploading(
          false
        );
      }
    };


  /*
   * ==========================================================
   * VIDEO METADATA
   * ==========================================================
   */

  const handleMetadata =
    () => {
      const duration =
        videoRef.current
          ?.duration ||
        0;

      if (
        !Number.isFinite(
          duration
        ) ||
        duration <= 0
      ) {
        return;
      }

      if (duration > MAX_RAW_VIDEO_SECONDS + 0.5) {
        if (videoUrl && videoUrl.startsWith('blob:')) {
          try {
            URL.revokeObjectURL(videoUrl);
          } catch {
            // ignore
          }
        }
        setVideoFile(null);
        setVideoUrl(null);
        setVideoPath(null);
        setVideoDuration(0);
        setTrimStart(0);
        setTrimEnd(0);
        setErrorMessage(
          `Videos are capped at ${MAX_RAW_VIDEO_SECONDS} seconds (this clip is ${Math.round(duration)}s). Please trim or record a shorter clip.`
        );
        setSearchParams({});
        return;
      }

      setVideoDuration(
        duration
      );

      setTrimStart(
        0
      );

      setTrimEnd(
        Math.min(duration, MAX_ANALYSIS_WINDOW_SECONDS)
      );
    };


  /*
   * ==========================================================
   * TRIM
   * ==========================================================
   */

  const handleTrimStart =
    (
      val
    ) => {
      const requested =
        Math.max(
          0,
          Math.min(
            Number(
              val
            ) || 0,
            Math.max(0, videoDuration - 0.1)
          )
        );

      const nextEnd =
        requested >= trimEnd - 0.1
          ? Math.min(videoDuration, requested + 0.1)
          : trimEnd - requested > MAX_ANALYSIS_WINDOW_SECONDS
            ? Math.min(videoDuration, requested + MAX_ANALYSIS_WINDOW_SECONDS)
            : trimEnd;

      const nextStart =
        Math.min(
          requested,
          Math.max(0, nextEnd - 0.1)
        );

      setTrimStart(
        nextStart
      );

      if (nextEnd !== trimEnd) {
        setTrimEnd(nextEnd);
      }

      if (
        videoRef.current
      ) {
        videoRef.current.currentTime =
          nextStart;
      }
    };


  const handleTrimEnd =
    (
      val
    ) => {
      const requested =
        Math.max(
          0.1,
          Math.min(
            videoDuration,
            Number(
              val
            ) || 0
          )
        );

      const nextStart =
        requested <= trimStart + 0.1
          ? Math.max(0, requested - 0.1)
          : requested - trimStart > MAX_ANALYSIS_WINDOW_SECONDS
            ? Math.max(0, requested - MAX_ANALYSIS_WINDOW_SECONDS)
            : trimStart;

      const nextEnd =
        Math.max(
          requested,
          Math.min(videoDuration, nextStart + 0.1)
        );

      if (nextStart !== trimStart) {
        setTrimStart(nextStart);
      }

      setTrimEnd(
        nextEnd
      );

      if (
        videoRef.current
      ) {
        videoRef.current.currentTime =
          nextEnd;
      }
    };


  /*
   * ==========================================================
   * ANALYZE
   * ==========================================================
   */

  const handleAnalyze =
    async () => {
      if (
        !videoFile ||
        !videoUrl ||
        !exercise ||
        analyzing
      ) {
        return;
      }

      setAnalyzing(
        true
      );

      setResult(
        null
      );

      setErrorMessage(
        ''
      );

      try {
        const effectiveEnd = trimEnd || Math.min(videoDuration, MAX_ANALYSIS_WINDOW_SECONDS);
        if (effectiveEnd - trimStart > MAX_ANALYSIS_WINDOW_SECONDS + 0.15) {
          throw new Error(
            `Please trim your analysis window to ${MAX_ANALYSIS_WINDOW_SECONDS} seconds or less for accurate frame evaluation.`
          );
        }

        /*
         * ------------------------------------------------------
         * STEP 1 — EXTRACT FRAMES
         * ------------------------------------------------------
         */

        setAnalysisStatus(
          'Preparing movement frames…'
        );

        const {
          frames,
          start,
          end,
          kinematics,
        } =
          await extractVideoFrames(
            videoFile,
            trimStart,
            trimEnd ||
              videoDuration,
            exCategory
          );


        /*
         * ------------------------------------------------------
         * STEP 2 — PREPARE FRAME IMAGES
         * ------------------------------------------------------
         */

        setAnalysisStatus(
          'Extracting prioritized movement keyframes…'
        );

        const uploadedFrames =
          frames.map(frame => ({
            index:
              frame.index,

            timestamp:
              frame.timestamp,

            phase:
              frame.phase || 'Movement Phase',

            url:
              frame.dataUrl ||
              '',
          }));

        /*
         * ------------------------------------------------------
         * STEP 3 — TIMELINE
         * ------------------------------------------------------
         */

        const frameTimeline =
          uploadedFrames
            .map(
              frame =>
                `Keyframe ${frame.index}: ${frame.timestamp.toFixed(
                  2
                )}s · [Phase: ${frame.phase}]`
            )
            .join(
              '\n'
            );

        /*
         * ------------------------------------------------------
         * STEP 4 — PROMPT
         * ------------------------------------------------------
         */

        setAnalysisStatus(
          'Kael is analyzing your movement…'
        );

        const prompt =
          buildFrameAnalysisPrompt(
            exercise,
            exCategory,
            effectiveUser || user,
            start,
            end,
            frameTimeline,
            kinematics
          );


        /*
         * ------------------------------------------------------
         * STEP 5 — IMPORTANT:
         * NO response_json_schema
         *
         * This is what avoids the free-router 404.
         * ------------------------------------------------------
         */

        let rawResult =
          await supabaseApi.ai.invoke(
            {
              prompt,

              file_urls:
                uploadedFrames.map(
                  frame =>
                    frame.url
                ),

              type:
                'form_analysis',

              plan: plan || 'free',

              email: effectiveUser?.email || null,

              user_id: effectiveUser?.id || null,
            }
          );

        if (
          rawResult?.__ai_error &&
          (rawResult.code === 'SUBSCRIPTION_REQUIRED' ||
            rawResult.code === 'FEATURE_REQUIRES_PLAN' ||
            /requires the (performance|elite) plan/i.test(String(rawResult.message || ''))) &&
          isElite
        ) {
          let verifiedPlan = null;
          let verifiedStatus = 'active';
          let verifiedTs = Date.now();

          const ent = await fetchServerEntitlement({
            userId: effectiveUser?.id,
            email: effectiveUser?.email,
          }).catch(() => null);

          if (ent?.active && canAccess(ent.plan, 'form_analysis')) {
            verifiedPlan = ent.plan;
            verifiedStatus = ent.status || 'active';
            verifiedTs = ent.timestamp || Date.now();
          } else {
            const synced = await syncStripeSubscription({ planKey: 'elite' }).catch(() => null);
            if (synced?.verified && canAccess(synced.plan, 'form_analysis')) {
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
            await resolveValidSupabaseSession(true).catch(() => null);
            rawResult = await supabaseApi.ai.invoke({
              prompt,
              file_urls: uploadedFrames.map(frame => frame.url),
              type: 'form_analysis',
              plan: verifiedPlan,
              email: effectiveUser?.email || null,
              user_id: effectiveUser?.id || null,
            });
          }
        }

        if (rawResult?.__ai_error) {
          throw new Error(
            rawResult.message ||
              'Form analysis could not be completed right now.'
          );
        }


        /*
         * ------------------------------------------------------
         * STEP 6 — PARSE
         * ------------------------------------------------------
         */

        const parsed =
          parseAiJson(
            rawResult
          );

        if (
          !parsed
        ) {
          throw new Error(
            'Kael returned an unreadable form analysis. Please try again with a clearer video.'
          );
        }


        /*
         * ------------------------------------------------------
         * STEP 7 — NORMALIZE
         * ------------------------------------------------------
         */

        const cleaned =
          normalizeResult(
            parsed,
            start,
            end,
            kinematics,
            exCategory,
            exercise
          );

        setResult(
          cleaned
        );


        /*
         * ------------------------------------------------------
         * RESULTS PAGE
         * ------------------------------------------------------
         */

        const nextParams =
          new URLSearchParams(
            searchParams
          );

        nextParams.set(
          'step',
          'results'
        );

        setSearchParams(
          nextParams
        );


        /*
         * ------------------------------------------------------
         * AUTO RANGE
         * ------------------------------------------------------
         */

        if (
          Number.isFinite(
            cleaned.active_range_start
          ) &&
          Number.isFinite(
            cleaned.active_range_end
          ) &&
          cleaned.active_range_end >
            cleaned.active_range_start
        ) {
          setTrimStart(
            cleaned.active_range_start
          );

          setTrimEnd(
            cleaned.active_range_end
          );

          setAutoDetected(
            true
          );
        }


        setAnalysisStatus(
          ''
        );
      } catch (
        error
      ) {
        console.error(
          '[FormLab] Analysis failed:',
          error
        );

        setErrorMessage(
          error?.message ||
            'Form analysis failed. Please try again.'
        );

        setAnalysisStatus(
          ''
        );
      } finally {
        setAnalyzing(
          false
        );
      }
    };


  /*
   * ==========================================================
   * RESET
   * ==========================================================
   */

  const reset =
    () => {
      const currentPath = videoPathRef.current || videoPath;
      const hasRemotePath = Boolean(currentPath) && !String(currentPath).startsWith('local/');
      if (hasResultRef.current || result || hasRemotePath) {
        cleanupSentRef.current = true;
        supabaseApi.storage
          .cleanupEphemeral?.('form_analysis', {
            paths: hasRemotePath ? [currentPath] : [],
          })
          ?.catch?.(() => false);
      }

      if (videoUrl && videoUrl.startsWith('blob:')) {
        try {
          URL.revokeObjectURL(videoUrl);
        } catch (_e) {
          // ignore
        }
      }

      setVideoFile(
        null
      );

      setVideoUrl(
        null
      );

      setVideoPath(
        null
      );

      setResult(
        null
      );

      setExercise(
        ''
      );

      setTrimStart(
        0
      );

      setTrimEnd(
        0
      );

      setVideoDuration(
        0
      );

      setAutoDetected(
        false
      );

      setErrorMessage(
        ''
      );

      setAnalysisStatus(
        ''
      );

      setSearchParams(
        {}
      );
    };


  /*
   * ==========================================================
   * FORMAT TIME
   * ==========================================================
   */

  const fmtTime =
    (
      seconds
    ) => {
      const safe =
        Number.isFinite(
          seconds
        )
          ? Math.max(
              0,
              seconds
            )
          : 0;

      const m =
        Math.floor(
          safe / 60
        );

      const sec =
        Math.floor(
          safe % 60
        );

      return `${m}:${sec
        .toString()
        .padStart(
          2,
          '0'
        )}`;
    };


  /*
   * ==========================================================
   * RENDER
   * ==========================================================
   */

  return (
    <div ref={containerRef} className="px-5 pb-4 pt-2 sm:pt-4">

      {/* Header */}
      <PageHeader
        title="Form Analysis"
        subtitle="AI form analysis · Elite feature"
      />

      <p className="text-sm text-muted-foreground mb-5">
        Record or upload any calisthenics or weightlifting movement.
        Kael analyzes chronological frames from your
        selected video section to assess your technique,
        score your form, estimate reps or hold quality,
        and identify corrective drills.
      </p>


      {/* Error */}

      {errorMessage && (
        <Card className="mb-4 p-4 border-destructive/30 bg-destructive/5">

          <div className="flex items-start gap-3">

            <AlertCircle className="w-5 h-5 text-destructive shrink-0 mt-0.5" />

            <div className="flex-1">

              <p className="font-heading font-bold text-sm text-destructive">
                Form analysis couldn't be completed
              </p>

              <p className="text-xs text-muted-foreground mt-1 break-words">
                {
                  errorMessage
                }
              </p>

              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="px-0 mt-2 h-auto text-xs text-muted-foreground"
                onClick={() =>
                  setErrorMessage(
                    ''
                  )
                }
              >
                Dismiss
              </Button>

            </div>

          </div>

        </Card>
      )}


      {/* Step 1 */}

      {(step ===
        'select' ||
        !videoUrl) && (

        <div className="space-y-4">

          <Card className="p-4">

            <p className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-2">
              Step 1: What are you analyzing?
            </p>

            <Input
              value={
                exercise
              }
              onChange={e =>
                setExercise(
                  e.target.value
                )
              }
              placeholder="e.g. Squat, Bench Press, Deadlift, Push-ups, Pull-ups, Handstand…"
              className="h-12 text-base"
              disabled={
                uploading ||
                analyzing
              }
            />

          </Card>


          <Card className="p-4">

            <p className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-3">
              Step 2: Record or upload video
            </p>

            <VideoInput
              onVideoSelected={
                handleVideoSelected
              }
              disabled={
                !exercise ||
                uploading ||
                analyzing
              }
            />

            {!exercise && (
              <p className="text-xs text-muted-foreground mt-2 text-center">
                Select an exercise first
              </p>
            )}

            {uploading && (
              <div className="flex items-center justify-center gap-2 mt-3 text-sm text-muted-foreground">

                <Loader2 className="w-4 h-4 animate-spin" />

                Uploading video…

              </div>
            )}

          </Card>


          <div className="rounded-2xl border border-border bg-muted/30 p-4 space-y-2">

            <div className="flex items-center gap-2 mb-1">

              <Sparkles className="w-4 h-4 text-primary" />

              <p className="text-xs font-bold uppercase tracking-wider text-primary">
                Tips for best results
              </p>

            </div>

            <ul className="text-xs text-muted-foreground space-y-1">

              <li>
                • Film from the{' '}
                <span className="font-semibold text-foreground">
                  side
                </span>{' '}
                at torso height
              </li>

              <li>
                • Keep your{' '}
                <span className="font-semibold text-foreground">
                  full body (and weights) in frame
                </span>
              </li>

              <li>
                • Use good lighting
              </li>

              <li>
                • Holds: 2-3+ seconds
              </li>

              <li>
                • Reps: 3-5 clean reps
              </li>

              <li>
                • Max {MAX_RAW_VIDEO_SECONDS}s upload · up to {MAX_ANALYSIS_WINDOW_SECONDS}s analyzed (15–20s ideal)
              </li>

            </ul>

          </div>

        </div>
      )}


      {/* Preview / Results */}

      {videoUrl &&
        step !==
          'select' && (

        <div className="space-y-4">

          <div className="flex items-center justify-between">

            <div className="flex items-center gap-2">

              <Video className="w-4 h-4 text-primary" />

              <span className="font-heading font-bold text-sm">
                {
                  exercise
                }
              </span>

            </div>


            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={
                reset
              }
              disabled={
                analyzing
              }
              className="text-muted-foreground"
            >

              <RotateCcw className="w-3.5 h-3.5 mr-1" />

              New video

            </Button>

          </div>


          {/* Video */}

          <video
            ref={
              videoRef
            }
            src={
              videoUrl
            }
            controls
            playsInline
            className="w-full rounded-2xl border border-border bg-black"
            onLoadedMetadata={
              handleMetadata
            }
          />


          {/* Trim */}

          {videoDuration >
            1 && (

            <Card className="p-4">

              <div className="flex items-center gap-2 mb-3">

                <Scissors className="w-4 h-4 text-primary" />

                <p className="text-xs font-bold uppercase tracking-wider">
                  Trim analysis window
                </p>

                <span className="text-[10px] text-muted-foreground font-medium ml-auto">
                  {autoDetected
                    ? 'Auto-detected by AI'
                    : `${Math.max(0, trimEnd - trimStart).toFixed(1)}s / ${MAX_ANALYSIS_WINDOW_SECONDS}s max`}
                </span>

              </div>


              <div className="space-y-3">

                <div>

                  <div className="flex justify-between text-xs text-muted-foreground mb-1">

                    <span>
                      Start
                    </span>

                    <span className="font-bold text-foreground">
                      {
                        fmtTime(
                          trimStart
                        )
                      }
                    </span>

                  </div>


                  <input
                    aria-label="Trim start time"
                    type="range"
                    min={0}
                    max={videoDuration}
                    step={0.1}
                    value={
                      trimStart
                    }
                    onChange={e =>
                      handleTrimStart(
                        parseFloat(
                          e.target.value
                        )
                      )
                    }
                    disabled={
                      analyzing
                    }
                    className="w-full accent-primary"
                  />

                </div>


                <div>

                  <div className="flex justify-between text-xs text-muted-foreground mb-1">

                    <span>
                      End
                    </span>

                    <span className="font-bold text-foreground">
                      {
                        fmtTime(
                          trimEnd
                        )
                      }
                    </span>

                  </div>


                  <input
                    aria-label="Trim end time"
                    type="range"
                    min={0}
                    max={videoDuration}
                    step={0.1}
                    value={
                      trimEnd
                    }
                    onChange={e =>
                      handleTrimEnd(
                        parseFloat(
                          e.target.value
                        )
                      )
                    }
                    disabled={
                      analyzing
                    }
                    className="w-full accent-primary"
                  />

                </div>


                <p className="text-[11px] text-muted-foreground">
                  Only this section (up to {MAX_ANALYSIS_WINDOW_SECONDS}s max; 15–20s ideal) is converted into
                  chronological still frames for AI analysis.
                </p>

              </div>

            </Card>
          )}


          {/* Analyze button */}

          {(step !==
            'results' ||
            !result) && (

            <Button
              type="button"
              className="w-full h-12 font-heading font-semibold"
              disabled={
                analyzing ||
                !videoFile
              }
              onClick={
                handleAnalyze
              }
            >

              {analyzing ? (

                <>

                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />

                  {
                    analysisStatus ||
                    'Analyzing form…'
                  }

                </>

              ) : (

                <>

                  <Eye className="w-4 h-4 mr-2" />

                  Analyze my form

                </>

              )}

            </Button>
          )}


          {/* Analysis progress */}

          {analyzing && (

            <div className="text-center text-xs text-muted-foreground px-4">

              <div>
                {
                  analysisStatus ||
                  'Preparing your analysis…'
                }
              </div>

              <div className="mt-1">
                This uses sampled frames rather than
                sending the video directly to the AI.
              </div>

            </div>

          )}


          {/* Results */}

          {result &&
            step ===
              'results' && (

            <>

              <div className="flex items-center gap-2">

                <Sparkles className="w-4 h-4 text-accent" />

                <h3 className="font-heading font-bold text-base">
                  Analysis Results
                </h3>

              </div>


              <AnalysisResults
                result={
                  result
                }
                exercise={
                  exercise
                }
              />


              <Button
                type="button"
                variant="outline"
                className="w-full h-11"
                onClick={() => {
                  const currentPath = videoPathRef.current || videoPath;
                  const hasRemotePath = Boolean(currentPath) && !String(currentPath).startsWith('local/');
                  if (hasResultRef.current || result || hasRemotePath) {
                    cleanupSentRef.current = true;
                    supabaseApi.storage
                      .cleanupEphemeral?.('form_analysis', {
                        paths: hasRemotePath ? [currentPath] : [],
                      })
                      ?.catch?.(() => false);
                  }

                  setResult(
                    null
                  );

                  setAutoDetected(
                    false
                  );

                  setErrorMessage(
                    ''
                  );

                  const n =
                    new URLSearchParams(
                      searchParams
                    );

                  n.set(
                    'step',
                    'preview'
                  );

                  setSearchParams(
                    n
                  );
                }}
              >

                <RotateCcw className="w-4 h-4 mr-2" />

                Re-analyze with new trim

              </Button>

            </>
          )}

        </div>
      )}

    </div>
  );
}
