/**
 * Periodization & Predicted Progress Engine for WASHEK 12-Week Programs
 *
 * Implements scientific 3-phase macrocycle periodization:
 * - Mesocycle 1 (Weeks 1-4): Foundation, Work Capacity & Biomechanical Proficiency
 * - Mesocycle 2 (Weeks 5-8): Intensification, Progressive Overload & Mechanical Tension
 * - Mesocycle 3 (Weeks 9-12): Peak Strength, Neuromuscular Recruitment & Benchmark Testing
 *
 * Dynamic Adaptation:
 * As the user logs workouts and checks in with Coach Kael, future weeks
 * dynamically recalibrate their predicted progression curves based on actual
 * performance, RPE, fatigue, and athlete feedback.
 */

import {
  sanitizeMicrocycleExclusions,
  hasLearnSkillsGoal,
  detectUserExclusions,
  isExerciseUnsafeForAthlete,
  isCalisthenicsSkillExercise,
} from './programExclusions.js';
import {
  analyzeScheduleFatigue,
  applyWorkoutDayNames,
  computeSessionVolumeTarget,
  estimateDayDurationMinutes,
  extractAthleteGoalsProfile,
  extractWeekdayFromDayName,
  parseOnboardingPreferences,
  parseSessionMinutesFromText,
  resolveWorkoutDays,
  stripLeadingDayPrefix,
  WEEKDAYS,
} from './workoutSchedule.js';
import {
  applyBaselineCalibrationsToMicrocycle,
  parseAthleteSkillAndStrengthCalibration,
  selectCalibratedSkillExercise,
} from './athleteCalibration.js';

function parseRepRange(repStr) {
  const str = String(repStr || '').trim();
  const match = str.match(/^(\d+)\s*[-–]\s*(\d+)$/);
  if (match) {
    return {
      min: parseInt(match[1], 10),
      max: parseInt(match[2], 10),
      isRange: true,
      unit: '',
    };
  }

  const singleNumber = str.match(/^(\d+)\s*(s|sec|seconds|reps)?$/i);
  if (singleNumber) {
    return {
      min: parseInt(singleNumber[1], 10),
      max: parseInt(singleNumber[1], 10),
      isRange: false,
      unit: singleNumber[2] || '',
    };
  }

  return { min: null, max: null, isRange: false, raw: str };
}

function formatRepRange(min, max, unit = '') {
  if (min === max) {
    return `${min}${unit ? (unit.startsWith('s') ? 's' : '') : ''}`;
  }
  return `${min}-${max}${unit ? (unit.startsWith('s') ? 's' : '') : ''}`;
}

export function bumpRepString(repStr, repDelta = 1, timeDelta = 5) {
  const str = String(repStr || '').trim();
  if (!str) return repStr;

  // Timed aerobic / Zone-2 minute blocks (e.g. "20 min steady") stay in minutes
  if (/\bmin(?:utes?)?\b/i.test(str)) {
    return str;
  }

  const totalSuffixMatch = str.match(/^(.*?)(\s+(?:total|each(?:\s+(?:leg|arm|side))?|per\s+(?:leg|arm|side)))$/i);
  if (totalSuffixMatch) {
    const coreBumped = bumpRepString(totalSuffixMatch[1].trim(), repDelta, timeDelta);
    return `${coreBumped}${totalSuffixMatch[2]}`;
  }

  const parsed = parseRepRange(str);
  if (parsed.min === null) return repStr;

  if (parsed.unit && parsed.unit.toLowerCase().startsWith('s')) {
    const step = timeDelta;
    const newMin = Math.max(10, Math.min(120, parsed.min + step));
    const newMax = Math.max(newMin, Math.min(120, parsed.max + step));
    return formatRepRange(newMin, newMax, 's');
  }

  // Range like "15-20s"
  const timedRangeMatch = str.match(/^(\d+)\s*[-–]\s*(\d+)\s*(s|sec|seconds)$/i);
  if (timedRangeMatch) {
    const tMin = Math.max(10, Math.min(120, parseInt(timedRangeMatch[1], 10) + timeDelta));
    const tMax = Math.max(tMin + 5, Math.min(120, parseInt(timedRangeMatch[2], 10) + timeDelta));
    return `${tMin}-${tMax}s`;
  }

  if (parsed.isRange) {
    const newMin = Math.max(3, Math.min(25, parsed.min + repDelta));
    const newMax = Math.max(newMin + 1, Math.min(30, parsed.max + repDelta));
    return formatRepRange(newMin, newMax);
  }

  return `${Math.max(3, Math.min(30, parsed.min + repDelta))}`;
}

export function progressRepsForPhase(baseReps, phase, overload = 'baseline') {
  if (/\bmin(?:utes?)?\b/i.test(String(baseReps || ''))) {
    return baseReps;
  }
  const parsed = parseRepRange(baseReps);
  if (parsed.min === null) return baseReps;

  const isAssessmentTaper = overload === 'taper_assessment' || overload === 'taper_pr';

  // Timed holds (e.g. planks, hangs: 30s -> 35s -> 40s; safe W12 submax assessment compares clean hold)
  if (parsed.unit && parsed.unit.toLowerCase().startsWith('s')) {
    if (phase === 2) {
      return overload === 'phase2_peak' ? `${parsed.min + 10}s` : `${parsed.min + 5}s`;
    }
    if (phase === 3) {
      if (isAssessmentTaper) {
        return formatRepRange(parsed.min, Math.max(parsed.max, parsed.min + 5), 's');
      }
      return `${parsed.min + 10}s`;
    }
    return `${parsed.min}s`;
  }

  // Rep ranges for strength / hypertrophy (e.g. 8-10)
  if (parsed.isRange) {
    if (phase === 2) {
      const newMin = Math.max(4, parsed.min - 1);
      const newMax = Math.max(newMin + 2, parsed.max - 1);
      return formatRepRange(newMin, newMax);
    }
    if (phase === 3) {
      if (isAssessmentTaper) {
        // Safe Week 12 submaximal benchmark comparison at 2 RIR (no failure PR grinding)
        return formatRepRange(parsed.min, parsed.max);
      }
      const newMin = Math.max(4, parsed.min - 2);
      const newMax = Math.max(newMin + 2, parsed.max - 2);
      return formatRepRange(newMin, newMax);
    }
    return formatRepRange(parsed.min, parsed.max);
  }

  // Single number reps (e.g. 8 reps -> 7 in phase 2 -> 6 in phase 3; W12 submax comparison)
  if (phase === 2) return `${Math.max(4, parsed.min - 1)}`;
  if (phase === 3) {
    if (isAssessmentTaper) return `${parsed.min}`;
    return `${Math.max(4, parsed.min - 2)}`;
  }
  return `${parsed.min}`;
}

export const PHASE_METADATA = [
  {
    mesoIndex: 0,
    name: 'Foundation & Calibration',
    focus: 'Establish baseline mechanics, movement quality, technique, and sustainable training volume (Weeks 1-3 + W4 Consolidation).',
  },
  {
    mesoIndex: 1,
    name: 'Progressive Development & Consolidation',
    focus: 'Build systematically via readiness-based progression in load, reps, and skill variations (Weeks 5-7 + W8 Recovery).',
  },
  {
    mesoIndex: 2,
    name: 'Goal-Specific Development & Assessment',
    focus: 'Sharpen training toward every stated goal at 1-2 RIR and evaluate clean submaximal progress vs Week 1 (Weeks 9-11 + W12 Assessment).',
  },
];

export const WEEK_CONFIGS = [
  {
    weekNumber: 1,
    mesoIndex: 0,
    phase: 1,
    weekType: 'Foundation',
    overload: 'baseline',
    predicted_focus: 'Foundation & Calibration: Establish movement quality, clean tempo & Week 1 baseline.',
    target_rir: '2-3 RIR',
    volume_delta: 'Baseline (100%)',
  },
  {
    weekNumber: 2,
    mesoIndex: 0,
    phase: 1,
    weekType: 'Calibration & Accumulation',
    overload: 'volume',
    predicted_focus: 'Calibration & Accumulation: Add +1 clean set on primary work only when form & 2-3 RIR hold.',
    target_rir: '2-3 RIR',
    volume_delta: '+15% volume (readiness-gated)',
  },
  {
    weekNumber: 3,
    mesoIndex: 0,
    phase: 1,
    weekType: 'Calibration & Accumulation',
    overload: 'intensity',
    predicted_focus: 'Foundation Progression: Build +1-2 clean reps per set with full control before Week 4 consolidation.',
    target_rir: '2 RIR',
    volume_delta: 'Controlled density (2 RIR)',
  },
  {
    weekNumber: 4,
    mesoIndex: 0,
    phase: 1,
    weekType: 'Consolidation (Deload)',
    overload: 'recovery',
    predicted_focus: 'Consolidation Deload: -35 to -40% volume reduction to cement technique, clear fatigue & review response.',
    target_rir: '3-4 RIR (Consolidation)',
    volume_delta: '-40% volume',
  },
  {
    weekNumber: 5,
    mesoIndex: 1,
    phase: 2,
    weekType: 'Progressive Development',
    overload: 'phase2_base',
    predicted_focus: 'Progressive Development: Advance load (+2.5-5 lbs) or variation only where W1-3 targets were hit cleanly.',
    target_rir: '2 RIR',
    volume_delta: 'Readiness progression',
  },
  {
    weekNumber: 6,
    mesoIndex: 1,
    phase: 2,
    weekType: 'Progressive Development',
    overload: 'phase2_volume',
    predicted_focus: 'Progressive Overload: Expand controlled sets/reps cleanly at 1-2 RIR with zero form breakdown.',
    target_rir: '1-2 RIR',
    volume_delta: '+15% Phase 2 volume',
  },
  {
    weekNumber: 7,
    mesoIndex: 1,
    phase: 2,
    weekType: 'Progressive Development',
    overload: 'phase2_peak',
    predicted_focus: 'Development Peak Quality: Consolidate upper-bracket quality at 1-2 RIR prior to Week 8 recovery.',
    target_rir: '1-2 RIR',
    volume_delta: 'High quality density',
  },
  {
    weekNumber: 8,
    mesoIndex: 1,
    phase: 2,
    weekType: 'Recovery (Deload)',
    overload: 'recovery',
    predicted_focus: 'Mid-Cycle Recovery Deload: Clear accumulated fatigue, support tendons & adjust to training response.',
    target_rir: '3-4 RIR (Recovery)',
    volume_delta: '-40% volume',
  },
  {
    weekNumber: 9,
    mesoIndex: 2,
    phase: 3,
    weekType: 'Goal-Specific Development',
    overload: 'phase3_base',
    predicted_focus: 'Goal-Specific Development: Explosive concentric speed & targeted goal specificity at 1-2 RIR.',
    target_rir: '1-2 RIR',
    volume_delta: 'Goal-specific focus',
  },
  {
    weekNumber: 10,
    mesoIndex: 2,
    phase: 3,
    weekType: 'Goal-Specific Development',
    overload: 'phase3_overload',
    predicted_focus: 'Goal-Specific Overload: Crisp heavy/skill quality with full 120-180s rest recovery (1-2 RIR).',
    target_rir: '1-2 RIR',
    volume_delta: 'High quality load (1-2 RIR)',
  },
  {
    weekNumber: 11,
    mesoIndex: 2,
    phase: 3,
    weekType: 'Goal-Specific Development',
    overload: 'phase3_climax',
    predicted_focus: 'Cycle Refinement: Sharpen every stated goal cleanly at 1-2 RIR ceiling without failure grinding.',
    target_rir: '1-2 RIR',
    volume_delta: 'Peak specificity (1-2 RIR)',
  },
  {
    weekNumber: 12,
    mesoIndex: 2,
    phase: 3,
    weekType: 'Assessment (Taper)',
    overload: 'taper_assessment',
    predicted_focus: 'Consolidation & Assessment: Compare clean reps, hold control & working loads at 2 RIR vs Week 1 baseline.',
    target_rir: '2 RIR (Submax Assess)',
    volume_delta: 'Low volume (Safe Assessment)',
  },
];

/**
 * Calculates progressive overload and predicted progress target for an exercise
 */
function calculateExerciseProgression({
  exercise,
  exIndex,
  weekConfig,
  trainingType = 'calisthenics',
  trajectory = 'steady',
  wantsSkills = true,
  isHighFrequency = false,
  isEveryDay = false,
  isRecoveryDay = false,
  sessionMinutes = null,
}) {
  const baseSets = Math.max(1, Number(exercise.sets) || 3);
  const baseReps = String(exercise.reps || '10');
  const baseRest = Math.max(30, Number(exercise.rest_seconds) || 60);
  const isCompound = exIndex < 2;

  const { overload, phase, target_rir, volume_delta } = weekConfig;

  let targetSets = baseSets;
  let targetReps = baseReps;
  let targetRest = baseRest;
  let effectiveTargetRir = target_rir;
  let predictedProgress = '';
  let periodizationNote = '';

  const isCalisthenics = trainingType === 'calisthenics' || trainingType === 'weighted_calisthenics';
  const isWeights = trainingType === 'weights';
  const isTimedAerobicBlock = /\bmin(?:utes?)?\b/i.test(baseReps);

  if (isTimedAerobicBlock) {
    const isDeloadOrTaper =
      overload === 'recovery' || overload === 'taper_assessment' || overload === 'taper_pr';
    targetSets = 1;
    targetReps = isDeloadOrTaper ? '12-15 min easy' : baseReps;
    targetRest = 30;
    effectiveTargetRir = isDeloadOrTaper ? '4 RIR (Recovery)' : '3 RIR (Aerobic)';
    predictedProgress = isDeloadOrTaper
      ? 'Reduced aerobic flush preserving freshness for consolidation & assessment'
      : 'Steady aerobic Zone-2 capacity building endurance & work tolerance';
    periodizationNote = isDeloadOrTaper
      ? 'Keep aerobic pace extra conversational to clear residual fatigue.'
      : 'Steady nasal-breathing Zone 2 cadence without accumulating soreness.';
  } else if (isRecoveryDay) {
    const isDeloadWeek =
      overload === 'recovery' || overload === 'taper_assessment' || overload === 'taper_pr';
    targetSets = isDeloadWeek ? Math.max(2, baseSets - 1) : Math.min(3, baseSets);
    targetReps =
      overload === 'baseline' || isDeloadWeek
        ? baseReps
        : bumpRepString(baseReps, phase >= 2 ? 1 : 0, 5);
    targetRest = Math.min(90, baseRest);
    effectiveTargetRir = isDeloadWeek ? '3-4 RIR (Recovery)' : '2-3 RIR (Fatigue-Managed)';
    predictedProgress = isDeloadWeek
      ? 'Active consolidation & joint mobility: flush fatigue and restore connective tissue (3-4 RIR)'
      : 'Recovery-modulated day: crisp technique, blood flow & core/joint care without CNS strain (2-3 RIR)';
    periodizationNote = isDeloadWeek
      ? 'Consolidation recovery day: easy 3-4 RIR pace to clear residual fatigue.'
      : 'Fatigue-managed low-CNS session: stop 2-3 reps shy of failure to keep performance high on primary lift days.';
  } else {
    switch (overload) {
      case 'baseline':
        targetSets = baseSets;
        targetReps = baseReps;
        targetRest = baseRest;
        predictedProgress = 'Foundation baseline: establish clean tempo, 2 RIR control, and sustainable mechanics';
        periodizationNote = 'Baseline: 2 RIR, establish clean cadence and solid movement mechanics.';
        break;

      case 'volume':
        targetSets = isCompound && !isEveryDay ? baseSets + 1 : baseSets;
        targetReps = isCompound && !isEveryDay ? baseReps : bumpRepString(baseReps, 1, 5);
        targetRest = baseRest;
        predictedProgress =
          isCompound && !isEveryDay
            ? 'Readiness-gated +1 set volume only when Week 1 reps finish cleanly at 2 RIR'
            : 'Readiness-gated +1 rep progression when form stays crisp (2 RIR)';
        periodizationNote = isEveryDay
          ? 'Daily fatigue-managed calibration: +1 rep only if last session felt smooth (2 RIR).'
          : 'Calibration & accumulation: +1 set if ready with crisp form and 2 RIR.';
        break;

      case 'intensity':
        targetSets = isCompound && !isEveryDay ? baseSets + 1 : baseSets;
        targetReps = bumpRepString(baseReps, isCompound ? 1 : 2, isCompound ? 5 : 10);
        targetRest = baseRest + 15;
        predictedProgress = isWeights
          ? 'Readiness target: +2.5-5 lbs or +1-2 crisp reps (1-2 RIR, zero joint pain)'
          : 'Readiness target: +1-2 crisp reps with full ROM (1-2 RIR, zero form breakdown)';
        periodizationNote = 'Phase 1 calibration: progress +1-2 reps only while holding 2 RIR.';
        break;

      case 'recovery':
        targetSets = Math.max(2, baseSets - 1);
        targetReps = baseReps;
        targetRest = baseRest;
        predictedProgress = 'Consolidation Deload: -40% volume to cement technique and clear fatigue';
        periodizationNote = 'Consolidation deload: reduced volume clears systemic fatigue before progressing.';
        break;

      case 'phase2_base':
        targetSets = baseSets;
        targetReps = isCalisthenics && !isCompound
          ? bumpRepString(baseReps, 2, 10)
          : progressRepsForPhase(baseReps, 2, overload);
        targetRest = baseRest + 15;
        predictedProgress = isCalisthenics
          ? 'Phase 2 Development: Stricter 3s eccentric or next leverage progression when ready (1-2 RIR)'
          : 'Phase 2 Development: +2.5-5% working load when all Week 1-3 targets were met cleanly (1-2 RIR)';
        periodizationNote = 'Progressive development: advance only after completing prior targets cleanly at 1-2 RIR.';
        break;

      case 'phase2_volume':
        targetSets = isCompound && !isEveryDay ? baseSets + 1 : baseSets;
        targetReps = isCompound
          ? progressRepsForPhase(baseReps, 2, overload)
          : bumpRepString(progressRepsForPhase(baseReps, 2, overload), 1, 5);
        targetRest = baseRest + 15;
        predictedProgress = 'Readiness overload: +15% volume under controlled Phase 2 tension (1-2 RIR)';
        periodizationNote = 'Controlled progressive overload: 3s eccentric, stop 1-2 reps shy of failure.';
        break;

      case 'phase2_peak':
        targetSets = isCompound && !isEveryDay ? baseSets + 1 : baseSets;
        targetReps = bumpRepString(progressRepsForPhase(baseReps, 2, overload), 1, 5);
        targetRest = baseRest + 15;
        effectiveTargetRir = '1-2 RIR';
        predictedProgress = 'Development consolidation: crisp top-of-bracket quality at 1-2 RIR before recovery';
        periodizationNote = 'Hold 1-2 RIR ceiling; repeat load/reps rather than grinding if fatigued.';
        break;

      case 'phase3_base':
        targetSets = baseSets;
        targetReps = isCalisthenics && !isCompound
          ? bumpRepString(baseReps, 2, 10)
          : progressRepsForPhase(baseReps, 3, overload);
        targetRest = baseRest + 15;
        predictedProgress = isCalisthenics
          ? wantsSkills
            ? 'Goal-Specific Development: Explosive concentric speed & higher skill quality (1-2 RIR)'
            : 'Goal-Specific Development: Explosive concentric intent & progression mastery (1-2 RIR)'
          : 'Goal-Specific Development: High-quality compound tension (1-2 RIR, zero grinding)';
        periodizationNote = 'Goal-specific phase: explosive concentric speed, 1-2 RIR, full rest restoration.';
        break;

      case 'phase3_overload':
        targetSets = isCompound && !isEveryDay ? baseSets + 1 : baseSets;
        targetReps = isCompound
          ? progressRepsForPhase(baseReps, 3, overload)
          : bumpRepString(progressRepsForPhase(baseReps, 3, overload), 1, 5);
        targetRest = baseRest + 30;
        effectiveTargetRir = '1-2 RIR';
        predictedProgress = 'Goal-Specific Overload: Crisp heavy/skill capacity with full rest recovery (1-2 RIR)';
        periodizationNote = 'High-specificity loading: keep 1-2 RIR ceiling with full recovery between sets.';
        break;

      case 'phase3_climax':
        targetSets = baseSets;
        targetReps = bumpRepString(progressRepsForPhase(baseReps, 3, overload), 1, 5);
        targetRest = baseRest + 30;
        effectiveTargetRir = '1-2 RIR';
        predictedProgress = 'Cycle Refinement: Clean peak quality across all goals before Week 12 assessment (1-2 RIR)';
        periodizationNote = 'Maintain 1-2 RIR ceiling cleanly; prioritize movement quality over ego reps.';
        break;

      case 'taper_assessment':
      case 'taper_pr':
        targetSets = Math.max(2, baseSets - 1);
        targetReps = progressRepsForPhase(baseReps, 3, overload);
        targetRest = Math.max(baseRest + 15, baseRest);
        effectiveTargetRir = '2 RIR (Submax Assess)';
        predictedProgress = 'Safe Week 12 Assessment: Compare clean reps, load & hold control at 2 RIR vs Week 1 baseline';
        periodizationNote = 'Consolidation & assessment: reduced volume; evaluate clean reps/control at 2 RIR (no failure/1RM grinding).';
        break;

      default:
        break;
    }

    const numericSess = Number(sessionMinutes);
    const isMicroExpress = Number.isFinite(numericSess) && numericSess > 0 && numericSess <= 25;
    const isExpress = Number.isFinite(numericSess) && numericSess > 0 && numericSess <= 35;
    const hasLongSession = numericSess >= 105;
    const hasExtendedSession = numericSess >= 70;

    if (isMicroExpress) {
      targetSets = Math.min(3, targetSets);
      targetRest = Math.min(isCompound ? 90 : 60, targetRest);
      periodizationNote = `${periodizationNote} Dense 20-25 min pace (pair antagonist moves or rest 75-90s cleanly).`;
    } else if (isExpress) {
      targetSets = Math.min(isCompound ? 4 : 3, targetSets);
      targetRest = Math.min(isCompound ? 120 : 75, targetRest);
    }

    if (isEveryDay) {
      const everyDayCap = isCompound ? (hasLongSession ? 4 : 3) : 3;
      targetSets = Math.min(everyDayCap, targetSets);
    } else if (isHighFrequency) {
      const cap = isCompound
        ? (hasLongSession ? 4 : 4)
        : 3;
      targetSets = Math.min(cap, targetSets);
    } else {
      const standardCap = isCompound ? (hasLongSession ? 5 : 4) : (hasExtendedSession ? 4 : 3);
      targetSets = Math.min(standardCap, targetSets);
      targetRest = Math.min(180, targetRest);
    }
  }

  // If Kael identified an accelerated or recovery trajectory from actual workouts:
  if (trajectory === 'accelerated') {
    predictedProgress = `🎯 Kael Accelerated Target: ${predictedProgress}`;
  } else if (trajectory === 'recovering') {
    predictedProgress = `🛡️ Kael Protective Target: Regulated volume for joint integrity`;
  }

  const existingNotes = String(exercise.notes || '');
  const combinedNotes = [
    existingNotes,
    existingNotes.toLowerCase().includes(periodizationNote.toLowerCase().slice(0, 18))
      ? ''
      : periodizationNote,
  ]
    .filter(Boolean)
    .join(' • ');

  return {
    ...exercise,
    sets: targetSets,
    reps: targetReps,
    rest_seconds: targetRest,
    notes: combinedNotes,
    predicted_progress: predictedProgress,
    predicted_metrics: {
      target_rir: effectiveTargetRir,
      volume_delta,
      progression_type: overload,
      phase,
    },
    activation_cue: exercise.activation_cue || 'Brace core and maintain optimal alignment.',
  };
}

function isLowCnsDayMeta(day = {}) {
  return Boolean(
    day?.fatigue_tier === 'low_cns' ||
      /active\s+recovery|joint\s+(?:care|restoration|conditioning)|mobility\s*&\s*(?:core|technique)/i.test(
        `${day?.day_name || ''} ${day?.workout_type || ''}`
      )
  );
}

/**
 * Builds a single microcycle for a given week configuration from the baseline Week 1.
 */
export function buildSingleWeekMicrocycle(baseWeek1, config, options = {}) {
  if (!baseWeek1 || !Array.isArray(baseWeek1.days) || baseWeek1.days.length === 0) {
    throw new Error('Valid Week 1 microcycle is required to generate the week progression.');
  }

  const { weekNumber, mesoIndex, weekType, overload, predicted_focus, target_rir, volume_delta } = config;
  const trainingType = options.trainingType || 'calisthenics';
  const trajectory = options.trajectory || 'steady';
  const wantsSkills = hasLearnSkillsGoal({ trainingType, ...options });
  const resolvedDays = resolveWorkoutDays({ ...options, existingDays: baseWeek1.days });
  const prefs = parseOnboardingPreferences(options);
  const scheduleFatigue = analyzeScheduleFatigue(resolvedDays, prefs.sessionMinutes);
  const frequencyFocusTag = scheduleFatigue.isEveryDay
    ? ' · Daily Fatigue-Managed (Alternating CNS & Active Recovery)'
    : scheduleFatigue.isHighFrequency
      ? ` · ${scheduleFatigue.daysPerWeek}-Day Recovery-Balanced`
      : '';
  const enrichedPredictedFocus = `${predicted_focus}${frequencyFocusTag}`;

  if (weekNumber === 1) {
    const week1Days = baseWeek1.days.map((day) => {
      const isRecoveryDay = isLowCnsDayMeta(day);
      return {
        ...day,
        ...(isRecoveryDay ? { fatigue_tier: 'low_cns' } : {}),
        exercises: (day.exercises || []).map((ex, exIdx) =>
          calculateExerciseProgression({
            exercise: ex,
            exIndex: exIdx,
            weekConfig: config,
            trainingType,
            trajectory,
            wantsSkills,
            isHighFrequency: scheduleFatigue.isHighFrequency,
            isEveryDay: scheduleFatigue.isEveryDay,
            isRecoveryDay,
            sessionMinutes: prefs.sessionMinutes,
          })
        ),
      };
    });

    const sanitizedWeek1 = sanitizeMicrocycleExclusions(
      {
        ...baseWeek1,
        week_number: 1,
        mesocycle_index: 0,
        week_type: 'Foundation',
        predicted_focus: baseWeek1.predicted_focus || enrichedPredictedFocus,
        target_rir,
        volume_delta,
        days: week1Days,
      },
      options
    );
    return enforceRecoveryAndStimulusBalance(sanitizedWeek1, {
      ...options,
      weekConfig: config,
    });
  }

  // Build periodized days for weeks 2 through 12
  const periodizedDays = baseWeek1.days.map((day) => {
    const exercises = day.exercises || [];
    const isRest =
      day.is_rest_day ||
      exercises.length === 0 ||
      String(day.workout_type || '').toLowerCase().includes('rest') ||
      String(day.day_name || '').toLowerCase().includes('rest');

    if (isRest) {
      return {
        ...day,
        is_rest_day: true,
        workout_type: day.workout_type || 'Rest & Active Recovery',
        exercises: [],
      };
    }

    const isRecoveryDay = isLowCnsDayMeta(day);
    let workoutType = day.workout_type || 'Strength & Conditioning';

    if (overload === 'recovery') {
      workoutType = `${workoutType} (Consolidation Deload)`;
    } else if (isRecoveryDay) {
      workoutType = `${workoutType}`;
    } else if (overload === 'phase3_climax' || overload === 'phase3_overload') {
      workoutType = `${workoutType} (Goal-Specific Peak)`;
    } else if (overload === 'taper_assessment' || overload === 'taper_pr') {
      workoutType = `${workoutType} (Assessment & Consolidation)`;
    }

    const periodizedExercises = exercises.map((ex, exIndex) =>
      calculateExerciseProgression({
        exercise: ex,
        exIndex,
        weekConfig: config,
        trainingType,
        trajectory,
        wantsSkills,
        isHighFrequency: scheduleFatigue.isHighFrequency,
        isEveryDay: scheduleFatigue.isEveryDay,
        isRecoveryDay,
        sessionMinutes: prefs.sessionMinutes,
      })
    );

    return {
      ...day,
      ...(isRecoveryDay ? { fatigue_tier: 'low_cns' } : {}),
      workout_type: workoutType,
      exercises: periodizedExercises,
    };
  });

  const sanitizedPeriodized = sanitizeMicrocycleExclusions(
    {
      ...baseWeek1,
      week_number: weekNumber,
      mesocycle_index: mesoIndex,
      week_type: weekType,
      predicted_focus: enrichedPredictedFocus,
      target_rir,
      volume_delta,
      days: periodizedDays,
    },
    options
  );
  return enforceRecoveryAndStimulusBalance(sanitizedPeriodized, {
    ...options,
    weekConfig: config,
  });
}

/**
 * Builds all 12 microcycles from an initial Week 1 template with realistic predicted progression.
 */
export function build12WeekMicrocycles(baseWeek1, options = {}) {
  if (!baseWeek1 || !Array.isArray(baseWeek1.days) || baseWeek1.days.length === 0) {
    throw new Error('Valid Week 1 microcycle is required to generate the 12-week program.');
  }

  return WEEK_CONFIGS.map((config) =>
    buildSingleWeekMicrocycle(baseWeek1, config, options)
  );
}

/**
 * Generates an evidence-based, scientifically accurate Week 1 baseline template
 * tailored to training type, fitness level, and primary goals.
 * Ensures the program always builds successfully with 100% biomechanical accuracy
 * even if external AI models experience temporary latency or spike outages.
 */
function buildGoalTailoredDayExercises(
  trainingType,
  { focusAreas = {}, wantsSkills = false, skillGoals = {}, isWeights = false, isFatLossOrEndurance = false, calibration = null }
) {
  const cal = calibration || parseAthleteSkillAndStrengthCalibration({});
  const isAdvanced = cal.effectiveLevel === 'advanced' || cal.effectiveLevel === 'elite';
  const dumbbellsOnly = cal.dumbbellsOnly;

  if (isWeights || trainingType === 'weights') {
    if (focusAreas.chest) {
      return [
        {
          name: dumbbellsOnly ? 'Heavy Incline Dumbbell Press' : isAdvanced ? 'Incline Barbell Bench Press (3s Eccentric)' : 'Incline Dumbbell Press',
          sets: isAdvanced ? 4 : 3,
          reps: isAdvanced ? '6-10' : '8-12',
          rest_seconds: isAdvanced ? 120 : 90,
          notes: 'Targeted upper-chest hypertrophy with 3s eccentric control, 1-2 RIR.',
          activation_cue: 'Keep shoulder blades retracted into bench.',
        },
        {
          name: isAdvanced && !dumbbellsOnly ? 'Incline Barbell Chest Press / Pec Deck' : 'Cable Chest Fly (Mid-Height)',
          sets: 3,
          reps: isAdvanced ? '8-10' : '12-15',
          rest_seconds: isAdvanced ? 90 : 60,
          notes: 'Controlled pectoral stretch and squeeze without shoulder roll.',
          activation_cue: 'Sweep elbows together rather than locking wrists.',
        },
        {
          name: 'Chest-Supported Dumbbell Row',
          sets: 3,
          reps: isAdvanced ? '8-10' : '10-12',
          rest_seconds: 90,
          notes: 'Balance pushing volume with clean scapular retraction.',
          activation_cue: 'Pull elbows down toward hip pockets.',
        },
        {
          name: isAdvanced ? 'Strict Hanging Toes-to-Bar' : 'Hanging Knee / Leg Raises',
          sets: 3,
          reps: isAdvanced ? '10-12' : '12-15',
          rest_seconds: 60,
          notes: 'Curl pelvis smoothly without swinging.',
          activation_cue: 'Brace core tightly on every rep.',
        },
      ];
    }
    if (focusAreas.back) {
      return [
        {
          name: 'Chest-Supported Dumbbell Row',
          sets: isAdvanced ? 4 : 3,
          reps: isAdvanced ? '8-10' : '10-12',
          rest_seconds: 90,
          notes: 'Zero lower-back shear; pause 1s at peak upper-back contraction (1-2 RIR).',
          activation_cue: 'Retract shoulder blades before bending elbows.',
        },
        {
          name: dumbbellsOnly ? 'Single-Arm Dumbbell Row' : 'Heavy Neutral-Grip Lat Pulldown',
          sets: 3,
          reps: isAdvanced ? '6-10' : '10-12',
          rest_seconds: 90,
          notes: 'Full lat stretch overhead to upper-chest squeeze.',
          activation_cue: 'Keep chest tall and ribs stacked.',
        },
        {
          name: 'Standing Dumbbell Lateral Raises',
          sets: 3,
          reps: '12-15',
          rest_seconds: 60,
          notes: 'Lead with elbows in scapular plane.',
          activation_cue: 'Keep traps relaxed and neck long.',
        },
        {
          name: dumbbellsOnly ? 'Dumbbell Prone Rear Delt Fly' : 'Rope Face Pulls with External Rotation',
          sets: 3,
          reps: '15-20',
          rest_seconds: 60,
          notes: 'Rotator cuff health and posture alignment.',
          activation_cue: 'Pull toward forehead and rotate thumbs back.',
        },
      ];
    }
    if (focusAreas.arms || focusAreas.shoulders) {
      return [
        {
          name: 'Standing Dumbbell Lateral Raises',
          sets: isAdvanced ? 4 : 3,
          reps: '12-15',
          rest_seconds: 60,
          notes: 'High stimulus-to-fatigue medial delt volume (1-2 RIR).',
          activation_cue: 'Push dumbbells away from hips rather than shrugging.',
        },
        {
          name: 'Incline Dumbbell Bicep Curl',
          sets: 3,
          reps: '10-12',
          rest_seconds: 60,
          notes: 'Full biceps stretch with elbows pinned perpendicular to floor.',
          activation_cue: 'Control the 3s eccentric lowering phase.',
        },
        {
          name: dumbbellsOnly ? 'Overhead Dumbbell Triceps Extension' : 'Overhead Cable Triceps Extension',
          sets: 3,
          reps: '10-12',
          rest_seconds: 60,
          notes: 'Deep long-head triceps stretch at low joint fatigue.',
          activation_cue: 'Keep upper arms locked near ears.',
        },
        {
          name: isAdvanced ? 'Heavy Farmer / Suitcase Carry' : 'Cable Pallof Press & Core Brace',
          sets: 3,
          reps: isAdvanced ? '40s' : '12 each side',
          rest_seconds: 60,
          notes: 'Anti-rotation trunk stability with minimal CNS fatigue.',
          activation_cue: 'Squeeze glutes and brace ribcage.',
        },
      ];
    }
    return [
      {
        name: 'Incline Dumbbell Press',
        sets: 3,
        reps: isAdvanced ? '6-10' : '10-12',
        rest_seconds: 90,
        notes: 'Upper-body hypertrophy stimulus with 1-2 RIR fatigue cap.',
        activation_cue: 'Keep target muscle under tension throughout full ROM.',
      },
      {
        name: 'Chest-Supported Dumbbell Row',
        sets: 3,
        reps: isAdvanced ? '8-10' : '10-12',
        rest_seconds: 90,
        notes: 'Upper-back thickness without spinal fatigue.',
        activation_cue: 'Depress shoulder blades first.',
      },
      {
        name: 'Standing Dumbbell Lateral Raises',
        sets: 3,
        reps: '12-15',
        rest_seconds: 60,
        notes: 'Lead with elbows in scapular plane.',
        activation_cue: 'Keep traps relaxed and neck long.',
      },
      {
        name: isFatLossOrEndurance ? 'Kettlebell / Dumbbell Farmer Carry' : isAdvanced ? 'Strict Hanging Toes-to-Bar' : 'Hanging Knee / Leg Raises',
        sets: 3,
        reps: isFatLossOrEndurance ? '40s' : '12-15',
        rest_seconds: 60,
        notes: isFatLossOrEndurance
          ? 'Conditioning, grip, and core bracing under controlled heart rate.'
          : 'Curl pelvis smoothly without swinging.',
        activation_cue: 'Pack shoulders down and keep ribcage locked.',
      },
    ];
  }

  // Calisthenics / Weighted Calisthenics / Hybrid skill & focus selection — calibrated to athlete's current mastery
  const list = [];
  const isPureCal = trainingType === 'calisthenics';
  if (wantsSkills && skillGoals.muscleUp) {
    const calibratedMu = selectCalibratedSkillExercise('muscleUp', cal, false);
    if (calibratedMu) list.push(calibratedMu);
    list.push(
      isAdvanced
        ? {
            name: isPureCal ? 'Deep Ring / Parallel Bar Dips (Full ROM)' : 'Deep Weighted Parallel Bar Dips',
            sets: 3,
            reps: '5-8',
            rest_seconds: 120,
            notes: 'High-output pressing power for explosive muscle-up lockout (1-2 RIR).',
            activation_cue: 'Depress shoulders cleanly at bottom stretch.',
          }
        : {
            name: 'Straight Bar Dips (Muscle-Up Transition Lockout)',
            sets: 3,
            reps: '6-8',
            rest_seconds: 90,
            notes: 'Reinforces the top pressing phase of a strict bar muscle-up (2 RIR).',
            activation_cue: 'Lean chest gently over the bar at the bottom.',
          }
    );
  } else if (wantsSkills && (skillGoals.planche || skillGoals.handstand)) {
    const calibratedPushSkill = selectCalibratedSkillExercise(
      skillGoals.planche ? 'planche' : 'handstand',
      cal,
      false
    );
    if (calibratedPushSkill) list.push(calibratedPushSkill);
  } else if (focusAreas.chest) {
    list.push({
      name: isAdvanced
        ? isPureCal
          ? 'Ring / Deep Deficit Push-ups'
          : 'Ring / Weighted Deficit Push-ups'
        : 'Decline / Deficit Tempo Push-ups',
      sets: 3,
      reps: isAdvanced ? '8-12' : '10-14',
      rest_seconds: 90,
      notes: 'Deep chest stretch with 3s lowering, 1-2 RIR.',
      activation_cue: 'Maintain rigid hollow-body plank.',
    });
  }

  if (wantsSkills && skillGoals.frontLever) {
    const calibratedFl = selectCalibratedSkillExercise('frontLever', cal, false);
    if (calibratedFl) list.push(calibratedFl);
  } else if (focusAreas.back || list.length < 2) {
    list.push({
      name: isAdvanced
        ? isPureCal
          ? 'Strict Explosive Pull-ups (Chest-to-Bar)'
          : 'Weighted Strict Pull-ups (Full ROM)'
        : 'Neutral-Grip Pull-ups (or Inverted Rows)',
      sets: 3,
      reps: isAdvanced ? '5-8' : '8-10',
      rest_seconds: isAdvanced ? 120 : 90,
      notes: 'Clean vertical/horizontal back volume stopping 1-2 reps shy of failure.',
      activation_cue: 'Drive elbows straight toward hips.',
    });
  }

  if (list.length < 3) {
    list.push({
      name: isAdvanced
        ? isPureCal
          ? 'Ring Inverted Horizontal Rows (Feet Elevated)'
          : 'Weighted / Ring Inverted Horizontal Rows (Feet Elevated)'
        : focusAreas.shoulders
          ? 'Pike Push-ups'
          : 'Inverted Horizontal Rows',
      sets: 3,
      reps: '8-12',
      rest_seconds: 75,
      notes: 'Balanced upper hypertrophy at controlled 1-2 RIR effort.',
      activation_cue: 'Keep torso tight and neck neutral.',
    });
  }

  list.push({
    name:
      isAdvanced || (wantsSkills && skillGoals.lsit)
        ? isAdvanced
          ? 'V-Sit / Full L-Sit Compression & Dragon Flag Raises'
          : 'L-Sit on Parallettes / Floor'
        : 'Hollow Body Hold',
    sets: 3,
    reps: isAdvanced ? '15-20s / 6 reps' : wantsSkills && skillGoals.lsit ? '15-20s' : '30-40s',
    rest_seconds: 60,
    notes: 'Press lower back flat and build compression strength without systemic fatigue.',
    activation_cue: 'Posterior pelvic tilt with ribs tucked.',
  });

  return list.slice(0, 4);
}

function buildLowCnsRecoveryDay({
  weekday,
  variant = 1,
  trainingType = 'calisthenics',
  wantsSkills = false,
  skillGoals = {},
  isFatLossOrEndurance = false,
  sessionMinutes = null,
}) {
  const isWeights = trainingType === 'weights';
  const mins = Number(sessionMinutes) || 60;
  const isExtendedWindow = mins >= 105;
  const zone2RecoveryLabel =
    mins >= 165
      ? '55 min steady'
      : mins >= 135
        ? '45 min steady'
        : mins >= 105
          ? '30 min steady'
          : '20 min steady';

  if (variant === 1) {
    const baseExercises = [
      isWeights
        ? {
            name: 'Rope Face Pulls with External Rotation',
            sets: 3,
            reps: '15',
            rest_seconds: 60,
            notes: 'Light blood-flow shoulder prehab at 3 RIR — zero CNS fatigue.',
            activation_cue: 'Pin shoulder blades back smoothly.',
          }
        : {
            name: 'Active Scapular Shrugs & Dead Hang Flow',
            sets: 3,
            reps: '25-30s',
            rest_seconds: 60,
            notes: 'Decompress spine and restore overhead shoulder mobility (2-3 RIR).',
            activation_cue: 'Hang long and depress shoulder blades smoothly.',
          },
      {
        name: wantsSkills && skillGoals.handstand ? 'Wall Line & Wrist Conditioning Hold' : 'Hollow Body Hold',
        sets: 3,
        reps: '30s',
        rest_seconds: 45,
        notes: 'Clean core alignment without systemic stress (3 RIR).',
        activation_cue: 'Press lower back gently into floor and breathe calmly.',
      },
      {
        name: 'Cossack Squats / Hip 90-90 Mobility Flow',
        sets: 2,
        reps: '10 each side',
        rest_seconds: 45,
        notes: 'Promotes hip & ankle recovery for upcoming lower-body sessions.',
        activation_cue: 'Stay tall through chest and ease into end range.',
      },
      {
        name: 'Arch Body (Superman) Hold',
        sets: 3,
        reps: '30s',
        rest_seconds: 45,
        notes: 'Light posterior-chain posture balance without axial load.',
        activation_cue: 'Lift chest and thighs gently together.',
      },
    ];
    if (isExtendedWindow || isFatLossOrEndurance) {
      baseExercises.push({
        name: 'Wrist Flexor/Extensor & Thoracic Rotation Mobility',
        sets: 2,
        reps: '12-15',
        rest_seconds: 45,
        notes: 'Joint capsule nourishment and tendon blood flow at zero CNS cost.',
        activation_cue: 'Move smoothly with relaxed nasal breathing.',
      });
      baseExercises.push({
        name: 'Low-Impact Zone 2 Brisk Walk / Stationary Bike Recovery Flush',
        sets: 1,
        reps: zone2RecoveryLabel,
        rest_seconds: 30,
        notes: 'Accelerates aerobic recovery, clears soreness, and fills your training window without overtraining.',
        activation_cue: 'Maintain conversational nasal breathing cadence (~60-70% max HR).',
      });
    }
    return {
      day_name: `${weekday} - Active Recovery, Core & Joint Care`,
      workout_type: 'Active Recovery & Joint Care',
      fatigue_tier: 'low_cns',
      exercises: baseExercises,
    };
  }

  const variant2Exercises = [
    {
      name: wantsSkills ? 'Low-Fatigue Skill Alignment & Wrist Prep' : 'Band / Light Shoulder Dislocates & Scapular Slides',
      sets: 3,
      reps: '12',
      rest_seconds: 45,
      notes: 'Restores thoracic & shoulder capsule range before Monday push training (3 RIR).',
      activation_cue: 'Move slowly with ribcage tucked.',
    },
    {
      name: isWeights ? 'Hip 90-90 & Goblet Squat Mobility Pause (Light Weight)' : 'Slow Tempo Bodyweight Deep Squats (Mobility)',
      sets: 3,
      reps: '12',
      rest_seconds: 45,
      notes: 'Light synovial fluid flush for knees and hips at 3-4 RIR.',
      activation_cue: 'Control 3s descent with relaxed breathing.',
    },
    {
      name: 'Side Plank Rotation / Pallof Core Brace',
      sets: 2,
      reps: '30s each side',
      rest_seconds: 45,
      notes: 'Lateral trunk stability without lower-back compression.',
      activation_cue: 'Stack hips and lift waist upward cleanly.',
    },
    {
      name: 'Prone Thoracic & Hip Flexor Stretch Hold',
      sets: 2,
      reps: '40s',
      rest_seconds: 30,
      notes: 'Resets nervous system tone so next week starts completely fresh.',
      activation_cue: 'Long slow exhales to down-regulate heart rate.',
    },
  ];
  if (isExtendedWindow || isFatLossOrEndurance) {
    variant2Exercises.push({
      name: 'Dead Bug & Pelvic Tilt Deep Core Flow',
      sets: 3,
      reps: '12-16 total',
      rest_seconds: 45,
      notes: 'Spine-friendly core stabilization keeping fatigue low (3 RIR).',
      activation_cue: 'Keep lower back pinned gently to floor.',
    });
    variant2Exercises.push({
      name: 'Low-Impact Zone 2 Brisk Walk / Stationary Bike Recovery Flush',
      sets: 1,
      reps: zone2RecoveryLabel,
      rest_seconds: 30,
      notes: 'Conversational Zone-2 aerobic work capacity & systemic recovery flush.',
      activation_cue: 'Breathe through nose at steady comfortable rhythm.',
    });
  }

  return {
    day_name: `${weekday} - Mobility, Core & Technique Restoration`,
    workout_type: 'Active Restoration & Technique',
    fatigue_tier: 'low_cns',
    exercises: variant2Exercises,
  };
}

function buildPosteriorUnilateralDay({ weekday, trainingType, exclusions = {}, isFatLossOrEndurance = false }) {
  if (exclusions.noLegs) {
    return buildLowCnsRecoveryDay({
      weekday,
      variant: 1,
      trainingType,
      isFatLossOrEndurance,
    });
  }
  const isWeights = trainingType === 'weights' || trainingType === 'hybrid';
  return {
    day_name: `${weekday} - Posterior Chain, Unilateral & Core`,
    workout_type: 'Lower Posterior & Unilateral Balance',
    exercises: isWeights
      ? [
          {
            name: 'Bulgarian Split Squats (Controlled 2 RIR)',
            sets: 3,
            reps: '8-10 each leg',
            rest_seconds: 90,
            notes: 'Unilateral leg hypertrophy without heavy barbell spinal fatigue (2 RIR).',
            activation_cue: 'Load front heel and keep torso upright.',
          },
          {
            name: 'Single-Leg Glute Bridge / Hip Thrust',
            sets: 3,
            reps: '10-12 each leg',
            rest_seconds: 75,
            notes: 'Builds posterior chain strength cleanly at low systemic fatigue.',
            activation_cue: 'Lock pelvis level and squeeze glute at top.',
          },
          {
            name: 'Standing Single-Leg Calf Raises',
            sets: 3,
            reps: '12-15',
            rest_seconds: 45,
            notes: 'Full stretch at bottom, 1s pause at top.',
            activation_cue: 'Drive through big toe joint.',
          },
          {
            name: 'Hollow Body Hold / Dead Bug Core',
            sets: 3,
            reps: '30s',
            rest_seconds: 45,
            notes: 'Anti-extension core stability.',
            activation_cue: 'Press lower back gently into mat.',
          },
        ]
      : [
          {
            name: 'Bulgarian Split Squats',
            sets: 3,
            reps: '10-12 each leg',
            rest_seconds: 75,
            notes: 'Unilateral knee/hip strength without burnout (2 RIR).',
            activation_cue: 'Drive cleanly through front heel.',
          },
          {
            name: 'Nordic / Sliding Hamstring Curl Negatives',
            sets: 3,
            reps: '6-8',
            rest_seconds: 90,
            notes: 'High-yield hamstring resilience at low spinal fatigue.',
            activation_cue: 'Keep hips extended and brace glutes.',
          },
          {
            name: 'Single-Leg Glute Bridges',
            sets: 3,
            reps: '12-15 each leg',
            rest_seconds: 60,
            notes: 'Posterior chain balance and glute activation.',
            activation_cue: 'Avoid lower-back hyperextension.',
          },
          {
            name: 'Arch Body (Superman) Hold',
            sets: 3,
            reps: '30s',
            rest_seconds: 45,
            notes: 'Lower-back and posture endurance.',
            activation_cue: 'Lift chest and legs smoothly together.',
          },
        ],
  };
}

function classifyDayCategory(day = {}, noLegs = false) {
  if (isLowCnsDayMeta(day)) return 'recovery';
  const text = `${day?.day_name || ''} ${day?.workout_type || ''}`.toLowerCase();
  const hasLegSignals = /\blegs?\b|\blower\b|\bposterior(?:\s+chain)?\b|\bsquat|\bhinge|hamstring|glute/.test(text);
  const hasPushSignals = /\bpush\b|chest|pecs?|triceps?|handstand|planche/.test(text);
  const hasPullSignals = /\bpull\b|\bback\b|\blats?\b|biceps?|front\s+lever|muscle[\s-]?up|scapular/.test(text);
  const hasFullBodySignals = /full[\s-]*body|conditioning|skill\s+integration|skill\s+progression|weak-point|hypertrophy/.test(text);

  if (hasFullBodySignals && hasPushSignals && hasPullSignals) return 'full_body';
  if (!noLegs && hasLegSignals && !hasPushSignals && !hasPullSignals) return 'legs';
  if (hasPushSignals && !hasPullSignals) return 'push';
  if (hasPullSignals && !hasPushSignals) return 'pull';
  if (hasPushSignals && hasPullSignals) return 'upper';
  if (/\bupper\b|arms|shoulders/.test(text)) return 'upper';
  if (hasFullBodySignals) return 'full_body';
  return noLegs ? 'upper' : 'full_body';
}

function buildDurationAccessoryPool({
  category,
  trainingType = 'calisthenics',
  calibration = null,
  prefs = {},
  wantsSkills = false,
  exclusions = {},
  isFatLossOrEndurance = false,
  targetMinutes = 60,
  zone2OverrideMinutes = null,
  isHighFrequency = false,
  isEveryDay = false,
}) {
  const cal = calibration || parseAthleteSkillAndStrengthCalibration({});
  const isAdvanced = cal.effectiveLevel === 'advanced' || cal.effectiveLevel === 'elite';
  const eq = prefs.equipmentConstraints || {};
  const focusAreas = prefs.focusAreas || {};
  const isWeights = trainingType === 'weights';
  const isHybrid = trainingType === 'hybrid';
  const isWeightedCal = trainingType === 'weighted_calisthenics';
  const allowWeights = isWeights || isHybrid;
  const allowBodyweight = !isWeights || isHybrid;
  const noLegs = Boolean(exclusions.noLegs);

  const prioritized = [];
  const pushItem = (item) => {
    if (item && item.name) prioritized.push(item);
  };

  // Focus-area priority boosters (if user flagged lagging muscles)
  if ((category === 'push' || category === 'upper' || category === 'full_body') && focusAreas.chest) {
    if (allowWeights && !eq.bodyweightOnly) {
      pushItem({
        name: eq.noCablesOrMachines ? 'Incline Dumbbell Fly' : 'Low-to-High Cable Chest Fly',
        sets: 3,
        reps: '12-15',
        rest_seconds: 60,
        notes: 'High-SFR upper-chest isolation keeping shoulders packed (1-2 RIR).',
        activation_cue: 'Sweep elbows inward rather than clapping weights.',
      });
    } else {
      pushItem({
        name: isAdvanced ? 'Ring Chest Flyes (or Deep Deficit Push-ups)' : 'Deficit Push-ups with 2s Chest Pause',
        sets: 3,
        reps: isAdvanced ? '8-12' : '10-12',
        rest_seconds: 75,
        notes: 'Deep pectoral stretch under strict scapular control (1-2 RIR).',
        activation_cue: 'Squeeze pectorals hard before locking elbows.',
      });
    }
  }

  if ((category === 'pull' || category === 'upper' || category === 'full_body') && focusAreas.back) {
    if (allowWeights && !eq.bodyweightOnly && !eq.noCablesOrMachines) {
      pushItem({
        name: 'Single-Arm Iliac Cable Lat Pulldown',
        sets: 3,
        reps: '10-12 each arm',
        rest_seconds: 60,
        notes: 'Deep unilateral lat stretch with zero lower-back fatigue (1-2 RIR).',
        activation_cue: 'Drive elbow straight down toward hip pocket.',
      });
    } else {
      pushItem({
        name: isAdvanced ? 'Single-Arm Ring Row (Anti-Rotation)' : 'Wide-Grip Inverted Bodyweight Rows',
        sets: 3,
        reps: isAdvanced ? '8-10 each side' : '10-12',
        rest_seconds: 75,
        notes: 'Upper-back width and unilateral balance without spinal strain.',
        activation_cue: 'Retract shoulder blade before bending elbow.',
      });
    }
  }

  if (category === 'push') {
    if (allowWeights && !eq.bodyweightOnly) {
      pushItem({
        name: eq.noBarbell ? 'Incline Dumbbell Bench Press' : 'Incline Barbell / Dumbbell Bench Press',
        sets: 4,
        reps: isAdvanced ? '6-8' : '8-10',
        rest_seconds: 120,
        notes: 'Clavicular chest & front delt overload with 3s eccentric (1-2 RIR).',
        activation_cue: 'Retract shoulder blades firmly into bench.',
      });
      pushItem({
        name: eq.noCablesOrMachines ? 'Dumbbell Floor / Flat Chest Fly' : 'Seated Pec Deck / Cable Chest Fly',
        sets: 3,
        reps: '12-15',
        rest_seconds: 75,
        notes: 'Deep pectoral hypertrophy at low joint/CNS cost (1 RIR).',
        activation_cue: 'Keep chest proud and shoulders depressed.',
      });
      pushItem({
        name: 'Standing Dumbbell Lateral Raises',
        sets: 4,
        reps: '12-15',
        rest_seconds: 60,
        notes: 'High-SFR medial deltoid volume with 1s pause at top.',
        activation_cue: 'Lead with elbows in 30-degree scapular plane.',
      });
      pushItem({
        name: eq.noCablesOrMachines ? 'Overhead Dumbbell Triceps Extension' : 'Overhead Cable Rope Triceps Extension',
        sets: 3,
        reps: '10-12',
        rest_seconds: 60,
        notes: 'Long-head triceps stretch and lockout control (1-2 RIR).',
        activation_cue: 'Keep elbows tucked steady by temples.',
      });
      pushItem({
        name: eq.noCablesOrMachines ? 'Single-Arm Overhead Dumbbell Triceps Kickback' : 'Cross-Body Single-Arm Cable Triceps Extension',
        sets: 3,
        reps: '12-15 each arm',
        rest_seconds: 60,
        notes: 'Balances lateral & long-head triceps symmetry without elbow flare.',
        activation_cue: 'Lock upper arm angle and extend cleanly.',
      });
      pushItem({
        name: 'Band Pull-Aparts (Rear Delt & Scapular Health)',
        sets: 3,
        reps: '15-20',
        rest_seconds: 45,
        notes: 'High-SFR upper-back blood flow offsetting heavy pressing volume.',
        activation_cue: 'Sweep hands wide keeping traps relaxed.',
      });
      pushItem({
        name: eq.noCablesOrMachines ? 'Dumbbell Suitcase / Farmer Carry' : 'Cable Pallof Anti-Rotation Press',
        sets: 3,
        reps: eq.noCablesOrMachines ? '40s each side' : '12 each side',
        rest_seconds: 60,
        notes: 'Anti-rotation trunk stiffness and shoulder packing under load.',
        activation_cue: 'Keep ribs stacked square over pelvis.',
      });
    }
    if (allowBodyweight) {
      pushItem({
        name: isWeightedCal
          ? 'Weighted Ring / Deficit Push-ups'
          : isAdvanced
            ? 'Ring Pseudo-Planche Push-ups'
            : 'Elevated Pike Push-ups',
        sets: 4,
        reps: isAdvanced ? '6-10' : '8-10',
        rest_seconds: 90,
        notes: 'Secondary pressing angle targeting front delts and upper chest (1-2 RIR).',
        activation_cue: 'Maintain hollow core and full protraction at lockout.',
      });
      pushItem({
        name: isAdvanced ? 'Bodyweight Ring Chest Flyes' : 'Diamond / Close-Grip Push-ups',
        sets: 3,
        reps: '8-12',
        rest_seconds: 75,
        notes: 'Focused chest & triceps mechanical tension (1-2 RIR).',
        activation_cue: 'Keep elbows tracking cleanly at 45 degrees.',
      });
      pushItem({
        name: 'Bodyweight Ring / Bar Triceps Extensions',
        sets: 3,
        reps: '10-12',
        rest_seconds: 60,
        notes: 'Long-head triceps hypertrophy matching pressing strength.',
        activation_cue: 'Keep hips locked in straight plank throughout.',
      });
      pushItem({
        name: isAdvanced ? 'Ring Support Hold (45-Degree Turnout)' : 'Plank-to-Dip Scapular Protraction Push-ups',
        sets: 3,
        reps: isAdvanced ? '30-40s' : '12-15',
        rest_seconds: 60,
        notes: 'Straight-arm shoulder stability & serratus anterior strength.',
        activation_cue: 'Depress shoulders hard and lock elbows completely straight.',
      });
      pushItem({
        name: 'Knuckle / Wrist & Forearm Tendon Conditioning Flow',
        sets: 3,
        reps: '10-12',
        rest_seconds: 45,
        notes: 'Builds pressing wrist durability for longer high-volume sessions.',
        activation_cue: 'Control slow loading through fingertips and heels of palms.',
      });
      if (wantsSkills) {
        pushItem({
          name: isAdvanced ? 'Freestanding Handstand Wall-Tap Alignment Holds' : 'Chest-to-Wall Handstand Alignment Holds',
          sets: 3,
          reps: '25-35s',
          rest_seconds: 75,
          notes: 'Technical overhead stacking and shoulder endurance (2 RIR).',
          activation_cue: 'Push shoulders tall toward ceiling and squeeze glutes.',
        });
      }
    }
    pushItem({
      name: allowWeights && !eq.bodyweightOnly && !eq.noCablesOrMachines ? 'Rope Face Pulls with External Rotation' : 'Prone Y-T-W Scapular Raises',
      sets: 3,
      reps: '15',
      rest_seconds: 60,
      notes: 'Shoulder capsule prehab & rear-delt balance after pressing.',
      activation_cue: 'Depress shoulder blades away from ears.',
    });
    pushItem({
      name: isAdvanced ? 'Ab Wheel Rollouts (or Strict Hanging Toes-to-Bar)' : 'Hanging Leg / Knee Raises',
      sets: 3,
      reps: isAdvanced ? '8-12' : '12-15',
      rest_seconds: 60,
      notes: 'Anti-extension core strength and hollow-body reinforcement.',
      activation_cue: 'Tuck ribs toward pelvis and brace tight.',
    });
  } else if (category === 'pull') {
    if (allowWeights && !eq.bodyweightOnly) {
      pushItem({
        name: eq.noCablesOrMachines ? 'Chest-Supported Dumbbell Row' : 'Seated Cable Row (Wide Neutral Grip)',
        sets: 4,
        reps: '8-12',
        rest_seconds: 90,
        notes: 'Mid-back and rhomboid thickness with zero lower-back fatigue (1-2 RIR).',
        activation_cue: 'Retract scapulae cleanly before driving elbows back.',
      });
      pushItem({
        name: 'Single-Arm Dumbbell Row',
        sets: 3,
        reps: '8-10 each arm',
        rest_seconds: 75,
        notes: 'Unilateral lat sweep correcting side-to-side imbalances.',
        activation_cue: 'Pull dumbbell toward hip crease, not chest.',
      });
      pushItem({
        name: eq.noCablesOrMachines ? 'Chest-Supported Dumbbell Rear Delt Fly' : 'Reverse Pec Deck / Cable Rear Delt Fly',
        sets: 3,
        reps: '12-15',
        rest_seconds: 60,
        notes: 'High-SFR posterior deltoid hypertrophy.',
        activation_cue: 'Keep traps relaxed while sweeping wide.',
      });
      pushItem({
        name: eq.noCablesOrMachines ? 'Dumbbell Pullover (Straight-Arm Stretch)' : 'Straight-Arm Cable Rope Pullover',
        sets: 3,
        reps: '10-12',
        rest_seconds: 60,
        notes: 'Direct lat-isolation stretch without bicep or grip fatigue.',
        activation_cue: 'Drive elbows downward in sweeping arc keeping core tight.',
      });
      pushItem({
        name: 'Standing Incline Dumbbell Bicep Curl',
        sets: 3,
        reps: '10-12',
        rest_seconds: 60,
        notes: 'Deep biceps stretch and supination under 3s eccentric.',
        activation_cue: 'Keep upper arms pinned perpendicular to floor.',
      });
      pushItem({
        name: 'Dumbbell Hammer Curls',
        sets: 3,
        reps: '10-12',
        rest_seconds: 60,
        notes: 'Brachialis, forearm, and elbow tendon resilience.',
        activation_cue: 'Keep wrists neutral with zero torso sway.',
      });
      pushItem({
        name: 'Heavy Dumbbell Farmer Carry / Wrist Curl Finisher',
        sets: 3,
        reps: '35-45s',
        rest_seconds: 60,
        notes: 'Grip endurance, forearm hypertrophy, and upper-trap posture.',
        activation_cue: 'Pack shoulders down tall with tight abdominal brace.',
      });
    }
    if (allowBodyweight) {
      pushItem({
        name: isAdvanced ? 'Weighted / Ring Inverted Horizontal Rows (Feet Elevated)' : 'Inverted Horizontal Rows',
        sets: 4,
        reps: '8-12',
        rest_seconds: 90,
        notes: 'Horizontal pulling balance reinforcing mid-back thickness (1-2 RIR).',
        activation_cue: 'Squeeze shoulder blades hard at bar/ring contact.',
      });
      pushItem({
        name: isAdvanced ? 'Ring Pelican Curl Negatives / Bodyweight Bicep Curls' : 'Bodyweight Ring / Bar Bicep Curls',
        sets: 3,
        reps: '10-12',
        rest_seconds: 60,
        notes: 'Direct biceps & straight-arm elbow tendon conditioning.',
        activation_cue: 'Keep elbows high and control lowering speed.',
      });
      if (wantsSkills && isAdvanced) {
        pushItem({
          name: 'Straight-Arm Bar / Band Front Lever Lat Pulldowns',
          sets: 3,
          reps: '8-10',
          rest_seconds: 75,
          notes: 'Specific straight-arm lat strength supporting lever mastery.',
          activation_cue: 'Keep arms locked straight and depress scapulae hard.',
        });
      }
      pushItem({
        name: 'Wide-Grip Ring / Band Rear-Delt High Pulls',
        sets: 3,
        reps: '12-15',
        rest_seconds: 60,
        notes: 'Targeted posterior delt & mid-trap hypertrophy.',
        activation_cue: 'Flared elbows high toward ear line with control.',
      });
      pushItem({
        name: 'Active Scapular Pull-up Shrugs',
        sets: 3,
        reps: '10-12',
        rest_seconds: 60,
        notes: 'Lower-trap activation and overhead shoulder durability.',
        activation_cue: 'Pull chest upward without bending elbows.',
      });
      pushItem({
        name: 'Dead Hang & Forearm Grip Conditioning',
        sets: 3,
        reps: '30-45s',
        rest_seconds: 60,
        notes: 'Grip longevity and thoracic decompression.',
        activation_cue: 'Wrap thumbs actively and keep ribs tucked.',
      });
    }
    pushItem({
      name: isAdvanced ? 'Strict Hanging Toes-to-Bar' : 'Hollow Body Hold',
      sets: 3,
      reps: isAdvanced ? '8-12' : '30-40s',
      rest_seconds: 60,
      notes: 'Anterior core compression finishing pulling work cleanly.',
      activation_cue: 'Curl pelvis smoothly without momentum swing.',
    });
    pushItem({
      name: 'Side Plank Rotation / Oblique Pallof Brace',
      sets: 3,
      reps: '30s each side',
      rest_seconds: 45,
      notes: 'Lateral core endurance stabilizing anti-rotation during heavy pulls.',
      activation_cue: 'Stack hips cleanly without dropping bottom waist.',
    });
  } else if (category === 'legs' && !noLegs) {
    if (allowWeights && !eq.bodyweightOnly) {
      pushItem({
        name: eq.noCablesOrMachines ? 'Dumbbell Romanian Deadlift (RDL)' : 'Seated or Lying Leg Curl',
        sets: 4,
        reps: '10-12',
        rest_seconds: 90,
        notes: 'Direct knee-flexion hamstring hypertrophy with zero axial spine fatigue.',
        activation_cue: 'Control a slow 3s return without hips lifting.',
      });
      pushItem({
        name: eq.noCablesOrMachines ? 'Heel-Elevated Dumbbell Goblet Squat' : 'Leg Extension (Controlled Pause)',
        sets: 3,
        reps: '12-15',
        rest_seconds: 75,
        notes: 'Targeted quadriceps isolation with minimal systemic fatigue (1-2 RIR).',
        activation_cue: 'Pause 1s at peak knee extension.',
      });
      pushItem({
        name: 'Dumbbell Walking Lunges',
        sets: 3,
        reps: '16 total',
        rest_seconds: 75,
        notes: 'Unilateral glute, quad, and hip stability stimulus.',
        activation_cue: 'Keep torso upright and drive through front heel.',
      });
      pushItem({
        name: 'Glute Bridges / Barbell Hip Thrusts',
        sets: 3,
        reps: '10-12',
        rest_seconds: 90,
        notes: 'Maximal glute lockout strength protecting the lumbar spine.',
        activation_cue: 'Posterior pelvic tilt at full hip extension.',
      });
      pushItem({
        name: 'Dumbbell Step-Ups (Controlled 2s Eccentric)',
        sets: 3,
        reps: '10 each leg',
        rest_seconds: 75,
        notes: 'Unilateral glute & VMO knee tracking capacity.',
        activation_cue: 'Do not push off back foot; drive solely via lead heel.',
      });
      pushItem({
        name: 'Seated Bent-Knee Soleus Calf Raises',
        sets: 3,
        reps: '15-20',
        rest_seconds: 45,
        notes: 'Balances straight-knee calf work by targeting the soleus cleanly.',
        activation_cue: 'Hold 2s stretch at bottom of every rep.',
      });
    }
    if (allowBodyweight) {
      pushItem({
        name: isAdvanced ? 'Bulgarian Split Squats (3s Tempo)' : 'Walking Lunges',
        sets: 4,
        reps: isAdvanced ? '10 each leg' : '16-20 total',
        rest_seconds: 75,
        notes: 'Unilateral leg balance and quad/glute hypertrophy (1-2 RIR).',
        activation_cue: 'Load front foot evenly and keep knee tracking over toes.',
      });
      pushItem({
        name: isAdvanced ? 'Nordic Hamstring Curl Negatives' : 'Single-Leg Glute Bridges',
        sets: 3,
        reps: isAdvanced ? '5-6' : '12 each leg',
        rest_seconds: 90,
        notes: 'Hamstring strength and knee-tendon resilience.',
        activation_cue: 'Brace glutes hard to avoid hamstring cramping at bottom.',
      });
      pushItem({
        name: 'Cossack Squats (Adductor & Hip Mobility Strength)',
        sets: 3,
        reps: '8-10 each side',
        rest_seconds: 60,
        notes: 'Frontal-plane hip strength, adductor flexibility, and ankle mobility.',
        activation_cue: 'Keep planted heel flat and chest tall.',
      });
      pushItem({
        name: 'Copenhagen Adductor Plank Hold',
        sets: 3,
        reps: '25-30s each side',
        rest_seconds: 60,
        notes: 'Groin/adductor durability & pelvic stability for squats and sprints.',
        activation_cue: 'Keep hips lifted straight and squeeze inner thigh smoothly.',
      });
    }
    pushItem({
      name: allowWeights && !eq.bodyweightOnly ? 'Standing Calf Raises' : 'Single-Leg Calf Raises',
      sets: 4,
      reps: '12-15',
      rest_seconds: 60,
      notes: 'Full stretch pause at bottom, strong drive through big toe ball.',
      activation_cue: 'Avoid bouncing at bottom stretch.',
    });
    pushItem({
      name: 'Tibialis Wall Raises (Shin & Knee Protection)',
      sets: 3,
      reps: '15-20',
      rest_seconds: 45,
      notes: 'Balances lower-leg pull/push strength and protects patellar tendon.',
      activation_cue: 'Pull toes high toward shins with pause at top.',
    });
    pushItem({
      name:
        isWeights && !eq.bodyweightOnly
          ? eq.noCablesOrMachines
            ? 'Decline Weighted Sit-ups / Hanging Leg Raises'
            : 'Cable Rope Crunch (or Hanging Leg Raises)'
          : isAdvanced
            ? 'Dragon Flag Negatives'
            : 'Dead Bug Core Control',
      sets: 3,
      reps: isWeights ? '12-15' : isAdvanced ? '6-8' : '12-16 total',
      rest_seconds: 60,
      notes: 'Spine-friendly core bracing stabilizing lower-body lifting.',
      activation_cue: isWeights ? 'Flex thoracic spine smoothly keeping hips steady.' : 'Pin lower back down cleanly.',
    });
  } else if (category === 'recovery') {
    const recoveryZone2Mins =
      zone2OverrideMinutes
        ? `${zone2OverrideMinutes} min steady`
        : targetMinutes >= 165
          ? '55 min steady'
          : targetMinutes >= 135
            ? '45 min steady'
            : targetMinutes >= 105
              ? '30 min steady'
              : '20 min steady';
    if (targetMinutes >= 70) {
      pushItem({
        name: 'Low-Impact Zone 2 Brisk Walk / Stationary Bike Flush',
        sets: 1,
        reps: recoveryZone2Mins,
        rest_seconds: 30,
        notes: 'Aerobic recovery flush boosting cardiovascular fitness without soreness or CNS fatigue.',
        activation_cue: 'Keep heart rate steady at conversational nasal pace (~60-70% max HR).',
      });
    }
    pushItem({
      name: allowWeights && !eq.noCablesOrMachines && !eq.bodyweightOnly ? 'Rope Face Pulls with External Rotation' : 'Band / Light Shoulder Dislocates & Scapular Slides',
      sets: 3,
      reps: '12-15',
      rest_seconds: 45,
      notes: 'Gentle blood flow for rotator cuff & thoracic posture (3 RIR).',
      activation_cue: 'Keep neck relaxed and shoulder blades gliding smoothly.',
    });
    pushItem({
      name: 'World\'s Greatest Stretch & Thoracic Openers',
      sets: 2,
      reps: '8 each side',
      rest_seconds: 45,
      notes: 'Restores hip flexor, thoracic, and hamstring mobility without fatigue.',
      activation_cue: 'Move smoothly with calm nasal breaths.',
    });
    pushItem({
      name: 'Dead Bug Core Control',
      sets: 3,
      reps: '12-16 total',
      rest_seconds: 45,
      notes: 'Deep core & pelvic control at zero spinal load (3 RIR).',
      activation_cue: 'Exhale steadily while keeping lower back pinned flat.',
    });
    pushItem({
      name: 'Wrist Flexor/Extensor & Forearm Prehab Flow',
      sets: 2,
      reps: '12-15',
      rest_seconds: 45,
      notes: 'Builds joint resilience for pressing and bar/ring work.',
      activation_cue: 'Control gentle end-range pressure.',
    });
    pushItem({
      name: 'Deep Ankle & Hip-Capsular 90/90 Mobility Flow',
      sets: 2,
      reps: '6 each side',
      rest_seconds: 45,
      notes: 'Restores hip internal/external rotation without tissue fatigue.',
      activation_cue: 'Sit tall without rounding lumbar spine.',
    });
    if (targetMinutes < 70) {
      pushItem({
        name: 'Low-Impact Zone 2 Brisk Walk / Stationary Bike Flush',
        sets: 1,
        reps: '15 min steady',
        rest_seconds: 30,
        notes: 'Aerobic recovery flush boosting cardiovascular fitness without soreness.',
        activation_cue: 'Keep heart rate steady at conversational nasal pace.',
      });
    }
  } else {
    // 'upper' or 'full_body'
    if (allowWeights && !eq.bodyweightOnly) {
      pushItem({
        name: 'Incline Dumbbell Bench Press',
        sets: 4,
        reps: isAdvanced ? '6-10' : '8-12',
        rest_seconds: 90,
        notes: 'Balanced upper-chest & shoulder overload (1-2 RIR).',
        activation_cue: 'Set bench 30 degrees and retract shoulder blades.',
      });
      pushItem({
        name: 'Chest-Supported Dumbbell Row',
        sets: 4,
        reps: '8-12',
        rest_seconds: 90,
        notes: 'High-SFR upper-back hypertrophy without lumbar fatigue.',
        activation_cue: 'Pinch shoulder blades together at top.',
      });
      pushItem({
        name: 'Standing Dumbbell Lateral Raises',
        sets: 3,
        reps: '12-15',
        rest_seconds: 60,
        notes: 'Medial deltoid width with zero systemic burnout.',
        activation_cue: 'Lead with elbows and depress traps.',
      });
      pushItem({
        name: eq.noCablesOrMachines ? 'Chest-Supported Dumbbell Rear Delt Fly' : 'Rope Face Pulls with External Rotation',
        sets: 3,
        reps: '15',
        rest_seconds: 60,
        notes: 'Upper-back posture & shoulder prehab balance.',
        activation_cue: 'Lead smoothly with thumbs back.',
      });
      pushItem({
        name: 'Standing Incline Dumbbell Bicep Curl',
        sets: 3,
        reps: '10-12',
        rest_seconds: 60,
        notes: 'Direct biceps stretch and peak contraction.',
        activation_cue: 'Keep elbows pinned steady beside torso.',
      });
      pushItem({
        name: eq.noCablesOrMachines ? 'Overhead Dumbbell Triceps Extension' : 'Triceps Cable Rope Pushdowns',
        sets: 3,
        reps: '10-12',
        rest_seconds: 60,
        notes: 'Clean triceps isolation balancing pressing strength.',
        activation_cue: 'Lock upper arms in place.',
      });
      pushItem({
        name: 'Dumbbell Hammer Curls',
        sets: 3,
        reps: '10-12',
        rest_seconds: 60,
        notes: 'Brachialis & forearm durability across extended training blocks.',
        activation_cue: 'Zero body swing; keep wrists neutral.',
      });
    } else {
      pushItem({
        name: isAdvanced ? 'Ring / Deficit Push-ups' : 'Decline / Tempo Push-ups',
        sets: 4,
        reps: '8-12',
        rest_seconds: 90,
        notes: 'Controlled horizontal push strength & hypertrophy (1-2 RIR).',
        activation_cue: 'Squeeze glutes and brace hollow body.',
      });
      pushItem({
        name: 'Inverted Horizontal Rows',
        sets: 4,
        reps: '8-12',
        rest_seconds: 90,
        notes: 'Balances pushing strength with mid-back development.',
        activation_cue: 'Pull chest toward bar/rings cleanly.',
      });
      pushItem({
        name: 'Elevated Pike Push-ups',
        sets: 3,
        reps: '6-10',
        rest_seconds: 90,
        notes: 'Vertical shoulder strength & overhead lockout stability.',
        activation_cue: 'Elevate shoulders tall at top lockout.',
      });
      pushItem({
        name: 'Bodyweight Ring / Bar Triceps Extensions',
        sets: 3,
        reps: '10-12',
        rest_seconds: 60,
        notes: 'Long-head triceps hypertrophy finishing pressing block cleanly.',
        activation_cue: 'Maintain rigid plank.',
      });
      pushItem({
        name: 'Bodyweight Ring / Bar Bicep Curls',
        sets: 3,
        reps: '10-12',
        rest_seconds: 60,
        notes: 'Elbow flexor strength & tendon conditioning.',
        activation_cue: 'Keep elbows elevated.',
      });
      pushItem({
        name: 'Prone Y-T-W Scapular Raises',
        sets: 3,
        reps: '12-15',
        rest_seconds: 60,
        notes: 'Rear delts & lower-trap joint resilience.',
        activation_cue: 'Pull shoulders away from ears.',
      });
    }
    if (!noLegs && category === 'other' && !isHighFrequency && !isEveryDay) {
      pushItem({
        name: allowWeights && !eq.bodyweightOnly ? 'Bulgarian Split Squats' : 'Bulgarian Split Squats / Cossack Squats',
        sets: 3,
        reps: '8-10 each leg',
        rest_seconds: 75,
        notes: 'Unilateral lower-body strength & hip balance.',
        activation_cue: 'Drive smoothly through front heel.',
      });
      pushItem({
        name: allowWeights && !eq.bodyweightOnly ? 'Standing Calf Raises' : 'Single-Leg Calf Raises',
        sets: 3,
        reps: '12-15',
        rest_seconds: 60,
        notes: 'Lower-leg ankle stiffness & stretch-pause hypertrophy.',
        activation_cue: 'Full 1s pause at bottom stretch.',
      });
    }
    pushItem({
      name: isAdvanced ? 'Ab Wheel Rollouts (or Strict Hanging Toes-to-Bar)' : 'Hollow Body Hold',
      sets: 3,
      reps: isAdvanced ? '8-12' : '30-40s',
      rest_seconds: 60,
      notes: 'Anti-extension core stability finishing session cleanly.',
      activation_cue: 'Keep lower back flat and core braced.',
    });
    pushItem({
      name: 'Side Plank Rotation / Pallof Core Brace',
      sets: 3,
      reps: '30s each side',
      rest_seconds: 45,
      notes: 'Lateral core stability balancing whole-body loading.',
      activation_cue: 'Keep hips stacked cleanly.',
    });
  }

  // Conditioning / aerobic work-capacity finisher scaled dynamically to session window without raising resistance fatigue
  if (category !== 'recovery') {
    const cardioDurationLabel = zone2OverrideMinutes
      ? `${zone2OverrideMinutes} min steady`
      : targetMinutes >= 165
        ? '45 min steady'
        : targetMinutes >= 135
          ? '35 min steady'
          : targetMinutes >= 105
            ? '20-25 min steady'
            : isFatLossOrEndurance
              ? '15-20 min steady'
              : '12 min steady';
    pushItem({
      name:
        isFatLossOrEndurance || allowWeights
          ? eq.noCablesOrMachines
            ? 'Zone 2 Brisk Walk / Low-Impact Conditioning Finisher'
            : 'Zone 2 Incline Walk / Bike / Conditioning Finisher'
          : 'Shadow Conditioning / Mobility Cooldown Flow',
      sets: 1,
      reps: cardioDurationLabel,
      rest_seconds: 30,
      notes: 'Low-fatigue Zone 2 work capacity to build endurance and recover efficiently without overtraining.',
      activation_cue: 'Maintain smooth rhythm and controlled nasal breathing.',
    });
  }

  return prioritized.filter((candidate) => {
    if (!candidate?.name) return false;
    if (!wantsSkills && isCalisthenicsSkillExercise(candidate.name)) return false;
    return !isExerciseUnsafeForAthlete(candidate.name, exclusions, { ...prefs, trainingType });
  });
}

/**
 * Ensures EVERY training day (whether AI-generated or deterministic baseline) matches
 * the athlete's real session duration budget (e.g., 30m express vs 60m standard vs 120m 2-hour workout)
 * by scaling primary working sets/rests and adding purposeful, non-redundant accessories,
 * unilateral work, joint prehab, and core/conditioning finishers.
 */
export function calibrateMicrocycleToSessionDuration(microcycle, options = {}) {
  if (!microcycle || !Array.isArray(microcycle.days) || microcycle.days.length === 0) {
    return microcycle;
  }

  const combinedText = [
    options.requirements,
    options.training_requirements,
    options.goalDescription,
    options.primary_goal,
    options.goal,
    options.equipment,
    options.available_equipment,
    options.currentSkills,
    options.current_skills,
    options.notes,
  ]
    .filter(Boolean)
    .join(' ');

  const exclusions = detectUserExclusions(combinedText);
  const prefs = parseOnboardingPreferences(options);
  const calibration = parseAthleteSkillAndStrengthCalibration(options);
  const resolvedDays = resolveWorkoutDays({ ...options, existingDays: microcycle.days });
  const scheduleFatigue = analyzeScheduleFatigue(resolvedDays, prefs.sessionMinutes);
  const volumeTarget = computeSessionVolumeTarget({
    sessionMinutes: prefs.sessionMinutes,
    level: calibration.effectiveLevel,
    scheduleFatigue,
  });

  const trainingType = options.trainingType || 'calisthenics';
  const wantsSkills = hasLearnSkillsGoal({ trainingType, ...options });
  const goalsText = [
    ...(Array.isArray(options.fitnessGoals) ? options.fitnessGoals : []),
    ...(Array.isArray(options.weightGoals) ? options.weightGoals : []),
    options.goalDescription || '',
    options.requirements || '',
  ]
    .join(' ')
    .toLowerCase();
  const isFatLossOrEndurance = /lose_weight|improve_endurance|endurance|fat\s*loss|cut|lean/.test(
    goalsText
  );

  const preSanitized = sanitizeMicrocycleExclusions(microcycle, {
    ...options,
    skipDayRenaming: true,
  });

  const calibratedDays = preSanitized.days.map((day) => {
    const isRest =
      day?.is_rest_day ||
      (String(day?.workout_type || '').toLowerCase().includes('rest') &&
        (!Array.isArray(day?.exercises) || day.exercises.length === 0));
    if (isRest) return day;

    const isRecovery = isLowCnsDayMeta(day);
    let exercises = Array.isArray(day?.exercises) ? day.exercises.map((e) => ({ ...e })) : [];

    // 1. Express & compact session density trim (preserve compound performance rest intervals!)
    if (prefs.sessionMinutes && prefs.sessionMinutes <= 25) {
      if (exercises.length > 3) exercises = exercises.slice(0, 3);
      if (!isRecovery) {
        exercises = exercises.map((ex, idx) => ({
          ...ex,
          sets: Math.min(3, Math.max(2, Number(ex.sets) || 3)),
          rest_seconds: Math.max(idx === 0 ? 75 : 60, Math.min(idx === 0 ? 90 : 75, Number(ex.rest_seconds) || 75)),
          notes:
            idx < 2 && !String(ex.notes || '').toLowerCase().includes('superset')
              ? `${ex.notes ? `${ex.notes} ` : ''}High-density 20-25 min pace (antagonist alternating sets or crisp 75-90s rest).`.trim()
              : ex.notes,
        }));
      }
    } else if (prefs.sessionMinutes && prefs.sessionMinutes <= 35) {
      if (exercises.length > 4) exercises = exercises.slice(0, 4);
      if (!isRecovery) {
        exercises = exercises.map((ex, idx) => ({
          ...ex,
          sets: Math.min(idx === 0 ? 4 : 3, Math.max(2, Number(ex.sets) || 3)),
          rest_seconds: Math.max(idx < 2 ? 90 : 60, Math.min(idx < 2 ? 120 : 75, Number(ex.rest_seconds) || 90)),
        }));
      }
    } else if (prefs.sessionMinutes && prefs.sessionMinutes <= 48) {
      if (exercises.length > 5) exercises = exercises.slice(0, 5);
    }

    // 2. Tune working sets & rest periods proportionally without exceeding frequency recovery caps
    if (!isRecovery && volumeTarget.targetMinutes >= 70) {
      exercises = exercises.map((ex, idx) => {
        const curSets = Math.max(1, Number(ex.sets) || 3);
        const curRest = Math.max(45, Number(ex.rest_seconds) || 60);
        const isTimedZone = /\bmin\b/i.test(String(ex.reps || ''));
        if (isTimedZone) return ex;

        let targetSets = curSets;
        let targetRest = curRest;
        if (idx < 2) {
          targetSets = Math.max(curSets, volumeTarget.compoundSets);
          targetRest = Math.max(
            curRest,
            volumeTarget.targetMinutes >= 135 ? 165 : volumeTarget.targetMinutes >= 105 ? 150 : 120
          );
        } else if (idx < 4) {
          targetSets = Math.max(curSets, volumeTarget.secondarySets);
          targetRest = Math.max(curRest, volumeTarget.targetMinutes >= 135 ? 120 : 90);
        }
        const safeCap =
          idx < 2
            ? scheduleFatigue.maxSetsPerCompound
            : scheduleFatigue.maxSetsPerAccessory;
        return {
          ...ex,
          sets: Math.min(safeCap, targetSets),
          rest_seconds: Math.min(180, targetRest),
        };
      });
    } else if (!isRecovery && volumeTarget.targetMinutes >= 50) {
      exercises = exercises.map((ex, idx) => {
        const curSets = Math.max(1, Number(ex.sets) || 3);
        const safeCap =
          idx < 2
            ? scheduleFatigue.maxSetsPerCompound
            : scheduleFatigue.maxSetsPerAccessory;
        if (idx === 0 && curSets < volumeTarget.compoundSets) {
          return {
            ...ex,
            sets: Math.min(safeCap, volumeTarget.compoundSets),
            rest_seconds: Math.max(Number(ex.rest_seconds) || 90, 120),
          };
        }
        return {
          ...ex,
          sets: /\bmin\b/i.test(String(ex.reps || '')) ? curSets : Math.min(safeCap, curSets),
        };
      });
    }

    // 3. Append complementary non-duplicate exercises until duration & exercise count match the athlete's budget
    const minNeeded = isRecovery ? volumeTarget.recoveryExercises : volumeTarget.minExercises;
    const maxAllowed = isRecovery ? volumeTarget.recoveryExercises : volumeTarget.maxExercises;
    const targetDurationMin = isRecovery
      ? volumeTarget.recoveryMinutes
      : Math.round(volumeTarget.targetMinutes * 0.88);

    const category = isRecovery ? 'recovery' : classifyDayCategory(day, exclusions.noLegs);
    const pool = buildDurationAccessoryPool({
      category,
      trainingType,
      calibration,
      prefs,
      wantsSkills,
      exclusions,
      isFatLossOrEndurance,
      targetMinutes: volumeTarget.targetMinutes,
      zone2OverrideMinutes: isRecovery ? volumeTarget.recoveryZone2Minutes : volumeTarget.zone2Minutes,
      isHighFrequency: scheduleFatigue.isHighFrequency,
      isEveryDay: scheduleFatigue.isEveryDay,
    });

    const MOVEMENT_MODIFIER_WORDS = new Set([
      'standing',
      'seated',
      'lying',
      'heavy',
      'strict',
      'elevated',
      'feet',
      'foot',
      'deficit',
      'weighted',
      'bodyweight',
      'ring',
      'rings',
      'cable',
      'rope',
      'dumbbell',
      'barbell',
      'kettlebell',
      'band',
      'assisted',
      'controlled',
      'tempo',
      'paused',
      'pause',
      'optional',
      'full',
      'rom',
      'slow',
      'eccentric',
      'with',
      'and',
      'or',
      'on',
      'under',
      'bar',
      'table',
      'floor',
      'flat',
      'deep',
      'neutral',
      'grip',
      'wide',
      'close',
      'single',
      'arm',
      'leg',
      'external',
      'rotation',
    ]);

    const normalizeMovementText = (raw = '') =>
      String(raw || '')
        .toLowerCase()
        .replace(/[-/]/g, ' ')
        .replace(/\bpush\s+ups?\b/g, 'pushup')
        .replace(/\bpull\s+ups?\b/g, 'pullup')
        .replace(/\bchin\s+ups?\b/g, 'chinup')
        .replace(/\braises\b/g, 'raise')
        .replace(/\bcurls\b/g, 'curl')
        .replace(/\brows\b/g, 'row')
        .replace(/\bflyes\b|\bflies\b/g, 'fly')
        .replace(/\bsquats\b/g, 'squat')
        .replace(/\blunges\b/g, 'lunge')
        .replace(/\bholds\b/g, 'hold')
        .replace(/\bpresses\b/g, 'press')
        .replace(/\bextensions\b/g, 'extension')
        .replace(/\bpushdowns\b/g, 'pushdown')
        .replace(/\bdips\b/g, 'dip')
        .replace(/\bshrugs\b/g, 'shrug')
        .replace(/\bbridges\b/g, 'bridge')
        .replace(/\bthrusts\b/g, 'thrust')
        .replace(/\bdeadlifts\b/g, 'deadlift')
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    const extractMovementEssence = (raw = '') => {
      const noParens = String(raw || '').replace(/\([^)]*\)/g, ' ');
      return normalizeMovementText(noParens)
        .split(' ')
        .filter((w) => w && !MOVEMENT_MODIFIER_WORDS.has(w))
        .join(' ');
    };

    const MOVEMENT_PATTERN_TAGS = [
      ['lateral_raise', /\blateral\s+raise\b/],
      ['incline_press', /\bincline\b.*\bpress\b/],
      ['pike_pushup', /\bpike\b.*\bpushup\b/],
      ['inverted_row', /\binverted\b.*\b(?:row|pullup)\b/],
      ['rear_delt_fly', /\brear\s+delt\s+fly\b|\breverse\s+pec\s+deck\b/],
      ['face_pull', /\bface\s+pull\b/],
      ['band_pull_apart', /\bband\s+pull\s*apart\b/],
      ['pullover', /\bpullover\b/],
      ['farmer_carry', /\bfarmer\b.*\bcarry\b|\bsuitcase\b.*\bcarry\b/],
      ['pallof', /\bpallof\b/],
      ['chest_fly', /\b(?:chest|pectoral|pec)\s+fly\b|\bpec\s+deck\b/],
      ['overhead_triceps_ext', /\boverhead\b.*\btriceps?\s+extension\b/],
      ['cross_body_triceps_ext', /\bcross\s+body\b.*\btriceps?\b/],
      ['triceps_pushdown', /\btriceps?\b.*\bpushdown\b/],
      ['bicep_curl', /\bbicep\s+curl\b|\bpelican\s+curl\b/],
      ['hammer_curl', /\bhammer\s+curl\b/],
      ['toes_to_bar', /\btoes\s+to\s+bar\b/],
      ['hanging_leg_raise', /\bhanging\b.*\bleg\s+raise\b|\bhanging\s+knee\b/],
      ['ab_wheel', /\bab\s+wheel\b/],
      ['hollow_body', /\bhollow\s+body\b/],
      ['dead_bug', /\bdead\s+bug\b/],
      ['dragon_flag', /\bdragon\s+flag\b/],
      ['standing_calf_raise', /\b(?:standing|single[\s-]?leg)\s+calf\s+raise\b/],
      ['soleus_calf_raise', /\bsoleus\b.*\bcalf\s+raise\b|\bseated.*calf\s+raise\b/],
      ['tibialis', /\btibialis\b/],
      ['copenhagen', /\bcopenhagen\b/],
      ['step_up', /\bstep\s*up\b/],
      ['bulgarian_split_squat', /\bbulgarian\s+split\s+squat\b/],
      ['nordic_curl', /\bnordic\b.*\bcurl\b/],
      ['rdl', /\bromanian\s+deadlift\b|\brdl\b/],
      ['glute_bridge', /\bglute\s+bridge\b|\bhip\s+thrust\b/],
      ['walking_lunge', /\bwalking\s+lunge\b/],
      ['scapular_pull', /\bscapular\s+(?:pullup|shrug)\b/],
      ['dead_hang', /\bdead\s+hang\b/],
      ['zone_2', /\bzone\s*2\b/],
    ];

    const getMovementTags = (raw = '') => {
      const normalized = normalizeMovementText(raw);
      const tags = [];
      for (const [tag, regex] of MOVEMENT_PATTERN_TAGS) {
        if (regex.test(normalized)) tags.push(tag);
      }
      return tags;
    };

    const existingList = exercises
      .map((e) => String(e?.name || '').trim())
      .filter(Boolean);
    const usedNames = new Set(existingList.map((n) => n.toLowerCase()));
    const usedEssences = new Set(existingList.map((n) => extractMovementEssence(n)).filter(Boolean));
    const usedTags = new Set(existingList.flatMap((n) => getMovementTags(n)));

    const hasExerciseCollision = (candidateName = '') => {
      const norm = candidateName.trim().toLowerCase();
      if (!norm || usedNames.has(norm)) return true;

      const essence = extractMovementEssence(candidateName);
      if (essence && usedEssences.has(essence)) return true;
      for (const existingEssence of usedEssences) {
        if (
          essence.length >= 8 &&
          existingEssence.length >= 8 &&
          (existingEssence.includes(essence) || essence.includes(existingEssence))
        ) {
          return true;
        }
      }

      const candidateTags = getMovementTags(candidateName);
      if (candidateTags.some((tag) => usedTags.has(tag))) return true;

      return false;
    };

    const getEstMins = () => estimateDayDurationMinutes({ ...day, exercises });
    const countHardSetsInDay = () =>
      exercises.reduce((sum, ex) => sum + (classifyExercisePattern(ex).isHardResistance ? Number(ex?.sets) || 0 : 0), 0);
    const dailyHardCap = volumeTarget.maxHardResistanceSets || scheduleFatigue.maxHardSetsPerSession || 20;

    const hasZone2Already = exercises.some((ex) => /\bmin(?:utes?)?\b/i.test(String(ex?.reps || '')));
    const zone2Candidate = pool.find((item) => /\bmin(?:utes?)?\b/i.test(String(item?.reps || '')));
    const shouldAppendZone2 = Boolean(!isRecovery && volumeTarget.zone2Minutes > 0 && zone2Candidate && !hasZone2Already);
    const strengthPool = shouldAppendZone2 ? pool.filter((item) => item !== zone2Candidate) : pool;
    const strengthMaxAllowed = shouldAppendZone2 ? Math.max(1, maxAllowed - 1) : maxAllowed;

    for (const candidate of strengthPool) {
      const belowMinCount = exercises.length < (shouldAppendZone2 ? Math.max(1, minNeeded - 1) : minNeeded);
      const belowTargetMins = getEstMins() < targetDurationMin && exercises.length < strengthMaxAllowed;
      if (!belowMinCount && !belowTargetMins) break;
      if (exercises.length >= strengthMaxAllowed) break;
      if (hasExerciseCollision(candidate.name)) continue;

      const candMeta = classifyExercisePattern(candidate);
      const candSets = Math.min(scheduleFatigue.maxSetsPerAccessory, Math.max(1, Number(candidate.sets) || 3));
      if (candMeta.isHardResistance && countHardSetsInDay() + candSets > dailyHardCap) {
        // Skip adding extra fatiguing resistance movements once the session hard-set cap is reached;
        // still allow zero-fatigue prehab, core stability, mobility, or aerobic work to fill duration safely!
        continue;
      }

      usedNames.add(candidate.name.trim().toLowerCase());
      const addedEssence = extractMovementEssence(candidate.name);
      if (addedEssence) usedEssences.add(addedEssence);
      for (const tag of getMovementTags(candidate.name)) usedTags.add(tag);
      exercises.push({ ...candidate, sets: candMeta.isHardResistance ? candSets : candidate.sets });
    }

    if (shouldAppendZone2 && exercises.length < maxAllowed && !hasExerciseCollision(zone2Candidate.name)) {
      usedNames.add(zone2Candidate.name.trim().toLowerCase());
      for (const tag of getMovementTags(zone2Candidate.name)) usedTags.add(tag);
      exercises.push({ ...zone2Candidate });
    }

    // 4. Fill extended 1.5–3h windows safely via phosphocreatine rest + Zone-2 aerobic extension (NOT junk failure sets!)
    if (!isRecovery && volumeTarget.targetMinutes >= 90 && getEstMins() < targetDurationMin) {
      if (countHardSetsInDay() < dailyHardCap - 1) {
        for (let i = 0; i < Math.min(2, exercises.length) && getEstMins() < targetDurationMin; i++) {
          const isTimedZone = /\bmin\b/i.test(String(exercises[i]?.reps || ''));
          if (isTimedZone) continue;
          const cap = scheduleFatigue.maxSetsPerCompound;
          const currentSets = Number(exercises[i]?.sets) || 3;
          if (currentSets < cap && countHardSetsInDay() < dailyHardCap) {
            exercises[i] = { ...exercises[i], sets: currentSets + 1 };
          }
        }
      }
      if (volumeTarget.targetMinutes >= 135 && getEstMins() < targetDurationMin) {
        for (let i = 0; i < Math.min(4, exercises.length) && getEstMins() < targetDurationMin; i++) {
          const isTimedZone = /\bmin\b/i.test(String(exercises[i]?.reps || ''));
          if (isTimedZone) continue;
          const curRest = Number(exercises[i]?.rest_seconds) || 60;
          if (curRest < (i < 2 ? 180 : 120)) {
            exercises[i] = {
              ...exercises[i],
              rest_seconds: i < 2 ? 180 : 120,
            };
          }
        }
      }
    }

    return {
      ...day,
      exercises,
    };
  });

  let finalized = sanitizeMicrocycleExclusions(
    {
      ...microcycle,
      days: calibratedDays,
    },
    options
  );

  // Calibrate Week 1 reps/loads using recorded Movement Maxes & recent live workout inputs
  if (Number(finalized?.week_number || 1) <= 1) {
    finalized = applyBaselineCalibrationsToMicrocycle(finalized, options);
  }

  // Strictly enforce non-overtraining MRV limits, 48-72h adjacent muscle recovery spacing,
  // axial spine protection, and good MEV stimulus across ALL days and splits
  return enforceRecoveryAndStimulusBalance(finalized, options);
}

function tailorDaysToScheduleAndGoals(days, options = {}, prefs = {}) {
  const workoutDays = resolveWorkoutDays({ ...options, existingDays: days });
  const targetCount = workoutDays.length;
  const scheduleFatigue = analyzeScheduleFatigue(workoutDays, prefs.sessionMinutes);
  const trainingType = options.trainingType || 'calisthenics';
  const wantsSkills = hasLearnSkillsGoal({ trainingType, ...options });
  const goalsText = [
    ...(Array.isArray(options.fitnessGoals) ? options.fitnessGoals : []),
    ...(Array.isArray(options.weightGoals) ? options.weightGoals : []),
    options.goalDescription || '',
    options.currentSkills || '',
    options.requirements || '',
  ]
    .join(' ')
    .toLowerCase();

  const skillGoals = {
    muscleUp: /muscle[\s-]*up/.test(goalsText),
    handstand: /handstand|\bhspu\b/.test(goalsText),
    frontLever: /front[\s-]*lever/.test(goalsText),
    planche: /planche/.test(goalsText),
    lsit: /[lv][\s-]*sit/.test(goalsText),
  };

  const isStrengthFocused = /get_stronger|gain_strength|strength|power/.test(goalsText);
  const isFatLossOrEndurance = /lose_weight|improve_endurance|endurance|fat\s*loss|cut|lean/.test(
    goalsText
  );
  const ageNum = Number(options.age);
  const isMasters = Number.isFinite(ageNum) && ageNum >= 45;
  const focusAreas = prefs.focusAreas || {};
  const exclusions = prefs.exclusions || {};

  const eq = prefs.equipmentConstraints || {};

  // Adjust rep/rest cadence and caps cleanly to reflect goals, age, and frequency fatigue
  // CRITICAL: NEVER slash rest periods on heavy compounds or skills for fat-loss/endurance goals!
  let tunedDays = days.map((day) => ({
    ...day,
    exercises: (day.exercises || []).map((ex, idx) => {
      let updated = { ...ex };
      if (scheduleFatigue.isEveryDay) {
        const cap = idx < 2 ? scheduleFatigue.maxSetsPerCompound : scheduleFatigue.maxSetsPerAccessory;
        updated.sets = Math.min(cap, Math.max(2, Number(updated.sets) || 3));
      } else if (scheduleFatigue.isHighFrequency) {
        const cap = idx < 2 ? scheduleFatigue.maxSetsPerCompound : scheduleFatigue.maxSetsPerAccessory;
        updated.sets = Math.min(cap, Math.max(2, Number(updated.sets) || 3));
      }
      if (!String(ex.reps || '').includes('min') && idx < 2) {
        updated.rest_seconds = Math.max(Number(ex.rest_seconds) || 120, isStrengthFocused ? 150 : 120);
      }
      if (isMasters) {
        updated.notes = `${updated.notes || ''} Smooth joint control (2-3 RIR).`.trim();
      }
      return updated;
    }),
  }));

  const calibration = parseAthleteSkillAndStrengthCalibration(options);

  // Inject EVERY requested skill progression into fresh slots (never hiding Muscle-Up behind Front Lever, etc.)
  if (
    wantsSkills &&
    (skillGoals.muscleUp || skillGoals.handstand || skillGoals.frontLever || skillGoals.planche)
  ) {
    const pushDayIdx = 0;
    const pullDayIdx = trainingType === 'calisthenics' ? 2 : 1;
    const skillDayIdx = 3;

    if (skillGoals.handstand && tunedDays[pushDayIdx]?.exercises?.[0]) {
      const calibratedHs = selectCalibratedSkillExercise('handstand', calibration, scheduleFatigue.isEveryDay, eq);
      if (calibratedHs) {
        tunedDays[pushDayIdx].exercises[0] = calibratedHs;
      }
    }
    if (skillGoals.planche && tunedDays[pushDayIdx]?.exercises) {
      const calibratedPlanche = selectCalibratedSkillExercise('planche', calibration, scheduleFatigue.isEveryDay, eq);
      if (calibratedPlanche) {
        if (!skillGoals.handstand) {
          tunedDays[pushDayIdx].exercises[0] = calibratedPlanche;
        } else if (tunedDays[skillDayIdx]?.exercises?.[0]) {
          tunedDays[skillDayIdx].exercises[0] = calibratedPlanche;
        } else {
          tunedDays[pushDayIdx].exercises.splice(1, 0, calibratedPlanche);
        }
      }
    }

    if (skillGoals.frontLever && tunedDays[pullDayIdx]?.exercises?.[0]) {
      const calibratedFl = selectCalibratedSkillExercise('frontLever', calibration, scheduleFatigue.isEveryDay, eq);
      if (calibratedFl) {
        tunedDays[pullDayIdx].exercises[0] = calibratedFl;
      }
    }
    if (skillGoals.muscleUp && tunedDays[pullDayIdx]?.exercises) {
      const calibratedMu = selectCalibratedSkillExercise('muscleUp', calibration, scheduleFatigue.isEveryDay, eq);
      if (calibratedMu) {
        if (!skillGoals.frontLever) {
          tunedDays[pullDayIdx].exercises[0] = calibratedMu;
        } else {
          tunedDays[pullDayIdx].exercises.splice(1, 0, calibratedMu);
        }
      }
    }
  }

  // Adapt split count (1 to 7 exact days) with zero overlapping fatigue on 5-7 day schedules
  if (targetCount === 1) {
    const pick = (dIdx, exIdx = 0) => tunedDays[dIdx]?.exercises?.[exIdx];
    const combo = [pick(0, 0), pick(1, 0), pick(2, 0), pick(3, 0)].filter(Boolean);
    tunedDays = [
      {
        day_name: `${workoutDays[0]} - Full Body Strength & Conditioning`,
        workout_type: 'Full Body Total Stimulus',
        exercises: combo.length >= 3 ? combo : tunedDays[0]?.exercises || [],
      },
    ];
  } else if (targetCount === 2) {
    const upperCombo = [
      tunedDays[0]?.exercises?.[0],
      tunedDays[trainingType === 'calisthenics' ? 2 : 1]?.exercises?.[0],
      tunedDays[0]?.exercises?.[1],
      tunedDays[trainingType === 'calisthenics' ? 2 : 1]?.exercises?.[1],
    ].filter(Boolean);
    const lowerCoreCombo = [
      tunedDays[trainingType === 'calisthenics' ? 1 : 2]?.exercises?.[0],
      tunedDays[trainingType === 'calisthenics' ? 1 : 2]?.exercises?.[1],
      tunedDays[3]?.exercises?.[0],
      tunedDays[3]?.exercises?.[tunedDays[3]?.exercises?.length - 1],
    ].filter(Boolean);
    tunedDays = [
      {
        day_name: `${workoutDays[0]} - Upper Body Strength & Control`,
        workout_type: 'Upper Body Compound Focus',
        exercises: upperCombo.length >= 3 ? upperCombo : tunedDays[0]?.exercises || [],
      },
      {
        day_name: `${workoutDays[1]} - Lower Body, Conditioning & Core`,
        workout_type: 'Lower Body & Core',
        exercises: lowerCoreCombo.length >= 3 ? lowerCoreCombo : tunedDays[2]?.exercises || [],
      },
    ];
  } else if (targetCount === 3) {
    tunedDays = tunedDays.slice(0, 3);
  } else if (targetCount === 4) {
    // Reorder Push -> Pull -> Legs -> Skill/Full Body when training calisthenics so push/pull/legs stay balanced
    if (trainingType === 'calisthenics' && tunedDays.length >= 4) {
      tunedDays = [tunedDays[0], tunedDays[2], tunedDays[1], tunedDays[3]];
    }
  } else if (targetCount >= 5) {
    const pushDay = tunedDays[0];
    const pullDay = tunedDays[trainingType === 'calisthenics' ? 2 : 1];
    const legsDay = tunedDays[trainingType === 'calisthenics' ? 1 : 2];

    const focusLabel = focusAreas.chest
      ? 'Chest & Push Hypertrophy'
      : focusAreas.back
        ? 'Back & Pulling Width'
        : focusAreas.arms
          ? 'Arms & Upper Conditioning'
          : focusAreas.shoulders
            ? 'Shoulders & Overhead Stability'
            : wantsSkills
              ? 'Skill Mastery & Core Control'
              : isFatLossOrEndurance
                ? 'Metabolic Conditioning & Upper Focus'
                : 'Weak-Point Hypertrophy & Core';

    const weakPointDay = {
      day_name: `${workoutDays[4]} - ${focusLabel}`,
      workout_type: focusLabel,
      exercises: buildGoalTailoredDayExercises(trainingType, {
        focusAreas,
        wantsSkills,
        skillGoals,
        isWeights: trainingType === 'weights',
        isFatLossOrEndurance,
        calibration,
      }),
    };

    if (targetCount === 5) {
      tunedDays = [
        pushDay,
        pullDay,
        legsDay,
        tunedDays[3],
        weakPointDay,
      ];
    } else if (targetCount === 6) {
      // 6-day split inserts a dedicated Low-CNS Recovery/Mobility/Core day mid-week before hitting secondary Upper & Posterior days
      const lowCnsMidDay = buildLowCnsRecoveryDay({
        weekday: workoutDays[3],
        variant: 1,
        trainingType,
        wantsSkills,
        skillGoals,
        isFatLossOrEndurance,
        sessionMinutes: prefs.sessionMinutes,
      });
      const posteriorDay = buildPosteriorUnilateralDay({
        weekday: workoutDays[5],
        trainingType,
        exclusions,
        isFatLossOrEndurance,
      });
      tunedDays = [
        pushDay,
        pullDay,
        legsDay,
        lowCnsMidDay,
        weakPointDay,
        posteriorDay,
      ];
    } else {
      // 7-day EVERY DAY split: strict muscle spacing + 2 non-consecutive Low-CNS Active Recovery/Joint-Care days
      const lowCnsMidDay = buildLowCnsRecoveryDay({
        weekday: workoutDays[3],
        variant: 1,
        trainingType,
        wantsSkills,
        skillGoals,
        isFatLossOrEndurance,
        sessionMinutes: prefs.sessionMinutes,
      });
      const posteriorDay = buildPosteriorUnilateralDay({
        weekday: workoutDays[5],
        trainingType,
        exclusions,
        isFatLossOrEndurance,
      });
      const lowCnsEndDay = buildLowCnsRecoveryDay({
        weekday: workoutDays[6],
        variant: 2,
        trainingType,
        wantsSkills,
        skillGoals,
        isFatLossOrEndurance,
        sessionMinutes: prefs.sessionMinutes,
      });
      tunedDays = [
        pushDay,
        pullDay,
        legsDay,
        lowCnsMidDay,
        weakPointDay,
        posteriorDay,
        lowCnsEndDay,
      ];
    }
  }

  return applyWorkoutDayNames({ days: tunedDays }, workoutDays).days;
}

export function buildScientificBaselineWeekOne(options = {}) {
  const trainingType = options.trainingType || 'calisthenics';
  const calibration = parseAthleteSkillAndStrengthCalibration(options);
  const level = calibration.effectiveLevel;
  const isBeginner = level === 'beginner';
  const isElite = level === 'elite';
  const isAdvanced = level === 'advanced' || isElite;
  const wantsSkills = hasLearnSkillsGoal({ trainingType, ...options });
  const prefs = parseOnboardingPreferences(options);
  const dumbbellsOnly = calibration.dumbbellsOnly;

  let baseWeek;

  if (trainingType === 'weights') {
    baseWeek = {
      week_number: 1,
      mesocycle_index: 0,
      week_type: 'Foundation',
      predicted_focus: `Movement Baseline (${level}): Calibrated compound loading, tempo & progressive overload.`,
      target_rir: isAdvanced ? '1-2 RIR' : '2-3 RIR',
      volume_delta: 'Baseline (100%)',
      days: [
        {
          day_name: 'Day 1 - Upper Push Strength & Hypertrophy',
          workout_type: 'Upper Body Push',
          exercises: [
            {
              name: dumbbellsOnly
                ? isAdvanced
                  ? 'Heavy Flat Dumbbell Press (1-Second Pause)'
                  : 'Flat Dumbbell Bench Press'
                : isElite
                  ? 'Competition Pause Barbell Bench Press'
                  : isAdvanced
                    ? 'Heavy Barbell Bench Press (Controlled Pause)'
                    : 'Barbell Bench Press',
              sets: isBeginner ? 3 : 4,
              reps: isBeginner ? '8-10' : isElite ? '4-6' : isAdvanced ? '5-7' : '6-8',
              rest_seconds: isAdvanced ? 150 : 120,
              notes: isAdvanced
                ? 'Heavy primary press tailored to your lifting background: controlled 2-3s eccentric, brief pause on chest, 1-2 RIR.'
                : 'Retract scapulae into bench, 3s eccentric, leave 1-2 RIR to manage CNS fatigue and accelerate strength gains.',
              activation_cue: 'Pack lats and maintain unbroken leg drive.',
            },
            {
              name: dumbbellsOnly
                ? 'Incline Dumbbell Press'
                : isAdvanced
                  ? 'Incline Barbell Bench Press (Controlled Pause)'
                  : 'Incline Dumbbell Press',
              sets: 3,
              reps: isAdvanced ? '6-8' : '8-10',
              rest_seconds: isAdvanced ? 120 : 90,
              notes: isAdvanced
                ? 'High-tension upper chest overload at 1-2 RIR with strict full range.'
                : 'Set bench at 30 degrees. Focus on clavicular chest contraction at the apex (1-2 RIR).',
              activation_cue: 'Keep elbows tucked at 45-degree angle.',
            },
            {
              name: dumbbellsOnly
                ? 'Seated Heavy Dumbbell Shoulder Press'
                : isAdvanced
                  ? 'Standing Overhead Barbell Press (Strict)'
                  : 'Standing Overhead Barbell Press',
              sets: 3,
              reps: isBeginner ? '8-10' : '5-8',
              rest_seconds: 120,
              notes: 'Squeeze glutes and brace core. Press vertical path overhead, 1-2 RIR to protect shoulder stabilizers.',
              activation_cue: 'Lock ribcage down to prevent lumbar hyperextension.',
            },
            {
              name: 'Dumbbell Lateral Raises',
              sets: isAdvanced ? 4 : 3,
              reps: '12-15',
              rest_seconds: 60,
              notes: 'Lead with elbows, slight forward lean in scapular plane.',
              activation_cue: 'Depress traps and isolate medial deltoids.',
            },
            {
              name: dumbbellsOnly ? 'Overhead Dumbbell Triceps Extension' : 'Triceps Cable Rope Pushdowns',
              sets: 3,
              reps: '10-12',
              rest_seconds: 60,
              notes: 'Full stretch and controlled squeeze at lockout.',
              activation_cue: 'Keep upper arms pinned steady.',
            },
          ],
        },
        {
          day_name: 'Day 2 - Upper Pull & Scapular Stability',
          workout_type: 'Upper Body Pull',
          exercises: [
            {
              name: isBeginner
                ? 'Chest-Supported Dumbbell Row'
                : dumbbellsOnly
                  ? 'Heavy Single-Arm Dumbbell Row'
                  : isAdvanced
                    ? 'Heavy Pendlay / Barbell Bent-Over Row'
                    : 'Barbell Bent-Over Row',
              sets: isBeginner ? 3 : 4,
              reps: isAdvanced ? '5-8' : '8-10',
              rest_seconds: isAdvanced ? 150 : 120,
              notes: 'Pull cleanly with zero momentum bounce, 1-2 RIR for maximal upper-back tension.',
              activation_cue: 'Initiate pull through scapular retraction.',
            },
            {
              name: dumbbellsOnly
                ? 'Heavy Dumbbell Pullover (Straight-Arm Stretch)'
                : isAdvanced
                  ? 'Heavy Neutral-Grip Lat Pulldown'
                  : 'Neutral-Grip Lat Pulldown',
              sets: isAdvanced ? 4 : 3,
              reps: isAdvanced ? '6-8' : '8-10',
              rest_seconds: isAdvanced ? 120 : 90,
              notes: 'Drive elbows down to waist, achieve full lat stretch at apex (1-2 RIR).',
              activation_cue: 'Depress shoulder blades before bending elbows.',
            },
            {
              name: 'Chest-Supported Dumbbell Rear Delt Fly',
              sets: 3,
              reps: '12-15',
              rest_seconds: 60,
              notes: 'Prone on 30-degree incline, sweep dumbbells out wide in arc.',
              activation_cue: 'Squeeze posterior delts without shrugging neck.',
            },
            {
              name: 'Standing Incline Dumbbell Bicep Curl',
              sets: 3,
              reps: '10-12',
              rest_seconds: 60,
              notes: 'Supinate wrists at top for peak bicep contraction.',
              activation_cue: 'Keep upper arms strictly perpendicular to floor.',
            },
            {
              name: dumbbellsOnly ? 'Dumbbell Prone Y-T-W Scapular Raises' : 'Rope Face Pulls with External Rotation',
              sets: 3,
              reps: '15-20',
              rest_seconds: 60,
              notes: 'Rotator cuff resilience and rear-shoulder balance.',
              activation_cue: 'Activate lower traps and rhomboids.',
            },
          ],
        },
        {
          day_name: 'Day 3 - Lower Body & Posterior Chain',
          workout_type: 'Lower Body Strength',
          exercises: [
            {
              name: dumbbellsOnly
                ? isAdvanced
                  ? 'Heavy Dumbbell Bulgarian Split Squat (Deficit)'
                  : 'Dumbbell Goblet Squats'
                : isElite
                  ? 'Heavy Barbell Back Squat (Competition Depth)'
                  : isAdvanced
                    ? 'Heavy Barbell Back Squat'
                    : 'Barbell Back Squat',
              sets: isBeginner ? 3 : 4,
              reps: isBeginner ? '8-10' : isElite ? '4-6' : isAdvanced ? '5-6' : '6-8',
              rest_seconds: isAdvanced ? 180 : 150,
              notes: 'Controlled descent with upright brace, 1-2 RIR to drive lower-body strength safely.',
              activation_cue: 'Screw feet into floor and spread the knees.',
            },
            {
              name: dumbbellsOnly
                ? 'Heavy Dumbbell Romanian Deadlift (RDL)'
                : isElite
                  ? 'Deficit / Heavy Barbell Romanian Deadlift (RDL)'
                  : 'Romanian Deadlift (RDL)',
              sets: isAdvanced ? 4 : 3,
              reps: isAdvanced ? '6-8' : '8-10',
              rest_seconds: 120,
              notes: 'Hinge hips back, flat spine, 1-2 RIR to load hamstrings without lower-back breakdown.',
              activation_cue: 'Keep load tight against legs and lats engaged.',
            },
            {
              name: 'Bulgarian Split Squats',
              sets: 3,
              reps: '8-10',
              rest_seconds: 90,
              notes: 'Rear foot elevated on bench, drop back knee straight down with control.',
              activation_cue: 'Load front heel and glute continuously.',
            },
            {
              name: 'Standing Calf Raises',
              sets: 4,
              reps: '12-15',
              rest_seconds: 60,
              notes: '2-second pause in full stretch, explosive drive to toes.',
              activation_cue: 'Push straight through big toe ball of foot.',
            },
          ],
        },
        {
          day_name: 'Day 4 - Upper Hypertrophy & Core Strength',
          workout_type: 'Upper & Core Power',
          exercises: [
            {
              name: 'Dumbbell Arnold Press',
              sets: 3,
              reps: isAdvanced ? '6-8' : '8-10',
              rest_seconds: 90,
              notes: 'Rotate cleanly from chest to vertical lockout at 1-2 RIR.',
              activation_cue: 'Maintain neutral spine throughout press.',
            },
            {
              name: 'Incline Dumbbell Chest Fly',
              sets: 3,
              reps: '10-12',
              rest_seconds: 75,
              notes: 'Deep pectoral stretch with slight elbow bend, hug tree at apex.',
              activation_cue: 'Focus on chest squeeze, not hand collision.',
            },
            {
              name: dumbbellsOnly ? 'Chest-Supported Dumbbell Row' : 'Seated Cable Row (Close-Grip V-Bar)',
              sets: 3,
              reps: '10-12',
              rest_seconds: 75,
              notes: 'Keep torso upright, pull handle cleanly to navel.',
              activation_cue: 'Banish shoulder elevation; pin lats down.',
            },
            {
              name: isAdvanced ? 'Weighted Hanging Toes-to-Bar / Leg Raises' : 'Hanging Leg / Knee Raises',
              sets: 3,
              reps: isAdvanced ? '10-12' : '12-15',
              rest_seconds: 60,
              notes: 'Roll pelvis upward toward ribs rather than swinging hips.',
              activation_cue: 'Posterior pelvic tilt with hollow abdominal brace.',
            },
          ],
        },
      ],
    };
  } else if (trainingType === 'weighted_calisthenics') {
    const eq = prefs.equipmentConstraints || {};
    const hsExercise = wantsSkills ? selectCalibratedSkillExercise('handstand', calibration, false, eq) : null;
    const flExercise = wantsSkills && (calibration.wantsFrontLever || isAdvanced) ? selectCalibratedSkillExercise('frontLever', calibration, false, eq) : null;
    const plancheExercise = wantsSkills && calibration.wantsPlanche ? selectCalibratedSkillExercise('planche', calibration, false, eq) : null;
    const muExercise = wantsSkills && (calibration.wantsMuscleUp || isAdvanced) ? selectCalibratedSkillExercise('muscleUp', calibration, false, eq) : null;

    baseWeek = {
      week_number: 1,
      mesocycle_index: 0,
      week_type: 'Foundation',
      predicted_focus: `Movement Baseline (${level}): Calibrated weighted calisthenics strength, skill mastery & progressive overload.`,
      target_rir: isAdvanced ? '1-2 RIR' : '2-3 RIR',
      volume_delta: 'Baseline (100%)',
      days: [
        {
          day_name: 'Day 1 - Weighted Push Strength',
          workout_type: 'Weighted Push & Scapular Control',
          exercises: [
            plancheExercise || hsExercise || {
              name: isElite ? 'Heavy Weighted Parallel Bar Dips (Top Set + Backoff)' : 'Weighted Parallel Bar Dips',
              sets: 4,
              reps: isBeginner ? '6-8' : isElite ? '4-6' : '5-6',
              rest_seconds: isAdvanced ? 150 : 120,
              notes: 'Slight forward lean, full controlled depth, 1-2 RIR to protect shoulders and maximize pressing power.',
              activation_cue: 'Depress scapulae actively and lock core into hollow body.',
            },
            ...(plancheExercise || hsExercise
              ? [
                  {
                    name: 'Weighted Parallel Bar Dips',
                    sets: isAdvanced ? 4 : 3,
                    reps: isBeginner ? '6-8' : '5-6',
                    rest_seconds: 150,
                    notes: 'Heavy weighted vertical-ish push overload at 1-2 RIR.',
                    activation_cue: 'Depress scapulae actively and lock core.',
                  },
                ]
              : [
                  {
                    name: isAdvanced ? 'Strict Wall / Parallette Handstand Push-ups' : 'Elevated Pike Push-ups',
                    sets: 3,
                    reps: isAdvanced ? '5-8' : '6-8',
                    rest_seconds: isAdvanced ? 120 : 90,
                    notes: 'Overhead pressing power aligned with your strength level (1-2 RIR).',
                    activation_cue: 'Active shoulder elevation at top lockout.',
                  },
                ]),
            {
              name: isAdvanced ? 'Weighted Ring Push-ups / Deep Deficit Weighted Push-ups' : 'Weighted Push-ups (Plate on Back)',
              sets: 3,
              reps: '8-10',
              rest_seconds: 90,
              notes: 'Chest touches floor every rep, full protraction at top (1-2 RIR).',
              activation_cue: 'Push ground away to engage serratus anterior.',
            },
            {
              name: isAdvanced ? 'Strict Hanging Toes-to-Bar / Weighted Leg Raises' : 'Hanging Strict Knee/Toes to Bar',
              sets: 3,
              reps: '8-10',
              rest_seconds: 60,
              notes: 'Dead stop hang between reps with zero momentum swing.',
              activation_cue: 'Posterior pelvic tilt; compress lower abs.',
            },
          ],
        },
        {
          day_name: 'Day 2 - Weighted Pull Strength',
          workout_type: 'Weighted Pull & Lat Activation',
          exercises: [
            flExercise || muExercise || {
              name: isElite ? 'Heavy Weighted Strict Pull-ups (Streetlifting Comp Cadence)' : 'Weighted Strict Pull-ups',
              sets: 4,
              reps: isBeginner ? '5-6' : '4-5',
              rest_seconds: 150,
              notes: 'Full dead hang to chin clearly cleared over bar. 1-2 RIR to build raw strength without elbow fatigue.',
              activation_cue: 'Drive elbows down into back pockets.',
            },
            ...(flExercise || muExercise
              ? [
                  {
                    name: 'Weighted Strict Pull-ups',
                    sets: 4,
                    reps: isBeginner ? '5-6' : '4-5',
                    rest_seconds: 150,
                    notes: 'Primary loaded vertical pulling strength after skill work (1-2 RIR).',
                    activation_cue: 'Drive elbows down into back pockets.',
                  },
                ]
              : [
                  {
                    name: isAdvanced ? 'Heavy Neutral-Grip Weighted Chin-ups' : 'Neutral-Grip Weighted Chin-ups',
                    sets: 3,
                    reps: isAdvanced ? '5-6' : '6-8',
                    rest_seconds: 120,
                    notes: 'Focus on eccentric control for 3 seconds on the descent.',
                    activation_cue: 'Full bicep and lat engagement at top apex.',
                  },
                ]),
            {
              name: isAdvanced ? 'Weighted Front-Lever / Rings Inverted Horizontal Rows' : 'Weighted Inverted Horizontal Rows',
              sets: 3,
              reps: '8-10',
              rest_seconds: 90,
              notes: 'Heels on box or floor, pull rings/bar cleanly to lower sternum.',
              activation_cue: 'Pinch shoulder blades hard at peak squeeze.',
            },
            {
              name: isAdvanced ? 'Weighted Scapular Pull-ups & Straight-Arm Pulldowns' : 'Active Scapular Pull-up Shrugs',
              sets: 3,
              reps: '8-12',
              rest_seconds: 60,
              notes: 'Keep arms locked straight, depress strongly via lower traps.',
              activation_cue: 'Isolate lower and middle trapezius recruitment.',
            },
          ],
        },
        {
          day_name: 'Day 3 - Lower Body & Core Power',
          workout_type: 'Leg Strength & Posterior Chain',
          exercises: [
            {
              name: isAdvanced ? 'Weighted Pistol Squats (or Weighted Split Squats)' : 'Weighted Bulgarian Split Squats / Cossack Squats',
              sets: 4,
              reps: isAdvanced ? '5-8' : '8-10',
              rest_seconds: isAdvanced ? 150 : 120,
              notes: 'Deep squat with upright torso and strong bracing (1-2 RIR).',
              activation_cue: 'Brace abdominal wall hard before descending.',
            },
            {
              name: isAdvanced ? 'Weighted Bulgarian Split Squats' : 'Bulgarian Split Squats',
              sets: 3,
              reps: '8-10',
              rest_seconds: 90,
              notes: 'Controlled descent to parallel, drive through forward heel.',
              activation_cue: 'Stabilize pelvic hips to prevent knee caving.',
            },
            {
              name: isAdvanced ? 'Full / Band-Assisted Nordic Hamstring Curls' : 'Nordic Hamstring Curl Negatives',
              sets: 3,
              reps: '5-6',
              rest_seconds: 120,
              notes: 'Controlled hamstring tension through full hip-extended range.',
              activation_cue: 'Fire glutes and hamstrings continuously.',
            },
            {
              name: isAdvanced ? 'Full Dragon Flags' : 'Dragon Flag Negatives / Tucked Hold',
              sets: 3,
              reps: '5-8',
              rest_seconds: 90,
              notes: 'Pivot on upper shoulders, lower rigid straight torso with control.',
              activation_cue: 'Total body tension from glutes to abdominals.',
            },
          ],
        },
        wantsSkills
          ? {
              day_name: 'Day 4 - Skill Integration & Secondary Volume',
              workout_type: 'Skill & Joint Resilience',
              exercises: [
                hsExercise ||
                  flExercise ||
                  plancheExercise ||
                  muExercise || {
                    name: isAdvanced ? 'Freestanding Handstand Balance & Press Work' : 'Chest-to-Wall Handstand Hold',
                    sets: 4,
                    reps: isAdvanced ? '20-35s' : '30s',
                    rest_seconds: 90,
                    notes: 'High-precision skill work stopped cleanly before balance/form breaks.',
                    activation_cue: 'Posterior pelvic tilt, elevate shoulders tall.',
                  },
                {
                  name: isAdvanced ? 'Weighted Ring Dips (Turnout at Lockout)' : 'Ring Dips (Turnout at Lockout)',
                  sets: 3,
                  reps: '6-8',
                  rest_seconds: 90,
                  notes: 'Turn rings out 45 degrees at top for serratus and chest activation.',
                  activation_cue: 'Keep rings tucked close against torso.',
                },
                {
                  name: isAdvanced ? 'V-Sit / Full L-Sit Compression Hold on Parallettes' : 'L-Sit on Parallel Bars or Floor',
                  sets: 3,
                  reps: '15-20s',
                  rest_seconds: 60,
                  notes: 'Lock knees, point toes forward, depress shoulders.',
                  activation_cue: 'Fire hip flexors and quad lockouts.',
                },
              ],
            }
          : {
              day_name: 'Day 4 - Upper Hypertrophy & Core Strength',
              workout_type: 'Hypertrophy & Joint Resilience',
              exercises: [
                {
                  name: isAdvanced ? 'Weighted Ring Dips (Turnout at Lockout)' : 'Ring Dips (Turnout at Lockout)',
                  sets: 4,
                  reps: '6-8',
                  rest_seconds: 90,
                  notes: 'Turn rings out at top for deep chest and triceps activation, 1-2 RIR.',
                  activation_cue: 'Keep rings tucked close against torso.',
                },
                {
                  name: 'Weighted / Decline Deficit Push-ups',
                  sets: 3,
                  reps: '8-12',
                  rest_seconds: 90,
                  notes: 'Control 3s lowering, drive explosively to full lockout, 1-2 RIR.',
                  activation_cue: 'Push ground away to engage serratus anterior.',
                },
                {
                  name: isAdvanced ? 'Weighted Ring / Inverted Bodyweight Rows' : 'Feet-Elevated Inverted Bodyweight Rows',
                  sets: 3,
                  reps: '8-12',
                  rest_seconds: 75,
                  notes: 'Pull lower chest to bar or rings with strict body line.',
                  activation_cue: 'Pinch shoulder blades together at peak squeeze.',
                },
                {
                  name: isAdvanced ? 'Ab Wheel Rollouts (Standing / Weighted)' : 'Hollow Body Hold',
                  sets: 3,
                  reps: isAdvanced ? '8-10' : '30s',
                  rest_seconds: 60,
                  notes: 'Anti-extension core strength with rigid posterior pelvic tilt.',
                  activation_cue: 'Tuck pelvis and lock ribs down.',
                },
              ],
            },
      ],
    };
  } else if (trainingType === 'hybrid') {
    const eq = prefs.equipmentConstraints || {};
    const hsExercise = wantsSkills ? selectCalibratedSkillExercise('handstand', calibration, false, eq) : null;
    const flExercise = wantsSkills && (calibration.wantsFrontLever || isAdvanced) ? selectCalibratedSkillExercise('frontLever', calibration, false, eq) : null;
    const plancheExercise = wantsSkills && calibration.wantsPlanche ? selectCalibratedSkillExercise('planche', calibration, false, eq) : null;
    const muExercise = wantsSkills && (calibration.wantsMuscleUp || isAdvanced) ? selectCalibratedSkillExercise('muscleUp', calibration, false, eq) : null;

    baseWeek = {
      week_number: 1,
      mesocycle_index: 0,
      week_type: 'Foundation',
      predicted_focus: `Movement Baseline (${level}): Calibrated hybrid skill, calisthenics & barbell/dumbbell overload.`,
      target_rir: isAdvanced ? '1-2 RIR' : '2-3 RIR',
      volume_delta: 'Baseline (100%)',
      days: [
        {
          day_name: wantsSkills
            ? 'Day 1 - Calisthenics Skill + Upper Push'
            : 'Day 1 - Bodyweight Push + Upper Hypertrophy',
          workout_type: wantsSkills
            ? 'Skill & Upper Push Strength'
            : 'Calisthenics & Weight Push Strength',
          exercises: [
            wantsSkills
              ? plancheExercise ||
                hsExercise || {
                  name: isAdvanced ? 'Freestanding Handstand Hold & Slow HSPU Work' : 'Wall-Assisted Handstand Balance',
                  sets: 4,
                  reps: isAdvanced ? '20-35s' : '30s',
                  rest_seconds: 90,
                  notes: 'Skill practice first while CNS is fresh. Stop 2-3s before breakdown to manage fatigue.',
                  activation_cue: 'Claw floor with fingertips to control balance.',
                }
              : {
                  name: dumbbellsOnly
                    ? isAdvanced
                      ? 'Heavy Flat Dumbbell Press (1s Pause)'
                      : 'Flat Dumbbell Bench Press'
                    : isAdvanced
                      ? 'Heavy Barbell Bench Press (Controlled Pause)'
                      : 'Flat Barbell Bench Press',
                  sets: 4,
                  reps: isAdvanced ? '5-7' : '8-10',
                  rest_seconds: isAdvanced ? 150 : 120,
                  notes: 'Heavy horizontal pressing overload at 1-2 RIR.',
                  activation_cue: 'Pack lats into bench and maintain unbroken leg drive.',
                },
            {
              name: isAdvanced ? 'Weighted Parallel Bar Dips' : 'Parallel Bar Dips',
              sets: 3,
              reps: isAdvanced ? '6-8' : '8-10',
              rest_seconds: isAdvanced ? 120 : 90,
              notes: 'Controlled descent, drive through palms, leave 1-2 RIR to protect shoulder joints.',
              activation_cue: 'Depress shoulders and brace core.',
            },
            {
              name: isAdvanced && !dumbbellsOnly ? 'Heavy Incline Barbell / Dumbbell Bench Press' : 'Incline Dumbbell Bench Press',
              sets: 3,
              reps: isAdvanced ? '6-8' : '8-10',
              rest_seconds: 90,
              notes: 'Hybrid hypertrophy overload for upper pectorals (1-2 RIR).',
              activation_cue: 'Squeeze chest at top without losing scapular pinch.',
            },
            {
              name: 'Standing Dumbbell Lateral Raise',
              sets: 3,
              reps: '12-15',
              rest_seconds: 60,
              notes: 'Raise arms in 30-degree scapular plane to eye level.',
              activation_cue: 'Lower traps anchored down, lead with elbows.',
            },
          ],
        },
        {
          day_name: wantsSkills
            ? 'Day 2 - Calisthenics Skill + Upper Pull'
            : 'Day 2 - Bodyweight Pull + Upper Back Hypertrophy',
          workout_type: wantsSkills
            ? 'Skill & Upper Pull Strength'
            : 'Calisthenics & Weight Pull Strength',
          exercises: [
            flExercise ||
              muExercise || {
                name: isAdvanced ? 'Weighted Strict Pull-ups (Full ROM)' : 'Strict Bodyweight / Weighted Pull-ups',
                sets: 4,
                reps: isAdvanced ? '4-6' : '6-8',
                rest_seconds: isAdvanced ? 150 : 120,
                notes: 'Vertical pull baseline first. Dead hang to chin over bar, 1-2 RIR for clean power.',
                activation_cue: 'Scapular pull first, then drive elbows down.',
              },
            {
              name: dumbbellsOnly ? 'Heavy Single-Arm Dumbbell Row' : isAdvanced ? 'Heavy Barbell Pendlay / Bent-Over Row' : 'Barbell Bent-Over Row',
              sets: 3,
              reps: isAdvanced ? '6-8' : '8-10',
              rest_seconds: isAdvanced ? 120 : 90,
              notes: 'Hypertrophy & pulling strength for mid-back and lat thickness (1-2 RIR).',
              activation_cue: 'Maintain flat spine and pull toward hip crease.',
            },
            {
              name: isAdvanced ? 'Weighted Inverted Bodyweight Rows on Rings/Bar' : 'Inverted Bodyweight Row on Rings/Bar',
              sets: 3,
              reps: '8-12',
              rest_seconds: 75,
              notes: 'Elevate feet or add load as needed to match 1-2 RIR target.',
              activation_cue: 'Retract scapulae fully at top.',
            },
            {
              name: 'Incline Dumbbell Bicep Curls',
              sets: 3,
              reps: '10-12',
              rest_seconds: 60,
              notes: 'Deep bicep stretch with palms facing ceiling.',
              activation_cue: 'Full stretch at bottom, squeeze apex.',
            },
          ],
        },
        {
          day_name: 'Day 3 - Lower Body Strength & Explosiveness',
          workout_type: 'Leg Power & Posterior Chain',
          exercises: [
            {
              name: dumbbellsOnly ? 'Heavy Dumbbell Bulgarian Split Squats' : isAdvanced ? 'Heavy Barbell Back Squat' : 'Barbell Back Squat',
              sets: 4,
              reps: isAdvanced ? '4-6' : '6-8',
              rest_seconds: 150,
              notes: 'Core lower body strength foundation (1-2 RIR).',
              activation_cue: 'Screw feet into floor, knees track outward.',
            },
            {
              name: dumbbellsOnly ? 'Heavy Dumbbell Romanian Deadlift (RDL)' : 'Romanian Deadlift (RDL)',
              sets: 3,
              reps: isAdvanced ? '6-8' : '8-10',
              rest_seconds: isAdvanced ? 120 : 90,
              notes: 'Posterior chain recruitment and hamstring resilience.',
              activation_cue: 'Hinge hips backwards, flat neutral back.',
            },
            {
              name: isAdvanced ? 'Weighted Bulgarian Split Squats (or Pistol Squats)' : 'Jumping Split Squats or Bulgarian Split Squats',
              sets: 3,
              reps: '8-10',
              rest_seconds: 75,
              notes: 'Unilateral leg strength balance.',
              activation_cue: 'Drive through lead heel.',
            },
            {
              name: isAdvanced ? 'Strict Hanging Toes-to-Bar' : 'Hanging Knee-to-Chest Raises',
              sets: 3,
              reps: isAdvanced ? '10-12' : '12-15',
              rest_seconds: 60,
              notes: 'Abdominal compression and hip flexor endurance.',
              activation_cue: 'Tuck pelvis under at top.',
            },
          ],
        },
        {
          day_name: 'Day 4 - Full Body Conditioning & Core',
          workout_type: 'Conditioning & Core Capacity',
          exercises: [
            {
              name: isAdvanced ? 'Weighted / Ring Deficit Push-ups' : 'Ring / Floor Push-ups',
              sets: 3,
              reps: isAdvanced ? '10-12' : '12-15',
              rest_seconds: 60,
              notes: 'High work capacity volume with strict form.',
              activation_cue: 'Maintain plank posture without sagging.',
            },
            {
              name: isAdvanced && !dumbbellsOnly ? 'Strict Barbell Overhead Push Press' : 'Dumbbell Overhead Press',
              sets: 3,
              reps: isAdvanced ? '6-8' : '8-10',
              rest_seconds: 90,
              notes: 'Vertical push overload.',
              activation_cue: 'Lock ribcage down.',
            },
            {
              name: isAdvanced ? 'Dragon Flag Negatives / L-Sit Hold' : 'Hollow Body Hold',
              sets: 3,
              reps: isAdvanced ? '6-8 / 20s' : '30s',
              rest_seconds: 60,
              notes: 'Foundational gymnastics core tension.',
              activation_cue: 'Press lower back flush against the ground.',
            },
          ],
        },
      ],
    };
  } else {
    // Default: Pure Calisthenics — deeply calibrated to athlete level, equipment & mastered skills
    const eq = prefs.equipmentConstraints || {};
    const hsExercise = wantsSkills
      ? selectCalibratedSkillExercise('handstand', calibration, false, eq)
      : null;
    const flExercise = wantsSkills && (calibration.wantsFrontLever || isAdvanced)
      ? selectCalibratedSkillExercise('frontLever', calibration, false, eq)
      : null;
    const plancheExercise = wantsSkills && calibration.wantsPlanche
      ? selectCalibratedSkillExercise('planche', calibration, false, eq)
      : null;
    const muExercise = wantsSkills && (calibration.wantsMuscleUp || isAdvanced)
      ? selectCalibratedSkillExercise('muscleUp', calibration, false, eq)
      : null;

    baseWeek = {
      week_number: 1,
      mesocycle_index: 0,
      week_type: 'Foundation',
      predicted_focus: `Movement Baseline (${level}): Calibrated bodyweight progressions matching your current mastery.`,
      target_rir: isAdvanced ? '1-2 RIR' : '2-3 RIR',
      volume_delta: 'Baseline (100%)',
      days: [
        {
          day_name: 'Day 1 - Upper Push & Core Focus',
          workout_type: 'Upper Body Push',
          exercises: [
            plancheExercise ||
              (isBeginner
                ? {
                    name: 'Incline / Floor Push-ups',
                    sets: 3,
                    reps: '8-10',
                    rest_seconds: 90,
                    notes: 'Lower 3s eccentric, full lockout, leave 2 RIR to build clean movement mechanics.',
                    activation_cue: 'Squeeze glutes and tuck pelvis into hollow body posture.',
                  }
                : isElite
                  ? {
                      name: prefs.equipmentConstraints?.noRings
                        ? 'Archer & Pseudo-Planche Push-ups (Slow Tempo)'
                        : 'Ring / Deficit Archer & Pseudo-Planche Push-ups',
                      sets: 4,
                      reps: '6-8',
                      rest_seconds: 120,
                      notes: 'Elite straight-arm protraction & unilateral pressing tension, 1-2 RIR.',
                      activation_cue: prefs.equipmentConstraints?.noRings
                        ? 'Lean shoulders ahead of wrists while maintaining hollow line.'
                        : 'Turn rings out / lean forward over wrists while keeping hollow line.',
                    }
                  : isAdvanced
                    ? {
                        name: prefs.equipmentConstraints?.noRings
                          ? 'Archer & Decline Deficit Push-ups'
                          : 'Ring Dips / Archer Push-ups',
                        sets: 4,
                        reps: '8-10',
                        rest_seconds: 120,
                        notes: 'High-tension bodyweight pressing at 1-2 RIR with full depth.',
                        activation_cue: 'Depress shoulders and lock hollow core.',
                      }
                    : {
                        name: 'Standard Push-ups',
                        sets: 4,
                        reps: '10-12',
                        rest_seconds: 90,
                        notes: 'Lower 3s eccentric, full lockout, leave 1-2 RIR to build clean muscle without burnout.',
                        activation_cue: 'Squeeze glutes and tuck pelvis into hollow body posture.',
                      }),
            {
              name: isBeginner
                ? prefs.equipmentConstraints?.noDipBars
                  ? 'Diamond / Close-Grip Push-ups'
                  : 'Band-Assisted Parallel Bar Dips'
                : isElite
                  ? !prefs.equipmentConstraints?.noRings
                    ? 'Bulgarian Ring Dips (Deep Stretch + Turnout)'
                    : prefs.equipmentConstraints?.noDipBars
                      ? 'Pseudo-Planche Push-ups (Slow Eccentric)'
                      : 'Korean Dips / Deep Parallel Bar Dips (Slow Tempo)'
                  : isAdvanced
                    ? !prefs.equipmentConstraints?.noRings
                      ? 'Strict Ring Dips (Full Depth)'
                      : prefs.equipmentConstraints?.noDipBars
                        ? 'Decline Diamond Push-ups'
                        : 'Strict Parallel Bar Dips (Full Depth)'
                    : prefs.equipmentConstraints?.noDipBars
                      ? 'Decline Push-ups'
                      : 'Parallel Bar Dips',
              sets: isAdvanced ? 4 : 3,
              reps: isBeginner ? '8-10' : isAdvanced ? '6-8' : '8-10',
              rest_seconds: isAdvanced ? 120 : 90,
              notes: 'Descend under control to full depth, drive up, 1-2 RIR to manage shoulder/sternum fatigue.',
              activation_cue: 'Depress shoulder blades; do not allow shoulders to shrug.',
            },
            {
              name: isElite
                ? 'Deficit Strict Handstand Push-ups / Deep Elevated Pike Press'
                : isAdvanced
                  ? 'Wall Handstand Push-ups (or Deficit Elevated Pike Push-ups)'
                  : 'Pike Push-ups (Elevated Feet optional)',
              sets: 3,
              reps: isElite ? '4-6' : isAdvanced ? '5-8' : '6-8',
              rest_seconds: isAdvanced ? 120 : 90,
              notes: 'Head travels forward forming a tripod with hands, press smoothly to full overhead lockout.',
              activation_cue: 'Elevate scapulae cleanly at top lockout.',
            },
            {
              name: isElite ? 'Full Dragon Flag (Controlled Tempo)' : isAdvanced ? 'Dragon Flag Negatives' : 'Hollow Body Hold',
              sets: 3,
              reps: isAdvanced ? '5-6' : '30s',
              rest_seconds: isAdvanced ? 90 : 60,
              notes: isAdvanced ? 'Full-body anterior chain tension at 1-2 RIR.' : 'Lower back pressed flat against ground.',
              activation_cue: 'Posterior pelvic tilt with full abdominal brace.',
            },
          ],
        },
        {
          day_name: 'Day 2 - Lower Body & Core Power',
          workout_type: 'Lower Body & Mobility',
          exercises: [
            {
              name: isElite
                ? 'Strict Deficit Pistol Squats (3s Eccentric)'
                : isAdvanced
                  ? 'Full Pistol Squats (or Box-Assisted Single-Leg Squat)'
                  : 'Bodyweight Deep Squats',
              sets: 4,
              reps: isElite ? '5-6 each leg' : isAdvanced ? '6-8 each leg' : '15-20',
              rest_seconds: isAdvanced ? 120 : 60,
              notes: isAdvanced
                ? 'High-tension single-leg strength & ankle stability through full ROM (1-2 RIR).'
                : 'Descend below parallel with upright torso, knees track with toes.',
              activation_cue: 'Push ground apart through mid-foot and heels.',
            },
            {
              name: isAdvanced ? 'Shrimp Squats / Elevated Bulgarian Split Squats' : 'Bulgarian Split Squats',
              sets: 3,
              reps: isAdvanced ? '8-10 each leg' : '10-12 each leg',
              rest_seconds: isAdvanced ? 90 : 75,
              notes: 'Deep unilateral knee & hip strength at 1-2 RIR.',
              activation_cue: 'Keep chest lifted and load front glute.',
            },
            {
              name: isAdvanced ? 'Nordic Hamstring Curl Negatives (Slow 4s Descent)' : 'Walking Lunges',
              sets: 3,
              reps: isAdvanced ? '5-6' : '16-20 total',
              rest_seconds: isAdvanced ? 90 : 60,
              notes: isAdvanced
                ? 'Maximal eccentric hamstring resilience and posterior chain strength.'
                : 'Continuous controlled steps maintaining hip stability.',
              activation_cue: isAdvanced ? 'Keep hips extended and glutes firing.' : 'Square hips forward throughout.',
            },
            {
              name: 'Single-Leg Calf Raises',
              sets: 3,
              reps: '12-15',
              rest_seconds: 45,
              notes: 'Full stretch at bottom, pause 1s at highest point on toes.',
              activation_cue: 'Push straight through big toe joint.',
            },
          ],
        },
        {
          day_name: 'Day 3 - Upper Pull & Scapular Control',
          workout_type: 'Upper Body Pull',
          exercises: [
            flExercise ||
              muExercise ||
              (isBeginner
                ? {
                    name: 'Inverted Australian Pull-ups',
                    sets: 3,
                    reps: '8-10',
                    rest_seconds: 90,
                    notes: 'Full body plank, pull lower chest to bar cleanly (2 RIR).',
                    activation_cue: 'Initiate pull by retracting and depressing scapulae.',
                  }
                : isElite
                  ? {
                      name: 'Explosive Chest-to-Waist Pull-ups / Assisted One-Arm Pull-up Archer Pulls',
                      sets: 4,
                      reps: '4-6',
                      rest_seconds: 150,
                      notes: 'Elite high-threshold pulling power while CNS is fresh (1-2 RIR).',
                      activation_cue: 'Depress scapulae hard and snap elbows down past ribs.',
                    }
                  : isAdvanced
                    ? {
                        name: 'Explosive High Pull-ups (Chest-to-Bar) / Archer Pull-ups',
                        sets: 4,
                        reps: '5-7',
                        rest_seconds: 120,
                        notes: 'High-velocity pulling strength with strict lockout (1-2 RIR).',
                        activation_cue: 'Initiate pull by driving shoulder blades down fast.',
                      }
                    : {
                        name: 'Strict Pull-ups',
                        sets: 4,
                        reps: '6-8',
                        rest_seconds: 120,
                        notes: 'Full dead hang, pull chest to bar, 1-2 RIR to build clean vertical pulling power.',
                        activation_cue: 'Initiate pull by retracting and depressing scapulae.',
                      }),
            {
              name: isElite
                ? 'Typewriter / L-Sit Pull-ups (Strict Slow Eccentric)'
                : isAdvanced
                  ? 'L-Sit Strict Chin-ups'
                  : (isBeginner || calibration.prerequisites?.needsPullupFoundation)
                    ? prefs.equipmentConstraints?.noPullupBar
                      ? 'Inverted Australian Rows (Elevated Feet)'
                      : !prefs.equipmentConstraints?.noBands
                        ? 'Band-Assisted Neutral-Grip Chin-ups'
                        : 'Slow Eccentric Chin-up Negatives (5s Lower)'
                    : 'Neutral-Grip Chin-ups (or Horizontal Rows)',
              sets: 3,
              reps: (isBeginner || calibration.prerequisites?.needsPullupFoundation) ? '5-8' : '6-8',
              rest_seconds: 90,
              notes: 'Drive elbows down and back, 3s controlled lowering phase (1-2 RIR).',
              activation_cue: 'Keep lats packed and ribcage steady.',
            },
            {
              name: isAdvanced
                ? prefs.equipmentConstraints?.noRings
                  ? 'Feet-Elevated Tuck Front Lever / Archer Inverted Rows'
                  : 'Feet-Elevated Ring / Pelican-Prep Inverted Rows'
                : 'Inverted Bodyweight Rows (Under Table or Bar)',
              sets: 3,
              reps: '10-12',
              rest_seconds: 90,
              notes: 'Straight body plank, pull chest cleanly to bar.',
              activation_cue: 'Squeeze shoulder blades together at apex.',
            },
            {
              name: isAdvanced ? 'Hanging Strict Toes-to-Bar / Scapular Front Lever Shrugs' : 'Dead Hang Active / Passive Holds',
              sets: 3,
              reps: isAdvanced ? '8-10' : '30-45s',
              rest_seconds: 60,
              notes: isAdvanced ? 'Strict straight-leg compression without kip.' : 'Grip health and scapular decompression.',
              activation_cue: 'Depress shoulders cleanly.',
            },
          ],
        },
        wantsSkills
          ? {
              day_name: 'Day 4 - Skill Progression & Full Body Integration',
              workout_type: 'Skill & Core Mastery',
              exercises: [
                hsExercise || {
                  name: 'Chest-to-Wall Handstand Hold',
                  sets: 4,
                  reps: '25-35s',
                  rest_seconds: 90,
                  notes: 'Focus on straight alignment without arching lower back.',
                  activation_cue: 'Push floor away vigorously; elevate scapulae.',
                },
                {
                  name: isElite
                    ? 'V-Sit / High Straddle Press Compression Hold'
                    : isAdvanced
                      ? 'Full Floor / Parallette L-Sit Hold (20-30s)'
                      : 'L-Sit / Tucked L-Sit Hold (Floor or Parallettes)',
                  sets: 3,
                  reps: isAdvanced ? '15-25s' : '15-20s',
                  rest_seconds: 60,
                  notes: 'Depress shoulders downward vigorously with locked knees.',
                  activation_cue: 'Lock triceps and engage lower abdominals.',
                },
                {
                  name: 'Arch Body (Superman) Hold',
                  sets: 3,
                  reps: '30s',
                  rest_seconds: 60,
                  notes: 'Lie prone, lift chest and thighs simultaneously using posterior chain.',
                  activation_cue: 'Squeeze glutes, lower back, and hamstrings.',
                },
              ],
            }
          : {
              day_name: 'Day 4 - Full Body Strength & Core Conditioning',
              workout_type: 'Full Body Hypertrophy & Core',
              exercises: [
                {
                  name: isBeginner ? 'Incline Push-ups' : isAdvanced ? 'Ring / Deficit Archer Push-ups' : 'Close-Grip / Diamond Push-ups',
                  sets: 4,
                  reps: isBeginner ? '10-12' : '8-12',
                  rest_seconds: 75,
                  notes: 'Controlled 3s lowering, full tricep & chest lockout, leave 1-2 RIR.',
                  activation_cue: 'Keep elbows tucked close to ribs and brace core.',
                },
                {
                  name: isBeginner ? 'Australian Horizontal Pull-ups' : isAdvanced ? 'Explosive / Commando Pull-ups' : 'Neutral-Grip / Commando Pull-ups',
                  sets: 3,
                  reps: isBeginner ? '8-10' : '6-8',
                  rest_seconds: 90,
                  notes: 'Full range of motion with controlled lowering, 1-2 RIR.',
                  activation_cue: 'Depress shoulder blades and pull elbows toward hips.',
                },
                {
                  name: 'Single-Leg Glute Bridges / Hip Thrusts',
                  sets: 3,
                  reps: '12-15',
                  rest_seconds: 60,
                  notes: 'Pause 1s at top lockout with posterior pelvic tilt.',
                  activation_cue: 'Drive through heel and squeeze glutes without lumbar arch.',
                },
                {
                  name: isAdvanced ? 'Hanging Strict Toes-to-Bar' : 'Hanging Knee Raises (or Lying Leg Raises)',
                  sets: 3,
                  reps: '10-12',
                  rest_seconds: 60,
                  notes: 'Curl pelvis upward slowly without momentum swing.',
                  activation_cue: 'Engage lower abs before lifting legs.',
                },
                {
                  name: 'Arch Body (Superman) Hold',
                  sets: 3,
                  reps: '30s',
                  rest_seconds: 60,
                  notes: 'Lie prone, lift chest and thighs simultaneously using posterior chain.',
                  activation_cue: 'Squeeze glutes, lower back, and hamstrings.',
                },
              ],
            },
      ],
    };
  }

  const adaptedDays = tailorDaysToScheduleAndGoals(baseWeek.days, options, prefs);
  const resolvedDays = resolveWorkoutDays({ ...options, existingDays: adaptedDays });
  const scheduleFatigue = analyzeScheduleFatigue(resolvedDays, prefs.sessionMinutes);
  const focusSummaryParts = [];
  if (scheduleFatigue.isEveryDay) {
    focusSummaryParts.push('7-Day Daily Fatigue-Managed Split');
  } else if (scheduleFatigue.isHighFrequency) {
    focusSummaryParts.push(`${scheduleFatigue.daysPerWeek}-Day High-Frequency Recovery-Balanced`);
  }
  if (prefs.sessionMinutes) focusSummaryParts.push(`${prefs.sessionMinutes}m Sessions`);
  if (options.timeframe) focusSummaryParts.push(`Timeline: ${options.timeframe}`);
  if (options.goalDescription) focusSummaryParts.push(options.goalDescription.slice(0, 80));

  const enrichedWeek = {
    ...baseWeek,
    predicted_focus:
      focusSummaryParts.length > 0
        ? `Week 1 Baseline (${level}): ${focusSummaryParts.join(' · ')}`
        : baseWeek.predicted_focus,
    days: adaptedDays,
  };

  return calibrateMicrocycleToSessionDuration(enrichedWeek, options);
}

function getDayWeekdayIndex(day = {}, fallbackIdx = 0) {
  const wd = extractWeekdayFromDayName(day?.day_name || '');
  const idx = WEEKDAYS.indexOf(wd);
  return idx >= 0 ? idx : fallbackIdx % 7;
}

export function classifyExercisePattern(exercise = {}) {
  const name = String(exercise?.name || '').toLowerCase();
  const reps = String(exercise?.reps || '').toLowerCase();

  const isCardioOrZone2 =
    /\bmin(?:utes?)?\b/.test(reps) ||
    /zone\s*2|brisk\s*walk|stationary\s*bike|conditioning\s*finisher|jump\s*rope|shadow\s*conditioning/.test(name);

  const isMobilityOrPrehabOrCore =
    isCardioOrZone2 ||
    /stretch|mobility|90[\s/-]*90|thoracic|world'?s\s*greatest|wrist|forearm\s*tendon|tendon\s*conditioning|scapular\s*(?:shrug|slide|pull[\s-]*up\s*shrug)|dead\s*hang|shoulder\s*dislocate|band\s*pull[\s-]*apart|face\s*pull|y[\s-]*t[\s-]*w|tibialis|hollow\s*body|dead\s*bug|side\s*plank|copenhagen|adductor\s*plank|pallof|arch\s*body|superman|wall\s*line|hanging\s*(?:knee|leg|toes)|toes[\s-]*to[\s-]*bar|ab\s*wheel|dragon\s*flag|crunch|l[\s-]*sit|v[\s-]*sit/.test(
      name
    );

  const muscles = new Set();
  if (/bench|push[\s-]*up|dip|chest\s*fly|pec\s*deck|planche|maltese/.test(name)) {
    muscles.add('chest');
  }
  if (/pull[\s-]*up|chin[\s-]*up|row(?:s)?\b|pulldown|lat\s*pulldown|pullover|front\s*lever|muscle[\s-]*up/.test(name) && !/upright\s*row/.test(name)) {
    muscles.add('back');
  }
  if (/overhead\s*press|shoulder\s*press|arnold\s*press|pike\s*push|handstand|hspu|90[\s-]*degree|lateral\s*raise|rear\s*delt|upright\s*row|push\s*press/.test(name)) {
    muscles.add('shoulders');
  }
  if (/squat|lunge|leg\s*extension|step[\s-]*up|pistol|shrimp\s*squat/.test(name)) {
    muscles.add('quads');
  }
  if (/deadlift|\brdl\b|leg\s*curl|nordic|hamstring|glute\s*bridge|hip\s*thrust|calf|soleus/.test(name)) {
    muscles.add('posterior_legs');
  }
  if (/bicep|hammer\s*curl|pelican\s*curl/.test(name)) {
    muscles.add('biceps');
  }
  if (/tricep|pushdown|skullcrusher|close[\s-]*grip/.test(name)) {
    muscles.add('triceps');
  }

  const isHeavyAxialSpine =
    /\b(?:back\s*squat|front\s*squat|deadlift|sumo\s*deadlift|conventional\s*deadlift|good\s*morning|pendlay\s*row|barbell\s*bent[\s-]*over\s*row|barbell\s*row)\b/.test(
      name
    ) && !/chest[\s-]*supported|single[\s-]*arm|cable|dumbbell\s*romanian/.test(name);

  return {
    isCardioOrZone2,
    isMobilityOrPrehabOrCore,
    isHardResistance: !isMobilityOrPrehabOrCore && muscles.size > 0,
    isHeavyAxialSpine,
    muscles: Array.from(muscles),
  };
}

function getDayMuscleVolume(day = {}) {
  const counts = {};
  let hasHeavyAxial = false;
  let totalHardSets = 0;
  for (const ex of day?.exercises || []) {
    const sets = Math.max(0, Number(ex?.sets) || 0);
    const meta = classifyExercisePattern(ex);
    if (meta.isHeavyAxialSpine && sets >= 2) hasHeavyAxial = true;
    if (!meta.isHardResistance) continue;
    totalHardSets += sets;
    for (const m of meta.muscles) {
      counts[m] = (counts[m] || 0) + sets;
    }
  }
  return { counts, hasHeavyAxial, totalHardSets };
}

function makeSpineFriendlyReplacement(exercise = {}, trainingType = 'calisthenics', eq = {}) {
  const lower = String(exercise?.name || '').toLowerCase();
  const safeSets = Math.min(3, Math.max(2, Number(exercise?.sets) || 3));
  if (/row/.test(lower)) {
    return {
      ...exercise,
      name:
        trainingType === 'calisthenics'
          ? 'Inverted Horizontal Rows'
          : eq?.noBench
            ? 'Single-Arm Dumbbell Row'
            : 'Chest-Supported Dumbbell Row',
      sets: safeSets,
      rest_seconds: Math.max(90, Number(exercise?.rest_seconds) || 90),
      notes: `${exercise?.notes ? `${exercise.notes} • ` : ''}Spine-friendly horizontal pull variation preventing consecutive-day spinal overload.`,
    };
  }
  if (/squat/.test(lower)) {
    return {
      ...exercise,
      name: eq?.noBench ? 'Dumbbell / Bodyweight Reverse Lunges (Controlled 2 RIR)' : 'Bulgarian Split Squats (Controlled 2 RIR)',
      sets: safeSets,
      reps: /each/.test(String(exercise?.reps || '')) ? exercise.reps : '8-10 each leg',
      rest_seconds: Math.max(90, Number(exercise?.rest_seconds) || 90),
      notes: `${exercise?.notes ? `${exercise.notes} • ` : ''}Unilateral leg variation avoiding consecutive-day axial spine compression.`,
    };
  }
  return {
    ...exercise,
    name: trainingType === 'calisthenics' ? 'Nordic Hamstring Curl Negatives / Single-Leg Glute Bridge' : 'Single-Leg Glute Bridge / Hip Thrust',
    sets: safeSets,
    reps: '10-12',
    rest_seconds: Math.max(90, Number(exercise?.rest_seconds) || 90),
    notes: `${exercise?.notes ? `${exercise.notes} • ` : ''}Low-spinal-fatigue posterior chain stimulus ensuring safe recovery.`,
  };
}

/**
 * Guarantees rest intervals ALWAYS maximize training performance (ATP-PCr & CNS restoration):
 * - High-skill calisthenics / explosive work: 150-180s (120s on tighter windows, never rushed)
 * - Heavy primary compounds: 120-180s (never cut below performance floors even for fat-loss/endurance!)
 * - Secondary compounds: 90-120s
 * - Hypertrophy isolations, prehab & core: 60-90s
 * - Timed Zone-2 / aerobic conditioning blocks: 30s
 */
export function calibrateOptimalRestIntervals(days = [], { targetMinutes = 60, isStrengthFocused = false, effectiveLevel = 'intermediate' } = {}) {
  const mins = Number(targetMinutes) || 60;
  const isMicroExpress = mins > 0 && mins <= 25;
  const isExpress = mins > 0 && mins <= 35;
  const isShort = mins > 0 && mins <= 48;
  const isLong = mins >= 105;

  return days.map((day) => {
    if (day?.is_rest_day || !Array.isArray(day?.exercises)) return day;
    const isRecovery = isLowCnsDayMeta(day);

    const exercises = day.exercises.map((ex, idx) => {
      const name = String(ex?.name || '');
      const reps = String(ex?.reps || '');
      const curRest = Math.max(30, Number(ex?.rest_seconds) || 60);
      const meta = classifyExercisePattern(ex);

      if (/\bmin(?:utes?)?\b/i.test(reps) || meta.isCardioOrZone2) {
        return { ...ex, rest_seconds: 30 };
      }

      if (isRecovery) {
        const recRest = /stretch|mobility|90|thoracic|world|wrist|dead\s*bug|plank|arch/i.test(name)
          ? 45
          : 60;
        return { ...ex, rest_seconds: recRest };
      }

      const isSkillOrExplosive =
        /front\s*lever|planche|handstand|\bhspu\b|90[\s-]*degree|muscle[\s-]*up|human\s*flag|explosive|victorian|maltese|oap|one[\s-]*arm\s*pull/i.test(
          name
        );

      const isHeavyPrimary =
        !meta.isMobilityOrPrehabOrCore &&
        (idx < 2 ||
          /\b(?:back\s*squats?|front\s*squats?|deadlifts?|\brdl\b|bench\s*press(?:es)?|floor\s*press(?:es)?|overhead.*press(?:es)?|barbell.*rows?|pendlay.*rows?|weighted.*pull[\s-]*ups?|weighted.*dips?|pistol\s*squats?)\b/i.test(
            name
          ));

      const isSecondaryCompound =
        !meta.isMobilityOrPrehabOrCore &&
        /\b(?:incline|dips?|push[\s-]*ups?|pull[\s-]*ups?|chin[\s-]*ups?|rows?|pulldowns?|split\s*squats?|lunges?|step[\s-]*ups?|hip\s*thrusts?|glute\s*bridges?|nordic|pike|arnold)\b/i.test(
          name
        );

      let optimalRest = curRest;
      if (isSkillOrExplosive) {
        if (isMicroExpress) optimalRest = 90;
        else if (isExpress) optimalRest = 120;
        else if (isShort) optimalRest = 135;
        else optimalRest = isLong || effectiveLevel === 'elite' || effectiveLevel === 'advanced' ? 180 : 150;
      } else if (isHeavyPrimary) {
        if (isMicroExpress) {
          optimalRest = Math.max(75, Math.min(90, curRest));
        } else if (isExpress) {
          optimalRest = Math.max(105, Math.min(120, curRest));
        } else if (isShort) {
          optimalRest = Math.max(120, Math.min(150, curRest));
        } else {
          const isMaxDemand =
            /squat|deadlift|weighted|barbell\s*bench|overhead.*press/i.test(name) ||
            isStrengthFocused ||
            isLong ||
            effectiveLevel === 'elite';
          const floor = isMaxDemand ? 150 : 120;
          optimalRest = Math.max(floor, Math.min(180, Math.max(curRest, floor)));
        }
      } else if (isSecondaryCompound) {
        if (isMicroExpress) optimalRest = 60;
        else if (isExpress) optimalRest = Math.max(75, Math.min(90, curRest));
        else optimalRest = Math.max(90, Math.min(120, curRest));
      } else {
        // Isolations, direct high-tension core & prehab
        if (/ab\s*wheel|toes[\s-]*to[\s-]*bar|hanging\s*leg|dragon\s*flag|nordic/i.test(name)) {
          optimalRest = isMicroExpress ? 60 : Math.max(75, Math.min(90, curRest));
        } else if (meta.isMobilityOrPrehabOrCore) {
          optimalRest = Math.max(45, Math.min(60, curRest));
        } else {
          optimalRest = Math.max(60, Math.min(90, curRest));
        }
      }

      return {
        ...ex,
        rest_seconds: optimalRest,
      };
    });

    return { ...day, exercises };
  });
}

/**
 * Guarantees EVERY stated goal (skills, strength, muscle, core, endurance/fat-loss) has active,
 * equipment-compatible exercise representation across the week — adding calibrated prerequisite
 * pathways whenever a goal exceeds current ability.
 */
function ensureMultiGoalCoverage(days = [], options = {}, meta = {}) {
  const {
    calibration,
    prefs = {},
    exclusions = {},
    trainingType = 'calisthenics',
    wantsSkills = false,
    volumeTarget = {},
    isDeloadOrTaper = false,
  } = meta;
  const goalsProfile = extractAthleteGoalsProfile(options);
  const eq = prefs.equipmentConstraints || {};
  const isPureWeights = trainingType === 'weights';
  const nextDays = days.map((d) => ({
    ...d,
    exercises: Array.isArray(d?.exercises) ? d.exercises.map((e) => ({ ...e })) : [],
  }));

  const activeIndices = nextDays
    .map((d, i) => (!d?.is_rest_day && !isLowCnsDayMeta(d) && d?.exercises?.length > 0 ? i : -1))
    .filter((i) => i >= 0);
  if (activeIndices.length === 0) return nextDays;

  const isSafe = (name) =>
    Boolean(name) && !isExerciseUnsafeForAthlete(name, exclusions, { ...prefs, trainingType });

  const allExerciseText = () =>
    nextDays
      .flatMap((d) => (d?.exercises || []).map((e) => String(e?.name || '')))
      .join(' | ')
      .toLowerCase();

  // 1. Verify EVERY requested skill goal has active progression / prerequisite work
  if (wantsSkills && !isPureWeights) {
    const skillChecks = [
      {
        active: goalsProfile.skillTargets.frontLever,
        key: 'frontLever',
        pattern: /front\s*lever|scapular\s*pull|tuck\s*hollow\s*hang|floor\s*lat\s*pullover/i,
        preferredCat: 'pull',
      },
      {
        active: goalsProfile.skillTargets.muscleUp,
        key: 'muscleUp',
        pattern: /muscle[\s-]*up|high\s*pull|chest[\s-]*to[\s-]*bar|band[\s-]*assisted.*pull|pull[\s-]*up\s*negative|explosive\s*lat\s*pullover/i,
        preferredCat: 'pull',
      },
      {
        active: goalsProfile.skillTargets.handstand,
        key: 'handstand',
        pattern: /handstand|\bhspu\b|90[\s-]*degree|box\s*pike|wall\s*shoulder\s*tap/i,
        preferredCat: 'push',
      },
      {
        active: goalsProfile.skillTargets.planche,
        key: 'planche',
        pattern: /planche|protraction\s*plank/i,
        preferredCat: 'push',
      },
      {
        active: goalsProfile.skillTargets.humanFlag,
        key: 'humanFlag',
        pattern: /human\s*flag|side\s*plank\s*scapular/i,
        preferredCat: 'pull',
      },
    ];

    for (const check of skillChecks) {
      if (!check.active) continue;
      if (check.pattern.test(allExerciseText())) continue;

      const skillEx = selectCalibratedSkillExercise(check.key, calibration, false, eq);
      if (!skillEx || !isSafe(skillEx.name)) continue;

      const matchIdx =
        activeIndices.find((idx) => classifyDayCategory(nextDays[idx], exclusions.noLegs) === check.preferredCat) ??
        activeIndices.find((idx) => classifyDayCategory(nextDays[idx], exclusions.noLegs) === 'upper') ??
        activeIndices[0];

      const dayExercises = nextDays[matchIdx].exercises;
      const firstIsDifferentSkill = skillChecks.some(
        (sc) => sc.key !== check.key && sc.pattern.test(String(dayExercises[0]?.name || '').toLowerCase())
      );
      const insertPos = firstIsDifferentSkill ? Math.min(1, dayExercises.length) : 0;
      dayExercises.splice(insertPos, 0, skillEx);

      const cap = (volumeTarget.maxExercises || 6) + 1;
      if (dayExercises.length > cap) {
        dayExercises.pop();
      }
    }
  }

  // 2. Verify Core Strength goal is actively trained
  if (goalsProfile.coreStrength || wantsSkills) {
    const coreRegex = /hollow\s*body|dead\s*bug|ab\s*wheel|leg\s*raise|toes[\s-]*to[\s-]*bar|dragon\s*flag|plank|pallof|crunch|\b[lv][\s-]*sit/i;
    if (!coreRegex.test(allExerciseText())) {
      const targetIdx = activeIndices[activeIndices.length - 1];
      const coreCandidate = isSafe('Hollow Body Hold')
        ? {
            name: 'Hollow Body Hold',
            sets: 3,
            reps: '25-35s',
            rest_seconds: 60,
            notes: 'Direct core & anti-extension strength supporting every compound and skill (2 RIR).',
            activation_cue: 'Pin lower back flat and tuck ribs toward pelvis.',
          }
        : {
            name: 'Dead Bug Core Control',
            sets: 3,
            reps: '12-16 total',
            rest_seconds: 60,
            notes: 'Spine-safe trunk stability building direct core strength (2 RIR).',
            activation_cue: 'Exhale calmly while maintaining lumbar contact.',
          };
      nextDays[targetIdx].exercises.push(coreCandidate);
    }
  }

  // 3. Verify Endurance / Fat-Loss conditioning has active representation without starving compound rests
  if (!isDeloadOrTaper && (goalsProfile.improveEndurance || goalsProfile.loseWeight)) {
    const hasConditioning = nextDays.some((d) =>
      (d?.exercises || []).some(
        (ex) =>
          /\bmin(?:utes?)?\b/i.test(String(ex?.reps || '')) ||
          /zone\s*2|conditioning|carry|kettlebell|brisk\s*walk|bike/i.test(String(ex?.name || ''))
      )
    );
    if (!hasConditioning) {
      const targetIdx =
        activeIndices.reduce(
          (best, idx) =>
            nextDays[idx].exercises.length < nextDays[best].exercises.length ? idx : best,
          activeIndices[activeIndices.length - 1]
        ) ?? activeIndices[0];
      const mins = Number(volumeTarget.targetMinutes) || 60;
      nextDays[targetIdx].exercises.push({
        name: 'Low-Impact Zone 2 Brisk Walk / Conditioning Finisher',
        sets: 1,
        reps: mins <= 35 ? '10 min steady' : '15-20 min steady',
        rest_seconds: 30,
        notes: 'Dedicated aerobic endurance & energy expenditure block that builds stamina without impairing strength rest times.',
        activation_cue: 'Maintain smooth conversational nasal breathing pace.',
      });
    }
  }

  return nextDays;
}

/**
 * Attaches concise, session-specific, non-exhausting warm-up & ramp-set guidance to each workout day
 * cleanly without inflating working sets or breaking Exercise 1 formatting.
 */
function attachSessionWarmupProtocols(days = [], prefs = {}, exclusions = {}) {
  const eq = prefs.equipmentConstraints || {};
  return days.map((day) => {
    if (day?.is_rest_day || !Array.isArray(day?.exercises) || day.exercises.length === 0) {
      return day;
    }
    const category = classifyDayCategory(day, exclusions.noLegs);
    const bandFreeUpper = eq?.noBands
      ? 'arm circles, scapular push-ups & thoracic turns'
      : 'band pull-aparts, scapular push-ups & shoulder openers';
    let warmupStr = '';
    if (category === 'recovery') {
      warmupStr = 'Warm-up (5m): Gentle nasal breathing, neck/shoulder rolls & hip circles.';
    } else if (category === 'legs') {
      warmupStr = 'Warm-up (5-8m): Hip 90/90s, ankle rocks, glute bridges + 2 crisp submax ramp sets (never to fatigue).';
    } else if (category === 'pull') {
      warmupStr = 'Warm-up (5-8m): Thoracic rotations, scapular shrugs/rows + 2 crisp submax ramp sets (never to fatigue).';
    } else if (category === 'push') {
      warmupStr = `Warm-up (5-8m): Wrist/shoulder prep, ${bandFreeUpper} + 2 light ramp sets (never to fatigue).`;
    } else {
      warmupStr = `Warm-up (5-8m): Full-body joint prep, ${bandFreeUpper} + 2 light ramp sets (never to fatigue).`;
    }

    const first = { ...day.exercises[0] };
    const cleanedExisting = String(first.notes || '')
      .replace(/^Warm-up\s*\([^)]+\):[^•]*•?\s*/i, '')
      .trim();
    first.notes = cleanedExisting ? `${warmupStr} • ${cleanedExisting}` : warmupStr;

    const exercises = [first, ...day.exercises.slice(1)];
    return {
      ...day,
      warmup_protocol: warmupStr,
      exercises,
    };
  });
}

/**
 * Enforces evidence-based stimulus-to-fatigue balance across any AI or deterministic microcycle:
 * 1. Guarantees 2 non-consecutive Low-CNS Active Recovery days on 7-day schedules (and >= 1 on 6-day / 5+ consecutive).
 * 2. Prevents heavy primary muscle overlap AND consecutive heavy axial spine loading on adjacent calendar days (including Sunday -> Monday wrap-around).
 * 3. Enforces level-appropriate weekly per-muscle MRV ceilings and daily hard-set ceilings (no overtraining even at 3h x 7d).
 * 4. Guarantees minimum effective stimulus (MEV), active multi-goal coverage, performance-optimal rest intervals, and session warm-up protocols.
 */
export function enforceRecoveryAndStimulusBalance(microcycle, options = {}) {
  if (!microcycle || !Array.isArray(microcycle.days) || microcycle.days.length === 0) {
    return microcycle;
  }

  const prefs = parseOnboardingPreferences(options);
  const calibration = parseAthleteSkillAndStrengthCalibration(options);
  const resolvedDays = resolveWorkoutDays({ ...options, existingDays: microcycle.days });
  const scheduleFatigue = analyzeScheduleFatigue(resolvedDays, prefs.sessionMinutes);
  const volumeTarget = computeSessionVolumeTarget({
    sessionMinutes: prefs.sessionMinutes,
    level: calibration.effectiveLevel,
    scheduleFatigue,
  });

  const trainingType = options.trainingType || 'calisthenics';
  const wantsSkills = hasLearnSkillsGoal({ trainingType, ...options });
  const goalsText = [
    ...(Array.isArray(options.fitnessGoals) ? options.fitnessGoals : []),
    ...(Array.isArray(options.weightGoals) ? options.weightGoals : []),
    options.goalDescription || '',
    options.requirements || '',
  ]
    .join(' ')
    .toLowerCase();
  const exclusions = detectUserExclusions(
    [
      options.requirements,
      options.training_requirements,
      options.goalDescription,
      options.primary_goal,
      options.goal,
      options.equipment,
      options.available_equipment,
      options.currentSkills,
      options.current_skills,
      options.notes,
    ]
      .filter(Boolean)
      .join(' ')
  );
  const isFatLossOrEndurance = /lose_weight|improve_endurance|endurance|fat\s*loss|cut|lean/.test(goalsText);
  const isStrengthFocused = /get_stronger|gain_strength|strength|power/.test(goalsText);
  const skillGoals = {
    muscleUp: /muscle[\s-]*up/.test(goalsText),
    handstand: /handstand|\bhspu\b/.test(goalsText),
    frontLever: /front[\s-]*lever/.test(goalsText),
    planche: /planche/.test(goalsText),
  };

  const isDeloadOrTaper =
    options?.weekConfig?.overload === 'recovery' ||
    options?.weekConfig?.overload === 'taper_assessment' ||
    options?.weekConfig?.overload === 'taper_pr' ||
    /deload|taper|consolidation|assessment/i.test(String(microcycle?.week_type || ''));

  let days = microcycle.days.map((d) => ({
    ...d,
    exercises: Array.isArray(d?.exercises) ? d.exercises.map((e) => ({ ...e })) : [],
  }));

  // 1. Guarantee non-consecutive Low-CNS Recovery days on 6-7 day / high-streak schedules
  const nonRestIndices = days
    .map((d, i) => ({ d, i }))
    .filter(({ d }) => !d?.is_rest_day && (d?.exercises?.length || 0) > 0)
    .map(({ i }) => i);

  if (scheduleFatigue.isEveryDay && nonRestIndices.length === 7) {
    const recoveryIndices = days
      .map((d, i) => (isLowCnsDayMeta(d) ? i : -1))
      .filter((i) => i >= 0);

    const hasValidNonConsecutivePair =
      recoveryIndices.length >= 2 &&
      recoveryIndices.some((a, idxA) =>
        recoveryIndices.some((b, idxB) => {
          if (idxB <= idxA) return false;
          const dist = Math.abs(b - a);
          return dist >= 2 && dist <= 5;
        })
      );

    if (!hasValidNonConsecutivePair) {
      const targetRecov1 = 3; // Thursday
      const targetRecov2 = 6; // Sunday (separates Sat legs & Mon push across Sun -> Mon wrap-around!)
      const wd1 = extractWeekdayFromDayName(days[targetRecov1]?.day_name) || WEEKDAYS[targetRecov1] || 'Thursday';
      const wd2 = extractWeekdayFromDayName(days[targetRecov2]?.day_name) || WEEKDAYS[targetRecov2] || 'Sunday';
      days[targetRecov1] = buildLowCnsRecoveryDay({
        weekday: wd1,
        variant: 1,
        trainingType,
        wantsSkills,
        skillGoals,
        isFatLossOrEndurance,
        sessionMinutes: prefs.sessionMinutes,
      });
      days[targetRecov2] = buildLowCnsRecoveryDay({
        weekday: wd2,
        variant: 2,
        trainingType,
        wantsSkills,
        skillGoals,
        isFatLossOrEndurance,
        sessionMinutes: prefs.sessionMinutes,
      });
    }
  } else if ((scheduleFatigue.daysPerWeek === 6 || scheduleFatigue.maxConsecutiveDays >= 5) && nonRestIndices.length >= 5) {
    const recoveryIndices = days
      .map((d, i) => (isLowCnsDayMeta(d) ? i : -1))
      .filter((i) => i >= 0);
    if (recoveryIndices.length === 0) {
      const recIdx = Math.min(3, days.length - 1);
      const wd = extractWeekdayFromDayName(days[recIdx]?.day_name) || WEEKDAYS[recIdx] || 'Thursday';
      days[recIdx] = buildLowCnsRecoveryDay({
        weekday: wd,
        variant: 1,
        trainingType,
        wantsSkills,
        skillGoals,
        isFatLossOrEndurance,
        sessionMinutes: prefs.sessionMinutes,
      });
    }
  }

  // 2. Optimize ordering across primary (non-recovery) slots if AI ordered overlapping days back-to-back
  const scoreAdjacentOverlaps = (candidateDays) => {
    let penalty = 0;
    for (let i = 0; i < candidateDays.length; i++) {
      const a = candidateDays[i];
      if (a?.is_rest_day || isLowCnsDayMeta(a) || !a?.exercises?.length) continue;
      const wA = getDayWeekdayIndex(a, i);
      const b = candidateDays[(i + 1) % candidateDays.length];
      if (!b || b === a || b?.is_rest_day || isLowCnsDayMeta(b) || !b?.exercises?.length) continue;
      const wB = getDayWeekdayIndex(b, (i + 1) % candidateDays.length);
      const gap = (wB - wA + 7) % 7;
      if (gap !== 1) continue;

      const volA = getDayMuscleVolume(a);
      const volB = getDayMuscleVolume(b);
      if (volA.hasHeavyAxial && volB.hasHeavyAxial) penalty += 10;
      for (const m of ['chest', 'back', 'shoulders', 'quads', 'posterior_legs']) {
        if ((volA.counts[m] || 0) >= 4 && (volB.counts[m] || 0) >= 4) {
          penalty += 8;
        }
      }
    }
    return penalty;
  };

  if (scoreAdjacentOverlaps(days) > 0 && days.length >= 4) {
    const primaryIndices = days
      .map((d, i) => (!d?.is_rest_day && !isLowCnsDayMeta(d) && (d?.exercises?.length || 0) > 0 ? i : -1))
      .filter((i) => i >= 0);

    if (primaryIndices.length >= 3 && primaryIndices.length <= 5) {
      const primaries = primaryIndices.map((idx) => days[idx]);
      const getCatScore = (d) => {
        const cat = classifyDayCategory(d);
        if (cat === 'push') return 0;
        if (cat === 'pull') return 1;
        if (cat === 'legs') return 2;
        if (cat === 'upper') return 3;
        return 4;
      };
      const sorted = [...primaries].sort((a, b) => getCatScore(a) - getCatScore(b));
      const reordered = days.map((d) => ({ ...d }));
      sorted.forEach((pDay, k) => {
        const targetIdx = primaryIndices[k];
        const targetWeekday = extractWeekdayFromDayName(days[targetIdx]?.day_name) || WEEKDAYS[targetIdx];
        const focus = stripLeadingDayPrefix(pDay.day_name) || pDay.workout_type || 'Training';
        reordered[targetIdx] = {
          ...pDay,
          day_name: targetWeekday ? `${targetWeekday} - ${focus}` : pDay.day_name,
        };
      });
      if (scoreAdjacentOverlaps(reordered) < scoreAdjacentOverlaps(days)) {
        days = reordered;
      }
    }
  }

  // 3. Adjacent calendar-day muscle & axial spine spacing guard (including Sunday -> Monday!)
  for (let i = 0; i < days.length; i++) {
    const a = days[i];
    if (a?.is_rest_day || isLowCnsDayMeta(a) || !a?.exercises?.length) continue;
    const wA = getDayWeekdayIndex(a, i);

    for (let j = 0; j < days.length; j++) {
      if (i === j) continue;
      const b = days[j];
      if (b?.is_rest_day || isLowCnsDayMeta(b) || !b?.exercises?.length) continue;
      const wB = getDayWeekdayIndex(b, j);
      const gap = (wB - wA + 7) % 7;
      if (gap !== 1) continue;

      const volA = getDayMuscleVolume(a);
      const heavyMusclesA = new Set(
        ['chest', 'back', 'shoulders', 'quads', 'posterior_legs'].filter((m) => (volA.counts[m] || 0) >= 4)
      );

      let nextExercisesB = b.exercises.map((ex) => ({ ...ex }));

      // Neutralize consecutive heavy axial spine loading on day B
      if (volA.hasHeavyAxial) {
        nextExercisesB = nextExercisesB.map((ex) => {
          const meta = classifyExercisePattern(ex);
          if (meta.isHeavyAxialSpine) {
            return makeSpineFriendlyReplacement(ex, trainingType, prefs.equipmentConstraints);
          }
          return ex;
        });
      }

      // Cap any overlapping primary muscle that received >=4 heavy sets on day A so day B doesn't re-fatigue it (<48h)
      if (heavyMusclesA.size > 0 && nextExercisesB.length > 3) {
        nextExercisesB = nextExercisesB
          .map((ex, idx) => {
            const meta = classifyExercisePattern(ex);
            if (!meta.isHardResistance) return ex;
            const overlapsHeavyA = meta.muscles.some((m) => heavyMusclesA.has(m));
            if (!overlapsHeavyA) return ex;
            // If day B has >= 3 other non-overlapping exercises, trim this back-to-back overlapping accessory;
            // otherwise cap at light 2 sets for recovery safety
            const nonOverlappingCount = nextExercisesB.filter((other) => {
              const om = classifyExercisePattern(other);
              return !om.muscles.some((m) => heavyMusclesA.has(m));
            }).length;
            if (idx >= 2 && nonOverlappingCount >= 3) {
              return null;
            }
            return {
              ...ex,
              sets: Math.min(2, Number(ex.sets) || 2),
              notes: `${ex?.notes ? `${ex.notes} • ` : ''}Kept at 2 light sets (2-3 RIR) to protect 48h recovery.`,
            };
          })
          .filter(Boolean);
      }

      days[j] = {
        ...b,
        exercises: nextExercisesB,
      };
    }
  }

  // 4. Per-session & weekly MRV ceilings (prevents overtraining even at 3h x 7d) + MEV stimulus floor
  const MRV_BY_LEVEL = {
    beginner: { perMuscle: 12, weeklyTotal: 55 },
    intermediate: { perMuscle: 16, weeklyTotal: 82 },
    advanced: { perMuscle: 20, weeklyTotal: 98 },
    elite: { perMuscle: 22, weeklyTotal: 108 },
  };
  const levelCaps = MRV_BY_LEVEL[calibration.effectiveLevel] || MRV_BY_LEVEL.intermediate;
  const deloadScale = isDeloadOrTaper ? 0.6 : 1;
  const mrvPerMuscle = Math.max(6, Math.round(levelCaps.perMuscle * deloadScale));
  const weeklyHardTotalCap = Math.max(24, Math.round(levelCaps.weeklyTotal * deloadScale));
  const dailyHardCap = Math.max(
    6,
    Math.round((volumeTarget.maxHardResistanceSets || scheduleFatigue.maxHardSetsPerSession || 20) * deloadScale)
  );
  const dailyHardMinFloor = isDeloadOrTaper
    ? 4
    : volumeTarget.targetMinutes >= 60
      ? 10
      : volumeTarget.targetMinutes >= 38
        ? 8
        : 6;

  // 4a. Daily hard resistance ceiling & MEV floor
  days = days.map((day) => {
    if (day?.is_rest_day || !day?.exercises?.length) return day;
    const isRecovery = isLowCnsDayMeta(day);
    let exercises = day.exercises.map((e) => ({ ...e }));

    if (isRecovery) {
      // Keep recovery days strictly 2-3 RIR and <= 3 sets per movement
      exercises = exercises.map((ex) => {
        const meta = classifyExercisePattern(ex);
        if (meta.isCardioOrZone2) return ex;
        return {
          ...ex,
          sets: Math.min(3, Math.max(1, Number(ex.sets) || 2)),
        };
      });
      return { ...day, exercises };
    }

    // Clamp individual lift sets to scheduleFatigue max
    exercises = exercises.map((ex, idx) => {
      const meta = classifyExercisePattern(ex);
      if (meta.isCardioOrZone2) return ex;
      const maxExSets =
        idx < 2 ? scheduleFatigue.maxSetsPerCompound : scheduleFatigue.maxSetsPerAccessory;
      const curSets = Math.max(1, Number(ex.sets) || 3);
      return {
        ...ex,
        sets: Math.min(isDeloadOrTaper ? Math.max(2, maxExSets - 1) : maxExSets, curSets),
      };
    });

    // Trim excess hard resistance sets above dailyHardCap from trailing accessories downward
    const calcHard = () =>
      exercises.reduce(
        (sum, ex) => sum + (classifyExercisePattern(ex).isHardResistance ? Number(ex.sets) || 0 : 0),
        0
      );

    while (calcHard() > dailyHardCap) {
      let trimmed = false;
      for (let i = exercises.length - 1; i >= 0; i--) {
        const meta = classifyExercisePattern(exercises[i]);
        if (!meta.isHardResistance) continue;
        const curSets = Number(exercises[i].sets) || 0;
        const minKeep = i < 2 ? 3 : 2;
        if (curSets > minKeep) {
          exercises[i] = { ...exercises[i], sets: curSets - 1 };
          trimmed = true;
          break;
        }
      }
      if (!trimmed) {
        // Drop lowest-priority trailing redundant hard accessory (>= index 4)
        let droppedIdx = -1;
        for (let i = exercises.length - 1; i >= 4; i--) {
          if (classifyExercisePattern(exercises[i]).isHardResistance) {
            droppedIdx = i;
            break;
          }
        }
        if (droppedIdx >= 0) {
          exercises.splice(droppedIdx, 1);
        } else {
          break;
        }
      }
    }

    // Ensure non-deload primary days hit at least dailyHardMinFloor effective stimulus sets
    if (!isDeloadOrTaper && calcHard() < dailyHardMinFloor) {
      for (let i = 0; i < exercises.length && calcHard() < dailyHardMinFloor; i++) {
        const meta = classifyExercisePattern(exercises[i]);
        if (!meta.isHardResistance) continue;
        const cap = i < 2 ? scheduleFatigue.maxSetsPerCompound : scheduleFatigue.maxSetsPerAccessory;
        const cur = Number(exercises[i].sets) || 3;
        if (cur < cap) {
          exercises[i] = { ...exercises[i], sets: cur + 1 };
        }
      }
    }

    // For marathon 2.5–3h days, ensure Zone-2 block carries enough minutes so session fits time cleanly without extra resistance sets
    if (!isDeloadOrTaper && volumeTarget.targetMinutes >= 135) {
      const est = estimateDayDurationMinutes({ ...day, exercises });
      const targetMinFloor = Math.round(volumeTarget.targetMinutes * 0.84);
      if (est < targetMinFloor) {
        const shortfall = targetMinFloor - est;
        const zoneIdx = exercises.findIndex((ex) => /\bmin(?:utes?)?\b/i.test(String(ex?.reps || '')));
        if (zoneIdx >= 0) {
          const curMatch = String(exercises[zoneIdx].reps || '').match(/(\d+)/);
          const curZ = curMatch ? Number(curMatch[1]) : 25;
          const nextZ = Math.min(60, Math.max(curZ, curZ + Math.min(25, shortfall)));
          exercises[zoneIdx] = {
            ...exercises[zoneIdx],
            reps: `${nextZ} min steady`,
          };
        }
      }
    }

    return { ...day, exercises };
  });

  // 4b. Weekly per-muscle MRV cap & weekly total hard set ceiling
  const computeWeeklyUsage = () => {
    const byMuscle = {};
    let total = 0;
    for (const day of days) {
      if (day?.is_rest_day || isLowCnsDayMeta(day)) continue;
      for (const ex of day?.exercises || []) {
        const meta = classifyExercisePattern(ex);
        if (!meta.isHardResistance) continue;
        const s = Number(ex?.sets) || 0;
        total += s;
        for (const m of meta.muscles) {
          byMuscle[m] = (byMuscle[m] || 0) + s;
        }
      }
    }
    return { byMuscle, total };
  };

  for (let pass = 0; pass < 40; pass++) {
    const usage = computeWeeklyUsage();
    const overMuscle = Object.keys(usage.byMuscle).find((m) => usage.byMuscle[m] > mrvPerMuscle);
    const overTotal = usage.total > weeklyHardTotalCap;
    if (!overMuscle && !overTotal) break;

    let reduced = false;
    // Trim 1 set from the highest-index accessory across primary days hitting overMuscle (or highest volume day)
    for (let dIdx = days.length - 1; dIdx >= 0 && !reduced; dIdx--) {
      const day = days[dIdx];
      if (day?.is_rest_day || isLowCnsDayMeta(day) || !day?.exercises?.length) continue;
      for (let eIdx = day.exercises.length - 1; eIdx >= 1; eIdx--) {
        const ex = day.exercises[eIdx];
        const meta = classifyExercisePattern(ex);
        if (!meta.isHardResistance) continue;
        if (overMuscle && !meta.muscles.includes(overMuscle)) continue;
        const curSets = Number(ex.sets) || 0;
        const minKeep = eIdx === 0 ? 3 : 2;
        if (curSets > minKeep) {
          days[dIdx].exercises[eIdx] = { ...ex, sets: curSets - 1 };
          reduced = true;
          break;
        }
      }
    }
    if (!reduced) {
      // Remove lowest-priority redundant accessory (>= index 4) on highest-volume day hitting overMuscle
      for (let dIdx = days.length - 1; dIdx >= 0 && !reduced; dIdx--) {
        const day = days[dIdx];
        if (day?.is_rest_day || isLowCnsDayMeta(day) || !day?.exercises?.length) continue;
        for (let eIdx = day.exercises.length - 1; eIdx >= 4; eIdx--) {
          const meta = classifyExercisePattern(day.exercises[eIdx]);
          if (!meta.isHardResistance) continue;
          if (overMuscle && !meta.muscles.includes(overMuscle)) continue;
          days[dIdx].exercises.splice(eIdx, 1);
          reduced = true;
          break;
        }
      }
    }
    if (!reduced) break;
  }

  // 5. Guarantee active coverage for EVERY stated goal (skills + prerequisites, core, endurance/fat-loss)
  days = ensureMultiGoalCoverage(days, options, {
    calibration,
    prefs,
    exclusions,
    trainingType,
    wantsSkills,
    volumeTarget,
    isDeloadOrTaper,
  });

  // 6. Re-verify safety/equipment/injury exclusions on any newly injected goal coverage items
  const reSanitized = sanitizeMicrocycleExclusions(
    {
      ...microcycle,
      days,
    },
    {
      ...options,
      skipDayRenaming: true,
    }
  );
  days = reSanitized.days || days;

  // 7. Enforce performance-optimal rest intervals across all exercises (never undercut compound/skill rest)
  days = calibrateOptimalRestIntervals(days, {
    targetMinutes: volumeTarget.targetMinutes,
    isStrengthFocused,
    effectiveLevel: calibration.effectiveLevel,
  });

  // 8. Attach concise session-specific non-exhausting warm-up & ramp prep guidance on Exercise 1
  days = attachSessionWarmupProtocols(days, prefs, exclusions);

  return {
    ...reSanitized,
    days,
  };
}

/**
 * Applies post-workout check-in adjustments across the remainder of the 12-week program.
 * Dynamically recalibrates future weeks using athlete performance & Kael feedback.
 */
export function applyPostWorkoutAdaptation({
  currentProgram,
  currentWeek,
  dayName,
  adjustedExercises,
  checkinSummary,
  coachResponse = '',
  trajectory = 'steady',
  projectedOutlook = '',
  fitnessGoals = null,
  weightGoals = null,
  requirements = '',
  equipment = '',
  currentSkills = '',
  workoutDays = null,
  currentDayIndex = -1,
  sessionMinutes = null,
}) {
  if (!currentProgram?.microcycles || !Array.isArray(currentProgram.microcycles)) {
    return currentProgram;
  }

  const trainingType = currentProgram?.training_type || 'calisthenics';
  const wantsSkills = hasLearnSkillsGoal({
    trainingType,
    fitnessGoals,
    weightGoals,
    goalDescription: currentProgram?.goal,
    requirements,
  });

  const resolvedWorkoutDays = resolveWorkoutDays({
    workoutDays: workoutDays || currentProgram?.macrocycle?.training_days,
    requirements,
    goalDescription: currentProgram?.goal,
  });
  const effectiveSessionMinutes =
    Number(sessionMinutes) ||
    Number(currentProgram?.macrocycle?.athlete_profile?.session_minutes) ||
    parseSessionMinutesFromText(`${requirements} ${currentProgram?.goal || ''}`) ||
    60;
  const scheduleFatigue = analyzeScheduleFatigue(resolvedWorkoutDays, effectiveSessionMinutes);

  const targetWeekday = extractWeekdayFromDayName(dayName || '');
  const targetSuffix = stripLeadingDayPrefix(dayName || '').toLowerCase();

  const updatedMicrocycles = currentProgram.microcycles.map((microcycle) => {
    const weekNum = Number(microcycle.week_number);

    // Past weeks are preserved untouched; in currentWeek, only upcoming same-split days are adapted
    if (weekNum < currentWeek) {
      return microcycle;
    }

    const weekConfig =
      WEEK_CONFIGS.find((c) => c.weekNumber === weekNum) || {
        weekNumber: weekNum,
        mesoIndex: Math.floor((weekNum - 1) / 4),
        phase: Math.min(3, Math.floor((weekNum - 1) / 4) + 1),
        weekType: 'Progression',
        overload: 'volume',
        target_rir: '1-2 RIR',
        volume_delta: '+15%',
      };

    // Recalibrate matching day across upcoming weeks (and any later identical-focus day in currentWeek)
    const updatedDays = (microcycle.days || []).map((day, idx) => {
      if (weekNum === currentWeek) {
        const isLaterSameSplit =
          currentDayIndex >= 0 &&
          idx > currentDayIndex &&
          targetSuffix &&
          stripLeadingDayPrefix(day.day_name).toLowerCase() === targetSuffix;
        if (!isLaterSameSplit) {
          return day;
        }
      } else {
        const dayMatches =
          day.day_name === dayName ||
          (targetWeekday && extractWeekdayFromDayName(day.day_name) === targetWeekday) ||
          (targetSuffix && stripLeadingDayPrefix(day.day_name).toLowerCase() === targetSuffix);

        if (!dayMatches) {
          return day;
        }
      }

      const isRecoveryDay = isLowCnsDayMeta(day);
      const recalibratedExercises = adjustedExercises.map((adjEx, exIdx) => {
        const progressed = calculateExerciseProgression({
          exercise: adjEx,
          exIndex: exIdx,
          weekConfig,
          trainingType,
          trajectory,
          wantsSkills,
          isHighFrequency: scheduleFatigue.isHighFrequency,
          isEveryDay: scheduleFatigue.isEveryDay,
          isRecoveryDay,
          sessionMinutes: effectiveSessionMinutes,
        });

        return {
          ...progressed,
          recalibrated_by_kael: true,
          predicted_progress:
            trajectory === 'accelerated' || trajectory === 'accelerating'
              ? `🎯 Kael Accelerated Target: ${progressed.predicted_progress || progressed.reps}`
              : trajectory === 'recovering'
              ? `🛡️ Kael Protective Recalibration: ${progressed.predicted_progress || 'Joint & tendon longevity'}`
              : `🎯 Kael Calibrated Target: ${progressed.predicted_progress || progressed.reps}`,
        };
      });

      const updatedDay = {
        ...day,
        recalibrated_by_kael: true,
        kael_recalibration_note: checkinSummary,
        exercises: recalibratedExercises,
      };

      const sanitized = sanitizeMicrocycleExclusions(
        { days: [updatedDay] },
        {
          trainingType,
          fitnessGoals,
          weightGoals,
          goalDescription: currentProgram?.goal,
          requirements,
          equipment,
          currentSkills,
          workoutDays: resolvedWorkoutDays,
          wantsSkills,
          skipDayRenaming: true,
        }
      );

      return sanitized?.days?.[0] || updatedDay;
    });

    return enforceRecoveryAndStimulusBalance(
      {
        ...microcycle,
        days: updatedDays,
      },
      {
        trainingType,
        level: currentProgram?.fitness_level || 'intermediate',
        fitnessGoals,
        weightGoals,
        goalDescription: currentProgram?.goal,
        requirements,
        equipment,
        currentSkills,
        workoutDays: resolvedWorkoutDays,
        sessionMinutes: effectiveSessionMinutes,
        weekConfig,
      }
    );
  });

  const currentHistory = Array.isArray(currentProgram.adaptation_history)
    ? currentProgram.adaptation_history
    : [];

  const newHistoryEntry = {
    date: new Date().toISOString(),
    week_number: currentWeek,
    day_name: dayName,
    summary: checkinSummary,
    coach_response: coachResponse,
    trajectory,
    projected_outlook: projectedOutlook,
    type: 'post_workout_checkin',
  };

  const lastAdaptedInfo = {
    date: new Date().toISOString(),
    week_number: currentWeek,
    day_name: dayName,
    summary: checkinSummary,
    coach_response: coachResponse,
    trajectory,
    projected_outlook: projectedOutlook,
  };

  return {
    ...currentProgram,
    microcycles: updatedMicrocycles,
    last_adapted_by_kael: lastAdaptedInfo,
    adaptation_history: [newHistoryEntry, ...currentHistory],
  };
}

function parseAchievedNumbers(rawAchieved) {
  if (rawAchieved === null || rawAchieved === undefined) return [];
  const str = String(rawAchieved).trim();
  if (!str) return [];
  const matches = str.match(/\d+/g);
  if (!matches) return [];
  return matches.map((n) => parseInt(n, 10)).filter((n) => Number.isFinite(n));
}

/**
 * Evaluates actual completed sets, reps, weights & effort from a live workout session and computes
 * concrete harder/steady/easier exercise targets for the athlete's next session without overtraining.
 */
export function evaluateLiveWorkoutPerformance({
  plannedExercises = [],
  completedExercises = [],
  elapsedSeconds = 0,
  scheduleFatigue = null,
}) {
  const safePlanned = Array.isArray(plannedExercises) ? plannedExercises : [];
  const safeCompleted = Array.isArray(completedExercises) ? completedExercises : [];

  let totalPlannedSets = 0;
  let totalCompletedSets = 0;
  let outperformedCount = 0;
  let underperformedCount = 0;

  const adjustedExercises = safePlanned.map((ex, idx) => {
    const logged =
      safeCompleted[idx] ||
      safeCompleted.find((c) => String(c?.name || '').toLowerCase() === String(ex?.name || '').toLowerCase()) ||
      {};

    const plannedSets = Math.max(1, Number(ex?.sets) || 3);
    const setsCompleted = Math.max(0, Number(logged?.sets_completed ?? plannedSets));
    totalPlannedSets += plannedSets;
    totalCompletedSets += setsCompleted;

    const plannedRepMeta = parseRepRange(ex?.reps || '8-10');
    const achievedNums = parseAchievedNumbers(logged?.reps_achieved);
    const isCustomLoggedReps =
      logged?.reps_achieved !== undefined &&
      String(logged.reps_achieved).trim() !== '' &&
      String(logged.reps_achieved).trim() !== String(ex?.reps || '').trim();
    const loggedWeight = Number(logged?.weight_achieved);
    const hasLoggedWeight = Number.isFinite(loggedWeight) && loggedWeight > 0;
    const effort = String(logged?.effort || '').toLowerCase().trim();

    let exerciseStatus = 'steady';
    const nextEx = { ...ex };

    if (setsCompleted < plannedSets) {
      exerciseStatus = 'easier';
      underperformedCount++;
    } else if (isCustomLoggedReps && achievedNums.length > 0 && plannedRepMeta.min !== null) {
      const avgAchieved =
        achievedNums.reduce((sum, n) => sum + n, 0) / achievedNums.length;
      if (avgAchieved >= plannedRepMeta.max + 1) {
        exerciseStatus = 'harder';
        outperformedCount++;
      } else if (avgAchieved >= plannedRepMeta.max && effort !== 'hard') {
        // Hit top of rep bracket cleanly -> ready for upward overload
        exerciseStatus = 'harder';
        outperformedCount++;
      } else if (avgAchieved < plannedRepMeta.min) {
        exerciseStatus = 'easier';
        underperformedCount++;
      } else if (effort === 'easy' && avgAchieved >= plannedRepMeta.min) {
        exerciseStatus = 'harder';
        outperformedCount++;
      } else if (effort === 'hard' && avgAchieved <= plannedRepMeta.min) {
        exerciseStatus = 'easier';
        underperformedCount++;
      }
    } else if (effort === 'easy' && setsCompleted >= plannedSets) {
      exerciseStatus = 'harder';
      outperformedCount++;
    } else if (effort === 'hard' && setsCompleted <= plannedSets) {
      exerciseStatus = 'easier';
      underperformedCount++;
    }

    const setCap =
      scheduleFatigue?.isEveryDay
        ? idx < 2
          ? scheduleFatigue.maxSetsPerCompound || 4
          : scheduleFatigue.maxSetsPerAccessory || 3
        : idx < 2
          ? scheduleFatigue?.maxSetsPerCompound || 4
          : scheduleFatigue?.maxSetsPerAccessory || 3;

    const cleanPreviousNotes = String(ex?.notes || '')
      .replace(/\s*•?\s*Live adaptation:[^•]*/gi, '')
      .trim();

    if (exerciseStatus === 'harder') {
      const currentMax = plannedRepMeta.max ?? 10;
      if (!plannedRepMeta.unit && currentMax >= 15 && plannedSets < setCap && !scheduleFatigue?.isEveryDay) {
        nextEx.sets = plannedSets + 1;
        nextEx.reps = bumpRepString(ex?.reps, 1, 5);
      } else {
        nextEx.reps = bumpRepString(ex?.reps, 2, 10);
        nextEx.sets = Math.min(setCap, plannedSets);
      }
      const loadHint = hasLoggedWeight
        ? ` Consider +2.5–5 load progression above ${loggedWeight}.`
        : '';
      nextEx.notes = `${cleanPreviousNotes ? `${cleanPreviousNotes} • ` : ''}Live adaptation: Increased target after strong performance.${loadHint}`;
    } else if (exerciseStatus === 'easier') {
      const missedMultipleSets = plannedSets - setsCompleted >= 2 || (plannedSets >= 3 && setsCompleted <= plannedSets - 1);
      if (missedMultipleSets && plannedSets > 2) {
        nextEx.sets = plannedSets - 1;
        nextEx.reps = bumpRepString(ex?.reps, -1, -5);
      } else {
        nextEx.sets = Math.min(setCap, plannedSets);
        nextEx.reps = bumpRepString(ex?.reps, -1, -5);
      }
      nextEx.rest_seconds = Math.min(180, (Number(ex?.rest_seconds) || 75) + 15);
      nextEx.notes = `${cleanPreviousNotes ? `${cleanPreviousNotes} • ` : ''}Live adaptation: Scaled target down slightly to rebuild clean reps with full recovery.`;
    } else {
      // Matched all prescribed sets cleanly -> apply steady progressive overload step
      nextEx.sets = Math.min(setCap, plannedSets);
      nextEx.reps = bumpRepString(ex?.reps, 1, 5);
      if (hasLoggedWeight) {
        nextEx.notes = `${cleanPreviousNotes ? `${cleanPreviousNotes} • ` : ''}Live adaptation: Last logged @ ${loggedWeight} — push +1 clean rep.`;
      }
    }

    return {
      ...nextEx,
      _adaptationStatus: exerciseStatus,
    };
  });

  const completionRatio =
    totalPlannedSets > 0 ? totalCompletedSets / totalPlannedSets : 1;

  let trajectory = 'steady';
  let direction = 'steady';

  if (completionRatio < 0.85 || underperformedCount > outperformedCount) {
    trajectory = 'recovering';
    direction = 'easier';
  } else if (outperformedCount > underperformedCount) {
    trajectory = 'accelerating';
    direction = 'harder';
  }

  const durationMinutes = Math.round((Number(elapsedSeconds) || 0) / 60);
  const changes = adjustedExercises.map((nextEx, idx) => {
    const prev = safePlanned[idx] || {};
    return {
      name: nextEx.name,
      previous: `${prev.sets || nextEx.sets}×${prev.reps || nextEx.reps}`,
      next: `${nextEx.sets}×${nextEx.reps}`,
      status: nextEx._adaptationStatus,
    };
  });

  const cleanAdjustedExercises = adjustedExercises.map(({ _adaptationStatus, ...rest }) => rest);

  let summary = '';
  let coachResponse = '';
  let projectedOutlook = '';

  if (direction === 'harder') {
    summary = `Next session intensified (+reps/load overload across ${outperformedCount} strong movement${outperformedCount === 1 ? '' : 's'}).`;
    coachResponse = 'You outperformed or mastered your prescribed targets today — your next session is dialed up to push progressive overload without overtraining.';
    projectedOutlook = 'Accelerating strength curve: increased target overload locked into upcoming weeks.';
  } else if (direction === 'easier') {
    summary = `Next session scaled easier (-sets/-reps & +15s rest) after ${totalCompletedSets}/${totalPlannedSets} completed sets (${durationMinutes}m).`;
    coachResponse = 'Smart autoregulation: your next session is dialed back slightly so you hit crisp reps without grinding into fatigue.';
    projectedOutlook = 'Recovery-adjusted curve: rebuilding clean technical momentum before ramping load back up.';
  } else {
    summary = `All ${totalCompletedSets}/${totalPlannedSets} sets locked in cleanly — next session nudged +1 rep progressive overload.`;
    coachResponse = 'Consistent execution today. Your next session bumps targets slightly to guarantee steady week-to-week overload.';
    projectedOutlook = 'Steady progressive overload trajectory maintained across upcoming sessions.';
  }

  return {
    trajectory,
    direction,
    completionRatio,
    totalPlannedSets,
    totalCompletedSets,
    adjustedExercises: cleanAdjustedExercises,
    changes,
    summary,
    coachResponse,
    projectedOutlook,
  };
}

/**
 * Automatically adapts a Progress+ athlete's next session and remaining weeks
 * immediately when they finish a live workout, based on actual sets, reps, weight & effort.
 */
export function applyLivePerformanceAdaptation({
  currentProgram,
  currentWeek = 1,
  currentDayIndex = -1,
  dayName = '',
  plannedExercises = [],
  completedExercises = [],
  elapsedSeconds = 0,
  user = null,
}) {
  const workoutDays = resolveWorkoutDays({
    workoutDays: currentProgram?.macrocycle?.training_days || user?.training_days,
    requirements: user?.training_requirements || '',
    goalDescription: currentProgram?.goal || '',
  });
  const effectiveSessionMinutes =
    Number(currentProgram?.macrocycle?.athlete_profile?.session_minutes) ||
    Number(user?.session_minutes) ||
    parseSessionMinutesFromText(`${user?.training_requirements || ''} ${currentProgram?.goal || ''}`) ||
    60;
  const scheduleFatigue = analyzeScheduleFatigue(workoutDays, effectiveSessionMinutes);

  const evaluation = evaluateLiveWorkoutPerformance({
    plannedExercises,
    completedExercises,
    elapsedSeconds,
    scheduleFatigue,
  });

  if (!currentProgram?.microcycles || !Array.isArray(currentProgram.microcycles)) {
    return {
      updatedProgram: currentProgram,
      evaluation,
      nextSessionPreview: [],
    };
  }

  const updatedProgram = applyPostWorkoutAdaptation({
    currentProgram,
    currentWeek,
    currentDayIndex,
    dayName,
    adjustedExercises: evaluation.adjustedExercises,
    checkinSummary: evaluation.summary,
    coachResponse: evaluation.coachResponse,
    trajectory: evaluation.trajectory,
    projectedOutlook: evaluation.projectedOutlook,
    fitnessGoals: user?.fitness_goals,
    weightGoals: user?.weight_goals,
    requirements: user?.training_requirements || '',
    equipment: user?.available_equipment || '',
    currentSkills: user?.current_skills || '',
    workoutDays,
    sessionMinutes: effectiveSessionMinutes,
  });

  const targetWeekday = extractWeekdayFromDayName(dayName || '');
  const targetSuffix = stripLeadingDayPrefix(dayName || '').toLowerCase();
  const currentWeekCycle = updatedProgram.microcycles?.find(
    (m) => Number(m.week_number) === Number(currentWeek)
  );
  const laterSameSplitDay =
    currentDayIndex >= 0 && targetSuffix
      ? (currentWeekCycle?.days || []).find(
          (d, idx) =>
            idx > currentDayIndex &&
            stripLeadingDayPrefix(d.day_name).toLowerCase() === targetSuffix
        )
      : null;

  const nextWeekCycle = updatedProgram.microcycles?.find(
    (m) => Number(m.week_number) === Number(currentWeek) + 1
  );
  const nextWeekMatchingDay = nextWeekCycle?.days?.find(
    (d) =>
      d.day_name === dayName ||
      (targetWeekday && extractWeekdayFromDayName(d.day_name) === targetWeekday) ||
      (targetSuffix && stripLeadingDayPrefix(d.day_name).toLowerCase() === targetSuffix)
  );
  const nextDay = laterSameSplitDay || nextWeekMatchingDay;

  const nextSessionPreview = (nextDay?.exercises || evaluation.adjustedExercises).map((ex, idx) => {
    const prev = plannedExercises[idx] || {};
    return {
      name: ex.name,
      before: `${prev.sets || ex.sets}×${prev.reps || ex.reps}`,
      after: `${ex.sets}×${ex.reps}`,
    };
  });

  return {
    updatedProgram,
    evaluation,
    nextSessionDayName: nextDay?.day_name || dayName,
    nextSessionPreview,
  };
}

