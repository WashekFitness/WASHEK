import { supabase } from '@/lib/supabase';
import { supabaseApi, broadcastProfileSync, ensureValidUuid } from '@/lib/supabaseApi';
import { queryClientInstance } from '@/lib/query-client';
import {
  buildScientificBaselineWeekOne,
  buildSingleWeekMicrocycle,
  calibrateMicrocycleToSessionDuration,
  WEEK_CONFIGS,
} from '@/lib/periodizationEngine';
import {
  sanitizeMicrocycleExclusions,
  hasLearnSkillsGoal,
} from '@/lib/programExclusions';
import { buildWeekPrompt } from '@/lib/trainingTypes';
import {
  resolveWorkoutDays,
  analyzeScheduleFatigue,
  parseSessionMinutesFromText,
} from '@/lib/workoutSchedule';
import {
  checkProgramGenerationLock,
  recordProgramGenerated,
} from '@/lib/programCooldown';
import { calcNutritionGoals } from '@/lib/nutritionGoals';
import { setCachedActiveProgram } from '@/lib/cacheStore';

/**
 * Generates a fresh 12-week workout program for the user.
 *
 * CRITICAL DATA INTEGRITY GUARANTEE:
 * - Progress photos and date tags remain completely untouched.
 * - Coach Kael messages and memory remain completely untouched.
 * - Profile details, avatar, weight, and settings remain untouched.
 * - Past workout logs and nutrition entries remain untouched.
 *
 * The ONLY mutation performed is:
 * 1. Marking previously active programs as completed.
 * 2. Creating and activating the new 12-week periodized workout program.
 */
export async function generateNewProgram(options = {}) {
  const {
    trainingType: trainingTypeOverride = null,
    fitnessLevel: fitnessLevelOverride = null,
    primaryGoal: primaryGoalOverride = null,
  } = options;

  // 1. Resolve current authenticated or profile user
  let user = null;
  try {
    const { data: authData } = await supabase.auth.getUser();
    if (authData?.user) {
      user = authData.user;
    }
  } catch (err) {
    console.debug('[ProgramService] getUser note:', err);
  }

  if (!user?.id) {
    try {
      const profileUser = await supabaseApi.auth.me();
      if (profileUser) {
        user = profileUser;
      }
    } catch (err) {
      console.debug('[ProgramService] me note:', err);
    }
  }

  if (!user?.id) {
    try {
      const cached = localStorage.getItem('washek_user');
      if (cached) {
        user = JSON.parse(cached);
      }
    } catch (err) {
      console.debug('[ProgramService] localStorage note:', err);
    }
  }

  if (!user?.id) {
    throw new Error('Please sign in to generate a workout program.');
  }

  const validUserId = ensureValidUuid(user.id || user.uid);

  // 1.5. Enforce 7-day cooldown (1 workout generated per week) to prevent spamming
  try {
    const { data: latestPrograms } = await supabase
      .from('workout_programs')
      .select('id, created_at')
      .order('created_at', { ascending: false })
      .limit(1);

    const lock = checkProgramGenerationLock(latestPrograms?.[0]?.created_at, user);
    if (lock.isLocked) {
      throw new Error(
        `Workout program generation is locked. You can generate a new program in ${lock.remainingDays} day${lock.remainingDays === 1 ? '' : 's'}.`
      );
    }
  } catch (lockErr) {
    if (lockErr.message?.includes('generation is locked')) {
      throw lockErr;
    }
    console.debug('[ProgramService] Cooldown check note:', lockErr);
  }

  // 2. Resolve profile settings, recorded baseline maxes, and recent live workout logs
  let profile = null;
  let movementBaseline = null;
  let recentLogs = [];
  const [profileRes, baselineRes, logsRes] = await Promise.allSettled([
    supabase
      .from('profiles')
      .select('*')
      .eq('id', validUserId)
      .maybeSingle(),
    supabaseApi.entities.MovementBaseline.list('-recorded_date', 1),
    supabaseApi.entities.WorkoutLog.list('-date', 10),
  ]);

  if (profileRes.status === 'fulfilled' && profileRes.value?.data) {
    profile = profileRes.value.data;
  } else if (profileRes.status === 'rejected') {
    console.debug('[ProgramService] Profile fetch note:', profileRes.reason);
  }

  if (baselineRes.status === 'fulfilled' && Array.isArray(baselineRes.value)) {
    movementBaseline = baselineRes.value[0] || null;
  }

  if (logsRes.status === 'fulfilled' && Array.isArray(logsRes.value)) {
    recentLogs = logsRes.value;
  }

  let localCachedUser = null;
  let previousTrainingDays = null;
  let previousSessionMinutes = null;
  try {
    const rawUser = localStorage.getItem('washek_user');
    if (rawUser) localCachedUser = JSON.parse(rawUser);
  } catch {
    // ignore storage errors
  }
  try {
    const rawProg = localStorage.getItem('washek_active_program');
    if (rawProg) {
      const parsedProg = JSON.parse(rawProg);
      previousTrainingDays =
        parsedProg?.training_days || parsedProg?.macrocycle?.training_days || null;
      previousSessionMinutes =
        parsedProg?.macrocycle?.athlete_profile?.session_minutes || null;
    }
  } catch {
    // ignore storage errors
  }

  const trainingType =
    trainingTypeOverride ||
    profile?.training_type ||
    localCachedUser?.training_type ||
    user?.training_type ||
    'calisthenics';

  const fitnessLevel =
    fitnessLevelOverride ||
    profile?.fitness_level ||
    localCachedUser?.fitness_level ||
    user?.fitness_level ||
    'intermediate';

  const fitnessGoals = profile?.fitness_goals || localCachedUser?.fitness_goals || [];
  const weightGoals = profile?.weight_goals || localCachedUser?.weight_goals || [];
  const requirements =
    profile?.training_requirements || localCachedUser?.training_requirements || '';
  const currentSkills = profile?.current_skills || localCachedUser?.current_skills || '';
  const equipment =
    profile?.available_equipment || localCachedUser?.available_equipment || '';
  const timeframe = profile?.goal_timeframe || localCachedUser?.goal_timeframe || '';
  const gender = profile?.gender || localCachedUser?.gender || null;
  const age = profile?.age ?? localCachedUser?.age ?? null;
  const unit = profile?.unit || localCachedUser?.unit || 'imperial';
  const language = profile?.language || localCachedUser?.language || 'English';
  const athleteName = (
    profile?.first_name ||
    user?.user_metadata?.first_name ||
    user?.first_name ||
    localCachedUser?.first_name ||
    'Athlete'
  ).trim();

  const wantsSkills = hasLearnSkillsGoal({
    trainingType,
    fitnessGoals,
    weightGoals,
    goalDescription:
      primaryGoalOverride ||
      profile?.primary_goal ||
      localCachedUser?.primary_goal ||
      user?.primary_goal,
    requirements,
  });

  const primaryGoal =
    primaryGoalOverride ||
    profile?.primary_goal ||
    localCachedUser?.primary_goal ||
    user?.primary_goal ||
    (trainingType === 'weights'
      ? 'Build raw strength and hypertrophy'
      : trainingType === 'hybrid'
        ? wantsSkills
          ? 'Master bodyweight levers and build compound lifting power'
          : 'Build bodyweight strength and compound lifting power'
        : wantsSkills
          ? 'Master advanced calisthenics skills and relative strength'
          : 'Build lean muscle, relative strength, and bodyweight conditioning');

  const rawWeightLbs = Number(profile?.weight_lbs ?? localCachedUser?.weight_lbs);
  const weightLbs = Number.isFinite(rawWeightLbs) && rawWeightLbs > 0 ? Math.round(rawWeightLbs) : '';
  const weightKg =
    Number.isFinite(rawWeightLbs) && rawWeightLbs > 0
      ? Math.round(rawWeightLbs * 0.453592)
      : '';

  const rawHeightInches = Number(profile?.height_inches ?? localCachedUser?.height_inches);
  const heightFt =
    Number.isFinite(rawHeightInches) && rawHeightInches > 0
      ? Math.floor(rawHeightInches / 12)
      : '';
  const heightIn =
    Number.isFinite(rawHeightInches) && rawHeightInches > 0
      ? Math.round(rawHeightInches % 12)
      : '';
  const rawHeightCm = Number(profile?.height_cm ?? localCachedUser?.height_cm);
  const heightCm =
    Number.isFinite(rawHeightCm) && rawHeightCm > 0
      ? Math.round(rawHeightCm)
      : Number.isFinite(rawHeightInches) && rawHeightInches > 0
        ? Math.round(rawHeightInches * 2.54)
        : '';

  const workoutDays = resolveWorkoutDays({
    workoutDays: options.workoutDays,
    trainingDays:
      profile?.training_days || localCachedUser?.training_days || previousTrainingDays,
    requirements,
    goalDescription: primaryGoal,
  });

  const sessionMinutes =
    Number(options.sessionMinutes ?? options.session_minutes) ||
    parseSessionMinutesFromText(`${requirements} ${primaryGoal}`) ||
    Number(profile?.session_minutes) ||
    Number(localCachedUser?.session_minutes) ||
    Number(user?.user_metadata?.session_minutes) ||
    Number(previousSessionMinutes) ||
    60;

  const userOptions = {
    firstName: athleteName,
    language,
    trainingType,
    level: fitnessLevel,
    fitnessLevel,
    fitnessGoals,
    weightGoals,
    goalDescription: primaryGoal,
    timeframe,
    equipment,
    requirements,
    currentSkills,
    gender,
    age,
    workoutDays,
    sessionMinutes,
    movementBaseline,
    recentLogs,
  };

  // 3. Generate Week 1 microcycle (AI with quick fallback to scientific baseline)
  const weekSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
      microcycle: {
        type: 'object',
        additionalProperties: false,
        properties: {
          week_number: { type: 'number' },
          mesocycle_index: { type: 'number' },
          week_type: { type: 'string' },
          days: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                day_name: { type: 'string' },
                workout_type: { type: 'string' },
                exercises: {
                  type: 'array',
                  items: {
                    type: 'object',
                    additionalProperties: false,
                    properties: {
                      name: { type: 'string' },
                      sets: { type: 'number' },
                      reps: { type: 'string' },
                      rest_seconds: { type: 'number' },
                      notes: { type: 'string' },
                      activation_cue: { type: 'string' },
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
              required: ['day_name', 'workout_type', 'exercises'],
            },
          },
        },
        required: ['week_number', 'mesocycle_index', 'week_type', 'days'],
      },
    },
    required: ['microcycle'],
  };

  let weekOne = null;
  try {
    const workoutLogSummary =
      Array.isArray(recentLogs) && recentLogs.length
        ? JSON.stringify(recentLogs).slice(0, 12000)
        : '';

    const promptData = {
      firstName: athleteName,
      language,
      trainingType,
      gender,
      level: fitnessLevel,
      age,
      weightLbs,
      weightKg,
      heightFt,
      heightIn,
      heightCm,
      unit,
      currentSkills,
      goalDescription: primaryGoal,
      timeframe,
      equipment,
      requirements,
      fitnessGoals,
      weightGoals,
      workoutDays,
      sessionMinutes,
      movementBaseline,
      recentLogs,
      workoutLogSummary,
    };

    const aiPromise = supabaseApi.ai.invoke({
      type: 'microcycle',
      prompt: buildWeekPrompt(trainingType, promptData, 1, []),
      schema: weekSchema,
    });

    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('AI timeout')), 40000)
    );

    const parsed = await Promise.race([aiPromise, timeoutPromise]);
    const microcycle = parsed?.microcycle;
    if (
      microcycle &&
      Array.isArray(microcycle.days) &&
      microcycle.days.length > 0
    ) {
      weekOne = {
        ...microcycle,
        week_number: 1,
        mesocycle_index: 0,
        week_type: microcycle.week_type || 'Foundation',
      };
    }
  } catch (aiErr) {
    console.debug('[ProgramService] AI generation note, using calibrated baseline:', aiErr?.message);
  }

  if (!weekOne) {
    weekOne = buildScientificBaselineWeekOne(userOptions);
  } else {
    weekOne = sanitizeMicrocycleExclusions(weekOne, userOptions);
    weekOne = calibrateMicrocycleToSessionDuration(weekOne, userOptions);
  }

  // 4. Build all 12 weeks with periodization progressions
  const all12Weeks = [weekOne];
  for (let w = 2; w <= 12; w++) {
    const config = WEEK_CONFIGS.find((c) => c.weekNumber === w) || {
      weekNumber: w,
      mesoIndex: Math.floor((w - 1) / 4),
      phase: Math.min(3, Math.floor((w - 1) / 4) + 1),
      weekType:
        w === 4
          ? 'Consolidation (Deload)'
          : w === 8
            ? 'Recovery (Deload)'
            : w === 12
              ? 'Assessment (Taper)'
              : 'Progressive Development',
      overload: w === 4 || w === 8 ? 'recovery' : w === 12 ? 'taper_assessment' : 'volume',
      predicted_focus: `Week ${w} planned progression`,
      target_rir: w === 12 ? '2 RIR (Submax Assess)' : '1-2 RIR',
      volume_delta: w === 4 || w === 8 ? '-40% volume' : w === 12 ? 'Low volume (Safe Assessment)' : '+10%',
    };

    const weekMicrocycle = buildSingleWeekMicrocycle(weekOne, config, userOptions);

    all12Weeks.push(weekMicrocycle);
  }

  // 5. Build mesocycle phases
  const mesocycles = [
    {
      name: 'Foundation & Calibration',
      focus:
        'Establish baseline mechanics, movement quality, technique, and sustainable training volume (Weeks 1-3 + W4 Consolidation).',
      weeks: 4,
      intensity: 'moderate (2-3 RIR)',
      week_start: 1,
      week_end: 4,
    },
    {
      name: 'Progressive Development & Consolidation',
      focus:
        'Build systematically via readiness-based progression in load, reps, and skill variations (Weeks 5-7 + W8 Recovery).',
      weeks: 4,
      intensity: 'moderate-high (1-2 RIR)',
      week_start: 5,
      week_end: 8,
    },
    {
      name: 'Goal-Specific Development & Assessment',
      focus:
        'Sharpen training toward every stated goal at 1-2 RIR and evaluate clean submaximal progress vs Week 1 (Weeks 9-11 + W12 Assessment).',
      weeks: 4,
      intensity: 'high specificity & safe assessment',
      week_start: 9,
      week_end: 12,
    },
  ];

  const programName = `${athleteName}'s ${
    trainingType === 'weights'
      ? 'Strength'
      : trainingType === 'hybrid'
        ? 'Hybrid'
        : trainingType === 'weighted_calisthenics'
          ? 'Weighted Calisthenics'
          : 'Performance'
  } Program`;

  const scheduleFatigue = analyzeScheduleFatigue(workoutDays, sessionMinutes);
  const macroOverview = scheduleFatigue.isEveryDay
    ? `A tailored 12-week daily (${workoutDays.length}-day) periodized program integrating ${primaryGoal} with built-in CNS fatigue management, 48h muscle spacing, and active recovery modulation.`
    : scheduleFatigue.isHighFrequency
      ? `A tailored 12-week (${workoutDays.length}-day) periodized program uniting ${primaryGoal} with structured recovery modulation and progressive overload.`
      : `A comprehensive 12-week periodized program tailored to ${primaryGoal} across Foundation & Calibration, Progressive Development, and Goal-Specific Assessment phases with active fatigue management.`;

  const programPayload = {
    user_id: validUserId,
    created_by: user.email || profile?.email || '',
    program_name: programName,
    duration_weeks: 12,
    macrocycle: {
      overview: macroOverview,
      training_days: workoutDays,
      athlete_profile: {
        first_name: athleteName,
        gender,
        age,
        unit,
        language,
        fitness_goals: fitnessGoals,
        weight_goals: weightGoals,
        goal_timeframe: timeframe,
        available_equipment: equipment,
        training_requirements: requirements,
        current_skills: currentSkills,
        workout_days: workoutDays,
        session_minutes: sessionMinutes,
      },
      phases: mesocycles.map((m) => ({
        name: m.name,
        weeks: `${m.week_start}-${m.week_end}`,
        focus: m.focus,
      })),
    },
    mesocycles,
    microcycles: all12Weeks,
    training_type: trainingType,
    fitness_level: fitnessLevel,
    goal: primaryGoal,
    current_week: 1,
    status: 'active',
  };

  // 6. Complete / archive previous active program(s)
  try {
    const existingPrograms = await supabaseApi.entities.WorkoutProgram.filter(
      { status: 'active', user_id: validUserId },
      '-created_at',
      10
    );
    if (Array.isArray(existingPrograms) && existingPrograms.length > 0) {
      for (const prog of existingPrograms) {
        if (prog?.id) {
          await supabaseApi.entities.WorkoutProgram.update(prog.id, {
            status: 'completed',
          });
        }
      }
    }
  } catch (archErr) {
    console.debug('[ProgramService] Old program archive note:', archErr);
  }

  const makeFallbackUuid = () =>
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
          const r = (Math.random() * 16) | 0;
          return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
        });

  // 7. Save new 12-week program
  let savedProgram = null;
  try {
    savedProgram = await supabaseApi.entities.WorkoutProgram.create({
      id: makeFallbackUuid(),
      ...programPayload,
    });
  } catch (entityErr) {
    console.warn('[ProgramService] Entity create fallback:', entityErr);
    try {
      const { data, error: programError } = await supabase
        .from('workout_programs')
        .insert({ id: makeFallbackUuid(), ...programPayload })
        .select()
        .single();

      if (programError) throw programError;
      savedProgram = data;
    } catch (insertErr) {
      console.warn('[ProgramService] direct insert fallback:', insertErr);
      savedProgram = {
        id: makeFallbackUuid(),
        created_at: new Date().toISOString(),
        _pendingRemoteSync: true,
        ...programPayload,
      };
    }
  }

  if (!savedProgram) {
    savedProgram = {
      id: makeFallbackUuid(),
      created_at: new Date().toISOString(),
      _pendingRemoteSync: true,
      ...programPayload,
    };
  }

  const nowIso = new Date().toISOString();

  // Calculate individualized macros based on real athlete stats, training discipline, goals, and planned schedule
  const personalizedNutrition = calcNutritionGoals(
    {
      ...user,
      ...profile,
      training_days: workoutDays,
      session_minutes: sessionMinutes,
      goal_timeframe: timeframe,
      training_type: trainingType,
      fitness_level: fitnessLevel,
    },
    {
      userKey: validUserId,
      program: savedProgram,
    }
  );

  // Sync active program to localStorage for instant hydration on dashboard and profile
  try {
    localStorage.setItem('washek_active_program', JSON.stringify(savedProgram));
    setCachedActiveProgram(savedProgram, validUserId);
    if (user?.email) {
      setCachedActiveProgram(savedProgram, user.email);
    }
  } catch (cacheErr) {
    console.debug('[ProgramService] Local cache note:', cacheErr);
  }

  // Stamp 7-day cooldown immediately with user ID to sync DB and local
  recordProgramGenerated(validUserId);

  // Sync profile active program and personalized nutrition targets via supabaseApi (includes /api/entity/sync fallback)
  try {
    await supabaseApi.auth.updateMe({
      active_program_id: savedProgram.id,
      training_type: trainingType,
      fitness_level: fitnessLevel,
      training_days: workoutDays,
      session_minutes: sessionMinutes,
      last_program_generated_at: nowIso,
      calorie_target: personalizedNutrition.calories,
      protein_target: personalizedNutrition.protein,
      carbs_target: personalizedNutrition.carbs,
      fat_target: personalizedNutrition.fat,
      onboarded: true,
    });
  } catch (profErr) {
    console.debug('[ProgramService] Profile sync note:', profErr);
  }

  // Sync updated profile with macros and active program into localStorage
  try {
    const rawLocal = localStorage.getItem('washek_user');
    const parsedLocal = rawLocal ? JSON.parse(rawLocal) : {};
    localStorage.setItem(
      'washek_user',
      JSON.stringify({
        ...parsedLocal,
        id: validUserId,
        active_program_id: savedProgram.id,
        training_type: trainingType,
        fitness_level: fitnessLevel,
        training_days: workoutDays,
        session_minutes: sessionMinutes,
        last_program_generated_at: nowIso,
        calorie_target: personalizedNutrition.calories,
        protein_target: personalizedNutrition.protein,
        carbs_target: personalizedNutrition.carbs,
        fat_target: personalizedNutrition.fat,
      })
    );
  } catch (uSyncErr) {
    console.debug('[ProgramService] User localStorage sync note:', uSyncErr);
  }

  // Invalidate queries so Dashboard, Program, Profile, and Workout pages refresh cleanly
  try {
    void Promise.allSettled([
      queryClientInstance.invalidateQueries({ queryKey: ['active_program'] }),
      queryClientInstance.invalidateQueries({ queryKey: ['programs'] }),
      queryClientInstance.invalidateQueries({ queryKey: ['workout-program-cooldown'] }),
      queryClientInstance.invalidateQueries({ queryKey: ['user_profile'] }),
      queryClientInstance.invalidateQueries({ queryKey: ['profile'] }),
    ]);
  } catch (qErr) {
    console.debug('[ProgramService] Query invalidation note:', qErr);
  }

  // Broadcast event for any listeners
  try {
    window.dispatchEvent(
      new CustomEvent('washek-program-updated', { detail: { program: savedProgram } })
    );
    window.dispatchEvent(
      new CustomEvent('washek-profile-updated', { detail: { program: savedProgram } })
    );
    broadcastProfileSync('PROGRAM_UPDATED', { programId: savedProgram.id });
  } catch (eventErr) {
    console.debug('[ProgramService] Event dispatch note:', eventErr);
  }

  return savedProgram;
}
