export const WEEKDAYS = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
];

export const WEEKDAY_SHORT = {
  Monday: 'Mon',
  Tuesday: 'Tue',
  Wednesday: 'Wed',
  Thursday: 'Thu',
  Friday: 'Fri',
  Saturday: 'Sat',
  Sunday: 'Sun',
};

export const DEFAULT_DAYS_BY_COUNT = {
  1: ['Monday'],
  2: ['Tuesday', 'Thursday'],
  3: ['Monday', 'Wednesday', 'Friday'],
  4: ['Monday', 'Tuesday', 'Thursday', 'Friday'],
  5: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'],
  6: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
  7: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
};

const WEEKDAY_PATTERNS = [
  { day: 'Monday', pattern: /\b(?:mon|monday)s?\b/i },
  { day: 'Tuesday', pattern: /\b(?:tue|tues|tuesday)s?\b/i },
  { day: 'Wednesday', pattern: /\b(?:wed|wednesday)s?\b/i },
  { day: 'Thursday', pattern: /\b(?:thu|thur|thurs|thursday)s?\b/i },
  { day: 'Friday', pattern: /\b(?:fri|friday)s?\b/i },
  { day: 'Saturday', pattern: /\b(?:sat|saturday)s?\b/i },
  { day: 'Sunday', pattern: /\b(?:sun|sunday)s?\b/i },
];

export function normalizeWeekdayName(value) {
  if (!value || typeof value !== 'string') return null;
  const trimmed = value.trim();
  for (const { day, pattern } of WEEKDAY_PATTERNS) {
    if (pattern.test(trimmed)) {
      return day;
    }
  }
  return null;
}

export function sortWeekdays(days = []) {
  const unique = new Set();
  for (const raw of days) {
    const normalized = normalizeWeekdayName(String(raw || ''));
    if (normalized) unique.add(normalized);
  }
  return WEEKDAYS.filter((d) => unique.has(d));
}

export function extractWeekdayFromDayName(dayName = '') {
  if (!dayName || typeof dayName !== 'string') return null;
  for (const { day, pattern } of WEEKDAY_PATTERNS) {
    if (pattern.test(dayName)) {
      return day;
    }
  }
  return null;
}

const LEADING_DAY_PREFIX_REGEX =
  /^\s*(?:day\s*\d+|monday|mon|tuesday|tues?|wednesday|wed|thursday|thurs?|friday|fri|saturday|sat|sunday|sun)\b(?:\s*[-–—:|,/]+\s*|\s+|$)/i;

export function stripLeadingDayPrefix(dayName = '') {
  if (!dayName || typeof dayName !== 'string') return '';
  let cleaned = dayName.trim();
  let prev;
  let guard = 0;
  do {
    prev = cleaned;
    cleaned = cleaned.replace(LEADING_DAY_PREFIX_REGEX, '').trim();
    guard += 1;
  } while (cleaned !== prev && cleaned.length > 0 && guard < 10);
  return cleaned;
}

function resolveCleanDayFocus(day) {
  const fromName = stripLeadingDayPrefix(day?.day_name || '');
  if (fromName) {
    return fromName;
  }
  const fromType = stripLeadingDayPrefix(day?.workout_type || '');
  if (fromType && fromType.toLowerCase() !== 'training') {
    return fromType;
  }
  return 'Strength & Conditioning';
}

export function parseWorkoutDaysFromText(text = '') {
  if (!text || typeof text !== 'string') return [];

  const found = new Set();

  // Check explicit weekday ranges like "Monday to Friday" or "Mon-Fri"
  const rangeRegex =
    /\b(mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\s*(?:-|to|through|thru)\s*(mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\b/gi;
  let rangeMatch;
  while ((rangeMatch = rangeRegex.exec(text)) !== null) {
    const startDay = normalizeWeekdayName(rangeMatch[1]);
    const endDay = normalizeWeekdayName(rangeMatch[2]);
    if (startDay && endDay) {
      const startIdx = WEEKDAYS.indexOf(startDay);
      const endIdx = WEEKDAYS.indexOf(endDay);
      if (startIdx !== -1 && endIdx !== -1) {
        if (startIdx <= endIdx) {
          for (let i = startIdx; i <= endIdx; i++) found.add(WEEKDAYS[i]);
        } else {
          for (let i = startIdx; i < WEEKDAYS.length; i++) found.add(WEEKDAYS[i]);
          for (let i = 0; i <= endIdx; i++) found.add(WEEKDAYS[i]);
        }
      }
    }
  }

  for (const { day, pattern } of WEEKDAY_PATTERNS) {
    if (pattern.test(text)) {
      found.add(day);
    }
  }

  if (found.size > 0) {
    return WEEKDAYS.filter((d) => found.has(d));
  }

  // Fallback: check frequency mentions such as "3 days a week", "5x/week", "twice a week"
  const countMatch =
    text.match(/\b([1-7])\s*(?:days?|x|times?)\s*(?:a|per|\/)\s*(?:week|wk)\b/i) ||
    text.match(/\b([1-7])\s*days?\s*(?:split|program|plan)\b/i);
  if (countMatch) {
    const count = Math.min(7, Math.max(1, Number(countMatch[1])));
    return [...(DEFAULT_DAYS_BY_COUNT[count] || DEFAULT_DAYS_BY_COUNT[4])];
  }

  if (/\btwice\s+(?:a|per)\s+week\b/i.test(text)) {
    return [...DEFAULT_DAYS_BY_COUNT[2]];
  }
  if (/\bevery\s+day\b|\b7\s*days\b/i.test(text)) {
    return [...DEFAULT_DAYS_BY_COUNT[7]];
  }

  return [];
}

/**
 * Resolves the canonical ordered array of weekday names (e.g. ['Monday', 'Wednesday', 'Friday'])
 * from explicit user selection, onboarding text, existing program data, or standard split defaults.
 */
export function resolveWorkoutDays(options = {}) {
  const explicit =
    options.workoutDays ??
    options.workout_days ??
    options.trainingDays ??
    options.training_days ??
    options.macrocycle?.training_days;

  if (Array.isArray(explicit) && explicit.length > 0) {
    const sorted = sortWeekdays(explicit);
    if (sorted.length > 0) return sorted;
  } else if (typeof explicit === 'number' && Number.isFinite(explicit)) {
    const count = Math.min(7, Math.max(1, Math.round(explicit)));
    return [...(DEFAULT_DAYS_BY_COUNT[count] || DEFAULT_DAYS_BY_COUNT[4])];
  } else if (typeof explicit === 'string' && explicit.trim()) {
    const numericCount = explicit.trim().match(/^([1-7])$/);
    if (numericCount) return [...(DEFAULT_DAYS_BY_COUNT[Number(numericCount[1])] || DEFAULT_DAYS_BY_COUNT[4])];
    const parsedExplicit = parseWorkoutDaysFromText(explicit);
    if (parsedExplicit.length > 0) return parsedExplicit;
  }

  const combinedText = [
    options.requirements,
    options.training_requirements,
    options.goalDescription,
    options.primary_goal,
    options.goal,
  ]
    .filter(Boolean)
    .join(' ');

  const parsedFromText = parseWorkoutDaysFromText(combinedText);
  if (parsedFromText.length > 0) {
    return parsedFromText;
  }

  // Check if existing days already have explicit weekday names
  if (Array.isArray(options.existingDays) && options.existingDays.length > 0) {
    const fromExisting = sortWeekdays(
      options.existingDays.map((d) => extractWeekdayFromDayName(d?.day_name || '')).filter(Boolean)
    );
    if (fromExisting.length > 0) return fromExisting;

    const activeCount = options.existingDays.filter((d) => {
      const hasExercises = Array.isArray(d?.exercises) && d.exercises.length > 0;
      const isRest =
        d?.is_rest_day ||
        String(d?.workout_type || '').toLowerCase().includes('rest');
      return hasExercises && !isRest;
    }).length || options.existingDays.length;

    const clamped = Math.min(7, Math.max(1, activeCount));
    return [...(DEFAULT_DAYS_BY_COUNT[clamped] || DEFAULT_DAYS_BY_COUNT[4])];
  }

  const defaultCount = Math.min(7, Math.max(1, Number(options.defaultCount) || 4));
  return [...(DEFAULT_DAYS_BY_COUNT[defaultCount] || DEFAULT_DAYS_BY_COUNT[4])];
}

/**
 * Analyzes a weekly workout day schedule for consecutive training streaks and
 * high-frequency systemic/CNS fatigue risk (e.g. 5, 6, or 7 days/week),
 * modulated by athlete experience level, age (masters), and recent fatigue flags.
 */
export function analyzeScheduleFatigue(
  workoutDaysInput = [],
  sessionMinutesInput = null,
  profileOptions = {}
) {
  const workoutDays = resolveWorkoutDays({ workoutDays: workoutDaysInput });
  const count = workoutDays.length;
  const activeIndices = new Set(workoutDays.map((d) => WEEKDAYS.indexOf(d)).filter((i) => i >= 0));

  let maxConsecutiveDays = count === 7 ? 7 : 0;
  if (count > 0 && count < 7) {
    // Check circular 14-day window to catch Sunday -> Monday wrap-around streaks
    let streak = 0;
    for (let i = 0; i < 14; i++) {
      if (activeIndices.has(i % 7)) {
        streak += 1;
        if (streak > maxConsecutiveDays) maxConsecutiveDays = streak;
      } else {
        streak = 0;
      }
    }
    maxConsecutiveDays = Math.min(7, maxConsecutiveDays);
  }

  const levelStr = String(
    profileOptions?.level || profileOptions?.fitnessLevel || 'intermediate'
  )
    .trim()
    .toLowerCase();
  const isBeginner = levelStr === 'beginner';
  const ageNum = Number(profileOptions?.age);
  const isMasters45 = Number.isFinite(ageNum) && ageNum >= 45;
  const isMasters55 = Number.isFinite(ageNum) && ageNum >= 55;
  const highFatigue = Boolean(profileOptions?.highFatigue);

  const isEveryDay = count === 7;
  const isHighFrequency = count >= 6 || maxConsecutiveDays >= 4;
  const parsedDuration = Number(sessionMinutesInput);
  const hasMicroBudget = Number.isFinite(parsedDuration) && parsedDuration > 0 && parsedDuration <= 25;
  const hasExtendedBudget = Number.isFinite(parsedDuration) && parsedDuration >= 70;
  const hasLongBudget = Number.isFinite(parsedDuration) && parsedDuration >= 105;
  const hasMarathonBudget = Number.isFinite(parsedDuration) && parsedDuration >= 140;

  let maxSetsPerCompound = hasMicroBudget
    ? 3
    : isBeginner
      ? 3
      : isEveryDay
        ? (hasLongBudget ? 4 : 3)
        : count >= 5 || hasExtendedBudget
          ? (isMasters55 ? 3 : 4)
          : 4;
  let maxSetsPerAccessory = hasMicroBudget
    ? 2
    : isBeginner
      ? (hasLongBudget ? 3 : 2)
      : isEveryDay || count === 6
        ? 3
        : hasMarathonBudget && !isMasters45
          ? 4
          : 3;

  let maxHardSetsPerSession = hasMicroBudget
    ? 9
    : isEveryDay
      ? (hasMarathonBudget ? 19 : hasLongBudget ? 17 : hasExtendedBudget ? 15 : 14)
      : count === 6
        ? (hasMarathonBudget ? 20 : hasLongBudget ? 18 : 16)
        : hasMarathonBudget
          ? 22
          : hasLongBudget
            ? 20
            : hasExtendedBudget
              ? 18
              : 17;

  if (isBeginner) {
    maxHardSetsPerSession = Math.min(maxHardSetsPerSession, hasMicroBudget ? 8 : hasLongBudget ? 14 : 13);
  } else if (isMasters55) {
    maxHardSetsPerSession = Math.max(8, Math.round(maxHardSetsPerSession * 0.8));
  } else if (isMasters45) {
    maxHardSetsPerSession = Math.max(9, Math.round(maxHardSetsPerSession * 0.88));
  }

  if (highFatigue) {
    maxSetsPerCompound = Math.max(2, maxSetsPerCompound - 1);
    maxSetsPerAccessory = Math.max(2, maxSetsPerAccessory - 1);
    maxHardSetsPerSession = Math.max(8, Math.round(maxHardSetsPerSession * 0.8));
  }

  const maxExercisesPerSession = hasMicroBudget
    ? 3
    : hasMarathonBudget
      ? (isEveryDay ? 10 : 12)
      : hasLongBudget
        ? (isEveryDay ? 9 : 10)
        : hasExtendedBudget
          ? (isEveryDay ? 8 : 9)
          : 6;

  return {
    workoutDays,
    daysPerWeek: count,
    maxConsecutiveDays,
    isEveryDay,
    isHighFrequency,
    isBeginner,
    isMasters45,
    isMasters55,
    highFatigue,
    maxSetsPerCompound,
    maxSetsPerAccessory,
    maxHardSetsPerSession,
    maxExercisesPerSession,
  };
}

/**
 * Computes concrete exercise count, working set budget, and block structure
 * so workouts deliver strong hypertrophy/strength stimulus within any 20-minute to 3-hour window
 * without pushing the athlete into overtraining or junk volume.
 */
export function computeSessionVolumeTarget({
  sessionMinutes = null,
  level = 'intermediate',
  age = null,
  scheduleFatigue = null,
  highFatigue = false,
} = {}) {
  const numericMins = Number(sessionMinutes);
  const explicit = Number.isFinite(numericMins) && numericMins >= 15;
  const targetMinutes = explicit ? Math.min(180, Math.max(20, Math.round(numericMins))) : 60;
  const isEveryDay = Boolean(scheduleFatigue?.isEveryDay);
  const isHighFrequency = Boolean(scheduleFatigue?.isHighFrequency || isEveryDay);
  const isBeginner = String(level || '').toLowerCase() === 'beginner';
  const ageNum = Number(age);
  const isMasters = Number.isFinite(ageNum) && ageNum >= 45;

  const scaleHardCap = (rawCap) => {
    let cap = rawCap;
    if (isBeginner) cap = Math.min(cap, targetMinutes <= 35 ? 10 : targetMinutes >= 105 ? 13 : 12);
    else if (isMasters) cap = Math.round(cap * 0.85);
    if (highFatigue) cap = Math.round(cap * 0.8);
    return Math.max(6, cap);
  };

  const scaleMinSets = (rawMin, maxCap) => {
    let minS = isBeginner ? Math.min(rawMin, Math.max(6, maxCap - 3)) : rawMin;
    if (isMasters || highFatigue) minS = Math.min(minS, Math.max(6, maxCap - 2));
    return Math.max(6, Math.min(minS, maxCap));
  };

  if (targetMinutes >= 165) {
    const hardCap = scaleHardCap(isEveryDay ? 18 : isHighFrequency ? 19 : 20);
    return {
      targetMinutes,
      explicit,
      tier: 'marathon',
      minExercises: isEveryDay ? 6 : 7,
      maxExercises: isEveryDay ? 8 : 11,
      minSets: scaleMinSets(13, hardCap),
      maxSets: hardCap,
      maxHardResistanceSets: hardCap,
      compoundSets: isBeginner ? 3 : isEveryDay ? 3 : 4,
      secondarySets: isBeginner ? 2 : 3,
      accessorySets: isBeginner ? 2 : 3,
      compoundRestSeconds: 300,
      secondaryRestSeconds: 180,
      accessoryRestSeconds: 105,
      zone2Minutes: isEveryDay || isBeginner ? 45 : 35,
      recoveryExercises: 6,
      recoveryMinutes: isEveryDay ? 120 : 100,
      recoveryZone2Minutes: isEveryDay ? 50 : 40,
    };
  }

  if (targetMinutes >= 135) {
    const hardCap = scaleHardCap(isEveryDay ? 17 : isHighFrequency ? 18 : 19);
    return {
      targetMinutes,
      explicit,
      tier: 'ultra',
      minExercises: isEveryDay ? 6 : 7,
      maxExercises: isEveryDay ? 8 : 10,
      minSets: scaleMinSets(13, hardCap),
      maxSets: hardCap,
      maxHardResistanceSets: hardCap,
      compoundSets: isBeginner ? 3 : isEveryDay ? 3 : 4,
      secondarySets: isBeginner ? 2 : 3,
      accessorySets: isBeginner ? 2 : 3,
      compoundRestSeconds: 270,
      secondaryRestSeconds: 180,
      accessoryRestSeconds: 105,
      zone2Minutes: isEveryDay || isBeginner ? 35 : 25,
      recoveryExercises: 6,
      recoveryMinutes: 95,
      recoveryZone2Minutes: isEveryDay ? 45 : 35,
    };
  }

  if (targetMinutes >= 105) {
    const hardCap = scaleHardCap(isEveryDay ? 16 : isHighFrequency ? 17 : 18);
    return {
      targetMinutes,
      explicit,
      tier: 'extended',
      minExercises: isEveryDay ? 6 : 6,
      maxExercises: isEveryDay ? 7 : 9,
      minSets: scaleMinSets(12, hardCap),
      maxSets: hardCap,
      maxHardResistanceSets: hardCap,
      compoundSets: isBeginner || isEveryDay ? 3 : 4,
      secondarySets: isBeginner ? 2 : 3,
      accessorySets: isBeginner ? 2 : 3,
      compoundRestSeconds: 240,
      secondaryRestSeconds: 150,
      accessoryRestSeconds: 90,
      zone2Minutes: isEveryDay || isBeginner ? 25 : 20,
      recoveryExercises: 6,
      recoveryMinutes: Math.min(85, Math.round(targetMinutes * 0.7)),
      recoveryZone2Minutes: 30,
    };
  }

  if (targetMinutes >= 85) {
    const hardCap = scaleHardCap(isEveryDay ? 14 : isHighFrequency ? 16 : 17);
    return {
      targetMinutes,
      explicit,
      tier: 'long_90',
      minExercises: isEveryDay ? 5 : 6,
      maxExercises: isEveryDay ? 7 : 9,
      minSets: scaleMinSets(12, hardCap),
      maxSets: hardCap,
      maxHardResistanceSets: hardCap,
      compoundSets: isBeginner || isEveryDay ? 3 : 4,
      secondarySets: isBeginner ? 2 : 3,
      accessorySets: isBeginner ? 2 : 3,
      compoundRestSeconds: 180,
      secondaryRestSeconds: 135,
      accessoryRestSeconds: 90,
      zone2Minutes: isBeginner ? 20 : 15,
      recoveryExercises: 6,
      recoveryMinutes: 65,
      recoveryZone2Minutes: 25,
    };
  }

  if (targetMinutes >= 68) {
    const hardCap = scaleHardCap(isEveryDay ? 14 : isHighFrequency ? 15 : 16);
    return {
      targetMinutes,
      explicit,
      tier: 'long_75',
      minExercises: isEveryDay ? 5 : 5,
      maxExercises: isEveryDay ? 6 : 7,
      minSets: scaleMinSets(12, hardCap),
      maxSets: hardCap,
      maxHardResistanceSets: hardCap,
      compoundSets: isBeginner || isEveryDay ? 3 : 4,
      secondarySets: isBeginner ? 2 : 3,
      accessorySets: isBeginner ? 2 : 3,
      compoundRestSeconds: 165,
      secondaryRestSeconds: 120,
      accessoryRestSeconds: 75,
      zone2Minutes: isBeginner ? 15 : 10,
      recoveryExercises: 5,
      recoveryMinutes: 50,
      recoveryZone2Minutes: 20,
    };
  }

  if (targetMinutes >= 50) {
    const hardCap = scaleHardCap(isEveryDay ? 13 : isHighFrequency ? 15 : 16);
    return {
      targetMinutes,
      explicit,
      tier: 'standard',
      minExercises: isEveryDay ? 4 : 5,
      maxExercises: isEveryDay ? 5 : 6,
      minSets: scaleMinSets(11, hardCap),
      maxSets: hardCap,
      maxHardResistanceSets: hardCap,
      compoundSets: isBeginner || isEveryDay ? 3 : 4,
      secondarySets: isBeginner ? 2 : 3,
      accessorySets: isBeginner ? 2 : 3,
      compoundRestSeconds: 150,
      secondaryRestSeconds: 105,
      accessoryRestSeconds: 60,
      zone2Minutes: 10,
      recoveryExercises: 4,
      recoveryMinutes: 40,
      recoveryZone2Minutes: 15,
    };
  }

  if (targetMinutes >= 38) {
    const hardCap = scaleHardCap(isEveryDay ? 12 : 14);
    return {
      targetMinutes,
      explicit,
      tier: 'compact',
      minExercises: 4,
      maxExercises: 5,
      minSets: scaleMinSets(10, hardCap),
      maxSets: hardCap,
      maxHardResistanceSets: hardCap,
      compoundSets: 3,
      secondarySets: isBeginner ? 2 : 3,
      accessorySets: isBeginner ? 2 : 3,
      compoundRestSeconds: 120,
      secondaryRestSeconds: 90,
      accessoryRestSeconds: 60,
      zone2Minutes: 0,
      recoveryExercises: 4,
      recoveryMinutes: 35,
      recoveryZone2Minutes: 12,
    };
  }

  if (targetMinutes >= 26) {
    const hardCap = scaleHardCap(isEveryDay ? 10 : 12);
    return {
      targetMinutes,
      explicit,
      tier: 'express',
      minExercises: 3,
      maxExercises: 4,
      minSets: scaleMinSets(8, hardCap),
      maxSets: hardCap,
      maxHardResistanceSets: hardCap,
      compoundSets: 3,
      secondarySets: 2,
      accessorySets: 2,
      compoundRestSeconds: 90,
      secondaryRestSeconds: 75,
      accessoryRestSeconds: 60,
      zone2Minutes: 0,
      recoveryExercises: 3,
      recoveryMinutes: 25,
      recoveryZone2Minutes: 10,
    };
  }

  // <= 25 min (20 min): Ultra-dense micro / superset express session
  return {
    targetMinutes,
    explicit,
    tier: 'micro',
    minExercises: 2,
    maxExercises: 3,
    minSets: 6,
    maxSets: 9,
    maxHardResistanceSets: 9,
    compoundSets: 3,
    secondarySets: 2,
    accessorySets: 2,
    compoundRestSeconds: 75,
    secondaryRestSeconds: 60,
    accessoryRestSeconds: 45,
    zone2Minutes: 0,
    recoveryExercises: 3,
    recoveryMinutes: 20,
    recoveryZone2Minutes: 0,
  };
}

/**
 * Estimates realistic gym/floor session duration (minutes) including warm-up,
 * ramp-up sets on primary compounds, working execution time, rest intervals, and station transitions.
 */
export function estimateDayDurationMinutes(day = {}) {
  const exercises = Array.isArray(day?.exercises) ? day.exercises : [];
  if (exercises.length === 0) return 0;

  // Dynamic mobility & specific warm-up overhead proportional to session scale
  let totalSeconds =
    exercises.length >= 11
      ? 720
      : exercises.length >= 8
        ? 600
        : exercises.length >= 5
          ? 420
          : exercises.length >= 4
            ? 240
            : 240;

  exercises.forEach((ex, idx) => {
    const sets = Math.max(1, Number(ex?.sets) || 3);
    const restSec = Math.max(30, Number(ex?.rest_seconds) || 60);
    const repsStr = String(ex?.reps || '').toLowerCase();

    // Direct timed aerobic / Zone 2 blocks (e.g. "20 min steady")
    const minMatch = repsStr.match(/(\d+(?:\.\d+)?)\s*(?:-\s*(\d+(?:\.\d+)?))?\s*min\b/);
    if (minMatch) {
      const low = Number(minMatch[1]);
      const high = minMatch[2] ? Number(minMatch[2]) : low;
      const minsPerSet = (low + high) / 2;
      totalSeconds += sets * minsPerSet * 60 + Math.max(0, sets - 1) * restSec + 60;
      return;
    }

    const isStaticHold = /\b\d+(?:\s*-\s*\d+)?\s*s(?:ec|econds?)?\b/.test(repsStr);
    const isUnilateral = /each\s+(?:leg|side|arm)/.test(repsStr);
    const workSecPerSet = isStaticHold ? 35 : isUnilateral ? 65 : idx < 2 ? 50 : 45;

    // Heavy primary compounds / skills require brief 1-2 ramp-up / feeler sets (~90-120s)
    const rampUpSec = idx < 3 && restSec >= 120 ? 105 : idx < 2 && restSec >= 105 ? 75 : 0;
    const transitionSec = exercises.length <= 3 ? 45 : 55;

    totalSeconds +=
      rampUpSec +
      sets * workSecPerSet +
      Math.max(0, sets - 1) * restSec +
      transitionSec;
  });

  return Math.round(totalSeconds / 60);
}

/**
 * Parses session duration (minutes) from onboarding text or explicit options.
 */
export function parseSessionMinutesFromText(text = '') {
  if (!text || typeof text !== 'string') return null;
  const lower = text.toLowerCase();

  // Explicit written phrases
  if (/\b(?:two\s+and\s+a\s+half|2\.5)\s*(?:hours?|hrs?)\b/.test(lower)) return 150;
  if (/\b(?:an\s+|one\s+)?hour\s+and\s+(?:a\s+)?half\b|\b1\.5\s*(?:hours?|hrs?)\b/.test(lower)) return 90;
  if (/\b(?:three|3)\s*(?:hours?|hrs?)\b/.test(lower)) return 180;
  if (/\b(?:two|couple(?:\s+of)?)\s*(?:hours?|hrs?)\b/.test(lower)) return 120;
  if (/\b(?:one|an)\s*(?:hour|hr)\b/.test(lower)) return 60;
  if (/\bhalf\s+(?:an\s+)?hour\b/.test(lower)) return 30;
  if (/\bseventy[\s-]?five\s*min(?:utes?)?\b/.test(lower)) return 75;
  if (/\bninety\s*min(?:utes?)?\b/.test(lower)) return 90;
  if (/\bforty[\s-]?five\s*min(?:utes?)?\b/.test(lower)) return 45;
  if (/\btwenty\s*min(?:utes?)?\b/.test(lower)) return 20;

  // Ranges like "1.5-2 hours" or "90-120 min"
  const rangeHourMatch = lower.match(/\b(\d+(?:\.\d+)?)\s*(?:-|to|–)\s*(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|hr)\b/);
  if (rangeHourMatch) {
    const avgHrs = (Number(rangeHourMatch[1]) + Number(rangeHourMatch[2])) / 2;
    const mins = Math.round(avgHrs * 60);
    if (mins >= 20 && mins <= 240) return Math.min(180, mins);
  }
  const rangeMinMatch = lower.match(/\b(\d{2,3})\s*(?:-|to|–)\s*(\d{2,3})\s*(?:min|mins|minutes?)\b/);
  if (rangeMinMatch) {
    const avgMins = Math.round((Number(rangeMinMatch[1]) + Number(rangeMinMatch[2])) / 2);
    if (avgMins >= 15 && avgMins <= 240) return Math.min(180, avgMins);
  }

  // Single hour or minute expressions (avoid matching timeframes like "3 months" / "12 weeks")
  const hourMatch = lower.match(/\b(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|hr)\b/);
  if (hourMatch) {
    const mins = Math.round(Number(hourMatch[1]) * 60);
    if (mins >= 20 && mins <= 240) return Math.min(180, mins);
  }

  const minMatch = lower.match(/\b(\d{2,3})\s*(?:min|mins|minutes?)\b/);
  if (minMatch) {
    const mins = Math.round(Number(minMatch[1]));
    if (mins >= 15 && mins <= 240) return Math.min(180, mins);
  }

  return null;
}

/**
 * Ensures every active day in a microcycle is labeled with its exact weekday name
 * (e.g. "Monday - Upper Push Hypertrophy") instead of generic "Day 1", "Day 2", etc.
 */
export function applyWorkoutDayNames(microcycle, workoutDaysInput = []) {
  if (!microcycle || !Array.isArray(microcycle.days) || microcycle.days.length === 0) {
    return microcycle;
  }

  const activeDays = microcycle.days.filter((d) => {
    const hasExercises = Array.isArray(d?.exercises) && d.exercises.length > 0;
    const isRest =
      d?.is_rest_day ||
      (String(d?.workout_type || '').toLowerCase().includes('rest') && !hasExercises);
    return !isRest;
  });

  const sourceDays = activeDays.length > 0 ? activeDays : microcycle.days;
  const resolvedDays = resolveWorkoutDays({
    workoutDays: workoutDaysInput,
    existingDays: sourceDays,
    defaultCount: sourceDays.length,
  });

  // Match/align sessions with the exact workout days selected by the user
  let targetDays = [];
  if (resolvedDays.length > 0) {
    for (let i = 0; i < resolvedDays.length; i++) {
      const weekday = resolvedDays[i];
      // Prefer an existing session that already mentions this weekday, otherwise positional
      const byWeekday = sourceDays.find(
        (d) => extractWeekdayFromDayName(d?.day_name || '') === weekday
      );
      const baseDay = byWeekday || sourceDays[i % sourceDays.length];
      const focus = resolveCleanDayFocus(baseDay);

      targetDays.push({
        ...baseDay,
        day_index: i,
        day_name: `${weekday} - ${focus}`,
      });
    }
  } else {
    targetDays = sourceDays.map((day, idx) => {
      const weekday =
        extractWeekdayFromDayName(day?.day_name || '') ||
        DEFAULT_DAYS_BY_COUNT[Math.min(7, sourceDays.length)]?.[idx] ||
        WEEKDAYS[idx % WEEKDAYS.length];
      const focus = resolveCleanDayFocus(day);
      return {
        ...day,
        day_index: idx,
        day_name: `${weekday} - ${focus}`,
      };
    });
  }

  return {
    ...microcycle,
    days: targetDays,
  };
}

const SYMPTOM_WORDS =
  '(?:pain|pains|painful|hurt|hurts|hurting|ache|aches|aching|sore|soreness|injur(?:y|ed|ies)|strain|strained|sprain|sprained|tear|torn|tendonitis|tendinitis|tendinopathy|impingement|bursitis|inflammation|inflamed|pinch|pinched|flare(?:d|\\s*up)?|discomfort|issue|issues|problem|problems|surgery|rehab|recovering|bad|weak|sensitive|bother(?:s|ing)?|aggravat(?:e|es|ing)|avoid|careful|broken|fracture|stiff|tight)';

function hasPartInjury(text = '', partPattern) {
  if (!text) return false;
  const clauses = String(text)
    .toLowerCase()
    .split(/[.,;\n!?]+|\band\b|\bbut\b/)
    .map((c) => c.trim())
    .filter(Boolean);

  const forward = new RegExp(`\\b${partPattern}\\b[^.?!;]{0,45}\\b${SYMPTOM_WORDS}\\b`, 'i');
  const backward = new RegExp(`\\b${SYMPTOM_WORDS}\\b[^.?!;]{0,45}\\b${partPattern}\\b`, 'i');

  return clauses.some((clause) => forward.test(clause) || backward.test(clause));
}

/**
 * Parses explicit weekday-specific training requests from user text, e.g.:
 * - "I want Wednesday to be a balance day, training handstands and overall balance"
 * - "Make Friday a cardio and core day"
 * - "Monday chest & arms, Wednesday legs"
 */
export function parseDaySpecificDirectives(text = '') {
  if (!text || typeof text !== 'string') return {};
  const directives = {};
  const clauses = text
    .split(/[\n.;!?]+|(?:\band\s+(?:make|have|set|keep|on)\s+)/i)
    .map((c) => c.trim())
    .filter(Boolean);

  for (const clause of clauses) {
    const lower = clause.toLowerCase();
    // Skip negation clauses like "no workouts on Sunday"
    if (/\b(?:no|skip|off|don'?t|do\s+not)\s+(?:workout|train|session|exercise)/i.test(lower)) {
      continue;
    }

    const matchedDays = [];
    for (const { day, pattern } of WEEKDAY_PATTERNS) {
      if (pattern.test(lower)) matchedDays.push(day);
    }
    if (matchedDays.length === 0) continue;

    // Require an intent signal connecting the weekday to a specific focus/activity
    const hasIntentKeyword =
      /\b(?:balance|handstand|cardio|conditioning|endurance|running|run|jog|hiit|mobility|flexibility|stretch(?:ing)?|yoga|recovery|active\s+recovery|rest|core|abs?|legs?|glutes?|lower\s+body|posterior|push|pull|chest|back|shoulders?|arms?|biceps?|triceps?|upper\s+body|full\s+body|skills?|calisthenics|weights?)\b/i.test(
        lower
      );
    if (!hasIntentKeyword) continue;

    let category = null;
    if (/\b(?:balance|handstand|single[\s-]?leg\s+balance|proprioception)\b/i.test(lower)) {
      category = 'balance';
    } else if (/\b(?:active\s+recovery|recovery\s+day|mobility|flexibility|stretch(?:ing)?|yoga|joint\s+care)\b/i.test(lower)) {
      category = 'recovery_mobility';
    } else if (/\b(?:cardio|conditioning|endurance|running|run|jog|hiit|stamina|zone\s*2)\b/i.test(lower)) {
      category = 'cardio_conditioning';
    } else if (/\b(?:core|abs?|abdominals?|midsection)\b/i.test(lower) && !/\b(?:chest|back|legs?|push|pull|upper|shoulders?|arms?)\b/i.test(lower)) {
      category = 'core_balance';
    } else if (/\b(?:legs?|glutes?|lower\s+body|posterior|squat|hamstrings?|quads?|calves?)\b/i.test(lower)) {
      category = 'legs';
    } else if (/\b(?:chest|push)\b/i.test(lower) && !/\b(?:back|pull)\b/i.test(lower)) {
      category = 'push';
    } else if (/\b(?:back|pull|lats?)\b/i.test(lower) && !/\b(?:chest|push)\b/i.test(lower)) {
      category = 'pull';
    } else if (/\b(?:arms?|biceps?|triceps?|shoulders?|delts?|upper\s+body)\b/i.test(lower)) {
      category = 'upper';
    } else if (/\bskills?\b/i.test(lower)) {
      category = 'skill';
    } else if (/\bfull\s+body\b/i.test(lower)) {
      category = 'full_body';
    }

    if (!category) continue;

    for (const day of matchedDays) {
      directives[day] = {
        weekday: day,
        category,
        rawText: clause,
        wantsHandstand: /\bhandstand\b/i.test(lower),
        wantsBalance: /\b(?:balance|stability|proprioception)\b/i.test(lower),
        wantsCardio: /\b(?:cardio|conditioning|endurance|running|run|jog|hiit|zone\s*2)\b/i.test(lower),
        wantsMobility: /\b(?:mobility|flexibility|stretch(?:ing)?|yoga)\b/i.test(lower),
        wantsCore: /\b(?:core|abs?|abdominals?)\b/i.test(lower),
        wantsArms: /\b(?:arms?|biceps?|triceps?)\b/i.test(lower),
        wantsShoulders: /\b(?:shoulders?|delts?)\b/i.test(lower),
        wantsChest: /\b(?:chest|pecs?)\b/i.test(lower),
        wantsBack: /\b(?:back|lats?)\b/i.test(lower),
      };
    }
  }

  return directives;
}

/**
 * Extracts structured training preferences (session duration, equipment constraints,
 * focus muscle priorities, day-specific directives, specialty goals, and injury flags)
 * from free-text onboarding responses.
 */
export function parseOnboardingPreferences(options = {}) {
  const rawEquipment = options.equipment ?? options.available_equipment ?? options.availableEquipment ?? '';
  const equipmentText = (Array.isArray(rawEquipment)
    ? rawEquipment.map((item) => String(item || '').trim()).filter(Boolean).join(', ')
    : String(rawEquipment || '')
  ).toLowerCase();
  // Absence of an equipment answer is not evidence of full-gym access. Treat
  // it as unknown and fail closed for every non-floor-based apparatus.
  const equipmentUnknown = equipmentText.trim().length === 0;
  const reqText = [
    options.requirements,
    options.training_requirements,
    options.goalDescription,
    options.primary_goal,
    options.goal,
    options.notes,
  ]
    .filter(Boolean)
    .join('. ')
    .toLowerCase();
  const rawReqAndGoalText = [
    options.requirements,
    options.training_requirements,
    options.goalDescription,
    options.primary_goal,
    options.goal,
    options.notes,
  ]
    .filter(Boolean)
    .join('. ');
  const skillsText = String(options.currentSkills || options.current_skills || '').toLowerCase();
  const combinedSafetyText = [reqText, equipmentText, skillsText].filter(Boolean).join('. ');
  const goalTokens = [
    ...(Array.isArray(options.fitnessGoals) ? options.fitnessGoals : []),
    ...(Array.isArray(options.weightGoals) ? options.weightGoals : []),
  ]
    .map((g) => String(g || '').toLowerCase())
    .join(' ');
  const allGoalText = `${goalTokens} ${reqText} ${skillsText}`;

  // Session duration (minutes): honor explicit text duration or structured sessionMinutes
  const textMinutes = parseSessionMinutesFromText(reqText);
  const explicitMinutesRaw = Number(
    options.sessionMinutes ??
      options.session_minutes ??
      options.sessionDurationMinutes ??
      options.macrocycle?.athlete_profile?.session_minutes
  );
  const explicitMinutes =
    Number.isFinite(explicitMinutesRaw) && explicitMinutesRaw >= 15
      ? Math.min(180, Math.round(explicitMinutesRaw))
      : null;
  const sessionMinutes = explicitMinutes ?? textMinutes;

  // Equipment capabilities
  const hasFullGym = /\bfull\s+gym|commercial\s+gym|gym\s+access|full\s+equipment|everything\b/.test(
    equipmentText
  );
  const bodyweightOnly =
    /\b(?:no\s+equipment|bodyweight\s+only|none|floor\s+only|nothing|calisthenics\s+only)\b/.test(
      equipmentText
    );
  const hasSpecificEquipmentList = equipmentText.trim().length > 0 && !hasFullGym;
  const hasRings = /\b(?:gymnastic\s+)?rings?\b/.test(equipmentText);
  const hasBands = /\b(?:resistance\s+)?bands?\b/.test(equipmentText);
  const hasKettlebells = /\bkettlebells?\b|\bkb\b/.test(equipmentText);
  const hasWeightVest = /\bweighted\s+vest|\bweight\s+vest|\bvest\b/.test(equipmentText);
  const hasDipBelt = /\bdip\s+belts?|\bweight\s+belts?/.test(equipmentText);
  const hasWeightPlates = /\bplates?\b|\bweight\s+plates?/.test(equipmentText);
  const hasExternalLoad = hasFullGym || /\b(?:dumbbells?|barbells?|kettlebells?|weight(?:ed)?\s+vest|dip\s+belts?|weight\s+belts?|weight\s+plates?|cable|machine)\b/.test(equipmentText);
  const hasRecognizedEquipment = hasFullGym || bodyweightOnly || /\b(?:dumbbells?|barbells?|kettlebells?|weight(?:ed)?\s+vest|dip\s+belts?|weight\s+belts?|weight\s+plates?|cables?|machines?|resistance\s+bands?|bands?|rings?|parallettes?|pull[\s-]?up\s+bars?|chin[\s-]?up\s+bars?|dip\s+bars?|parallel\s+bars?|bench(?:es)?|squat\s+rack|power\s+rack|trap\s+bar|sled|medicine\s+ball|stability\s+ball|trx|suspension\s+trainer|jump\s+rope)\b/.test(equipmentText);
  const equipmentUnclear = !equipmentUnknown && !hasRecognizedEquipment;
  const equipmentUnavailableOrUnclear = equipmentUnknown || equipmentUnclear;
  const hasParallettes = /\bparallettes?\b/.test(equipmentText);
  const hasPullupBar = hasFullGym || /\b(?:pull[\s-]?up|chin[\s-]?up)\s+bars?\b|\bdoorway\s+bars?\b|\bmonkey\s+bars?\b|\brig\b/.test(equipmentText);
  const hasDipBars = /\b(?:dip\s+bars?|parallel\s+bars?|p-?bars?|dip\s+station)\b/.test(equipmentText);
  const hasFlagPole = /\b(?:flag\s+)?pole\b/.test(equipmentText);
  const noBarbell =
    equipmentUnavailableOrUnclear ||
    bodyweightOnly ||
    /\b(?:no\s+barbell|dumbbells?\s+only|kettlebells?\s+only|home\s+gym.*dumbbells?|only\s+dumbbells?)\b/.test(
      equipmentText
    ) ||
    (hasSpecificEquipmentList &&
      !/\bbarbell|squat\s+rack|power\s+rack|olympic|bench\s+press\s+rack\b/.test(equipmentText));
  const noDumbbells =
    equipmentUnavailableOrUnclear ||
    bodyweightOnly ||
    /\bno\s+dumbbells?\b/.test(equipmentText + ' ' + reqText) ||
    (hasSpecificEquipmentList &&
      !/\bdumbbells?|db\b|free\s+weights?|home\s+gym\b/.test(equipmentText));
  const noBench =
    equipmentUnavailableOrUnclear ||
    bodyweightOnly ||
    /\bno\s+(?:weight\s+)?bench\b/.test(equipmentText + ' ' + reqText) ||
    (hasSpecificEquipmentList &&
      !/\bbench|adjustable\s+bench|flat\s+bench|incline\s+bench|home\s+gym\b/.test(equipmentText));
  const noCablesOrMachines =
    equipmentUnavailableOrUnclear ||
    bodyweightOnly ||
    /\b(?:no\s+cables?|no\s+machines?|dumbbells?\s+only|kettlebells?\s+only|home\s+gym)\b/.test(equipmentText) ||
    (hasSpecificEquipmentList &&
      !/\bcable|machine|lat\s+pulldown|pulldown\b/.test(equipmentText));
  const noBands =
    equipmentUnavailableOrUnclear ||
    bodyweightOnly ||
    /\bno\s+(?:resistance\s+)?bands?\b/.test(equipmentText + ' ' + reqText) ||
    (hasSpecificEquipmentList && !hasBands);
  const noRings =
    equipmentUnavailableOrUnclear ||
    bodyweightOnly ||
    /\bno\s+(?:gymnastic\s+)?rings?\b/.test(equipmentText + ' ' + reqText) ||
    (hasSpecificEquipmentList && !hasRings);
  const noPullupBar =
    equipmentUnavailableOrUnclear ||
    /\bno\s+(?:pull[\s-]?up|chin[\s-]?up)\s+bars?|without\s+(?:a\s+)?(?:pull[\s-]?up|chin[\s-]?up)\s+bars?\b/.test(equipmentText + ' ' + reqText) ||
    bodyweightOnly ||
    (hasSpecificEquipmentList && !hasPullupBar);
  const noDipBars =
    equipmentUnavailableOrUnclear ||
    /\bno\s+(?:dip|parallel)\s+bars?\b/.test(equipmentText + ' ' + reqText) ||
    bodyweightOnly ||
    (!hasDipBars && !hasFullGym);

  // Comprehensive injury / joint precaution detection
  const shoulderSensitive =
    hasPartInjury(combinedSafetyText, '(?:shoulders?|rotator\\s+cuff|deltoids?|delts?|acromion|ac\\s+joint|labrum)') ||
    /\bslow\s+on\s+pressing\b|\bshoulder\s+impingement\b|\bfrozen\s+shoulder\b|\brotator\s+cuff\b/.test(
      combinedSafetyText
    );

  const lowerBackSensitive =
    hasPartInjury(combinedSafetyText, '(?:lower\\s+back|lumbar|spine|spinal|disc|disks?|sciatica|si\\s+joint)') ||
    (/\bback\s+(?:pain|hurt|hurts|hurting|injur|strain|issue|problem|bad|sore)\b|\bhurt(?:s|ing)?\s+(?:my\s+)?back\b|\bbad\s+(?:lower\s+)?back\b/.test(
      combinedSafetyText
    ) &&
      !/\bupper\s+back\b/.test(combinedSafetyText)) ||
    /\bherniated\b|\bbulging\s+disc\b|\bsciatica\b|\bspinal\s+loading\b/.test(combinedSafetyText);

  const upperBackNeckSensitive =
    hasPartInjury(combinedSafetyText, '(?:neck|cervical|upper\\s+back|traps?|trapezius|rhomboids?)') ||
    /\bpinched\s+nerve\b/.test(combinedSafetyText);

  const kneeSensitive =
    hasPartInjury(combinedSafetyText, '(?:knees?|patella(?:r)?|meniscus|acl|mcl|pcl|lcl)') ||
    /\b(?:jumper|runner)'?s\s+knee\b|\bpatellar\s+tendonitis\b/.test(combinedSafetyText);

  const wristSensitive =
    hasPartInjury(combinedSafetyText, '(?:wrists?|carpal\\s+tunnel|tfcc|forearms?)') ||
    /\bcarpal\s+tunnel\b/.test(combinedSafetyText);

  const elbowSensitive =
    hasPartInjury(combinedSafetyText, '(?:elbows?|epicondylitis)') ||
    /\b(?:tennis|golfer)'?s\s+elbow\b/.test(combinedSafetyText);

  const hipSensitive =
    hasPartInjury(combinedSafetyText, '(?:hips?|hip\\s+flexors?|groin|piriformis|adductors?)') ||
    /\bhip\s+impingement\b/.test(combinedSafetyText);

  const ankleFootSensitive =
    hasPartInjury(combinedSafetyText, '(?:ankles?|achilles|plantar|foot|feet|calves|calf|shin|shins)') ||
    /\bplantar\s+fasciitis\b|\bshin\s+splints?\b|\bachilles\b/.test(combinedSafetyText);

  const chestPecSensitive =
    hasPartInjury(combinedSafetyText, '(?:chest|pecs?|pectorals?|sternum|costochondritis)');

  const bicepTricepSensitive =
    hasPartInjury(combinedSafetyText, '(?:biceps?|triceps?)');

  // Muscle priority detection
  const focusChest = !chestPecSensitive && /\b(?:chest|pecs?|pectorals?)\b/.test(reqText);
  const focusBack = !lowerBackSensitive && /\b(?:back|lats?|width|v-taper)\b/.test(reqText);
  const focusShoulders = !shoulderSensitive && /\b(?:shoulders?|delts?|deltoids?)\b/.test(reqText);
  const focusArms = /\b(?:arms?|biceps?|triceps?|forearms?)\b/.test(reqText);
  const focusLegs =
    !/\bno\s+legs?\b/.test(reqText) &&
    !kneeSensitive &&
    /\b(?:legs?|quads?|glutes?|hamstrings?|calves?)\b/.test(reqText);
  const focusCore = /\b(?:core|abs?|abdominals?|six[\s-]?pack|midsection)\b/.test(reqText);

  // Explicit specialty goals & requirements
  const dayDirectives = parseDaySpecificDirectives(rawReqAndGoalText);
  const wantsBalance =
    /\b(?:balance|proprioception|stability|single[\s-]?leg\s+balance)\b/.test(allGoalText) ||
    Object.values(dayDirectives).some((d) => d.wantsBalance);
  const wantsMobilityFlexibility = /\b(?:mobility|flexibility|stretch(?:ing)?|splits?|pancake|pike\s+stretch|posture|general_health|general\s+health)\b/.test(
    allGoalText
  );
  const wantsCardioEndurance =
    !/\bno\s+(?:cardio|conditioning|endurance)\b/.test(reqText) &&
    /\b(?:improve_endurance|lose_weight|body_recomp|endurance|stamina|cardio|conditioning|aerobic|fat\s*loss|hiit|5k|10k|marathon|running)\b/.test(
      allGoalText
    );
  const wantsCoreEverySession =
    /\b(?:core|abs?|abdominals?)\s+(?:every|each)\s+(?:day|session|workout)\b|\b(?:daily|every\s+day)\s+(?:core|abs?)\b/.test(
      reqText
    );
  const wantsHypertrophy = /\b(?:gain_muscle|muscle_growth|aesthetics|hypertrophy|body_recomp|size|mass|physique)\b/.test(
    allGoalText
  );
  const wantsStrength = /\b(?:get_stronger|gain_strength|strength|power|1rm|stronger)\b/.test(
    allGoalText
  );

  return {
    sessionMinutes,
    equipmentConstraints: {
      hasFullGym,
      bodyweightOnly,
      equipmentUnknown,
      equipmentUnclear,
      hasExternalLoad,
      noKettlebells: equipmentUnavailableOrUnclear || bodyweightOnly || (hasSpecificEquipmentList && !hasKettlebells),
      noWeightedVestOrBelt: equipmentUnavailableOrUnclear || bodyweightOnly || (!hasWeightVest && !hasDipBelt && !hasWeightPlates && !hasExternalLoad),
      noExternalLoad: equipmentUnavailableOrUnclear || bodyweightOnly || !hasExternalLoad,
      noBarbell,
      noDumbbells,
      noBench,
      noCablesOrMachines,
      noBands,
      noRings,
      noPullupBar,
      noDipBars,
      hasRings,
      hasPullupBar,
      hasDipBars,
      hasFlagPole,
      noParallettes: equipmentUnavailableOrUnclear || bodyweightOnly || (hasSpecificEquipmentList && !hasParallettes),
      noFlagPole: !hasFlagPole,
      hasBands,
      hasKettlebells,
      hasParallettes,
    },
    injuries: {
      shoulderSensitive,
      lowerBackSensitive,
      upperBackNeckSensitive,
      kneeSensitive,
      wristSensitive,
      elbowSensitive,
      hipSensitive,
      ankleFootSensitive,
      chestPecSensitive,
      bicepTricepSensitive,
    },
    focusAreas: {
      chest: focusChest,
      back: focusBack,
      shoulders: focusShoulders,
      arms: focusArms,
      legs: focusLegs,
      core: focusCore,
    },
    specialGoals: {
      wantsBalance,
      wantsMobilityFlexibility,
      wantsCardioEndurance,
      wantsCoreEverySession,
      wantsHypertrophy,
      wantsStrength,
    },
    dayDirectives,
    skillsText,
  };
}
