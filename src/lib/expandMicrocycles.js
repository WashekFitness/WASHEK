import { build12WeekMicrocycles } from './periodizationEngine.js';
import {
  hasLearnSkillsGoal,
  isCalisthenicsSkillExercise,
} from './programExclusions.js';
import {
  WEEKDAYS,
  applyWorkoutDayNames,
  resolveWorkoutDays,
} from './workoutSchedule.js';

/**
 * Safely normalizes workout-program microcycle data.
 *
 * The AI generator can return arrays, objects, JSON strings, null values,
 * or slightly different field shapes. This file converts all of those
 * possibilities into one predictable structure for the UI.
 */

function safeParse(value, fallback = null) {
  if (value === null || value === undefined) {
    return fallback;
  }

  if (typeof value !== "string") {
    return value;
  }

  const trimmed = value.trim();

  if (!trimmed) {
    return fallback;
  }

  try {
    return JSON.parse(trimmed);
  } catch {
    return fallback;
  }
}

function asArray(value) {
  const parsed = safeParse(value, []);

  if (Array.isArray(parsed)) {
    return parsed;
  }

  if (parsed && typeof parsed === "object") {
    // Sometimes APIs return { items: [...] }
    if (Array.isArray(parsed.items)) {
      return parsed.items;
    }

    if (Array.isArray(parsed.data)) {
      return parsed.data;
    }

    if (Array.isArray(parsed.microcycles)) {
      return parsed.microcycles;
    }

    // A single object can represent one item.
    return [parsed];
  }

  return [];
}

function asObject(value) {
  const parsed = safeParse(value, {});

  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    return parsed;
  }

  return {};
}

function safeNumber(value, fallback = 0) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  const parsed = Number(value);

  return Number.isFinite(parsed) ? parsed : fallback;
}

function safeString(value, fallback = "") {
  if (value === null || value === undefined) {
    return fallback;
  }

  if (typeof value === "string") {
    return value;
  }

  if (
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return String(value);
  }

  return fallback;
}

const WORKOUT_TYPE_ACRONYMS = new Set([
  'hiit',
  'liss',
  'cns',
  'ppl',
  'amrap',
  'emom',
  'rom',
  'rpe',
  'rir',
  'pr',
  'prs',
  'gpp',
  'spp',
  'vbt',
  'vo2',
  'hr',
]);

const WORKOUT_TYPE_LOWER_WORDS = new Set([
  'and',
  'or',
  'of',
  'for',
  'with',
  'to',
  'in',
  'on',
  'at',
  'vs',
]);

export function formatWorkoutTypeLabel(value, fallback = 'Training') {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return fallback;

  const normalizedSpaces = raw.replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
  const words = normalizedSpaces.split(' ');

  return words
    .map((word, wordIndex) => {
      const parts = word.split(/([/-])/);
      return parts
        .map((part, partIndex) => {
          if (part === '/' || part === '-') return part;
          const match = part.match(/^([^A-Za-zÀ-ÖØ-öø-ÿ0-9]*)(.*?)([^A-Za-zÀ-ÖØ-öø-ÿ0-9]*)$/);
          if (!match) return part;
          const [, prefix, core, suffix] = match;
          if (!core) return part;

          const lowerCore = core.toLowerCase();
          if (WORKOUT_TYPE_ACRONYMS.has(lowerCore)) {
            return `${prefix}${lowerCore.toUpperCase()}${suffix}`;
          }

          const isFirstToken = wordIndex === 0 && partIndex === 0;
          if (!isFirstToken && WORKOUT_TYPE_LOWER_WORDS.has(lowerCore)) {
            return `${prefix}${lowerCore}${suffix}`;
          }

          const isAllUpper = core === core.toUpperCase() && core !== core.toLowerCase();
          const formattedCore = isAllUpper
            ? core.charAt(0).toUpperCase() + core.slice(1).toLowerCase()
            : core.charAt(0).toUpperCase() + core.slice(1);
          return `${prefix}${formattedCore}${suffix}`;
        })
        .join('');
    })
    .join(' ');
}

function normalizeExercise(exercise, exerciseIndex = 0) {
  const source = asObject(exercise);

  return {
    id:
      source.id ??
      source.exercise_id ??
      `exercise-${exerciseIndex}`,

    name:
      safeString(
        source.name ??
          source.exercise_name ??
          source.title ??
          source.exercise,
        "Exercise"
      ),

    sets: safeNumber(
      source.sets ??
        source.set_count ??
        source.number_of_sets,
      0
    ),

    reps: safeString(
      source.reps ??
        source.rep_range ??
        source.repetitions,
      ""
    ),

    rest_seconds: safeNumber(
      source.rest_seconds ??
        source.rest ??
        source.rest_time,
      0
    ),

    notes: safeString(
      source.notes ??
        source.description ??
        source.instructions,
      ""
    ),

    activation_cue: safeString(
      source.activation_cue ??
        source.activation ??
        source.cue,
      ""
    ),

    tempo: safeString(source.tempo, ""),

    weight: safeString(
      source.weight ??
        source.load,
      ""
    ),

    rpe: safeString(source.rpe, ""),

    rir: safeString(source.rir, ""),

    ...(source.predicted_progress ? { predicted_progress: safeString(source.predicted_progress, "") } : {}),
    ...(source.predicted_metrics && typeof source.predicted_metrics === "object"
      ? { predicted_metrics: source.predicted_metrics }
      : {}),
    ...(source.recalibrated_by_kael !== undefined
      ? { recalibrated_by_kael: Boolean(source.recalibrated_by_kael) }
      : {}),
  };
}

function normalizeDay(day, dayIndex = 0) {
  const source = asObject(day);

  const exercises = asArray(
    source.exercises ??
      source.workout ??
      source.exercise_list
  ).map((exercise, index) =>
    normalizeExercise(exercise, index)
  );

  return {
    id:
      source.id ??
      `day-${dayIndex}`,

    day_index: dayIndex,

    day_name:
      safeString(
        source.day_name ??
          source.name ??
          source.day ??
          source.title,
        WEEKDAYS[dayIndex % WEEKDAYS.length]
      ),

    workout_type: formatWorkoutTypeLabel(
      safeString(
        source.workout_type ??
          source.type ??
          source.focus,
        "Training"
      )
    ),

    description:
      safeString(
        source.description ??
          source.overview ??
          source.notes,
        ""
      ),

    duration_minutes: safeNumber(
      source.duration_minutes ??
        source.duration ??
        source.estimated_duration,
      0
    ),

    is_rest_day: Boolean(
      source.is_rest_day ??
      source.isRest ??
      (exercises.length === 0 &&
        (String(source.workout_type || '').toLowerCase().includes('rest') ||
         String(source.day_name || '').toLowerCase().includes('rest')))
    ),

    recovery_focus: safeString(
      source.recovery_focus ??
        source.recovery ??
        source.focus,
      ""
    ),

    ...(source.recalibrated_by_kael !== undefined
      ? { recalibrated_by_kael: Boolean(source.recalibrated_by_kael) }
      : {}),
    ...(source.kael_recalibration_note
      ? { kael_recalibration_note: safeString(source.kael_recalibration_note, "") }
      : {}),

    exercises
  };
}

function normalizeMicrocycle(microcycle, index = 0) {
  const source = asObject(microcycle);

  const days = asArray(
    source.days ??
      source.workout_days ??
      source.sessions
  ).map((day, dayIndex) =>
    normalizeDay(day, dayIndex)
  );

  return {
    id:
      source.id ??
      `week-${index + 1}`,

    week_number:
      safeNumber(
        source.week_number ??
          source.week ??
          source.weekNumber,
        index + 1
      ),

    mesocycle_index: safeNumber(
      source.mesocycle_index ??
        source.mesocycleIndex,
      0
    ),

    week_type:
      safeString(
        source.week_type ??
          source.type ??
          source.phase,
        "Training"
      ),

    focus:
      safeString(
        source.focus ??
          source.overview ??
          source.description,
        ""
      ),

    days
  };
}

/**
 * Returns a normalized array of microcycles.
 *
 * Supports:
 *   expandMicrocycles(program)
 *   expandMicrocycles(program.microcycles)
 */
export function expandMicrocycles(input) {
  try {
    let raw = input;

    if (
      input &&
      typeof input === "object" &&
      !Array.isArray(input) &&
      (
        "microcycles" in input ||
        "weeks" in input ||
        "workout_weeks" in input
      )
    ) {
      raw =
        input.microcycles ??
        input.weeks ??
        input.workout_weeks;
    }

    return asArray(raw).map((microcycle, index) =>
      normalizeMicrocycle(microcycle, index)
    );
  } catch (error) {
    console.error(
      "expandMicrocycles failed:",
      error
    );

    return [];
  }
}

export function normalizeWorkoutProgram(program) {
  try {
    const source = asObject(program);

    let microcycles = expandMicrocycles(
      source.microcycles
    );

    const macrocycle = asObject(
      source.macrocycle
    );

    const workoutDays = resolveWorkoutDays({
      workoutDays: source.training_days ?? macrocycle.training_days,
      existingDays: microcycles?.[0]?.days,
      goalDescription: source.goal || '',
    });

    // If fewer than 12 weeks are provided, generate the full 12-week macrocycle
    if (microcycles.length > 0 && microcycles.length < 12) {
      try {
        const baseWeek =
          microcycles.find(m => Number(m.week_number) === 1) ||
          microcycles[0];

        if (baseWeek) {
          const baseWeekHasSkills = (baseWeek.days || []).some((d) =>
            (d.exercises || []).some((e) => isCalisthenicsSkillExercise(e?.name))
          );
          const inferredWantsSkills =
            source.fitness_goals != null
              ? hasLearnSkillsGoal({
                  trainingType: source.training_type || 'calisthenics',
                  fitnessGoals: source.fitness_goals,
                  goalDescription: source.goal || '',
                })
              : baseWeekHasSkills ||
                hasLearnSkillsGoal({
                  trainingType: source.training_type || 'calisthenics',
                  goalDescription: source.goal || '',
                });

          const full12 = build12WeekMicrocycles(baseWeek, {
            trainingType: source.training_type || 'calisthenics',
            fitnessGoals: source.fitness_goals,
            goalDescription: source.goal || '',
            wantsSkills: inferredWantsSkills,
            workoutDays,
          });

          microcycles = full12.map(w => {
            const existing = microcycles.find(
              e => Number(e.week_number) === Number(w.week_number)
            );
            if (!existing) return w;
            return {
              ...existing,
              predicted_focus: existing.predicted_focus || w.predicted_focus,
              target_rir: existing.target_rir || w.target_rir,
              volume_delta: existing.volume_delta || w.volume_delta,
              days: (existing.days || []).map((day, dIdx) => {
                const wDay = w.days?.[dIdx];
                return {
                  ...day,
                  recalibrated_by_kael: day.recalibrated_by_kael ?? wDay?.recalibrated_by_kael,
                  exercises: (day.exercises || []).map((ex, exIdx) => {
                    const wEx = wDay?.exercises?.[exIdx];
                    return {
                      ...ex,
                      predicted_progress: ex.predicted_progress || wEx?.predicted_progress,
                      predicted_metrics: ex.predicted_metrics || wEx?.predicted_metrics,
                    };
                  }),
                };
              }),
            };
          });
        }
      } catch (e) {
        console.warn('Auto-expansion to 12 weeks failed:', e);
      }
    }

    // Ensure every microcycle uses exact workout weekday names (e.g. "Monday - Upper Push") instead of "Day 1"
    microcycles = microcycles.map((m) => applyWorkoutDayNames(m, workoutDays));

    const mesocycles = asArray(
      source.mesocycles
    );

    const normalizedMacrocycle =
      workoutDays.length > 0 && !Array.isArray(macrocycle.training_days)
        ? { ...macrocycle, training_days: workoutDays }
        : macrocycle;

    return {
      ...source,

      training_days: workoutDays,

      program_name:
        safeString(
          source.program_name ??
            source.name ??
            source.title,
          "My Workout Program"
        ),

      duration_weeks: Math.max(
        12,
        safeNumber(
          source.duration_weeks ??
            source.duration ??
            microcycles.length,
          12
        )
      ),

      current_week: safeNumber(
        source.current_week,
        1
      ),

      status:
        safeString(
          source.status,
          "active"
        ),

      training_type:
        safeString(
          source.training_type,
          ""
        ),

      fitness_level:
        safeString(
          source.fitness_level,
          ""
        ),

      goal:
        safeString(
          source.goal,
          ""
        ),

      macrocycle: normalizedMacrocycle,

      mesocycles,

      microcycles
    };
  } catch (error) {
    console.error(
      "normalizeWorkoutProgram failed:",
      error
    );

    return {
      program_name: "My Workout Program",
      duration_weeks: 1,
      current_week: 1,
      status: "active",
      training_type: "",
      fitness_level: "",
      goal: "",
      macrocycle: {},
      mesocycles: [],
      microcycles: []
    };
  }
}

export default expandMicrocycles;
