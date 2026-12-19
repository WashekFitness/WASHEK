const SECONDS_PER_REP = 3.5;
const FALLBACK_REST_SECONDS = 60;
const FALLBACK_SET_WORK_SECONDS = 45;

/**
 * Calculates the working duration (in seconds) of a single set from its
 * generated reps/hold/minute prescription.
 */
function estimateSetWorkSeconds(exercise = {}) {
  const repsStr = String(exercise?.reps ?? '').trim().toLowerCase();
  const isExplicitTotal = /\btotal\b/i.test(repsStr);
  const isUnilateral =
    !isExplicitTotal &&
    /(?:\beach\s+(?:leg|side|arm|hand)\b|\bper\s+(?:leg|side|arm|hand)\b|\/\s*(?:leg|side|arm|hand)\b)/i.test(
      repsStr
    );
  const sideMultiplier = isUnilateral ? 2 : 1;

  // Direct timed minute blocks in reps (e.g. "15 min steady", "10-12 min")
  const minMatch = repsStr.match(
    /(\d+(?:\.\d+)?)\s*(?:[-–]\s*(\d+(?:\.\d+)?))?\s*min(?:s|utes?)?\b/i
  );
  if (minMatch) {
    const low = Number(minMatch[1]);
    const high = minMatch[2] ? Number(minMatch[2]) : low;
    const avgMinutes = (low + high) / 2;
    if (Number.isFinite(avgMinutes) && avgMinutes > 0) {
      return avgMinutes * 60 * sideMultiplier;
    }
  }

  // Fallback to explicit numeric duration_minutes field if present
  const explicitMinutes = Number(
    exercise?.duration_minutes ?? exercise?.durationMinutes ?? exercise?.minutes
  );
  if (Number.isFinite(explicitMinutes) && explicitMinutes > 0 && !repsStr.match(/\d/)) {
    return explicitMinutes * 60 * sideMultiplier;
  }

  // Timed holds in seconds (e.g. "30s", "20-35s", "25-30s each side", "45 sec")
  const secMatch = repsStr.match(
    /(\d+(?:\.\d+)?)\s*(?:[-–]\s*(\d+(?:\.\d+)?))?\s*s(?:ec(?:onds?)?)?\b/i
  );
  if (secMatch) {
    const low = Number(secMatch[1]);
    const high = secMatch[2] ? Number(secMatch[2]) : low;
    const avgSeconds = (low + high) / 2;
    if (Number.isFinite(avgSeconds) && avgSeconds > 0) {
      return avgSeconds * sideMultiplier;
    }
  }

  // AMRAP / max-effort prescriptions
  if (/\b(?:amrap|max\s*reps?|max\s*hold|to\s*failure)\b/i.test(repsStr)) {
    return FALLBACK_SET_WORK_SECONDS * sideMultiplier;
  }

  // Standard rep counts and ranges (e.g. "8-10", "12", "6-8 each leg", "12-16 total")
  const repMatch = repsStr.match(/(\d+(?:\.\d+)?)\s*(?:[-–]\s*(\d+(?:\.\d+)?))?/);
  if (repMatch) {
    const low = Number(repMatch[1]);
    const high = repMatch[2] ? Number(repMatch[2]) : low;
    const avgReps = (low + high) / 2;
    if (Number.isFinite(avgReps) && avgReps > 0) {
      return avgReps * SECONDS_PER_REP * sideMultiplier;
    }
  }

  return FALLBACK_SET_WORK_SECONDS * sideMultiplier;
}

/**
 * Estimates the displayed workout duration (in minutes) from the workout's
 * actual generated sets, reps/hold/minute prescriptions, unilateral sides,
 * and rest intervals between sets.
 * Warm-ups are intentionally excluded because they run separately in Live Workout.
 */
export function calculateWorkoutDisplayMinutes(exercises = []) {
  if (!Array.isArray(exercises) || exercises.length === 0) {
    return 0;
  }

  const totalSeconds = exercises.reduce((sum, exercise) => {
    const rawSets = Number(exercise?.sets);
    const sets = Number.isFinite(rawSets) && rawSets > 0 ? Math.round(rawSets) : 1;

    const rawRestVal = exercise?.rest_seconds;
    const hasExplicitRest =
      rawRestVal !== null && rawRestVal !== undefined && rawRestVal !== '';
    const parsedRest = Number(rawRestVal);
    const restSeconds = hasExplicitRest && Number.isFinite(parsedRest) && parsedRest >= 0
      ? parsedRest
      : FALLBACK_REST_SECONDS;

    const workSeconds = sets * estimateSetWorkSeconds(exercise);
    const totalRestSeconds = Math.max(0, sets - 1) * restSeconds;

    return sum + workSeconds + totalRestSeconds;
  }, 0);

  return Math.max(1, Math.round(totalSeconds / 60));
}

/**
 * Formats a workout duration in minutes as hours and minutes when >= 60 min,
 * or just minutes when under an hour.
 */
export function formatWorkoutDuration(minutes, { compact = false } = {}) {
  const rounded = Math.max(0, Math.round(Number(minutes) || 0));
  if (rounded < 60) {
    return compact ? `${rounded}m` : `${rounded} min`;
  }
  const hours = Math.floor(rounded / 60);
  const mins = rounded % 60;
  if (mins === 0) {
    return compact ? `${hours}h` : `${hours} hr`;
  }
  return compact ? `${hours}h ${mins}m` : `${hours} hr ${mins} min`;
}
