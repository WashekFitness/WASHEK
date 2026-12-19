import assert from 'node:assert/strict';
import {
  buildScientificBaselineWeekOne,
  build12WeekMicrocycles,
  buildWorkoutQualityAudit,
  classifyExercisePattern,
} from '../src/lib/periodizationEngine.js';
import { buildProgramPromptForAI } from '../src/lib/trainingTypes.js';
import { analyzeScheduleFatigue, computeSessionVolumeTarget, parseOnboardingPreferences, resolveWorkoutDays } from '../src/lib/workoutSchedule.js';

const scenarios = [
  {
    name: 'weight training',
    trainingType: 'weights',
    equipment: 'full gym',
    fitnessGoals: ['gain_muscle', 'get_stronger'],
    weightGoals: ['muscle_growth'],
  },
  {
    name: 'calisthenics',
    trainingType: 'calisthenics',
    equipment: 'pull-up bar, dip bars, rings, parallettes',
    fitnessGoals: ['gain_muscle', 'get_stronger'],
    weightGoals: [],
  },
  {
    name: 'weighted calisthenics',
    trainingType: 'weighted_calisthenics',
    equipment: 'pull-up bar, dip bars, weight vest, rings, parallettes, dumbbells',
    fitnessGoals: ['gain_muscle', 'get_stronger'],
    weightGoals: [],
  },
  {
    name: 'hybrid training',
    trainingType: 'hybrid',
    equipment: 'full gym, pull-up bar, dip bars, rings',
    fitnessGoals: ['gain_muscle', 'get_stronger'],
    weightGoals: ['muscle_growth'],
  },
];

let passed = 0;
function test(name, run) {
  run();
  passed += 1;
  console.log(`PASS ${name}`);
}

function stats(day) {
  const resistance = (day.exercises || []).filter((exercise) => {
    const meta = classifyExercisePattern(exercise);
    return meta.isHardResistance && !meta.isMobilityOrPrehabOrCore && !meta.isPureStretchOrCardio;
  });
  return {
    movementCount: resistance.length,
    hardSets: resistance.reduce((sum, exercise) => sum + (Number(exercise.sets) || 0), 0),
  };
}

function isRecovery(day) {
  return Boolean(day.fatigue_tier === 'low_cns' || /active\s+recovery|joint\s+care|mobility\s*&\s*(?:core|technique)/i.test(`${day.day_name || ''} ${day.workout_type || ''}`));
}

const baseOptions = {
  level: 'intermediate',
  fitnessLevel: 'intermediate',
  sessionMinutes: 30,
  workoutDays: 3,
};

const weekOnes = [];
for (const scenario of scenarios) {
  const options = { ...baseOptions, ...scenario };
  test(`30-minute ${scenario.name} session has real progressive-overload stimulus`, () => {
    const week1 = buildScientificBaselineWeekOne(options);
    assert.equal(week1.quality_audit?.passed, true, 'baseline quality gate must pass');
    const primaryDays = (week1.days || []).filter((day) => !day.is_rest_day && !isRecovery(day));
    assert.equal(primaryDays.length, 3, 'all three requested days should be primary sessions at this frequency');
    for (const day of primaryDays) {
      const result = stats(day);
      assert.ok(result.movementCount >= 3, `${day.day_name}: expected at least 3 progressive movements, got ${result.movementCount}`);
      assert.ok(result.hardSets >= 8, `${day.day_name}: expected at least 8 real working sets, got ${result.hardSets}`);
      assert.ok((day.exercises || []).length <= 4, `${day.day_name}: short session should remain focused, not be crammed`);
    }
    weekOnes.push({ options, week1 });
  });
}

test('30-minute AI prompt distinguishes resistance stimulus from core/prehab filler', () => {
  const prompt = buildProgramPromptForAI('weights', {
    ...baseOptions,
    trainingType: 'weights',
    equipment: 'full gym',
    fitnessGoals: ['gain_muscle', 'get_stronger'],
    weightGoals: ['muscle_growth'],
  });
  assert.match(prompt, /30–35 MINUTE STRENGTH \/ HYPERTROPHY STIMULUS CHECK/i);
  assert.match(prompt, /Do NOT count warm-ups, mobility, stretching, joint prehab/i);
  assert.match(prompt, /progressively overloaded through load, reps, range, leverage, or a harder variation/i);
});

test('30-minute workload scales correctly across 48 discipline / level / frequency profiles', () => {
  const types = ['calisthenics', 'weighted_calisthenics', 'weights', 'hybrid'];
  const levels = ['beginner', 'intermediate', 'advanced', 'elite'];
  const frequencies = [3, 5, 7];
  let scenariosTested = 0;

  for (const trainingType of types) {
    for (const level of levels) {
      for (const workoutDays of frequencies) {
        const options = {
          trainingType,
          level,
          fitnessLevel: level,
          sessionMinutes: 30,
          workoutDays,
          equipment: trainingType === 'weights'
            ? 'full gym'
            : trainingType === 'hybrid'
              ? 'full gym, pull-up bar, dip bars, rings'
              : 'pull-up bar, dip bars, rings, parallettes, weight vest, dumbbells',
          fitnessGoals: ['gain_muscle', 'get_stronger'],
          weightGoals: trainingType === 'weights' || trainingType === 'hybrid' ? ['muscle_growth'] : [],
        };
        const week1 = buildScientificBaselineWeekOne(options);
        assert.equal(week1.quality_audit?.passed, true, `${trainingType}/${level}/${workoutDays}d quality gate`);

        const preferences = parseOnboardingPreferences(options);
        const fatigue = analyzeScheduleFatigue(
          resolveWorkoutDays({ ...options, existingDays: week1.days }),
          preferences.sessionMinutes,
          { level, age: options.age, highFatigue: options.highFatigue }
        );
        const target = computeSessionVolumeTarget({
          sessionMinutes: preferences.sessionMinutes,
          level,
          age: options.age,
          scheduleFatigue: fatigue,
          highFatigue: options.highFatigue,
        });
        const minimumMovements = workoutDays >= 5 ? 1 : workoutDays === 4 ? 2 : Math.min(3, target.minExercises);
        const minimumSets = workoutDays >= 5 ? 3 : workoutDays === 4 ? 4 : Math.min(7, target.minSets);
        const primaryDays = (week1.days || []).filter((day) =>
          !day.is_rest_day && day.fatigue_tier !== 'low_cns' && !isRecovery(day)
        );

        for (const day of primaryDays) {
          const result = stats(day);
          assert.ok(result.movementCount >= minimumMovements, `${trainingType}/${level}/${workoutDays}d ${day.day_name}: ${result.movementCount} movements, minimum ${minimumMovements}`);
          assert.ok(result.hardSets >= minimumSets, `${trainingType}/${level}/${workoutDays}d ${day.day_name}: ${result.hardSets} sets, minimum ${minimumSets}`);
        }
        scenariosTested += 1;
      }
    }
  }

  assert.equal(scenariosTested, 48);
  console.log(`PASS 30-minute profile matrix ${scenariosTested}/48`);
});

test('bodyweight-only 30-minute strength plans use equipment-free progressive resistance at every level', () => {
  for (const level of ['beginner', 'intermediate', 'advanced', 'elite']) {
    const options = {
      trainingType: 'calisthenics',
      level,
      fitnessLevel: level,
      sessionMinutes: 30,
      workoutDays: 3,
      equipment: 'bodyweight only',
      fitnessGoals: ['gain_muscle', 'get_stronger'],
      weightGoals: [],
    };
    const week1 = buildScientificBaselineWeekOne(options);
    assert.equal(week1.quality_audit?.passed, true, `${level}: bodyweight-only quality gate`);
    const primaryDays = (week1.days || []).filter((day) => !day.is_rest_day && !isRecovery(day));
    assert.equal(primaryDays.length, 3, `${level}: retain all three sessions`);
    for (const day of primaryDays) {
      const result = stats(day);
      assert.ok(result.movementCount >= 3, `${level} ${day.day_name}: expected at least 3 real resistance movements`);
      assert.ok(result.hardSets >= (level === 'beginner' ? 7 : 8), `${level} ${day.day_name}: expected calibrated hard-set floor`);
      assert.ok((day.exercises || []).length <= 4, `${level} ${day.day_name}: do not cram excess exercises into 30 minutes`);
      assert.equal((day.exercises || []).some((exercise) => /(?:pull[\s-]?ups?|chin[\s-]?ups?|inverted.*rows?|ring\s+rows?|dead\s+hang|hanging\s+(?:knee|leg|toes)|dumbbell|barbell|cable|machine)/i.test(exercise.name)), false, `${level} ${day.day_name}: do not assume unlisted equipment`);
    }
  }
});

test('bodyweight-only 30-minute strength stimulus remains valid through the 12-week cycle', () => {
  const options = {
    trainingType: 'calisthenics',
    level: 'beginner',
    fitnessLevel: 'beginner',
    sessionMinutes: 30,
    workoutDays: 3,
    equipment: 'bodyweight only',
    fitnessGoals: ['gain_muscle', 'get_stronger'],
    weightGoals: [],
  };
  const week1 = buildScientificBaselineWeekOne(options);
  const weeks = build12WeekMicrocycles(week1, options);
  assert.equal(weeks.length, 12);
  for (const week of weeks) {
    assert.equal(week.quality_audit?.passed, true, `bodyweight-only week ${week.week_number}`);
    for (const day of (week.days || []).filter((item) => !item.is_rest_day && !isRecovery(item))) {
      const result = stats(day);
      if ([4, 8, 12].includes(Number(week.week_number))) {
        assert.ok(result.movementCount >= 2, `deload ${week.week_number}: retain at least two resistance movements`);
        assert.ok(result.hardSets >= 2, `deload ${week.week_number}: preserve a reduced useful stimulus`);
      } else {
        assert.ok(result.movementCount >= 3, `week ${week.week_number}: keep at least three resistance movements`);
        assert.ok(result.hardSets >= 7, `week ${week.week_number}: keep the beginner hard-set floor`);
      }
    }
  }
});

test('30-minute prompt aligns with high-frequency recovery-scaled stimulus floors', () => {
  const beginnerHighFrequency = buildProgramPromptForAI('calisthenics', {
    trainingType: 'calisthenics',
    level: 'beginner',
    sessionMinutes: 30,
    workoutDays: 5,
    equipment: 'pull-up bar, dip bars, rings',
    fitnessGoals: ['gain_muscle', 'get_stronger'],
    weightGoals: [],
  });
  assert.match(beginnerHighFrequency, /at least 1 distinct, purposeful progressive-resistance movements and at least 3 real working sets/i);

  const sevenDay = buildProgramPromptForAI('weights', {
    trainingType: 'weights',
    level: 'intermediate',
    sessionMinutes: 30,
    workoutDays: 7,
    equipment: 'full gym',
    fitnessGoals: ['gain_muscle', 'get_stronger'],
    weightGoals: [],
  });
  assert.match(sevenDay, /at least 1 distinct, purposeful progressive-resistance movements and at least 3 real working sets/i);
});

test('quality audit rejects a 30-minute strength day padded with core and prehab instead of resistance', () => {
  const { options, week1 } = weekOnes[0];
  const badDays = week1.days.map((day, index) => index === 0
    ? {
        ...day,
        exercises: [
          { name: 'Hollow Body Hold', sets: 3, reps: '30 seconds', rest_seconds: 45 },
          { name: 'Prone Y-T-W Scapular Raises', sets: 2, reps: '12-15', rest_seconds: 45 },
        ],
      }
    : day);
  const audit = buildWorkoutQualityAudit({ ...week1, days: badDays }, options);
  assert.equal(audit.passed, false, 'the under-stimulating workout must fail the quality gate');
  assert.ok(audit.errors.some((error) => /progressive resistance\/goal-skill movements/i.test(error)));
  assert.ok(audit.errors.some((error) => /hard working sets/i.test(error)));
});

test('12-week programs preserve 30-minute stimulus in all four disciplines and scale deloads', () => {
  for (const { options, week1 } of weekOnes) {
    const weeks = build12WeekMicrocycles(week1, options);
    assert.equal(weeks.length, 12, `${options.trainingType}: exactly 12 weeks`);
    for (const week of weeks) {
      assert.equal(week.quality_audit?.passed, true, `${options.trainingType} week ${week.week_number} quality gate`);
      const primaryDays = (week.days || []).filter((day) => !day.is_rest_day && day.fatigue_tier !== 'low_cns' && !isRecovery(day));
      for (const day of primaryDays) {
        const result = stats(day);
        if ([4, 8, 12].includes(Number(week.week_number))) {
          assert.ok(result.movementCount >= 2, `${options.trainingType} deload ${week.week_number}: preserve at least two real movements`);
          assert.ok(result.hardSets >= 3, `${options.trainingType} deload ${week.week_number}: preserve a reduced meaningful stimulus`);
        } else {
          assert.ok(result.movementCount >= 3, `${options.trainingType} week ${week.week_number}: preserve at least three real movements`);
          assert.ok(result.hardSets >= 8, `${options.trainingType} week ${week.week_number}: preserve calibrated work sets`);
        }
      }
    }
  }
});

console.log(`\nShort-session stimulus regression: ${passed} passed, 0 failed.`);
