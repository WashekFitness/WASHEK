import assert from 'node:assert/strict';
import { evaluateLiveWorkoutPerformance } from '../src/lib/periodizationEngine.js';

const daysAgo = (n) => new Date(Date.now() - n * 24 * 60 * 60 * 1000).toISOString();

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('PASS', name);
}

test('two separate easy top-of-range weighted sessions auto-bump target_weight', () => {
  const ex = { name: 'Barbell Bench Press', sets: 3, reps: '6-8', rest_seconds: 150 };
  const prior = [{
    name: ex.name,
    sets_planned: 3,
    sets_completed: 3,
    reps_planned: '6-8',
    reps_achieved: '8',
    weight_achieved: 185,
    effort: 'easy',
    qualifies_for_progression: true,
    completed_at: daysAgo(4),
  }];
  const res = evaluateLiveWorkoutPerformance({
    plannedExercises: [ex],
    completedExercises: [{ name: ex.name, sets_completed: 3, reps_achieved: '8', weight_achieved: 185, effort: 'easy' }],
    priorExercisePerformance: prior,
  });
  assert.equal(res.direction, 'harder');
  assert.equal(res.adjustedExercises[0].target_weight, 190);
  assert.equal(res.adjustedExercises[0].suggested_weight_delta, 5);
  assert.equal(res.performanceRecords[0].weight_achieved, 185);
});

test('three consecutive moderate top-of-range weighted sessions auto-bump target_weight safely', () => {
  const ex = { name: 'Dumbbell Row', sets: 3, reps: '8-10', rest_seconds: 90 };
  const prior = [
    { name: ex.name, sets_planned: 3, sets_completed: 3, reps_planned: '8-10', reps_achieved: '10', weight_achieved: 60, effort: 'moderate', qualifies_for_progression: false, completed_at: daysAgo(14) },
    { name: ex.name, sets_planned: 3, sets_completed: 3, reps_planned: '8-10', reps_achieved: '10', weight_achieved: 60, effort: 'moderate', qualifies_for_progression: false, completed_at: daysAgo(7) },
  ];
  const res = evaluateLiveWorkoutPerformance({
    plannedExercises: [ex],
    completedExercises: [{ name: ex.name, sets_completed: 3, reps_achieved: '10', weight_achieved: 60, effort: 'moderate' }],
    priorExercisePerformance: prior,
  });
  assert.equal(res.direction, 'harder');
  assert.equal(res.adjustedExercises[0].target_weight, 62.5);
  assert.equal(res.adjustedExercises[0].reps, '8-10');
  assert.equal(res.performanceRecords[0].trend_signal, 'progressing');
});

test('moderate plateau on weighted lift triggers wave-load breakthrough', () => {
  const ex = { name: 'Barbell Squat', sets: 4, reps: '6-8', rest_seconds: 180 };
  const prior = [
    { name: ex.name, sets_planned: 4, sets_completed: 4, reps_planned: '6-8', reps_achieved: '7', weight_achieved: 225, effort: 'moderate', qualifies_for_progression: false, completed_at: daysAgo(14) },
    { name: ex.name, sets_planned: 4, sets_completed: 4, reps_planned: '6-8', reps_achieved: '7', weight_achieved: 225, effort: 'moderate', qualifies_for_progression: false, completed_at: daysAgo(7) },
  ];
  const res = evaluateLiveWorkoutPerformance({
    plannedExercises: [ex],
    completedExercises: [{ name: ex.name, sets_completed: 4, reps_achieved: '7', weight_achieved: 225, effort: 'moderate' }],
    priorExercisePerformance: prior,
  });
  assert.equal(res.plateauCount, 1);
  assert.equal(res.adjustedExercises[0].plateau_breakthrough, true);
  assert.equal(res.adjustedExercises[0].target_weight, 230);
  assert.equal(res.adjustedExercises[0].reps, '4-6');
  assert.equal(res.adjustedExercises[0].rest_seconds, 195);
  assert.equal(res.performanceRecords[0].trend_signal, 'plateau');
});

test('fatigue-masked plateau (hard flat sessions) triggers protective micro-deload', () => {
  const ex = { name: 'Overhead Press', sets: 4, reps: '6-8', rest_seconds: 150 };
  const prior = [
    { name: ex.name, sets_planned: 4, sets_completed: 4, reps_planned: '6-8', reps_achieved: '6', weight_achieved: 135, effort: 'hard', qualifies_for_progression: false, completed_at: daysAgo(14) },
    { name: ex.name, sets_planned: 4, sets_completed: 4, reps_planned: '6-8', reps_achieved: '6', weight_achieved: 135, effort: 'hard', qualifies_for_progression: false, completed_at: daysAgo(7) },
  ];
  const res = evaluateLiveWorkoutPerformance({
    plannedExercises: [ex],
    completedExercises: [{ name: ex.name, sets_completed: 4, reps_achieved: '6', weight_achieved: 135, effort: 'hard' }],
    priorExercisePerformance: prior,
  });
  assert.equal(res.plateauCount, 1);
  assert.equal(res.direction, 'easier');
  assert.equal(res.adjustedExercises[0].sets, 3);
  assert.equal(res.adjustedExercises[0].rest_seconds, 180);
  assert.equal(res.adjustedExercises[0].target_weight, 125);
  assert.equal(res.performanceRecords[0].trend_signal, 'plateau_deload');
});

test('unweighted hold plateau adds volume safely without forcing a skill stage jump', () => {
  const ex = {
    name: 'Tuck Planche Hold',
    sets: 3,
    reps: '15-25s',
    rest_seconds: 120,
    goal_skill: 'planche',
    goal_skill_next_exercise: { name: 'Advanced Tuck Planche Hold', sets: 3, reps: '10-20s', rest_seconds: 150 },
  };
  const prior = [
    { name: ex.name, sets_planned: 3, sets_completed: 3, reps_planned: '15-25s', reps_achieved: '18s', effort: 'moderate', qualifies_for_progression: false, completed_at: daysAgo(14) },
    { name: ex.name, sets_planned: 3, sets_completed: 3, reps_planned: '15-25s', reps_achieved: '18s', effort: 'moderate', qualifies_for_progression: false, completed_at: daysAgo(7) },
  ];
  const res = evaluateLiveWorkoutPerformance({
    plannedExercises: [ex],
    completedExercises: [{ name: ex.name, sets_completed: 3, reps_achieved: '18s', effort: 'moderate' }],
    priorExercisePerformance: prior,
    scheduleFatigue: { maxSetsPerCompound: 4, maxSetsPerAccessory: 3, isEveryDay: false, isBeginner: false },
  });
  assert.equal(res.plateauCount, 1);
  assert.equal(res.adjustedExercises[0].name, 'Tuck Planche Hold');
  assert.equal(res.adjustedExercises[0].sets, 4);
  assert.equal(res.adjustedExercises[0].reps, '10-20s');
  assert.equal(res.adjustedExercises[0].rest_seconds, 135);
});

test('chronic multi-week underperformance triggers -5% load reset and +30s rest', () => {
  const ex = { name: 'Romanian Deadlift', sets: 3, reps: '8-10', rest_seconds: 120 };
  const prior = [
    { name: ex.name, sets_planned: 3, sets_completed: 2, reps_planned: '8-10', reps_achieved: '6', weight_achieved: 200, effort: 'hard', qualifies_for_progression: false, completed_at: daysAgo(7) },
  ];
  const res = evaluateLiveWorkoutPerformance({
    plannedExercises: [ex],
    completedExercises: [{ name: ex.name, sets_completed: 2, reps_achieved: '6', weight_achieved: 200, effort: 'hard' }],
    priorExercisePerformance: prior,
  });
  assert.equal(res.direction, 'easier');
  assert.equal(res.chronicUnderperformMovements.length, 1);
  assert.equal(res.adjustedExercises[0].sets, 2);
  assert.equal(res.adjustedExercises[0].rest_seconds, 150);
  assert.equal(res.adjustedExercises[0].target_weight, 190);
  assert.equal(res.performanceRecords[0].trend_signal, 'chronic_underperform');
});

test('same-day duplicate logs (<12h apart) do not trigger false plateau', () => {
  const ex = { name: 'Pull-ups', sets: 3, reps: '6-10', rest_seconds: 120 };
  const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  const prior = [
    { name: ex.name, sets_planned: 3, sets_completed: 3, reps_planned: '6-10', reps_achieved: '8', effort: 'moderate', qualifies_for_progression: false, completed_at: twoHoursAgo },
    { name: ex.name, sets_planned: 3, sets_completed: 3, reps_planned: '6-10', reps_achieved: '8', effort: 'moderate', qualifies_for_progression: false, completed_at: daysAgo(7) },
  ];
  const res = evaluateLiveWorkoutPerformance({
    plannedExercises: [ex],
    completedExercises: [{ name: ex.name, sets_completed: 3, reps_achieved: '8', effort: 'moderate' }],
    priorExercisePerformance: prior,
  });
  assert.equal(res.plateauCount, 0);
  assert.equal(res.direction, 'steady');
});

console.log(`Adaptive trend & plateau regression: ${passed} passed, 0 failed.`);
