/**
 * Athlete Skill, Strength & Experience Calibration Engine
 *
 * Ensures BOTH AI prompts AND deterministic scientific baselines accurately
 * reflect an athlete's current level, mastered skills, working lifts, and
 * stated goals — NEVER regressing advanced/elite athletes down to beginner
 * prerequisites they have already surpassed.
 */

const NEGATION_PATTERN =
  /\b(?:no|not|can'?t|cannot|unable\s+to|don'?t\s+have|do\s+not\s+have|haven'?t|never|struggle\s+with|working\s+towards?|want\s+to\s+learn|trying\s+to\s+(?:get|learn)|goal\s*(?:is|:))\s+/i;

const LEVEL_RANK = {
  beginner: 0,
  intermediate: 1,
  advanced: 2,
  elite: 3,
};

export function normalizeFitnessLevel(rawLevel = '') {
  const clean = String(rawLevel || '').trim().toLowerCase();
  if (clean === 'beginner' || clean === 'intermediate' || clean === 'advanced' || clean === 'elite') {
    return clean;
  }
  return 'intermediate';
}

function splitPositiveSkillClauses(rawText = '') {
  if (!rawText || typeof rawText !== 'string') return [];
  return rawText
    .split(/[\n,;•]+|(?:\.\s+)|(?:\b(?:and\s+(?:i\s+)?(?:want|trying|aiming|goal)|but\s+want|looking\s+to)\b)/i)
    .map((c) => c.trim())
    .filter(Boolean);
}

/**
 * Extracts clauses representing what the athlete ALREADY masters / lifts right now,
 * separating mastered baseline from future goals.
 */
function buildMasteredText(options = {}) {
  const currentSkills = String(options.currentSkills || options.current_skills || '').trim();
  const goalDesc = String(options.goalDescription || options.primary_goal || options.goal || '').trim();
  const requirements = String(options.requirements || options.training_requirements || '').trim();

  const positiveClauses = [];

  for (const clause of splitPositiveSkillClauses(currentSkills)) {
    const trimmed = clause.trim();
    if (!trimmed) continue;
    // Skip clauses explicitly stating they do NOT have the move
    if (
      /^(?:no|can'?t|cannot|unable|zero|none|working\s+on\s+first|learning\s+first)\b/i.test(trimmed)
    ) {
      continue;
    }
    // Trim trailing goal fragments inside the same sentence (e.g. "front lever touch, want to learn victorian")
    const beforeWant = trimmed.split(/\b(?:want(?:ing)?\s+to|trying\s+to|working\s+toward|goal\s*(?:is|:))\b/i)[0]?.trim();
    if (beforeWant && !NEGATION_PATTERN.test(beforeWant.slice(0, 22))) {
      positiveClauses.push(beforeWant);
    }
  }

  // Also capture explicit "I already have / can do / hold X" statements written in goalDescription or requirements
  const alreadyMatches = `${goalDesc}. ${requirements}`.match(
    /\b(?:already\s+(?:have|do|hold|mastered|hit|can\s+do)|currently\s+(?:have|hold|do|squat|bench|deadlift|pull|dip|press)|can\s+already\s+(?:do|hold))\s+[^.;\n]+/gi
  );
  if (alreadyMatches) {
    positiveClauses.push(...alreadyMatches);
  }

  return positiveClauses.join(' ; ').toLowerCase();
}

function detectSkillLadderStage(masteredText, levelRank) {
  // Front Lever ladder:
  // 0: none -> tuck FL
  // 1: tuck FL -> adv tuck FL
  // 2: adv tuck / one-leg FL -> half-lay / straddle FL
  // 3: straddle FL -> full FL / FL negatives
  // 4: full FL -> FL touch / FL pull-ups / dynamic FL raises
  // 5: FL touch / FL pull-ups / victorian -> FL touch holds, full FL pull-to-touch, victorian progressions
  let frontLever = levelRank >= 3 ? 3 : levelRank === 2 ? 2 : 0;
  if (/front\s*lever\s*touch|fl\s*touch|front\s*lever\s*pull[\s-]*up|touch\s*front\s*lever|victorian/.test(masteredText)) {
    frontLever = Math.max(frontLever, 5);
  } else if (/full\s*front\s*lever|full\s*fl\b|front\s*lever\s*(?:5|6|7|8|10|12|15)\s*s/.test(masteredText)) {
    frontLever = Math.max(frontLever, 4);
  } else if (/straddle\s*front\s*lever|straddle\s*fl\b|half[\s-]*lay\s*front\s*lever/.test(masteredText)) {
    frontLever = Math.max(frontLever, 3);
  } else if (/adv(?:anced)?\s*tuck\s*front\s*lever|single[\s-]*leg\s*front\s*lever|one[\s-]*leg\s*front\s*lever/.test(masteredText)) {
    frontLever = Math.max(frontLever, 2);
  } else if (/tuck\s*front\s*lever/.test(masteredText)) {
    frontLever = Math.max(frontLever, 1);
  } else if (/\bfront\s*lever\b/.test(masteredText)) {
    // Unqualified "front lever" inside mastered skills implies at least full front lever
    frontLever = Math.max(frontLever, 4);
  }

  // Planche ladder:
  // 0: lean/none -> lean & pseudo-planche pushups
  // 1: frog stand / pseudo planche -> tuck planche
  // 2: tuck planche -> adv tuck planche & tuck pushups
  // 3: adv tuck planche -> straddle planche hold & bent-arm press
  // 4: straddle planche -> full planche hold & straddle planche push-ups
  // 5: full planche / maltese -> full planche push-ups & ring maltese prep
  let planche = levelRank >= 3 ? 3 : levelRank === 2 ? 2 : 0;
  if (/full\s*planche\s*push[\s-]*up|maltese|planche\s*press\s*to\s*handstand/.test(masteredText)) {
    planche = Math.max(planche, 5);
  } else if (/full\s*planche|straddle\s*planche\s*push[\s-]*up/.test(masteredText)) {
    planche = Math.max(planche, 5);
  } else if (/straddle\s*planche/.test(masteredText)) {
    planche = Math.max(planche, 4);
  } else if (/adv(?:anced)?\s*tuck\s*planche/.test(masteredText)) {
    planche = Math.max(planche, 3);
  } else if (/tuck\s*planche/.test(masteredText)) {
    planche = Math.max(planche, 2);
  } else if (/frog\s*stand|crow\s*pose|pseudo[\s-]*planche|planche\s*lean/.test(masteredText)) {
    planche = Math.max(planche, 1);
  } else if (/\bplanche\b/.test(masteredText)) {
    planche = Math.max(planche, 4);
  }

  // Handstand / HSPU ladder:
  // 0: wall hold -> chest-to-wall HS
  // 1: wall hs -> shoulder taps / freestanding entries
  // 2: freestanding hs -> freestanding balance + wall HSPU negatives
  // 3: wall hspu -> strict wall/parallette HSPU & freestanding kick-press
  // 4: freestanding hspu / hspu -> deep freestanding HSPU & press to HS
  // 5: 90 deg pushup / oahs -> 90-degree pushups / OAHS flag prep
  let handstand = levelRank >= 3 ? 3 : levelRank === 2 ? 2 : 0;
  if (/90[\s-]*degree\s*push[\s-]*up|one[\s-]*arm\s*handstand|\boahs\b/.test(masteredText)) {
    handstand = Math.max(handstand, 5);
  } else if (/freestanding\s*(?:hspu|handstand\s*push[\s-]*up)|press\s*to\s*handstand|bent[\s-]*arm\s*press/.test(masteredText)) {
    handstand = Math.max(handstand, 4);
  } else if (/\bhspu\b|handstand\s*push[\s-]*up/.test(masteredText)) {
    handstand = Math.max(handstand, 3);
  } else if (/freestanding\s*handstand|handstand\s*(?:20|30|45|60)\s*s/.test(masteredText)) {
    handstand = Math.max(handstand, 2);
  } else if (/handstand/.test(masteredText)) {
    handstand = Math.max(handstand, 1);
  }

  // Muscle-up / Pulling power ladder:
  // 0: beginner -> strict pull-ups / inverted rows
  // 1: 8-12 pull-ups -> explosive chest-to-bar pull-ups
  // 2: kipping/band muscle-up -> strict bar muscle-up negatives & transitions
  // 3: strict muscle-up / 15+ pull-ups -> weighted / ring muscle-ups & explosive waist pull-ups
  // 4: weighted/ring muscle-up / OAP -> heavy weighted muscle-ups & one-arm pull-up progressions
  let muscleUp = levelRank >= 3 ? 3 : levelRank === 2 ? 2 : levelRank === 1 ? 1 : 0;
  if (/one[\s-]*arm\s*pull[\s-]*up|\boap\b|weighted\s*muscle[\s-]*up|ring\s*muscle[\s-]*up/.test(masteredText)) {
    muscleUp = Math.max(muscleUp, 4);
  } else if (/strict\s*(?:bar\s*)?muscle[\s-]*up|muscle[\s-]*ups?\b|1[5-9]\+?\s*pull|2\d\+?\s*pull/.test(masteredText)) {
    muscleUp = Math.max(muscleUp, 3);
  } else if (/muscle[\s-]*up|(?:8|9|10|11|12|13|14)\s*pull[\s-]*ups?/.test(masteredText)) {
    muscleUp = Math.max(muscleUp, 2);
  }

  // Flag / One-Arm Chin / Rings Cross flags
  const hasHumanFlag = /human\s*flag/.test(masteredText);
  const hasIronCross = /iron\s*cross/.test(masteredText);

  return {
    frontLever,
    planche,
    handstand,
    muscleUp,
    hasHumanFlag,
    hasIronCross,
  };
}

export function parseAthleteSkillAndStrengthCalibration(options = {}) {
  const level = normalizeFitnessLevel(options.level || options.fitnessLevel);
  let levelRank = LEVEL_RANK[level] ?? 1;

  const masteredText = buildMasteredText(options);
  const fullContextText = [
    options.currentSkills,
    options.goalDescription,
    options.primary_goal,
    options.requirements,
    options.equipment,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  // Promote effective level if stated skills/lifts clearly exceed selected badge
  const eliteSkillSignals =
    /front\s*lever\s*touch|full\s*front\s*lever|straddle\s*planche|full\s*planche|one[\s-]*arm\s*pull|iron\s*cross|maltese|90[\s-]*degree\s*push|freestanding\s*hspu/.test(
      masteredText
    );
  const advancedSkillSignals =
    /straddle\s*front\s*lever|adv(?:anced)?\s*tuck\s*planche|strict\s*muscle[\s-]*up|ring\s*muscle[\s-]*up|handstand\s*push[\s-]*up|\bhspu\b|human\s*flag|weighted\s*pull[\s-]*up|pistol\s*squat|dragon\s*flag/.test(
      masteredText
    );

  // Heavy weightlifting numbers detection (e.g. "bench 275", "squat 365", "deadlift 405")
  const hasHeavyLiftNumbers = /\b(?:bench(?:ed|ing)?\s*(?:[2-5]\d{2})|squat(?:ted|ting)?\s*(?:[3-6]\d{2})|deadlift(?:ed|ing)?\s*(?:[3-7]\d{2})|weighted\s*pull[\s-]*up[s]?\s*\+?\s*(?:[4-9]\d|1\d{2}))\b/i.test(
    masteredText
  );

  if (eliteSkillSignals) {
    levelRank = Math.max(levelRank, 3);
  } else if (advancedSkillSignals || hasHeavyLiftNumbers) {
    levelRank = Math.max(levelRank, 2);
  }

  const effectiveLevel =
    levelRank >= 3
      ? 'elite'
      : levelRank === 2
        ? 'advanced'
        : levelRank === 1
          ? 'intermediate'
          : 'beginner';

  const skillStage = detectSkillLadderStage(masteredText, levelRank);

  // Detect goals requested anywhere in goals/description/currentSkills
  const wantsFrontLever = /front[\s-]*lever/.test(fullContextText);
  const wantsPlanche = /planche/.test(fullContextText);
  const wantsHandstand = /handstand|\bhspu\b|press\s*to\s*handstand|90[\s-]*degree/.test(fullContextText);
  const wantsMuscleUp = /muscle[\s-]*up|one[\s-]*arm\s*pull|\boap\b/.test(fullContextText);
  const wantsHumanFlag = /human[\s-]*flag/.test(fullContextText);
  const wantsLsitVsit = /[lv][\s-]*sit|manna/.test(fullContextText);

  // Equipment constraints (so weight calibration still honors dumbbell-only / home gym / rings-only)
  const equipText = String(options.equipment || '').toLowerCase();
  const hasBarbellAccess =
    !equipText ||
    /full\s*gym|barbell|squat\s*rack|power\s*rack|olympic|commercial\s*gym/.test(equipText);
  const dumbbellsOnly =
    /dumbbell[s]?\s*only|only\s*dumbbell[s]?|no\s*barbell/.test(equipText) ||
    (/dumbbell/.test(equipText) && !/barbell|rack|full\s*gym|cable|machine/.test(equipText));
  const hasRings = /ring/.test(equipText);

  return {
    selectedLevel: level,
    effectiveLevel,
    levelRank,
    masteredText,
    skillStage,
    wantsFrontLever,
    wantsPlanche,
    wantsHandstand,
    wantsMuscleUp,
    wantsHumanFlag,
    wantsLsitVsit,
    hasBarbellAccess,
    dumbbellsOnly,
    hasRings,
  };
}

/**
 * Picks the exact next progressive skill exercise given the athlete's mastered stage,
 * so an athlete with e.g. Front Lever Touch starts at Front Lever Touch / Pulls, NEVER Tuck FL.
 */
export function selectCalibratedSkillExercise(skillType, calibration, isEveryDay = false) {
  const sets = isEveryDay ? 3 : 4;
  const stage = calibration?.skillStage || {};

  if (skillType === 'frontLever') {
    const s = stage.frontLever ?? 0;
    if (s >= 5) {
      return {
        name: 'Front Lever Touch Holds & Full Front Lever Pull-to-Touch',
        sets,
        reps: '4-6s / 3-4 reps',
        rest_seconds: 150,
        notes: 'High-CNS peak lever mastery performed first while fresh; pull bar to hips with locked arms (1-2 RIR).',
        activation_cue: 'Depress scapulae aggressively, drive bar into upper thighs/hips, keep ribs tucked.',
      };
    }
    if (s === 4) {
      return {
        name: 'Full Front Lever Holds & Straight-Arm Front Lever Touch Pulls',
        sets,
        reps: '6-10s / 3-5 reps',
        rest_seconds: 150,
        notes: 'Build horizontal hold mastery toward front lever touch with crisp straight-arm pulls (1-2 RIR).',
        activation_cue: 'Keep elbows 100% locked and squeeze glutes into hollow line.',
      };
    }
    if (s === 3) {
      return {
        name: 'Straddle / Half-Lay Front Lever Holds & Lever Negatives',
        sets,
        reps: '8-12s',
        rest_seconds: 120,
        notes: 'Progress straddle lever toward full extension while keeping shoulder blades packed (1-2 RIR).',
        activation_cue: 'Depress shoulders away from ears and drive hips to bar height.',
      };
    }
    if (s === 2) {
      return {
        name: 'Single-Leg / Half-Lay Front Lever Holds & Adv Tuck Pulls',
        sets,
        reps: '10-15s',
        rest_seconds: 120,
        notes: 'Extend leverage cleanly past advanced tuck without breaking flat back line (1-2 RIR).',
        activation_cue: 'Lock elbows completely straight and engage lats downward.',
      };
    }
    if (s === 1) {
      return {
        name: 'Advanced Tuck Front Lever Holds & Scapular Pulls',
        sets,
        reps: '12-18s',
        rest_seconds: 90,
        notes: 'Open hip angle to 90 degrees past basic tuck with flat thoracic posture (2 RIR).',
        activation_cue: 'Push shoulder blades down and pull arms back like a straight-arm pulldown.',
      };
    }
    return {
      name: 'Tuck Front Lever Hold / Negatives',
      sets: isEveryDay ? 3 : 4,
      reps: '15-20s',
      rest_seconds: 90,
      notes: 'Front lever pulling foundation performed first while CNS is fresh (2 RIR).',
      activation_cue: 'Keep elbows locked straight and depress shoulder blades.',
    };
  }

  if (skillType === 'planche') {
    const s = stage.planche ?? 0;
    if (s >= 5) {
      return {
        name: 'Full Planche Push-ups / Press to Handstand & Maltese Prep',
        sets,
        reps: '3-5',
        rest_seconds: 150,
        notes: 'Elite straight-arm & bent-arm planche strength while CNS & biceps tendons are fresh (1-2 RIR).',
        activation_cue: 'Protract scapulae maximally, turn elbows forward, lock core hollow.',
      };
    }
    if (s === 4) {
      return {
        name: 'Straddle Planche Push-ups & Half-Lay / Full Planche Holds',
        sets,
        reps: '4-8s / 3-5 reps',
        rest_seconds: 150,
        notes: 'Advance straddle planche mastery into dynamic presses and full-body holds (1-2 RIR).',
        activation_cue: 'Lean shoulders far ahead of wrists and lock elbows tightly.',
      };
    }
    if (s === 3) {
      return {
        name: 'Straddle Planche Holds & Bent-Arm Straddle Negatives',
        sets,
        reps: '6-10s',
        rest_seconds: 120,
        notes: 'Progress beyond advanced tuck into straddle planche balance and tendon conditioning (1-2 RIR).',
        activation_cue: 'Push ground away, abduct glutes cleanly, and protract hard.',
      };
    }
    if (s === 2) {
      return {
        name: 'Advanced Tuck Planche Holds & Tuck Planche Push-ups',
        sets,
        reps: '8-12s',
        rest_seconds: 120,
        notes: 'Extend hips behind wrists cleanly from tuck planche base (1-2 RIR).',
        activation_cue: 'Lock elbows straight and grip parallettes/floor tightly.',
      };
    }
    if (s === 1) {
      return {
        name: 'Tuck Planche Holds & Deep Planche Lean Push-ups',
        sets,
        reps: '10-15s',
        rest_seconds: 90,
        notes: 'Straight-arm planche elevation off floor/parallettes while fresh (2 RIR).',
        activation_cue: 'Protract shoulders forward over fingertips and brace core.',
      };
    }
    return {
      name: 'Pseudo-Planche Push-ups (Controlled Protraction)',
      sets,
      reps: '6-8',
      rest_seconds: 90,
      notes: 'Planche strength foundation; stop 2 reps before wrist/form fatigue.',
      activation_cue: 'Lean shoulders forward of wrists and protract scapulae.',
    };
  }

  if (skillType === 'handstand') {
    const s = stage.handstand ?? 0;
    if (s >= 5) {
      return {
        name: 'Strict 90-Degree Push-ups & Deficit Freestanding HSPU',
        sets,
        reps: '3-5',
        rest_seconds: 150,
        notes: 'Elite overhead pressing and shoulder transition mastery performed fresh (1-2 RIR).',
        activation_cue: 'Control shoulder forward lean into planche angle before pressing vertical.',
      };
    }
    if (s === 4) {
      return {
        name: 'Freestanding Handstand Push-ups (HSPU) & Press to Handstand',
        sets,
        reps: '4-6',
        rest_seconds: 120,
        notes: 'High-skill overhead pressing and straight-arm compression press while fresh (1-2 RIR).',
        activation_cue: 'Stay stacked through wrists and shoulders; drive toes upward.',
      };
    }
    if (s === 3) {
      return {
        name: 'Strict Wall / Parallette Handstand Push-ups (Full ROM)',
        sets,
        reps: '5-8',
        rest_seconds: 120,
        notes: 'Deep vertical overhead pressing on parallettes or against wall (1-2 RIR).',
        activation_cue: 'Lower head ahead of hands in tripod path and lock elbows overhead.',
      };
    }
    if (s === 2) {
      return {
        name: 'Freestanding Handstand Holds & Slow Wall HSPU Eccentrics',
        sets,
        reps: '20-35s / 3-4 neg',
        rest_seconds: 90,
        notes: 'Refine freestanding balance endurance and build overhead pressing strength (1-2 RIR).',
        activation_cue: 'Claw fingertips into floor and lock ribs over hips.',
      };
    }
    if (s === 1) {
      return {
        name: 'Wall Handstand Shoulder Taps & Heel-Pull Balance Entries',
        sets,
        reps: '20-30s',
        rest_seconds: 90,
        notes: 'Transition from static wall holds to active balance control (2 RIR).',
        activation_cue: 'Push tall through shoulders and lightly float heels off wall.',
      };
    }
    return {
      name: 'Chest-to-Wall Handstand Alignment Hold',
      sets,
      reps: '25-35s',
      rest_seconds: 90,
      notes: 'High-priority handstand skill practice while CNS is fresh; stop 2-3s before form breaks.',
      activation_cue: 'Push tall through shoulders and lock ribs down.',
    };
  }

  if (skillType === 'muscleUp') {
    const s = stage.muscleUp ?? 0;
    if (s >= 4) {
      return {
        name: 'Heavy Weighted / Strict Ring Muscle-Ups & OAP Archer Pulls',
        sets,
        reps: '3-5',
        rest_seconds: 150,
        notes: 'Explosive elite upper-pull transition & unilateral pulling power while fresh (1-2 RIR).',
        activation_cue: 'Initiate false grip cleanly, pull chest through rings fast.',
      };
    }
    if (s === 3) {
      return {
        name: 'Strict Ring / Weighted Bar Muscle-Ups',
        sets,
        reps: '4-6',
        rest_seconds: 150,
        notes: 'Zero-kip strict muscle-up mastery & weighted high pulls while fresh (1-2 RIR).',
        activation_cue: 'Lead elbows fast around and over bar without swinging.',
      };
    }
    if (s === 2) {
      return {
        name: 'Strict Bar Muscle-Up Negatives & High Pull-to-Waist',
        sets,
        reps: '4-5',
        rest_seconds: 120,
        notes: 'Eliminate kip and build fast chest-to-hip pulling speed (1-2 RIR).',
        activation_cue: 'Drive bar straight to lower chest/hips with explosive lat pull.',
      };
    }
    return {
      name: 'Explosive High Pull-ups (Chest-to-Bar)',
      sets,
      reps: '4-6',
      rest_seconds: 120,
      notes: 'Muscle-up pulling speed foundation performed fresh (2 RIR).',
      activation_cue: 'Initiate with lats and drive elbows down fast.',
    };
  }

  return null;
}

/**
 * Generates an explicit, concrete calibration directive injected into AI prompts
 * so Gemini starts directly from the athlete's real current abilities.
 */
export function buildAiCalibrationDirective(options = {}) {
  const cal = parseAthleteSkillAndStrengthCalibration(options);
  const lines = [
    `── STRICT ATHLETE LEVEL & CURRENT-ABILITY CALIBRATION (NON-NEGOTIABLE) ──`,
    `- REPORTED LEVEL: ${cal.selectedLevel.toUpperCase()}${cal.effectiveLevel !== cal.selectedLevel ? ` (DETECTED CAPABILITY TIER: ${cal.effectiveLevel.toUpperCase()} based on stated skills/lifts)` : ''}`,
    `- TRAINING MODALITY: ${options.trainingType || 'calisthenics'}`,
  ];

  if (options.currentSkills) {
    lines.push(`- ATHLETE'S CURRENT MASTERED SKILLS / LIFTS: ${options.currentSkills}`);
  }

  lines.push(
    `- ZERO-REGRESSION RULE (CRITICAL): NEVER prescribe beginner prerequisites for skills or strength levels the athlete ALREADY possesses. You MUST anchor Week 1 right at or one measurable step above what they already do, progressing toward their stated goals.`
  );

  // Explicit per-skill anti-regression rules so Gemini can never play it "too safe"
  const s = cal.skillStage;
  if (s.frontLever >= 5) {
    lines.push(
      `- FRONT LEVER CALIBRATION: Athlete ALREADY HAS Front Lever Touch / advanced lever mastery. NEVER program Tuck Front Lever, Advanced Tuck Front Lever, or beginner negatives. Start directly with Front Lever Touch Holds, Full Front Lever Pull-to-Touch / Front Lever Pull-ups, or higher-difficulty pulling progressions (e.g., Weighted Pull-ups / Victorian / One-Arm Pull prep if aligned with goals).`
    );
  } else if (s.frontLever === 4) {
    lines.push(
      `- FRONT LEVER CALIBRATION: Athlete ALREADY HAS Full Front Lever. NEVER program Tuck or Advanced Tuck Front Lever. Start directly with Full Front Lever Holds, Front Lever Pulls/Raises, and Front Lever Touch progressions.`
    );
  } else if (s.frontLever === 3) {
    lines.push(
      `- FRONT LEVER CALIBRATION: Athlete ALREADY HAS Straddle/Half-Lay Front Lever. NEVER program Tuck Front Lever. Start at Straddle/Half-Lay Holds, Full Front Lever Negatives, and Weighted Pull-ups.`
    );
  } else if (s.frontLever === 2) {
    lines.push(
      `- FRONT LEVER CALIBRATION: Athlete ALREADY HAS Adv Tuck Front Lever. Start at Half-Lay / Single-Leg Front Lever Holds & Adv Tuck Pulls — do NOT regress to regular Tuck Front Lever.`
    );
  }

  if (s.planche >= 4) {
    lines.push(
      `- PLANCHE CALIBRATION: Athlete ALREADY HAS ${s.planche >= 5 ? 'Full' : 'Straddle'} Planche mastery. NEVER program Frog Stand, Planche Leans as a main lift, or Tuck Planche. Start directly at ${s.planche >= 5 ? 'Full Planche Push-ups, Press to Handstand, & Maltese Prep' : 'Straddle Planche Push-ups, Straddle Holds, & Full Planche Negatives'}.`
    );
  } else if (s.planche >= 2) {
    lines.push(
      `- PLANCHE CALIBRATION: Athlete ALREADY HAS ${s.planche === 3 ? 'Advanced Tuck' : 'Tuck'} Planche. Do NOT program beginner Planche Leans alone — start directly at ${s.planche === 3 ? 'Straddle Planche Holds / Bent-Arm Presses & Adv Tuck Planche Push-ups' : 'Adv Tuck Planche Holds & Tuck Planche Push-ups'}.`
    );
  }

  if (s.handstand >= 3) {
    lines.push(
      `- HANDSTAND / HSPU CALIBRATION: Athlete ALREADY HAS ${s.handstand >= 4 ? 'Freestanding HSPU / Press' : 'Wall HSPU'}. NEVER program basic Chest-to-Wall Handstand Holds or Floor Pike Push-ups. Start at ${s.handstand >= 5 ? '90-Degree Push-ups & Deficit Freestanding HSPU' : s.handstand === 4 ? 'Freestanding HSPU & Strict Press to Handstand' : 'Strict Deficit Wall/Parallette HSPU & Freestanding Handstand Push Press'}.`
    );
  } else if (s.handstand === 2) {
    lines.push(
      `- HANDSTAND CALIBRATION: Athlete ALREADY HAS a Freestanding Handstand. Do NOT assign basic Chest-to-Wall holds as their primary skill — use Freestanding Handstand Holds, Handstand Press entries, or Wall HSPU Eccentrics.`
    );
  }

  if (s.muscleUp >= 3) {
    lines.push(
      `- MUSCLE-UP CALIBRATION: Athlete ALREADY HAS Strict Muscle-Ups (${s.muscleUp >= 4 ? 'Weighted/Ring/OAP tier' : 'Strict Bar tier'}). NEVER program Jumping Pull-ups, Inverted Rows as primary work, or basic Bar Muscle-Up Negatives. Use ${s.muscleUp >= 4 ? 'Weighted/Ring Muscle-Ups, One-Arm Pull-up progressions, or Heavy Weighted Pull-ups' : 'Strict Ring/Weighted Muscle-Ups & Explosive Pull-to-Waist'}.`
    );
  }

  if (cal.effectiveLevel === 'advanced' || cal.effectiveLevel === 'elite') {
    lines.push(
      `- ${cal.effectiveLevel.toUpperCase()} EXERCISE SELECTION MANDATE: Avoid beginner fillers (no Bench Dips, Incline/Knee Push-ups, Bodyweight-only Deep Squats for strong lifters, or low-skill Machine-only starter circuits unless equipment/injury requires it). Use serious ${cal.effectiveLevel}-caliber exercises, calibrated sets/rep brackets, and 120–180s rests on heavy primary lifts or high-skill holds.`
    );
  }

  return lines.join('\n');
}
