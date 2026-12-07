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
import {
  classifyExercise as classifyHeatmapExercise,
  MUSCLE_GROUPS,
} from './muscleDistribution.js';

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

function normalizeMovementText(raw = '') {
  return String(raw || '')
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
}

function extractMovementEssence(raw = '') {
  const noParens = String(raw || '').replace(/\([^)]*\)/g, ' ');
  return normalizeMovementText(noParens)
    .split(' ')
    .filter((w) => w && !MOVEMENT_MODIFIER_WORDS.has(w))
    .join(' ');
}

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

function getMovementTags(raw = '') {
  const normalized = normalizeMovementText(raw);
  const tags = [];
  for (const [tag, regex] of MOVEMENT_PATTERN_TAGS) {
    if (regex.test(normalized)) tags.push(tag);
  }
  return tags;
}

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

  // Timed holds (e.g. planks, hangs: 30s -> 35s -> 40s)
  if (parsed.unit && parsed.unit.toLowerCase().startsWith('s')) {
    if (phase === 2) {
      return overload === 'phase2_peak' ? `${parsed.min + 10}s` : `${parsed.min + 5}s`;
    }
    if (phase === 3) {
      return overload === 'taper_pr' ? `${Math.min(60, parsed.min + 10)}s (Benchmark)` : `${parsed.min + 15}s`;
    }
    return `${parsed.min}s`;
  }

  // Rep ranges for strength / hypertrophy (e.g. 8-10)
  if (parsed.isRange) {
    if (phase === 2) {
      const newMin = Math.max(4, parsed.min - 2);
      const newMax = Math.max(newMin + 2, parsed.max - 2);
      return formatRepRange(newMin, newMax);
    }
    if (phase === 3) {
      if (overload === 'taper_pr') {
        const bMin = Math.max(3, parsed.min - 2);
        const bMax = Math.max(bMin + 2, parsed.max - 2);
        return `${formatRepRange(bMin, bMax)} (Benchmark)`;
      }
      const newMin = Math.max(3, parsed.min - 4);
      const newMax = Math.max(newMin + 2, parsed.max - 4);
      return formatRepRange(newMin, newMax);
    }
    return formatRepRange(parsed.min, parsed.max);
  }

  // Single number reps (e.g. 8 reps -> 6-8 in phase 2 -> 3-5 in phase 3)
  if (phase === 2) return `${Math.max(4, parsed.min - 1)}`;
  if (phase === 3) {
    if (overload === 'taper_pr') return `${Math.max(3, parsed.min - 2)} (Benchmark)`;
    return `${Math.max(3, parsed.min - 2)}`;
  }
  return `${parsed.min}`;
}

export const PHASE_METADATA = [
  {
    mesoIndex: 0,
    name: 'Foundation & Capacity',
    focus: 'Build movement mechanics, tendon tolerance, work capacity, and baseline volume.',
  },
  {
    mesoIndex: 1,
    name: 'Intensification & Overload',
    focus: 'Drive progressive overload, higher mechanical tension, and explosive force production.',
  },
  {
    mesoIndex: 2,
    name: 'Peak, Assessment & Consolidation',
    focus: 'Refine goal-specific strength/skill performance, consolidate gains, and assess progress safely at 1-2 RIR.',
  },
];

export const WEEK_CONFIGS = [
  {
    weekNumber: 1,
    mesoIndex: 0,
    phase: 1,
    weekType: 'Foundation',
    overload: 'baseline',
    predicted_focus: 'Movement Baseline: Establish movement mechanics, cadence & base capacity.',
    target_rir: '2-3 RIR',
    volume_delta: 'Baseline (100%)',
  },
  {
    weekNumber: 2,
    mesoIndex: 0,
    phase: 1,
    weekType: 'Accumulation',
    overload: 'volume',
    predicted_focus: 'Volume Accumulation: +1 set on primary lifts (~+20% work capacity) with crisp execution.',
    target_rir: '2-3 RIR',
    volume_delta: '+20% volume',
  },
  {
    weekNumber: 3,
    mesoIndex: 0,
    phase: 1,
    weekType: 'Intensification',
    overload: 'intensity',
    predicted_focus: 'Phase 1 Intensification: Target +1-2 reps per set, driving towards 1-2 RIR.',
    target_rir: '1-2 RIR',
    volume_delta: 'High volume density',
  },
  {
    weekNumber: 4,
    mesoIndex: 0,
    phase: 1,
    weekType: 'Deload',
    overload: 'recovery',
    predicted_focus: 'Active Deload: -40% volume reduction to dissipate systemic fatigue and trigger supercompensation.',
    target_rir: '3-4 RIR (Recovery)',
    volume_delta: '-40% volume',
  },
  {
    weekNumber: 5,
    mesoIndex: 1,
    phase: 2,
    weekType: 'Accumulation',
    overload: 'phase2_base',
    predicted_focus: 'Mesocycle 2 Kickoff: Heavier mechanical tension, strict 3s eccentric tempo, or next progression tier.',
    target_rir: '2 RIR',
    volume_delta: 'Heavy tension threshold',
  },
  {
    weekNumber: 6,
    mesoIndex: 1,
    phase: 2,
    weekType: 'Accumulation',
    overload: 'phase2_volume',
    predicted_focus: 'Volume Overload: Expand sets under heavier loading bracket (+15% volume threshold).',
    target_rir: '1-2 RIR',
    volume_delta: '+15% Phase 2 volume',
  },
  {
    weekNumber: 7,
    mesoIndex: 1,
    phase: 2,
    weekType: 'Intensification',
    overload: 'phase2_peak',
    predicted_focus: 'Phase 2 Peak: Maximum controlled loading, pushing upper threshold before recovery.',
    target_rir: '1 RIR',
    volume_delta: 'Peak density',
  },
  {
    weekNumber: 8,
    mesoIndex: 1,
    phase: 2,
    weekType: 'Deload',
    overload: 'recovery',
    predicted_focus: 'Mid-Cycle Deload: Connective tissue restoration and CNS recovery.',
    target_rir: '3-4 RIR',
    volume_delta: '-40% volume',
  },
  {
    weekNumber: 9,
    mesoIndex: 2,
    phase: 3,
    weekType: 'Intensification',
    overload: 'phase3_base',
    predicted_focus: 'Mesocycle 3 Peak Power: Explosive concentric speed, lower rep brackets, maximal motor recruitment.',
    target_rir: '1-2 RIR',
    volume_delta: 'High neural intensity',
  },
  {
    weekNumber: 10,
    mesoIndex: 2,
    phase: 3,
    weekType: 'Peak',
    overload: 'phase3_overload',
    predicted_focus: 'Neural Overload: Heavy compound strength & crisp skill quality with full 90-180s recovery intervals.',
    target_rir: '1 RIR (Controlled Peak)',
    volume_delta: 'High compound tension',
  },
  {
    weekNumber: 11,
    mesoIndex: 2,
    phase: 3,
    weekType: 'Peak',
    overload: 'phase3_climax',
    predicted_focus: 'Cycle Peak: Express accumulated adaptations cleanly without reckless failure grinding.',
    target_rir: '1 RIR (Controlled Peak)',
    volume_delta: 'Peak capacity',
  },
  {
    weekNumber: 12,
    mesoIndex: 2,
    phase: 3,
    weekType: 'Taper',
    overload: 'taper_pr',
    predicted_focus: 'Taper, Assessment & Consolidation: Reduced volume to clear fatigue and evaluate measurable progress safely (1-2 RIR).',
    target_rir: '1-2 RIR (Benchmark Assessment)',
    volume_delta: 'Taper (-35% volume)',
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
  level = 'intermediate',
  age = null,
  highFatigue = false,
}) {
  const baseSets = Math.max(1, Number(exercise.sets) || 3);
  const baseReps = String(exercise.reps || '10');
  const baseRest = Math.max(30, Number(exercise.rest_seconds) || 60);
  const isCompound = exIndex < 2;
  const isSecondary = exIndex >= 2 && exIndex < 4;

  const { overload, phase, target_rir, volume_delta } = weekConfig;

  const normLevel = String(level || 'intermediate').trim().toLowerCase();
  const isBeginner = normLevel === 'beginner';
  const ageNum = Number(age);
  const isMasters45 = Number.isFinite(ageNum) && ageNum >= 45;
  const isMasters55 = Number.isFinite(ageNum) && ageNum >= 55;
  const isEffectiveHighFatigue = Boolean(highFatigue) || trajectory === 'recovering';

  let targetSets = baseSets;
  let targetReps = baseReps;
  let targetRest = baseRest;
  let effectiveTargetRir = target_rir;
  let predictedProgress = '';
  let periodizationNote = '';

  const isCalisthenics = trainingType === 'calisthenics' || trainingType === 'weighted_calisthenics';
  const isWeights = trainingType === 'weights';
  const isTimedAerobicBlock = /\bmin(?:utes?)?\b/i.test(baseReps);
  const preventSetJump = isEveryDay || isBeginner || isMasters55 || isEffectiveHighFatigue;

  if (isTimedAerobicBlock) {
    const isDeloadOrTaper = overload === 'recovery' || overload === 'taper_pr';
    targetSets = 1;
    targetReps = isDeloadOrTaper ? '12-15 min easy' : baseReps;
    targetRest = 30;
    effectiveTargetRir = isDeloadOrTaper ? '4 RIR (Recovery)' : '3 RIR (Aerobic)';
    predictedProgress = isDeloadOrTaper
      ? 'Reduced aerobic flush preserving freshness for peak performance'
      : 'Steady aerobic Zone-2 capacity building recovery & work tolerance';
    periodizationNote = isDeloadOrTaper
      ? 'Keep aerobic pace extra conversational to clear residual fatigue.'
      : 'Steady nasal-breathing Zone 2 cadence without accumulating soreness.';
  } else if (isRecoveryDay) {
    const isDeloadWeek = overload === 'recovery' || overload === 'taper_pr';
    targetSets = isDeloadWeek ? Math.max(2, baseSets - 1) : Math.min(3, baseSets);
    targetReps =
      overload === 'baseline' || isDeloadWeek
        ? baseReps
        : bumpRepString(baseReps, phase >= 2 ? 1 : 0, 5);
    targetRest = Math.min(90, Math.max(45, baseRest));
    effectiveTargetRir = isDeloadWeek ? '3-4 RIR (Recovery)' : '2-3 RIR (Fatigue-Managed)';
    predictedProgress = isDeloadWeek
      ? 'Active deload & joint mobility: flush fatigue and restore connective tissue (3-4 RIR)'
      : 'Recovery-modulated day: crisp technique, blood flow & core/joint care without CNS strain (2-3 RIR)';
    periodizationNote = isDeloadWeek
      ? 'Deload recovery day: easy 3-4 RIR pace to clear residual fatigue.'
      : 'Fatigue-managed low-CNS session: stop 2-3 reps shy of failure to keep performance high on primary lift days.';
  } else {
    switch (overload) {
      case 'baseline':
        targetSets = baseSets;
        targetReps = baseReps;
        targetRest = baseRest;
        predictedProgress = 'Movement baseline: establish clean tempo, 1-2 RIR, and manage fatigue';
        periodizationNote = 'Baseline: 1-2 RIR, manage fatigue, and establish clean cadence.';
        break;

      case 'volume':
        targetSets = isCompound && !preventSetJump ? baseSets + 1 : baseSets;
        targetReps = isCompound && !preventSetJump ? baseReps : bumpRepString(baseReps, 1, 5);
        targetRest = baseRest;
        predictedProgress =
          isCompound && !preventSetJump
            ? 'Projected +1 set volume (+25% work capacity, 1-2 RIR)'
            : 'Projected +1 rep progressive overload (fatigue-managed volume)';
        periodizationNote = preventSetJump
          ? 'Fatigue-managed accumulation: +1 rep progression while capping sets to protect recovery.'
          : 'Volume accumulation: +1 set on primary lifts, +1 rep on accessories (1-2 RIR).';
        break;

      case 'intensity':
        targetSets = isCompound && !preventSetJump ? baseSets + 1 : baseSets;
        targetReps = bumpRepString(baseReps, isCompound ? 1 : 2, isCompound ? 5 : 10);
        targetRest = baseRest + 15;
        predictedProgress = isWeights
          ? 'Projected +2.5-5 lbs load or +1-2 reps per set (1-2 RIR)'
          : 'Projected +1-2 reps per set with full range of motion (1-2 RIR)';
        periodizationNote = 'Phase 1 peak: +1-2 reps overload pushing toward 1-2 RIR.';
        break;

      case 'recovery':
        targetSets = Math.max(isCompound ? 2 : 1, baseSets - 1);
        targetReps = baseReps;
        targetRest = baseRest;
        predictedProgress = 'Deload target: -40% volume to supercompensate for next phase';
        periodizationNote = 'Active deload: reduced volume clears systemic fatigue and primes muscle recovery.';
        break;

      case 'phase2_base':
        targetSets = baseSets;
        targetReps = isCalisthenics && !isCompound
          ? bumpRepString(baseReps, 2, 10)
          : progressRepsForPhase(baseReps, 2, overload);
        targetRest = baseRest + 15;
        predictedProgress = isCalisthenics
          ? 'Phase 2: Stricter 3-0-1-0 eccentric tempo or elevated progression leverage (1-2 RIR)'
          : 'Phase 2: Heavier resistance threshold (~+5-8% load) with strict control (1-2 RIR)';
        periodizationNote = 'Phase 2 base: heavier resistance threshold, 1-2 RIR, focused mechanical tension.';
        break;

      case 'phase2_volume':
        targetSets = isCompound && !preventSetJump ? baseSets + 1 : baseSets;
        targetReps = isCompound
          ? progressRepsForPhase(baseReps, 2, overload)
          : bumpRepString(progressRepsForPhase(baseReps, 2, overload), 1, 5);
        targetRest = baseRest + 15;
        predictedProgress = 'Projected +15% tonnage under stricter Phase 2 tension';
        periodizationNote = 'Volume overload: 3s eccentric, progressive tension with controlled RIR.';
        break;

      case 'phase2_peak':
        targetSets = isCompound && !preventSetJump ? baseSets + 1 : baseSets;
        targetReps = bumpRepString(progressRepsForPhase(baseReps, 2, overload), 1, 5);
        targetRest = baseRest + 30;
        if (isHighFrequency || isBeginner || isMasters45) {
          effectiveTargetRir = isBeginner || isMasters55 ? '2 RIR (Protective)' : '1-2 RIR (CNS-Managed)';
        }
        predictedProgress = isHighFrequency || isBeginner || isMasters45
          ? 'Phase 2 peak intensity: controlled progressive load with 1-2 RIR to preserve recovery'
          : 'Phase 2 peak intensity: +1 rep at heavier Phase 2 loading (1 RIR)';
        periodizationNote = isHighFrequency || isBeginner || isMasters45
          ? 'Phase 2 peak (recovery-protected): crisp reps stopping 1-2 reps short of failure.'
          : 'Phase 2 peak: maximum controlled loading pushing upper rep threshold.';
        break;

      case 'phase3_base':
        targetSets = baseSets;
        targetReps = isCalisthenics && !isCompound
          ? bumpRepString(baseReps, 3, 15)
          : progressRepsForPhase(baseReps, 3, overload);
        targetRest = baseRest + 30;
        predictedProgress = isCalisthenics
          ? wantsSkills
            ? 'Phase 3: Explosive concentric power / advanced skill tier (1-2 RIR)'
            : 'Phase 3: Explosive concentric power / advanced bodyweight progression (1-2 RIR)'
          : 'Phase 3: Heavy power recruitment (85%+ 1RM equivalent, 1-2 RIR)';
        periodizationNote = 'Phase 3 power: explosive intent on concentric phase, 1-2 RIR, full rest recovery.';
        break;

      case 'phase3_overload':
        targetSets = isCompound && !preventSetJump ? baseSets + 1 : baseSets;
        targetReps = isCompound
          ? progressRepsForPhase(baseReps, 3, overload)
          : bumpRepString(progressRepsForPhase(baseReps, 3, overload), 1, 5);
        targetRest = baseRest + 30;
        if (isHighFrequency || isBeginner || isMasters45) {
          effectiveTargetRir = isBeginner || isMasters55 ? '2 RIR (Protective)' : '1-2 RIR (CNS-Managed)';
        }
        predictedProgress = 'Projected top-end strength capacity with controlled neural fatigue';
        periodizationNote = 'Peak capacity: heavy compound work with full 120-210s recovery between sets.';
        break;

      case 'phase3_climax':
        targetSets = baseSets;
        targetReps = bumpRepString(progressRepsForPhase(baseReps, 3, overload), 1, 5);
        targetRest = baseRest + 45;
        if (isHighFrequency || isBeginner || isMasters45) {
          effectiveTargetRir = isBeginner || isMasters55 ? '2 RIR (Protective)' : '1-2 RIR (CNS-Managed)';
        }
        predictedProgress = 'Cycle climax: Near-maximal threshold (+1 rep peak expression) before taper';
        periodizationNote = 'Cycle climax: express accumulated adaptations across all key movements with fatigue managed.';
        break;

      case 'taper_pr':
        targetSets = Math.max(isCompound ? 2 : 1, baseSets - 1);
        targetReps = progressRepsForPhase(baseReps, 3, overload);
        targetRest = baseRest + 30;
        predictedProgress = 'Controlled benchmark assessment: demonstrate measurable progress at 1-2 RIR with clean form';
        periodizationNote = 'Taper & safe assessment: lower volume clears fatigue while submaximal benchmark sets confirm 12-week progress (stop 1-2 reps short of failure).';
        break;

      default:
        break;
    }

    const numericSess = Number(sessionMinutes);
    const hasExplicitSess = Number.isFinite(numericSess) && numericSess > 0;
    const effectiveSess = hasExplicitSess ? numericSess : 60;
    const isMicroExpress = hasExplicitSess && effectiveSess <= 25;
    const isExpress = hasExplicitSess && effectiveSess <= 35;
    const volumeSpec = computeSessionVolumeTarget({
      sessionMinutes: effectiveSess,
      level: normLevel,
      age: ageNum,
      scheduleFatigue: { isEveryDay, isHighFrequency },
      highFatigue: isEffectiveHighFatigue,
    });

    if (isMicroExpress) {
      targetSets = Math.min(3, targetSets);
      targetRest = Math.min(75, targetRest);
      periodizationNote = `${periodizationNote} Keep crisp 60–75s rests or pair as antagonist supersets to finish inside 20 minutes.`;
    } else if (isExpress) {
      targetSets = Math.min(isCompound ? 3 : 3, targetSets);
      targetRest = Math.min(90, targetRest);
    } else {
      // Scale adequate rest intervals upward with longer sessions to optimize ATP/CNS recovery and reduce junk volume
      const minAdequateRest = isCompound
        ? volumeSpec.compoundRestSeconds
        : isSecondary
          ? volumeSpec.secondaryRestSeconds
          : volumeSpec.accessoryRestSeconds;
      const maxRestCeiling = effectiveSess >= 105 ? 240 : 180;
      targetRest = Math.min(maxRestCeiling, Math.max(targetRest, minAdequateRest));

      const roleCap = isCompound
        ? volumeSpec.compoundSets
        : isSecondary
          ? volumeSpec.secondarySets
          : volumeSpec.accessorySets;
      const freqCap = isEveryDay
        ? isCompound ? (effectiveSess >= 105 ? 4 : 3) : 3
        : isHighFrequency
          ? isCompound ? 4 : 3
          : isCompound ? 4 : 3;
      const finalSetCap = overload === 'recovery' || overload === 'taper_pr'
        ? Math.max(2, roleCap - 1)
        : Math.min(roleCap, freqCap);
      targetSets = Math.min(finalSetCap, targetSets);
    }

    if (isBeginner && overload !== 'recovery') {
      effectiveTargetRir = phase === 1 && overload === 'baseline' ? '2-3 RIR' : '2 RIR (Foundation)';
    } else if (isMasters55 && overload !== 'recovery') {
      effectiveTargetRir = '2 RIR (Joint-Protected)';
    } else if (isEffectiveHighFatigue && overload !== 'recovery') {
      targetSets = Math.max(2, targetSets - (isCompound ? 0 : 1));
      effectiveTargetRir = '2-3 RIR (Fatigue-Regulated)';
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
      /active\s+recovery|joint\s+(?:care|restoration|conditioning)|mobility\s*&\s*(?:core|technique)|balance\s*(?:day|&\s*handstand|&\s*core)/i.test(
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
  const level = options.level || options.fitnessLevel || 'intermediate';
  const age = options.age ?? null;
  const highFatigue = Boolean(options.highFatigue);
  const resolvedDays = resolveWorkoutDays({ ...options, existingDays: baseWeek1.days });
  const prefs = parseOnboardingPreferences(options);
  const scheduleFatigue = analyzeScheduleFatigue(resolvedDays, prefs.sessionMinutes, {
    level,
    age,
    highFatigue,
  });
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
            level,
            age,
            highFatigue,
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
      workoutType = `${workoutType} (Deload & Recovery)`;
    } else if (isRecoveryDay) {
      workoutType = `${workoutType}`;
    } else if (overload === 'phase3_climax' || overload === 'phase3_overload') {
      workoutType = `${workoutType} (Peak Intensity)`;
    } else if (overload === 'taper_pr') {
      workoutType = `${workoutType} (Benchmark & Taper)`;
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
        level,
        age,
        highFatigue,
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
      name: wantsSkills ? 'Low-Fatigue Skill Alignment & Wrist Prep' : 'Light Arm Circles & Thoracic Scapular Wall Slides',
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

  const specialGoals = prefs.specialGoals || {};
  const longRestBoost = targetMinutes >= 135 ? 30 : targetMinutes >= 85 ? 15 : 0;

  // Focus-area & specialty goal priority boosters (every stated goal/focus gets concrete exercise representation)
  if ((category === 'push' || category === 'upper' || category === 'full_body') && focusAreas.chest) {
    if (allowWeights && !eq.bodyweightOnly) {
      pushItem({
        name: eq.noCablesOrMachines ? 'Incline Dumbbell Fly' : 'Low-to-High Cable Chest Fly',
        sets: 3,
        reps: '12-15',
        rest_seconds: 60 + longRestBoost,
        notes: 'High-SFR upper-chest isolation keeping shoulders packed (1-2 RIR).',
        activation_cue: 'Sweep elbows inward rather than clapping weights.',
      });
    } else {
      pushItem({
        name: isAdvanced ? 'Ring Chest Flyes (or Deep Deficit Push-ups)' : 'Deficit Push-ups with 2s Chest Pause',
        sets: 3,
        reps: isAdvanced ? '8-12' : '10-12',
        rest_seconds: 75 + longRestBoost,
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
        rest_seconds: 60 + longRestBoost,
        notes: 'Deep unilateral lat stretch with zero lower-back fatigue (1-2 RIR).',
        activation_cue: 'Drive elbow straight down toward hip pocket.',
      });
    } else {
      pushItem({
        name: isAdvanced ? 'Single-Arm Ring Row (Anti-Rotation)' : 'Wide-Grip Inverted Bodyweight Rows',
        sets: 3,
        reps: isAdvanced ? '8-10 each side' : '10-12',
        rest_seconds: 75 + longRestBoost,
        notes: 'Upper-back width and unilateral balance without spinal strain.',
        activation_cue: 'Retract shoulder blade before bending elbow.',
      });
    }
  }

  if ((category === 'push' || category === 'upper' || category === 'full_body') && focusAreas.shoulders) {
    pushItem({
      name: allowWeights && !eq.bodyweightOnly ? 'Standing Dumbbell Lateral Raises' : 'Elevated Pike Push-ups (Slow Tempo)',
      sets: 3,
      reps: allowWeights && !eq.bodyweightOnly ? '12-15' : '8-10',
      rest_seconds: 75 + longRestBoost,
      notes: 'Targeted shoulder cap development with strict scapular control (1-2 RIR).',
      activation_cue: 'Lead with elbows and keep traps relaxed.',
    });
  }

  if ((category === 'push' || category === 'pull' || category === 'upper' || category === 'full_body') && focusAreas.arms) {
    pushItem({
      name: allowWeights && !eq.bodyweightOnly ? 'Standing Incline Dumbbell Bicep Curl' : 'Bodyweight Ring / Bar Bicep Curls',
      sets: 3,
      reps: '10-12',
      rest_seconds: 60 + longRestBoost,
      notes: 'Targeted arm hypertrophy with full stretch and 3s eccentric (1-2 RIR).',
      activation_cue: 'Keep upper arms pinned steady without swinging.',
    });
    pushItem({
      name: allowWeights && !eq.bodyweightOnly
        ? eq.noCablesOrMachines ? 'Overhead Dumbbell Triceps Extension' : 'Overhead Cable Rope Triceps Extension'
        : 'Bodyweight Ring / Bar Triceps Extensions',
      sets: 3,
      reps: '10-12',
      rest_seconds: 60 + longRestBoost,
      notes: 'Long-head triceps focus balancing upper-arm growth.',
      activation_cue: 'Keep elbows tucked cleanly.',
    });
  }

  if (specialGoals.wantsBalance && category !== 'legs') {
    pushItem({
      name: wantsSkills || !isWeights
        ? 'Chest-to-Wall Handstand Alignment & Wrist Balance Holds'
        : 'Single-Leg Balance & Pallof Stability Holds',
      sets: 3,
      reps: '25-30s',
      rest_seconds: 75,
      notes: 'Dedicated proprioceptive balance and alignment skill work (2-3 RIR).',
      activation_cue: 'Grip floor with fingertips/tripod foot and stack joints vertically.',
    });
  }

  if (specialGoals.wantsMobilityFlexibility) {
    pushItem({
      name: 'World\'s Greatest Stretch & Hip/Thoracic 90-90 Flow',
      sets: 2,
      reps: '8 each side',
      rest_seconds: 45,
      notes: 'Improves active hip, hamstring, and thoracic flexibility with zero fatigue cost.',
      activation_cue: 'Move smoothly into end range with calm nasal breathing.',
    });
  }

  if (focusAreas.core || specialGoals.wantsCoreEverySession) {
    pushItem({
      name: isAdvanced && !eq.noPullupBar ? 'Strict Hanging Toes-to-Bar' : 'Hollow Body Hold',
      sets: 3,
      reps: isAdvanced && !eq.noPullupBar ? '8-12' : '30-40s',
      rest_seconds: 60,
      notes: 'Dedicated progressive core compression & anti-extension control.',
      activation_cue: 'Tuck ribs toward pelvis and keep lower back braced.',
    });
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
      name: allowWeights && !eq.noCablesOrMachines && !eq.bodyweightOnly ? 'Rope Face Pulls with External Rotation' : 'Light Arm Circles & Thoracic Scapular Wall Slides',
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
        name: eq.noBench ? 'Neutral-Grip Dumbbell Floor Press' : 'Incline Dumbbell Bench Press',
        sets: 4,
        reps: isAdvanced ? '6-10' : '8-12',
        rest_seconds: 90,
        notes: 'Balanced upper-chest & shoulder overload (1-2 RIR).',
        activation_cue: eq.noBench ? 'Keep elbows at 45 degrees and scapulae pinned.' : 'Set bench 30 degrees and retract shoulder blades.',
      });
      pushItem({
        name: eq.noBench ? 'Single-Arm Supported Dumbbell Row' : 'Chest-Supported Dumbbell Row',
        sets: 4,
        reps: '8-12',
        rest_seconds: 90,
        notes: 'High-SFR upper-back hypertrophy without lumbar fatigue.',
        activation_cue: 'Pinch shoulder blades together at top.',
      });
      pushItem({
        name: 'Standing Dumbbell Overhead Press',
        sets: 3,
        reps: '8-10',
        rest_seconds: 90,
        notes: 'Strict vertical pressing strength with braced core (1-2 RIR).',
        activation_cue: 'Squeeze glutes and lock ribs down.',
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
        name: eq.noCablesOrMachines ? 'Dumbbell Prone Rear Delt Fly' : 'Rope Face Pulls with External Rotation',
        sets: 3,
        reps: '15',
        rest_seconds: 60,
        notes: 'Upper-back posture & shoulder prehab balance.',
        activation_cue: 'Lead smoothly with thumbs back.',
      });
      pushItem({
        name: eq.noBench ? 'Standing Dumbbell Bicep Curls' : 'Standing Incline Dumbbell Bicep Curl',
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
          ? 'Zone 2 Incline Walk / Bike / Conditioning Finisher'
          : 'Shadow Conditioning / Jump Rope / Mobility Cooldown',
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
  const scheduleFatigue = analyzeScheduleFatigue(resolvedDays, prefs.sessionMinutes, {
    level: calibration.effectiveLevel,
    age: options.age,
    highFatigue: options.highFatigue,
  });
  const volumeTarget = computeSessionVolumeTarget({
    sessionMinutes: prefs.sessionMinutes,
    level: calibration.effectiveLevel,
    age: options.age,
    scheduleFatigue,
    highFatigue: options.highFatigue,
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
  const isFatLossOrEndurance =
    !exclusions.noCardio &&
    /lose_weight|improve_endurance|endurance|fat\s*loss|cut|lean/.test(goalsText);

  const preSanitized = sanitizeMicrocycleExclusions(microcycle, {
    ...options,
    skipDayRenaming: true,
  });

  const maxRestCeiling = volumeTarget.targetMinutes >= 105 ? 240 : 180;
  const weeklyUsedNames = new Set();
  const weeklyUsedEssences = new Set();
  const weeklyUsedTags = new Set();

  const registerWeeklyExercise = (rawName = '') => {
    const norm = String(rawName || '').trim().toLowerCase();
    if (!norm) return;
    if (!/\bzone\s*2\b|brisk\s*walk|stationary\s*bike|conditioning\s*finisher/.test(norm)) {
      weeklyUsedNames.add(norm);
      const ess = extractMovementEssence(rawName);
      if (ess) weeklyUsedEssences.add(ess);
      for (const tag of getMovementTags(rawName)) {
        if (tag !== 'zone_2') weeklyUsedTags.add(tag);
      }
    }
  };

  const calibratedDays = preSanitized.days.map((day) => {
    const isRest =
      day?.is_rest_day ||
      (String(day?.workout_type || '').toLowerCase().includes('rest') &&
        (!Array.isArray(day?.exercises) || day.exercises.length === 0));
    if (isRest) return day;

    const isRecovery = isLowCnsDayMeta(day);
    let exercises = Array.isArray(day?.exercises) ? day.exercises.map((e) => ({ ...e })) : [];

    // 1. Express & compact session density trim + rest pacing
    if (prefs.sessionMinutes && prefs.sessionMinutes <= 25) {
      if (exercises.length > 3) exercises = exercises.slice(0, 3);
      if (!isRecovery) {
        exercises = exercises.map((ex, idx) => ({
          ...ex,
          sets: Math.min(3, Math.max(2, Number(ex.sets) || 3)),
          rest_seconds: Math.min(idx === 0 ? 75 : 60, Math.max(45, Number(ex.rest_seconds) || 60)),
          notes:
            idx < 2 && !String(ex.notes || '').toLowerCase().includes('superset')
              ? `${ex.notes ? `${ex.notes} ` : ''}High-density 20-min pace (alternate cleanly or rest 60–75s).`.trim()
              : ex.notes,
        }));
      }
    } else if (prefs.sessionMinutes && prefs.sessionMinutes <= 35) {
      if (exercises.length > 4) exercises = exercises.slice(0, 4);
      if (!isRecovery) {
        exercises = exercises.map((ex, idx) => ({
          ...ex,
          sets: Math.min(idx === 0 ? 3 : 3, Math.max(2, Number(ex.sets) || 3)),
          rest_seconds: Math.min(idx < 2 ? 90 : 60, Math.max(45, Number(ex.rest_seconds) || 60)),
        }));
      }
    } else if (prefs.sessionMinutes && prefs.sessionMinutes <= 48) {
      if (exercises.length > 5) exercises = exercises.slice(0, 5);
    }

    // 2. Scale adequate rest intervals & working sets proportionally without exceeding recovery caps
    if (!isRecovery && volumeTarget.targetMinutes >= 50) {
      exercises = exercises.map((ex, idx) => {
        const curSets = Math.max(1, Number(ex.sets) || 3);
        const curRest = Math.max(45, Number(ex.rest_seconds) || 60);
        const isTimedZone = /\bmin\b/i.test(String(ex.reps || ''));
        if (isTimedZone) return ex;

        let targetSets = curSets;
        let targetRest = curRest;
        if (idx < 2) {
          if (volumeTarget.targetMinutes >= 70 || curSets < volumeTarget.compoundSets) {
            targetSets = Math.max(curSets, volumeTarget.compoundSets);
          }
          targetRest = Math.max(curRest, volumeTarget.compoundRestSeconds || 135);
        } else if (idx < 4) {
          if (volumeTarget.targetMinutes >= 70) {
            targetSets = Math.max(curSets, volumeTarget.secondarySets);
          }
          targetRest = Math.max(curRest, volumeTarget.secondaryRestSeconds || 90);
        } else {
          targetRest = Math.max(curRest, volumeTarget.accessoryRestSeconds || 60);
        }

        const safeCap =
          idx < 2
            ? scheduleFatigue.maxSetsPerCompound
            : scheduleFatigue.maxSetsPerAccessory;
        return {
          ...ex,
          sets: Math.min(safeCap, targetSets),
          rest_seconds: Math.min(maxRestCeiling, targetRest),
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

    const existingList = exercises
      .map((e) => String(e?.name || '').trim())
      .filter(Boolean);
    const usedNames = new Set(existingList.map((n) => n.toLowerCase()));
    const usedEssences = new Set(existingList.map((n) => extractMovementEssence(n)).filter(Boolean));
    const usedTags = new Set(existingList.flatMap((n) => getMovementTags(n)));

    const hasExerciseCollision = (candidateName = '', checkWeekly = false) => {
      const norm = candidateName.trim().toLowerCase();
      if (!norm || usedNames.has(norm)) return true;
      if (checkWeekly && weeklyUsedNames.has(norm)) return true;

      const essence = extractMovementEssence(candidateName);
      if (essence && usedEssences.has(essence)) return true;
      if (checkWeekly && essence && weeklyUsedEssences.has(essence)) return true;
      for (const existingEssence of usedEssences) {
        if (
          essence.length >= 8 &&
          existingEssence.length >= 8 &&
          (existingEssence.includes(essence) || essence.includes(existingEssence))
        ) {
          return true;
        }
      }
      if (checkWeekly) {
        for (const existingEssence of weeklyUsedEssences) {
          if (
            essence.length >= 8 &&
            existingEssence.length >= 8 &&
            (existingEssence.includes(essence) || essence.includes(existingEssence))
          ) {
            return true;
          }
        }
      }

      const candidateTags = getMovementTags(candidateName);
      if (candidateTags.some((tag) => usedTags.has(tag))) return true;
      if (checkWeekly && candidateTags.some((tag) => weeklyUsedTags.has(tag))) return true;

      return false;
    };

    const getEstMins = () => estimateDayDurationMinutes({ ...day, exercises });
    const countHardSetsInDay = () =>
      exercises.reduce((sum, ex) => sum + (classifyExercisePattern(ex).isHardResistance ? Number(ex?.sets) || 0 : 0), 0);
    const dailyHardCap = volumeTarget.maxHardResistanceSets || scheduleFatigue.maxHardSetsPerSession || 18;

    const hasZone2Already = exercises.some((ex) => /\bmin(?:utes?)?\b/i.test(String(ex?.reps || '')));
    const zone2Candidate = pool.find((item) => /\bmin(?:utes?)?\b/i.test(String(item?.reps || '')));
    const wantsConditioningBlock =
      !exclusions.noCardio &&
      (volumeTarget.zone2Minutes > 0 ||
        (isFatLossOrEndurance && (volumeTarget.targetMinutes || 60) >= 45));
    const shouldAppendZone2 = Boolean(!isRecovery && wantsConditioningBlock && zone2Candidate && !hasZone2Already);
    const strengthPool = shouldAppendZone2 ? pool.filter((item) => item !== zone2Candidate) : pool;
    const strengthMaxAllowed = shouldAppendZone2 ? Math.max(1, maxAllowed - 1) : maxAllowed;

    // Pass A: Prefer exercises that are unique across BOTH the day AND the entire week
    // Pass B (only if still below minNeeded): Allow day-unique fallback from remaining pool
    for (const enforceWeekly of [true, false]) {
      for (const candidate of strengthPool) {
        const belowMinCount = exercises.length < (shouldAppendZone2 ? Math.max(1, minNeeded - 1) : minNeeded);
        const belowTargetMins = getEstMins() < targetDurationMin && exercises.length < strengthMaxAllowed;
        if (enforceWeekly ? (!belowMinCount && !belowTargetMins) : !belowMinCount) break;
        if (exercises.length >= strengthMaxAllowed) break;
        if (hasExerciseCollision(candidate.name, enforceWeekly)) continue;

        const candMeta = classifyExercisePattern(candidate);
        const candSets = Math.min(scheduleFatigue.maxSetsPerAccessory, Math.max(1, Number(candidate.sets) || 3));
        if (candMeta.isHardResistance && countHardSetsInDay() + candSets > dailyHardCap) {
          continue;
        }

        usedNames.add(candidate.name.trim().toLowerCase());
        const addedEssence = extractMovementEssence(candidate.name);
        if (addedEssence) usedEssences.add(addedEssence);
        for (const tag of getMovementTags(candidate.name)) usedTags.add(tag);
        registerWeeklyExercise(candidate.name);
        exercises.push({
          ...candidate,
          sets: candMeta.isHardResistance ? candSets : candidate.sets,
          rest_seconds: /\bmin\b/i.test(String(candidate.reps || ''))
            ? candidate.rest_seconds
            : Math.min(maxRestCeiling, Math.max(Number(candidate.rest_seconds) || 60, volumeTarget.accessoryRestSeconds || 60)),
        });
      }
    }

    if (shouldAppendZone2 && exercises.length <= maxAllowed && !hasExerciseCollision(zone2Candidate.name, false)) {
      usedNames.add(zone2Candidate.name.trim().toLowerCase());
      for (const tag of getMovementTags(zone2Candidate.name)) usedTags.add(tag);
      exercises.push({ ...zone2Candidate });
    }

    // Register all kept exercises in weekly set so subsequent days avoid repeating them
    for (const keptEx of exercises) {
      registerWeeklyExercise(keptEx?.name || '');
    }

    // 4. Fill longer sessions (75m–180m) FIRST via extended rest intervals for optimal CNS/ATP recovery,
    //    NOT extra sets! Only top off compound sets if still well under budget and hard-set cap allows.
    if (!isRecovery && volumeTarget.targetMinutes >= 75 && getEstMins() < targetDurationMin) {
      for (let i = 0; i < exercises.length && getEstMins() < targetDurationMin; i++) {
        const isTimedZone = /\bmin\b/i.test(String(exercises[i]?.reps || ''));
        if (isTimedZone) continue;
        const curRest = Number(exercises[i]?.rest_seconds) || 60;
        const targetRestForSlot =
          i < 2
            ? Math.min(maxRestCeiling, Math.max(volumeTarget.compoundRestSeconds || 180, volumeTarget.targetMinutes >= 135 ? 210 : 180))
            : i < 4
              ? Math.min(maxRestCeiling, volumeTarget.secondaryRestSeconds || 135)
              : Math.min(120, volumeTarget.accessoryRestSeconds || 90);
        if (curRest < targetRestForSlot) {
          exercises[i] = {
            ...exercises[i],
            rest_seconds: targetRestForSlot,
          };
        }
      }
      if (volumeTarget.targetMinutes >= 105 && getEstMins() < targetDurationMin && countHardSetsInDay() < dailyHardCap) {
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
    }

    // 5. Ensure first primary exercise carries non-exhausting warm-up prep & pain-stop reminder
    if (!isRecovery && exercises.length > 0) {
      const firstNotes = String(exercises[0]?.notes || '').trim();
      if (!/\bwarm[\s-]?up\b|\bramp[\s-]?up\b/i.test(firstNotes)) {
        const warmupPrep =
          'Warm-up 5m: light joint mobility + 2 ramp-up sets (stop if sharp joint pain occurs)';
        exercises[0] = {
          ...exercises[0],
          notes: firstNotes ? `${warmupPrep} • ${firstNotes}` : warmupPrep,
        };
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

  // Guarantee EVERY user-specified weekday focus, skill, goal (balance, mobility, endurance, core, focus areas) is present
  finalized = ensureGoalAndRequirementCoverage(finalized, options);

  // Calibrate Week 1 reps/loads using recorded Movement Maxes & recent live workout inputs
  if (Number(finalized?.week_number || 1) <= 1) {
    finalized = applyBaselineCalibrationsToMicrocycle(finalized, options);
  }

  // Eliminate repeat exercises across different training days of the same week
  finalized = deduplicateWeeklyExercises(finalized, options);

  // Strictly enforce non-overtraining MRV limits (<= 23 sets/week/muscle), 48-72h adjacent muscle recovery spacing,
  // axial spine protection, adequate rest intervals, and good MEV stimulus across ALL days and splits
  return enforceRecoveryAndStimulusBalance(finalized, options);
}

function buildDayFromDirective({
  weekday,
  directive,
  trainingType = 'calisthenics',
  calibration = null,
  prefs = {},
  exclusions = {},
  scheduleFatigue = {},
  volumeTarget = {},
}) {
  const cal = calibration || parseAthleteSkillAndStrengthCalibration({});
  const eq = prefs.equipmentConstraints || {};
  const isWeights = trainingType === 'weights';
  const allowWeights = isWeights || trainingType === 'hybrid';
  const isBeginner = cal.effectiveLevel === 'beginner';
  const isAdvanced = cal.effectiveLevel === 'advanced' || cal.effectiveLevel === 'elite';
  const isEveryDay = Boolean(scheduleFatigue?.isEveryDay);
  const compRest = Math.max(90, volumeTarget?.compoundRestSeconds || 120);
  const accRest = Math.max(60, volumeTarget?.accessoryRestSeconds || 75);
  const category = directive?.category || 'balance';

  if (category === 'balance') {
    const hsDrill =
      !isWeights && (directive?.wantsHandstand || cal.wantsHandstand || !prefs.injuries?.wristSensitive)
        ? selectCalibratedSkillExercise('handstand', cal, isEveryDay) || {
            name: 'Chest-to-Wall Handstand Alignment & Heel-Pull Balance Holds',
            sets: 4,
            reps: '20-35s',
            rest_seconds: compRest,
            notes: 'Fresh CNS balance work: float heels off wall cleanly while stacking wrists, shoulders, and hips (2 RIR).',
            activation_cue: 'Claw fingertips into floor and push tall through shoulders.',
          }
        : {
            name: 'Overhead Scapular Stability & Wrist Balance Prep',
            sets: 3,
            reps: '25-30s',
            rest_seconds: 90,
            notes: 'Joint alignment and shoulder stability balance work (2-3 RIR).',
            activation_cue: 'Stack ribs over pelvis and lock shoulders tall.',
          };

    const singleLegBalance = !exclusions.noLegs
      ? isWeights && !eq.bodyweightOnly
        ? {
            name: 'Single-Leg RDL & Split-Stance Balance Control',
            sets: 3,
            reps: '8 each leg',
            rest_seconds: 90,
            notes: 'Dynamic single-leg proprioception, ankle stability, and posterior control (2 RIR).',
            activation_cue: 'Grip floor with tripod foot and keep hips square.',
          }
        : selectCalibratedSkillExercise('pistolSquat', cal, isEveryDay) || {
            name: 'Single-Leg Balance Pistol / Assisted Squat Control',
            sets: 3,
            reps: '6-8 each leg',
            rest_seconds: 90,
            notes: 'Unilateral lower-body balance and ankle/knee stability (2 RIR).',
            activation_cue: 'Keep arch lifted and control 3s lowering.',
          }
      : {
          name: 'Copenhagen Side Plank Balance Hold',
          sets: 3,
          reps: '25s each side',
          rest_seconds: 60,
          notes: 'Lateral core and pelvic balance stability (2-3 RIR).',
          activation_cue: 'Stack hips cleanly without rotating.',
        };

    const exercises = [
      hsDrill,
      {
        name: isWeights ? 'Turkish Get-Up / Half-Kneeling Overhead Balance Press' : 'Frog Stand / Crow Balance & Wrist Proprioception',
        sets: 3,
        reps: isWeights ? '5 each side' : '20-30s',
        rest_seconds: 90,
        notes: 'Controlled balance transfer through palms/shoulders without chasing failure (2-3 RIR).',
        activation_cue: 'Keep eyes steady on one focal point and breathe calmly.',
      },
      singleLegBalance,
      {
        name: 'Hollow Body / Dead Bug Anti-Extension Balance Core',
        sets: 3,
        reps: '30s',
        rest_seconds: 60,
        notes: 'Midline stability supporting handstands and single-leg control.',
        activation_cue: 'Pin lower back flat against floor with smooth exhale.',
      },
      {
        name: 'World\'s Greatest Stretch & Ankle/Wrist Mobility Flow',
        sets: 2,
        reps: '8 each side',
        rest_seconds: 45,
        notes: 'Restores wrist extension, hip mobility, and ankle balance range.',
        activation_cue: 'Ease calmly into each end range.',
      },
    ];

    return {
      day_name: `${weekday} - ${directive?.wantsHandstand ? 'Handstand & Overall Balance' : 'Balance, Proprioception & Core'}`,
      workout_type: 'Balance & Proprioception',
      fatigue_tier: 'low_cns',
      user_requested_focus: 'balance',
      exercises: exercises.filter((ex) => !isExerciseUnsafeForAthlete(ex.name, exclusions, { ...prefs, trainingType })),
    };
  }

  if (category === 'recovery_mobility') {
    const rec = buildLowCnsRecoveryDay({
      weekday,
      variant: 2,
      trainingType,
      wantsSkills: hasLearnSkillsGoal({ trainingType, ...cal }),
      skillGoals: { handstand: cal.wantsHandstand },
      isFatLossOrEndurance: Boolean(prefs.specialGoals?.wantsCardioEndurance && !exclusions.noCardio),
      sessionMinutes: prefs.sessionMinutes,
    });
    return {
      ...rec,
      day_name: `${weekday} - Mobility, Flexibility & Recovery`,
      workout_type: 'Mobility & Active Recovery',
      user_requested_focus: 'recovery_mobility',
    };
  }

  if (category === 'cardio_conditioning' && !exclusions.noCardio) {
    return {
      day_name: `${weekday} - Endurance, Cardio & Core Conditioning`,
      workout_type: 'Cardio & Core Conditioning',
      fatigue_tier: 'low_cns',
      user_requested_focus: 'cardio_conditioning',
      exercises: [
        {
          name: allowWeights && !eq.bodyweightOnly ? 'Kettlebell / Dumbbell Farmer Carry Intervals' : 'Controlled Tempo Shadow / Conditioning Circuit',
          sets: 3,
          reps: '40s',
          rest_seconds: 60,
          notes: 'Builds aerobic power and trunk endurance without heavy joint grinding (2-3 RIR).',
          activation_cue: 'Maintain crisp posture and rhythmic breathing.',
        },
        {
          name: 'Hollow Body Hold / Dead Bug Core Control',
          sets: 3,
          reps: '30-40s',
          rest_seconds: 60,
          notes: 'Deep abdominal endurance without lumbar strain.',
          activation_cue: 'Tuck ribs cleanly toward hips.',
        },
        {
          name: 'Zone 2 Incline Walk / Stationary Bike / Endurance Base',
          sets: 1,
          reps: `${Math.max(20, Math.min(50, Math.round((volumeTarget?.targetMinutes || 60) * 0.55)))} min steady`,
          rest_seconds: 30,
          notes: 'Dedicated aerobic endurance base supporting stamina and work capacity.',
          activation_cue: 'Keep conversational nasal-breathing pace (~65-75% max HR).',
        },
      ].filter((ex) => !isExerciseUnsafeForAthlete(ex.name, exclusions, { ...prefs, trainingType })),
    };
  }

  if (category === 'core_balance') {
    return {
      day_name: `${weekday} - Core Compression & Stability`,
      workout_type: 'Core & Stability',
      fatigue_tier: 'low_cns',
      user_requested_focus: 'core_balance',
      exercises: [
        {
          name: isAdvanced && !eq.noPullupBar ? 'Strict Hanging Toes-to-Bar' : 'Hanging Knee / Lying Leg Raises',
          sets: 3,
          reps: '10-12',
          rest_seconds: 75,
          notes: 'Controlled lower-ab compression without swinging (2 RIR).',
          activation_cue: 'Curl pelvis smoothly toward ribs.',
        },
        {
          name: 'Ab Wheel Rollouts / Hollow Body Hold',
          sets: 3,
          reps: isBeginner ? '25-30s' : '8-12',
          rest_seconds: 75,
          notes: 'Anti-extension core bracing with neutral lumbar spine.',
          activation_cue: 'Squeeze glutes and brace ribs down.',
        },
        {
          name: 'Side Plank Rotation / Pallof Core Brace',
          sets: 3,
          reps: '30s each side',
          rest_seconds: 60,
          notes: 'Lateral oblique and anti-rotation durability.',
          activation_cue: 'Keep hips stacked tall.',
        },
        {
          name: 'Arch Body (Superman) Hold',
          sets: 3,
          reps: '30s',
          rest_seconds: 45,
          notes: 'Balances anterior core with posterior spinal stabilizers.',
          activation_cue: 'Lift chest and legs smoothly together.',
        },
      ].filter((ex) => !isExerciseUnsafeForAthlete(ex.name, exclusions, { ...prefs, trainingType })),
    };
  }

  // Push / Pull / Legs / Upper / Full Body fallback tailored to directive
  const customExercises = buildGoalTailoredDayExercises(trainingType, {
    focusAreas: {
      chest: Boolean(directive?.wantsChest || category === 'push'),
      back: Boolean(directive?.wantsBack || category === 'pull'),
      shoulders: Boolean(directive?.wantsShoulders),
      arms: Boolean(directive?.wantsArms),
      core: Boolean(directive?.wantsCore),
    },
    wantsSkills: hasLearnSkillsGoal({ trainingType }) && (directive?.wantsHandstand || category === 'skill'),
    skillGoals: {
      handstand: Boolean(directive?.wantsHandstand || cal.wantsHandstand),
      planche: cal.wantsPlanche,
      frontLever: cal.wantsFrontLever,
      muscleUp: cal.wantsMuscleUp,
      lsit: cal.wantsLsitVsit,
    },
    isWeights,
    isFatLossOrEndurance: Boolean(prefs.specialGoals?.wantsCardioEndurance),
    calibration: cal,
  }).map((ex, idx) => ({
    ...ex,
    rest_seconds: Math.max(idx < 2 ? compRest : accRest, Number(ex.rest_seconds) || 60),
  }));

  const labelByCategory = {
    legs: 'Lower Body Strength & Control',
    push: 'Upper Push & Pressing Power',
    pull: 'Upper Pull & Back Thickness',
    upper: directive?.wantsArms ? 'Arms, Shoulders & Upper Focus' : 'Upper Body Strength & Hypertrophy',
    skill: 'Skill Mastery & Alignment',
    full_body: 'Full Body Strength & Conditioning',
  };

  return {
    day_name: `${weekday} - ${labelByCategory[category] || 'Custom Focus Session'}`,
    workout_type: labelByCategory[category] || 'Custom Focus Session',
    user_requested_focus: category,
    exercises: customExercises.filter((ex) => !isExerciseUnsafeForAthlete(ex.name, exclusions, { ...prefs, trainingType })),
  };
}

function ensureGoalAndRequirementCoverage(microcycle, options = {}) {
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
  const trainingType = options.trainingType || 'calisthenics';
  const wantsSkills = hasLearnSkillsGoal({ trainingType, ...options });
  const resolvedDays = resolveWorkoutDays({ ...options, existingDays: microcycle.days });
  const scheduleFatigue = analyzeScheduleFatigue(resolvedDays, prefs.sessionMinutes, {
    level: calibration.effectiveLevel,
    age: options.age,
    highFatigue: options.highFatigue,
  });
  const volumeTarget = computeSessionVolumeTarget({
    sessionMinutes: prefs.sessionMinutes,
    level: calibration.effectiveLevel,
    age: options.age,
    scheduleFatigue,
    highFatigue: options.highFatigue,
  });

  const days = microcycle.days.map((d) => ({
    ...d,
    exercises: Array.isArray(d?.exercises) ? d.exercises.map((e) => ({ ...e })) : [],
  }));

  // 1. Honor explicit weekday directives (e.g. "I want Wednesday to be a balance day")
  const directives = prefs.dayDirectives || {};
  for (const [weekday, directive] of Object.entries(directives)) {
    const idx = days.findIndex((d) => extractWeekdayFromDayName(d?.day_name || '') === weekday);
    if (idx < 0) continue;
    const existing = days[idx];
    const currentText = `${existing?.day_name || ''} ${existing?.workout_type || ''} ${(existing?.exercises || []).map((e) => e?.name || '').join(' ')}`.toLowerCase();

    let alreadySatisfied = false;
    if (directive.category === 'balance') {
      alreadySatisfied = /balance|handstand|pistol|proprioception/.test(currentText);
    } else if (directive.category === 'cardio_conditioning') {
      alreadySatisfied = /cardio|conditioning|zone\s*2|endurance/.test(currentText);
    } else if (directive.category === 'recovery_mobility') {
      alreadySatisfied = /mobility|recovery|stretch|90[\s/-]*90/.test(currentText);
    } else if (directive.category === 'core_balance') {
      alreadySatisfied = /core|abs|hollow|toes[\s-]*to[\s-]*bar|dragon\s*flag/.test(currentText);
    } else {
      alreadySatisfied = currentText.includes(directive.category);
    }

    if (!alreadySatisfied) {
      days[idx] = buildDayFromDirective({
        weekday,
        directive,
        trainingType,
        calibration,
        prefs,
        exclusions,
        scheduleFatigue,
        volumeTarget,
      });
    } else {
      days[idx].user_requested_focus = directive.category;
      if (directive.category === 'balance' || directive.category === 'recovery_mobility' || directive.category === 'core_balance') {
        days[idx].fatigue_tier = 'low_cns';
      }
    }
  }

  const allExerciseNames = () =>
    days.flatMap((d) => (d?.exercises || []).map((e) => String(e?.name || '').toLowerCase())).join(' | ');
  const primaryDayIndices = days
    .map((d, i) => (!d?.is_rest_day && !isLowCnsDayMeta(d) && (d?.exercises?.length || 0) > 0 ? i : -1))
    .filter((i) => i >= 0);

  const injectGoalExercise = (exercise, preferredPatternRegex = null) => {
    if (!exercise?.name) return;
    if (!wantsSkills && isCalisthenicsSkillExercise(exercise.name)) return;
    if (isExerciseUnsafeForAthlete(exercise.name, exclusions, { ...prefs, trainingType })) return;

    const targetIdx =
      primaryDayIndices.find((i) =>
        preferredPatternRegex
          ? preferredPatternRegex.test(`${days[i]?.day_name || ''} ${days[i]?.workout_type || ''}`.toLowerCase())
          : true
      ) ?? primaryDayIndices[0];
    if (targetIdx === undefined || targetIdx < 0) return;

    const targetDay = days[targetIdx];
    if (targetDay.exercises.some((e) => String(e?.name || '').toLowerCase() === exercise.name.toLowerCase())) return;
    // Respect max 2 high-CNS/tendon skills per day and exercise cap
    if (targetDay.exercises.length >= (volumeTarget.maxExercises || 7)) {
      targetDay.exercises.splice(Math.max(1, targetDay.exercises.length - 1), 0, exercise);
      targetDay.exercises = targetDay.exercises.slice(0, volumeTarget.maxExercises || 7);
    } else {
      targetDay.exercises.unshift(exercise);
    }
  };

  // 2. Ensure ALL requested skills are actively trained across the week (never drop second push/pull skill!)
  if (wantsSkills) {
    const namesText = allExerciseNames();
    if (calibration.wantsHandstand && !/handstand|\bhspu\b|wall\s*walk|pike\s*hold/i.test(namesText)) {
      injectGoalExercise(selectCalibratedSkillExercise('handstand', calibration, scheduleFatigue.isEveryDay), /push|skill|upper|full/);
    }
    if (calibration.wantsPlanche && !/planche|frog\s*stand|crow/i.test(namesText)) {
      injectGoalExercise(selectCalibratedSkillExercise('planche', calibration, scheduleFatigue.isEveryDay), /push|upper|full/);
    }
    if (calibration.wantsFrontLever && !/front\s*lever|scapular\s*pull/i.test(namesText)) {
      injectGoalExercise(selectCalibratedSkillExercise('frontLever', calibration, scheduleFatigue.isEveryDay), /pull|upper|full/);
    }
    if (calibration.wantsMuscleUp && !/muscle[\s-]*up|explosive.*pull/i.test(namesText)) {
      injectGoalExercise(selectCalibratedSkillExercise('muscleUp', calibration, scheduleFatigue.isEveryDay), /pull|skill|full/);
    }
    if (calibration.wantsBackLever && !/back\s*lever|skin\s*the\s*cat|german\s*hang/i.test(namesText)) {
      injectGoalExercise(selectCalibratedSkillExercise('backLever', calibration, scheduleFatigue.isEveryDay), /pull|skill|upper/);
    }
    if (calibration.wantsHumanFlag && !/human\s*flag|flag\s*pole/i.test(namesText)) {
      injectGoalExercise(selectCalibratedSkillExercise('humanFlag', calibration, scheduleFatigue.isEveryDay), /skill|upper|full|pull/);
    }
    if (calibration.wantsLsitVsit && !/[lv][\s-]*sit|pike\s*compression/i.test(namesText)) {
      injectGoalExercise(selectCalibratedSkillExercise('lsit', calibration, scheduleFatigue.isEveryDay), /skill|full|push|pull/);
    }
  }

  // 3. Ensure specialty goals (Balance, Mobility/Flexibility, Cardio/Endurance, Core Every Session)
  const special = prefs.specialGoals || {};
  const refreshedNames = allExerciseNames();
  if (special.wantsBalance && !/balance|handstand|pistol|copenhagen|pallof/i.test(refreshedNames)) {
    const balEx =
      wantsSkills && !isExerciseUnsafeForAthlete('Chest-to-Wall Handstand Alignment Hold', exclusions, { ...prefs, trainingType })
        ? selectCalibratedSkillExercise('handstand', calibration, scheduleFatigue.isEveryDay)
        : {
            name: 'Single-Leg Balance & Pallof Stability Holds',
            sets: 3,
            reps: '25-30s',
            rest_seconds: 60,
            notes: 'Proprioception and joint balance stability.',
            activation_cue: 'Grip floor with tripod foot and align hips.',
          };
    if (balEx && primaryDayIndices.length > 0) {
      const idx = primaryDayIndices[primaryDayIndices.length - 1];
      if (!isExerciseUnsafeForAthlete(balEx.name, exclusions, { ...prefs, trainingType })) {
        days[idx].exercises.push(balEx);
      }
    }
  }

  if (special.wantsMobilityFlexibility && !/stretch|mobility|90[\s/-]*90|cossack|thoracic/i.test(refreshedNames)) {
    if (days.length > 0) {
      const lastDay = days[days.length - 1];
      if (!lastDay.is_rest_day) {
        lastDay.exercises.push({
          name: 'World\'s Greatest Stretch & Hip/Thoracic 90-90 Flow',
          sets: 2,
          reps: '8 each side',
          rest_seconds: 45,
          notes: 'Direct mobility & flexibility progression without recovery cost.',
          activation_cue: 'Breathe slowly into full comfortable range.',
        });
      }
    }
  }

  if (special.wantsCardioEndurance && !exclusions.noCardio && !/\bmin(?:utes?)?\b|zone\s*2|conditioning|carry/i.test(allExerciseNames())) {
    if (primaryDayIndices.length > 0) {
      const cardioTarget = days[primaryDayIndices[primaryDayIndices.length - 1]];
      const cardioItem = {
        name:
          trainingType === 'weights' || trainingType === 'hybrid'
            ? 'Zone 2 Incline Walk / Bike / Conditioning Finisher'
            : 'Shadow Conditioning / Jump Rope / Zone 2 Finisher',
        sets: 1,
        reps: '15-20 min steady',
        rest_seconds: 30,
        notes: 'Builds aerobic endurance and work capacity cleanly without strength interference.',
        activation_cue: 'Maintain steady conversational nasal-breathing pace.',
      };
      if (!isExerciseUnsafeForAthlete(cardioItem.name, exclusions, { ...prefs, trainingType })) {
        cardioTarget.exercises.push(cardioItem);
      }
    }
  }

  if (special.wantsCoreEverySession) {
    const coreRotation = [
      {
        name: 'Dead Bug Core Control',
        sets: 3,
        reps: '12-16 total',
        rest_seconds: 60,
        notes: 'Honors daily core stability goal with zero spinal/joint overload.',
        activation_cue: 'Keep lower back pinned flat against floor.',
      },
      {
        name: 'Hollow Body Hold',
        sets: 3,
        reps: '30-40s',
        rest_seconds: 60,
        notes: 'Anterior core compression and rib-to-pelvis alignment.',
        activation_cue: 'Tuck ribs toward hips with smooth exhale.',
      },
      {
        name: 'Side Plank Rotation / Pallof Core Brace',
        sets: 3,
        reps: '30s each side',
        rest_seconds: 60,
        notes: 'Lateral oblique and anti-rotation trunk stability.',
        activation_cue: 'Stack hips tall without sagging.',
      },
      {
        name: 'Hanging Knee / Leg Raises',
        sets: 3,
        reps: '10-12',
        rest_seconds: 60,
        notes: 'Controlled pelvic curl without momentum swing.',
        activation_cue: 'Depress shoulders and initiate from lower abs.',
      },
      {
        name: 'Ab Wheel Rollouts (or Plank Walkouts)',
        sets: 3,
        reps: '8-12',
        rest_seconds: 60,
        notes: 'Progressive anti-extension trunk stiffness.',
        activation_cue: 'Squeeze glutes and brace ribcage down.',
      },
      {
        name: 'Arch Body (Superman) Hold',
        sets: 3,
        reps: '30s',
        rest_seconds: 60,
        notes: 'Posterior spinal & glute balance without heavy axial compression.',
        activation_cue: 'Lift chest and thighs smoothly together.',
      },
      {
        name: 'Copenhagen Adductor Plank Hold',
        sets: 3,
        reps: '25s each side',
        rest_seconds: 60,
        notes: 'Inner-thigh and lateral core stability.',
        activation_cue: 'Keep hips level and torso rigid.',
      },
    ].filter((c) => !isExerciseUnsafeForAthlete(c.name, exclusions, { ...prefs, trainingType }));

    const usedWeekCoreTags = new Set(
      days.flatMap((d) => (d?.exercises || []).flatMap((e) => getMovementTags(e?.name || '')))
    );

    let rotCursor = 0;
    for (const day of days) {
      if (day?.is_rest_day || !Array.isArray(day.exercises) || day.exercises.length === 0) continue;
      const hasCore = day.exercises.some((e) =>
        /hollow|dead\s*bug|plank|leg\s*raise|knee\s*raise|toes[\s-]*to[\s-]*bar|ab\s*wheel|dragon\s*flag|pallof|crunch|arch\s*body|l[\s-]*sit|copenhagen/i.test(
          String(e?.name || '')
        )
      );
      if (!hasCore && coreRotation.length > 0) {
        const picked =
          coreRotation.find((c) => {
            const tags = getMovementTags(c.name);
            return tags.length > 0 ? !tags.some((t) => usedWeekCoreTags.has(t)) : true;
          }) || coreRotation[rotCursor % coreRotation.length];
        rotCursor++;
        for (const t of getMovementTags(picked.name)) usedWeekCoreTags.add(t);
        day.exercises.push({ ...picked });
      }
    }
  }

  return {
    ...microcycle,
    days,
  };
}

function deduplicateWeeklyExercises(microcycle, options = {}) {
  if (!microcycle || !Array.isArray(microcycle.days) || microcycle.days.length <= 1) {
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
  const scheduleFatigue = analyzeScheduleFatigue(resolvedDays, prefs.sessionMinutes, {
    level: calibration.effectiveLevel,
    age: options.age,
    highFatigue: options.highFatigue,
  });
  const volumeTarget = computeSessionVolumeTarget({
    sessionMinutes: prefs.sessionMinutes,
    level: calibration.effectiveLevel,
    age: options.age,
    scheduleFatigue,
    highFatigue: options.highFatigue,
  });
  const trainingType = options.trainingType || 'calisthenics';
  const wantsSkills = hasLearnSkillsGoal({ trainingType, ...options });
  const isFatLossOrEndurance =
    !exclusions.noCardio &&
    /lose_weight|improve_endurance|endurance|fat\s*loss|cut|lean/i.test(
      `${(options.fitnessGoals || []).join(' ')} ${(options.weightGoals || []).join(' ')} ${options.goalDescription || ''}`
    );

  const isWeights = trainingType === 'weights';
  const eq = prefs.equipmentConstraints || {};
  const isAdvanced = calibration.effectiveLevel === 'advanced' || calibration.effectiveLevel === 'elite';

  const extraVariedPool = [
    ...(isWeights && !eq.bodyweightOnly
      ? [
          { name: eq.noBench ? 'Floor Dumbbell Chest Press' : 'Decline Dumbbell Press', sets: 3, reps: '8-12', rest_seconds: 90, notes: 'Lower/mid-chest pressing angle (1-2 RIR).', activation_cue: 'Pin shoulder blades and drive cleanly.' },
          { name: eq.noCablesOrMachines ? 'Dumbbell Flyes' : 'High-to-Low Cable Crossover', sets: 3, reps: '12-15', rest_seconds: 60, notes: 'Constant pectoral tension without shoulder roll.', activation_cue: 'Bring elbows across ribcage.' },
          { name: eq.noCablesOrMachines ? 'Chest-Supported Dumbbell Row' : 'Single-Arm Lat Pulldown', sets: 3, reps: '10-12', rest_seconds: 75, notes: 'Unilateral lat sweep and scapular control.', activation_cue: 'Drive elbow toward hip pocket.' },
          { name: 'Meadows / T-Bar Supported Row', sets: 3, reps: '8-12', rest_seconds: 90, notes: 'Thick mid-back and rear-delt angle.', activation_cue: 'Pull smoothly with chest braced.' },
          { name: 'Cable Upright / Face-Level Rear Delt Pull', sets: 3, reps: '12-15', rest_seconds: 60, notes: 'Posterior and lateral deltoid balance.', activation_cue: 'Keep traps depressed.' },
          { name: eq.noCablesOrMachines ? 'Hammer Dumbbell Curls' : 'EZ-Bar / Cable Bicep Curls', sets: 3, reps: '10-12', rest_seconds: 60, notes: 'Controlled elbow flexor hypertrophy.', activation_cue: 'Pin elbows to ribs.' },
          { name: eq.noCablesOrMachines ? 'Lying Dumbbell Skullcrushers' : 'Single-Arm Cable Triceps Pushdown', sets: 3, reps: '10-12', rest_seconds: 60, notes: 'Full triceps extension without joint strain.', activation_cue: 'Lock upper arm position.' },
          { name: eq.noCablesOrMachines ? 'Goblet Heel-Elevated Squat' : 'Hack Squat / Leg Press (Controlled)', sets: 3, reps: '10-12', rest_seconds: 90, notes: 'Targeted quad tension without axial spine fatigue.', activation_cue: 'Control 3s eccentric depth.' },
          { name: eq.noCablesOrMachines ? 'Single-Leg Dumbbell RDL' : 'Seated Leg Curl', sets: 3, reps: '10-12', rest_seconds: 75, notes: 'Isolated hamstring stretch and contraction.', activation_cue: 'Control return smoothly.' },
        ]
      : [
          { name: isAdvanced ? 'Archer Push-ups' : 'Decline Tempo Push-ups', sets: 3, reps: '8-12', rest_seconds: 75, notes: 'Varied horizontal pressing angle (1-2 RIR).', activation_cue: 'Keep hollow core locked tight.' },
          { name: isAdvanced ? 'Ring Support & Deep Ring Push-ups' : 'Close-Grip Diamond Push-ups', sets: 3, reps: '8-12', rest_seconds: 75, notes: 'Triceps and inner-chest bodyweight tension.', activation_cue: 'Keep elbows tracking cleanly.' },
          { name: isAdvanced ? 'Commando / Mixed-Grip Pull-ups' : 'Neutral-Grip Chin-ups', sets: 3, reps: '6-10', rest_seconds: 90, notes: 'Distinct vertical pulling angle and grip.', activation_cue: 'Depress shoulders before pulling.' },
          { name: 'Wide-Grip Bodyweight Inverted Rows', sets: 3, reps: '10-12', rest_seconds: 75, notes: 'Upper-back and rear-delt horizontal pull.', activation_cue: 'Squeeze shoulder blades together.' },
          { name: 'Elevated Pike Push-ups (Slow Tempo)', sets: 3, reps: '8-10', rest_seconds: 90, notes: 'Overhead shoulder development without weights.', activation_cue: 'Shrug tall at lockout.' },
          { name: 'Single-Leg Glute Bridge / Hip Thrust', sets: 3, reps: '12 each leg', rest_seconds: 60, notes: 'Unilateral glute and hamstring work.', activation_cue: 'Drive through heel with level pelvis.' },
          { name: 'Cossack Squats (Adductor & Hip Strength)', sets: 3, reps: '8-10 each side', rest_seconds: 60, notes: 'Frontal-plane leg strength and hip mobility.', activation_cue: 'Keep planted heel flat.' },
        ]),
    { name: 'Dead Bug Core Control', sets: 3, reps: '12-16 total', rest_seconds: 60, notes: 'Spine-friendly anti-extension core control.', activation_cue: 'Pin lower back flat.' },
    { name: 'Hollow Body Hold', sets: 3, reps: '30-40s', rest_seconds: 60, notes: 'Deep anterior core compression.', activation_cue: 'Tuck ribs toward pelvis.' },
    { name: 'Side Plank Rotation / Pallof Core Brace', sets: 3, reps: '30s each side', rest_seconds: 60, notes: 'Lateral trunk and anti-rotation stability.', activation_cue: 'Keep hips stacked tall.' },
    { name: 'Ab Wheel Rollouts (or Plank Walkouts)', sets: 3, reps: '8-12', rest_seconds: 60, notes: 'Anti-extension core bracing.', activation_cue: 'Squeeze glutes cleanly.' },
    { name: 'Arch Body (Superman) Hold', sets: 3, reps: '30s', rest_seconds: 60, notes: 'Balanced posterior spinal stability.', activation_cue: 'Lift chest and thighs smoothly.' },
    { name: 'Copenhagen Adductor Plank Hold', sets: 3, reps: '25s each side', rest_seconds: 60, notes: 'Adductor and pelvic core endurance.', activation_cue: 'Keep hips lifted straight.' },
    { name: 'Prone Y-T-W Scapular Raises', sets: 2, reps: '12-15', rest_seconds: 45, notes: 'Lower-trap and rotator cuff durability.', activation_cue: 'Pull shoulders away from ears.' },
    { name: 'Band Pull-Aparts (Rear Delt & Scapular Health)', sets: 2, reps: '15-20', rest_seconds: 45, notes: 'Postural upper-back health.', activation_cue: 'Sweep hands wide cleanly.' },
    { name: 'Standing Single-Leg Calf Raises', sets: 3, reps: '12-15', rest_seconds: 45, notes: 'Full stretch ankle stiffness.', activation_cue: 'Pause cleanly at bottom.' },
    { name: 'Tibialis Wall Raises (Shin & Knee Protection)', sets: 3, reps: '15-20', rest_seconds: 45, notes: 'Anterior lower-leg balance.', activation_cue: 'Pull toes high smoothly.' },
  ].filter((c) => !isExerciseUnsafeForAthlete(c.name, exclusions, { ...prefs, trainingType }));

  const seenWeekNames = new Set();
  const seenWeekEssences = new Set();
  const seenWeekTags = new Set();

  const days = microcycle.days.map((day) => {
    if (day?.is_rest_day || !Array.isArray(day?.exercises) || day.exercises.length === 0) return day;

    const isRecovery = isLowCnsDayMeta(day);
    const category = isRecovery ? 'recovery' : classifyDayCategory(day, exclusions.noLegs);
    const catPool = [
      ...buildDurationAccessoryPool({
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
      }),
      ...extraVariedPool,
    ].filter(
      (c) =>
        c?.name &&
        !/\bmin(?:utes?)?\b/i.test(String(c.reps || '')) &&
        (wantsSkills || !isCalisthenicsSkillExercise(c.name)) &&
        !isExerciseUnsafeForAthlete(c.name, exclusions, { ...prefs, trainingType })
    );

    const dayUsedNames = new Set();
    const dayUsedEssences = new Set();
    const dayUsedTags = new Set();

    const nextExercises = day.exercises.map((ex, idx) => {
      const name = String(ex?.name || '').trim();
      if (!name) return ex;
      const norm = name.toLowerCase();
      const isTimedZone = /\bmin(?:utes?)?\b/i.test(String(ex?.reps || '')) || /zone\s*2/i.test(norm);
      const isDeliberateSkillPractice =
        wantsSkills &&
        idx === 0 &&
        /handstand|planche|front\s*lever|back\s*lever|human\s*flag|muscle[\s-]*up/i.test(norm);

      if (isTimedZone || isDeliberateSkillPractice) {
        dayUsedNames.add(norm);
        return ex;
      }

      const ess = extractMovementEssence(name);
      const tags = getMovementTags(name).filter((t) => t !== 'zone_2');

      const collidesWeek =
        seenWeekNames.has(norm) ||
        (ess && seenWeekEssences.has(ess)) ||
        tags.some((t) => seenWeekTags.has(t));

      const collidesDay =
        dayUsedNames.has(norm) ||
        (ess && dayUsedEssences.has(ess)) ||
        tags.some((t) => dayUsedTags.has(t));

      if (!collidesWeek && !collidesDay) {
        dayUsedNames.add(norm);
        if (ess) dayUsedEssences.add(ess);
        tags.forEach((t) => dayUsedTags.add(t));
        seenWeekNames.add(norm);
        if (ess) seenWeekEssences.add(ess);
        tags.forEach((t) => seenWeekTags.add(t));
        return ex;
      }

      const origPrimary = classifyHeatmapExercise(name)?.primary || 'core';
      const findFreshAlt = (requireSamePrimary) =>
        catPool.find((cand) => {
          const cNorm = cand.name.trim().toLowerCase();
          const cEss = extractMovementEssence(cand.name);
          const cTags = getMovementTags(cand.name).filter((t) => t !== 'zone_2');
          if (dayUsedNames.has(cNorm) || seenWeekNames.has(cNorm)) return false;
          if (cEss && (dayUsedEssences.has(cEss) || seenWeekEssences.has(cEss))) return false;
          if (cTags.some((t) => dayUsedTags.has(t) || seenWeekTags.has(t))) return false;
          if (requireSamePrimary) {
            const cPrimary = classifyHeatmapExercise(cand.name)?.primary || 'core';
            if (cPrimary !== origPrimary) return false;
          }
          if (isRecovery && classifyExercisePattern(cand).isHeavyAxialSpine) return false;
          return true;
        });

      const replacement = findFreshAlt(true) || (idx >= 3 ? findFreshAlt(false) : null);
      if (replacement) {
        const rNorm = replacement.name.trim().toLowerCase();
        const rEss = extractMovementEssence(replacement.name);
        const rTags = getMovementTags(replacement.name).filter((t) => t !== 'zone_2');
        dayUsedNames.add(rNorm);
        if (rEss) dayUsedEssences.add(rEss);
        rTags.forEach((t) => dayUsedTags.add(t));
        seenWeekNames.add(rNorm);
        if (rEss) seenWeekEssences.add(rEss);
        rTags.forEach((t) => seenWeekTags.add(t));

        const preserveWarmup =
          idx === 0 && /\bwarm[\s-]?up\b/i.test(String(ex?.notes || ''))
            ? `${String(ex.notes).split('•')[0].trim()} • `
            : '';

        return {
          ...replacement,
          sets: Math.min(Number(ex.sets) || replacement.sets || 3, Number(replacement.sets) || 3),
          rest_seconds: Number(ex.rest_seconds) || Number(replacement.rest_seconds) || 60,
          notes: `${preserveWarmup}${replacement.notes || ex.notes || ''}`.trim(),
        };
      }

      dayUsedNames.add(norm);
      if (ess) dayUsedEssences.add(ess);
      tags.forEach((t) => dayUsedTags.add(t));
      return ex;
    });

    return {
      ...day,
      exercises: nextExercises,
    };
  });

  return {
    ...microcycle,
    days,
  };
}

function tailorDaysToScheduleAndGoals(days, options = {}, prefs = {}) {
  const workoutDays = resolveWorkoutDays({ ...options, existingDays: days });
  const targetCount = workoutDays.length;
  const calibration = parseAthleteSkillAndStrengthCalibration(options);
  const scheduleFatigue = analyzeScheduleFatigue(workoutDays, prefs.sessionMinutes, {
    level: calibration.effectiveLevel,
    age: options.age,
    highFatigue: options.highFatigue,
  });
  const volumeTarget = computeSessionVolumeTarget({
    sessionMinutes: prefs.sessionMinutes,
    level: calibration.effectiveLevel,
    age: options.age,
    scheduleFatigue,
    highFatigue: options.highFatigue,
  });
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
    backLever: /back[\s-]*lever/.test(goalsText),
    humanFlag: /human[\s-]*flag/.test(goalsText),
    lsit: /[lv][\s-]*sit/.test(goalsText),
  };

  const isStrengthFocused = /get_stronger|gain_strength|strength|power/.test(goalsText);
  const isFatLossOrEndurance = /lose_weight|improve_endurance|endurance|fat\s*loss|cut|lean/.test(
    goalsText
  );
  const ageNum = Number(options.age);
  const isMasters = Number.isFinite(ageNum) && ageNum >= 45;
  const focusAreas = prefs.focusAreas || {};
  const exclusions = detectUserExclusions(
    [options.requirements, options.goalDescription].filter(Boolean).join(' ')
  );
  const maxRestCeiling = volumeTarget.targetMinutes >= 105 ? 240 : 180;

  // Adjust rep/rest cadence and caps cleanly to reflect goals, session length, age, and frequency fatigue
  let tunedDays = days.map((day) => ({
    ...day,
    exercises: (day.exercises || []).map((ex, idx) => {
      let updated = { ...ex };
      if (scheduleFatigue.isEveryDay || scheduleFatigue.isHighFrequency || scheduleFatigue.isBeginner) {
        const cap = idx < 2 ? scheduleFatigue.maxSetsPerCompound : scheduleFatigue.maxSetsPerAccessory;
        updated.sets = Math.min(cap, Math.max(2, Number(updated.sets) || 3));
      }
      const minAdequateRest =
        idx < 2
          ? volumeTarget.compoundRestSeconds || 120
          : idx < 4
            ? volumeTarget.secondaryRestSeconds || 90
            : volumeTarget.accessoryRestSeconds || 60;
      if (isFatLossOrEndurance && !String(ex.reps || '').includes('s')) {
        // Keep adequate compound rest (>=90s) even on fat-loss/endurance plans so force output & technique don't collapse
        updated.rest_seconds = Math.max(idx < 2 ? 90 : 60, Math.min(maxRestCeiling, minAdequateRest));
      } else if (isStrengthFocused && !String(ex.reps || '').includes('s') && idx < 2) {
        updated.rest_seconds = Math.min(maxRestCeiling, Math.max(Number(ex.rest_seconds) || 120, minAdequateRest));
      } else {
        updated.rest_seconds = Math.min(maxRestCeiling, Math.max(Number(ex.rest_seconds) || 60, minAdequateRest));
      }
      if (isMasters) {
        updated.notes = `${updated.notes || ''} Smooth joint control (2-3 RIR).`.trim();
      }
      return updated;
    }),
  }));

  // Inject ALL requested calibrated skill progressions cleanly across fresh push/pull slots (never drop 2nd skill!)
  if (wantsSkills) {
    const pushDayIdx = 0;
    const pullDayIdx = trainingType === 'calisthenics' ? 2 : 1;

    if (skillGoals.handstand && tunedDays[pushDayIdx]?.exercises?.[0]) {
      const calibratedHs = selectCalibratedSkillExercise('handstand', calibration, scheduleFatigue.isEveryDay);
      if (calibratedHs) {
        tunedDays[pushDayIdx].exercises[0] = calibratedHs;
      }
    }
    if (skillGoals.planche && tunedDays[pushDayIdx]?.exercises) {
      const calibratedPlanche = selectCalibratedSkillExercise('planche', calibration, scheduleFatigue.isEveryDay);
      if (calibratedPlanche) {
        if (skillGoals.handstand && tunedDays[pushDayIdx].exercises.length > 1) {
          tunedDays[pushDayIdx].exercises[1] = calibratedPlanche;
        } else {
          tunedDays[pushDayIdx].exercises[0] = calibratedPlanche;
        }
      }
    }

    if (skillGoals.frontLever && tunedDays[pullDayIdx]?.exercises?.[0]) {
      const calibratedFl = selectCalibratedSkillExercise('frontLever', calibration, scheduleFatigue.isEveryDay);
      if (calibratedFl) {
        tunedDays[pullDayIdx].exercises[0] = calibratedFl;
      }
    }
    if (skillGoals.muscleUp && tunedDays[pullDayIdx]?.exercises) {
      const calibratedMu = selectCalibratedSkillExercise('muscleUp', calibration, scheduleFatigue.isEveryDay);
      if (calibratedMu) {
        if (skillGoals.frontLever && tunedDays[pullDayIdx].exercises.length > 1) {
          tunedDays[pullDayIdx].exercises[1] = calibratedMu;
        } else {
          tunedDays[pullDayIdx].exercises[0] = calibratedMu;
        }
      }
    }
  }

  // Adapt split count (1 to 7 exact days) with optimal scientific split & zero repeat exercises
  const pushDay = tunedDays[0];
  const pullDay = tunedDays[trainingType === 'calisthenics' ? 2 : 1];
  const legsDay = tunedDays[trainingType === 'calisthenics' ? 1 : 2];
  const upperSecondaryDay = tunedDays[3];

  const buildSecondaryUpperDay = (weekdayLabel) => {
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
                : 'Upper Hypertrophy & Weak-Point Focus';
    return {
      day_name: `${weekdayLabel} - ${focusLabel}`,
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
  };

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
    if (exclusions.noLegs) {
      tunedDays = [
        { ...pushDay, day_name: `${workoutDays[0]} - Upper Push & Core` },
        { ...pullDay, day_name: `${workoutDays[1]} - Upper Pull & Arms` },
      ];
    } else if (scheduleFatigue.maxConsecutiveDays <= 1) {
      // Spaced 2-day schedule -> Full Body A & Full Body B (2x/week frequency per muscle, zero repeat lifts)
      const fbA = [
        legsDay?.exercises?.[0],
        pushDay?.exercises?.[0],
        pullDay?.exercises?.[0],
        pushDay?.exercises?.[pushDay.exercises.length - 1] || upperSecondaryDay?.exercises?.[upperSecondaryDay.exercises.length - 1],
      ].filter(Boolean);
      const fbB = [
        legsDay?.exercises?.[1] || legsDay?.exercises?.[0],
        pushDay?.exercises?.[1] || upperSecondaryDay?.exercises?.[0],
        pullDay?.exercises?.[1] || upperSecondaryDay?.exercises?.[2],
        buildPosteriorUnilateralDay({ weekday: workoutDays[1], trainingType, exclusions, isFatLossOrEndurance }).exercises?.[2],
      ].filter(Boolean);
      tunedDays = [
        {
          day_name: `${workoutDays[0]} - Full Body A (Squat, Push & Vertical Pull)`,
          workout_type: 'Full Body A',
          exercises: fbA.length >= 3 ? fbA : pushDay?.exercises || [],
        },
        {
          day_name: `${workoutDays[1]} - Full Body B (Posterior, Overhead & Row)`,
          workout_type: 'Full Body B',
          exercises: fbB.length >= 3 ? fbB : pullDay?.exercises || [],
        },
      ];
    } else {
      const upperCombo = [
        pushDay?.exercises?.[0],
        pullDay?.exercises?.[0],
        pushDay?.exercises?.[1],
        pullDay?.exercises?.[1],
      ].filter(Boolean);
      const lowerCoreCombo = [
        legsDay?.exercises?.[0],
        legsDay?.exercises?.[1],
        upperSecondaryDay?.exercises?.[0],
        upperSecondaryDay?.exercises?.[upperSecondaryDay?.exercises?.length - 1],
      ].filter(Boolean);
      tunedDays = [
        {
          day_name: `${workoutDays[0]} - Upper Body Strength & Control`,
          workout_type: 'Upper Body Compound Focus',
          exercises: upperCombo.length >= 3 ? upperCombo : pushDay?.exercises || [],
        },
        {
          day_name: `${workoutDays[1]} - Lower Body, Conditioning & Core`,
          workout_type: 'Lower Body & Core',
          exercises: lowerCoreCombo.length >= 3 ? lowerCoreCombo : legsDay?.exercises || [],
        },
      ];
    }
  } else if (targetCount === 3) {
    if (exclusions.noLegs) {
      tunedDays = [
        pushDay,
        pullDay,
        buildSecondaryUpperDay(workoutDays[2]),
      ];
    } else if (scheduleFatigue.maxConsecutiveDays <= 1) {
      // Spaced 3-day schedule (e.g. Mon/Wed/Fri) -> Full Body A / B / C hits every muscle 3x/wk with distinct angles!
      const posteriorDay = buildPosteriorUnilateralDay({
        weekday: workoutDays[1],
        trainingType,
        exclusions,
        isFatLossOrEndurance,
      });
      const fbA = [
        pushDay?.exercises?.[0],
        pullDay?.exercises?.[0],
        legsDay?.exercises?.[0],
        pushDay?.exercises?.[3] || { name: 'Hollow Body Hold', sets: 3, reps: '30-40s', rest_seconds: 60, notes: 'Anterior core brace.', activation_cue: 'Tuck ribs toward hips.' },
      ].filter(Boolean);
      const fbB = [
        legsDay?.exercises?.[1] || posteriorDay?.exercises?.[1],
        pushDay?.exercises?.[1] || upperSecondaryDay?.exercises?.[0],
        pullDay?.exercises?.[1] || upperSecondaryDay?.exercises?.[2],
        posteriorDay?.exercises?.[3] || { name: 'Side Plank Rotation / Pallof Core Brace', sets: 3, reps: '30s each side', rest_seconds: 60, notes: 'Lateral core stability.', activation_cue: 'Stack hips tall.' },
      ].filter(Boolean);
      const fbC = [
        posteriorDay?.exercises?.[0],
        upperSecondaryDay?.exercises?.[0] || pushDay?.exercises?.[2],
        pullDay?.exercises?.[2] || upperSecondaryDay?.exercises?.[2],
        posteriorDay?.exercises?.[2] || upperSecondaryDay?.exercises?.[upperSecondaryDay.exercises.length - 1],
      ].filter(Boolean);
      tunedDays = [
        {
          day_name: `${workoutDays[0]} - Full Body A (Primary Strength & Pull)`,
          workout_type: 'Full Body A',
          exercises: fbA.length >= 3 ? fbA : pushDay?.exercises || [],
        },
        {
          day_name: `${workoutDays[1]} - Full Body B (Posterior, Incline & Row)`,
          workout_type: 'Full Body B',
          exercises: fbB.length >= 3 ? fbB : pullDay?.exercises || [],
        },
        {
          day_name: `${workoutDays[2]} - Full Body C (Unilateral, Overhead & Core)`,
          workout_type: 'Full Body C',
          exercises: fbC.length >= 3 ? fbC : legsDay?.exercises || [],
        },
      ];
    } else {
      // Consecutive 3-day block -> Push / Legs / Pull prevents overlapping upper push/pull back-to-back
      tunedDays = [pushDay, legsDay, pullDay];
    }
  } else if (targetCount === 4) {
    if (exclusions.noLegs) {
      const pullB = buildGoalTailoredDayExercises(trainingType, {
        focusAreas: { back: true, arms: true },
        wantsSkills,
        skillGoals,
        isWeights: trainingType === 'weights',
        isFatLossOrEndurance,
        calibration,
      });
      tunedDays = [
        pushDay,
        pullDay,
        buildSecondaryUpperDay(workoutDays[2]),
        {
          day_name: `${workoutDays[3]} - Upper Pull, Rear Delts & Arms B`,
          workout_type: 'Upper Pull Hypertrophy B',
          exercises: pullB,
        },
      ];
    } else {
      // Gold-standard 4-day Upper A / Lower A / Upper B / Lower B (2x/wk frequency, distinct exercises, zero overlap)
      const upperA = {
        day_name: `${workoutDays[0]} - Upper Body A (Primary Push & Vertical Pull)`,
        workout_type: 'Upper Body A',
        exercises: [
          pushDay?.exercises?.[0],
          pullDay?.exercises?.[0],
          pushDay?.exercises?.[1],
          pullDay?.exercises?.[1],
        ].filter(Boolean),
      };
      const lowerA = {
        ...legsDay,
        day_name: `${workoutDays[1]} - Lower Body A (Squat, Quads & Core)`,
        workout_type: 'Lower Body A',
      };
      const upperB = buildSecondaryUpperDay(workoutDays[2]);
      const lowerB = buildPosteriorUnilateralDay({
        weekday: workoutDays[3],
        trainingType,
        exclusions,
        isFatLossOrEndurance,
      });
      tunedDays = [upperA, lowerA, upperB, lowerB];
    }
  } else if (targetCount >= 5) {
    const weakPointDay = buildSecondaryUpperDay(workoutDays[targetCount === 5 ? 3 : 4]);
    const posteriorDay = exclusions.noLegs
      ? {
          day_name: `${workoutDays[targetCount === 5 ? 4 : 5]} - Arms, Rear Delts & Conditioning`,
          workout_type: 'Upper Arms & Conditioning',
          exercises: buildGoalTailoredDayExercises(trainingType, {
            focusAreas: { arms: true, shoulders: true },
            wantsSkills,
            skillGoals,
            isWeights: trainingType === 'weights',
            isFatLossOrEndurance,
            calibration,
          }),
        }
      : buildPosteriorUnilateralDay({
          weekday: workoutDays[targetCount === 5 ? 4 : 5],
          trainingType,
          exclusions,
          isFatLossOrEndurance,
        });

    if (targetCount === 5) {
      if (exclusions.noLegs) {
        const lowCnsMidDay = buildLowCnsRecoveryDay({
          weekday: workoutDays[2],
          variant: 1,
          trainingType,
          wantsSkills,
          skillGoals,
          isFatLossOrEndurance,
          sessionMinutes: prefs.sessionMinutes,
        });
        tunedDays = [pushDay, pullDay, lowCnsMidDay, weakPointDay, posteriorDay];
      } else {
        // 5-day PPL + Upper/Lower hybrid: Push, Pull, Legs, Upper B, Lower Posterior B
        tunedDays = [pushDay, pullDay, legsDay, weakPointDay, posteriorDay];
      }
    } else if (targetCount === 6) {
      const lowCnsMidDay = buildLowCnsRecoveryDay({
        weekday: workoutDays[3],
        variant: 1,
        trainingType,
        wantsSkills,
        skillGoals,
        isFatLossOrEndurance,
        sessionMinutes: prefs.sessionMinutes,
      });
      tunedDays = [
        pushDay,
        pullDay,
        exclusions.noLegs ? buildSecondaryUpperDay(workoutDays[2]) : legsDay,
        lowCnsMidDay,
        weakPointDay,
        posteriorDay,
      ];
    } else {
      const lowCnsMidDay = buildLowCnsRecoveryDay({
        weekday: workoutDays[3],
        variant: 1,
        trainingType,
        wantsSkills,
        skillGoals,
        isFatLossOrEndurance,
        sessionMinutes: prefs.sessionMinutes,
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
        exclusions.noLegs ? buildSecondaryUpperDay(workoutDays[2]) : legsDay,
        lowCnsMidDay,
        weakPointDay,
        posteriorDay,
        lowCnsEndDay,
      ];
    }
  }

  // Apply weekday-specific user directives directly before returning
  const directives = prefs.dayDirectives || {};
  if (Object.keys(directives).length > 0) {
    tunedDays = tunedDays.map((day, idx) => {
      const wd = workoutDays[idx] || extractWeekdayFromDayName(day?.day_name || '');
      const dir = wd ? directives[wd] : null;
      if (!dir) return day;
      return buildDayFromDirective({
        weekday: wd,
        directive: dir,
        trainingType,
        calibration,
        prefs,
        exclusions,
        scheduleFatigue,
        volumeTarget,
      });
    });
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
    const hsExercise = wantsSkills ? selectCalibratedSkillExercise('handstand', calibration, false) : null;
    const flExercise = wantsSkills && (calibration.wantsFrontLever || isAdvanced) ? selectCalibratedSkillExercise('frontLever', calibration, false) : null;
    const plancheExercise = wantsSkills && calibration.wantsPlanche ? selectCalibratedSkillExercise('planche', calibration, false) : null;
    const muExercise = wantsSkills && (calibration.wantsMuscleUp || isAdvanced) ? selectCalibratedSkillExercise('muscleUp', calibration, false) : null;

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
    const hsExercise = wantsSkills ? selectCalibratedSkillExercise('handstand', calibration, false) : null;
    const flExercise = wantsSkills && (calibration.wantsFrontLever || isAdvanced) ? selectCalibratedSkillExercise('frontLever', calibration, false) : null;
    const plancheExercise = wantsSkills && calibration.wantsPlanche ? selectCalibratedSkillExercise('planche', calibration, false) : null;
    const muExercise = wantsSkills && (calibration.wantsMuscleUp || isAdvanced) ? selectCalibratedSkillExercise('muscleUp', calibration, false) : null;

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
    // Default: Pure Calisthenics — deeply calibrated to athlete level & mastered skills
    const hsExercise = wantsSkills
      ? selectCalibratedSkillExercise('handstand', calibration, false)
      : null;
    const flExercise = wantsSkills && (calibration.wantsFrontLever || isAdvanced)
      ? selectCalibratedSkillExercise('frontLever', calibration, false)
      : null;
    const plancheExercise = wantsSkills && calibration.wantsPlanche
      ? selectCalibratedSkillExercise('planche', calibration, false)
      : null;
    const muExercise = wantsSkills && (calibration.wantsMuscleUp || isAdvanced)
      ? selectCalibratedSkillExercise('muscleUp', calibration, false)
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
                      name: 'Ring / Deficit Archer & Pseudo-Planche Push-ups',
                      sets: 4,
                      reps: '6-8',
                      rest_seconds: 120,
                      notes: 'Elite straight-arm protraction & unilateral pressing tension, 1-2 RIR.',
                      activation_cue: 'Turn rings out / lean forward over wrists while keeping hollow line.',
                    }
                  : isAdvanced
                    ? {
                        name: 'Ring Dips / Archer Push-ups',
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
                ? 'Bench Dips'
                : isElite
                  ? 'Bulgarian Ring Dips (Deep Stretch + Turnout)'
                  : isAdvanced
                    ? 'Strict Ring Dips (Full Depth)'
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
                  : 'Neutral-Grip Chin-ups (or Horizontal Rows)',
              sets: 3,
              reps: isAdvanced ? '6-8' : '6-8',
              rest_seconds: 90,
              notes: 'Drive elbows down and back, 3s controlled lowering phase (1-2 RIR).',
              activation_cue: 'Keep lats packed and ribcage steady.',
            },
            {
              name: isAdvanced ? 'Feet-Elevated Ring / Pelican-Prep Inverted Rows' : 'Inverted Bodyweight Rows (Under Table or Bar)',
              sets: 3,
              reps: '10-12',
              rest_seconds: 75,
              notes: 'Straight body plank, pull chest cleanly to rings/bar.',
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
  const scheduleFatigue = analyzeScheduleFatigue(resolvedDays, prefs.sessionMinutes, {
    level,
    age: options.age,
    highFatigue: options.highFatigue,
  });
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

  const isPureStretchOrCardio =
    isCardioOrZone2 ||
    /stretch|90[\s/-]*90|thoracic\s*opener|world'?s\s*greatest|wrist\s*flexor|wall\s*line/.test(name);

  const muscles = new Set();
  const synergistMuscles = new Set();
  if (/bench|push[\s-]*up|dip|chest\s*fly|pec\s*deck|planche|maltese/.test(name)) {
    muscles.add('chest');
    synergistMuscles.add('shoulders');
    synergistMuscles.add('triceps');
  }
  if (/pull[\s-]*up|chin[\s-]*up|row(?:s)?\b|pulldown|lat\s*pulldown|pullover|front\s*lever|back\s*lever|muscle[\s-]*up|dead\s*hang/.test(name) && !/upright\s*row/.test(name)) {
    muscles.add('back');
    synergistMuscles.add('biceps');
    synergistMuscles.add('traps');
  }
  if (/overhead\s*(?:barbell\s*|dumbbell\s*)?press|shoulder\s*press|arnold\s*press|military\s*press|pike\s*push|handstand|hspu|90[\s-]*degree|lateral\s*raise|rear\s*delt|upright\s*row|push\s*press|human\s*flag|face\s*pull|y[\s-]*t[\s-]*w/.test(name)) {
    muscles.add('shoulders');
    if (/press|pike|handstand|hspu|90[\s-]*degree/.test(name)) {
      synergistMuscles.add('triceps');
    }
    if (/face\s*pull|upright\s*row|y[\s-]*t[\s-]*w/.test(name)) {
      synergistMuscles.add('traps');
    }
  }
  if (/shrug|face\s*pull|rack\s*pull|farmer|band\s*pull[\s-]*apart/.test(name)) {
    muscles.add('traps');
  }
  if (/squat|lunge|leg\s*extension|step[\s-]*up|pistol|shrimp\s*squat/.test(name)) {
    muscles.add('quads');
    synergistMuscles.add('posterior_legs');
  }
  if (/deadlift|\brdl\b|leg\s*curl|nordic|hamstring|glute\s*bridge|hip\s*thrust|good\s*morning/.test(name)) {
    muscles.add('posterior_legs');
  }
  if (/calf|calves|soleus|tibialis/.test(name)) {
    muscles.add('calves');
  }
  if ((/bicep|curl(?:s)?\b/.test(name)) && !/leg\s*curl|hamstring\s*curl|nordic/.test(name)) {
    muscles.add('biceps');
  }
  if (/tricep|pushdown|skull\s*crusher|skullcrusher|close[\s-]*grip|kickback/.test(name)) {
    muscles.add('triceps');
  }
  if (/hollow\s*body|l[\s-]*sit|v[\s-]*sit|leg\s*raise|knee\s*raise|plank|toes[\s-]*to[\s-]*bar|dragon\s*flag|crunch|ab\s*wheel|woodchopper|dead\s*bug|pallof|copenhagen|arch\s*body|superman/.test(name)) {
    muscles.add('core');
  }

  for (const m of muscles) {
    synergistMuscles.delete(m);
  }

  const isHeavyAxialSpine =
    /\b(?:back\s*squat|front\s*squat|deadlift|sumo\s*deadlift|conventional\s*deadlift|romanian\s*deadlift|\brdl\b|good\s*morning|pendlay\s*row|barbell\s*bent[\s-]*over\s*row|barbell\s*row|t-?bar\s*row|overhead\s+barbell\s+press|standing\s+overhead\s+(?:barbell\s+)?press|military\s+press|weighted\s+pistol)\b/.test(
      name
    ) && !/chest[\s-]*supported|single[\s-]*arm|cable|dumbbell\s*romanian/.test(name);

  const isHighTendonOrCnsSkill =
    !isMobilityOrPrehabOrCore &&
    /\b(?:planche|front\s*lever|back\s*lever|iron\s*cross|maltese|victorian|human\s+flag|muscle[\s-]*up|pelican\s+curl|90[\s-]*degree|back\s*squat|deadlift)\b/.test(
      name
    );

  return {
    isCardioOrZone2,
    isMobilityOrPrehabOrCore,
    isPureStretchOrCardio,
    isHardResistance: !isMobilityOrPrehabOrCore && muscles.size > 0,
    isHeavyAxialSpine,
    isHighTendonOrCnsSkill,
    muscles: Array.from(muscles),
    synergistMuscles: Array.from(synergistMuscles),
  };
}

function getDayMuscleVolume(day = {}) {
  const counts = {};
  const synergistCounts = {};
  let hasHeavyAxial = false;
  let totalHardSets = 0;
  let highTendonSkillCount = 0;
  for (const ex of day?.exercises || []) {
    const sets = Math.max(0, Number(ex?.sets) || 0);
    const meta = classifyExercisePattern(ex);
    if (meta.isHeavyAxialSpine && sets >= 2) hasHeavyAxial = true;
    if (meta.isHighTendonOrCnsSkill) highTendonSkillCount += 1;
    if (!meta.isHardResistance) continue;
    totalHardSets += sets;
    for (const m of meta.muscles) {
      counts[m] = (counts[m] || 0) + sets;
    }
    for (const s of meta.synergistMuscles || []) {
      synergistCounts[s] = (synergistCounts[s] || 0) + sets;
    }
  }
  return { counts, synergistCounts, hasHeavyAxial, totalHardSets, highTendonSkillCount };
}

function makeSpineFriendlyReplacement(exercise = {}, trainingType = 'calisthenics') {
  const lower = String(exercise?.name || '').toLowerCase();
  const safeSets = Math.min(3, Math.max(2, Number(exercise?.sets) || 3));
  if (/row/.test(lower)) {
    return {
      ...exercise,
      name: trainingType === 'calisthenics' ? 'Inverted Horizontal Rows' : 'Chest-Supported Dumbbell Row',
      sets: safeSets,
      rest_seconds: Math.min(90, Number(exercise?.rest_seconds) || 90),
      notes: `${exercise?.notes ? `${exercise.notes} • ` : ''}Spine-friendly horizontal pull variation preventing consecutive-day spinal overload.`,
    };
  }
  if (/squat/.test(lower)) {
    return {
      ...exercise,
      name: 'Bulgarian Split Squats (Controlled 2 RIR)',
      sets: safeSets,
      reps: /each/.test(String(exercise?.reps || '')) ? exercise.reps : '8-10 each leg',
      rest_seconds: Math.min(90, Number(exercise?.rest_seconds) || 90),
      notes: `${exercise?.notes ? `${exercise.notes} • ` : ''}Unilateral leg variation avoiding consecutive-day axial spine compression.`,
    };
  }
  return {
    ...exercise,
    name: trainingType === 'calisthenics' ? 'Nordic Hamstring Curl Negatives / Single-Leg Glute Bridge' : 'Single-Leg Glute Bridge / Hip Thrust',
    sets: safeSets,
    reps: '10-12',
    rest_seconds: Math.min(90, Number(exercise?.rest_seconds) || 75),
    notes: `${exercise?.notes ? `${exercise.notes} • ` : ''}Low-spinal-fatigue posterior chain stimulus ensuring safe recovery.`,
  };
}

/**
 * Enforces evidence-based stimulus-to-fatigue balance across any AI or deterministic microcycle:
 * 1. Guarantees 2 non-consecutive Low-CNS Active Recovery days on 7-day schedules (and >= 1 on 6-day / 5+ consecutive).
 * 2. Prevents heavy primary muscle overlap AND consecutive heavy axial spine loading on adjacent calendar days (including Sunday -> Monday wrap-around).
 * 3. Enforces level-appropriate weekly per-muscle MRV ceilings and daily hard-set ceilings (no overtraining even at 3h x 7d).
 * 4. Guarantees minimum effective stimulus (MEV) on non-deload primary days without junk failure volume.
 */
export function enforceRecoveryAndStimulusBalance(microcycle, options = {}) {
  if (!microcycle || !Array.isArray(microcycle.days) || microcycle.days.length === 0) {
    return microcycle;
  }

  const prefs = parseOnboardingPreferences(options);
  const calibration = parseAthleteSkillAndStrengthCalibration(options);
  const resolvedDays = resolveWorkoutDays({ ...options, existingDays: microcycle.days });
  const scheduleFatigue = analyzeScheduleFatigue(resolvedDays, prefs.sessionMinutes, {
    level: calibration.effectiveLevel,
    age: options.age,
    highFatigue: options.highFatigue,
  });
  const volumeTarget = computeSessionVolumeTarget({
    sessionMinutes: prefs.sessionMinutes,
    level: calibration.effectiveLevel,
    age: options.age,
    scheduleFatigue,
    highFatigue: options.highFatigue,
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
  const isFatLossOrEndurance = /lose_weight|improve_endurance|endurance|fat\s*loss|cut|lean/.test(goalsText);
  const skillGoals = {
    muscleUp: /muscle[\s-]*up/.test(goalsText),
    handstand: /handstand|\bhspu\b/.test(goalsText),
    frontLever: /front[\s-]*lever/.test(goalsText),
    planche: /planche/.test(goalsText),
  };

  const weekNum = Number(microcycle?.week_number || options?.weekNumber || 1);
  const isDeloadOrTaper =
    options?.weekConfig?.overload === 'recovery' ||
    options?.weekConfig?.overload === 'taper_pr' ||
    weekNum === 4 ||
    weekNum === 8 ||
    weekNum === 12 ||
    /deload|taper/i.test(String(microcycle?.week_type || ''));

  const maxRestCeiling = volumeTarget.targetMinutes >= 105 ? 240 : 180;

  let days = microcycle.days.map((d) => ({
    ...d,
    exercises: Array.isArray(d?.exercises) ? d.exercises.map((e) => ({ ...e })) : [],
  }));

  // 1. Circular 7-day High-CNS Streak Breaker & Low-CNS Recovery Protection
  //    Guarantees <= 3 consecutive high-CNS primary days anywhere in the circular week (including Sun -> Mon!)
  //    and never overwrites a day with an explicit user_requested_focus (e.g. Wednesday balance day).
  const isHighCnsPrimaryDay = (day) =>
    Boolean(day && !day.is_rest_day && !isLowCnsDayMeta(day) && (day.exercises?.length || 0) > 0);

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
      const candidateSlots = [3, 6, 2, 5, 1, 4, 0].filter(
        (idx) => idx < days.length && !days[idx]?.user_requested_focus
      );
      const chosen = [];
      for (const s of candidateSlots) {
        if (chosen.length === 0) {
          chosen.push(s);
        } else {
          const dist = Math.abs(s - chosen[0]);
          if (dist >= 2 && dist <= 5) {
            chosen.push(s);
            break;
          }
        }
      }
      chosen.forEach((slotIdx, vIdx) => {
        if (isLowCnsDayMeta(days[slotIdx])) return;
        const wd = extractWeekdayFromDayName(days[slotIdx]?.day_name) || WEEKDAYS[slotIdx] || 'Thursday';
        days[slotIdx] = buildLowCnsRecoveryDay({
          weekday: wd,
          variant: vIdx + 1,
          trainingType,
          wantsSkills,
          skillGoals,
          isFatLossOrEndurance,
          sessionMinutes: prefs.sessionMinutes,
        });
      });
    }
  }

  // Break any remaining circular high-CNS streak >= 4 days (handles arbitrary 4-6 day schedules like Mon-Thu-Fri-Sat-Sun!)
  for (let guard = 0; guard < 4; guard++) {
    const weekdaySlotMap = new Array(7).fill(-1);
    days.forEach((d, idx) => {
      if (isHighCnsPrimaryDay(d)) {
        const wdIdx = getDayWeekdayIndex(d, idx);
        if (wdIdx >= 0 && wdIdx < 7) weekdaySlotMap[wdIdx] = idx;
      }
    });

    // Scan doubled circular calendar for longest streak of >= 4 consecutive high-CNS weekdays
    let bestStart = -1;
    let bestLen = 0;
    let curStart = -1;
    let curLen = 0;
    for (let w = 0; w < 14; w++) {
      if (weekdaySlotMap[w % 7] >= 0) {
        if (curLen === 0) curStart = w;
        curLen++;
        if (curLen > bestLen && curLen <= 7) {
          bestLen = curLen;
          bestStart = curStart;
        }
      } else {
        curLen = 0;
        curStart = -1;
      }
    }

    if (bestLen < 4 || bestStart < 0) break;

    // Pick midpoint day in the streak without user_requested_focus to convert to Low-CNS recovery
    const streakDayIndices = [];
    for (let offset = 0; offset < bestLen; offset++) {
      const dIdx = weekdaySlotMap[(bestStart + offset) % 7];
      if (dIdx >= 0 && !streakDayIndices.includes(dIdx)) {
        streakDayIndices.push(dIdx);
      }
    }
    const midOrder = [];
    const mid = Math.floor(streakDayIndices.length / 2);
    for (let k = 0; k < streakDayIndices.length; k++) {
      const pick = k % 2 === 0 ? mid + Math.floor(k / 2) : mid - Math.ceil(k / 2);
      if (pick >= 0 && pick < streakDayIndices.length) midOrder.push(streakDayIndices[pick]);
    }
    const targetIdx = midOrder.find((idx) => !days[idx]?.user_requested_focus);
    if (targetIdx === undefined) break;

    const wd = extractWeekdayFromDayName(days[targetIdx]?.day_name) || WEEKDAYS[targetIdx] || 'Thursday';
    days[targetIdx] = buildLowCnsRecoveryDay({
      weekday: wd,
      variant: (guard % 2) + 1,
      trainingType,
      wantsSkills,
      skillGoals,
      isFatLossOrEndurance,
      sessionMinutes: prefs.sessionMinutes,
    });
  }

  // 2. Optimize ordering across primary (non-recovery, non-weekday-locked) slots if overlapping days are back-to-back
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
        if ((volA.counts[m] || 0) >= 3 && (volB.counts[m] || 0) >= 3) {
          penalty += 8;
        }
      }
    }
    return penalty;
  };

  if (scoreAdjacentOverlaps(days) > 0 && days.length >= 4) {
    const primaryIndices = days
      .map((d, i) =>
        !d?.is_rest_day && !isLowCnsDayMeta(d) && !d?.user_requested_focus && (d?.exercises?.length || 0) > 0 ? i : -1
      )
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

  // 3. Adjacent calendar-day muscle, synergist & axial spine spacing guard (including Sunday -> Monday!)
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
        ['chest', 'back', 'shoulders', 'quads', 'posterior_legs'].filter(
          (m) => (volA.counts[m] || 0) >= 3 || (volA.synergistCounts?.[m] || 0) >= 5
        )
      );

      let nextExercisesB = b.exercises.map((ex) => ({ ...ex }));

      // Neutralize consecutive heavy axial spine loading on day B
      if (volA.hasHeavyAxial) {
        nextExercisesB = nextExercisesB.map((ex) => {
          const meta = classifyExercisePattern(ex);
          if (meta.isHeavyAxialSpine) {
            return makeSpineFriendlyReplacement(ex, trainingType);
          }
          return ex;
        });
      }

      // Cap any overlapping primary muscle that received >=3 heavy sets (or >=5 synergist sets) on day A
      if (heavyMusclesA.size > 0 && nextExercisesB.length > 3) {
        nextExercisesB = nextExercisesB
          .map((ex, idx) => {
            const meta = classifyExercisePattern(ex);
            if (!meta.isHardResistance) return ex;
            const overlapsHeavyA = meta.muscles.some((m) => heavyMusclesA.has(m));
            if (!overlapsHeavyA) return ex;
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

  // Cap high-tendon/CNS skills at max 2 per session to prevent elbow/wrist/bicep tendonitis
  days = days.map((day) => {
    if (day?.is_rest_day || !Array.isArray(day?.exercises) || day.exercises.length <= 2) return day;
    let tendonSkillSeen = 0;
    const cappedExercises = day.exercises.map((ex) => {
      const meta = classifyExercisePattern(ex);
      if (meta.isHighTendonOrCnsSkill) {
        tendonSkillSeen++;
        if (tendonSkillSeen > 2) {
          return {
            ...ex,
            sets: Math.min(2, Number(ex.sets) || 2),
            rest_seconds: Math.min(maxRestCeiling, Math.max(120, Number(ex.rest_seconds) || 120)),
            notes: `${ex?.notes ? `${ex.notes} • ` : ''}Light technical quality cap (2-3 RIR) to protect tendons across multi-skill session.`,
          };
        }
      }
      return ex;
    });
    return { ...day, exercises: cappedExercises };
  });

  // 4. Per-session & weekly MRV ceilings (HARD 23 sets/week/muscle cap + level/age/fatigue/deload scaled)
  const HARD_WEEKLY_MUSCLE_CAP = 23;
  const MRV_BY_LEVEL = {
    beginner: { perMuscle: 10, weeklyTotal: 44 },
    intermediate: { perMuscle: 15, weeklyTotal: 72 },
    advanced: { perMuscle: 18, weeklyTotal: 88 },
    elite: { perMuscle: 20, weeklyTotal: 96 },
  };
  const levelCaps = MRV_BY_LEVEL[calibration.effectiveLevel] || MRV_BY_LEVEL.intermediate;
  const ageNum = Number(options.age) || 0;
  const ageScale = ageNum >= 55 ? 0.8 : ageNum >= 45 ? 0.88 : 1;
  const fatigueScale = options.highFatigue ? 0.8 : 1;
  const deloadScale = isDeloadOrTaper ? 0.6 : 1;

  const mrvPerMuscle = Math.min(
    HARD_WEEKLY_MUSCLE_CAP,
    Math.max(5, Math.round(levelCaps.perMuscle * ageScale * fatigueScale * deloadScale))
  );
  const weeklyHardTotalCap = Math.max(
    18,
    Math.round(levelCaps.weeklyTotal * ageScale * fatigueScale * deloadScale)
  );
  const dailyHardCap = Math.max(
    5,
    Math.round((volumeTarget.maxHardResistanceSets || scheduleFatigue.maxHardSetsPerSession || 18) * deloadScale)
  );
  const dailyHardMinFloor = isDeloadOrTaper
    ? 4
    : volumeTarget.targetMinutes >= 60
      ? 9
      : volumeTarget.targetMinutes >= 38
        ? 7
        : 5;

  // 4a. Daily hard resistance ceiling, MEV floor & adequate rest floor
  days = days.map((day) => {
    if (day?.is_rest_day || !day?.exercises?.length) return day;
    const isRecovery = isLowCnsDayMeta(day);
    let exercises = day.exercises.map((e) => ({ ...e }));

    if (isRecovery) {
      exercises = exercises.map((ex) => {
        const meta = classifyExercisePattern(ex);
        if (meta.isCardioOrZone2) return ex;
        return {
          ...ex,
          sets: Math.min(3, Math.max(1, Number(ex.sets) || 2)),
          rest_seconds: Math.min(120, Math.max(45, Number(ex.rest_seconds) || 60)),
        };
      });
      return { ...day, exercises };
    }

    // Clamp individual lift sets to scheduleFatigue max & enforce adequate rest intervals
    exercises = exercises.map((ex, idx) => {
      const meta = classifyExercisePattern(ex);
      if (meta.isCardioOrZone2) return ex;
      const maxExSets =
        idx < 2 ? scheduleFatigue.maxSetsPerCompound : scheduleFatigue.maxSetsPerAccessory;
      const curSets = Math.max(1, Number(ex.sets) || 3);
      const minAdequateRest =
        idx < 2
          ? volumeTarget.compoundRestSeconds || 120
          : idx < 4
            ? volumeTarget.secondaryRestSeconds || 90
            : volumeTarget.accessoryRestSeconds || 60;
      const curRest = Math.max(45, Number(ex.rest_seconds) || 60);
      return {
        ...ex,
        sets: Math.min(isDeloadOrTaper ? Math.max(2, maxExSets - 1) : maxExSets, curSets),
        rest_seconds:
          volumeTarget.targetMinutes > 35
            ? Math.min(maxRestCeiling, Math.max(curRest, minAdequateRest))
            : Math.min(maxRestCeiling, curRest),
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
        const minKeep = isDeloadOrTaper
          ? i < 2
            ? 2
            : 1
          : i < 2
            ? scheduleFatigue.isBeginner
              ? 2
              : 3
            : 2;
        if (curSets > minKeep) {
          exercises[i] = { ...exercises[i], sets: curSets - 1 };
          trimmed = true;
          break;
        }
      }
      if (!trimmed) {
        let droppedIdx = -1;
        for (let i = exercises.length - 1; i >= 3; i--) {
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

  // 4b. Hard Weekly <=23 Sets Per Muscle Group Enforcement + Level MRV & Weekly Total Ceilings
  //     Counts ALL non-rest days (including low_cns days), ALL muscle groups (including core/arms/traps/calves),
  //     direct sets, conservative synergist overlap, AND exact MuscleHeatmap weighted splits.
  const HEATMAP_CAPS = Object.fromEntries(
    MUSCLE_GROUPS.map((mg) => [
      mg.id,
      Math.min(
        HARD_WEEKLY_MUSCLE_CAP,
        Math.max(5, Math.round(mg.mrv * (isDeloadOrTaper ? 0.72 : 1)))
      ),
    ])
  );
  const overlapHardCap = Math.min(
    HARD_WEEKLY_MUSCLE_CAP,
    Math.max(8, Math.round(HARD_WEEKLY_MUSCLE_CAP * (isDeloadOrTaper ? 0.75 : 1)))
  );

  const computeWeeklyUsage = () => {
    const directByMuscle = {};
    const overlapByMuscle = {};
    const heatmapByMuscle = {};
    let totalHard = 0;

    for (const day of days) {
      if (day?.is_rest_day || !Array.isArray(day?.exercises) || day.exercises.length === 0) continue;
      const isRecovery = isLowCnsDayMeta(day);

      for (const ex of day.exercises) {
        const meta = classifyExercisePattern(ex);
        const heatmapClass = classifyHeatmapExercise(ex?.name || '');
        const heatmapSets = Math.max(1, Number(ex?.sets) || 3);

        if (heatmapClass?.split) {
          for (const [mId, weight] of Object.entries(heatmapClass.split)) {
            const eff = Math.round(heatmapSets * weight * 10) / 10;
            heatmapByMuscle[mId] = Math.round(((heatmapByMuscle[mId] || 0) + eff) * 10) / 10;
          }
        }

        if (meta.isPureStretchOrCardio) continue;
        const s = Math.max(1, Number(ex?.sets) || 0);
        if (!isRecovery && meta.isHardResistance) {
          totalHard += s;
        }
        for (const m of meta.muscles) {
          directByMuscle[m] = (directByMuscle[m] || 0) + s;
          overlapByMuscle[m] = (overlapByMuscle[m] || 0) + s;
        }
        for (const syn of meta.synergistMuscles || []) {
          overlapByMuscle[syn] = Math.round(((overlapByMuscle[syn] || 0) + s * 0.5) * 10) / 10;
        }
      }
    }

    return { directByMuscle, overlapByMuscle, heatmapByMuscle, totalHard };
  };

  for (let pass = 0; pass < 300; pass++) {
    const usage = computeWeeklyUsage();
    const overHeatmapMuscle = Object.keys(usage.heatmapByMuscle).find(
      (m) => usage.heatmapByMuscle[m] > (HEATMAP_CAPS[m] ?? HARD_WEEKLY_MUSCLE_CAP)
    );
    const overDirectMuscle = Object.keys(usage.directByMuscle).find((m) => {
      const cap = ['chest', 'back', 'shoulders', 'quads', 'posterior_legs'].includes(m)
        ? mrvPerMuscle
        : Math.min(HARD_WEEKLY_MUSCLE_CAP, Math.max(mrvPerMuscle, 14));
      return usage.directByMuscle[m] > cap;
    });
    const overOverlapMuscle = Object.keys(usage.overlapByMuscle).find(
      (m) => usage.overlapByMuscle[m] > overlapHardCap
    );
    const overTotal = usage.totalHard > weeklyHardTotalCap;

    if (!overHeatmapMuscle && !overDirectMuscle && !overOverlapMuscle && !overTotal) break;

    const sortedDayIndices = days
      .map((day, idx) => ({
        idx,
        isRecovery: isLowCnsDayMeta(day) ? 1 : 0,
        totalSets: (day?.exercises || []).reduce((acc, ex) => acc + (Number(ex?.sets) || 0), 0),
      }))
      .sort((a, b) => a.isRecovery - b.isRecovery || b.totalSets - a.totalSets)
      .map((item) => item.idx);

    const matchesTarget = (ex) => {
      if (overHeatmapMuscle) {
        const split = classifyHeatmapExercise(ex?.name || '')?.split;
        return Boolean(split && split[overHeatmapMuscle] > 0);
      }
      const meta = classifyExercisePattern(ex);
      if (overDirectMuscle) {
        return !meta.isPureStretchOrCardio && meta.muscles.includes(overDirectMuscle);
      }
      if (overOverlapMuscle) {
        return (
          !meta.isPureStretchOrCardio &&
          (meta.muscles.includes(overOverlapMuscle) ||
            (meta.synergistMuscles || []).includes(overOverlapMuscle))
        );
      }
      return meta.isHardResistance;
    };

    let reduced = false;

    // Pass 1: trim sets down to minKeep (preserving >=2 on lead lift first, >=1 on others)
    for (const strictFloor of [true, false]) {
      if (reduced) break;
      for (const dIdx of sortedDayIndices) {
        if (reduced) break;
        const day = days[dIdx];
        if (day?.is_rest_day || !day?.exercises?.length) continue;
        if (!overHeatmapMuscle && !overDirectMuscle && !overOverlapMuscle && isLowCnsDayMeta(day)) {
          continue;
        }
        for (let eIdx = day.exercises.length - 1; eIdx >= 0; eIdx--) {
          const ex = day.exercises[eIdx];
          if (!matchesTarget(ex)) continue;
          const curSets = Number(ex.sets) || 0;
          const minKeep = strictFloor ? (isDeloadOrTaper ? 1 : eIdx === 0 ? 2 : 1) : 1;
          if (curSets > minKeep) {
            days[dIdx].exercises[eIdx] = { ...ex, sets: curSets - 1 };
            reduced = true;
            break;
          }
        }
      }
    }

    // Pass 2: if every matching exercise is already at 1 set, splice lowest-priority offender (never leaving 0 sets!)
    if (!reduced) {
      for (const minIdxKeep of [2, 1, 0]) {
        if (reduced) break;
        for (const dIdx of sortedDayIndices) {
          if (reduced) break;
          const day = days[dIdx];
          if (day?.is_rest_day || !day?.exercises?.length) continue;
          for (let eIdx = day.exercises.length - 1; eIdx >= minIdxKeep; eIdx--) {
            if (eIdx === 0 && day.exercises.length <= 1) continue;
            if (!matchesTarget(day.exercises[eIdx])) continue;
            days[dIdx].exercises.splice(eIdx, 1);
            reduced = true;
            break;
          }
        }
      }
    }

    if (!reduced) break;
  }

  return {
    ...microcycle,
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
  const level = currentProgram?.fitness_level || 'intermediate';
  const age = currentProgram?.macrocycle?.athlete_profile?.age;
  const highFatigue = trajectory === 'recovering';
  const scheduleFatigue = analyzeScheduleFatigue(resolvedWorkoutDays, effectiveSessionMinutes, {
    level,
    age,
    highFatigue,
  });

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
          level,
          age,
          highFatigue,
          maxSetsPerCompound: scheduleFatigue.maxSetsPerCompound,
          maxSetsPerAccessory: scheduleFatigue.maxSetsPerAccessory,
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
        level,
        age,
        highFatigue,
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
  let hardCount = 0;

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
    if (effort === 'hard') hardCount++;

    let exerciseStatus = 'steady';
    const nextEx = { ...ex };

    if (setsCompleted < plannedSets) {
      exerciseStatus = 'easier';
      underperformedCount++;
    } else if (isCustomLoggedReps && achievedNums.length > 0 && plannedRepMeta.min !== null) {
      const avgAchieved =
        achievedNums.reduce((sum, n) => sum + n, 0) / achievedNums.length;
      if (avgAchieved >= plannedRepMeta.max + 1 && effort !== 'hard') {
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
      } else if (effort === 'hard') {
        exerciseStatus = 'hard_hold';
      }
    } else if (effort === 'easy' && setsCompleted >= plannedSets) {
      exerciseStatus = 'harder';
      outperformedCount++;
    } else if (effort === 'hard' && setsCompleted <= plannedSets) {
      exerciseStatus = 'easier';
      underperformedCount++;
    } else if (effort === 'hard') {
      exerciseStatus = 'hard_hold';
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
      if (!plannedRepMeta.unit && currentMax >= 15 && plannedSets < setCap && !scheduleFatigue?.isEveryDay && !scheduleFatigue?.isBeginner) {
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
      nextEx.rest_seconds = Math.min(240, (Number(ex?.rest_seconds) || 75) + 15);
      nextEx.notes = `${cleanPreviousNotes ? `${cleanPreviousNotes} • ` : ''}Live adaptation: Scaled target down slightly to rebuild clean reps with full recovery.`;
    } else if (exerciseStatus === 'hard_hold') {
      nextEx.sets = Math.min(setCap, plannedSets);
      nextEx.reps = ex?.reps;
      nextEx.rest_seconds = Math.min(240, (Number(ex?.rest_seconds) || 75) + 15);
      nextEx.notes = `${cleanPreviousNotes ? `${cleanPreviousNotes} • ` : ''}Live adaptation: Effort rated hard — held reps steady and added +15s rest to protect recovery.`;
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
      _adaptationStatus: exerciseStatus === 'hard_hold' ? 'steady' : exerciseStatus,
    };
  });

  const completionRatio =
    totalPlannedSets > 0 ? totalCompletedSets / totalPlannedSets : 1;

  let trajectory = 'steady';
  let direction = 'steady';

  if (
    completionRatio < 0.85 ||
    underperformedCount > outperformedCount ||
    (safePlanned.length > 0 && hardCount / safePlanned.length >= 0.5)
  ) {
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
  const scheduleFatigue = analyzeScheduleFatigue(workoutDays, effectiveSessionMinutes, {
    level: currentProgram?.fitness_level || user?.fitness_level || 'intermediate',
    age: currentProgram?.macrocycle?.athlete_profile?.age || user?.age,
  });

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

