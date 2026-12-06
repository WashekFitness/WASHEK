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
  } else if (typeof explicit === 'string' && explicit.trim()) {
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
 * high-frequency systemic/CNS fatigue risk (e.g. 5, 6, or 7 days/week).
 */
export function analyzeScheduleFatigue(workoutDaysInput = [], sessionMinutesInput = null) {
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

  const isEveryDay = count === 7;
  const isHighFrequency = count >= 6 || maxConsecutiveDays >= 5;
  const parsedDuration = Number(sessionMinutesInput);
  const hasMicroBudget = Number.isFinite(parsedDuration) && parsedDuration > 0 && parsedDuration <= 25;
  const hasExtendedBudget = Number.isFinite(parsedDuration) && parsedDuration >= 70;
  const hasLongBudget = Number.isFinite(parsedDuration) && parsedDuration >= 105;
  const hasMarathonBudget = Number.isFinite(parsedDuration) && parsedDuration >= 140;

  const maxSetsPerCompound = hasMicroBudget
    ? 3
    : isEveryDay
      ? (hasLongBudget ? 4 : 3)
      : count >= 5 || hasExtendedBudget
        ? (hasLongBudget ? 4 : 4)
        : 4;
  const maxSetsPerAccessory = hasMicroBudget
    ? 2
    : isEveryDay
      ? 3
      : count === 6
        ? (hasExtendedBudget ? 3 : 3)
        : hasMarathonBudget
          ? 4
          : 3;
  const maxHardSetsPerSession = hasMicroBudget
    ? 9
    : isEveryDay
      ? (hasMarathonBudget ? 20 : hasLongBudget ? 18 : hasExtendedBudget ? 16 : 15)
      : count === 6
        ? (hasMarathonBudget ? 21 : hasLongBudget ? 19 : 17)
        : hasMarathonBudget
          ? 24
          : hasLongBudget
            ? 22
            : hasExtendedBudget
              ? 20
              : 18;
  const maxExercisesPerSession = hasMicroBudget
    ? 3
    : hasMarathonBudget
      ? (isEveryDay ? 10 : 12)
      : hasLongBudget
        ? (isEveryDay ? 9 : 10)
        : hasExtendedBudget
          ? (isEveryDay ? 8 : 9)
          : isEveryDay
            ? 6
            : count === 6
              ? 6
              : 6;

  return {
    workoutDays,
    daysPerWeek: count,
    maxConsecutiveDays,
    isEveryDay,
    isHighFrequency,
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
  scheduleFatigue = null,
} = {}) {
  const numericMins = Number(sessionMinutes);
  const explicit = Number.isFinite(numericMins) && numericMins >= 15;
  const targetMinutes = explicit ? Math.min(180, Math.max(20, Math.round(numericMins))) : 60;
  const isEveryDay = Boolean(scheduleFatigue?.isEveryDay);
  const isHighFrequency = Boolean(scheduleFatigue?.isHighFrequency || isEveryDay);
  const isBeginner = String(level || '').toLowerCase() === 'beginner';

  if (targetMinutes >= 165) {
    // 165–180 min (3 hours): optimal non-overtraining strength/hypertrophy volume + full rest + prehab + extended Zone 2 work capacity
    return {
      targetMinutes,
      explicit,
      tier: 'marathon',
      minExercises: isEveryDay ? 8 : 10,
      maxExercises: isEveryDay ? 10 : 12,
      minSets: isEveryDay ? 16 : isBeginner ? 16 : 18,
      maxSets: isEveryDay ? 22 : isBeginner ? 20 : 24,
      maxHardResistanceSets: isEveryDay ? 20 : isHighFrequency ? 21 : isBeginner ? 18 : 24,
      compoundSets: isEveryDay ? 4 : isBeginner ? 3 : 4,
      secondarySets: 3,
      accessorySets: 3,
      zone2Minutes: isEveryDay ? 50 : 40,
      recoveryExercises: 6,
      recoveryMinutes: isEveryDay ? 120 : 100,
      recoveryZone2Minutes: isEveryDay ? 55 : 40,
    };
  }

  if (targetMinutes >= 135) {
    // 135–164 min (2.5 hours): Extended 5-block session balancing stimulus and CNS longevity
    return {
      targetMinutes,
      explicit,
      tier: 'ultra',
      minExercises: isEveryDay ? 7 : 9,
      maxExercises: isEveryDay ? 9 : 11,
      minSets: isEveryDay ? 15 : isBeginner ? 15 : 18,
      maxSets: isEveryDay ? 20 : isBeginner ? 19 : 23,
      maxHardResistanceSets: isEveryDay ? 18 : isHighFrequency ? 20 : isBeginner ? 18 : 23,
      compoundSets: isEveryDay ? 4 : isBeginner ? 3 : 4,
      secondarySets: 3,
      accessorySets: 3,
      zone2Minutes: isEveryDay ? 40 : 30,
      recoveryExercises: 6,
      recoveryMinutes: 95,
      recoveryZone2Minutes: isEveryDay ? 45 : 35,
    };
  }

  if (targetMinutes >= 105) {
    // 105–134 min (2 hours): Comprehensive 4-block session
    return {
      targetMinutes,
      explicit,
      tier: 'extended',
      minExercises: isEveryDay ? 6 : 8,
      maxExercises: isEveryDay ? 8 : 10,
      minSets: isEveryDay ? 15 : isBeginner ? 14 : 17,
      maxSets: isEveryDay ? 19 : isBeginner ? 18 : 22,
      maxHardResistanceSets: isEveryDay ? 18 : isHighFrequency ? 19 : 22,
      compoundSets: isEveryDay ? 3 : 4,
      secondarySets: 3,
      accessorySets: 3,
      zone2Minutes: isEveryDay ? 25 : 20,
      recoveryExercises: 6,
      recoveryMinutes: Math.min(85, Math.round(targetMinutes * 0.7)),
      recoveryZone2Minutes: 30,
    };
  }

  if (targetMinutes >= 85) {
    // 85–104 min (90 min): Extended multi-block session
    return {
      targetMinutes,
      explicit,
      tier: 'long_90',
      minExercises: isEveryDay ? 6 : 7,
      maxExercises: isEveryDay ? 7 : 9,
      minSets: isEveryDay ? 14 : 18,
      maxSets: isEveryDay ? 19 : 23,
      maxHardResistanceSets: isEveryDay ? 17 : isHighFrequency ? 19 : 22,
      compoundSets: isEveryDay ? 3 : 4,
      secondarySets: 3,
      accessorySets: 3,
      zone2Minutes: 15,
      recoveryExercises: 6,
      recoveryMinutes: 65,
      recoveryZone2Minutes: 25,
    };
  }

  if (targetMinutes >= 68) {
    // 68–84 min (75 min): Structured extended session
    return {
      targetMinutes,
      explicit,
      tier: 'long_75',
      minExercises: isEveryDay ? 5 : 6,
      maxExercises: isEveryDay ? 7 : 8,
      minSets: isEveryDay ? 14 : 16,
      maxSets: isEveryDay ? 18 : 21,
      maxHardResistanceSets: isEveryDay ? 16 : isHighFrequency ? 18 : 20,
      compoundSets: isEveryDay ? 3 : 4,
      secondarySets: 3,
      accessorySets: 3,
      zone2Minutes: 10,
      recoveryExercises: 5,
      recoveryMinutes: 50,
      recoveryZone2Minutes: 20,
    };
  }

  if (targetMinutes >= 50) {
    // 50–67 min (60 min / Standard full session)
    return {
      targetMinutes,
      explicit,
      tier: 'standard',
      minExercises: isEveryDay ? 4 : 5,
      maxExercises: isEveryDay ? 5 : 6,
      minSets: isEveryDay ? 13 : 15,
      maxSets: isEveryDay ? 17 : 20,
      maxHardResistanceSets: isEveryDay ? 15 : isHighFrequency ? 17 : 19,
      compoundSets: isEveryDay ? 3 : 4,
      secondarySets: 3,
      accessorySets: 3,
      zone2Minutes: 10,
      recoveryExercises: 4,
      recoveryMinutes: 40,
      recoveryZone2Minutes: 15,
    };
  }

  if (targetMinutes >= 38) {
    // 38–49 min (45 min): Compact focused session
    return {
      targetMinutes,
      explicit,
      tier: 'compact',
      minExercises: 4,
      maxExercises: 5,
      minSets: 12,
      maxSets: 16,
      maxHardResistanceSets: isEveryDay ? 14 : 16,
      compoundSets: 3,
      secondarySets: 3,
      accessorySets: 3,
      zone2Minutes: 0,
      recoveryExercises: 4,
      recoveryMinutes: 35,
      recoveryZone2Minutes: 12,
    };
  }

  if (targetMinutes >= 26) {
    // 26–37 min (30 min): Express session
    return {
      targetMinutes,
      explicit,
      tier: 'express',
      minExercises: 3,
      maxExercises: 4,
      minSets: 9,
      maxSets: 13,
      maxHardResistanceSets: isEveryDay ? 12 : 13,
      compoundSets: 3,
      secondarySets: 3,
      accessorySets: 2,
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
    secondarySets: 3,
    accessorySets: 2,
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
            : 180;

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
    const transitionSec = exercises.length <= 3 ? 35 : 55;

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

function parseEquipmentCapabilities(equipmentRaw = '', reqRaw = '') {
  const equipmentText = String(equipmentRaw || '').toLowerCase().trim();
  const reqText = String(reqRaw || '').toLowerCase();
  const combined = `${equipmentText} ${reqText}`.trim();

  const hasFullGym =
    /\b(?:full\s+gym|commercial\s+gym|gym\s+access|full\s+equipment|everything|all\s+equipment|standard\s+gym|full\s+setup)\b/i.test(
      equipmentText
    );

  const explicitNoBodyweightOnly =
    /\b(?:no\s+equipment|bodyweight\s+only|just\s+bodyweight|only\s+bodyweight|none|nothing|floor\s+only|mat\s+only|yoga\s+mat\s+only|no\s+weights?\s+or\s+bars?)\b/i.test(
      equipmentText
    );

  // Explicit negatives
  const negBarbell = /\b(?:no|without)\s+(?:a\s+)?barbells?\b/i.test(combined);
  const negDumbbell = /\b(?:no|without)\s+(?:any\s+)?dumbbells?\b/i.test(combined);
  const negKettlebell = /\b(?:no|without)\s+(?:any\s+)?kettlebells?\b/i.test(combined);
  const negBench = /\b(?:no|without)\s+(?:a\s+|weight\s+|incline\s+|flat\s+)?bench(?:es)?\b/i.test(combined);
  const negCablesOrMachines =
    /\b(?:no|without)\s+(?:any\s+)?cables?\b|\b(?:no|without)\s+(?:any\s+)?machines?\b|\bno\s+pulldown\b/i.test(
      combined
    );
  const negPullupBar =
    /\b(?:no|without)\s+(?:a\s+)?pull[\s-]?up\s+bar\b|\b(?:no|without)\s+chin[\s-]?up\s+bar\b/i.test(
      combined
    );
  const negDipBars =
    /\b(?:no|without)\s+(?:any\s+)?dip\s+bars?\b|\b(?:no|without)\s+parallel\s+bars?\b/i.test(
      combined
    );
  const negRings = /\b(?:no|without)\s+(?:gymnastic\s+)?rings?\b/i.test(combined);
  const negBands = /\b(?:no|without)\s+(?:resistance\s+)?bands?\b/i.test(combined);

  // Strip negated phrases before testing positive equipment ownership
  const strippedEquip = equipmentText
    .replace(/\b(?:no|without)\s+(?:a\s+|any\s+|gymnastic\s+|resistance\s+|weight\s+|incline\s+|flat\s+)?[a-z\s-]{2,25}/gi, ' ')
    .trim();

  const isGenericHomeGym =
    !hasFullGym && /\bhome\s+gym\b/i.test(strippedEquip) &&
    !/\b(?:barbell|dumbbell|kettlebell|cable|machine|rack|pull[\s-]?up|dip|ring|band)\b/i.test(
      strippedEquip.replace(/\bhome\s+gym\b/gi, '')
    );

  const hasExplicitList =
    equipmentText.length > 0 && !hasFullGym && !isGenericHomeGym;

  const hasBarbell =
    !negBarbell &&
    (hasFullGym ||
      /\b(?:barbell|olympic\s+bar|ez[\s-]?bar|trap\s+bar|power\s+rack|squat\s+rack|smith\s+machine|weights?\s+and\s+bar|free\s+weights?)\b/i.test(
        strippedEquip
      ));
  const hasDumbbells =
    !negDumbbell &&
    (hasFullGym ||
      isGenericHomeGym ||
      /\b(?:dumbbells?|\bdbs?\b|adjustable\s+dumbbells?|free\s+weights?)\b/i.test(strippedEquip));
  const hasKettlebells =
    !negKettlebell &&
    (hasFullGym || /\b(?:kettlebells?|\bkbs?\b)\b/i.test(strippedEquip));
  const hasBench =
    !negBench &&
    (hasFullGym ||
      isGenericHomeGym ||
      /\b(?:bench|weight\s+bench|adjustable\s+bench|incline\s+bench|flat\s+bench|bench\s+press\s+rack)\b/i.test(
        strippedEquip
      ));
  const hasCablesOrMachines =
    !negCablesOrMachines &&
    (hasFullGym ||
      /\b(?:cables?|cable\s+machine|machines?|pulldown|lat\s+pulldown|pec\s+deck|leg\s+press|leg\s+curl|leg\s+extension|smith\s+machine|functional\s+trainer)\b/i.test(
        strippedEquip
      ));
  const hasRings =
    !negRings &&
    /\b(?:rings?|gymnastic\s+rings?|suspension\s+trainer|\btrx\b)\b/i.test(strippedEquip);
  const hasParallettes =
    /\b(?:parallettes?|push[\s-]?up\s+(?:bars?|handles?)|dip\s+handles?)\b/i.test(strippedEquip);
  const hasPullupBar =
    !negPullupBar &&
    (hasFullGym ||
      !hasExplicitList ||
      /\b(?:pull[\s-]?up\s+bar|pullup\s+bar|chin[\s-]?up\s+bar|doorway\s+bar|power\s+tower|squat\s+rack|power\s+rack|calisthenics\s+park|street\s+workout|bars?|monkey\s+bars?|rig)\b/i.test(
        strippedEquip
      ) ||
      hasRings);
  const hasDipBars =
    !negDipBars &&
    (hasFullGym ||
      !hasExplicitList ||
      /\b(?:dip\s+bars?|parallel\s+bars?|p[\s-]?bars?|dip\s+station|power\s+tower|calisthenics\s+park|street\s+workout|bars?)\b/i.test(
        strippedEquip
      ));
  const hasBands =
    !negBands &&
    (hasFullGym || /\b(?:bands?|resistance\s+bands?|pull[\s-]?up\s+bands?|loop\s+bands?)\b/i.test(strippedEquip));
  const hasWeightVestOrBelt =
    hasFullGym ||
    /\b(?:dip\s+belt|weight\s+belt|weighted\s+vest|weight\s+vest|plates?|loading\s+pin)\b/i.test(
      strippedEquip
    );

  // If the user explicitly enumerated equipment without full gym, ONLY permit what they actually have
  const strictNoBarbell =
    negBarbell ||
    (hasExplicitList && !hasBarbell);
  const strictNoDumbbells =
    negDumbbell ||
    (hasExplicitList && !hasDumbbells);
  const strictNoKettlebells =
    negKettlebell ||
    (hasExplicitList && !hasKettlebells);
  const strictNoBench =
    negBench ||
    (hasExplicitList && !hasBench);
  const strictNoCablesOrMachines =
    negCablesOrMachines ||
    isGenericHomeGym ||
    (hasExplicitList && !hasCablesOrMachines);
  const strictNoPullupBar =
    explicitNoBodyweightOnly ||
    negPullupBar ||
    (hasExplicitList && !hasPullupBar);
  const strictNoDipBars =
    explicitNoBodyweightOnly ||
    negDipBars ||
    (hasExplicitList && !hasDipBars);
  const strictNoRings =
    explicitNoBodyweightOnly ||
    negRings ||
    !hasRings;
  const strictNoBands =
    explicitNoBodyweightOnly ||
    negBands ||
    (hasExplicitList && !hasBands);

  const anyExternalResistance =
    !explicitNoBodyweightOnly &&
    (hasBarbell || hasDumbbells || hasKettlebells || hasCablesOrMachines || hasWeightVestOrBelt);

  const bodyweightOnly =
    explicitNoBodyweightOnly ||
    (hasExplicitList && !anyExternalResistance && !hasBands);

  return {
    hasFullGym,
    bodyweightOnly,
    hasExplicitList,
    hasBarbell: !strictNoBarbell,
    hasDumbbells: !strictNoDumbbells,
    hasKettlebells: !strictNoKettlebells,
    hasBench: !strictNoBench,
    hasCablesOrMachines: !strictNoCablesOrMachines,
    hasPullupBar: !strictNoPullupBar,
    hasDipBars: !strictNoDipBars,
    hasRings,
    hasParallettes,
    hasBands: !strictNoBands,
    hasWeightVestOrBelt,
    noBarbell: strictNoBarbell || explicitNoBodyweightOnly,
    noDumbbells: strictNoDumbbells || explicitNoBodyweightOnly,
    noKettlebells: strictNoKettlebells || explicitNoBodyweightOnly,
    noBench: strictNoBench || explicitNoBodyweightOnly,
    noCablesOrMachines: strictNoCablesOrMachines || explicitNoBodyweightOnly,
    noPullupBar: strictNoPullupBar,
    noDipBars: strictNoDipBars,
    noRings: strictNoRings,
    noBands: strictNoBands,
  };
}

/**
 * Extracts structured representation of EVERY fitness/weight/performance goal provided by the athlete.
 */
export function extractAthleteGoalsProfile(options = {}) {
  const fitnessGoals = Array.isArray(options.fitnessGoals)
    ? options.fitnessGoals
    : Array.isArray(options.fitness_goals)
      ? options.fitness_goals
      : typeof options.fitness_goals === 'string' && options.fitness_goals.trim()
        ? options.fitness_goals.split(',').map((s) => s.trim())
        : [];
  const weightGoals = Array.isArray(options.weightGoals)
    ? options.weightGoals
    : Array.isArray(options.weight_goals)
      ? options.weight_goals
      : typeof options.weight_goals === 'string' && options.weight_goals.trim()
        ? options.weight_goals.split(',').map((s) => s.trim())
        : [];

  const combinedText = [
    ...fitnessGoals,
    ...weightGoals,
    options.goalDescription,
    options.primary_goal,
    options.goal,
    options.requirements,
    options.training_requirements,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  const rawTextNoNeg = combinedText.replace(
    /\b(?:no|not|avoid|skip|without|don'?t\s+(?:want|do|include))\s+(?:[a-z]+\s+){0,2}[a-z]+\b/g,
    ' '
  );

  const gainMuscle = /\b(?:gain_muscle|muscle_growth|aesthetics|build\s+muscle|gain\s+muscle|muscle\s+mass|hypertrophy|size|physique|sculpt|toned)\b/i.test(
    rawTextNoNeg
  );
  const gainStrength = /\b(?:get_stronger|gain_strength|strength|stronger|power|max\s+lift|heavy\s+lift)\b/i.test(
    rawTextNoNeg
  );
  const loseWeight = /\b(?:lose_weight|fat_loss|lose\s+weight|lose\s+fat|fat\s+loss|cut|cutting|shred|lean\s+out|slim\s+down)\b/i.test(
    rawTextNoNeg
  );
  const recomp =
    /\b(?:body_recomp|recomp|recomposition)\b/i.test(rawTextNoNeg) ||
    (gainMuscle && loseWeight);
  const improveEndurance = /\b(?:improve_endurance|endurance|stamina|conditioning|cardio|work\s+capacity|aerobic|vo2)\b/i.test(
    rawTextNoNeg
  );
  const generalHealth = /\b(?:general_health|health|longevity|wellness|feel\s+better|functional\s+fitness)\b/i.test(
    rawTextNoNeg
  );
  const coreStrength = /\b(?:core|abs?|abdominals?|six[\s-]?pack|trunk\s+strength|trunk\s+stability|hollow\s+body|dragon\s+flag)\b/i.test(
    rawTextNoNeg
  );

  const skillTargets = {
    muscleUp: /\bmuscle[\s-]*ups?\b/i.test(rawTextNoNeg),
    handstand: /\bhandstands?\b|\bhspu\b|press\s+to\s+handstand/i.test(rawTextNoNeg),
    frontLever: /\bfront[\s-]*lever\b/i.test(rawTextNoNeg),
    planche: /\bplanche\b/i.test(rawTextNoNeg),
    lsit: /\b[lv][\s-]*sits?\b|manna/i.test(rawTextNoNeg),
    humanFlag: /\bhuman[\s-]*flag\b/i.test(rawTextNoNeg),
    pistolSquat: /\bpistol\s+squats?\b/i.test(rawTextNoNeg),
  };

  const activeLabels = [];
  if (gainMuscle) activeLabels.push('Build Muscle / Hypertrophy');
  if (gainStrength) activeLabels.push('Increase Strength');
  if (recomp && !loseWeight && !gainMuscle) activeLabels.push('Body Recomposition');
  else if (loseWeight) activeLabels.push('Fat Loss / Conditioning');
  if (improveEndurance) activeLabels.push('Endurance & Work Capacity');
  if (generalHealth) activeLabels.push('General Health & Mobility');
  if (coreStrength) activeLabels.push('Core Strength & Trunk Stability');
  if (skillTargets.muscleUp) activeLabels.push('Skill: Muscle-Up');
  if (skillTargets.handstand) activeLabels.push('Skill: Handstand / HSPU');
  if (skillTargets.frontLever) activeLabels.push('Skill: Front Lever');
  if (skillTargets.planche) activeLabels.push('Skill: Planche');
  if (skillTargets.lsit) activeLabels.push('Skill: L-Sit / Compression');
  if (skillTargets.humanFlag) activeLabels.push('Skill: Human Flag');
  if (skillTargets.pistolSquat) activeLabels.push('Skill: Pistol Squat');

  return {
    fitnessGoals,
    weightGoals,
    gainMuscle,
    gainStrength,
    loseWeight,
    recomp,
    improveEndurance,
    generalHealth,
    coreStrength,
    skillTargets,
    activeLabels,
    isFatLossOrEndurance: loseWeight || improveEndurance,
  };
}

/**
 * Extracts structured training preferences (session duration, equipment constraints,
 * focus muscle priorities, and injury flags) from free-text onboarding responses.
 */
export function parseOnboardingPreferences(options = {}) {
  const equipmentRaw = options.equipment || options.available_equipment || '';
  const equipmentText = String(equipmentRaw).toLowerCase();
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
  const skillsText = String(options.currentSkills || options.current_skills || '').toLowerCase();
  const combinedSafetyText = [reqText, equipmentText, skillsText].filter(Boolean).join('. ');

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

  const equipmentConstraints = parseEquipmentCapabilities(equipmentRaw, reqText);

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
  const focusCore = /\b(?:core|abs?|abdominals?|six[\s-]?pack|midsection|trunk)\b/.test(reqText);

  return {
    sessionMinutes,
    equipmentConstraints,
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
    skillsText,
  };
}
