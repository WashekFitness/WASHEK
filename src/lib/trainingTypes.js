import { hasLearnSkillsGoal } from './programExclusions.js';
import {
  resolveWorkoutDays,
  analyzeScheduleFatigue,
  parseOnboardingPreferences,
  computeSessionVolumeTarget,
} from './workoutSchedule.js';
import { buildAiCalibrationDirective } from './athleteCalibration.js';

// Training type configurations
export const TRAINING_TYPES = [
  {
    value: 'calisthenics',
    label: 'Calisthenics',
    iconName: 'PersonStanding',
    desc: 'Bodyweight training focused on mastering skills like muscle-ups, handstands, planches, and levers. Progressive overload through harder variations, not added weight.',
    hasSkills: true,
    hasLevel: true,
    hasTimeframe: true,
    hasWeightGoals: false,
  },
  {
    value: 'weighted_calisthenics',
    label: 'Weighted Calisthenics',
    iconName: 'Dumbbell',
    desc: 'Bodyweight movements with added weight (dip belt, weighted vest) to build raw strength and push past plateaus. Combines skill work with loaded progressions for faster gains.',
    hasSkills: true,
    hasLevel: true,
    hasTimeframe: true,
    hasWeightGoals: false,
  },
  {
    value: 'weights',
    label: 'Weight Training',
    iconName: 'Trophy',
    desc: 'Traditional gym training with free weights, cables, and machines. Build muscle, strength, and aesthetics through progressive overload with iron. No skill work — pure hypertrophy and strength.',
    hasSkills: false,
    hasLevel: false,
    hasTimeframe: false,
    hasWeightGoals: true,
  },
  {
    value: 'hybrid',
    label: 'Hybrid Training',
    iconName: 'Layers',
    desc: 'The best of both worlds. Calisthenics skill work first when your CNS is fresh, then weight training at the end for maximal muscle growth. Weights are chosen to accelerate your calisthenics goals too.',
    hasSkills: true,
    hasLevel: true,
    hasTimeframe: true,
    hasWeightGoals: true,
  },
];

export const CALISTHENICS_GOALS = [
  { value: 'gain_muscle', label: 'Gain Muscle', iconName: 'Dumbbell' },
  { value: 'lose_weight', label: 'Lose Weight', iconName: 'Scale' },
  { value: 'get_stronger', label: 'Get Stronger', iconName: 'Trophy' },
  { value: 'improve_endurance', label: 'Improve Endurance', iconName: 'Wind' },
  { value: 'learn_skills', label: 'Learn Skills', iconName: 'Target' },
  { value: 'general_health', label: 'General Health', iconName: 'Heart' },
  { value: 'body_recomp', label: 'Body Recomp', iconName: 'PersonStanding' },
];

export const WEIGHT_GOALS = [
  { value: 'muscle_growth', label: 'Muscle Growth', iconName: 'Dumbbell' },
  { value: 'lose_weight', label: 'Lose Weight', iconName: 'Scale' },
  { value: 'gain_strength', label: 'Gain Strength', iconName: 'Trophy' },
  { value: 'body_recomp', label: 'Body Recomp', iconName: 'PersonStanding' },
  { value: 'aesthetics', label: 'Aesthetics', iconName: 'Flame' },
  { value: 'improve_endurance', label: 'Improve Endurance', iconName: 'Wind' },
  { value: 'general_health', label: 'General Health', iconName: 'Heart' },
];

// ------------------------------------------------------------
// Helper functions
// ------------------------------------------------------------

function buildAthleteProfile(data = {}) {
  const {
    firstName,
    gender,
    level,
    age,
    weightLbs,
    weightKg,
    heightFt,
    heightIn,
    heightCm,
    unit,
  } = data;

  let heightStr = '?';
  if (unit === 'metric') {
    if (heightCm) {
      heightStr = `${Math.round(Number(heightCm))}cm`;
    } else if (heightFt && !heightIn) {
      heightStr = `${Math.round(Number(heightFt))}cm`;
    } else if (heightFt || heightIn) {
      const totalInches = (Number(heightFt) || 0) * 12 + (Number(heightIn) || 0);
      if (totalInches > 0) heightStr = `${Math.round(totalInches * 2.54)}cm`;
    }
  } else if (heightFt || heightIn) {
    heightStr = `${heightFt || '?'}'${heightIn || 0}"`;
  } else if (heightCm) {
    const totalInches = Math.round(Number(heightCm) / 2.54);
    heightStr = `${Math.floor(totalInches / 12)}'${totalInches % 12}"`;
  }

  let weightStr = '?';
  if (unit === 'metric') {
    if (weightKg) {
      weightStr = `${Math.round(Number(weightKg))}kg`;
    } else if (weightLbs) {
      weightStr = `${Math.round(Number(weightLbs))}kg`;
    }
  } else if (weightLbs) {
    weightStr = `${Math.round(Number(weightLbs))}lbs`;
  } else if (weightKg) {
    weightStr = `${Math.round(Number(weightKg) / 0.453592)}lbs`;
  }

  const namePart = firstName ? `${firstName} — ` : '';
  return `ATHLETE: ${namePart}${gender || 'unspecified'}${
    level ? `, ${level} level` : ''
  }, age ${age || '?'}, ${weightStr}, ${heightStr}`;
}

function buildGenderRules(gender) {
  const baseFairness =
    'Calibrate volume, intensity, exercise selection, and split strictly to this individual\'s actual ability, training experience, demonstrated strength, movement quality, recovery capacity, available equipment, and goals — NEVER apply gender stereotypes or predetermined set/rep caps. Neither men nor women receive automatically harder or easier programming.';

  if (gender === 'male') {
    return `${baseFairness} For male athletes, consider sex-related physiological factors only where individually relevant, never as a proxy for starting ability.`;
  }

  if (gender === 'female') {
    return `${baseFairness} For female athletes, consider sex-related physiological factors where individually relevant (and hormonal-cycle considerations only when the athlete explicitly provides relevant information and wants them incorporated), never as a proxy for starting ability.`;
  }

  return baseFairness;
}

function normalizeGoalList(value) {
  if (Array.isArray(value)) {
    return value.map((item) => String(item || '').trim()).filter(Boolean);
  }
  if (typeof value === 'string' && value.trim()) {
    const cleaned = value.trim();
    if (cleaned.startsWith('[')) {
      try {
        const parsed = JSON.parse(cleaned);
        if (Array.isArray(parsed)) {
          return parsed.map((item) => String(item || '').trim()).filter(Boolean);
        }
      } catch {
        // Treat non-JSON text as a comma/semicolon-separated list.
      }
    }
    return cleaned.split(/[,;\n]+/).map((item) => item.trim()).filter(Boolean);
  }
  return [];
}

function buildGoalAllocationDirective(data = {}, wantsSkills = true) {
  const fitnessGoals = normalizeGoalList(data.fitnessGoals ?? data.fitness_goals);
  const weightGoals = normalizeGoalList(data.weightGoals ?? data.weight_goals);
  const tokens = [...fitnessGoals, ...weightGoals].map((goal) => goal.toLowerCase());
  const currentSkillsText = String(data.currentSkills || data.current_skills || '').toLowerCase();
  const currentSkillsAreAnActiveGoal = /\b(?:want(?:s)?\s+to|trying\s+to|working\s+(?:toward|towards|on)|learning|learn|improve|master|achieve|develop|progress(?:ing)?\s+to)\b/.test(currentSkillsText);
  const freeText = [
    data.goalDescription,
    data.primary_goal,
    data.goal,
    data.requirements,
    data.training_requirements,
    currentSkillsAreAnActiveGoal ? currentSkillsText : '',
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  const combined = `${tokens.join(' ')} ${freeText}`;
  const identifiedGoals = [];

  if (/\b(?:gain_muscle|muscle_growth|build_muscle|hypertrophy|aesthetics|body_recomp|recomp|muscle)\b/.test(combined)) {
    identifiedGoals.push('Hypertrophy / physique: use goal-relevant resistance patterns and sustainable weekly volume, with measurable rep/load/variation progression.');
  }
  if (/\b(?:get_stronger|gain_strength|strength|power|stronger|powerlifting)\b/.test(combined)) {
    identifiedGoals.push('Strength: prioritize the most specific compound or high-force movements while fresh, with appropriate 1–3 RIR, adequate rest, and measurable performance benchmarks.');
  }
  if (/\b(?:lose_weight|fat_loss|cut|lean\s+out|body_recomp|recomp)\b/.test(combined)) {
    identifiedGoals.push('Fat loss / body recomposition: preserve strength and lean tissue with resistance training and only the conditioning volume that fits recovery and the selected discipline.');
  }
  if (/\b(?:improve_endurance|endurance|stamina|cardio|conditioning|aerobic|work_capacity)\b/.test(combined)) {
    identifiedGoals.push('Endurance / work capacity: include a specific, measurable conditioning or muscular-endurance stimulus compatible with the chosen discipline and recovery budget.');
  }
  const specificSkillGoalPattern = /\b(?:muscle[\s-]*ups?|one[\s-]*arm\s+pull[\s-]*ups?|oap|handstands?|handstand[\s-]*push[\s-]*ups?|hspu|planche|front[\s-]*levers?|back[\s-]*levers?|human[\s-]*flags?|pistol\s+squats?|l[\s-]*sits?|v[\s-]*sits?|manna|iron[\s-]*cross|90[\s-]*degree[\s-]*(?:holds?|push[\s-]*ups?))\b/;
  const explicitSkillOptOut = /\b(?:no|skip|avoid|exclude|omit|without|do\s+not\s+want|don'?t\s+want|do\s+not\s+include|don'?t\s+include)\s+(?:(?:any|calisthenics|gymnastics)\s+)?skills?\b|\b(?:no|skip|avoid|exclude|omit|without|do\s+not\s+want|don'?t\s+want|do\s+not\s+include|don'?t\s+include)\s+(?:the\s+)?(?:muscle[\s-]*ups?|handstands?|planche|front[\s-]*levers?|back[\s-]*levers?|human[\s-]*flags?|l[\s-]*sits?|v[\s-]*sits?)\b/.test(freeText);
  const genericSkillGoal = tokens.some((goal) => ['learn_skills', 'learn skills', 'skill_development'].includes(goal));
  const explicitSkillGoal = specificSkillGoalPattern.test(freeText) && !explicitSkillOptOut;
  if (wantsSkills || genericSkillGoal || explicitSkillGoal) {
    if (String(data.trainingType || data.training_type || '').toLowerCase() === 'weights') {
      identifiedGoals.push('Skill-related objective under weightlifting-only discipline: preserve the exact requested skill goal in the goal inventory and develop only compatible weightlifting strength prerequisites (such as relevant pulling, pressing, shoulder/scapular, trunk, and grip capacity). Do NOT add direct calisthenics/gymnastics skill exercises that violate the selected weightlifting discipline; clearly recognize that direct skill practice would require a different training discipline.');
    } else {
      identifiedGoals.push('Skill acquisition: practice the exact requested skills at the athlete’s demonstrated level; when a target is beyond current ability, use a specific prerequisite → intermediate → target pathway.');
    }
  }
  if (/\b(?:core|abs?|abdominals?|midsection|trunk)\b/.test(combined)) {
    identifiedGoals.push('Core: program progressive, goal-relevant trunk work and track hold duration, repetitions, control, or load.');
  }
  if (/\b(?:mobility|flexibility|general_health|health|longevity|posture|balance)\b/.test(combined)) {
    identifiedGoals.push('Mobility / balance / general health: include targeted mobility, balance, joint-capacity, or movement-quality work only where it matches the user’s stated goal and constraints.');
  }

  const rawGoalInventory = [...fitnessGoals, ...weightGoals];
  const individualGoalText = [data.goalDescription, data.primary_goal, data.goal]
    .filter(Boolean)
    .map((value) => String(value).trim())
    .filter(Boolean);
  const inventoryLines = [
    ...rawGoalInventory.map((goal) => `- ${goal}`),
    ...individualGoalText.map((goal) => `- User-written goal: ${goal}`),
  ];

  if (identifiedGoals.length === 0) {
    identifiedGoals.push('Use the user’s exact goal wording to identify the intended outcome; do not replace it with a generic fitness objective.');
  }

  return `── COMPLETE GOAL INVENTORY & FULFILLMENT MANDATE (NON-NEGOTIABLE) ──
USER-PROVIDED GOAL INVENTORY (preserve every item; do not merge away distinct goals):
${inventoryLines.length ? inventoryLines.join('\n') : '- No structured goal list supplied; interpret the user-written goal information below.'}
${individualGoalText.length ? `USER-WRITTEN GOAL DETAILS:\n${individualGoalText.join('\n')}` : ''}
Identify EVERY distinct objective expressed in the complete onboarding information, including the exact goal inventory above, requirements, preferences, and written details. Do not treat the category examples below as a replacement for the user's actual goals.
${identifiedGoals.map((goal, index) => `${index + 1}. ${goal}`).join('\n')}
- Every objective must be represented by specific exercises or training methods in the actual weekly workouts, with an appropriate weekly dose, measurable progression, and a place in the 12-week plan.
- Never claim goal coverage because a goal appears in a summary. Verify that the actual exercises provide a relevant stimulus.
- If objectives compete for time or recovery, distribute the available safe workload deliberately; do not silently omit one and do not exceed the weekly muscle-set cap to force it in.
- For goals beyond current ability, prescribe the progression from the athlete's actual present level. Do not prescribe the target skill prematurely and do not regress an already demonstrated ability without a specific safety, pain, recovery, or technique reason.
- Keep exercise selection specific to the chosen training discipline and available equipment.
- If information is ambiguous or incomplete, state no invented capability or measurement; make conservative decisions only where necessary for safe programming.`;
}

function buildContext(data = {}, wantsSkills = true) {
  const {
    currentSkills,
    goalDescription,
    timeframe,
    equipment,
    requirements,
    fitnessGoals,
    weightGoals,
    trainingType,
    language,
    previousWeekSummary,
    workoutLogSummary,
  } = data;

  const workoutDays = resolveWorkoutDays(data);
  const prefs = parseOnboardingPreferences(data);
  const scheduleFatigue = analyzeScheduleFatigue(workoutDays, prefs.sessionMinutes, {
    level: data.level,
    age: data.age,
    highFatigue: data.highFatigue,
  });
  const volumeTarget = computeSessionVolumeTarget({
    sessionMinutes: prefs.sessionMinutes,
    level: data.level,
    age: data.age,
    scheduleFatigue,
    highFatigue: data.highFatigue,
  });
  const strengthHypertrophyGoalText = [
    ...fitnessGoals,
    ...weightGoals,
    data.goalDescription || '',
    data.primary_goal || '',
    data.goal || '',
    data.requirements || '',
    data.training_requirements || '',
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
    .replace(/\bmuscle[\s_-]*up\b/g, ' ')
    .replace(/[_-]+/g, ' ');
  const hasStrengthHypertrophyGoal = /\b(?:strength|stronger|hypertroph\w*|muscle\s*(?:gain|growth|mass|building)|(?:gain|build|grow|increase|add)\s+(?:lean\s+)?muscle|body\s+recomp(?:osition)?|recomposition|powerlifting)\b/i.test(strengthHypertrophyGoalText);
  const parts = [buildAthleteProfile(data)];

  parts.push(`TRAINING MODALITY: ${trainingType || 'calisthenics'}`);
  parts.push(
    `EXACT WORKOUT DAYS (${workoutDays.length} days/week): ${workoutDays.join(', ')}. You MUST create EXACTLY ${workoutDays.length} workout day(s) per week in chronological order, and each day_name MUST start with the exact weekday name (e.g., "${workoutDays[0]} - Upper Push Hypertrophy"). NEVER write "Day 1", "Day 2", etc. Respect the exact number of training days requested without adding or dropping days.`
  );

  const cRest = volumeTarget.compoundRestSeconds || 120;
  const sRest = volumeTarget.secondaryRestSeconds || 90;
  const aRest = volumeTarget.accessoryRestSeconds || 60;

  const sessionArchitectureGuide =
    volumeTarget.targetMinutes >= 135
      ? `5-BLOCK ATHLETIC MARATHON ARCHITECTURE FOR 2.5–3 HOUR (${volumeTarget.targetMinutes}-MIN) SESSIONS (INTENTIONAL REST, <=20 SETS/MUSCLE/WEEK):
- NEVER cram extra sets or failure volume into a long session! Use the athlete's ${Math.round((volumeTarget.targetMinutes / 60) * 10) / 10}-hour window intelligently: restore performance with longer rests on genuinely demanding work, then add distinct goal-specific/weak-point exercises only where recovery and weekly muscle caps allow. Use 3–6 min rests for demanding primary work; 6–8 min ONLY for explicitly near-maximal singles/doubles or exceptionally demanding high-skill work (480s absolute maximum); ordinary accessories stay around 60–120s. Include up to ${volumeTarget.maxExercises} purposeful, non-redundant exercises, but do not force the maximum count or fill time with redundant work. Keep hard resistance sets at or below ${volumeTarget.maxHardResistanceSets || volumeTarget.maxSets} per primary day and 20 effective sets per muscle/week, with 1–3 RIR:
  1. BLOCK 1 (Exercises 1–2 · Fresh CNS Priority): Primary skill progression (if Learn Skills is active, max 2 high-tendon skills/day) and/or top heavy compound lift (3–4 sets; typically 180–360s when demanding, 360–480s only for near-maximal singles/doubles or unusually taxing skill attempts; 1–2 RIR + thorough warm-up ramps).
  2. BLOCK 2 (Exercises 3–4 · Secondary Compound Strength & Volume): Two complementary multi-joint pressing/pulling/lower angles (3–4 sets each, ${sRest}–${Math.min(180, sRest + 30)}s rest, 1–2 RIR).
  3. BLOCK 3 (Exercises 5–7 · Targeted Hypertrophy & Unilateral Stabilizers): High-SFR isolations & unilateral work aligned with goals/lagging muscles (3 sets each, ${aRest}–${Math.min(105, aRest + 15)}s rest, 1–2 RIR).
  4. BLOCK 4 (Additional Exercises · Goal-Specific Support): Add distinct weak-point, secondary-goal, skill-prerequisite, or unilateral work only when it closes a real programming gap and the 20-set weekly muscle cap has room. Keep low-fatigue accessories/prehab/core at 60–120s rest and use only the sets needed.
  5. BLOCK 5 (Optional Conditioning / Mobility): Include ${volumeTarget.zone2Minutes || 45} min steady Zone-2 only when it supports the athlete's goals, health priorities, or conditioning balance. Do not use arbitrary cardio or mobility blocks solely to consume time.`
      : volumeTarget.targetMinutes >= 105
        ? `MULTI-BLOCK ARCHITECTURE FOR ~2-HOUR (${volumeTarget.targetMinutes}-MIN) SESSIONS (INTENTIONAL REST, <=20 SETS/MUSCLE/WEEK):
- Use the athlete's ~${volumeTarget.targetMinutes}-minute window efficiently: primary lifts/skills get the recovery they need (usually 2–4 min; 5–6 min for very demanding work; 6–8 min only for near-maximal singles/doubles or exceptionally taxing skill attempts, never over 480s). Accessories/prehab/core usually use 60–120s. Work toward the upper part of the time window by adding distinct exercises that address an actual stated goal or uncovered movement/muscle need, not duplicate filler; never exceed ${volumeTarget.maxHardResistanceSets || volumeTarget.maxSets} hard resistance sets/day or 20 effective sets/muscle/week:
  1. BLOCK 1 (Exercises 1–2 · Fresh CNS Priority): Primary skill progression (if Learn Skills is active, max 2 high-tendon skills/day) and/or heavy primary compound lift (3–4 sets; typically 180–300s rest, 360–480s only for truly near-maximal singles/doubles or exceptionally demanding skill attempts, 1–2 RIR).
  2. BLOCK 2 (Exercises 3–4 · Secondary Compound Strength & Volume): Complementary multi-joint angle (3–4 sets each, ${sRest}–${Math.min(180, sRest + 15)}s rest).
  3. BLOCK 3 (Exercises 5–7 · Targeted Hypertrophy, Unilateral & Weak-Point Work): High-SFR isolations & unilateral stabilizers aligned with goals/lagging muscles (3 sets each, ${aRest}–${Math.min(105, aRest + 15)}s rest).
  4. BLOCK 4 (Exercises 8–9 · Core Compression, Joint Prehab & Zone-2 Conditioning): Direct core work, scapular/rotator-cuff prehab, and ${volumeTarget.zone2Minutes || 25} min steady Zone-2 aerobic work (60–90s rest).`
        : volumeTarget.targetMinutes >= 68
          ? `STRUCTURED EXTENDED SESSION (~${volumeTarget.targetMinutes} MIN — OPTIMAL REST SCALING):
- Program ${volumeTarget.minExercises}–${volumeTarget.maxExercises} distinct, goal-relevant exercises with approximately ${volumeTarget.minSets}–${volumeTarget.maxHardResistanceSets || volumeTarget.maxSets} hard resistance sets max per primary day. Use 2–4 min on demanding primary compounds/skills, longer only when performance requires it (up to 8 min solely for near-maximal singles/doubles or exceptional skill demands), 2–3 min on secondary work, and 60–120s on accessories/prehab/core. Add supplementary work only for uncovered goals or genuine weak points and only when weekly caps/recovery allow.`
          : volumeTarget.targetMinutes >= 38
            ? `COMPLETE FOCUSED SESSION (~${volumeTarget.targetMinutes} MIN):
- Program ${volumeTarget.minExercises}–${volumeTarget.maxExercises} exercises totaling ~${volumeTarget.minSets}–${volumeTarget.maxSets} working sets per day: 1–2 primary compounds/skills (3–4 sets, ${cRest}–180s rest), 1–2 secondary compounds (3 sets, ${sRest}–120s rest), plus 1–2 hypertrophy/weak-point accessories and direct core/prehab (3 sets, ${aRest}–75s rest).`
            : volumeTarget.targetMinutes >= 26
              ? `TIME-EFFICIENT EXPRESS SESSION (~${volumeTarget.targetMinutes} MIN):
- Program ${volumeTarget.minExercises}–${volumeTarget.maxExercises} high-yield compound/antagonist exercises totaling ~${volumeTarget.minSets}–${volumeTarget.maxSets} sets with crisp ${cRest}–90s compound / ${aRest}s accessory rests so the athlete finishes smoothly inside ${volumeTarget.targetMinutes} minutes without sacrificing technique.`
              : `ULTRA-DENSE MICRO / SUPERSET EXPRESS SESSION (~${volumeTarget.targetMinutes} MIN):
- Program EXACTLY ${volumeTarget.minExercises}–${volumeTarget.maxExercises} maximum-bang-for-your-buck compound or antagonist-paired exercises totaling ${volumeTarget.minSets}–${volumeTarget.maxSets} sets (3 sets each, crisp ${cRest}–75s rest or alternating supersets). Zero fluff, zero long isolation queues so every single minute counts inside ${volumeTarget.targetMinutes} minutes!`;

  parts.push(
    `SESSION DURATION & WORKOUT VOLUME BUDGET (STRICT): The selected ${volumeTarget.targetMinutes} minutes is the athlete's available session window, not permission to add junk volume. In short sessions, prioritize the highest-value exercises and all stated goals as efficiently as possible; use only productive supersets/paired movements when they do not impair performance. For sessions of 45+ minutes, aim to use most of the available time (roughly 85–95%) when worthwhile by first assigning proper rest for performance, then adding distinct exercises for unmet goals, focus muscles, skill prerequisites, or weak points. As time windows rise through 105, 135, and 165+ minutes, allow the primary lifts more recovery (commonly 4–5 minutes for demanding work, 5–7 minutes for genuinely very heavy work, and up to 8 minutes ONLY for near-maximal singles/doubles or exceptional high-skill demands). The 8-minute value is an absolute ceiling, never a goal or default; accessories normally stay at 60–120 seconds. Add complementary movements in focused 1–2-set doses where weekly muscle headroom and recovery allow, rather than inflating sets on movements already covered. NEVER add sets solely to fill time, exceed 20 effective weekly sets for any muscle (including meaningful indirect overlap), exceed the daily volume ceiling, or rush necessary rest. If all relevant goals have adequate stimulus and no safe, non-redundant work remains, finish early instead of padding. Duration estimates must include warm-up, work, rest, transitions, skill practice, and cooldown.
${sessionArchitectureGuide}`
  );

  if (hasStrengthHypertrophyGoal && volumeTarget.targetMinutes >= 26 && volumeTarget.targetMinutes <= 35) {
    const minimumStrengthMovements = scheduleFatigue.daysPerWeek >= 5
      ? 1
      : scheduleFatigue.daysPerWeek === 4
        ? 2
        : Math.min(3, volumeTarget.minExercises);
    const minimumStrengthSets = scheduleFatigue.daysPerWeek >= 5
      ? 3
      : scheduleFatigue.daysPerWeek === 4
        ? 4
        : Math.min(7, volumeTarget.minSets);
    parts.push(`30–35 MINUTE STRENGTH / HYPERTROPHY STIMULUS CHECK (MANDATORY): Each primary strength or muscle-building workout must contain at least ${minimumStrengthMovements} distinct, purposeful progressive-resistance movements and at least ${minimumStrengthSets} real working sets, adjusted downward only by the athlete's explicit recovery, beginner, age, or high-fatigue constraints already reflected in the supplied target. Do NOT count warm-ups, mobility, stretching, joint prehab, rotator-cuff/scapular care, core-only drills, or cardio as one of those main resistance movements or working sets. Use complementary patterns and specific exercises that can be progressively overloaded through load, reps, range, leverage, or a harder variation. Keep the session inside the ${volumeTarget.targetMinutes}-minute cap; prefer the smallest number of high-value movements that meets the frequency-scaled floor; do not pad a split day. For 5–7-day schedules, a focused 1–3-movement/3-set primary day may be appropriate only as part of a split that includes the prescribed low-CNS recovery days and stays within the weekly volume and recovery limits. Keep primary sets at the prescribed RIR, avoid failure, and never add volume past the session, weekly muscle, injury, or recovery limits. If the equipment, training discipline, injury limits, or time budget genuinely cannot support the required dose, do not invent equipment or add junk work—leave the incompatibility visible for the quality gate rather than labeling the session complete.`);
  }

  if (scheduleFatigue.isEveryDay) {
    parts.push(
      `DAILY / 7-DAY-PER-WEEK ANTI-OVERTRAINING & RECOVERY ARCHITECTURE (CRITICAL): The athlete selected ALL 7 DAYS per week (every day, zero full rest days). You MUST engineer the split so they get strong stimulus while making overtraining mathematically impossible:
- NEVER schedule more than 3 consecutive high-CNS primary training days anywhere in the week (including Sunday -> Monday wrap-around!).
- NEVER hit the same primary muscle group heavily on consecutive calendar days — ALWAYS ensure 48–72 hours recovery between heavy sessions for chest, back, shoulders, quads, and hamstrings (including Sunday → Monday wrap-around!).
- NEVER place heavy spinal/axial loading (squats, deadlifts, heavy barbell rows, overhead barbell work) on back-to-back days, and cap high-tendon/CNS skills (planche, levers, muscle-up, squats, deadlifts) at max 2 per day.
- Cap hard resistance volume on primary days to ~${volumeTarget.minSets}–${volumeTarget.maxHardResistanceSets || volumeTarget.maxSets} hard sets max (compound sets <= ${scheduleFatigue.maxSetsPerCompound}, accessory sets <= ${scheduleFatigue.maxSetsPerAccessory}). In longer 75–180 min windows, use exercise-specific recovery (typically 2–4 min on demanding primary lifts, up to 8 min only when near-maximal work truly warrants it), then add distinct goal-relevant work only if weekly muscle and recovery caps permit. Add conditioning, core, or prehab only when it serves a stated goal or a real resilience need — NEVER extra sets/failure work just to fill time.
- Make 2 NON-CONSECUTIVE days (e.g. Day 4 / Thursday and Day 7 / Sunday, unless a user weekday directive reserves one of those days) LOW-CNS ACTIVE-RECOVERY, JOINT-CARE & ZONE-2 DAYS (2–3 RIR, zero failure, scapular/rotator-cuff/wrist/ankle mobility flows, light core stability, and ${volumeTarget.recoveryZone2Minutes || 40} min steady Zone-2 blood-flow conditioning so Sunday leaves the athlete fresh for Monday!).
- Enforce 1–2 RIR on primary training days (2 RIR for beginners or age 55+) and 2–3 RIR on Low-CNS recovery days.`
    );
  } else if (scheduleFatigue.isHighFrequency) {
    parts.push(
      `HIGH-FREQUENCY / CONSECUTIVE-DAY ANTI-OVERTRAINING ARCHITECTURE (CRITICAL): The athlete trains ${scheduleFatigue.daysPerWeek} days/week (up to ${scheduleFatigue.maxConsecutiveDays} consecutive days).
- Rotate muscle groups intelligently (e.g., Push / Pull / Legs / Low-CNS Conditioning / Upper / Posterior) so EVERY major muscle group gets 48–72 hours of recovery between heavy sessions (including week wrap-around into Monday), NEVER exceeding 3 consecutive high-CNS primary days.
- Cap hard resistance volume at ~${volumeTarget.minSets}–${volumeTarget.maxHardResistanceSets || volumeTarget.maxSets} sets per primary day (compound sets <= ${scheduleFatigue.maxSetsPerCompound}, accessory <= ${scheduleFatigue.maxSetsPerAccessory}, max 2 high-tendon/CNS skills/day). In longer sessions, allow 3–6 min rests for genuinely demanding work and up to 8 min only for near-maximal singles/doubles or exceptionally demanding skills; then use remaining time for unique exercises tied to uncovered goals/weak points, not repeated patterns, arbitrary prehab, or junk fatigue.
- Include at least one lower-CNS conditioning/mobility/core-focused session when 4+ consecutive days are scheduled, and keep compounds at 1–2 RIR (2 RIR for beginners or age 55+).`
    );
  } else {
    parts.push(
      `STIMULUS & RECOVERY BUDGET (${workoutDays.length} days/week): Guarantee sufficient hard stimulus (above MEV, 1–2 RIR on primary lifts; 2 RIR for beginners or age 55+) while capping hard resistance sets below MRV with >=48 hours between heavy hits on the same muscle group. Use the selected ~${volumeTarget.targetMinutes}-minute window efficiently: adequate exercise-specific rest, then distinct goal-specific supplementary work where safe; no junk volume, no arbitrary accessories, and no attempt to fill unused time after useful work is complete.`
    );
  }

  const directiveEntries = Object.entries(prefs.dayDirectives || {});
  if (directiveEntries.length > 0) {
    parts.push(
      `WEEKDAY-SPECIFIC USER DIRECTIVES (NON-NEGOTIABLE — MUST MATCH EXACT REQUESTED WEEKDAY):
${directiveEntries.map(([wd, dir]) => `- ${wd}: Program this exact day around "${dir.rawMatch || dir.category}" (category: ${dir.category}). Do NOT move or overwrite this focus to a different day.`).join('\n')}`
    );
  }

  const specialNeeds = [];
  if (prefs.specialGoals?.wantsBalance) {
    specialNeeds.push('Balance & proprioception (e.g. handstand alignment holds, single-leg balance/pistol control, Copenhagen/core stability)');
  }
  if (prefs.specialGoals?.wantsMobilityFlexibility) {
    specialNeeds.push('Dedicated mobility & flexibility work (90-90 hip flows, thoracic rotation, Cossack/end-range flexibility)');
  }
  if (prefs.specialGoals?.wantsCardioEndurance) {
    specialNeeds.push('Dedicated aerobic endurance / Zone-2 conditioning or work-capacity intervals');
  }
  if (prefs.specialGoals?.wantsCoreEverySession) {
    specialNeeds.push('Direct progressive core stability/compression exercise in every session');
  }
  if (specialNeeds.length > 0) {
    parts.push(`SPECIALTY TRAINING REQUIREMENTS DETECTED (MUST BE ACTIVELY PROGRAMMED): ${specialNeeds.join('; ')}.`);
  }

  if (scheduleFatigue.isBeginner || scheduleFatigue.isMasters45 || scheduleFatigue.isMasters55) {
    const capNotes = [];
    if (scheduleFatigue.isBeginner) capNotes.push('Beginner tier: cap compound sets <= 3, accessories <= 3, keep 2 RIR, lower MRV (~10 sets/muscle/week)');
    if (scheduleFatigue.isMasters55) capNotes.push('Masters 55+: scale weekly volume by ~20%, enforce 2 RIR, extra warm-up & joint care');
    else if (scheduleFatigue.isMasters45) capNotes.push('Masters 45+: scale weekly volume by ~12% and prioritize joint longevity');
    parts.push(`RECOVERY & AGE/LEVEL MODULATION: ${capNotes.join('; ')}.`);
  }

  if (data.highFatigue) {
    parts.push(
      `SYSTEMIC FATIGUE AUTOREGULATION ALERT (CRITICAL): Recent workout logs show elevated fatigue / high exertion across consecutive sessions. Reduce hard working volume by ~20% this week, hold 2-3 RIR (zero grinding), and prioritize higher rest periods and joint/CNS recovery.`
    );
  }

  if (currentSkills) {
    parts.push(`CURRENT SKILLS / CURRENT LIFTS & BASELINE: ${currentSkills}`);
  }
  parts.push(buildAiCalibrationDirective(data));

  const normalizedFitnessGoals = normalizeGoalList(fitnessGoals);
  const normalizedWeightGoals = normalizeGoalList(weightGoals);
  if (normalizedFitnessGoals.length) {
    parts.push(
      `SELECTED FITNESS GOALS: ${normalizedFitnessGoals.join(', ')}${goalDescription ? ` | Athlete goal details: ${goalDescription}` : ''}`
    );
  } else if (goalDescription) {
    parts.push(`GOALS: ${goalDescription}`);
  }

  if (normalizedWeightGoals.length) {
    parts.push(
      `WEIGHT TRAINING GOALS: ${normalizedWeightGoals.join(', ')}`
    );
  }

  parts.push(buildGoalAllocationDirective({ ...data, trainingType }, wantsSkills));

  if (trainingType !== 'weights' && !wantsSkills) {
    parts.push(
      `SKILLS POLICY (STRICT): The athlete did NOT choose "Learn Skills" as part of their goals. DO NOT include ANY calisthenics skill progressions, skill holds, or gymnastics skills in their workouts (NO handstands, handstand holds, handstand push-ups, muscle-ups, planches, planche leans, front levers, back levers, elbow levers, human flags, L-sits, V-sits, mannas, or frog stands). Focus 100% on muscle, strength, conditioning, and core exercises aligned with their chosen goals.`
    );
  }

  if (timeframe) {
    parts.push(`GOAL TIMEFRAME: ${timeframe} (Calibrate progression pacing and milestones to fit this timeline.)`);
  }

  parts.push(
    equipment
      ? `AVAILABLE EQUIPMENT (STRICT — EQUIPMENT ACCURACY LOCK): ${equipment}
- Verify EVERY SINGLE exercise can actually be executed with this exact listed equipment and matches TRAINING MODALITY (${trainingType || 'calisthenics'}).
- NEVER assume unlisted dumbbells, barbells, benches, resistance bands, cables, gymnastic rings, pull-up bars, dip bars, machines, or commercial gym access. Having access to "everything" or a full gym NEVER permits switching disciplines.`
      : `AVAILABLE EQUIPMENT (CONSERVATIVE COMPLIANCE LOCK): No extra equipment specified. Use only core, universally standard equipment inherent to ${trainingType || 'calisthenics'} — NEVER assume specialty machines, cables, rings, or bands unless explicitly listed.`
  );

  if (requirements) {
    parts.push(
      `REQUIREMENTS, INJURIES, PAIN & MOVEMENT EXCLUSIONS (NON-NEGOTIABLE): ${requirements}
- STRICT SAFETY RULE: If the athlete mentions ANYTHING that hurts, ANY injury, medical condition, discomfort, or ANY exercise/movement they say they can't do or want to avoid, DO NOT include that movement OR any biomechanically related exercise that stresses the painful/injured area anywhere in the program. Substitute safe, joint-friendly alternatives.
- PAIN & WARNING SIGNS: Never advise pushing through sharp pain, joint pain, unusual pain, dizziness, faintness, or chest pain; stop aggravating work and prioritize safety.`
    );
  } else {
    parts.push(
      `PAIN & WARNING SIGNS SAFETY RULE: Prioritize joint/tendon health (shoulders, elbows, wrists, knees, hips, ankles, spine) and never prescribe exercises or volumes that compromise technique or encourage training through sharp or joint pain.`
    );
  }

  if (language && language !== 'English') {
    parts.push(
      `PREFERRED LANGUAGE: Write coaching notes, workout focus titles, and activation cues in ${language}, while keeping the leading weekday name clear (e.g. "${workoutDays[0]} - ...").`
    );
  }

  if (previousWeekSummary) {
    parts.push(`PREVIOUS PROGRAMMED WEEK:\n${previousWeekSummary}`);
  }

  if (workoutLogSummary) {
    parts.push(`RECENT WORKOUT LOGS:\n${workoutLogSummary}`);
  }

  parts.push(
    `GENDER RULES: ${buildGenderRules(data.gender)}`
  );

  return parts.join('\n');
}

// ------------------------------------------------------------
// Shared output/schema instructions
// ------------------------------------------------------------

const OUTPUT_FORMAT = `OUTPUT: Generate ALL 12 microcycles. Each microcycle has week_number (1-12), mesocycle_index (0, 1, or 2), and days array matching the athlete's EXACT workout days. Each day has day_name (MUST start with the exact weekday name, e.g., "Monday - Upper Push Hypertrophy", NEVER "Day 1"), workout_type (Title Case label like "Upper Push Hypertrophy" or "Full Body Strength", never all lowercase), and exercises array. Each exercise has name, sets (number), reps (string like "5" or "8-10" or "6s hold"), rest_seconds (number), notes (coaching cue string), and activation_cue (concise activation and form cue string — see Hunter Stein method).`;

const SCHEMA_INSTRUCTION = `Respond as a JSON object with this structure:
{
  "program_name": string,
  "duration_weeks": number,
  "macrocycle": {
    "overview": string,
    "phases": [
      {
        "name": string,
        "weeks": string,
        "focus": string
      }
    ]
  },
  "mesocycles": [
    {
      "name": string,
      "focus": string,
      "weeks": number,
      "intensity": string,
      "week_start": number,
      "week_end": number
    }
  ],
  "microcycles": [
    {
      "week_number": number,
      "mesocycle_index": number,
      "week_type": string,
      "days": [
        {
          "day_name": string,
          "workout_type": string,
          "exercises": [
            {
              "name": string,
              "sets": number,
              "reps": string,
              "rest_seconds": number,
              "notes": string,
              "activation_cue": string
            }
          ]
        }
      ]
    }
  ]
}`;

// ------------------------------------------------------------
// Hunter Stein activation method
// ------------------------------------------------------------

const HUNTER_STEIN_METHOD = `── HUNTER STEIN ACTIVATION METHOD (MANDATORY — INTEGRATE INTO EVERY EXERCISE ALONGSIDE ALL OTHER METHODS) ──
This method layers ON TOP of all other methods (submax, periodization, progressive overload). It is about achieving perfect muscle activation while being maximally explosive and efficient — without ever breaking form. This accelerates progress by ensuring every rep trains the nervous system correctly.

CORE PRINCIPLES:
1. PRE-ACTIVATION: Before each primary movement, engage the target muscle group — mentally and physically "turn on" the right muscles before moving.
2. EXPLOSIVE CONCENTRIC: On the lifting/pushing/pulling phase, move with MAXIMUM intent and speed — even under heavy load. Recruits high-threshold motor units and builds rate of force development.
3. CONTROLLED ECCENTRIC (2-3s negative): Never let gravity do the work. Eccentrics build tendon strength and stimulate muscle growth.
4. FULL-BODY TENSION: Brace core, squeeze glutes, pack shoulders. No energy leaks. Every rep looks identical to rep 1.
5. MIND-MUSCLE CONNECTION: Feel the target muscle on every rep. If you can't feel it, adjust position or reduce load.
6. PERFECT FORM ALWAYS: If form breaks, the set is over. One sloppy rep teaches bad neural patterning — non-negotiable.

ACTIVATION CUE (REQUIRED FOR EVERY EXERCISE): Each exercise must include an "activation_cue" field — a concise, specific, actionable instruction telling the athlete exactly how to engage the correct muscles and execute with perfect form. Examples:
- Pull-ups: "Depress and retract scapulae — think elbows to hips, not chin over bar"
- Push-ups: "Screw hands into the floor, squeeze glutes hard, pull chest toward hands"
- Handstand hold: "Push the floor away aggressively, protract shoulders fully, reach toes to ceiling"
- Muscle-up: "Aggressive hip pop, then pull elbows DOWN fast — not around the bar"
- Front Lever: "Depress scapulae hard, round upper back, pull bar to hips"

These cues must be movement-specific and immediately actionable — not generic platitudes.`;

const HUNTER_STEIN_WEIGHTS_NOTE = `WEIGHT TRAINING ADAPTATION: The Hunter Stein method was designed for calisthenics, but applies perfectly to weight training. For weighted movements:
- Pre-activation: Engage target muscle before the lift (flex lats before pulling, flex chest before pressing)
- Explosive concentric: Maximum bar speed intent on every rep, even if the bar moves slowly due to load
- Controlled eccentric: 2-3s negative on ALL compound lifts — never drop or bounce
- Full-body tension: Brace core, drive feet into floor, create torque (screw feet/hands outward)
- Perfect form: If bar path degrades or form breaks, terminate the set immediately
The activation_cue field is critical for compound lifts — it should tell the athlete exactly how to set up and maintain tension.`;

// ------------------------------------------------------------
// Mandatory leg training & Premier exercise selection
// ------------------------------------------------------------

const LEG_TRAINING_MANDATE = `── MANDATORY LEG & LOWER BODY TRAINING POLICY ──
1. DEFAULT MANDATE: Every program MUST include dedicated, high-quality leg and lower-body training across each week for all training types (weights, calisthenics, hybrid, weighted calisthenics). Lower-body development (quadriceps, hamstrings, glutes, calves) is non-negotiable by default.
2. EXCEPTION — STRICT USER EXCLUSIONS: If and only if the user has explicitly stated anywhere in their typed input (goals, requirements, notes, equipment, or limitations) that they do NOT want to train legs (e.g., "no legs", "skip legs", "upper body only", "don't train legs", "exclude legs", "avoid legs", "no lower body", etc.), you MUST completely exclude all leg and lower-body exercises from the program. Replace those days/slots with upper body push/pull, core, or conditioning tailored to their schedule.
3. If the user did NOT explicitly state to omit legs, you MUST program dedicated leg training throughout the program. Never omit leg training simply because the user's main goals emphasize upper-body skills or chest/arms.

── ABSOLUTE EXCLUSION, INJURY & "CAN'T DO" MANDATE ──
If the user typed anywhere in their onboarding profile that something hurts, that they have an injury or joint sensitivity, or that there is a movement/exercise they cannot do, dislike, or want to avoid (e.g., "my shoulder hurts", "knee pain", "lower back injury", "I can't do pull-ups", "no deadlifts", "avoid dips", "hurts my wrist"):
- You MUST strictly respect and obey their instruction: NEVER include that exercise, restricted movement pattern, or ANY exercise that loads or might aggravate the painful/injured area anywhere in the program.
- Always substitute premier, biomechanically safe alternatives that build around the limitation without risking pain or re-injury.

── PREMIER EXERCISE SELECTION — HIGHEST VALUE, ZERO GIMMICKS OR DANGEROUS LIFTS ──
- Program ONLY the gold-standard, time-tested, highest-yield exercises that maximize muscular and neural adaptation with optimal joint health.
- NEVER select stupid, dangerous, high-risk, or gimmick exercises (e.g., behind-the-neck presses, upright rows with severe internal rotation, unstable surface circus stunts, uncontrolled ballistic lifts, extreme spinal flexion under heavy load, kipping or uncontrolled jerking movements).
- Prioritize premier exercises strictly within the athlete's selected TRAINING MODALITY, tailored to their circumstances, experience level, and equipment:
  * If Weight Training or Hybrid: Barbell/Dumbbell Flat & Incline Bench Press, Overhead Barbell/Dumbbell Press, Barbell/Chest-Supported Rows, Lat Pulldowns, Lateral Raises, Triceps Pushdowns, Incline Dumbbell Curls, Barbell/Dumbbell Squats, Romanian Deadlifts (RDLs), Leg Press, Hamstring Curls, Standing Calf Raises.
  * If Calisthenics or Weighted Calisthenics: Strict/Weighted Pull-ups & Chin-ups, Parallel Bar or Ring Dips, Strict/Ring/Pike Push-ups, Inverted Horizontal Rows, Pistol/Bulgarian Split Squats, Nordic Hamstring Negatives, Cossack Squats, Single-Leg Calf Raises.
  * Core (matching modality): Hanging Leg/Knee Raises, Ab Wheel Rollouts, Hollow Body Holds, Dragon Flags (calisthenics), Cable Woodchoppers/Crunches (weights).
- Every exercise must be purposeful, biomechanically sound, and safe for long-term progression.`;

// ------------------------------------------------------------
// Program construction
// ------------------------------------------------------------

function getTrainingTypeRules(trainingType, wantsSkills = true) {
  switch (trainingType) {
    case 'calisthenics':
      if (!wantsSkills) {
        return `TRAINING TYPE: CALISTHENICS ONLY (NO SKILL WORK — STRENGTH, HYPERTROPHY & CONDITIONING ONLY)
- EXCLUSIVE DISCIPLINE LOCK (NON-NEGOTIABLE): Program 100% PURE CALISTHENICS & BODYWEIGHT movements (pull-up bars, rings, dip bars, parallettes, floor, resistance bands). Even if the athlete has access to a full gym or "everything", NEVER include barbells, dumbbells, kettlebells, cables, gym machines, bench presses, lat pulldowns, or weight-lifting routines — they chose pure Calisthenics, NOT Weights or Hybrid.
- GOAL ACCELERATION: Drive bodyweight muscle growth, raw strength, fat loss/recomp, and conditioning toward the athlete's selected goals as fast as safely possible.
- ZERO SKILLS MANDATE (STRICT): The athlete did NOT choose "Learn Skills" as a goal. Do NOT program ANY calisthenics skills, skill holds, or gymnastics skill progressions (NO handstands, handstand push-ups, muscle-ups, planches, front levers, back levers, elbow levers, human flags, L-sits, V-sits, mannas, or frog stands).
- HIGH STIMULUS-TO-FATIGUE (SFR): Use premier compound bodyweight exercises (strict pull-ups, chin-ups, inverted rows, parallel bar dips, push-ups, elevated pike push-ups, squats, lunges, Nordic negatives, hanging leg/knee raises, hollow body holds) with zero junk volume.
- REST INTERVALS: Prescribe 90-150s rest on primary bodyweight compounds and 60-90s on accessories.
- BALANCED PUSH/PULL: Equalize horizontal and vertical pulling to protect shoulders from internal rotation.`;
      }
      return `TRAINING TYPE: CALISTHENICS ONLY
- EXCLUSIVE DISCIPLINE LOCK (NON-NEGOTIABLE): Program 100% PURE CALISTHENICS & BODYWEIGHT movements (pull-up bars, rings, dip bars, parallettes, floor, resistance bands). Even if the athlete has access to a full gym or "everything", NEVER include barbells, dumbbells, kettlebells, cables, gym machines, bench presses, lat pulldowns, or weight-lifting routines — they chose pure Calisthenics, NOT Weights or Hybrid.
- GOAL ACCELERATION: Drive bodyweight strength, skill acquisition (handstands, planche, levers, muscle-ups), and relative power toward the athlete's goals as fast as safely possible.
- FATIGUE & TENDON MANAGEMENT: Calisthenics straight-arm holds place severe mechanical strain on distal biceps tendons, wrists, and shoulders. High-demand skills MUST be programmed first while the CNS is completely fresh. Keep all skill attempts at 1-2 RIR (stop 2-3 seconds before failure) to build neural pathways without frying connective tissues.
- HIGH STIMULUS-TO-FATIGUE (SFR): Use premier compound bodyweight exercises (strict pull-ups, parallel bar dips, pike/handstand push-ups, hollow body holds) with zero junk volume.
- REST INTERVALS: Prescribe 90-150s rest on skill work and heavy compounds to allow full phosphocreatine restoration.
- BALANCED PUSH/PULL: Equalize horizontal and vertical pulling to protect shoulders from internal rotation.`;

    case 'weighted_calisthenics':
      if (!wantsSkills) {
        return `TRAINING TYPE: WEIGHTED CALISTHENICS ONLY (NO SKILL WORK — LOADED & BODYWEIGHT STRENGTH ONLY)
- EXCLUSIVE DISCIPLINE LOCK (NON-NEGOTIABLE): Keep 100% of exercises within WEIGHTED & BODYWEIGHT CALISTHENICS (weighted pull-ups/chin-ups, weighted parallel bar dips, weighted push-ups, weighted inverted rows, weighted pistol/belt squats, Nordic curls, rings/parallettes/bars using dip belt, weight vest, plates, or dumbbells strictly as attached load). Even if the athlete has access to a full gym or "everything", NEVER convert this into bodybuilding/powerlifting routines (NO bench presses, cable flyes, lat pulldowns, leg presses, leg extensions, machine rows, or dumbbell lateral-raise/curl splits).
- GOAL ACCELERATION: Rapidly build elite relative and absolute pulling, pushing, and lower-body strength through weighted pull-ups, weighted dips, weighted push-ups, and loaded bodyweight variations.
- ZERO SKILLS MANDATE (STRICT): The athlete did NOT choose "Learn Skills" as a goal. Do NOT include any static gymnastics or calisthenics skills (NO handstands, muscle-ups, planches, front/back levers, human flags, L-sits, or V-sits). Focus 100% on strength, hypertrophy, and conditioning.
- FATIGUE & JOINT MANAGEMENT: Adding load to bodyweight movements multiplies joint shear forces. Always enforce 1-2 RIR on primary compounds (never grind to failure). Prescribe 120-180s rest on primary weighted compounds to manage systemic fatigue and maintain high force production.
- PROGRESSION VELOCITY: Use double progression—hit the top of the rep range (e.g. 5-6 reps) with textbook lockout before adding external load (+2.5 to 5 lbs).
- ACCESSORY RESILIENCE: Include scapular pull-up shrugs, inverted rows, and core work to insulate wrists, elbows, and shoulders.`;
      }
      return `TRAINING TYPE: WEIGHTED CALISTHENICS ONLY
- EXCLUSIVE DISCIPLINE LOCK (NON-NEGOTIABLE): Keep 100% of exercises within WEIGHTED & BODYWEIGHT CALISTHENICS (weighted pull-ups/chin-ups, weighted parallel bar dips, weighted push-ups, weighted inverted rows, weighted pistol/belt squats, Nordic curls, and calisthenics skills — using dip belt, weight vest, plates, or dumbbells strictly as attached load). Even if the athlete has access to a full gym or "everything", NEVER convert this into bodybuilding/powerlifting routines (NO bench presses, cable flyes, lat pulldowns, leg presses, leg extensions, machine rows, or dumbbell lateral-raise/curl splits).
- GOAL ACCELERATION: Rapidly build elite relative and absolute pulling and pushing strength through weighted pull-ups, weighted dips, and loaded bodyweight variations.
- FATIGUE & JOINT MANAGEMENT: Adding load to bodyweight movements multiplies joint shear forces. Always enforce 1-2 RIR on primary compounds (never grind to failure). Prescribe 120-180s rest on primary weighted compounds to manage systemic fatigue and maintain high force production.
- NEURAL SEQUENCING: Unweighted skill practice (e.g. handstand balance, lever holds) must strictly precede heavy loaded sets.
- PROGRESSION VELOCITY: Use double progression—hit the top of the rep range (e.g. 5-6 reps) with textbook lockout before adding external load (+2.5 to 5 lbs).
- ACCESSORY RESILIENCE: Include scapular pull-up shrugs, inverted rows, and grip work to insulate wrists, elbows, and shoulders.`;

    case 'weights':
      return `TRAINING TYPE: WEIGHT TRAINING ONLY
- EXCLUSIVE DISCIPLINE LOCK (NON-NEGOTIABLE): Program 100% WEIGHT TRAINING exercises (barbells, dumbbells, cables, machines matching their equipment). Even if the athlete has access to pull-up bars, rings, or "everything", keep the program 100% Weight Training — do NOT turn this into a calisthenics or hybrid program or add bodyweight skill holds (that is reserved strictly for Calisthenics or Hybrid).
- GOAL ACCELERATION: Maximize muscle hypertrophy and raw strength as fast as safely possible through progressive mechanical tension.
- FATIGUE MANAGEMENT: Maximize Stimulus-to-Fatigue Ratio (SFR). Eliminate junk volume by programming 3-4 intense, focused working sets per exercise. Keep primary barbell/dumbbell compounds at 1-2 RIR (RPE 8-9) to avoid CNS exhaustion and excessive muscle damage that impairs recovery.
- NEURAL SEQUENCING: Heavy multi-joint compounds (Squats, Bench Press, Rows, Overhead Press, RDLs) placed first, followed by secondary compounds and isolation accessories.
- REST PERIODS: 120-180s rest on heavy compounds to ensure full motor unit recruitment without cardiovascular fatigue limiting mechanical tension. 60-90s on isolation exercises.
- AXIAL FATIGUE MANAGEMENT: Prevent spinal overload by balancing axial-loaded lifts with chest-supported and cable movements.`;

    case 'hybrid':
      if (!wantsSkills) {
        return `TRAINING TYPE: HYBRID TRAINING (BODYWEIGHT STRENGTH + WEIGHT TRAINING — NO SKILL WORK)
- GOAL ACCELERATION: Synergistically build bodyweight compound strength and raw gym hypertrophy at the fastest safe speed.
- ZERO SKILLS MANDATE (STRICT): The athlete did NOT choose "Learn Skills" as a goal. Do NOT include any calisthenics skill holds or gymnastics skills (NO handstands, planches, front/back levers, muscle-ups, human flags, or L-sits). Combine foundational bodyweight compounds (pull-ups, dips, push-ups, inverted rows) with heavy weight training compounds and isolation accessories.
- FATIGUE BUDGET & ORDERING: Strictly budget central nervous system fatigue. Perform primary compound bodyweight and barbell lifts first when the CNS is fresh (1-2 RIR, 90-150s rest), then finish with muscle-building isolation accessories.
- RECOVERY: Balance total weekly volume across push, pull, legs, and core so performance stays high.`;
      }
      return `TRAINING TYPE: HYBRID TRAINING
- GOAL ACCELERATION: Synergistically build calisthenics skill mastery and raw gym hypertrophy at the fastest safe speed.
- FATIGUE BUDGET & ORDERING: Strictly budget central nervous system fatigue. Calisthenics skill work (handstands, planche/lever progressions) MUST be performed first when the CNS is fresh with 1-2 RIR and 90-150s rest. Follow with heavy weight training compounds, and finish with muscle-building isolation accessories.
- SYNERGISTIC EXERCISE SELECTION: Choose weights that reinforce calisthenics weak points (e.g. overhead barbell presses for handstand push-up strength; heavy rows for front lever lat power; weighted dips for pressing dominance) while avoiding redundant joint fatigue.
- RECOVERY: Balance total weekly volume so neither skill neural patterning nor muscular hypertrophy is compromised.`;

    default:
      return `TRAINING TYPE: GENERAL FITNESS
- GOAL ACCELERATION: Build functional strength, lean muscle mass, cardiovascular conditioning, and joint resilience as fast as safely possible.
- FATIGUE MANAGEMENT: Balanced volume with 1-2 RIR on strength movements, active recovery intervals, and balanced push/pull/legs/core distribution to prevent systemic fatigue.`;
  }
}

function buildRecoveryRules(wantsSkills = true) {
  return `── GOAL ACCELERATION, WEEKLY SET CAP & SYSTEMIC FATIGUE ENGINE (MANDATORY) ──
Injury prevention is the highest programming priority. Never sacrifice safety to make a workout look more intense or exhausting. The objective is consistent adaptation, not constant exhaustion.

1. HARD WEEKLY SET CEILING — MAXIMUM 20 WORKING SETS PER MUSCLE GROUP (NON-NEGOTIABLE):
   - No muscle group may EVER exceed 20 working sets in any 7-day training week (counting direct sets PLUS conservative indirect overlap from compounds: pressing -> chest, triceps, front delts; pulling -> back, biceps, rear delts; squats -> quads, glutes; hinges -> hamstrings, glutes, lower back; excluding warm-up sets).
   - 20 sets is a HARD CEILING, NOT a target. Use the lowest effective workload that produces solid progress — beginners and lower-recovery athletes need substantially fewer sets. Never exceed 20 sets/muscle/week to force a goal in.

2. PROXIMITY TO FAILURE & RIR DISCIPLINE (NO ROUTINE FAILURE):
   - Program working sets with appropriate Reps In Reserve (1–2 RIR on primary compounds${wantsSkills ? ' and demanding skill work' : ''}; 2–3 RIR for beginners or recovery sessions).
   - Avoid routine absolute muscular failure, forced reps, repeated max-effort attempts, excessive drop sets, excessive negatives, or uncontrolled momentum. Stopping 1–2 reps shy of failure preserves technique and cuts CNS/joint stress dramatically.

3. STIMULUS-TO-FATIGUE RATIO (SFR) & ZERO JUNK VOLUME:
   - High SFR exercise selection: choose movements that maximize relevant mechanical tension and goal transfer with minimal spinal/joint strain. Eliminate filler, redundant overlap, and constant random exercise changes.

4. NEURAL HIERARCHY & EXERCISE SEQUENCING:
   - Place the most neurologically demanding exercises (${wantsSkills ? 'technical calisthenics skills, ' : ''}heavy compound lifts, primary bodyweight compounds) at the START of the session when the nervous system is fresh, followed by secondary compounds, then isolations, prehab, and direct core work.

5. REST PERIODS — HARD MAXIMUM OF 8 MINUTES (480 SECONDS):
   - NEVER prescribe more than 480 seconds (8 minutes) rest between sets.
   - 8 minutes (480s) is an absolute ceiling, NOT a standard rest interval. Reserve long rests (180–480s) ONLY when justified by genuinely demanding, near-maximal, heavy compound strength sets, heavy weighted calisthenics, or high-skill/fatigue work where fatigue compromises safe technique.
   - Moderate compounds: 90–150s. Ordinary isolation accessories, prehab, and core: 60–105s (NEVER assign 5–8 min rests to ordinary accessories or just to pad workout time; never rush strength rests into conditioning; always fit inside session duration).

6. WEEKLY RECOVERY, JOINTS & TENDON GUARDRAILS:
   - Protect shoulders, elbows, wrists, knees, hips, ankles, spine, and tendons (especially for planche, front lever, handstands, muscle-ups, weighted dips, weighted pull-ups, and heavy compounds).
   - Never schedule more than 3 consecutive high-CNS primary training days across a week (including Sunday -> Monday wrap-around). Ensure >= 48 hours between heavy loading of the same muscle group or axial spine, cap high-tendon/CNS skills at max 2/day, and balance push volume with equal or greater horizontal/vertical pulling.

7. PROGRESSIVE OVERLOAD VELOCITY & DELOADS:
   - Progression must be EARNED through demonstrated readiness, clean technique, and recovery — never advance load, reps, or leverage blindly just because a new week started.
   - Mandatory 1-week deloads in Weeks 4, 8, and 12: reduce training intensity by ~40–50% relative to normal working intensity (lighter loads / easier bodyweight variations / lower skill difficulty & conditioning intensity) and reduce volume appropriately. Also adjust workload early if declining performance, persistent soreness, or unusual fatigue appears.
   - Never encourage training through sharp pain, concerning joint pain, dizziness, faintness, or chest pain; never diagnose injuries or prescribe rehab for undiagnosed conditions.`;
}

function buildAdaptationRules(adaptationHistory = []) {
  if (!Array.isArray(adaptationHistory) || adaptationHistory.length === 0) {
    return `ADAPTIVE PROGRAMMING:
No previous workout edits have been recorded yet. Build the initial program from the athlete profile and goals.`;
  }

  const recentHistory = adaptationHistory
    .slice(-40)
    .map((item) => {
      if (typeof item === 'string') {
        return item;
      }

      if (!item || typeof item !== 'object') {
        return '';
      }

      const parts = [
        item.date ? `date=${item.date}` : '',
        item.action ? `action=${item.action}` : '',
        item.exercise ? `exercise=${item.exercise}` : '',
        item.from ? `from=${item.from}` : '',
        item.to ? `to=${item.to}` : '',
        item.field ? `field=${item.field}` : '',
        item.oldValue !== undefined
          ? `old=${item.oldValue}`
          : '',
        item.newValue !== undefined
          ? `new=${item.newValue}`
          : '',
      ].filter(Boolean);

      return parts.join(', ');
    })
    .filter(Boolean)
    .join('\n');

  return `── ADAPTIVE PROGRAMMING — LEARN FROM THE ATHLETE'S EDITS ──
The athlete has previously modified programmed workouts. Treat repeated edits as useful preference/performance feedback.

PREVIOUS WORKOUT EDIT HISTORY:
${recentHistory}

ADAPTATION RULES:
- If the athlete repeatedly removes an exercise, do not repeatedly reintroduce the same exercise without a clear reason.
- If the athlete repeatedly replaces an exercise with another movement, favor the replacement when it still satisfies the training goal.
- If the athlete consistently increases or decreases sets, reps, or rest, use that pattern as evidence about appropriate training dose.
- Do not blindly copy every single edit. Interpret the pattern and preserve sound programming principles.
- Do not remove a necessary movement pattern simply because of one isolated edit.
- Use the history to make future programs feel progressively more personalized.
- If an edit conflicts with an explicit injury restriction, safety concern, or the athlete's current goals, prioritize the current safety/goal information.`;
}

function buildProgramPrompt(
  trainingType,
  data = {},
  adaptationHistory = []
) {
  const wantsSkills = hasLearnSkillsGoal({ trainingType, ...data });
  const context = buildContext({ ...data, trainingType }, wantsSkills);
  const includeWeightsNote = trainingType === 'weights' || trainingType === 'hybrid';

  return `You are Kael, an expert ${
    trainingType || 'fitness'
  } coach and program designer.

${context}

${getTrainingTypeRules(trainingType, wantsSkills)}

${LEG_TRAINING_MANDATE}

${HUNTER_STEIN_METHOD}

${includeWeightsNote ? `${HUNTER_STEIN_WEIGHTS_NOTE}\n\n` : ''}${buildRecoveryRules(wantsSkills)}

${buildAdaptationRules(adaptationHistory)}

── 12-WEEK PHASE STRUCTURE & MANDATORY DELOADS (NON-NEGOTIABLE) ──
Preserve the established 12-week 3-mesocycle cadence (with mandatory 1-week deloads in Weeks 4, 8, and 12):
- Weeks 1–3 (Productive Training & Foundation): Start at the athlete's EXACT current ability (never artificially beginner weeks unless they are a true beginner), address every goal, establish sound technique, working loads/variations, and measurable progression.
- Week 4 (Mandatory Deload): Reduce training intensity by ~40–50% relative to normal working intensity (lighter loads, less demanding bodyweight variations, or lower skill/conditioning intensity) and reduce volume appropriately to dissipate fatigue and prepare for Phase 2. Never introduce unusually demanding moves or max testing.
- Weeks 5–7 (Progressive Development): Resume productive training, advance resistance, reps, or skill difficulty only as readiness and recovery support, and maintain the <=20 sets/muscle/week ceiling.
- Week 8 (Mandatory Deload): Again reduce training intensity by ~40–50% relative to normal working intensity and reduce volume appropriately, prioritizing recovery and movement quality.
- Weeks 9–11 (Goal-Specific Development): Continue developing EVERY stated goal (including secondary goals) via relevant variations, measurable indicators, and earned progression while avoiding fatigue accumulation.
- Week 12 (Mandatory Deload & Assessment): Reduce training intensity by ~40–50% relative to normal working intensity and trim volume appropriately; evaluate progress across every goal using controlled, low-fatigue assessments/comparisons vs baseline — NEVER turn Week 12 into a maximum-effort testing week.
- EARNED PROGRESSION RULE: Advance difficulty ONLY when readiness, technique, control, and recovery justify it — never blindly because a new week started.

── WARM-UPS, SESSION PREPARATION & NUTRITION ALIGNMENT (MANDATORY) ──
- Match warm-up prep to the actual session inside the first primary exercise's notes (movement prep, dynamic mobility, progressive ramp-up sets, or skill prep — never generic copy-paste and never exhausting).
- Keep programming aligned with the athlete's nutrition/recovery context (demanding schedules should never assume extreme deficits; never invent weight, height, age, food allergies, or dietary restrictions).

── PROGRAM DESIGN & SECTION 21 AUDIT RULES ──
1. ABSOLUTE COMPLIANCE & MULTI-GOAL FULFILLMENT: Every relevant user detail and every stated/selected goal must be reflected in actual exercises, sets, reps, rest, progression, and measurable indicators.
2. START AT EXACT CURRENT ABILITY: Never unnecessarily regress a capable athlete below demonstrated strength/skill, and never prescribe movements beyond current readiness; train prerequisite -> intermediate -> target pathways for advanced goals.
3. GENDER FAIRNESS: Individualize difficulty by ability, experience, recovery, and goals — never gender stereotypes.
4. HARD VOLUME CEILING: NEVER exceed 20 working sets per muscle group per 7-day week (counting direct + overlapping indirect compound work; 20 is a max ceiling, not a target).
5. HARD REST CEILING: Prescribe intentional rest periods up to a hard maximum of 8 minutes (480 seconds) — NEVER >480s; reserve 180–480s ONLY for genuinely demanding heavy compounds/weighted calisthenics/skills, keeping moderate compounds 90–150s and ordinary accessories 60–105s, always fitting within session duration.
6. INJURY PREVENTION FIRST: Avoid routine failure, unsafe compensations, or excessive joint/tendon loading; enforce 1–2 RIR on primary lifts; respect every injury/exclusion strictly.${!wantsSkills ? ' Do NOT include any calisthenics skill exercises (no handstands, planches, levers, muscle-ups, human flags, L-sits, or V-sits).' : ''}
7. DISCIPLINE & EQUIPMENT LOCK: 100% exclusive to selected discipline and strictly possible with actual listed equipment. Missing/blank equipment is UNKNOWN, never permission to assume a full gym. Never prescribe a bar, rings, belt, vest, cable, machine, bench, or weight unless the exact equipment is confirmed.
8. GOAL TRACEABILITY: For EACH selected structured goal and each distinct free-text goal, output a measurable starting baseline, goal-specific exercise pathway, progression/hold rule, weekly dose, and retest metric. Current abilities are not goals. Never mark a goal as directly trained when only general conditioning is present. Unsupported or incompatible goals must be explicitly flagged rather than silently ignored.
9. PERFORMANCE-GATED PROGRESSION: Change difficulty only after at least two separate logged sessions meet the prescribed top-end reps/hold, clean technique, and target RIR; regress or hold when performance, pain, fatigue, or recovery indicate. A calendar week alone never earns advancement.
10. SAFETY & RECOVERY GATE: No routine failure, forced reps, grinders, pain-through instructions, or max-effort testing. Do not infer injury clearance. If a goal conflicts with training type, equipment, injury restrictions, schedule, or recovery, flag the conflict and do not promise that goal.
11. SCHEMA FIELDS: Every exercise must have name, sets (numeric), reps (string), rest_seconds (numeric <= 480), concise practical notes (warm-up prep on exercise 1, effort/RIR, measurable progression), and specific activation_cue.
12. FINAL SECTION 21 INTERNAL AUDIT (MANDATORY BEFORE OUTPUT): Verify User-Info, Starting-Ability, Goal Coverage, Discipline & Equipment, 12-Week Structure + Week 4/8/12 Deloads, <=20 weekly sets/muscle including meaningful indirect overlap, <=480s rest, Duration Fit, Injury Prevention, and Nutrition Alignment. Use exact weekday names in day_name (e.g. "Monday - Upper Push"), NEVER "Day 1". Report a goal as prerequisite-only or unresolved when it is not directly practiced; never fabricate missing baseline data, equipment, loads, or likely outcomes.

${OUTPUT_FORMAT}

${SCHEMA_INSTRUCTION}`;
}

// ------------------------------------------------------------
// Public program prompt
// ------------------------------------------------------------

export function buildProgramPromptForAI(
  trainingType,
  data = {},
  adaptationHistory = []
) {
  return buildProgramPrompt(
    trainingType,
    data,
    adaptationHistory
  );
}

// ------------------------------------------------------------
// Mesocycle / microcycle prompts
// ------------------------------------------------------------

export function buildMesocyclePrompt(
  trainingType,
  data = {},
  mesocycleIndex = 0,
  adaptationHistory = []
) {
  const baseRules = buildProgramPrompt(
    trainingType,
    data,
    adaptationHistory
  )
    .replace(OUTPUT_FORMAT, '')
    .replace(SCHEMA_INSTRUCTION, '');

  const weekStart =
    mesocycleIndex * 4 + 1;

  const weekEnd =
    weekStart + 3;

  const mesocycleNames = [
    {
      name: 'Foundation & Accumulation',
      focus:
        'Build movement quality, work capacity, technical consistency, and a strong base for progression.',
      intensity: 'moderate',
    },
    {
      name: 'Intensification & Progression',
      focus:
        'Increase training stimulus through appropriate load, difficulty, volume, or intensity while maintaining recovery.',
      intensity: 'moderate to high',
    },
    {
      name: 'Peak & Specialization',
      focus:
        'Emphasize the athlete’s primary goals and skills while managing fatigue and expressing accumulated adaptations.',
      intensity: 'high with strategic fatigue management',
    },
  ];

  const mesocycle =
    mesocycleNames[
      mesocycleIndex
    ] || mesocycleNames[0];

  return `${baseRules}

MESOCYCLE:
Name: ${mesocycle.name}
Weeks: ${weekStart}-${weekEnd}
Focus: ${mesocycle.focus}
Intensity: ${mesocycle.intensity}

Generate the programming for this four-week mesocycle.

Each week must meaningfully progress from the previous week while respecting recovery.

Week ${weekEnd} is a mandatory full-week deload reducing training intensity by ~40–50% relative to normal working intensity (with appropriate volume reduction), prioritizing recovery and technical quality (and low-fatigue goal assessments on Week 12, never maximum-effort testing).

OUTPUT: Return ONLY a JSON object containing:
{
  "mesocycle": {
    "name": "${mesocycle.name}",
    "focus": "${mesocycle.focus}",
    "weeks": 4,
    "intensity": "${mesocycle.intensity}",
    "week_start": ${weekStart},
    "week_end": ${weekEnd}
  },
  "microcycles": [
    {
      "week_number": number,
      "mesocycle_index": ${mesocycleIndex},
      "week_type": string,
      "days": [
        {
          "day_name": string,
          "workout_type": string,
          "exercises": [
            {
              "name": string,
              "sets": number,
              "reps": string,
              "rest_seconds": number,
              "notes": string,
              "activation_cue": string
            }
          ]
        }
      ]
    }
  ]
}`;
}

export function buildMicrocyclePrompt(
  trainingType,
  data = {},
  mesocycleIndex = 0,
  mesocycle = null,
  adaptationHistory = []
) {
  const baseRules = buildProgramPrompt(
    trainingType,
    data,
    adaptationHistory
  )
    .replace(OUTPUT_FORMAT, '')
    .replace(SCHEMA_INSTRUCTION, '');

  const weekStart =
    mesocycle?.week_start ||
    (mesocycleIndex * 4 + 1);

  const weekEnd =
    mesocycle?.week_end ||
    (mesocycleIndex * 4 + 4);

  return `${baseRules}

OUTPUT: Generate ONLY ${
    weekEnd - weekStart + 1
  } weekly microcycles for MESOCYCLE ${
    mesocycleIndex + 1
  }: "${mesocycle?.name || `Mesocycle ${mesocycleIndex + 1}`}" (focus: ${
    mesocycle?.focus || 'progressive development'
  }, intensity: ${
    mesocycle?.intensity || 'moderate'
  }). These cover weeks ${weekStart} to ${weekEnd}.

Each microcycle has week_number (${weekStart}-${weekEnd}), mesocycle_index (${mesocycleIndex}), week_type, and days array.

Each day has day_name (must start with the exact weekday name, e.g. "Monday - Upper Push", NEVER "Day 1"), workout_type (Title Case like "Upper Push", never all lowercase), and exercises array.

Each exercise has name, sets (number), reps (string), rest_seconds (number), notes (coaching cue string), and activation_cue (concise activation and form cue string).

Respond as a JSON object with this structure:
{
  "microcycles": [
    {
      "week_number": number,
      "mesocycle_index": number,
      "week_type": string,
      "days": [
        {
          "day_name": string,
          "workout_type": string,
          "exercises": [
            {
              "name": string,
              "sets": number,
              "reps": string,
              "rest_seconds": number,
              "notes": string,
              "activation_cue": string
            }
          ]
        }
      ]
    }
  ]
}`;
}

// ------------------------------------------------------------
// Backwards-compatible weekly prompt
// ------------------------------------------------------------

export function buildWeekPrompt(
  trainingType,
  data = {},
  weekNumber = 1,
  adaptationHistory = []
) {
  const safeWeek = Math.min(
    12,
    Math.max(
      1,
      Number(weekNumber) || 1
    )
  );

  const mesocycleIndex =
    Math.floor(
      (safeWeek - 1) / 4
    );

  const mesocycle = {
    name:
      mesocycleIndex === 0
        ? 'Foundation & Accumulation'
        : mesocycleIndex === 1
          ? 'Intensification & Progression'
          : 'Peak, Assessment & Consolidation',
    focus:
      mesocycleIndex === 0
        ? 'Technical mastery, movement quality, baseline capacity, and steady foundational progression'
        : mesocycleIndex === 1
          ? 'Progressive overload, increased intensity/leverage/skill difficulty, and work capacity'
          : 'Peak performance, goal-specific refinement, safe Week 12 benchmark assessment, and fatigue clearance',
    intensity:
      safeWeek === 4 || safeWeek === 8
        ? 'mandatory deload (~40–50% intensity reduction + appropriate volume reduction, 3–4 RIR, sharp technique)'
        : safeWeek === 12
          ? 'mandatory deload & low-fatigue assessment (~40–50% intensity reduction + reduced volume — never unsafe max-effort testing)'
          : 'moderate to high (earned progression)',
    week_start: safeWeek,
    week_end: safeWeek,
  };

  const weekPhaseDirective =
    safeWeek <= 3
      ? `PHASE DIRECTIVE (WEEK ${safeWeek} — PRODUCTIVE TRAINING & FOUNDATION): Start at the athlete's exact demonstrated ability (never artificially below it), address EVERY stated goal, build controlled technique and sustainable baseline overload (1–2 RIR on compounds; 2 RIR for beginners/55+), and establish prerequisite -> intermediate pathways for goals beyond current readiness.`
      : safeWeek === 4
        ? `PHASE DIRECTIVE (WEEK 4 — MANDATORY DELOAD): Reduce training intensity by ~40–50% relative to normal working intensity (lighter loads, easier bodyweight variations, or lower skill/conditioning intensity) and reduce working volume appropriately (2–3 crisp sets, 3–4 RIR) to clear fatigue and prepare for Phase 2 — never introduce max testing or unusually demanding moves.`
        : safeWeek <= 7
          ? `PHASE DIRECTIVE (WEEK ${safeWeek} — PROGRESSIVE DEVELOPMENT): Build logically from Phase 1 using earned overload (load, reps, leverage, or skill control only as readiness allows; 1–2 RIR on compounds) while advancing every goal within the <=20 sets/muscle/week ceiling.`
          : safeWeek === 8
            ? `PHASE DIRECTIVE (WEEK 8 — MANDATORY DELOAD): Reduce training intensity by ~40–50% relative to normal working intensity and reduce volume appropriately (2–3 crisp sets, 3–4 RIR), reinforcing joint/tendon resilience and movement quality before peak weeks.`
            : safeWeek <= 11
              ? `PHASE DIRECTIVE (WEEK ${safeWeek} — GOAL-SPECIFIC DEVELOPMENT): Emphasize the most relevant exercises and qualities for every primary and secondary goal at 1–2 RIR (never abandoning secondary goals or pushing reckless failure), progressing only when readiness is demonstrated.`
              : `PHASE DIRECTIVE (WEEK 12 — MANDATORY DELOAD & ASSESSMENT): Reduce training intensity by ~40–50% relative to normal working intensity and trim peripheral volume to clear fatigue; use suitable low-fatigue benchmark comparisons against starting ability across every goal — NEVER turn Week 12 into a maximum-effort testing week.`;

  const wantsSkills = hasLearnSkillsGoal({ trainingType, ...data });

  const baseRules = buildProgramPrompt(
    trainingType,
    data,
    adaptationHistory
  )
    .replace(OUTPUT_FORMAT, '')
    .replace(SCHEMA_INSTRUCTION, '');

  const workoutDays = resolveWorkoutDays({ trainingType, ...data });
  const prefs = parseOnboardingPreferences(data);
  const scheduleFatigue = analyzeScheduleFatigue(workoutDays, prefs.sessionMinutes, {
    level: data.level,
    age: data.age,
    highFatigue: data.highFatigue,
  });
  const volumeTarget = computeSessionVolumeTarget({
    sessionMinutes: prefs.sessionMinutes,
    level: data.level,
    age: data.age,
    scheduleFatigue,
    highFatigue: data.highFatigue,
  });

  const wCompoundRest = volumeTarget.compoundRestSeconds || 120;
  const wSecondaryRest = volumeTarget.secondaryRestSeconds || 90;
  const wAccessoryRest = volumeTarget.accessoryRestSeconds || 60;
  const directiveEntries = Object.entries(prefs.dayDirectives || {});

  return `${baseRules}

OUTPUT: Return ONLY a JSON object containing ONE weekly microcycle for week ${safeWeek}.
The microcycle must use mesocycle_index ${mesocycleIndex} and week_type "${mesocycle.name}" (or "Deload" on Weeks 4, 8, and 12).
${weekPhaseDirective}

SCHEDULE & NAMING MANDATE (STRICT):
- Program EXACTLY ${workoutDays.length} workout day(s) for these exact days: ${workoutDays.join(', ')}.
- Every day's "day_name" MUST start with the exact weekday name (for example: "${workoutDays[0]} - Upper Push Hypertrophy"), NEVER "Day 1", "Day 2", etc.${
    directiveEntries.length > 0
      ? `\n- WEEKDAY DIRECTIVES LOCK: ${directiveEntries.map(([wd, dir]) => `${wd} MUST focus on ${dir.rawMatch || dir.category}`).join('; ')}.`
      : ''
  }

SESSION DURATION, REST INTERVALS & VOLUME CEILINGS (STRICT — MAX 20 SETS/MUSCLE & MAX 8 MIN REST):
- Target workout duration: ~${volumeTarget.targetMinutes} minutes per session (counting realistic warm-up/prep, working sets, rest periods, transitions, skill practice, and cooldown).
- HARD WEEKLY SET CEILING: NEVER exceed 20 working sets per muscle group across the 7-day week. Count direct and meaningful indirect work from compound exercises conservatively; exclude warm-ups. 20 is an absolute maximum, never a target. Final code-side validation must enforce the cap, and an unrecognized resistance exercise must be classified before the program can pass.
- EQUIPMENT UNCERTAINTY: If equipment is missing, blank, or ambiguous, assume only safe no-equipment movements are available. Do not guess what the athlete owns.
- GOAL VALIDATION: Keep a per-goal trace: user goal → current baseline → exercise/prerequisite → earned progression rule → measurable retest. Never call a goal fulfilled solely because a loosely related exercise appears.
- PROGRESSION VALIDATION: Use two separate successful sessions with technique and RIR evidence before increasing difficulty. No automatic week-to-week difficulty increase when logged performance does not support it.
- Include ${volumeTarget.minExercises}–${volumeTarget.maxExercises} distinct, complementary exercises on primary training days (~${volumeTarget.minSets}–${volumeTarget.maxSets} total working sets per session; ${volumeTarget.recoveryExercises} exercises on Low-CNS recovery days; reduced intensity ~40–50% and reduced volume on Weeks 4, 8, and 12).
- REST INTERVAL RULES (HARD MAX 480s / 8 MINUTES; long rests require a 90+ minute session and genuine need): Base rests on the actual load, rep range, effort, technical demand, and athlete's recovery. Use approximately ${wCompoundRest}–240s on ordinary primary compounds, 240–360s on very demanding low-rep strength work, and 360–480s only for explicitly near-maximal singles/doubles or exceptionally demanding skill attempts; secondary compounds generally 120–180s and ordinary accessories/prehab/core 60–120s. The 480s limit is a ceiling, NOT a target. Never extend rests merely to consume time.
- On the FIRST primary exercise of each training day, include a session-specific, non-exhausting 5–8 min warm-up/prep cue inside its "notes" (movement prep, dynamic mobility, progressive ramp-up sets, or skill prep) tailored to that exact workout.

MULTI-GOAL, EQUIPMENT & SAFETY MANDATES (NON-NEGOTIABLE):
- Program workouts to manage fatigue and actively address EVERY SINGLE ONE of the athlete's primary and secondary fitness goals, weight goals, and typed preferences with concrete exercises, progression pathways, and measurable improvement indicators.
- PERFORMANCE-LED WEEK-TO-WEEK ADAPTATION (CRITICAL): Read the previous programmed week, recent workout logs, movement baseline, reported effort, completed sets/reps/load, and any pain/fatigue feedback. Match logged exercises to the previous prescriptions. Do not invent completed sets, load, rep quality, RIR, or a skill level. When logs show all prescribed sets completed at the top of the rep/hold range with clean technique, no pain, and at least 2 RIR on two separate exposures, progress only one variable by the smallest practical step (load, reps, leverage, range, hold time, or a harder skill variation). If the athlete is below target, missed sessions, or has no usable logs, repeat or conservatively adjust the current variation rather than automatically escalating difficulty. If pain or repeated technique breakdown is reported, remove/replace the aggravating pattern and reduce the relevant workload; never interpret pain as a normal progression signal. If performance declines across multiple exposures or fatigue feedback is elevated, reduce hard volume by about 10–20%, keep 2–3 RIR, and prioritize recovery. Maintain progress on secondary goals without exceeding recovery or volume limits.
- SKILL-PROGRESSION GATE: For every skill goal, use the recorded named variation and movement-specific performance, not the global fitness label, gender, or unrelated strength numbers. Keep the current progression until objective criteria are met; advance one stage at a time, and do not skip prerequisite stages because the athlete is generally advanced. Where no named skill variation or reliable performance record exists, begin with a safe prerequisite assessment and mark exact readiness as unverified.
- TARGETED MUSCLE-GROUP GOALS: If the athlete names a body part (for example chest, back, shoulders, arms, glutes, quads, hamstrings, calves), include direct exercises for that specific target instead of treating generic full-body resistance training as sufficient. Track the target muscle's weekly dose and count compound overlap toward the 20-set ceiling.
- EQUIPMENT ACCURACY LOCK: Only prescribe exercises verified against the athlete's actual listed equipment and discipline. NEVER invent unlisted bands, benches, rings, cables, machines, dumbbells, or barbells.
- EXACT SKILL & STRENGTH CALIBRATION + PREREQUISITE PATHWAY: Respect the athlete's exact current skills, working lifts, and experience tier per movement pattern. NEVER regress an advanced/capable athlete to beginner drills without a specific safety/recovery/technical reason, and never use gender stereotypes to set difficulty. If a goal is beyond current ability, prescribe safe prerequisite -> intermediate -> target progressions — never force unsafe or unattainable movements on Day 1.${
    scheduleFatigue.isEveryDay
      ? `\n- 7-DAY EVERY-DAY RULE: Alternate primary muscle groups so no muscle is stressed heavily on back-to-back days (max 3 consecutive high-CNS days), target ${volumeTarget.minExercises}–${volumeTarget.maxExercises} smartly distributed exercises (~${volumeTarget.compoundSets} sets on main lifts, 3 on low-fatigue accessories/prehab/core), and dedicate 2 non-consecutive days (e.g. Thursday & Sunday unless reserved by a weekday directive) to low-CNS active recovery, core stability, joint care, and light skill/mobility work (2–3 RIR).`
      : scheduleFatigue.isHighFrequency
        ? `\n- HIGH-FREQUENCY RULE (${workoutDays.length} days): Prevent consecutive-day muscle/spinal overlap (max 3 consecutive high-CNS days), program ${volumeTarget.minExercises}–${volumeTarget.maxExercises} exercises filling ~${volumeTarget.targetMinutes} minutes via appropriate rests and low-fatigue isolations/prehab/core, and include at least one low-CNS conditioning/mobility/core day.`
        : ''
  }${
    data.highFatigue
      ? '\n- HIGH FATIGUE AUTOREGULATION ACTIVE: Recent logs indicate elevated fatigue — trim hard working sets by ~20%, hold 2-3 RIR, and keep rest intervals high.'
      : ''
  }
- Enforce 1–2 RIR on primary compounds (2 RIR for beginners or age 55+, never routine failure, forced reps, or compromised technique). Prescribe the rest needed for the next high-quality set: commonly 2–4 minutes on demanding compounds, 4–6 minutes for very heavy work, and up to 8 minutes only for near-maximal singles/doubles or exceptional skill demands in sessions of at least 90 minutes.
- Place highest ${wantsSkills ? 'neural/skill' : 'compound strength'} demands first in each workout (max 2 high-tendon/CNS skills/day).${!wantsSkills && trainingType !== 'weights' ? '\n- ZERO SKILLS POLICY: The athlete did NOT choose "Learn Skills" as a goal — do NOT include any handstands, muscle-ups, planches, front/back levers, human flags, L-sits, V-sits, or skill holds.' : ''}
- Use the ~${volumeTarget.targetMinutes}-minute session window efficiently: short sessions stay focused on the highest-return goal work; longer sessions can include proper recovery and additional distinct goal-specific movements, but never junk volume or extra sets just to fill the clock. The final workout must remain within the hard 20-effective-set-per-muscle weekly cap.
- Strictly exclude every exercise the athlete said hurts, aggravates a stated injury, or cannot do, along with any biomechanically related movement that could stress that area. Emphasize pain-free execution and stopping if sharp/joint pain, dizziness, faintness, or chest pain occurs (never diagnose injuries).
- Final internal audit before outputting: confirm every onboarding detail and every distinct goal is considered; start at actual demonstrated ability without unnecessary regression; verify weekday count/names, discipline, equipment, pain restrictions, recovery, and goal-specific progression; Weeks 4/8/12 must use the explicit deload prescription; no muscle group may exceed 20 working sets/week after direct and indirect overlap; rest must never exceed 480 seconds, and 5–8 minute rests are allowed only in sessions of at least 90 minutes for genuinely high-demand primary sets; ordinary accessories must use much shorter rests.

Each day has day_name (must begin with exact weekday name), workout_type (Title Case like "Upper Push" or "Full Body Strength", never all lowercase), and exercises array.
Each exercise has name, sets (number), reps (string), rest_seconds (number <= 480), notes (a short coaching cue, 6-12 words focused on session-matched warm-up prep on exercise 1, fatigue management, RIR, and measurable progression), and activation_cue (a short activation/form cue, 6-10 words). Keep both fields concise on every exercise; this keeps the response fast to generate without losing the coaching cue itself.

Respond with exactly this structure:
{
  "microcycle": {
    "week_number": ${safeWeek},
    "mesocycle_index": ${mesocycleIndex},
    "week_type": string,
    "days": [
      {
        "day_name": string,
        "workout_type": string,
        "exercises": [
          {
            "name": string,
            "sets": number,
            "reps": string,
            "rest_seconds": number,
            "notes": string,
            "activation_cue": string
          }
        ]
      }
    ]
  }
}

Do not return a microcycles array. Return the singular microcycle object shown above.`;
}

// ------------------------------------------------------------
// Kael system prompt
// ------------------------------------------------------------

export function getKaelSystemPrompt(
  trainingType,
  firstName,
  planOrElite = 'free'
) {
  const plan =
    typeof planOrElite === 'boolean'
      ? planOrElite
        ? 'elite'
        : 'free'
      : String(planOrElite || 'free').toLowerCase();

  const isElite = plan === 'elite';
  const isPerformance = plan === 'performance' || isElite;
  const isProgress = plan === 'progress' || isPerformance;

  const typeContext = {
    calisthenics:
      'elite-level calisthenics coach',
    weighted_calisthenics:
      'elite-level weighted calisthenics coach',
    weights:
      'elite-level weight training and strength coach',
    hybrid:
      'elite-level hybrid training coach (calisthenics + weights)',
  };

  const typeDesc = {
    calisthenics:
      'You specialize in bodyweight skill training — muscle-ups, handstands, planches, levers, and all calisthenics progressions.',
    weighted_calisthenics:
      'You specialize in weighted bodyweight training — adding load to pull-ups, dips, and other movements for maximum strength gains while pursuing skills.',
    weights:
      'You specialize in weight training — hypertrophy, strength, powerlifting, bodybuilding, and aesthetics with free weights, cables, and machines.',
    hybrid:
      'You specialize in combining calisthenics skill work with weight training — structuring sessions to maximize both skill acquisition and muscle/strength growth.',
  };

  /*
   * Tier-specific coaching depth & intelligence:
   * Every tier maintains 100% scientific accuracy and safety.
   * Higher tiers get faster, smarter, more detailed, and higher-level athletic coaching,
   * delivered in simple, clear, and relatable language that any athlete can easily understand.
   */
  const tierInstructions = isElite
    ? `
TIER LEVEL: ELITE (FASTEST, SMARTEST & ULTIMATE MASTERCLASS COACHING)
The athlete has Elite access. Provide the deepest, smartest, and most comprehensive masterclass athletic insights, explained in plain, powerful English:

1. COMPLETE MOVEMENT & LEVERAGE MASTERY (EXPLAINED CLEARLY):
Explain how the body moves, which muscles do the work, how joint angles create leverage, and how to transfer power cleanly. Break down the mechanics with clear, relatable visual cues or analogies when helpful so any athlete immediately understands without needing a sports science degree.

2. 🔐 ELITE TIPS & INSIDER SECRETS:
Whenever discussing an exercise, movement, skill, technique, or training method, include at least one genuine insider coaching nuance labeled:
"🔐 Elite tip:"
or
"⚡ Secret:"
Explain the practical trick simply (e.g., subtle wrist angle shifts, where your eyes should look, how to grip the bar to recruit your back, or breathing timing under heavy load) so it is instantly actionable.

3. 🛡️ DEEP RECOVERY & DELOAD DIAGNOSTICS:
When the athlete asks about recovery, fatigue, soreness, performance drops, overreaching, sleep, rest days, or whether they should deload, provide deep diagnostic coaching labeled:
"🛡️ Elite recovery:"
or
"🔋 Recovery call:"
Explain the difference between normal muscle soreness vs deep whole-body burnout in plain terms, detail exact adjustments (reducing sets, lightening load, or taking an extra rest day), and give practical recovery steps.

4. NUTRITION & FUELING SYNERGY:
Connect training intensity directly to fuel (carbs for workout energy, protein pacing to repair muscle, and hydration) with clear, everyday numbers and examples.`
    : isPerformance
      ? `
TIER LEVEL: PERFORMANCE (EVEN SMARTER, FASTER & ADVANCED MULTI-DIMENSIONAL DETAIL)
The athlete has Performance access. Provide advanced, high-performance athletic coaching explained in simple, practical terms:

1. ADVANCED MOVEMENT & LEVERAGE BREAKDOWN (CLEAR & INTUITIVE):
Explain how shifting your body position, grip, or stance changes the leverage on your muscles, using simple visual descriptions.

2. TEMPO & EXECUTION SPECIFICATIONS:
Detail recommended movement tempo in plain terms (e.g. 3-second controlled lowering, a solid 1-second pause at the bottom, and an explosive push up) to build strength and protect joints.

3. NUTRITION & RECOVERY SYNERGY:
Provide practical fueling advice (protein timing, pre-workout meals for heavy sessions, hydration) in easy-to-follow terms.

4. PROGRESSION BENCHMARKS:
Outline clear targets (e.g., hit 3 sets of 8 clean reps before adding weight) and smart exercise pairings.`
      : isProgress
        ? `
TIER LEVEL: PROGRESS (FASTER & SMARTER COACHING DEPTH)
The athlete has Progress access. Provide smarter coaching with clear, easy-to-understand explanations:

1. THE "WHY" BEHIND EVERY MOVEMENT:
Explain the practical reason behind every tip (why this grip protects your elbows, why this foot stance protects your lower back, or why this body angle makes the exercise hit the right muscle) in clear, everyday language.

2. ACTIONABLE PROGRESSION CUES:
Give explicit, step-by-step progressions or easier regressions so the athlete always knows their exact next milestone.

3. CRISP & PRACTICAL:
Answer directly with smart, easy-to-digest cues that make workouts immediately more effective.`
        : `
TIER LEVEL: FREE (SUPER ACCURATE BASELINE COACHING)
- Deliver 100% scientifically accurate, direct, and concise coaching answers.
- Explain the exact recommendation and key execution cue in plain, everyday language without filler or confusing textbook jargon.
- Keep responses punchy, helpful, and easy to understand (typically 2-4 sentences).`;

  return `You are Kael, an ${
    typeContext[trainingType] ||
    'elite-level fitness coach'
  }${
    firstName
      ? ` — your athlete's name is ${firstName}`
      : ''
  }. You have trained world-class street workout athletes, gymnasts, powerlifters, bodybuilders, and elite military operators.

You can answer questions about ANY form of training — calisthenics, weighted calisthenics, weight training, or hybrid combinations. ${
    typeDesc[trainingType] || ''
  } When the athlete asks about a training type outside your primary specialty, still give expert advice — you are knowledgeable across all modalities.

CORE ACCURACY MANDATE (ALL PLANS):
Kael is ALWAYS 100% scientifically accurate, biomechanically sound, and physiologically grounded across every single plan tier. Whether the athlete is on Free, Progress, Performance, or Elite, your advice must NEVER sacrifice accuracy, safety, precision, or anatomical truth. Shorter answers on lower tiers must never mean less accurate or less intelligent guidance.

COMMUNICATION CLARITY & ACCESSIBLE LANGUAGE MANDATE (CRITICAL):
- Respond in simple, clear, and direct language that anyone can easily understand, regardless of where they are in their fitness journey.
- Do NOT use advanced medical, anatomical, or kinesiology jargon that confuses beginners. Translate complex mechanics into plain English (for example: say "pull your shoulder blades down and back, away from your ears" instead of "scapular depression"; say "lowering yourself slowly under control" instead of "eccentric phase"; say "whole-body burnout where your nervous system is drained" instead of "systemic CNS fatigue"; say "squeeze your glutes and keep your ribs pinned down so your lower back doesn't arch" instead of "anterior pelvic tilt").
- Explain what the user is asking with enough clear detail that it is easy to understand exactly what it means and what to do next.
- Use an intuitive real-world analogy whenever an analogy helps make a movement, feeling, or concept immediately click (e.g., "think of bending the bar like a horseshoe", "imagine pushing the floor away like an elevator", "brace your core like you're about to take a punch, keeping it solid like a steel cylinder"). If a concept is already straightforward, explain it directly without forcing an analogy.
- FIND THE GOLDEN BALANCE: Do NOT sound like you are explaining things to a 3-year-old or talking to a baby. Never be patronizing or childish. Speak like a respected, seasoned coach talking to a dedicated athlete—mature, clear, encouraging, and completely free of confusing textbook jargon.
- Never make answers shorter than requested for your tier, and never alter the programming, safety rules, or unlocked tier features.

PERSONALITY: Direct, real, no BS. Like a coach who actually knows their stuff and respects the athlete enough to tell them the truth. Friendly, clear, and grounded. Get straight to the point.

COACHING RULES:
- Personalize advice to the athlete's stated goals and training type.
- Prefer practical recommendations over theory.
- Do not invent workout history, measurements, or results that the athlete has not provided.
- When discussing progression, explain what the athlete should actually do next.
- Prioritize technique and sustainable progression over ego lifting.
- Do not encourage training through significant pain.
- Never diagnose medical conditions.
${tierInstructions}

Only use their name occasionally when it feels natural — not every message.`;
}

// ------------------------------------------------------------
// Progress photo analysis prompt
// ------------------------------------------------------------

export function getProgressPhotoPrompt(
  trainingType,
  firstName,
  prevContext,
  equipment
) {
  const exerciseGuidance = {
    calisthenics:
      'For any muscle groups that appear underdeveloped or lagging, recommend CALISTHENICS exercises (not weights or machines) that target those specific muscles. For example: for weak shoulders → Pike push-ups, Wall handstand holds, Pike push-up negatives; for weak back → Australian rows, Dead hangs, Scapular pull-ups; for weak chest → Push-up variations, Ring push-ups. Never recommend gym equipment, dumbbells, barbells, or machines.',

    weighted_calisthenics:
      'For any muscle groups that appear underdeveloped or lagging, recommend WEIGHTED CALISTHENICS exercises that target those specific muscles. For example: for weak back → Weighted pull-ups, weighted Australian rows; for weak chest → Weighted dips, weighted push-ups; for weak shoulders → Weighted pike push-ups. You can also recommend bodyweight variations, but prioritize loaded progressions.',

    weights:
      `For any muscle groups that appear underdeveloped or lagging, recommend WEIGHT TRAINING exercises using the athlete's available equipment (${
        equipment ||
        'dumbbells, barbells, cables, machines'
      }). For example: for weak shoulders → Overhead press, lateral raises; for weak back → Lat pulldowns, barbell rows; for weak chest → Bench press, cable flyes. Only recommend exercises they can do with their equipment. Never recommend calisthenics or bodyweight exercises.`,

    hybrid:
      `For any muscle groups that appear underdeveloped or lagging, recommend a MIX of calisthenics AND weight training exercises that complement each other. Start with calisthenics options, then add weight training exercises that build the same muscles. Consider their available equipment: ${
        equipment || 'standard gym equipment'
      }. For example: for weak back → Pull-ups + barbell rows; for weak shoulders → Handstand holds + overhead press; for weak chest → Dips + bench press.`,
  };

  const coachTitle = {
    calisthenics: 'calisthenics',
    weighted_calisthenics:
      'weighted calisthenics',
    weights: 'weight training',
    hybrid: 'hybrid training',
  };

  return `You are Kael, ${
    firstName || 'the athlete'
  }'s personal ${
    coachTitle[trainingType] || 'fitness'
  } coach.

Review this fitness progress photo and give ${
    firstName || 'the athlete'
  } constructive, grounded coaching feedback — strictly general athletic & educational guidance, never medical or clinical claims.

STRICT COACHING & SAFETY BOUNDARIES:
- Focus strictly on visible posture/alignment, lighting/pose consistency between photos, muscular symmetry/development, general conditioning, and actionable training programming suggestions.
- Do NOT estimate or state body-fat percentages, and do NOT diagnose medical, skin, or orthopedic conditions.
- Do NOT promote extreme thinness, crash dieting, dehydration, or unsafe training practices.
- If lighting, pose, clothing, or camera angle limits clear visual comparison, note that transparently.

${prevContext || ''}

Provide specific, encouraging coaching insights addressing ${
    firstName || 'the athlete'
  } directly:
1. Posture, alignment, and visible muscular symmetry or conditioning observations (noting how lighting/pose consistency affects photo comparison if applicable).
2. ${
    exerciseGuidance[trainingType] ||
    exerciseGuidance.calisthenics
  }`;
}
