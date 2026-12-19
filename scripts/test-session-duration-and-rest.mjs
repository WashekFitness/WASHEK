import assert from 'node:assert/strict';
import {
  buildScientificBaselineWeekOne,
  build12WeekMicrocycles,
  fitMicrocycleToSessionDuration,
  buildWorkoutQualityAudit,
} from '../src/lib/periodizationEngine.js';
import { buildProgramPromptForAI } from '../src/lib/trainingTypes.js';
import { computeSessionVolumeTarget, estimateDayDurationMinutes } from '../src/lib/workoutSchedule.js';

const results = { passed: 0, failed: 0, failures: [] };
function test(name, fn) {
  try {
    fn();
    results.passed += 1;
    console.log(`PASS ${name}`);
  } catch (error) {
    results.failed += 1;
    results.failures.push({ name, error: error?.stack || String(error) });
    console.error(`FAIL ${name}: ${error?.message || error}`);
  }
}

function equipmentFor(trainingType) {
  if (trainingType === 'weights' || trainingType === 'hybrid') return 'full gym, pull-up bar, dip bars, rings, bands';
  if (trainingType === 'weighted_calisthenics') return 'pull-up bar, dip bars, weight vest, rings, parallettes, dumbbells';
  return 'pull-up bar, dip bars, rings, parallettes, resistance bands';
}

function goalsFor(trainingType) {
  if (trainingType === 'weights') return { fitnessGoals: ['gain_muscle', 'get_stronger'], weightGoals: ['muscle_growth'] };
  if (trainingType === 'hybrid') return { fitnessGoals: ['gain_muscle', 'get_stronger', 'improve_endurance'], weightGoals: ['muscle_growth'] };
  return { fitnessGoals: ['gain_muscle', 'get_stronger', 'learn_skills'], weightGoals: [] };
}

function optionsFor(trainingType, level, days, sessionMinutes) {
  return {
    trainingType,
    level,
    fitnessLevel: level,
    equipment: equipmentFor(trainingType),
    workoutDays: days,
    sessionMinutes,
    ...goalsFor(trainingType),
  };
}

function activeDays(week) {
  return (week?.days || []).filter((day) => !day?.is_rest_day && Array.isArray(day?.exercises) && day.exercises.length > 0);
}

function assertWeekSafety(weeks) {
  assert.equal(weeks.length, 12, 'program must have exactly 12 weeks');
  for (const [index, week] of weeks.entries()) {
    assert.equal(week.quality_audit?.passed, true, `week ${index + 1} quality audit must pass`);
    for (const [muscle, value] of Object.entries(week.quality_audit?.weekly_effective_sets_by_muscle || {})) {
      assert.ok(value <= 20.0001, `week ${index + 1} exceeds 20 effective sets for ${muscle}: ${value}`);
    }
    for (const day of week.days || []) {
      for (const exercise of day.exercises || []) {
        const rest = Number(exercise.rest_seconds) || 0;
        assert.ok(rest <= 480, `${exercise.name} exceeds the 8-minute maximum`);
        if ([4, 8, 12].includes(index + 1)) {
          assert.ok(rest <= 180, `deload ${index + 1} has excessive rest on ${exercise.name}`);
        }
      }
    }
  }
}

// Duration tiers add capacity gradually; they do not turn the weekly muscle cap into a target.
test('long-session daily hard-set capacity scales gradually and never exceeds its 20-set ceiling', () => {
  const ordinary = [105, 135, 165].map((minutes) => computeSessionVolumeTarget({ sessionMinutes: minutes, level: 'intermediate' }));
  assert.deepEqual(ordinary.map((item) => item.maxHardResistanceSets), [18, 19, 20]);
  assert.deepEqual(ordinary.map((item) => item.maxExercises), [9, 10, 11]);
  for (const item of ordinary) assert.ok(item.maxHardResistanceSets <= 20);

  const highFrequency = [105, 135, 165].map((minutes) => computeSessionVolumeTarget({
    sessionMinutes: minutes,
    level: 'intermediate',
    scheduleFatigue: { isHighFrequency: true, isEveryDay: false },
  }));
  assert.deepEqual(highFrequency.map((item) => item.maxHardResistanceSets), [17, 18, 19]);
  const everyDay = [105, 135, 165].map((minutes) => computeSessionVolumeTarget({
    sessionMinutes: minutes,
    level: 'intermediate',
    scheduleFatigue: { isHighFrequency: true, isEveryDay: true },
  }));
  assert.deepEqual(everyDay.map((item) => item.maxHardResistanceSets), [16, 17, 18]);
});

// Representative 20-minute to 3-hour plan: short sessions are efficient, while longer windows use recovery and distinct accessories rather than filler sets.
test('selected duration is used efficiently across express, standard, extended, and marathon sessions', () => {
  const durations = [20, 30, 45, 60, 90, 120, 150, 180];
  const minimumUtilization = new Map([
    [20, 0.68], [30, 0.80], [45, 0.75], [60, 0.82],
    [90, 0.80], [120, 0.78], [150, 0.80], [180, 0.80],
  ]);

  for (const minutes of durations) {
    const options = optionsFor('weights', 'intermediate', 3, minutes);
    const week1 = buildScientificBaselineWeekOne(options);
    const weeks = build12WeekMicrocycles(week1, options);
    assertWeekSafety(weeks);
    const sessions = activeDays(week1);
    assert.equal(sessions.length, 3, `${minutes}-minute program must keep three active days`);
    for (const day of sessions) {
      const estimated = estimateDayDurationMinutes(day);
      assert.ok(estimated <= minutes + 3, `${minutes}-minute ${day.day_name} exceeds its selected duration: ${estimated}`);
      assert.ok(estimated >= minutes * minimumUtilization.get(minutes), `${minutes}-minute ${day.day_name} uses only ${estimated} minutes`);
    }
  }
});

// Longer duration tiers are tested across all disciplines, ability levels, and frequencies.
test('long-session combinations pass goal, safety, deload, rest, and weekly-volume checks', () => {
  const disciplines = ['calisthenics', 'weighted_calisthenics', 'weights', 'hybrid'];
  const levels = ['beginner', 'intermediate', 'advanced', 'elite'];
  const dayCounts = [3, 5, 7];
  const durations = [105, 135, 165];
  let profiles = 0;

  for (const trainingType of disciplines) {
    for (const level of levels) {
      for (const days of dayCounts) {
        for (const minutes of durations) {
          const options = optionsFor(trainingType, level, days, minutes);
          const week1 = buildScientificBaselineWeekOne(options);
          assert.equal(week1.quality_audit?.passed, true, `${trainingType}/${level}/${days}d/${minutes}m week 1 quality audit must pass`);
          assert.equal(activeDays(week1).length, days, `${trainingType}/${level}/${days}d/${minutes}m must honor training frequency`);
          for (const day of activeDays(week1)) {
            const estimated = estimateDayDurationMinutes(day);
            assert.ok(estimated <= minutes + 3, `${trainingType}/${level}/${days}d/${minutes}m ${day.day_name} overran: ${estimated}`);
            for (const exercise of day.exercises || []) assert.ok(Number(exercise.rest_seconds) <= 480);
          }
          for (const value of Object.values(week1.quality_audit?.weekly_effective_sets_by_muscle || {})) {
            assert.ok(value <= 20.0001, `${trainingType}/${level}/${days}d/${minutes}m exceeds a weekly muscle cap`);
          }
          // Verify the entire 12-week program on a representative intermediate
          // three-day plan for each discipline and each long-session tier.
          if (level === 'intermediate' && days === 3) {
            const weeks = build12WeekMicrocycles(week1, options);
            assertWeekSafety(weeks);
          }
          profiles += 1;
        }
      }
    }
  }
  assert.equal(profiles, 144);
  console.log(`PASS long-session matrix ${profiles}/144 discipline / ability / frequency / duration profiles`);
});


// Later AI-generated weeks can bypass the baseline-week builder. The shared
// final fitter must expand sparse 2–3-exercise AI days using the same safe,
// goal/equipment-aware calibrator instead of leaving a 150-minute request at
// a 20–30-minute session.
test('final AI-week duration fitter expands sparse long sessions safely', () => {
  const minimumUtilization = new Map([[120, 0.70], [150, 0.80], [180, 0.75]]);
  for (const minutes of [120, 150, 180]) {
    const options = optionsFor('weights', 'intermediate', 3, minutes);
    const sparseWeek = {
      week_number: 2,
      week_type: 'training',
      days: ['Monday', 'Wednesday', 'Friday'].map((weekday, index) => ({
        day_name: weekday,
        workout_type: ['Push', 'Pull', 'Legs'][index],
        is_rest_day: false,
        exercises: [
          {
            name: ['Barbell Bench Press', 'Barbell Row', 'Barbell Back Squat'][index],
            sets: 3, reps: '6-8', rest_seconds: 90,
          },
          {
            name: ['Overhead Press', 'Lat Pulldown', 'Romanian Deadlift'][index],
            sets: 3, reps: '8-10', rest_seconds: 90,
          },
        ],
      })),
    };

    const fitted = fitMicrocycleToSessionDuration(sparseWeek, options);
    const audit = buildWorkoutQualityAudit(fitted, options);
    assert.equal(audit.passed, true, `${minutes}-minute expanded AI week must pass quality audit: ${audit.errors.join(' ')}`);
    for (const day of activeDays(fitted)) {
      const estimated = estimateDayDurationMinutes(day);
      assert.ok(day.exercises.length >= 6, `${minutes}-minute ${day.day_name} was not expanded beyond its sparse AI input`);
      assert.ok(estimated >= minutes * minimumUtilization.get(minutes), `${minutes}-minute ${day.day_name} underuses the window: ${estimated} minutes`);
      assert.ok(estimated <= minutes + 3, `${minutes}-minute ${day.day_name} exceeds the requested window: ${estimated} minutes`);
    }
    for (const value of Object.values(audit.weekly_effective_sets_by_muscle || {})) {
      assert.ok(value <= 20.0001, `${minutes}-minute expanded AI week exceeds weekly cap: ${value}`);
    }
  }
});

// Rest should be based on exercise demand and the available window, not on the assumption that every exercise deserves 8 minutes.
test('rest intervals scale with available time while accessory rests remain short', () => {
  const short20 = buildScientificBaselineWeekOne(optionsFor('weights', 'intermediate', 3, 20));
  const short30 = buildScientificBaselineWeekOne(optionsFor('weights', 'intermediate', 3, 30));
  const medium45 = buildScientificBaselineWeekOne(optionsFor('weights', 'intermediate', 3, 45));
  const long120 = buildScientificBaselineWeekOne(optionsFor('weights', 'intermediate', 3, 120));
  const long180 = buildScientificBaselineWeekOne(optionsFor('weights', 'intermediate', 3, 180));

  const firstExercise = (week) => activeDays(week)[0].exercises[0];
  assert.ok(Number(firstExercise(short20).rest_seconds) <= 75);
  assert.ok(Number(firstExercise(short30).rest_seconds) <= 90);
  assert.ok(Number(firstExercise(medium45).rest_seconds) >= 120);
  assert.ok(Number(firstExercise(long120).rest_seconds) >= 240);
  assert.ok(Number(firstExercise(long180).rest_seconds) >= 300);
  assert.ok(Number(firstExercise(long180).rest_seconds) < 480, '8 minutes must not be the default');

  const accessoryPattern = /lateral\s*raises?|front\s*raises?|rear\s*delt|biceps?\s*curl|hammer\s*curl|triceps|calf\s*raises?|leg\s*curl|leg\s*extension|chest\s*fly|pec\s*deck|face\s*pull/i;
  for (const week of [long120, long180]) {
    for (const day of activeDays(week)) {
      for (const exercise of day.exercises || []) {
        if (accessoryPattern.test(String(exercise.name || ''))) {
          assert.ok(Number(exercise.rest_seconds) <= 120, `${exercise.name} should not receive primary-lift rest`);
        }
        assert.ok(Number(exercise.rest_seconds) <= 480);
      }
    }
  }
});

test('AI prompt treats 8 minutes as an absolute ceiling and prioritizes useful time, not filler', () => {
  const prompt = buildProgramPromptForAI('weights', optionsFor('weights', 'intermediate', 3, 180));
  assert.match(prompt, /85–95%/);
  assert.match(prompt, /8-minute value is an absolute ceiling/i);
  assert.match(prompt, /focused 1–2-set doses/i);
  assert.match(prompt, /finish early instead of padding/i);
  assert.match(prompt, /20 effective weekly sets/i);
});

console.log('\nSession duration & rest regression results');
console.log(JSON.stringify({ ...results, total: results.passed + results.failed }, null, 2));
if (results.failed > 0) process.exitCode = 1;
