import { hasLearnSkillsGoal } from './programExclusions.js';
import {
  resolveWorkoutDays,
  analyzeScheduleFatigue,
  parseOnboardingPreferences,
  computeSessionVolumeTarget,
  extractAthleteGoalsProfile,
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
  if (gender === 'male') {
    return 'Male: volume-heavy, push/pull balance, scapular stability, strict form. Prioritize CNS recovery with adequate rest days.';
  }

  if (gender === 'female') {
    return 'Female: use individualized volume and intensity rather than assuming one fixed rep range. Prioritize posterior-chain development, core stability, hip mobility, controlled eccentrics, and recovery. Hormonal-cycle considerations should only be used when the athlete provides relevant information and wants it incorporated.';
  }

  return 'Gender-neutral: balanced approach, moderate volume, focus on form and progressive overload.';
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
  const scheduleFatigue = analyzeScheduleFatigue(workoutDays, prefs.sessionMinutes);
  const volumeTarget = computeSessionVolumeTarget({
    sessionMinutes: prefs.sessionMinutes,
    level: data.level,
    scheduleFatigue,
  });
  const parts = [buildAthleteProfile(data)];

  parts.push(`TRAINING MODALITY: ${trainingType || 'calisthenics'}`);
  parts.push(
    `EXACT WORKOUT DAYS (${workoutDays.length} days/week): ${workoutDays.join(', ')}. You MUST create EXACTLY ${workoutDays.length} workout day(s) per week in chronological order, and each day_name MUST start with the exact weekday name (e.g., "${workoutDays[0]} - Upper Push Hypertrophy"). NEVER write "Day 1", "Day 2", etc.`
  );

  const sessionArchitectureGuide =
    volumeTarget.targetMinutes >= 135
      ? `5-BLOCK ATHLETIC MARATHON ARCHITECTURE FOR 2.5–3 HOUR (${volumeTarget.targetMinutes}-MIN) SESSIONS (HIGH STIMULUS, ZERO OVERTRAINING):
- NEVER cram 32–48 failure sets or 6 redundant chest/leg exercises into one day! Fill the athlete's ${Math.round((volumeTarget.targetMinutes / 60) * 10) / 10}-hour window intelligently with ${volumeTarget.minExercises}–${volumeTarget.maxExercises} purposeful, non-redundant exercises totaling ~${volumeTarget.minSets}–${volumeTarget.maxSets} hard resistance working sets max per primary day (leaving 1–2 RIR) plus extended rest, prehab, and Zone-2 capacity work:
  1. BLOCK 1 (Exercises 1–2 · Fresh CNS Priority): Primary skill progression (if Learn Skills is active) and/or top heavy compound lift (3–4 sets, 150–180s rest, 1–2 RIR + thorough warm-up ramps).
  2. BLOCK 2 (Exercises 3–4 · Secondary Compound Strength & Volume): Two complementary multi-joint pressing/pulling/lower angles (3–4 sets each, 120–150s rest, 1–2 RIR).
  3. BLOCK 3 (Exercises 5–7 · Targeted Hypertrophy & Unilateral Stabilizers): High-SFR isolations & unilateral work aligned with goals/lagging muscles (3 sets each, 75–90s rest, 1–2 RIR).
  4. BLOCK 4 (Exercises 8–10 · Joint Prehab, Tendon Care & Direct Core Compression): Rotator cuff/scapular/wrist/calf resilience + direct anti-extension/compression core (2–3 sets, 60s rest, zero joint grinding).
  5. BLOCK 5 (Final Block · Zone-2 Aerobic Work-Capacity & Mobility Cooldown): ${volumeTarget.zone2Minutes || 45} min steady Zone-2 aerobic work or mobility cooldown so a 2.5–3 hour training window builds real endurance and work capacity without systemic CNS burnout or DOMS.`
      : volumeTarget.targetMinutes >= 105
        ? `MULTI-BLOCK ARCHITECTURE FOR ~2-HOUR (${volumeTarget.targetMinutes}-MIN) SESSIONS (HIGH STIMULUS, ZERO OVERTRAINING):
- Fill the athlete's ~${volumeTarget.targetMinutes}-minute session (${Math.round((volumeTarget.targetMinutes / 60) * 10) / 10} hours) with ${volumeTarget.minExercises}–${volumeTarget.maxExercises} purposeful, non-redundant exercises capped at ~${volumeTarget.minSets}–${volumeTarget.maxSets} hard resistance sets per primary training day plus Zone-2/mobility:
  1. BLOCK 1 (Exercises 1–2 · Fresh CNS Priority): Primary skill progression (if Learn Skills is active) and/or heavy primary compound lift (3–4 sets, 120–180s rest, 1–2 RIR).
  2. BLOCK 2 (Exercises 3–4 · Secondary Compound Strength & Volume): Complementary multi-joint angle (e.g. incline press + dips, or vertical + horizontal pulls, 3–4 sets each, 90–120s rest).
  3. BLOCK 3 (Exercises 5–7 · Targeted Hypertrophy, Unilateral & Weak-Point Work): High-SFR isolations & unilateral stabilizers aligned with goals/lagging muscles (3 sets each, 60–90s rest).
  4. BLOCK 4 (Exercises 8–9 · Core Compression, Joint Prehab & Zone-2 Conditioning): Direct core work, scapular/rotator-cuff prehab, and ${volumeTarget.zone2Minutes || 25} min steady Zone-2 aerobic work (60–75s rest).`
        : volumeTarget.targetMinutes >= 68
          ? `STRUCTURED EXTENDED SESSION (~${volumeTarget.targetMinutes} MIN):
- Program ${volumeTarget.minExercises}–${volumeTarget.maxExercises} exercises totaling ~${volumeTarget.minSets}–${volumeTarget.maxSets} working sets per primary day: 2 primary compounds/skills (3–4 sets, 120–150s rest), 2 secondary compounds (3 sets, 90s rest), and 2–4 targeted hypertrophy accessories, joint prehab, and core finishers (3 sets, 60–75s rest).`
          : volumeTarget.targetMinutes >= 38
            ? `COMPLETE FOCUSED SESSION (~${volumeTarget.targetMinutes} MIN):
- Program ${volumeTarget.minExercises}–${volumeTarget.maxExercises} exercises totaling ~${volumeTarget.minSets}–${volumeTarget.maxSets} working sets per day: 1–2 primary compounds/skills (3–4 sets, 90–150s rest), 1–2 secondary compounds (3 sets, 75–90s rest), plus 1–2 hypertrophy/weak-point accessories and direct core/prehab (3 sets, 60s rest).`
            : volumeTarget.targetMinutes >= 26
              ? `TIME-EFFICIENT EXPRESS SESSION (~${volumeTarget.targetMinutes} MIN):
- Program ${volumeTarget.minExercises}–${volumeTarget.maxExercises} high-yield compound/antagonist exercises totaling ~${volumeTarget.minSets}–${volumeTarget.maxSets} sets with crisp 60–90s rests so the athlete finishes smoothly inside ${volumeTarget.targetMinutes} minutes.`
              : `ULTRA-DENSE MICRO / SUPERSET EXPRESS SESSION (~${volumeTarget.targetMinutes} MIN):
- Program EXACTLY ${volumeTarget.minExercises}–${volumeTarget.maxExercises} maximum-bang-for-your-buck compound or antagonist-paired exercises totaling ${volumeTarget.minSets}–${volumeTarget.maxSets} sets (3 sets each, crisp 60–75s rest or alternating supersets). Zero fluff, zero long isolation queues so every single minute counts inside ${volumeTarget.targetMinutes} minutes!`;

  parts.push(
    `SESSION DURATION & WORKOUT VOLUME BUDGET (STRICT): Target ~${volumeTarget.targetMinutes} minutes per workout (${volumeTarget.explicit ? 'EXPLICITLY REQUESTED BY ATHLETE' : 'standard full-length training session'}).
${sessionArchitectureGuide}`
  );

  if (scheduleFatigue.isEveryDay) {
    parts.push(
      `DAILY / 7-DAY-PER-WEEK ANTI-OVERTRAINING & RECOVERY ARCHITECTURE (CRITICAL): The athlete selected ALL 7 DAYS per week (every day, zero full rest days). You MUST engineer the split so they get strong stimulus while making overtraining mathematically impossible:
- NEVER hit the same primary muscle group heavily on consecutive calendar days — ALWAYS ensure 48–72 hours recovery between heavy sessions for chest, back, shoulders, quads, and hamstrings (including Sunday → Monday wrap-around!).
- NEVER place heavy spinal/axial loading (squats, deadlifts, heavy barbell rows, overhead barbell work) on back-to-back days.
- Cap hard resistance volume on primary days to ~${volumeTarget.minSets}–${volumeTarget.maxHardResistanceSets || volumeTarget.maxSets} hard sets max (compound sets <= ${scheduleFatigue.maxSetsPerCompound}, accessory sets <= ${scheduleFatigue.maxSetsPerAccessory}), keeping weekly direct volume per muscle well inside safe Maximum Recoverable Volume (MRV). Fill longer 2–3 hour windows productively via longer compound rest, joint prehab, core stability, and ${volumeTarget.zone2Minutes || 45} min steady Zone-2 aerobic conditioning — NEVER extra sets to failure.
- Make 2 NON-CONSECUTIVE days (specifically Day 4 / Thursday and Day 7 / Sunday) LOW-CNS ACTIVE-RECOVERY, JOINT-CARE & ZONE-2 DAYS (2–3 RIR, zero failure, scapular/rotator-cuff/wrist/ankle mobility flows, light core stability, and ${volumeTarget.recoveryZone2Minutes || 40} min steady Zone-2 blood-flow conditioning so Sunday leaves the athlete fresh for Monday!).
- Enforce 1–2 RIR on primary training days and 2–3 RIR on Low-CNS recovery days.`
    );
  } else if (scheduleFatigue.isHighFrequency) {
    parts.push(
      `HIGH-FREQUENCY / CONSECUTIVE-DAY ANTI-OVERTRAINING ARCHITECTURE (CRITICAL): The athlete trains ${scheduleFatigue.daysPerWeek} days/week (up to ${scheduleFatigue.maxConsecutiveDays} consecutive days).
- Rotate muscle groups intelligently (e.g., Push / Pull / Legs / Low-CNS Conditioning / Upper / Posterior) so EVERY major muscle group gets 48–72 hours of recovery between heavy sessions (including week wrap-around into Monday).
- Cap hard resistance volume at ~${volumeTarget.minSets}–${volumeTarget.maxHardResistanceSets || volumeTarget.maxSets} sets per primary day (compound sets <= ${scheduleFatigue.maxSetsPerCompound}, accessory <= ${scheduleFatigue.maxSetsPerAccessory}), avoiding consecutive spinal/CNS overload and staying safely below weekly MRV. Fill longer sessions via longer rests, prehab, core, and Zone-2 capacity rather than junk fatigue.
- Include at least one lower-CNS conditioning/mobility/core-focused session when 5+ consecutive days are scheduled, and keep all compounds at 1–2 RIR.`
    );
  } else {
    parts.push(
      `STIMULUS & RECOVERY BUDGET (${workoutDays.length} days/week): Guarantee sufficient hard stimulus (above MEV, 1–2 RIR on primary lifts) while capping hard resistance sets cleanly below MRV with >= 48 hours between heavy hits on the same muscle group, filling their full ~${volumeTarget.targetMinutes}-minute training window with purposeful compounds, accessories, prehab, core, and Zone-2 capacity when long sessions are requested.`
    );
  }

  if (currentSkills) {
    parts.push(`CURRENT SKILLS / CURRENT LIFTS & BASELINE: ${currentSkills}`);
  }
  parts.push(buildAiCalibrationDirective(data));

  const goalsProfile = extractAthleteGoalsProfile(data);
  if (goalsProfile.activeLabels.length > 0) {
    parts.push(
      `ACTIVE GOALS MANDATE (NON-NEGOTIABLE — EVERY GOAL MUST BE ACTIVELY TRAINED IN THE ACTUAL WORKOUTS):
- Athlete's active goals (${goalsProfile.activeLabels.length}): ${goalsProfile.activeLabels.join(' | ')}.
- Do NOT allow one goal to consume the whole week or let any goal disappear into a summary note. Distribute exercises, sets, rep brackets, and weekly slots so EVERY SINGLE goal above receives direct, measurable training stimulus each week without unnecessary interference.`
    );
  }

  if (fitnessGoals?.length) {
    parts.push(
      `SELECTED FITNESS GOALS: ${fitnessGoals.join(', ')}${goalDescription ? ` | Athlete goal details: ${goalDescription}` : ''}`
    );
  } else if (goalDescription) {
    parts.push(`GOALS: ${goalDescription}`);
  }

  if (weightGoals?.length) {
    parts.push(
      `WEIGHT TRAINING GOALS: ${weightGoals.join(', ')}`
    );
  }

  if (trainingType !== 'weights' && !wantsSkills) {
    parts.push(
      `SKILLS POLICY (STRICT): The athlete did NOT choose "Learn Skills" as part of their goals. DO NOT include ANY calisthenics skill progressions, skill holds, or gymnastics skills in their workouts (NO handstands, handstand holds, handstand push-ups, muscle-ups, planches, planche leans, front levers, back levers, elbow levers, human flags, L-sits, V-sits, mannas, or frog stands). Focus 100% on muscle, strength, conditioning, and core exercises aligned with their chosen goals.`
    );
  }

  if (timeframe) {
    parts.push(`GOAL TIMEFRAME: ${timeframe} (Calibrate progression pacing and milestones to fit this timeline.)`);
  }

  const eq = prefs.equipmentConstraints || {};
  const eqFlags = [];
  if (eq.hasBarbell) eqFlags.push('Barbell');
  if (eq.hasDumbbells) eqFlags.push('Dumbbells');
  if (eq.hasKettlebells) eqFlags.push('Kettlebells');
  if (eq.hasBench) eqFlags.push('Weight Bench');
  if (eq.hasCablesOrMachines) eqFlags.push('Cables/Machines');
  if (eq.hasPullupBar) eqFlags.push('Pull-up Bar');
  if (eq.hasDipBars) eqFlags.push('Dip/Parallel Bars');
  if (eq.hasRings) eqFlags.push('Gymnastic Rings');
  if (eq.hasParallettes) eqFlags.push('Parallettes');
  if (eq.hasBands) eqFlags.push('Resistance Bands');

  const missingEq = [];
  if (eq.noBarbell) missingEq.push('NO Barbell');
  if (eq.noDumbbells) missingEq.push('NO Dumbbells');
  if (eq.noBench) missingEq.push('NO Weight Bench (use floor/standing presses & unsupported rows)');
  if (eq.noCablesOrMachines) missingEq.push('NO Cables or Machines');
  if (eq.noPullupBar) missingEq.push('NO Pull-up Bar');
  if (eq.noDipBars) missingEq.push('NO Dip/Parallel Bars');
  if (eq.noRings) missingEq.push('NO Gymnastic Rings / TRX');
  if (eq.noBands) missingEq.push('NO Resistance Bands');

  if (equipment || eqFlags.length || missingEq.length) {
    parts.push(
      `AVAILABLE EQUIPMENT INVENTORY (STRICT COMPLIANCE): ${equipment || 'Standard setup'}
- PERMITTED APPARATUS: ${eqFlags.length ? eqFlags.join(', ') : 'Floor / Bodyweight only'}.
- STRICTLY FORBIDDEN APPARATUS (DO NOT ASSUME OR PRESCRIBE): ${missingEq.length ? missingEq.join(' | ') : 'None'}.
- Having access to a full gym NEVER permits switching disciplines — keep Calisthenics 100% bodyweight/calisthenics, Weighted Calisthenics 100% loaded/unweighted calisthenics, and Weight Training 100% weights.`
    );
  }

  if (requirements) {
    parts.push(
      `REQUIREMENTS, INJURIES, PAIN & MOVEMENT EXCLUSIONS (NON-NEGOTIABLE): ${requirements}
- STRICT SAFETY & JOINT INTEGRITY RULE: If the athlete mentions ANYTHING that hurts, ANY injury, discomfort, or ANY exercise/movement they cannot do or dislike, DO NOT include that movement OR any biomechanically related exercise that loads or aggravates the painful/injured area anywhere in the program. Substitute safe, joint-friendly alternatives and maintain shoulder, spine, hip, knee, elbow, and wrist balance.`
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

const OUTPUT_FORMAT = `OUTPUT: Generate ALL 12 microcycles. Each microcycle has week_number (1-12), mesocycle_index (0, 1, or 2), and days array matching the athlete's EXACT workout days. Each day has day_name (MUST start with the exact weekday name, e.g., "Monday - Upper Push Hypertrophy", NEVER "Day 1"), workout_type, and exercises array. Each exercise has name, sets (number), reps (string like "5" or "8-10" or "6s hold"), rest_seconds (number), notes (coaching cue string), and activation_cue (concise activation and form cue string — see Hunter Stein method).`;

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
  return `── 12-WEEK STRUCTURE, READINESS PROGRESSION & PERFORMANCE REST ENGINE (MANDATORY) ──
Every workout program must reflect experienced strength & conditioning judgment: every workout has a clear purpose, every goal is actively trained, and safety governs how goals are pursued.

1. 12-WEEK PROGRESSIVE PERIODIZATION ARCHITECTURE:
   - Weeks 1–3 (Foundation & Calibration): Establish baseline, movement quality, technique, and sustainable training volume (2–3 RIR).
   - Week 4 (Consolidation / Deload): Reduced volume (-35 to -40%) and submax loads (3–4 RIR) to consolidate technique, absorb training, and evaluate response.
   - Weeks 5–7 (Progressive Development): Build systematically on Week 1–3 foundations via readiness-based progression (2 RIR -> 1–2 RIR).
   - Week 8 (Recovery & Consolidation Deload): Reduce accumulated fatigue (-35 to -45% volume, 3–4 RIR) and recalibrate; avoid forced progression under fatigue.
   - Weeks 9–11 (Goal-Specific Development): Sharpen training toward EVERY stated athlete goal with crisp quality and purposeful volume (strictly 1–2 RIR ceiling; NO reckless failure grinding).
   - Week 12 (Consolidation & Safe Submaximal Assessment): Reduced volume taper (2 RIR) comparing clean submaximal reps, hold quality, and control against Week 1 baselines to assess improvement cleanly — NEVER prescribe unsafe maximum-effort 1RM or failure PR tests.

2. PROXIMITY TO FAILURE & READINESS-BASED PROGRESSION (NO FIXED-WEEK FORCED JUMPS):
   - Keep working sets at 1–2 Reps In Reserve (RIR) on primary compounds and skills (2–3 RIR for beginners, skill learners, and recovery sessions). NEVER grind primary lifts or complex skills to form breakdown or absolute failure.
   - Advance load, reps, holds, or difficulty ONLY when readiness criteria are met: completing all target sets cleanly with proper form and 1–2 RIR without joint pain or excessive soreness.

3. STIMULUS-TO-FATIGUE RATIO (SFR) & NEURAL SEQUENCING:
   - Place the most neurologically demanding work (${wantsSkills ? 'technical calisthenics skills, ' : ''}heavy compound lifts, explosive power, primary bodyweight compounds) FIRST when fresh, followed by secondary compounds, then targeted hypertrophy/unilateral accessories, core, prehab, and conditioning at the END.

4. ADEQUATE REST INTERVALS FOR PEAK PERFORMANCE (NON-NEGOTIABLE):
   - NEVER slash rest periods on skills or heavy compounds just because fat loss or endurance is a goal — keep full recovery intervals so technique, bar speed, and force production stay maximal:
     * High-skill gymnastics / explosive power (Muscle-up, Front Lever, Planche, Handstand, HSPU, Human Flag): 150–180s rest (minimum 120s even on tighter schedules).
     * Heavy primary compounds (Squat, Deadlift/RDL, Bench, Overhead Press, Barbell Row, Weighted Pull-up/Dip): 120–180s rest for complete ATP-PCr and CNS restoration.
     * Secondary multi-joint compounds: 90–120s rest.
     * Hypertrophy isolations, prehab, and core: 60–90s rest.
   - Build endurance/fat-loss conditioning via smart scheduling and dedicated Zone-2 / finisher blocks rather than turning primary strength sets into sloppy, oxygen-starved circuits.

5. SESSION-SPECIFIC WARM-UP, JOINT BALANCE & INJURY SAFETY:
   - Include concise session-specific warm-up & ramp prep guidance on Exercise 1's notes (5–8 min general/joint prep + 2–3 submax warm-up ramp sets that activate without fatiguing working sets).
   - Balance vertical/horizontal push and pull volume, protect tendons/rotator cuffs/spine/knees/wrists, and stop/substitute any exercise causing sharp, unusual, or worsening joint pain (never diagnose medical conditions; refer persistent pain to a qualified professional).`;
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

── PROGRAM DESIGN RULES & SILENT INTERNAL QUALITY AUDIT ──
1. ACTIVE MULTI-GOAL COVERAGE: Every single goal the athlete stated must receive direct weekly exercise stimulus with clear progression — if a goal exceeds current readiness, program its exact prerequisite pathway.
2. Coherent 12-week macrocycle aligned with Weeks 1–3 Foundation & Calibration, Week 4 Consolidation Deload, Weeks 5–7 Progressive Development, Week 8 Recovery Deload, Weeks 9–11 Goal-Specific Development, Week 12 Consolidation & Safe Submaximal Assessment.
3. Proximity to Failure: Enforce 1–2 RIR ceiling (2–3 RIR beginners/skills/deloads). Never prescribe unsafe max 1RM or failure PR tests.
4. Neural Sequencing: Place ${wantsSkills ? 'highest skill demands and heavy compound lifts' : 'heavy compound lifts and primary bodyweight movements'} first when fresh; include brief session-specific warm-up & ramp prep on Exercise 1's notes.
5. Optimal Performance Rest Intervals: Prescribe 120–180s on skills & heavy compounds (never rush rest for endurance/fat-loss), 90–120s on secondary compounds, and 60–90s on isolations/core.
6. Eliminate junk volume: calibrate exercise count and working sets directly to the athlete's SESSION DURATION & WORKOUT VOLUME BUDGET.
7. Strictly respect training discipline, exact equipment inventory (zero forbidden equipment), exact workout weekdays, and every injury/limitation exclusion.
8. Every exercise must have a specific activation_cue, numeric sets, string reps, numeric rest_seconds, and concise safety/progression notes.
9. SILENT INTERNAL QUALITY AUDIT BEFORE OUTPUTTING JSON: Before emitting your final JSON, mentally verify: (a) ALL stated goals are actively trained, (b) ZERO missing equipment or banned injury movements appear, (c) discipline boundaries are 100% pure, (d) difficulty & prerequisite pathways match current ability, (e) rest_seconds ensure peak performance, (f) warm-up prep is noted concisely on Exercise 1, and (g) exact workout weekdays & duration match.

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
      name: 'Foundation & Calibration',
      focus:
        'Weeks 1-3 establish baseline, movement quality, technique, and sustainable volume (2-3 RIR); Week 4 Consolidation Deload clears fatigue and cements mechanics.',
      intensity: 'moderate (2-3 RIR; W4 Consolidation Deload)',
    },
    {
      name: 'Progressive Development & Consolidation',
      focus:
        'Weeks 5-7 apply readiness-based progression in load, reps, and skill variations (1-2 RIR); Week 8 Recovery Deload reduces fatigue and recalibrates.',
      intensity: 'moderate to high (1-2 RIR; W8 Recovery Deload)',
    },
    {
      name: 'Goal-Specific Development & Assessment',
      focus:
        'Weeks 9-11 sharpen training toward every stated goal cleanly at 1-2 RIR; Week 12 Consolidation & Safe Assessment Taper compares clean submax performance vs Week 1.',
      intensity: 'high specificity with submaximal W12 assessment (1-2 RIR)',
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

Week ${weekEnd} may be a reduced-fatigue/deload week when justified by the athlete's training status and the overall 12-week structure.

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

Each day has day_name (must start with the exact weekday name, e.g. "Monday - Upper Push", NEVER "Day 1"), workout_type, and exercises array.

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
        ? 'Foundation & Calibration'
        : mesocycleIndex === 1
          ? 'Progressive Development & Consolidation'
          : 'Goal-Specific Development & Assessment',
    focus:
      mesocycleIndex === 0
        ? 'Baseline calibration, technique mastery, and Week 4 consolidation'
        : mesocycleIndex === 1
          ? 'Readiness-based progressive development and Week 8 recovery'
          : 'Goal-specific sharpening and Week 12 safe submaximal assessment',
    intensity:
      safeWeek === 12
        ? 'assessment taper (2 RIR submax benchmark)'
        : safeWeek % 4 === 0
          ? 'deload / consolidation'
          : 'moderate to high (1-2 RIR)',
    week_start: safeWeek,
    week_end: safeWeek,
  };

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
  const scheduleFatigue = analyzeScheduleFatigue(workoutDays, prefs.sessionMinutes);
  const volumeTarget = computeSessionVolumeTarget({
    sessionMinutes: prefs.sessionMinutes,
    level: data.level,
    scheduleFatigue,
  });

  return `${baseRules}

OUTPUT: Return ONLY a JSON object containing ONE weekly microcycle for week ${safeWeek}.
The microcycle must use mesocycle_index ${mesocycleIndex} and week_type appropriate for the week (${
    safeWeek === 4
      ? 'Consolidation (Deload)'
      : safeWeek === 8
        ? 'Recovery (Deload)'
        : safeWeek === 12
          ? 'Assessment (Taper)'
          : safeWeek <= 3
            ? 'Foundation & Calibration'
            : safeWeek <= 7
              ? 'Progressive Development'
              : 'Goal-Specific Development'
  }).

SCHEDULE & NAMING MANDATE (STRICT):
- Program EXACTLY ${workoutDays.length} workout day(s) for these exact days: ${workoutDays.join(', ')}.
- Every day's "day_name" MUST start with the exact weekday name (for example: "${workoutDays[0]} - Upper Push Hypertrophy"), NEVER "Day 1", "Day 2", etc.

SESSION DURATION & VOLUME TARGET (STRICT — DO NOT UNDER-PROGRAM):
- Target workout duration: ~${volumeTarget.targetMinutes} minutes per session.
- Include ${volumeTarget.minExercises}–${volumeTarget.maxExercises} distinct, complementary exercises on primary training days (~${volumeTarget.minSets}–${volumeTarget.maxSets} total working sets per session; ${volumeTarget.recoveryExercises} exercises on Low-CNS recovery days). Never return a short 3–4 exercise session when the athlete has ${volumeTarget.targetMinutes >= 75 ? '75–120+' : '50+'} minutes available!

FATIGUE MANAGEMENT, REST PERFORMANCE & MULTI-GOAL MANDATE:
- Actively address EVERY SINGLE goal the athlete stated — if a goal exceeds current readiness, start with its exact safe prerequisite pathway.
- EXACT SKILL & STRENGTH STARTING CALIBRATION (STRICT): Respect the athlete's exact current skills, working lifts, and experience tier ("beginner", "intermediate", "advanced", "elite"). NEVER regress an advanced or skilled athlete back to beginner prerequisites they already surpass — AND never force an unready beginner directly into advanced skills.${
    scheduleFatigue.isEveryDay
      ? `\n- 7-DAY EVERY-DAY RULE: Alternate primary muscle groups so no muscle is stressed heavily on back-to-back days, target ${volumeTarget.minExercises}–${volumeTarget.maxExercises} smartly distributed exercises (~${volumeTarget.compoundSets} sets on main lifts, 3 on low-fatigue accessories/prehab/core), and dedicate 2 non-consecutive days (e.g. Thursday & Sunday) to low-CNS active recovery, core stability, joint care, and light skill/mobility work (2–3 RIR).`
      : scheduleFatigue.isHighFrequency
        ? `\n- HIGH-FREQUENCY RULE (${workoutDays.length} days): Prevent consecutive-day muscle/spinal overlap, program ${volumeTarget.minExercises}–${volumeTarget.maxExercises} exercises filling ~${volumeTarget.targetMinutes} minutes via low-fatigue isolations/prehab/core, and include at least one low-CNS conditioning/mobility/core day.`
        : ''
  }
- REST TIMES FOR BEST PERFORMANCE (NON-NEGOTIABLE): Prescribe 120–180s rest on heavy compounds and skills (never slash rest below optimal performance even for endurance/fat-loss goals), 90–120s on secondary compounds, and 60–90s on isolations/core. Enforce 1–2 RIR (2–3 RIR for beginners/deloads).
- WARM-UP NOTE: Include a brief warm-up & ramp prep instruction on the first exercise's notes (5–8 min prep + 2 submax warm-up sets, never exhausting).
- Place highest ${wantsSkills ? 'neural/skill' : 'compound strength'} demands first in each workout.${!wantsSkills ? '\n- ZERO SKILLS POLICY: The athlete did NOT choose "Learn Skills" as a goal — do NOT include any handstands, muscle-ups, planches, front/back levers, human flags, L-sits, V-sits, or skill holds.' : ''}
- Strictly exclude every exercise the athlete said hurts, aggravates a stated injury, or cannot do, along with any biomechanically related movement that could stress that area, AND strictly forbid any equipment the athlete does not own.
- Balance push/pull movements for joint longevity while respecting every equipment constraint, focus area, and injury/limitation stated in onboarding.

Each day has day_name (must begin with exact weekday name), workout_type, and exercises array.
Each exercise has name, sets (number), reps (string), rest_seconds (number), notes (a short coaching cue, 6-10 words focused on fatigue management, RIR, and progression), and activation_cue (a short activation/form cue, 6-10 words). Keep both fields brief on every exercise; this keeps the response fast to generate without losing the cue itself.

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

Review this physique photo and give ${
    firstName || 'the athlete'
  } direct, genuine, personalized feedback — like a real coach would. Not clinical, not generic.

IMPORTANT BODY-FAT ESTIMATION LIMITATIONS:
- A photograph cannot establish an exact body-fat percentage.
- Give a visual ESTIMATE only.
- Provide a reasonable range rather than pretending the result is laboratory accurate.
- The midpoint is an estimate for graphing only.
- Do not claim medical or diagnostic accuracy.
- If lighting, pose, clothing, image quality, or camera angle makes estimation unreliable, say so.

${prevContext || ''}

Provide:
1. An estimated body fat percentage RANGE, such as "14-17%"
2. A numeric midpoint for graphing, such as 15.5
3. Specific visual insights — address ${
    firstName || 'the athlete'
  } directly. What muscles appear developed? Where is there visible progress? What areas visually lag behind? If there is a previous photo, compare only visible changes and explain that photo conditions can affect the comparison.
4. ${
    exerciseGuidance[trainingType] ||
    exerciseGuidance.calisthenics
  }`;
}
