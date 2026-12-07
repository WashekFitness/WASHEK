import { supabase } from '@/lib/supabase';
import { supabaseApi } from '@/lib/supabaseApi';
import { buildWeekPrompt } from '@/lib/trainingTypes';
import {
  build12WeekMicrocycles,
  calibrateMicrocycleToSessionDuration,
} from '@/lib/periodizationEngine';
import { sanitizeMicrocycleExclusions } from '@/lib/programExclusions';
import {
  parseSessionMinutesFromText,
  resolveWorkoutDays,
} from '@/lib/workoutSchedule';
import { hasPlan } from '@/lib/subscription';

/*
 * ============================================================
 * WEEK SCHEMA
 * ============================================================
 *
 * This intentionally matches the schema already used by
 * Onboarding for Week 1.
 *
 * DO NOT change the AI backend for this.
 * This uses the existing supabaseApi.ai.invoke() path.
 */

const weekSchema = {
  type: 'object',
  additionalProperties: false,

  properties: {
    microcycle: {
      type: 'object',
      additionalProperties: false,

      properties: {
        week_number: {
          type: 'number',
        },

        mesocycle_index: {
          type: 'number',
        },

        week_type: {
          type: 'string',
        },

        days: {
          type: 'array',

          items: {
            type: 'object',
            additionalProperties: false,

            properties: {
              day_name: {
                type: 'string',
              },

              workout_type: {
                type: 'string',
              },

              exercises: {
                type: 'array',

                items: {
                  type: 'object',
                  additionalProperties: false,

                  properties: {
                    name: {
                      type: 'string',
                    },

                    sets: {
                      type: 'number',
                    },

                    reps: {
                      type: 'string',
                    },

                    rest_seconds: {
                      type: 'number',
                    },

                    notes: {
                      type: 'string',
                    },

                    activation_cue: {
                      type: 'string',
                    },
                  },

                  required: [
                    'name',
                    'sets',
                    'reps',
                    'rest_seconds',
                    'notes',
                    'activation_cue',
                  ],
                },
              },
            },

            required: [
              'day_name',
              'workout_type',
              'exercises',
            ],
          },
        },
      },

      required: [
        'week_number',
        'mesocycle_index',
        'week_type',
        'days',
      ],
    },
  },

  required: [
    'microcycle',
  ],
};


/*
 * ============================================================
 * SAFE HELPERS
 * ============================================================
 */

function parseMaybeJson(value, fallback) {
  if (
    value === null ||
    value === undefined
  ) {
    return fallback;
  }

  if (
    typeof value !== 'string'
  ) {
    return value;
  }

  const trimmed =
    value.trim();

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
  const parsed =
    parseMaybeJson(value, []);

  if (Array.isArray(parsed)) {
    return parsed;
  }

  return [];
}


function asObject(value) {
  const parsed =
    parseMaybeJson(value, {});

  if (
    parsed &&
    typeof parsed === 'object' &&
    !Array.isArray(parsed)
  ) {
    return parsed;
  }

  return {};
}


function rpcObject(data) {
  if (
    Array.isArray(data)
  ) {
    return data[0] || {};
  }

  // claim_program_week_generation returns a bare boolean on some
  // Supabase/Postgres versions. Normalize it for the caller.
  if (typeof data === 'boolean') {
    return {
      allowed: data,
      reason: data ? null : 'generation_in_progress',
    };
  }

  return data || {};
}


/*
 * ============================================================
 * PROFILE → AI PROMPT DATA
 * ============================================================
 */

function detectSystemicFatigueFromLogs(recentLogs = []) {
  if (!Array.isArray(recentLogs) || recentLogs.length === 0) return false;
  let highFatigueSessions = 0;
  for (const log of recentLogs.slice(0, 4)) {
    if (!log) continue;
    const text = `${log.post_workout_checkin || ''} ${log.ai_adjustment_notes || ''}`.toLowerCase();
    const hasTextSignal = /\b(?:exhaust|fatigue|burnout|overtrain|drained|worn\s*out|too\s*heavy|couldn'?t\s*finish|rpe\s*10)\b/.test(text);
    const completed = Array.isArray(log.exercises_completed) ? log.exercises_completed : [];
    const hardExCount = completed.filter((ex) => String(ex?.effort || '').toLowerCase() === 'hard').length;
    const hardRatio = completed.length > 0 ? hardExCount / completed.length : 0;
    if (hasTextSignal || hardRatio >= 0.5) {
      highFatigueSessions++;
    }
  }
  return highFatigueSessions >= 2;
}

function buildPromptData(
  profile,
  freshProgram,
  previousMicrocycle,
  recentLogs,
  movementBaseline = null
) {
  const fitnessGoals = asArray(profile?.fitness_goals);
  const weightGoals = asArray(profile?.weight_goals);

  const heightInches = Number(profile?.height_inches);
  let heightFt = '';
  let heightIn = '';
  if (Number.isFinite(heightInches) && heightInches > 0) {
    heightFt = Math.floor(heightInches / 12);
    heightIn = Math.round(heightInches % 12);
  }
  const rawHeightCm = Number(profile?.height_cm);
  const heightCm =
    Number.isFinite(rawHeightCm) && rawHeightCm > 0
      ? Math.round(rawHeightCm)
      : Number.isFinite(heightInches) && heightInches > 0
        ? Math.round(heightInches * 2.54)
        : '';

  const rawWeightLbs = Number(profile?.weight_lbs);
  const weightLbs =
    Number.isFinite(rawWeightLbs) && rawWeightLbs > 0
      ? Math.round(rawWeightLbs)
      : '';
  const weightKg =
    Number.isFinite(rawWeightLbs) && rawWeightLbs > 0
      ? Math.round(rawWeightLbs * 0.453592)
      : '';

  const previousWeekSummary = previousMicrocycle
    ? JSON.stringify(previousMicrocycle).slice(0, 12000)
    : '';

  const workoutLogSummary =
    Array.isArray(recentLogs) && recentLogs.length
      ? JSON.stringify(recentLogs).slice(0, 12000)
      : '';

  const requirements = profile?.training_requirements || '';
  const goalDescription =
    profile?.primary_goal || freshProgram?.goal || '';
  const macrocycle = asObject(freshProgram?.macrocycle);

  const workoutDays = resolveWorkoutDays({
    trainingDays: macrocycle?.training_days || profile?.training_days,
    existingDays: previousMicrocycle?.days,
    requirements,
    goalDescription,
  });

  const sessionMinutes =
    Number(macrocycle?.athlete_profile?.session_minutes) ||
    Number(profile?.session_minutes) ||
    parseSessionMinutesFromText(`${requirements} ${goalDescription}`) ||
    60;

  const highFatigue = detectSystemicFatigueFromLogs(recentLogs);

  return {
    firstName: profile?.first_name || 'Athlete',
    language: profile?.language || 'English',
    trainingType:
      freshProgram?.training_type || profile?.training_type || 'calisthenics',
    gender: profile?.gender,
    level: profile?.fitness_level || freshProgram?.fitness_level || 'intermediate',
    age: profile?.age,
    weightLbs,
    weightKg,
    heightFt,
    heightIn,
    heightCm,
    unit: profile?.unit || 'imperial',
    currentSkills: profile?.current_skills || '',
    goalDescription,
    timeframe: profile?.goal_timeframe || '',
    equipment: profile?.available_equipment || '',
    requirements,
    fitnessGoals,
    weightGoals,
    workoutDays,
    sessionMinutes,
    highFatigue,
    movementBaseline,
    recentLogs: Array.isArray(recentLogs) ? recentLogs : [],
    previousWeekSummary,
    workoutLogSummary,
  };
}


/*
 * ============================================================
 * MESOCYCLE INFORMATION
 * ============================================================
 */

function getMesocycleIndex(
  weekNumber
) {
  return Math.floor(
    (weekNumber - 1) / 4
  );
}


/*
 * ============================================================
 * FETCH FRESH PROGRAM
 * ============================================================
 */

async function fetchProgram(
  programId
) {
  const {
    data,
    error,
  } =
    await supabase
      .from('workout_programs')
      .select('*')
      .eq('id', programId)
      .single();

  if (error) {
    throw error;
  }

  return data;
}


/*
 * ============================================================
 * GET SERVER-AUTHORITATIVE CURRENT CALENDAR WEEK
 * ============================================================
 */

export function calculateLocalCalendarWeek(
  programCreatedAt,
  durationWeeks = 12
) {
  if (!programCreatedAt) return 1;
  try {
    const created = new Date(programCreatedAt);
    const now = new Date();

    // Start of week (Monday) for created date
    const createdMonday = new Date(created);
    const cDay = createdMonday.getDay();
    const cDiff = cDay === 0 ? -6 : 1 - cDay;
    createdMonday.setDate(createdMonday.getDate() + cDiff);
    createdMonday.setHours(0, 0, 0, 0);

    // Start of week (Monday) for current date
    const currentMonday = new Date(now);
    const nDay = currentMonday.getDay();
    const nDiff = nDay === 0 ? -6 : 1 - nDay;
    currentMonday.setDate(currentMonday.getDate() + nDiff);
    currentMonday.setHours(0, 0, 0, 0);

    const msDiff = currentMonday.getTime() - createdMonday.getTime();
    const weeksDiff = Math.floor(msDiff / (7 * 24 * 60 * 60 * 1000));
    const calculated = Math.max(1, weeksDiff + 1);
    const duration = Math.min(Number(durationWeeks) || 12, 12);
    return Math.min(calculated, duration);
  } catch {
    return 1;
  }
}

export async function getCalendarWeek(
  programId,
  programCreatedAt = null,
  durationWeeks = 12
) {
  try {
    const {
      data,
      error,
    } =
      await supabase.rpc(
        'get_current_program_week',
        {
          p_program_id:
            programId,
        }
      );

    if (error) {
      throw error;
    }

    if (
      typeof data === 'number' &&
      Number.isFinite(data)
    ) {
      return data;
    }

    if (
      typeof data === 'string' &&
      Number.isFinite(Number(data))
    ) {
      return Number(data);
    }

    const result =
      rpcObject(data);

    const candidates = [
      result.current_week,
      result.week_number,
      result.get_current_program_week,
    ];

    for (
      const candidate of candidates
    ) {
      const number =
        Number(candidate);

      if (
        Number.isFinite(number)
      ) {
        return number;
      }
    }
  } catch (rpcErr) {
    console.warn(
      '[ProgramWeekGeneration] get_current_program_week RPC unavailable, calculating from timestamps:',
      rpcErr?.message || rpcErr
    );
  }

  return calculateLocalCalendarWeek(programCreatedAt, durationWeeks);
}


/*
 * ============================================================
 * LOCAL CLAIM LEASE (RESILIENT DATABASE FALLBACK)
 * ============================================================
 *
 * If the remote database has not migrated the generation tracking
 * table, a memory-backed lease prevents duplicate simultaneous
 * calls without crashing the app.
 */

const localClaims = new Map();

function getLocalClaimLease(programId, weekNumber) {
  const key = `${programId}:${weekNumber}`;
  const now = Date.now();
  const existing = localClaims.get(key);

  if (existing && now - existing < 10 * 60 * 1000) {
    return {
      allowed: false,
      reason: 'generation_in_progress',
    };
  }

  localClaims.set(key, now);
  return {
    allowed: true,
    reason: null,
  };
}

function releaseLocalClaimLease(programId, weekNumber) {
  const key = `${programId}:${weekNumber}`;
  localClaims.delete(key);
}


/*
 * ============================================================
 * CLAIM A WEEK
 * ============================================================
 */

async function claimWeek(
  programId,
  weekNumber
) {
  try {
    const {
      data,
      error,
    } =
      await supabase.rpc(
        'claim_program_week_generation',
        {
          p_program_id:
            programId,

          p_week_number:
            weekNumber,
        }
      );

    if (error) {
      throw error;
    }

    return rpcObject(data);
  } catch (err) {
    console.warn(
      `[ProgramWeekGeneration] Remote claim RPC unavailable for week ${weekNumber}, using fallback lease:`,
      err?.message || err
    );
    return getLocalClaimLease(programId, weekNumber);
  }
}


/*
 * ============================================================
 * COMPLETE A WEEK
 * ============================================================
 */

async function directCompleteWeek(programId, weekNumber, microcycle) {
  const freshProgram = await fetchProgram(programId);
  const existingMicrocycles = asArray(freshProgram.microcycles);

  const updatedMicrocycles = existingMicrocycles
    .filter(w => Number(w?.week_number) !== Number(weekNumber))
    .concat(microcycle)
    .sort((a, b) => (Number(a?.week_number) || 0) - (Number(b?.week_number) || 0));

  const currentWk = Number(freshProgram.current_week) || 1;
  const newCurrentWeek = Math.max(
    currentWk,
    Number(weekNumber) === currentWk + 1
      ? Number(weekNumber)
      : currentWk
  );

  const { data, error } = await supabase
    .from('workout_programs')
    .update({
      microcycles: updatedMicrocycles,
      current_week: newCurrentWeek,
      updated_at: new Date().toISOString(),
    })
    .eq('id', programId)
    .select('*')
    .single();

  if (error) {
    console.error('[ProgramWeekGeneration] Direct program update error:', error);
    return {
      ...freshProgram,
      microcycles: updatedMicrocycles,
      current_week: newCurrentWeek,
    };
  }

  return data;
}

async function completeWeek(
  programId,
  weekNumber,
  microcycle
) {
  try {
    const {
      data,
      error,
    } =
      await supabase.rpc(
        'complete_program_week_generation',
        {
          p_program_id:
            programId,

          p_week_number:
            weekNumber,

          p_microcycle:
            microcycle,
        }
      );

    if (error) {
      throw error;
    }

    releaseLocalClaimLease(programId, weekNumber);
    return rpcObject(data);
  } catch (err) {
    console.warn(
      `[ProgramWeekGeneration] Remote complete RPC unavailable for week ${weekNumber}, updating directly:`,
      err?.message || err
    );
    releaseLocalClaimLease(programId, weekNumber);
    return directCompleteWeek(programId, weekNumber, microcycle);
  }
}


/*
 * ============================================================
 * MARK GENERATION FAILED
 * ============================================================
 */

async function failWeek(
  programId,
  weekNumber
) {
  releaseLocalClaimLease(programId, weekNumber);
  try {
    await supabase.rpc(
      'fail_program_week_generation',
      {
        p_program_id:
          programId,

        p_week_number:
          weekNumber,
      }
    );
  } catch (error) {
    console.warn(
      '[ProgramWeekGeneration] Remote fail RPC unavailable:',
      error?.message || error
    );
  }
}


/*
 * ============================================================
 * GENERATE ONE WEEK
 * ============================================================
 */

async function generateOneWeek(
  program,
  user,
  weekNumber
) {
  const programId =
    program.id;

  console.log(
    `[ProgramWeekGeneration] Starting Week ${weekNumber}`
  );

  /*
   * Claim first.
   *
   * This prevents two browser tabs/devices from generating the
   * same week simultaneously.
   */

  const claim =
    await claimWeek(
      programId,
      weekNumber
    );

  if (
    claim?.allowed === false
  ) {
    console.log(
      `[ProgramWeekGeneration] Week ${weekNumber} was not claimed:`,
      claim
    );

    return {
      generated: false,
      reason:
        claim?.reason ||
        'generation_in_progress',
    };
  }

  /*
   * Refresh program after the claim.
   *
   * Another process may have completed a week between our
   * previous read and this point.
   */

  let freshProgram =
    await fetchProgram(
      programId
    );

  const existingMicrocycles =
    asArray(
      freshProgram.microcycles
    );

  const existingWeek =
    existingMicrocycles.find(
      week =>
        Number(
          week?.week_number
        ) ===
        Number(
          weekNumber
        )
    );

  if (
    existingWeek
  ) {
    /*
     * The week may have been created by another browser tab or
     * device after our generation claim succeeded.
     *
     * Mark the generation record as completed instead of leaving
     * it stuck in `generating`.
     */

    try {
      await completeWeek(
        programId,
        weekNumber,
        existingWeek
      );
    } catch (error) {
      console.error(
        `[ProgramWeekGeneration] Week ${weekNumber} already exists, but the generation record could not be marked completed:`,
        error
      );
    }

    return {
      generated: false,
      reason:
        'already_exists',
      program:
        freshProgram,
    };
  }

  /*
   * Load the latest profile.
   */

  const {
    data: profile,
    error: profileError,
  } =
    await supabase
      .from('profiles')
      .select('*')
      .eq('id', user.id)
      .single();

  if (profileError) {
    await failWeek(
      programId,
      weekNumber
    );

    throw profileError;
  }

  /*
   * Find the immediately previous microcycle.
   */

  const previousMicrocycle =
    existingMicrocycles.find(
      week =>
        Number(
          week?.week_number
        ) ===
        Number(
          weekNumber - 1
        )
    ) || null;

  /*
   * Load actual workout performance from the previous week.
   *
   * If logs cannot be loaded, generation can still continue from
   * the program/profile. We don't want a missing optional log
   * query to prevent a new training week from being created.
   */

  let recentLogs = [];
  let movementBaseline = null;

  try {
    const { data: baselines } = await supabase
      .from('movement_baselines')
      .select('*')
      .eq('user_id', user.id)
      .order('recorded_date', { ascending: false })
      .limit(1);
    movementBaseline = Array.isArray(baselines) ? baselines[0] || null : null;
  } catch (baselineErr) {
    console.warn(
      '[ProgramWeekGeneration] Could not load movement baseline. Continuing without it:',
      baselineErr
    );
  }

  if (
    weekNumber > 1
  ) {
    const {
      data: logs,
      error: logsError,
    } =
      await supabase
        .from('workout_logs')
        .select('*')
        .eq(
          'program_id',
          programId
        )
        .eq(
          'week_number',
          weekNumber - 1
        )
        .order(
          'date',
          {
            ascending:
              false,
          }
        )
        .limit(30);

    if (logsError) {
      console.warn(
        '[ProgramWeekGeneration] Could not load previous workout logs. Continuing without them:',
        logsError
      );
    } else {
      recentLogs =
        logs || [];
    }
  }

  if (!recentLogs.length) {
    try {
      const { data: fallbackLogs } = await supabase
        .from('workout_logs')
        .select('*')
        .eq('user_id', user.id)
        .order('date', { ascending: false })
        .limit(10);
      if (Array.isArray(fallbackLogs) && fallbackLogs.length) {
        recentLogs = fallbackLogs;
      }
    } catch {
      // ignore fallback log read error
    }
  }

  /*
   * Adaptation history is already part of the existing program
   * architecture.
   */

  const canAdapt = hasPlan(
    profile,
    'progress'
  );

  const adaptationHistory = canAdapt
    ? asArray(
        freshProgram.adaptation_history
      )
    : [];

  const trainingType =
    freshProgram.training_type ||
    profile.training_type ||
    'calisthenics';

  const promptData =
    buildPromptData(
      profile,
      freshProgram,
      previousMicrocycle,
      recentLogs,
      movementBaseline
    );

  /*
   * Generate exactly ONE week.
   *
   * This uses the existing working AI path.
   */

  let parsed;

  try {
    parsed =
      await supabaseApi.ai.invoke({
        type: 'microcycle',

        prompt:
          buildWeekPrompt(
            trainingType,
            promptData,
            weekNumber,
            adaptationHistory
          ),

        schema:
          weekSchema,
      });

    if (parsed?.__ai_error) {
      throw new Error(parsed.message || `Could not generate Week ${weekNumber}.`);
    }

    if (typeof parsed === 'string') {
      const cleaned = parsed
        .replace(/^\uFEFF/, '')
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();
      parsed = JSON.parse(cleaned);
    }
  } catch (error) {
    await failWeek(
      programId,
      weekNumber
    );

    throw error;
  }

  const microcycle =
    parsed?.microcycle;

  if (
    !microcycle ||
    !Array.isArray(
      microcycle.days
    ) ||
    microcycle.days.length === 0
  ) {
    await failWeek(
      programId,
      weekNumber
    );

    throw new Error(
      `AI returned no workouts for Week ${weekNumber}.`
    );
  }

  /*
   * Never trust the model to choose the correct week number.
   */

  const weekConfig = {
    weekNumber,
    overload:
      weekNumber === 4 || weekNumber === 8
        ? 'recovery'
        : weekNumber === 12
          ? 'taper_pr'
          : 'volume',
  };

  const calibrationOptions = {
    trainingType,
    level: promptData.level,
    fitnessGoals: promptData.fitnessGoals,
    weightGoals: promptData.weightGoals,
    goalDescription: promptData.goalDescription,
    timeframe: promptData.timeframe,
    requirements: profile?.training_requirements || '',
    currentSkills: promptData.currentSkills,
    equipment: promptData.equipment,
    age: promptData.age,
    gender: promptData.gender,
    workoutDays: promptData.workoutDays,
    sessionMinutes: promptData.sessionMinutes,
    highFatigue: promptData.highFatigue,
    movementBaseline,
    recentLogs,
    weekNumber,
    weekConfig,
  };

  const sanitizedMicrocycle = sanitizeMicrocycleExclusions(
    {
      ...microcycle,

      week_number:
        weekNumber,

      mesocycle_index:
        getMesocycleIndex(
          weekNumber
        ),

      week_type:
        microcycle.week_type ||
        (weekNumber === 4 || weekNumber === 8
          ? 'Deload'
          : weekNumber === 12
            ? 'Taper'
            : 'Progression'),
    },
    calibrationOptions
  );

  const safeMicrocycle = calibrateMicrocycleToSessionDuration(
    sanitizedMicrocycle,
    calibrationOptions
  );

  try {
    await completeWeek(
      programId,
      weekNumber,
      safeMicrocycle
    );
  } catch (error) {
    await failWeek(
      programId,
      weekNumber
    );

    throw error;
  }

  freshProgram =
    await fetchProgram(
      programId
    );

  console.log(
    `[ProgramWeekGeneration] Week ${weekNumber} generated successfully.`
  );

  return {
    generated: true,

    reason:
      'generated',

    program:
      freshProgram,
  };
}


/*
 * ============================================================
 * MAIN BOOTSTRAP
 * ============================================================
 *
 * This is the function the app calls whenever the user enters
 * the authenticated application.
 *
 * It advances the program by at most one week per check.
 */

export async function ensureCurrentProgramWeek(
  initialProgram,
  user
) {
  if (
    !initialProgram?.id ||
    !user?.id
  ) {
    return {
      program:
        initialProgram,

      targetWeek:
        initialProgram?.current_week ||
        1,

      generated:
        false,
    };
  }

  /*
   * Never touch a non-active program.
   */

  if (
    initialProgram.status &&
    initialProgram.status !== 'active'
  ) {
    return {
      program:
        initialProgram,

      targetWeek:
        initialProgram.current_week ||
        1,

      generated:
        false,
    };
  }

  let program =
    await fetchProgram(
      initialProgram.id
    );

  /*
   * If the program has fewer than 12 weeks, expand to all 12 weeks
   * so the entire periodized macrocycle is available immediately.
   */
  const existingWeeks = asArray(program.microcycles);
  const baseWeekSource = existingWeeks.find(w => Number(w.week_number) === 1) || existingWeeks[0];

  if (existingWeeks.length < 12) {
    try {
      const programMacrocycle = asObject(program.macrocycle);
      const expansionWorkoutDays = resolveWorkoutDays({
        trainingDays: programMacrocycle?.training_days || user?.training_days,
        existingDays: baseWeekSource?.days,
        requirements: user?.training_requirements || '',
        goalDescription: program.goal || user?.primary_goal || '',
      });
      const dummyBase = baseWeekSource || {
        week_number: 1,
        week_type: 'Foundation',
        days: expansionWorkoutDays.map((dName, dIdx) => ({
          day_index: dIdx,
          day_name: dName,
          workout_type: 'Strength & Hypertrophy',
          exercises: [
            { name: 'Incline Push-ups', sets: 3, reps: '10-12', rest_seconds: 75, notes: 'Controlled eccentric.' },
            { name: 'Inverted Rows', sets: 3, reps: '10-12', rest_seconds: 75, notes: 'Scapular retraction.' }
          ]
        }))
      };

      const full12 = build12WeekMicrocycles(dummyBase, {
        trainingType: program.training_type || 'calisthenics',
        fitnessLevel: program.fitness_level || user?.fitness_level || 'intermediate',
        fitnessGoals: user?.fitness_goals,
        weightGoals: user?.weight_goals,
        goalDescription: program.goal || user?.primary_goal || '',
        timeframe: user?.goal_timeframe || '',
        requirements: user?.training_requirements || '',
        equipment: user?.available_equipment || '',
        currentSkills: user?.current_skills || '',
        age: user?.age || programMacrocycle?.athlete_profile?.age,
        gender: user?.gender,
        sessionMinutes:
          Number(user?.session_minutes) ||
          Number(programMacrocycle?.athlete_profile?.session_minutes) ||
          parseSessionMinutesFromText(`${user?.training_requirements || ''} ${program.goal || ''}`) ||
          undefined,
        workoutDays: expansionWorkoutDays,
      });

      const mergedWeeks = full12.map(w => {
        const found = existingWeeks.find(e => Number(e.week_number) === Number(w.week_number));
        return found || w;
      });

      await supabase
        .from('workout_programs')
        .update({
          microcycles: mergedWeeks,
          duration_weeks: 12,
        })
        .eq('id', program.id);

      program.microcycles = mergedWeeks;
      program.duration_weeks = 12;
    } catch (expansionErr) {
      console.warn('[ProgramWeekGeneration] Could not auto-expand to 12 weeks:', expansionErr);
    }
  }

  /*
   * Ask the database what calendar week the athlete is actually
   * in. This is independent of how many workouts they completed.
   */

  const durationWeeks =
    Math.min(
      Number(
        program.duration_weeks
      ) || 12,
      12
    );

  const targetWeek =
    await getCalendarWeek(
      program.id,
      program.created_at,
      durationWeeks
    );

  const cappedTargetWeek =
    Math.min(
      Math.max(
        1,
        Number(targetWeek) || 1
      ),
      durationWeeks
    );

  let currentWeek =
    Math.max(
      1,
      Number(
        program.current_week
      ) || 1
    );

  let generatedAny =
    false;

  /*
   * Generate or advance at most ONE missing week per bootstrap check.
   *
   * If an athlete has been away for several weeks, do not fire
   * multiple AI generations back-to-back in one app load. Each
   * generated week still depends on the immediately previous
   * week, so we intentionally advance one week at a time.
   */

  if (
    currentWeek <
    cappedTargetWeek
  ) {
    const nextWeek =
      currentWeek + 1;

    const microcycles =
      asArray(
        program.microcycles
      );

    const alreadyPresent =
      microcycles.find(
        week =>
          Number(
            week?.week_number
          ) ===
          Number(
            nextWeek
          )
      );

    if (
      alreadyPresent
    ) {
      /*
       * Week already exists (e.g. from 12-week macrocycle expansion).
       * Advance current_week directly without calling generative AI or failing claim RPC.
       */
      try {
        await supabase
          .from('workout_programs')
          .update({
            current_week: nextWeek,
            updated_at: new Date().toISOString(),
          })
          .eq('id', program.id);

        program.current_week = nextWeek;
        currentWeek = nextWeek;
        generatedAny = false;
      } catch (updErr) {
        console.warn(
          '[ProgramWeekGeneration] Failed to advance current_week directly:',
          updErr
        );
      }
    } else {
      const result =
        await generateOneWeek(
          program,
          user,
          nextWeek
        );

      /*
       * If another tab/device is currently generating the week,
       * stop here. That other process owns the generation.
       */

      if (
        result.reason ===
        'generation_in_progress'
      ) {
        program =
          await fetchProgram(
            program.id
          );
      } else {
        /*
         * Refresh regardless of whether the week already existed.
         */

        program =
          result.program ||
          await fetchProgram(
            program.id
          );

        const updatedMicrocycles =
          asArray(
            program.microcycles
          );

        const weekNowExists =
          updatedMicrocycles.some(
            week =>
              Number(
                week?.week_number
              ) ===
              Number(
                nextWeek
              )
          );

        if (
          weekNowExists
        ) {
          currentWeek =
            Math.max(
              currentWeek,
              nextWeek
            );

          generatedAny =
            Boolean(
              result.generated
            );
        }
      }
    }
  }

  /*
   * Always return the freshest program.
   */

  program =
    await fetchProgram(
      program.id
    );

  return {
    program,

    targetWeek:
      cappedTargetWeek,

    generated:
      generatedAny,
  };
}
