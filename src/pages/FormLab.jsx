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
import { fetchServerEntitlement, syncStripeSubscription } from '@/lib/stripeCheckout';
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
  computeKinematicMetrics,
  isStaticHoldExercise,
  prioritizeKeyframeIndices,
} from '@/lib/formAnalysis';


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

        const done = () => {
          if (settled) {
            return;
          }

          settled = true;

          video.removeEventListener(
            'loadedmetadata',
            handleLoaded
          );

          video.removeEventListener(
            'error',
            handleError
          );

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

          reject(
            new Error(
              'Your browser could not read the video.'
            )
          );
        };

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

    const safeEnd =
      Math.max(
        safeStart + 0.1,
        Math.min(
          Number(
            endTime
          ) || duration,
          duration
        )
      );

    const windowDuration =
      Math.max(
        0.1,
        safeEnd - safeStart
      );

    /*
     * Fast kinematic candidate pass:
     * Samples 16-22 candidate timepoints across the window to capture
     * all movement inflection points and transitions without heavy JPEG encoding.
     */
    let candidateCount = 16;
    if (windowDuration > 15) {
      candidateCount = 22;
    } else if (windowDuration > 7) {
      candidateCount = 18;
    }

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

    const maxDimension = 560;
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

    // Motion canvas for microsecond pixel deltas & trajectory tracking
    const motionCanvas = document.createElement('canvas');
    motionCanvas.width = 48;
    motionCanvas.height = 48;
    const motionCtx = motionCanvas.getContext('2d', { willReadFrequently: true });
    let prevImageData = null;

    const candidateSamples = [];

    for (let i = 0; i < candidateTimestamps.length; i += 1) {
      const timestamp = candidateTimestamps[i];
      await seekVideo(video, timestamp);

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
      let verticalCentroid = 0.5;

      if (motionCtx) {
        motionCtx.drawImage(video, 0, 0, 48, 48);
        const currData = motionCtx.getImageData(0, 0, 48, 48).data;
        if (prevImageData) {
          let diffSum = 0;
          let weightedY = 0;
          let totalWeight = 0;
          for (let p = 0; p < currData.length; p += 4) {
            const dR = Math.abs(currData[p] - prevImageData[p]);
            const dG = Math.abs(currData[p + 1] - prevImageData[p + 1]);
            const dB = Math.abs(currData[p + 2] - prevImageData[p + 2]);
            const pixelDiff = (dR + dG + dB) / 3;
            diffSum += pixelDiff;
            const pixelY = Math.floor(p / 4 / 48) / 48;
            weightedY += pixelDiff * pixelY;
            totalWeight += pixelDiff;
          }
          motionEnergy = diffSum / (48 * 48 * 255);
          verticalCentroid = totalWeight > 0 ? weightedY / totalWeight : 0.5;
        }
        prevImageData = currData;
      }

      candidateSamples.push({
        index: i,
        timestamp,
        motionEnergy,
        verticalCentroid,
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
     * FRAME-SKIPPING ALGORITHM:
     * Select prioritized keyframes (inflection points, peak depth, lockouts, hold anchors)
     * and skip redundant static/idle frames or identical intermediate frames.
     */
    const prioritizedKeyframes = prioritizeKeyframeIndices(
      candidateSamples,
      category,
      windowDuration,
      14 // Optimal keyframe target for speed + full rep phase visibility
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

      // Draw visible high-contrast frame & phase badge directly on the frame image
      const labelText = `Keyframe ${k + 1}/${totalKeyframes} · ${timestamp.toFixed(2)}s · ${phase}`;
      ctx.save();
      ctx.font = 'bold 13px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
      const textMetrics = ctx.measureText(labelText);
      const bgWidth = Math.min(canvas.width - 16, textMetrics.width + 16);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.82)';
      ctx.fillRect(8, 8, bgWidth, 24);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(labelText, 14, 25);
      ctx.restore();

      // Encode JPEG ONLY for prioritized keyframes
      const dataUrl = canvas.toDataURL('image/jpeg', 0.75);
      const blob = await canvasToBlob(canvas);

      frames.push({
        index: k + 1,
        timestamp,
        phase,
        dataUrl,
        file: new File(
          [blob],
          `form-frame-${String(k + 1).padStart(2, '0')}.jpg`,
          { type: 'image/jpeg' }
        ),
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
    URL.revokeObjectURL(
      objectUrl
    );
  }
}


/**
 * Seek with a timeout so a broken/corrupt video cannot leave
 * the Form Analysis screen loading forever.
 */
function seekVideo(
  video,
  time
) {
  return new Promise(
    (resolve) => {
      if (!video || !Number.isFinite(time)) {
        resolve();
        return;
      }

      // If already at or within 0.04s of requested time, avoid redundant seek that might not trigger 'seeked'
      if (Math.abs(video.currentTime - time) < 0.04) {
        resolve();
        return;
      }

      let settled = false;

      const timeout = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        console.warn(`[FormLab] Video seek to ${time.toFixed(1)}s timed out; proceeding with current frame.`);
        resolve();
      }, 2500);

      const cleanup = () => {
        window.clearTimeout(timeout);
        video.removeEventListener('seeked', handleSeeked);
        video.removeEventListener('error', handleError);
      };

      const handleSeeked = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };

      const handleError = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };

      video.addEventListener('seeked', handleSeeked, { once: true });
      video.addEventListener('error', handleError, { once: true });

      try {
        video.currentTime = time;
      } catch {
        settled = true;
        cleanup();
        resolve();
      }
    }
  );
}


/**
 * Convert canvas to a reasonably compressed JPEG.
 */
function canvasToBlob(
  canvas
) {
  return new Promise(
    (
      resolve,
      reject
    ) => {
      canvas.toBlob(
        (blob) => {
          if (!blob) {
            reject(
              new Error(
                'A video frame could not be converted to an image.'
              )
            );

            return;
          }

          resolve(blob);
        },
        'image/jpeg',
        0.78
      );
    }
  );
}


/**
 * Make sure the model's result has the shape expected by
 * AnalysisResults, with exact rep count and spot-on hold times
 * strictly bounded by the analyzed section.
 */
function normalizeResult(
  value,
  fallbackStart,
  fallbackEnd,
  kinematics = null,
  category = 'dynamic',
  exercise = ''
) {
  const source =
    value && typeof value === 'object'
      ? (value.result && typeof value.result === 'object' ? value.result : value)
      : {};

  let rawScore =
    source.score ??
    source.form_score ??
    source.overall_score ??
    source.rating ??
    source.technique_score;

  let score = Number(rawScore);
  if (!Number.isFinite(score) && typeof rawScore === 'string') {
    const match = rawScore.match(/(\d+(?:\.\d+)?)/);
    if (match) {
      score = parseFloat(match[1]);
    }
  }

  // 1. Process issues / complaints
  const rawIssues = Array.isArray(source.issues)
    ? source.issues
    : (Array.isArray(source.flaws) ? source.flaws : []);

  // Filter out any entries that are empty, or that say "None", "No issues", "N/A", "Perfect form"
  const realComplaints = rawIssues.filter((iss) => {
    if (!iss || typeof iss !== 'object') return false;
    const problem = String(iss.problem || '').trim().toLowerCase();
    const area = String(iss.area || '').trim().toLowerCase();
    const fix = String(iss.fix || '').trim().toLowerCase();
    const combined = `${area} ${problem} ${fix}`.trim();
    if (!combined) return false;

    const benignKeywords = [
      'no issue',
      'no flaw',
      'no major issue',
      'no complaints',
      'none',
      'n/a',
      'na',
      'nothing',
      'perfect',
      'flawless',
      'solid',
      'clean form',
      'textbook',
      'good form',
      'keep it up',
      'maintain current',
    ];
    return !benignKeywords.some((bk) => problem === bk || problem.startsWith(bk) || area === bk);
  });

  // Semantic severity sanity verification: prevent mild cues or perspective guesses
  // from triggering brutal "major" or "critical" caps
  const mildQualifierRegex = /\b(slight|slightly|mild|mildly|minor|subtle|tiny|minimal|a bit|little|small|polish|could be|try to|more tight|tighter|slightly off)\b/i;
  const criticalHazardRegex = /\b(severe|extreme|dangerous|hazard|collaps|buckl|hyperexten|snap|uncontrolled drop|dropping|caving heavily|acute injury|injury risk)\b/i;
  const majorBreakdownRegex = /\b(half[- ]?rep|half range|worming|bouncing|hitching|heavy kip|excessive swing|major|collapsed|failing to reach|significantly)\b/i;

  for (const comp of realComplaints) {
    let sev = String(comp.severity || 'minor').toLowerCase().trim();
    if (!['minor', 'moderate', 'major', 'critical'].includes(sev)) {
      sev = 'minor';
    }
    const textForSev = `${comp.area || ''} ${comp.problem || ''}`.trim();
    const looksMild = mildQualifierRegex.test(textForSev);
    const looksCritical = criticalHazardRegex.test(textForSev);
    const looksMajor = majorBreakdownRegex.test(textForSev);

    if (sev === 'critical') {
      if (looksMild || !looksCritical || source.camera_angle_ok === false) {
        sev = looksMajor && !looksMild ? 'major' : 'moderate';
      }
    } else if (sev === 'major') {
      if (looksMild) {
        sev = 'minor';
      } else if (!looksMajor && source.camera_angle_ok === false) {
        sev = 'moderate';
      }
    }
    comp.severity = sev;
  }

  // 2. Fair Score Calibration (1% to 100% — accurate, balanced, possible to hit 100%):
  let finalScore;
  const modelScore = (Number.isFinite(score) && score >= 1 && score <= 100) ? Math.round(score) : null;

  if (realComplaints.length === 0) {
    // Clean form with no meaningful complaints
    if (modelScore !== null) {
      finalScore = modelScore >= 94 ? 100 : Math.max(92, modelScore);
    } else {
      finalScore = source.camera_angle_ok === false ? 85 : 100;
    }
  } else {
    // Fair deduction scale matching true mechanical impact:
    // Minor cue: -3 pts
    // Moderate flaw (off, not dangerous): -8 pts
    // Major breakdown (clearly poor mechanics): -15 pts
    // Critical safety hazard (verified acute injury risk only): -40 pts
    let totalDeduction = 0;
    let hasCritical = false;
    let majorCount = 0;
    let moderateCount = 0;

    for (const comp of realComplaints) {
      const sev = comp.severity;
      if (sev === 'critical') {
        totalDeduction += 40;
        hasCritical = true;
      } else if (sev === 'major') {
        totalDeduction += 15;
        majorCount++;
      } else if (sev === 'moderate') {
        totalDeduction += 8;
        moderateCount++;
      } else {
        totalDeduction += 3;
      }
    }

    let calculatedScore = Math.max(1, 100 - totalDeduction);

    // Reasonable ceiling and floor guards aligned with actual issue severity:
    // - Critical hazard: 1% - 39% (Dangerous / High Risk)
    // - 2+ major breakdowns: 42% - 64% (Poor Form)
    // - 1 major breakdown: 58% - 79% (Needs Refinement / Borderline Poor)
    // - Moderate flaws only (off, not dangerous): 68% - 92% (Needs Refinement / Good)
    // - Minor cues only (good, not perfect): 82% - 97% (Good Form / Near-Perfect)
    const cap = hasCritical
      ? 39
      : majorCount >= 2
      ? 64
      : majorCount === 1
      ? 79
      : 98;

    const floor = hasCritical
      ? 10
      : majorCount >= 2
      ? 42
      : majorCount === 1
      ? 58
      : moderateCount > 0
      ? Math.max(68, calculatedScore - 4)
      : Math.max(82, calculatedScore - 4);

    calculatedScore = Math.min(cap, Math.max(floor, calculatedScore));

    if (modelScore !== null) {
      // Anchor fairly to structured issue severity so an overly harsh raw number
      // cannot drag good/safe form below its verified severity bracket
      const anchoredModel =
        !hasCritical && majorCount === 0 && modelScore < floor
          ? floor
          : modelScore;
      const blended = Math.round(calculatedScore * 0.65 + anchoredModel * 0.35);
      finalScore = Math.min(cap, Math.max(floor, blended));
    } else {
      finalScore = calculatedScore;
    }
  }

  finalScore = Math.max(1, Math.min(100, Math.round(finalScore)));

  const windowDuration = Math.max(0.1, fallbackEnd - fallbackStart);
  const isHold = isStaticHoldExercise(source.exercise_name || exercise, category);

  let finalRepCount = null;
  let finalHoldTime = null;

  if (isHold) {
    // Static isometric holds strictly do not count reps:
    // "If the thing being scored is a static, a hold, then reps will be "N/A" and it'll count the actual time held, not the start and finish time, just the full actual hold time duration."
    finalRepCount = 'N/A';

    let rawHold = source.hold_time_seconds ?? source.hold_time ?? source.duration_seconds;
    if (rawHold != null) {
      let parsedHold = Number(rawHold);
      if (Number.isFinite(parsedHold) && parsedHold > 0) {
        // Hold time strictly cannot exceed the analyzed section duration
        finalHoldTime = Math.min(windowDuration, Math.round(parsedHold * 10) / 10);
      }
    }

    // If model didn't provide hold time or returned 0, use measured hold time bounded by section
    if (finalHoldTime == null || finalHoldTime <= 0) {
      if (kinematics?.detectedHoldSeconds && kinematics.detectedHoldSeconds > 0) {
        finalHoldTime = Math.min(windowDuration, Math.round(kinematics.detectedHoldSeconds * 10) / 10);
      } else {
        finalHoldTime = Math.round(windowDuration * 10) / 10;
      }
    }
  } else {
    // Dynamic rep-based exercises:
    // "If it's reps, it counts reps and the hold time stays as "N/A"."
    // "And second, the rep or hold time counter has to be real. It counts wrong reps... It adds or takes away from reps constantly... Making it accurate doesn't mean more strict on score"
    finalHoldTime = 'N/A';

    let rawReps = source.rep_count ?? source.reps ?? source.repetition_count;
    let modelReps = null;
    if (rawReps != null) {
      let parsedReps = Number(rawReps);
      if (Number.isFinite(parsedReps) && parsedReps >= 0) {
        modelReps = Math.round(parsedReps);
      }
    }

    // Check if the model provided a verified rep_breakdown array
    const breakdownLength = Array.isArray(source.rep_breakdown) ? source.rep_breakdown.length : 0;

    // Check if the overall assessment or summary explicitly mentions a rep count
    let textMentionedReps = null;
    const textBlob = `${source.overall_assessment || ''} ${source.summary || ''} ${source.critique || ''}`;
    const repMatch = textBlob.match(/\b(?:completed|performed|across all|total of|did)\s+(\d{1,2})\s+(?:reps?|repetitions?|push-?ups?|pull-?ups?|chin-?ups?|dips?|squats?|curls?|rows?|deadlifts?|rdls?|press(?:es)?|bench(?:es)?|snatches?|cleans?|jerks?|lunges?|thrusters?|raises?|fly(?:es|s)?|extensions?|shrugs?|lifts?|pulls?)\b/i);
    if (repMatch) {
      const parsedTextReps = parseInt(repMatch[1], 10);
      if (Number.isFinite(parsedTextReps) && parsedTextReps > 0 && parsedTextReps <= 40) {
        textMentionedReps = parsedTextReps;
      }
    }

    // NEVER let a truncated breakdown or missed phase take away reps that were performed!
    // Take the maximum of all verified signals so reps are never subtracted
    const repCandidates = [];
    if (modelReps !== null && modelReps > 0) repCandidates.push(modelReps);
    if (breakdownLength > 0) repCandidates.push(breakdownLength);
    if (textMentionedReps !== null && textMentionedReps > 0) repCandidates.push(textMentionedReps);

    if (repCandidates.length > 0) {
      finalRepCount = Math.max(...repCandidates);
    } else if (kinematics?.detectedReps && kinematics.detectedReps > 0) {
      finalRepCount = kinematics.detectedReps;
    } else {
      finalRepCount = 1;
    }
  }

  let finalIssues = realComplaints;
  let finalPriorityFocus = Array.isArray(source.priority_focus)
    ? source.priority_focus
    : (Array.isArray(source.cues) ? source.cues : []);

  let finalAssessment = String(
    source.overall_assessment ||
    source.summary ||
    source.critique ||
    ''
  ).trim();

  // Format as flawless when score is at least 98% and zero complaints exist
  if (finalScore >= 98 && realComplaints.length === 0) {
    finalIssues = [];
    if (!finalPriorityFocus.length) {
      finalPriorityFocus = ['Maintain this textbook form and joint alignment as you increase volume.'];
    }
    if (!finalAssessment) {
      finalAssessment = 'Flawless execution. Your posture, alignment, joint tracking, and control were textbook with zero detectable breakdown.';
    }
  } else if (!finalAssessment) {
    finalAssessment = finalScore < 40
      ? 'High-risk form breakdown detected. Correct the safety issues listed below before adding load or intensity.'
      : finalScore < 65
      ? 'Noticeable form breakdowns and compensation detected. Review the listed flaws and focus on clean control.'
      : finalScore < 80
      ? 'Decent base with a few areas that are slightly off. Focus on the technical adjustments below.'
      : 'Good form overall. A small polish on the cue below will bring this right up to textbook execution.';
  }

  return {
    camera_angle_ok:
      source.camera_angle_ok !== false,

    camera_angle_note:
      String(
        source.camera_angle_note || ''
      ),

    score:
      finalScore,

    rep_count:
      finalRepCount,

    hold_time_seconds:
      finalHoldTime,

    active_range_start:
      source.active_range_start == null ? fallbackStart : Number(source.active_range_start),

    active_range_end:
      source.active_range_end == null ? fallbackEnd : Number(source.active_range_end),

    overall_assessment:
      finalAssessment,

    issues:
      finalIssues,

    priority_focus:
      finalPriorityFocus,
  };
}


/**
 * Build multimodal prompt with frame timeline and kinematic telemetry.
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
    ? `KINEMATIC MOVEMENT ANALYSIS:\n- ${kinematics.summary}\n- Detected movement cycles: ${kinematics.detectedReps ?? 'N/A'}\n- Detected hold duration: ${kinematics.detectedHoldSeconds != null ? kinematics.detectedHoldSeconds + 's' : 'N/A'}`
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

CHRONOLOGICAL KEYFRAME TIMELINE (FRAME-SKIPPED FOR KEY MOVEMENT PHASES: ${start.toFixed(2)}s to ${end.toFixed(2)}s):

${frameTimeline}

VERY IMPORTANT ACCURACY & FAIRNESS RULES:
1. KEY MOVEMENT PHASES PRIORITIZED: The provided frames have been intelligently filtered using frame-skipping to prioritize crucial inflection points (bottom turnaround depth, peak contraction, top lockout) and hold stability while skipping redundant idle/static pause frames.
2. REAL REP COUNTER (NEVER DROP OR TAKE AWAY REPS): For dynamic movements, count EVERY single repetition the athlete attempts or performs across the video frames from start to finish. If a repetition had cut depth, partial range of motion, soft lockout, slight momentum, or fatigue breakdown near the end, THAT REPETITION STILL FULLY COUNTS AS A REP! Imperfect execution affects the form score, NEVER the rep count! Always count the initial rep and the final rep. Set "rep_count" to the exact total integer count of all repetitions performed. Set "hold_time_seconds": null.
3. HOLD TIMES (FULL DURATION): For static holds, measure the continuous duration in seconds held strictly within this analyzed section until the athlete completely drops, releases, or touches down. Form adjustments or wobbles do NOT stop the hold timer. Set "hold_time_seconds": number. Set "rep_count": null.
4. FAIR & ACCURATE SCORE MANDATE (1% TO 100% — BALANCED COACHING CALIBRATION):
Start by evaluating what the athlete did right. Safe, controlled movement with good range of motion belongs in the 82%–100% range. Do NOT inflate genuinely broken or dangerous form, and do NOT brutally punish clean or mostly solid form over minor stylistic cues or ambiguous camera angles.
- 95%–100% (Perfect / Near-Perfect): Clean, controlled execution with solid alignment and effective ROM. Award 100% with "issues": [] when reps or hold look genuinely clean and dialed in.
- 80%–94% (Good Form): Safe, solid mechanics with 1–2 small polish cues ("minor" severity). Good form ALWAYS belongs in the 80s–90s.
- 65%–79% (Needs Refinement): Form is noticeably off (e.g., moderate depth shortfall, mild-to-moderate elbow flare, soft lockout, mild momentum) WITHOUT injury hazard — keep safe off-form reasonable here.
- 40%–64% (Poor Form): Clearly sloppy mechanics with major breakdowns (half-reps, heavy bouncing/kipping, collapsing torso/bracing).
- 1%–39% (Dangerous / High Risk): Reserve strictly for unmistakable, extreme injury risk (severe lower-back collapse under heavy load, severe knee valgus collapse under heavy load, uncontrolled dropping).
Do NOT label mild/minor cues as "major" or "critical". Leave "issues": [] if no real mechanical flaws are visible.
5. BOUNDARIES: Only analyze movement within this analyzed section (${start.toFixed(2)}s to ${end.toFixed(2)}s).

OUTPUT RULE:
Return ONLY valid JSON matching the structure. Do not use markdown. Do not wrap in backticks.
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
      <div className="px-5 safe-bottom pt-2 sm:pt-4">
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

        // Instant local preview object URL + background upload to Supabase Storage so uploads are visible remotely
        const localBlobUrl = URL.createObjectURL(file);
        setVideoUrl(localBlobUrl);
        setVideoPath(`local/${file.name}`);

        if (file.size <= 30 * 1024 * 1024) {
          supabaseApi.storage
            .uploadFile({ file, folder: 'form-analyses' })
            .then((uploaded) => {
              if (uploaded?.path) {
                setVideoPath(uploaded.path);
              }
            })
            .catch((upErr) => {
              console.debug('[FormLab] Background video upload note:', upErr?.message || upErr);
            });
        }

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

      setVideoDuration(
        duration
      );

      setTrimStart(
        0
      );

      setTrimEnd(
        duration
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
            videoDuration
          )
        );

      const next =
        Math.min(
          requested,
          Math.max(
            0,
            trimEnd -
              0.1
          )
        );

      setTrimStart(
        next
      );

      if (
        videoRef.current
      ) {
        videoRef.current.currentTime =
          next;
      }
    };


  const handleTrimEnd =
    (
      val
    ) => {
      const requested =
        Math.max(
          0,
          Math.min(
            videoDuration,
            Number(
              val
            ) || 0
          )
        );

      const next =
        Math.max(
          requested,
          Math.min(
            videoDuration,
            trimStart +
              0.1
          )
        );

      setTrimEnd(
        next
      );

      if (
        videoRef.current
      ) {
        videoRef.current.currentTime =
          next;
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


        /*
         * ------------------------------------------------------
         * SAVE
         * ------------------------------------------------------
         *
         * Saving history must not destroy a successful result.
         * ------------------------------------------------------
         */

        try {
          const today =
            new Date()
              .toISOString()
              .split(
                'T'
              )[0];

          let persistedMediaPath =
            videoPath && !String(videoPath).startsWith('local/')
              ? videoPath
              : null;

          if (!persistedMediaPath && videoFile && videoFile.size <= 30 * 1024 * 1024) {
            try {
              const uploadedVideo = await supabaseApi.storage.uploadFile({
                file: videoFile,
                folder: 'form-analyses',
              });
              if (uploadedVideo?.path) {
                persistedMediaPath = uploadedVideo.path;
                setVideoPath(uploadedVideo.path);
              }
            } catch (upErr) {
              console.debug('[FormLab] Video storage upload note:', upErr?.message || upErr);
            }
          }

          if (!persistedMediaPath && uploadedFrames?.[0]?.url?.startsWith('data:')) {
            try {
              const thumbRes = await fetch(uploadedFrames[0].url);
              const thumbBlob = await thumbRes.blob();
              const thumbFile = new File([thumbBlob], `${exercise.replace(/[^a-zA-Z0-9_-]/g, '_') || 'form'}-frame.jpg`, {
                type: thumbBlob.type || 'image/jpeg',
              });
              const uploadedThumb = await supabaseApi.storage.uploadFile({
                file: thumbFile,
                folder: 'form-analyses',
              });
              if (uploadedThumb?.path) {
                persistedMediaPath = uploadedThumb.path;
              }
            } catch (thumbErr) {
              console.debug('[FormLab] Frame thumbnail upload note:', thumbErr?.message || thumbErr);
            }
          }

          await supabaseApi.entities.FormAnalysis.create(
            {
              video_url:
                persistedMediaPath ||
                videoPath ||
                null,

              exercise_name:
                exercise,

              exercise_category:
                exCategory,

              score:
                cleaned.score,

              rep_count:
                cleaned.rep_count === 'N/A' || cleaned.rep_count == null ? null : Number(cleaned.rep_count),

              hold_time_seconds:
                cleaned.hold_time_seconds === 'N/A' || cleaned.hold_time_seconds == null ? null : Number(cleaned.hold_time_seconds),

              analysis:
                cleaned.overall_assessment,

              issues:
                cleaned.issues,

              date:
                today,
            }
          );
        } catch (
          saveError
        ) {
          console.error(
            '[FormLab] Could not save analysis history:',
            saveError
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
    <div ref={containerRef} className="px-5 safe-bottom pt-2 sm:pt-4">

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

                {autoDetected && (
                  <span className="text-[10px] text-accent font-medium ml-auto">
                    Auto-detected by AI
                  </span>
                )}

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
                  Only this section is converted into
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
