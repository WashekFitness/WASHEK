/**
 * Personalized nutrition goals for WASHEK.
 *
 * Synthesizes EVERY onboarding metric and workout parameter together:
 * - Biometrics: weight, height, age, biological sex, unit system
 * - Goals & Timeframe: fitness_goals, weight_goals, primary_goal, goal_timeframe (including multi-goal pairs like Lose Weight + Gain Muscle -> Recomp, or Lose Weight + Improve Endurance)
 * - Planned Training Load: exact selected workout days (1–7/wk), session duration (20–180 min), training discipline, experience level, and active week microcycle breakdown (primary vs Low-CNS recovery days)
 * - Adaptive Performance (Progress+): compares real logged training output & check-in fatigue against baseline without erasing fat-loss deficits or double-counting calories.
 * - Strict Atwater Reconciliation: final calories === (4 * protein) + (4 * carbs) + (9 * fat).
 */

import { getCachedActiveProgram, getCachedLogs } from '@/lib/cacheStore';
import { parseExerciseVolumeMetrics } from '@/lib/muscleDistribution';
import {
  parseSessionMinutesFromText,
  resolveWorkoutDays,
} from '@/lib/workoutSchedule';

const KG_PER_LB = 0.453592;
const CM_PER_INCH = 2.54;

/**
 * Safely convert a value to a positive number.
 */
function positiveNumber(value, fallback = 0) {
  const number = Number(value);

  return Number.isFinite(number) && number > 0
    ? number
    : fallback;
}

/**
 * Merge local cached user data with the active user object.
 */
function resolveUserProfile(user) {
  let localData = {};
  try {
    if (typeof window !== 'undefined') {
      const stored = localStorage.getItem('washek_user');
      if (stored) localData = JSON.parse(stored);
    }
  } catch {
    // Ignore storage parse errors
  }
  return { ...localData, ...(user || {}) };
}

/**
 * Get the user's weight in pounds.
 */
function getWeightLbs(user) {
  const merged = resolveUserProfile(user);
  const weightLbs = positiveNumber(merged?.weight_lbs);

  if (weightLbs > 0) {
    return weightLbs;
  }

  const weightKg = positiveNumber(merged?.weight_kg);

  if (weightKg > 0) {
    return weightKg / KG_PER_LB;
  }

  return 165;
}

/**
 * Get the user's height in centimeters.
 */
function getHeightCm(user) {
  const merged = resolveUserProfile(user);
  const preferMetric = String(merged?.unit || '').toLowerCase() === 'metric';
  const heightCm = positiveNumber(merged?.height_cm);
  const heightInches = positiveNumber(merged?.height_inches);

  if (preferMetric) {
    if (heightCm > 0) return heightCm;
    if (heightInches > 0) return heightInches * CM_PER_INCH;
  } else {
    if (heightInches > 0) return heightInches * CM_PER_INCH;
    if (heightCm > 0) return heightCm;
  }

  return 70 * CM_PER_INCH;
}

function stripNegatedAndInjuryPhrases(text = '') {
  return String(text || '')
    .toLowerCase()
    .replace(/\b(?:don'?t|do\s+not|not\s+trying\s+to|avoid|no|never|without|skip|exclude)\s+(?:want\s+to\s+)?[a-z\s-]{1,28}/g, ' ');
}

function parseTimeframeWeeks(rawTimeframe = '') {
  const lower = String(rawTimeframe || '').toLowerCase().trim();
  if (!lower) return 0;

  const weekMatch = lower.match(/(\d+(?:\.\d+)?)\s*(?:week|wk|weeks|wks)\b/);
  if (weekMatch) return Math.max(1, parseFloat(weekMatch[1]));

  const monthMatch = lower.match(/(\d+(?:\.\d+)?)\s*(?:month|mo|months|mos)\b/);
  if (monthMatch) return Math.max(2, parseFloat(monthMatch[1]) * 4.3);

  const yearMatch = lower.match(/(\d+(?:\.\d+)?)\s*(?:year|yr|years|yrs)\b/);
  if (yearMatch) return Math.max(12, parseFloat(yearMatch[1]) * 52);

  if (/\b(?:fast|quick|aggressive|asap|sprint)\b/.test(lower)) return 8;
  if (/\b(?:slow|gradual|sustainable|long[\s-]*term|steady)\b/.test(lower)) return 28;
  return 0;
}

/**
 * Synthesize ALL onboarding goal tags, free-text goals, modality, and timeframe
 * into one coherent nutrition target profile.
 */
function resolveNutritionGoalProfile(user, trainingType = 'calisthenics') {
  const merged = resolveUserProfile(user);

  const structuredTokens = [];
  const pushTokens = (val) => {
    if (Array.isArray(val)) structuredTokens.push(...val);
    else if (typeof val === 'string' && val.trim()) structuredTokens.push(...val.split(','));
  };
  pushTokens(merged.fitness_goals);
  pushTokens(merged.fitness_goal);
  pushTokens(merged.weight_goals);

  const structuredStr = structuredTokens.map((g) => String(g || '').toLowerCase()).join(' ');
  const freeGoalText = stripNegatedAndInjuryPhrases(
    [
      merged.primary_goal,
      merged.goal_description,
      merged.goal,
      merged.training_requirements,
    ]
      .filter(Boolean)
      .join(' ')
  );
  const combinedStr = `${structuredStr} ${freeGoalText}`.trim();

  const wantsLose = /\b(?:lose_weight|fat_loss|weight_loss|lose\s+weight|lose\s+fat|fat\s+loss|cut|cutting|shred|lean\s+out|drop\s+weight|weight\s+loss|slim)\b/.test(
    combinedStr
  );
  const wantsGain = /\b(?:gain_muscle|muscle_growth|build_muscle|gain\s+muscle|build\s+muscle|hypertrophy|bulk|bulking|add\s+mass|gain\s+weight|lean\s+mass)\b/.test(
    combinedStr
  );
  const wantsRecomp = /\b(?:body_recomp|recomp|recomposition|tone\s+up)\b/.test(combinedStr);
  const wantsAesthetics = /\b(?:aesthetics|aesthetic|physique|sculpt|toned)\b/.test(combinedStr);
  const wantsStrength = /\b(?:get_stronger|gain_strength|strength|stronger|power|lift\s+heavier|max\s+strength)\b/.test(
    combinedStr
  );
  const wantsSkills = /\b(?:learn_skills|muscle[\s-]*up|handstand|planche|front\s*lever|back\s*lever|human\s*flag)\b/.test(
    combinedStr
  );
  const wantsEndurance = /\b(?:improve_endurance|endurance|stamina|cardio|conditioning|marathon|aerobic|work\s+capacity)\b/.test(
    combinedStr
  );

  const timeframeWeeks = parseTimeframeWeeks(merged.goal_timeframe || merged.timeframe || '');

  // 1. Body Recomposition: explicit body_recomp OR dual Lose Weight + Gain Muscle / Aesthetics
  if (wantsRecomp || (wantsLose && wantsGain) || (wantsLose && wantsAesthetics && !wantsEndurance)) {
    const dualCutGain = wantsLose && wantsGain;
    return {
      key: 'recomp',
      label: wantsEndurance
        ? 'Athletic Recomp & Conditioning'
        : dualCutGain
          ? 'Fat-Loss & Muscle Recomp'
          : 'Body Recomposition',
      goalMultiplier: dualCutGain ? (wantsEndurance ? 0.95 : 0.93) : 0.96,
      proteinPerLb: wantsEndurance ? 1.10 : 1.12,
      fatPercentage: wantsEndurance ? 0.22 : 0.25,
      wantsLose,
      wantsGain,
      wantsEndurance,
      wantsStrength,
      wantsSkills,
    };
  }

  // 2. Fat Loss / Cutting (protect lean mass + fueling when combined with endurance/strength)
  if (wantsLose) {
    let goalMultiplier = wantsEndurance ? 0.84 : 0.82;
    if (timeframeWeeks > 0 && timeframeWeeks <= 10) {
      goalMultiplier = wantsEndurance ? 0.82 : 0.80;
    } else if (timeframeWeeks >= 20) {
      goalMultiplier = wantsEndurance ? 0.88 : 0.86;
    }
    return {
      key: 'lose',
      label: wantsEndurance ? 'Athletic Fat Loss' : 'Fat Loss',
      goalMultiplier,
      proteinPerLb: wantsEndurance ? 1.08 : 1.12,
      fatPercentage: wantsEndurance ? 0.22 : wantsStrength ? 0.23 : 0.25,
      wantsLose: true,
      wantsGain: false,
      wantsEndurance,
      wantsStrength,
      wantsSkills,
    };
  }

  // 3. Muscle Gain / Hypertrophy (account for Endurance, Strength, and Relative-Strength Skills synergy)
  if (wantsGain) {
    let goalMultiplier = 1.11;
    if (wantsEndurance && wantsStrength) {
      goalMultiplier = 1.13;
    } else if (wantsEndurance) {
      goalMultiplier = 1.13;
    } else if (wantsAesthetics || wantsSkills || trainingType === 'calisthenics' || timeframeWeeks >= 24) {
      goalMultiplier = 1.08; // Clean lean surplus preserving relative bodyweight strength & aesthetics
    } else if (timeframeWeeks > 0 && timeframeWeeks <= 10) {
      goalMultiplier = 1.14;
    }
    return {
      key: 'gain',
      label: wantsEndurance
        ? 'Hypertrophy & Endurance Fuel'
        : wantsStrength
          ? 'Muscle & Strength Growth'
          : goalMultiplier <= 1.09
            ? 'Lean Muscle Growth'
            : 'Muscle & Mass Growth',
      goalMultiplier,
      proteinPerLb: wantsStrength ? 1.05 : 1.00,
      fatPercentage: wantsEndurance ? 0.21 : 0.25,
      wantsLose: false,
      wantsGain: true,
      wantsEndurance,
      wantsStrength,
      wantsSkills,
    };
  }

  // 4. Aesthetics standalone
  if (wantsAesthetics) {
    return {
      key: 'recomp',
      label: 'Aesthetic Conditioning',
      goalMultiplier: 0.98,
      proteinPerLb: 1.08,
      fatPercentage: 0.24,
      wantsLose: false,
      wantsGain: false,
      wantsEndurance,
      wantsStrength,
      wantsSkills,
    };
  }

  // 5. Endurance & Conditioning (optionally paired with Strength/Skills)
  if (wantsEndurance) {
    return {
      key: 'endurance',
      label: wantsStrength || wantsSkills ? 'Endurance & Performance Fuel' : 'Endurance & Work Capacity',
      goalMultiplier: wantsStrength ? 1.06 : 1.05,
      proteinPerLb: wantsStrength ? 1.00 : 0.96,
      fatPercentage: 0.21,
      wantsLose: false,
      wantsGain: false,
      wantsEndurance: true,
      wantsStrength,
      wantsSkills,
    };
  }

  // 6. Strength & Skill Performance
  if (wantsStrength || wantsSkills) {
    const rawIronStrength = wantsStrength && !wantsSkills && trainingType === 'weights';
    return {
      key: 'strength',
      label: wantsSkills ? 'Skill & Relative Strength' : 'Strength & Power',
      goalMultiplier: rawIronStrength ? 1.03 : 1.01,
      proteinPerLb: 1.04,
      fatPercentage: 0.25,
      wantsLose: false,
      wantsGain: false,
      wantsEndurance: false,
      wantsStrength: true,
      wantsSkills,
    };
  }

  // 7. General Health / Maintenance
  return {
    key: 'maintenance',
    label: 'Performance Maintenance',
    goalMultiplier: 1.00,
    proteinPerLb: 0.96,
    fatPercentage: 0.27,
    wantsLose: false,
    wantsGain: false,
    wantsEndurance: false,
    wantsStrength: false,
    wantsSkills: false,
  };
}

/**
 * Inspect planned training days, session length, and active week microcycle to model real weekly TDEE.
 */
function resolvePlannedWorkload(mergedUser, program, currentWeek, trainingType, fitnessLevel) {
  const macroProfile = program?.macrocycle?.athlete_profile || {};
  const textPool = `${mergedUser?.training_requirements || ''} ${mergedUser?.primary_goal || ''} ${program?.goal || ''}`;

  const microcycles = Array.isArray(program?.microcycles) ? program.microcycles : [];
  const activeWeekCycle =
    microcycles.find((m) => Number(m?.week_number) === Number(currentWeek)) ||
    microcycles[0] ||
    null;

  const workoutDays = resolveWorkoutDays({
    workoutDays: mergedUser?.training_days || program?.macrocycle?.training_days,
    trainingDays: program?.macrocycle?.training_days || mergedUser?.training_days,
    existingDays: activeWeekCycle?.days,
    requirements: mergedUser?.training_requirements || '',
    goalDescription: mergedUser?.primary_goal || program?.goal || '',
  });

  const explicitSessionMinutes =
    Number(mergedUser?.session_minutes) ||
    Number(macroProfile?.session_minutes) ||
    parseSessionMinutesFromText(textPool) ||
    0;

  const sessionMinutes = explicitSessionMinutes > 0
    ? Math.max(15, Math.min(240, explicitSessionMinutes))
    : 60;

  let primarySessions = workoutDays.length;
  let lowCnsSessions = 0;
  let plannedWeeklySets = 0;
  let plannedZone2Minutes = 0;

  const isDeloadOrAssessmentWeek = Boolean(
    activeWeekCycle &&
      (/deload|consolidation|recovery|taper|assessment/i.test(String(activeWeekCycle.week_type || '')) ||
        activeWeekCycle.overload === 'recovery' ||
        activeWeekCycle.overload === 'taper_assessment' ||
        activeWeekCycle.overload === 'taper_pr')
  );

  if (activeWeekCycle && Array.isArray(activeWeekCycle.days) && activeWeekCycle.days.length > 0) {
    let pCount = 0;
    let rCount = 0;
    for (const day of activeWeekCycle.days) {
      if (!day || day.is_rest_day || !Array.isArray(day.exercises) || day.exercises.length === 0) {
        continue;
      }
      const isLow =
        day.fatigue_tier === 'low_cns' ||
        /active\s+recovery|joint\s+(?:care|restoration|conditioning)|mobility\s*&\s*(?:core|technique)/i.test(
          `${day.day_name || ''} ${day.workout_type || ''}`
        );
      if (isLow) rCount++;
      else pCount++;

      for (const ex of day.exercises) {
        const repText = String(ex?.reps || '');
        const minMatch = repText.match(/(\d+)\s*min/i);
        if (minMatch) {
          plannedZone2Minutes += Number(minMatch[1]) || 0;
        } else {
          plannedWeeklySets += Math.max(1, Number(ex?.sets) || 3);
        }
      }
    }
    if (pCount + rCount > 0) {
      primarySessions = pCount;
      lowCnsSessions = rCount;
    }
  } else if (workoutDays.length >= 7) {
    primarySessions = 5;
    lowCnsSessions = 2;
  } else if (workoutDays.length === 6) {
    primarySessions = 5;
    lowCnsSessions = 1;
  }

  let discFactor = 0.96;
  if (trainingType === 'hybrid') discFactor = 1.07;
  else if (trainingType === 'weights') discFactor = 1.00;
  else if (trainingType === 'weighted_calisthenics') discFactor = 0.98;

  let levelFactor = 1.0;
  if (fitnessLevel === 'beginner') levelFactor = 0.92;
  else if (fitnessLevel === 'advanced') levelFactor = 1.06;
  else if (fitnessLevel === 'elite') levelFactor = 1.12;

  const primaryLoadPerDay =
    (Math.min(sessionMinutes, 90) * 0.0056 + Math.max(0, sessionMinutes - 90) * 0.0030) *
    discFactor *
    levelFactor;
  const recoveryLoadPerDay =
    Math.min(sessionMinutes, 90) * 0.0028 + Math.max(0, sessionMinutes - 90) * 0.0020;

  let weeklyTrainingLoad =
    primarySessions * primaryLoadPerDay + lowCnsSessions * recoveryLoadPerDay;

  if (plannedZone2Minutes > 0) {
    weeklyTrainingLoad += Math.min(0.8, plannedZone2Minutes * 0.0032);
  }
  if (isDeloadOrAssessmentWeek) {
    weeklyTrainingLoad *= 0.80;
  }

  const hasExplicitSchedule =
    Boolean(program) ||
    (Array.isArray(mergedUser?.training_days) && mergedUser.training_days.length > 0) ||
    explicitSessionMinutes > 0;

  let activityMultiplier;
  if (hasExplicitSchedule) {
    activityMultiplier = Math.min(1.92, Math.max(1.30, 1.32 + weeklyTrainingLoad / 7));
  } else {
    let fallback = 1.48;
    if (trainingType === 'weights') fallback = 1.55;
    else if (trainingType === 'hybrid') fallback = 1.65;
    else if (trainingType === 'weighted_calisthenics') fallback = 1.52;
    if (fitnessLevel === 'advanced') fallback *= 1.05;
    else if (fitnessLevel === 'elite') fallback *= 1.10;
    else if (fitnessLevel === 'beginner') fallback *= 0.95;
    activityMultiplier = Math.min(1.92, fallback);
  }

  const weeklyTrainingMinutes = (primarySessions + lowCnsSessions) * sessionMinutes;

  return {
    workoutDaysCount: primarySessions + lowCnsSessions,
    primarySessions,
    lowCnsSessions,
    sessionMinutes,
    weeklyTrainingMinutes,
    plannedWeeklySets,
    plannedZone2Minutes,
    isDeloadOrAssessmentWeek,
    activityMultiplier,
    hasExplicitSchedule,
  };
}

/**
 * Compute reconciled P/C/F grams so Atwater calories always equal 4P + 4C + 9F.
 */
function buildReconciledMacros(targetCalories, effectiveProteinLbs, proteinPerLb, fatPercentage) {
  const rawProtein = effectiveProteinLbs * proteinPerLb;
  const maxProteinForBalance = Math.floor((targetCalories * 0.40) / 4);
  const minProteinForMass = Math.min(maxProteinForBalance, Math.max(85, Math.round(effectiveProteinLbs * 0.80)));
  const protein = Math.round(
    Math.max(minProteinForMass, Math.min(rawProtein, maxProteinForBalance, 320))
  );

  const minHealthyFat = Math.max(35, Math.round(effectiveProteinLbs * 0.28));
  const rawFat = Math.round((targetCalories * fatPercentage) / 9);
  let fat = Math.max(minHealthyFat, rawFat);

  const minCarbEnergy = 75 * 4;
  if (targetCalories - protein * 4 - fat * 9 < minCarbEnergy) {
    const maxAffordableFat = Math.floor((targetCalories - protein * 4 - minCarbEnergy) / 9);
    fat = Math.max(35, Math.min(fat, maxAffordableFat));
  }

  const carbs = Math.max(50, Math.round((targetCalories - protein * 4 - fat * 9) / 4));
  const calories = protein * 4 + carbs * 4 + fat * 9;

  return { calories, protein, carbs, fat };
}

/**
 * Estimate daily calorie and macronutrient needs based on the athlete's
 * real biometrics, goals, timeframe, and planned/actual training workload.
 */
export function calcNutritionGoals(user, options = {}) {
  const mergedUser = resolveUserProfile(user);
  const userKey = options?.userKey || mergedUser?.id || mergedUser?.uid || null;

  // Resolve active program and workout logs from options or synchronous cache
  const program = options?.program || getCachedActiveProgram(userKey);
  const workoutLogs = Array.isArray(options?.workoutLogs)
    ? options.workoutLogs
    : getCachedLogs(userKey);

  const rawWeek =
    options?.currentWeek != null ? options.currentWeek : program?.current_week || 1;
  const currentWeek = Math.max(1, Math.min(12, Number(rawWeek) || 1));

  const weightLbs = getWeightLbs(mergedUser);
  const weightKg = weightLbs * KG_PER_LB;
  const heightCm = getHeightCm(mergedUser);
  const heightMeters = heightCm / 100;

  const age = Math.min(Math.max(positiveNumber(mergedUser?.age, 25), 13), 100);
  const gender = String(mergedUser?.gender || 'male').toLowerCase();

  const trainingType = String(
    mergedUser?.training_type || program?.training_type || 'calisthenics'
  ).toLowerCase();

  const fitnessLevel = String(
    mergedUser?.fitness_level || program?.fitness_level || 'intermediate'
  ).toLowerCase();

  /**
   * Mifflin-St Jeor equation for baseline BMR.
   */
  const bmr =
    gender === 'female'
      ? 10 * weightKg + 6.25 * heightCm - 5 * age - 161
      : 10 * weightKg + 6.25 * heightCm - 5 * age + 5;

  const workload = resolvePlannedWorkload(
    mergedUser,
    program,
    currentWeek,
    trainingType,
    fitnessLevel
  );

  const estimatedMaintenance = bmr * workload.activityMultiplier;

  const goalProfile = resolveNutritionGoalProfile(
    {
      ...mergedUser,
      goal: mergedUser?.goal || program?.goal,
    },
    trainingType
  );

  // Shift dietary fat slightly lower into carbs when planned volume creates high weekly glycogen demand
  let effectiveFatPct = goalProfile.fatPercentage;
  if (workload.weeklyTrainingMinutes >= 750 || workload.sessionMinutes >= 135) {
    effectiveFatPct = Math.max(0.21, effectiveFatPct - 0.03);
  } else if (workload.weeklyTrainingMinutes >= 420 || workload.sessionMinutes >= 90) {
    effectiveFatPct = Math.max(0.21, effectiveFatPct - 0.02);
  }

  const rawCalories = Math.round(estimatedMaintenance * goalProfile.goalMultiplier);
  const genderMinCalories = gender === 'female' ? 1250 : 1450;
  const conservativeMinimum = Math.max(genderMinCalories, Math.round(bmr * 1.18));
  const baseTargetCalories = Math.max(rawCalories, conservativeMinimum);

  // Use lean reference ceiling only when weight is markedly above healthy athletic BMI (>29.4)
  // so very heavy individuals get realistic sustainable protein rather than starving carbs/fats.
  const athleticRefLbs = Math.max(100, (23.5 * heightMeters * heightMeters) / KG_PER_LB);
  const leanCapThreshold = athleticRefLbs * 1.25;
  const effectiveProteinLbs =
    weightLbs > leanCapThreshold
      ? leanCapThreshold + (weightLbs - leanCapThreshold) * 0.25
      : weightLbs;

  const baseMacros = buildReconciledMacros(
    baseTargetCalories,
    effectiveProteinLbs,
    goalProfile.proteinPerLb,
    effectiveFatPct
  );

  // ── ADAPTIVE NUTRITION (Progress+): ACTUAL TRAINING OUTPUT + FATIGUE BUFFER ──
  // Baseline already accounts for planned weekly workouts. Adaptive adjustments respond
  // conservatively on cuts (protecting the deficit) and proactively on muscle/strength/endurance
  // goals when actual logged training load is strong, very high, or showing high fatigue.
  let recentWorkoutsCount = 0;
  let totalWorkoutsCount = 0;
  let recentSetsCount = 0;
  let recentRepsCount = 0;
  let recentHoldSeconds = 0;
  let recentMinutes = 0;
  let hasHighFatigue = false;

  if (Array.isArray(workoutLogs) && workoutLogs.length > 0) {
    totalWorkoutsCount = workoutLogs.length;

    const now = Date.now();
    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;

    const recentLogs = workoutLogs.filter((l) => {
      if (!l) return false;
      const dStr = l.date || l.created_at;
      if (!dStr) return false;
      const t = new Date(dStr).getTime();
      return Number.isFinite(t) && now - t <= sevenDaysMs;
    });

    recentWorkoutsCount = recentLogs.length;

    for (const log of recentLogs) {
      recentMinutes += Number(log?.duration_minutes) || 0;

      const checkinText = `${log?.post_workout_checkin || ''} ${log?.ai_adjustment_notes || ''}`.toLowerCase();
      if (
        checkinText.includes('sore') ||
        checkinText.includes('exhaust') ||
        checkinText.includes('fatigue') ||
        checkinText.includes('heavy') ||
        checkinText.includes('tired') ||
        checkinText.includes('rpe 9') ||
        checkinText.includes('rpe 10')
      ) {
        hasHighFatigue = true;
      }

      const exercises = Array.isArray(log?.exercises_completed) ? log.exercises_completed : [];
      for (const ex of exercises) {
        if (!ex) continue;
        if (String(ex?.effort || '').toLowerCase() === 'hard') {
          hasHighFatigue = true;
        }
        const setsCount = Math.max(
          1,
          Number(ex?.sets_completed) ||
            (Array.isArray(ex?.sets) ? ex.sets.length : Number(ex?.sets) || 1)
        );
        recentSetsCount += setsCount;

        const repsStr = ex?.reps_achieved || ex?.reps || '';
        const volumeMetrics = parseExerciseVolumeMetrics(repsStr, setsCount);
        recentRepsCount += volumeMetrics.totalReps;
        recentHoldSeconds += volumeMetrics.totalHoldSeconds;
      }
    }
  }

  let adaptiveCalorieDelta = 0;
  let adaptiveProteinDelta = 0;
  let adaptiveCarbDelta = 0;
  let adaptiveFatDelta = 0;
  let demandTier = 'Basal Recovery';
  let demandBadge = 'Rest Base';
  let statusTitle = `Basal Recovery (${goalProfile.label})`;
  let phaseDescription =
    `Calibrated to your ${goalProfile.label.toLowerCase()} goal and planned ${workload.workoutDaysCount}-day (${workload.sessionMinutes}m) schedule. Extra adaptive fuel unlocks as workouts are logged.`;

  const isCut = goalProfile.key === 'lose';
  const isRecomp = goalProfile.key === 'recomp';
  const cutScale = isCut ? 0.35 : isRecomp ? 0.65 : 1.0;

  if (recentWorkoutsCount === 0 || recentSetsCount === 0) {
    demandTier = 'Basal Recovery';
    demandBadge = 'Rest Base';
    statusTitle = `Baseline Target · ${goalProfile.label}`;
    phaseDescription =
      `Calibrated to your body stats, ${goalProfile.label.toLowerCase()} goal, and ${workload.workoutDaysCount}×${workload.sessionMinutes}m training plan. Adaptive surplus is paused until sessions are logged.`;
  } else if (recentWorkoutsCount <= 2 && recentSetsCount < 16) {
    demandTier = 'Active Maintenance';
    demandBadge = 'Light Output';
    statusTitle = `Light Training Fueling · ${goalProfile.label}`;
    phaseDescription = `Calibrated to your logged volume (${recentSetsCount} sets across ${recentWorkoutsCount} session${recentWorkoutsCount === 1 ? '' : 's'}). Supporting recovery while keeping your ${goalProfile.label.toLowerCase()} target locked in.`;
    adaptiveCalorieDelta = isCut ? 0 : Math.round((35 + recentSetsCount * 1.5) * cutScale);
    adaptiveProteinDelta = Math.round(4 + recentSetsCount * 0.15);
    adaptiveCarbDelta = isCut ? 0 : Math.round((5 + recentSetsCount * 0.25) * cutScale);
    adaptiveFatDelta = isCut ? 0 : 1;
  } else if (recentWorkoutsCount <= 4 && recentSetsCount <= 36) {
    demandTier = 'Optimal Stimulus';
    demandBadge = 'Optimal Output';
    statusTitle = `Optimal Training Fueling · ${goalProfile.label}`;
    phaseDescription = isCut
      ? `Calibrated to your logged workload (${recentSetsCount} sets, ${recentMinutes}m). Preserves lean mass with extra protein while strictly protecting your fat-loss deficit.`
      : `Calibrated to your actual completed workload (${recentSetsCount} sets, ${recentRepsCount} reps over ${recentMinutes}m). Fueling peak protein synthesis and muscle glycogen.`;
    adaptiveCalorieDelta = Math.round((80 + Math.min(60, recentSetsCount * 1.6)) * (isCut ? 0.25 : cutScale));
    adaptiveProteinDelta = Math.round(8 + Math.min(6, recentSetsCount * 0.18));
    adaptiveCarbDelta = Math.round((10 + Math.min(8, recentSetsCount * 0.25)) * (isCut ? 0.2 : cutScale));
    adaptiveFatDelta = isCut ? 0 : Math.round((2 + Math.min(2, recentSetsCount * 0.05)) * cutScale);
  } else {
    demandTier = 'High Demand';
    demandBadge = 'High Output';
    statusTitle = `High-Volume Performance Fueling · ${goalProfile.label}`;
    const extraSets = Math.max(0, recentSetsCount - 36);
    phaseDescription = isCut
      ? `High logged output (${recentSetsCount} sets, ${recentMinutes}m). Adds a targeted protein & glycogen buffer against muscle loss without breaking your fat-loss trajectory.`
      : `Calibrated to your heavy training output (${recentSetsCount} sets, ${recentMinutes}m). Accelerating systemic recovery, replenishing depleted glycogen, and mitigating catabolism.`;
    adaptiveCalorieDelta = Math.round((145 + Math.min(90, extraSets * 2.0)) * cutScale);
    adaptiveProteinDelta = Math.round(14 + Math.min(8, extraSets * 0.22));
    adaptiveCarbDelta = Math.round((20 + Math.min(14, extraSets * 0.35)) * cutScale);
    adaptiveFatDelta = isCut ? 0 : Math.round((3 + Math.min(2, extraSets * 0.05)) * cutScale);
  }

  let fatigueCalorieDelta = 0;
  let fatigueProteinDelta = 0;
  let fatigueCarbDelta = 0;
  if (hasHighFatigue && recentWorkoutsCount > 0) {
    fatigueProteinDelta = 5;
    fatigueCarbDelta = isCut ? 3 : 6;
    fatigueCalorieDelta = fatigueProteinDelta * 4 + fatigueCarbDelta * 4;
    phaseDescription += ' Includes tissue-repair & glycogen buffer from your logged effort/fatigue signals.';
  }

  let consistencyCalorieDelta = 0;
  let consistencyProteinDelta = 0;
  if (!isCut && totalWorkoutsCount >= 24) {
    consistencyCalorieDelta = 32;
    consistencyProteinDelta = 4;
  } else if (!isCut && totalWorkoutsCount >= 12) {
    consistencyCalorieDelta = 20;
    consistencyProteinDelta = 3;
  }

  const totalProteinDelta = adaptiveProteinDelta + fatigueProteinDelta + consistencyProteinDelta;
  const totalCarbDelta = adaptiveCarbDelta + fatigueCarbDelta + Math.round(consistencyCalorieDelta / 8);
  const totalFatDelta = adaptiveFatDelta;

  const finalProtein = Math.max(baseMacros.protein + totalProteinDelta, 50);
  const finalCarbs = Math.max(baseMacros.carbs + totalCarbDelta, 50);
  const finalFat = Math.max(baseMacros.fat + totalFatDelta, 35);
  const finalCalories = finalProtein * 4 + finalCarbs * 4 + finalFat * 9;
  const totalCalorieDelta = Math.max(0, finalCalories - baseMacros.calories);

  return {
    calories: finalCalories,
    protein: finalProtein,
    carbs: finalCarbs,
    fat: finalFat,
    base: baseMacros,
    goalProfile: {
      key: goalProfile.key,
      label: goalProfile.label,
      activityMultiplier: Number(workload.activityMultiplier.toFixed(2)),
      weeklyTrainingMinutes: workload.weeklyTrainingMinutes,
      workoutDaysCount: workload.workoutDaysCount,
      sessionMinutes: workload.sessionMinutes,
    },
    adaptation: {
      isAdapted: totalCalorieDelta > 0 || totalProteinDelta > 0,
      currentWeek,
      demandTier,
      demandBadge,
      statusTitle,
      phaseName: statusTitle,
      phaseDescription,
      adaptiveCalorieDelta,
      adaptiveProteinDelta,
      adaptiveCarbDelta,
      adaptiveFatDelta,
      fatigueCalorieDelta,
      fatigueProteinDelta,
      consistencyCalorieDelta,
      totalCalorieDelta,
      totalProteinDelta,
      totalCarbDelta,
      totalFatDelta,
      recentWorkoutsCount,
      recentSetsCount,
      recentRepsCount,
      recentHoldSeconds,
      recentMinutes,
      totalWorkoutsCount,
      hasHighFatigue,
      summary: `${demandTier} · ${recentWorkoutsCount} sessions (${recentSetsCount} sets) (+${totalCalorieDelta} kcal, +${totalProteinDelta}g protein)`,
    },
  };
}

/**
 * Calculate personalized daily hydration goal in milliliters.
 */
export function calcWaterGoal(user) {
  const merged = resolveUserProfile(user);
  const weightLbs = getWeightLbs(merged);
  const weightKg = weightLbs * KG_PER_LB;

  const age = positiveNumber(merged?.age, 25);

  const gender = String(merged?.gender || 'male').toLowerCase();

  const normalizeGoalTokens = (raw) =>
    Array.isArray(raw)
      ? raw.map((g) => String(g || '').toLowerCase())
      : typeof raw === 'string' && raw.trim()
        ? raw.split(',').map((g) => g.trim().toLowerCase())
        : [];

  const goals = normalizeGoalTokens(merged?.fitness_goals);
  const weightGoals = normalizeGoalTokens(merged?.weight_goals);
  const goalText = `${goals.join(' ')} ${weightGoals.join(' ')} ${merged?.primary_goal || ''} ${merged?.goal_description || ''}`.toLowerCase();
  const country = merged?.country || 'US';

  let mlPerKg = gender === 'female' ? 31 : 35;
  if (age >= 55) {
    mlPerKg = 30;
  }

  let base = weightKg * mlPerKg;

  const isActive = goals.length > 0 || weightGoals.length > 0 || !!merged?.training_type;
  if (isActive) {
    base += 500;
  }

  const trainingDaysCount = Array.isArray(merged?.training_days) ? merged.training_days.length : 0;
  if (trainingDaysCount >= 6) {
    base += 300;
  } else if (trainingDaysCount >= 4) {
    base += 150;
  }

  const sessionMins = Number(merged?.session_minutes) || 0;
  if (sessionMins >= 120) {
    base += 450;
  } else if (sessionMins >= 75) {
    base += 250;
  }

  const hotCountries = [
    'IN', 'ID', 'TH', 'VN', 'PH', 'BR', 'MX', 'SA', 'AE',
    'EG', 'NG', 'BD', 'PK', 'MY', 'SG', 'CO', 'PE',
  ];

  if (hotCountries.includes(country)) {
    base += 300;
  }

  if (/\b(?:improve_endurance|endurance|cardio|conditioning)\b/.test(goalText)) {
    base += 250;
  }

  if (/\b(?:lose_weight|fat_loss|lose\s+weight)\b/.test(goalText)) {
    base = Math.max(base - 100, 2000);
  }

  const goalMl = Math.round(Math.min(Math.max(base, 2000), 4500) / 50) * 50;
  return goalMl;
}
