import assert from 'node:assert/strict';
import {
  buildScientificBaselineWeekOne,
  build12WeekMicrocycles,
  evaluateLiveWorkoutPerformance,
  classifyExercisePattern,
} from '../src/lib/periodizationEngine.js';
import { parseOnboardingPreferences } from '../src/lib/workoutSchedule.js';
import { isExerciseUnsafeForAthlete, detectUserExclusions } from '../src/lib/programExclusions.js';
import { parseAthleteSkillAndStrengthCalibration, selectCalibratedSkillExercise } from '../src/lib/athleteCalibration.js';

const summary = { passed: 0, failed: 0, failures: [] };
function test(name, fn) {
  try {
    fn();
    summary.passed += 1;
    console.log(`PASS ${name}`);
  } catch (error) {
    summary.failed += 1;
    summary.failures.push({ name, error: error?.stack || String(error) });
    console.error(`FAIL ${name}: ${error?.message || error}`);
  }
}
function generate(options) {
  const week1 = buildScientificBaselineWeekOne(options);
  const weeks = build12WeekMicrocycles(week1, options);
  assert.equal(weeks.length, 12, 'program must contain exactly 12 weeks');
  for (const [index, week] of weeks.entries()) {
    assert.equal(week.quality_audit?.passed, true, `week ${index + 1} must pass quality audit`);
    assert.equal(Number(week.week_number), index + 1, `week ${index + 1} must have correct week number`);
    const activeDays = (week.days || []).filter((day) => !day.is_rest_day && (day.exercises || []).length > 0).length;
    assert.equal(activeDays, Number(options.workoutDays || options.workout_days || 3), `week ${index + 1} must honor requested days`);
    for (const value of Object.values(week.quality_audit.weekly_effective_sets_by_muscle || {})) {
      assert.ok(value <= 20.0001, `week ${index + 1} exceeds the 20 effective-set ceiling`);
    }
    for (const day of week.days || []) {
      for (const exercise of day.exercises || []) {
        assert.ok(Number(exercise.rest_seconds) <= 480, `${exercise.name} exceeds 8-minute rest cap`);
      }
    }
    if ([4, 8, 12].includes(index + 1)) {
      assert.match(String(week.week_type), /deload/i, `week ${index + 1} must be a deload`);
    }
  }
  return { week1, weeks };
}

// Broad deterministic matrix across every app discipline, fitness level,
// requested training frequency, and several session-duration constraints.
const types = ['calisthenics', 'weighted_calisthenics', 'weights', 'hybrid'];
const levels = ['beginner', 'intermediate', 'advanced', 'elite'];
const minutes = [20, 30, 45, 60, 90];
const dayCounts = [1, 2, 3, 4, 5, 6, 7];
const profiles = [
  { fitnessGoals: ['gain_muscle'], weightGoals: [] },
  { fitnessGoals: [], weightGoals: ['improve_endurance'] },
  { fitnessGoals: ['learn_skills'], weightGoals: [] },
  { fitnessGoals: ['get_stronger'], weightGoals: [] },
  { fitnessGoals: ['general_health', 'gain_muscle'], weightGoals: ['lose_weight'] },
  { fitnessGoals: ['body_recomp'], weightGoals: [] },
];
let matrixCount = 0;
for (const trainingType of types) {
  for (let levelIndex = 0; levelIndex < levels.length; levelIndex += 1) {
    for (let minuteIndex = 0; minuteIndex < minutes.length; minuteIndex += 1) {
      for (let dayIndex = 0; dayIndex < dayCounts.length; dayIndex += 1) {
        let profile = profiles[(levelIndex * 5 + minuteIndex * 3 + dayIndex) % profiles.length];
        if (trainingType === 'weights' && profile.fitnessGoals.includes('learn_skills')) profile = profiles[3];
        const equipment = trainingType === 'weights' || trainingType === 'hybrid'
          ? 'full gym'
          : trainingType === 'weighted_calisthenics'
            ? 'pull-up bar, dip bars, weight vest, rings, parallettes, dumbbells'
            : 'bodyweight only';
        try {
          generate({
            trainingType,
            level: levels[levelIndex],
            fitnessLevel: levels[levelIndex],
            sessionMinutes: minutes[minuteIndex],
            workoutDays: dayCounts[dayIndex],
            equipment,
            ...profile,
          });
          matrixCount += 1;
        } catch (error) {
          summary.failed += 1;
          summary.failures.push({ name: `profile matrix ${trainingType}/${levels[levelIndex]}/${minutes[minuteIndex]}m/${dayCounts[dayIndex]}d`, error: error?.qualityReport?.errors || error.message });
        }
      }
    }
  }
}
summary.passed += matrixCount;
console.log(`PASS profile matrix ${matrixCount}/560`);

// Very short and constrained skill-development sessions.
let shortSkillCount = 0;
for (const sessionMinutes of [20, 25, 30, 35, 45, 60, 75, 90, 120, 150, 180]) {
  for (let workoutDays = 1; workoutDays <= 7; workoutDays += 1) {
    try {
      generate({ trainingType: 'calisthenics', level: 'beginner', fitnessLevel: 'beginner', sessionMinutes, workoutDays, equipment: 'bodyweight only', fitnessGoals: ['learn_skills'] });
      shortSkillCount += 1;
    } catch (error) {
      summary.failed += 1;
      summary.failures.push({ name: `short skill ${sessionMinutes}m/${workoutDays}d`, error: error?.qualityReport?.errors || error.message });
    }
  }
}
summary.passed += shortSkillCount;
console.log(`PASS short-session skill matrix ${shortSkillCount}/77`);

// Goal-specific progression must not mistake prerequisites for target skill practice.
test('front-lever prerequisite does not auto-advance target skill', () => {
  const { week1 } = generate({ trainingType: 'calisthenics', level: 'beginner', sessionMinutes: 60, workoutDays: 3, equipment: 'pull-up bar, rings', fitnessGoals: ['front_lever'] });
  const exercise = week1.days.flatMap((day) => day.exercises || []).find((item) => /front lever prerequisite/i.test(item.name));
  assert.ok(exercise);
  assert.equal(exercise.goal_skill_prerequisite, true);
  assert.equal(exercise.goal_skill_next_exercise, null);
  assert.equal(exercise.goal_skill_next_progression, null);
  assert.equal(week1.goal_coverage.specific_skills.find((item) => item.goal === 'front lever').status, 'prerequisites_only');
});

test('calibrated front-lever target has a target-specific next stage', () => {
  const { week1 } = generate({ trainingType: 'calisthenics', level: 'intermediate', sessionMinutes: 60, workoutDays: 3, equipment: 'pull-up bar, rings', currentSkills: '8 strict pull-ups', fitnessGoals: ['front_lever'] });
  const exercise = week1.days.flatMap((day) => day.exercises || []).find((item) => /tuck front lever holds/i.test(item.name));
  assert.ok(exercise);
  assert.equal(exercise.goal_skill_prerequisite, false);
  assert.ok(exercise.goal_skill_next_exercise?.name);
  assert.match(exercise.goal_skill_advancement_rule, /two separate sessions/i);
});

test('previously demonstrated tuck front lever starts at advanced tuck', () => {
  const { week1 } = generate({ trainingType: 'calisthenics', level: 'advanced', sessionMinutes: 60, workoutDays: 3, equipment: 'pull-up bar, rings', currentSkills: 'tuck front lever hold 10 seconds', fitnessGoals: ['front_lever'] });
  const exercise = week1.days.flatMap((day) => day.exercises || []).find((item) => /advanced tuck front lever/i.test(item.name));
  assert.ok(exercise, 'should not regress a reported mastered tuck front lever');
  assert.equal(exercise.goal_skill_current_stage, 1);
});

test('two separately verified easy top-range exposures advance a live skill stage', () => {
  const { week1 } = generate({ trainingType: 'calisthenics', level: 'intermediate', sessionMinutes: 60, workoutDays: 3, equipment: 'pull-up bar, rings', currentSkills: '8 strict pull-ups', fitnessGoals: ['front_lever'] });
  const exercise = week1.days.flatMap((day) => day.exercises || []).find((item) => /tuck front lever holds/i.test(item.name));
  assert.ok(exercise?.goal_skill_next_exercise?.name);
  const reps = String(exercise.reps || '8-10');
  const max = Number(reps.match(/(\d+)(?!.*\d)/)?.[1] || 10);
  const completed = [{ name: exercise.name, sets_completed: exercise.sets, reps_achieved: Array(exercise.sets).fill(String(max)).join(', '), effort: 'easy' }];
  const prior = [{ name: exercise.name, sets_planned: exercise.sets, sets_completed: exercise.sets, reps_planned: reps, reps_achieved: Array(exercise.sets).fill(String(max)).join(', '), effort: 'easy', qualifies_for_progression: true, completed_at: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString() }];
  const first = evaluateLiveWorkoutPerformance({ plannedExercises: [exercise], completedExercises: completed, priorExercisePerformance: [] });
  assert.equal(first.pendingConfirmationCount, 1);
  assert.equal(first.adjustedExercises[0].name, exercise.name);
  const second = evaluateLiveWorkoutPerformance({ plannedExercises: [exercise], completedExercises: completed, priorExercisePerformance: prior });
  assert.equal(second.direction, 'harder');
  assert.equal(second.adjustedExercises[0].name, exercise.goal_skill_next_exercise.name);
});

// Aerobic goal coverage must require prescribed time on separate days, not a
// carry, an incidental movement, or a brief mobility/cooldown label.
test('endurance goal receives two measurable weekly aerobic exposures when schedule allows', () => {
  const { week1 } = generate({ trainingType: 'weights', level: 'intermediate', sessionMinutes: 45, workoutDays: 4, equipment: 'full gym', weightGoals: ['improve_endurance'] });
  const aerobicDays = week1.days.filter((day) => (day.exercises || []).some((exercise) => {
    const duration = Number(exercise.duration_minutes) || Number(String(exercise.reps || '').match(/(\d+)\s*(?:-|–)\s*(\d+)\s*min/i)?.[2] || String(exercise.reps || '').match(/(\d+)\s*min/i)?.[1] || 0);
    return duration >= 10 && /zone 2|conditioning|walk|bike|treadmill|rower|elliptical|stair climber|swimming|jump rope|shadow boxing|marching|running|cycling/i.test(exercise.name);
  }));
  assert.ok(aerobicDays.length >= 2, `expected 2 distinct aerobic days, got ${aerobicDays.length}`);
  assert.equal(week1.goal_coverage.goals.find((goal) => goal.goal === 'improve_endurance').status, 'covered');
});

test('brief cooldown and farmer carry cannot satisfy aerobic endurance dose', () => {
  const { week1 } = generate({ trainingType: 'weights', level: 'intermediate', sessionMinutes: 45, workoutDays: 4, equipment: 'full gym', weightGoals: ['improve_endurance'] });
  const cooldownOnly = { days: [{ day_name: 'Day 1', exercises: [{ name: 'Shadow Boxing / Marching in Place / Mobility Cooldown', sets: 1, reps: '5 min cooldown', rest_seconds: 30 }] }] };
  const carryOnly = { days: [{ day_name: 'Day 1', exercises: [{ name: 'Kettlebell Farmer Carry', sets: 3, reps: '30m', rest_seconds: 60 }] }] };
  assert.equal(cooldownOnly.days[0].exercises.some((exercise) => /zone\s*2|conditioning|walk|bike|shadow|march/i.test(exercise.name) && Number(exercise.duration_minutes || 0) >= 10), false);
  assert.equal(carryOnly.days[0].exercises.some((exercise) => /zone\s*2|conditioning|walk|bike|shadow|march/i.test(exercise.name) && Number(exercise.duration_minutes || 0) >= 10), false);
  assert.ok(week1.days.filter((day) => (day.exercises || []).some((exercise) => /(?:10|1[1-9]|20)\s*(?:-|–)\s*(?:1[0-9]|20)\s*min|\b(?:10|1[1-9]|20)\s*min/i.test(String(exercise.reps || '')))).length >= 2);
});

test('minute-based isometric holds remain resistance work, not cardio', () => {
  const wallSit = classifyExercisePattern({ name: 'Wall Sit Hold', sets: 2, reps: '1-2 min hold' });
  assert.equal(wallSit.isCardioOrZone2, false);
  assert.equal(wallSit.isHardResistance, true);
  assert.ok(wallSit.muscles.includes('quads'));
});

test('grip conditioning and farmer carries are not misclassified as aerobic work', () => {
  const grip = classifyExercisePattern({ name: 'Grip Conditioning Circuit', sets: 2, reps: '10 min' });
  const carry = classifyExercisePattern({ name: 'Kettlebell Farmer Carry', sets: 2, reps: '10 min' });
  assert.equal(grip.isCardioOrZone2, false);
  assert.equal(carry.isCardioOrZone2, false);
  assert.equal(carry.isHardResistance, true);
});

test('named Zone-2 treadmill walking is correctly classified as aerobic work', () => {
  const aerobic = classifyExercisePattern({ name: 'Zone 2 Incline Treadmill Walk', sets: 1, reps: '15-20 min steady' });
  assert.equal(aerobic.isCardioOrZone2, true);
  assert.equal(aerobic.isHardResistance, false);
});

// All 12 weeks are checked against user-reported injury / pain flags.
const injuryCases = [
  { label: 'wrist', text: 'I have wrist pain/injury', pattern: /floor push|standard push|diamond push|pike|handstand|wall.?walk|planche|ring support|parallel.?bar support/i },
  { label: 'shoulder', text: 'I have shoulder pain/injury', pattern: /dips?|overhead press|shoulder press|pike|handstand|wall.?walk|planche|ring support|parallel.?bar support|bench press|lateral raise/i },
  { label: 'lower back', text: 'I have lower back pain/injury', pattern: /deadlift|\brdl\b|good morning|bent.?over row|barbell row|back squat|superman|arch body/i },
  { label: 'knee', text: 'I have knee pain/injury', pattern: /squat|lunge|leg extension|leg press|jump|plyo|step.?up/i },
];
for (const injury of injuryCases) {
  test(`all program weeks respect ${injury.label} restrictions`, () => {
    const options = { trainingType: 'calisthenics', level: 'intermediate', sessionMinutes: 60, workoutDays: 3, equipment: 'pull-up bar, dip bars, rings', fitnessGoals: ['general_health'], requirements: injury.text };
    const { weeks } = generate(options);
    const prefs = parseOnboardingPreferences(options);
    const exclusions = detectUserExclusions(options.requirements);
    for (const [index, week] of weeks.entries()) {
      const unsafe = week.days.flatMap((day) => day.exercises || []).filter((exercise) => isExerciseUnsafeForAthlete(exercise.name, exclusions, { ...prefs, trainingType: options.trainingType }));
      assert.deepEqual(unsafe.map((exercise) => exercise.name), [], `week ${index + 1} contains restricted exercises`);
    }
  });
}

test('weights discipline rejects unknown equipment rather than assuming a gym', () => {
  assert.throws(() => buildScientificBaselineWeekOne({ trainingType: 'weights', level: 'beginner', sessionMinutes: 45, workoutDays: 3, fitnessGoals: ['gain_muscle'] }));
});

test('specific front-lever goal rejects missing pull-up-bar/ring equipment', () => {
  assert.throws(() => buildScientificBaselineWeekOne({ trainingType: 'calisthenics', level: 'beginner', sessionMinutes: 45, workoutDays: 3, equipment: 'bodyweight only', fitnessGoals: ['front_lever'] }));
});

test('endurance goal rejects an explicit no-cardio restriction', () => {
  assert.throws(() => buildScientificBaselineWeekOne({ trainingType: 'weights', level: 'intermediate', sessionMinutes: 45, workoutDays: 3, equipment: 'full gym', weightGoals: ['improve_endurance'], requirements: 'No cardio or conditioning' }));
});

test('sex field does not create gender-based exercise difficulty', () => {
  const base = { trainingType: 'calisthenics', level: 'intermediate', sessionMinutes: 60, workoutDays: 3, equipment: 'bodyweight only', fitnessGoals: ['gain_muscle', 'get_stronger'] };
  const male = generate({ ...base, gender: 'male' }).week1.days.map((day) => (day.exercises || []).map((exercise) => [exercise.name, exercise.sets, exercise.reps]));
  const female = generate({ ...base, gender: 'female' }).week1.days.map((day) => (day.exercises || []).map((exercise) => [exercise.name, exercise.sets, exercise.reps]));
  assert.deepEqual(male, female);
});

// Exercise every canonical goal enum exposed by the current app across the
// disciplines that support that goal family. This guards the actual stored
// onboarding IDs rather than only natural-language paraphrases.
const canonicalGoalCases = [
  { trainingType: 'calisthenics', goals: ['gain_muscle', 'lose_weight', 'get_stronger', 'improve_endurance', 'learn_skills', 'general_health', 'body_recomp'], equipment: 'bodyweight only', field: 'fitnessGoals' },
  { trainingType: 'weighted_calisthenics', goals: ['gain_muscle', 'lose_weight', 'get_stronger', 'improve_endurance', 'learn_skills', 'general_health', 'body_recomp'], equipment: 'pull-up bar, dip bars, weighted vest, rings, parallettes, dumbbells', field: 'fitnessGoals' },
  { trainingType: 'weights', goals: ['muscle_growth', 'lose_weight', 'gain_strength', 'body_recomp', 'aesthetics', 'improve_endurance', 'general_health'], equipment: 'full gym', field: 'weightGoals' },
  { trainingType: 'hybrid', goals: ['gain_muscle', 'lose_weight', 'get_stronger', 'improve_endurance', 'learn_skills', 'general_health', 'body_recomp'], equipment: 'full gym, pull-up bar, dip bars, rings, parallettes, weighted vest', field: 'fitnessGoals' },
];
let canonicalGoalCount = 0;
for (const group of canonicalGoalCases) {
  for (const goal of group.goals) {
    test(`canonical goal ${group.trainingType}/${goal} has a verified 12-week pathway`, () => {
      const options = {
        trainingType: group.trainingType,
        level: 'intermediate',
        sessionMinutes: 60,
        workoutDays: 3,
        equipment: group.equipment,
        [group.field]: [goal],
      };
      const { weeks } = generate(options);
      for (const week of weeks) {
        assert.ok(
          (week.goal_coverage.goals || []).every((item) => item.status !== 'review_required'),
          `week ${week.week_number} has an unresolved goal: ${JSON.stringify(week.goal_coverage.goals)}`
        );
      }
      canonicalGoalCount += 1;
    });
  }
}

// Structured skill IDs often reach the generator with underscores. Test each
// supported skill at all four ability bands, including all three deload weeks.
const specificSkillCases = [
  { goal: 'front_lever', equipment: 'pull-up bar, rings' },
  { goal: 'back_lever', equipment: 'pull-up bar, rings' },
  { goal: 'planche', equipment: 'parallettes' },
  { goal: 'handstand', equipment: 'bodyweight only' },
  { goal: 'muscle_up', equipment: 'pull-up bar' },
  { goal: 'human_flag', equipment: 'flag pole, pull-up bar' },
  { goal: 'lsit', equipment: 'parallettes' },
  { goal: 'pistol_squat', equipment: 'bodyweight only' },
];
const skillAbilityBands = ['beginner', 'intermediate', 'advanced', 'elite'];
let specificSkillCount = 0;
for (const { goal, equipment } of specificSkillCases) {
  for (const level of skillAbilityBands) {
    test(`specific skill ${goal}/${level} retains its pathway in all 12 weeks`, () => {
      const options = {
        trainingType: 'calisthenics',
        level,
        sessionMinutes: 60,
        workoutDays: 3,
        equipment,
        fitnessGoals: [goal],
      };
      const { weeks } = generate(options);
      for (const week of weeks) {
        const matchingGoal = (week.goal_coverage.goals || []).find((item) =>
          String(item.goal).toLowerCase().replace(/[^a-z0-9]/g, '') === goal.replace(/[^a-z0-9]/g, '')
        );
        assert.ok(matchingGoal, `week ${week.week_number} must include the structured goal ${goal}`);
        assert.ok(
          ['covered', 'prerequisites_only'].includes(matchingGoal.status),
          `week ${week.week_number} lost the ${goal} pathway: ${matchingGoal.status}`
        );
        assert.ok(matchingGoal.measurement_plan?.progress_metric, `week ${week.week_number} must measure ${goal}`);
      }
      specificSkillCount += 1;
    });
  }
}

console.log(`\nPASS canonical goal enums ${canonicalGoalCount}/28`);
console.log(`PASS structured skill ability matrix ${specificSkillCount}/32`);

// Confirm that explicitly demonstrated skill ability—not the global level
// badge—selects the next variation. These are descriptive mastery statements;
// goal intent and unverified numbers must never be mistaken for mastery.
const demonstratedSkillCases = [
  { goal: 'front_lever', key: 'frontLever', currentSkills: 'I can hold a tuck front lever for 10 seconds', expected: /Advanced Tuck Front Lever/ },
  { goal: 'back_lever', key: 'backLever', currentSkills: 'I can hold a tuck back lever', expected: /Tuck \/ Advanced Tuck Back Lever/ },
  { goal: 'planche', key: 'planche', currentSkills: 'I can hold an advanced tuck planche', expected: /Straddle Planche Holds/ },
  { goal: 'handstand', key: 'handstand', currentSkills: 'I can hold a freestanding handstand', expected: /Freestanding Handstand Holds/ },
  { goal: 'muscle_up', key: 'muscleUp', currentSkills: 'I can do strict muscle-ups', expected: /Strict Ring \/ Weighted Bar Muscle-Ups/ },
  { goal: 'human_flag', key: 'humanFlag', currentSkills: 'I can hold a human flag', expected: /Straddle \/ Tuck Human Flag Holds/ },
  { goal: 'lsit', key: 'lsit', currentSkills: 'I can do a full L-sit', expected: /Full Floor \/ Parallette L-Sit Holds/ },
  { goal: 'pistol_squat', key: 'pistolSquat', currentSkills: 'I can do pistol squats', expected: /Full Tempo Pistol Squats/ },
];
for (const item of demonstratedSkillCases) {
  test(`demonstrated ${item.goal} ability selects its matching next stage`, () => {
    const calibration = parseAthleteSkillAndStrengthCalibration({
      trainingType: 'calisthenics',
      level: 'beginner',
      fitnessGoals: [item.goal],
      currentSkills: item.currentSkills,
    });
    const selected = selectCalibratedSkillExercise(item.key, calibration);
    assert.match(selected.name, item.expected);
  });
}

test('global elite label does not imply mastered front-lever ability', () => {
  const calibration = parseAthleteSkillAndStrengthCalibration({
    trainingType: 'calisthenics', level: 'elite', fitnessGoals: ['front_lever'], currentSkills: 'I want to learn the front lever',
  });
  assert.equal(calibration.skillStage.frontLever, 0);
  assert.match(selectCalibratedSkillExercise('frontLever', calibration).name, /Scapular Pull-ups/);
});

test('goal-intent statements do not falsely mark human flag as mastered', () => {
  const calibration = parseAthleteSkillAndStrengthCalibration({
    trainingType: 'calisthenics', level: 'advanced', fitnessGoals: ['human_flag'], currentSkills: 'I am working toward a human flag',
  });
  assert.equal(calibration.skillStage.hasHumanFlag, false);
  assert.match(selectCalibratedSkillExercise('humanFlag', calibration).name, /Human Flag Prereq/);
});

// When an injury restriction conflicts with the target's required loading,
// generation must stop rather than quietly provide unsafe target drills.
test('wrist injury conflict rejects direct planche goal rather than prescribing unsafe work', () => {
  assert.throws(() => buildScientificBaselineWeekOne({
    trainingType: 'calisthenics', level: 'beginner', sessionMinutes: 60, workoutDays: 3,
    equipment: 'parallettes', fitnessGoals: ['planche'], requirements: 'I have wrist pain/injury',
  }));
});
test('wrist injury conflict rejects direct handstand goal rather than prescribing unsafe work', () => {
  assert.throws(() => buildScientificBaselineWeekOne({
    trainingType: 'calisthenics', level: 'beginner', sessionMinutes: 60, workoutDays: 3,
    equipment: 'bodyweight only', fitnessGoals: ['handstand'], requirements: 'I have wrist pain/injury',
  }));
});
test('knee injury conflict rejects direct pistol-squat goal rather than prescribing unsafe work', () => {
  assert.throws(() => buildScientificBaselineWeekOne({
    trainingType: 'calisthenics', level: 'beginner', sessionMinutes: 60, workoutDays: 3,
    equipment: 'bodyweight only', fitnessGoals: ['pistol_squat'], requirements: 'I have knee pain/injury',
  }));
});
test('human-flag goal rejects missing purpose-built pole equipment', () => {
  assert.throws(() => buildScientificBaselineWeekOne({
    trainingType: 'calisthenics', level: 'beginner', sessionMinutes: 60, workoutDays: 3,
    equipment: 'pull-up bar, rings', fitnessGoals: ['human_flag'],
  }));
});

test('back-lever and muscle-up goals reject missing pulling apparatus', () => {
  for (const goal of ['back_lever', 'muscle_up']) {
    assert.throws(() => buildScientificBaselineWeekOne({
      trainingType: 'calisthenics', level: 'beginner', sessionMinutes: 60, workoutDays: 3,
      equipment: 'bodyweight only', fitnessGoals: [goal],
    }), `${goal} must reject missing pulling apparatus`);
  }
});

test('shoulder, elbow, hip, and ankle injury flags reject conflicting advanced skill pathways', () => {
  const cases = [
    { goal: 'front_lever', equipment: 'pull-up bar, rings', requirements: 'I have shoulder pain/injury' },
    { goal: 'back_lever', equipment: 'pull-up bar, rings', requirements: 'I have elbow pain/injury' },
    { goal: 'muscle_up', equipment: 'pull-up bar', requirements: 'I have shoulder pain/injury' },
    { goal: 'human_flag', equipment: 'flag pole, pull-up bar', requirements: 'I have shoulder pain/injury' },
    { goal: 'pistol_squat', equipment: 'bodyweight only', requirements: 'I have hip pain/injury' },
    { goal: 'pistol_squat', equipment: 'bodyweight only', requirements: 'I have ankle pain/injury' },
  ];
  for (const item of cases) {
    assert.throws(() => buildScientificBaselineWeekOne({
      trainingType: 'calisthenics', level: 'beginner', sessionMinutes: 60, workoutDays: 3,
      equipment: item.equipment, fitnessGoals: [item.goal], requirements: item.requirements,
    }), `${item.goal} should not be generated against ${item.requirements}`);
  }
});

test('multi-sentence natural-language hybrid goals map planche/maltese and muscle focus without false quality-gate blocks', () => {
  const goalDescription =
    'I want to increase my full planche hold and presses. I also want to learn the maltese and improve the skills I have currently at the same time. I would mainly focus on legs, side delts, and back. So all the weaknesses of calisthenics will be fixed with weightlifting. The goal is to learn those skills.';
  const { weeks } = generate({
    trainingType: 'hybrid',
    level: 'advanced',
    sessionMinutes: 60,
    workoutDays: 4,
    equipment: 'full gym, rings, parallettes, pull-up bar, dip bars',
    fitnessGoals: ['learn_skills', 'gain_muscle'],
    weightGoals: ['muscle_growth', 'aesthetics'],
    goalDescription,
    currentSkills: 'full planche hold 5 seconds, handstand',
  });
  assert.equal(weeks.length, 12);
  assert.ok(weeks[0].goal_coverage.specific_skills.some((skill) => skill.goal === 'planche'));
  assert.throws(() => buildScientificBaselineWeekOne({
    trainingType: 'hybrid',
    level: 'advanced',
    sessionMinutes: 60,
    workoutDays: 4,
    equipment: 'full gym, rings, parallettes',
    fitnessGoals: ['learn_skills'],
    goalDescription,
    requirements: 'I have wrist pain/injury',
  }), 'wrist injury conflict must still block planche/maltese written goals');
});

console.log('\nRESULT');
console.log(JSON.stringify({ ...summary, total: summary.passed + summary.failed, matrix_profiles: matrixCount, short_skill_profiles: shortSkillCount, canonical_goal_enums: canonicalGoalCount, specific_skill_profiles: specificSkillCount }, null, 2));
if (summary.failed > 0) process.exitCode = 1;
