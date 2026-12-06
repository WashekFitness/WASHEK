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

function detectSkillLadderStage(masteredText, levelRank, prerequisites = {}) {
  // Front Lever ladder:
  // -1: lacks pull-up foundation -> active scapular pulls & hollow inverted rows
  // 0: none -> tuck FL
  // 1: tuck FL -> adv tuck FL
  // 2: adv tuck / one-leg FL -> half-lay / straddle FL
  // 3: straddle FL -> full FL / FL negatives
  // 4: full FL -> FL touch / FL pull-ups / dynamic FL raises
  // 5: FL touch / FL pull-ups / victorian -> FL touch holds, full FL pull-to-touch, victorian progressions
  let frontLever = prerequisites.needsPullupFoundation
    ? -1
    : levelRank >= 3
      ? 3
      : levelRank === 2
        ? 2
        : 0;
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
  // -1: lacks push-up foundation -> elevated incline push-ups & scapular protraction plank
  // 0: lean/none -> lean & pseudo-planche pushups
  // 1: frog stand / pseudo planche -> tuck planche
  // 2: tuck planche -> adv tuck planche & tuck pushups
  // 3: adv tuck planche -> straddle planche hold & bent-arm press
  // 4: straddle planche -> full planche hold & straddle planche push-ups
  // 5: full planche / maltese -> full planche push-ups & ring maltese prep
  let planche = prerequisites.needsPushupFoundation
    ? -1
    : levelRank >= 3
      ? 3
      : levelRank === 2
        ? 2
        : 0;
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
  // -1: lacks push-up foundation -> elevated pike lean & wall plank shoulder taps
  // 0: wall hold -> chest-to-wall HS
  // 1: wall hs -> shoulder taps / freestanding entries
  // 2: freestanding hs -> freestanding balance + wall HSPU negatives
  // 3: wall hspu -> strict wall/parallette HSPU & freestanding kick-press
  // 4: freestanding hspu / hspu -> deep freestanding HSPU & press to HS
  // 5: 90 deg pushup / oahs -> 90-degree pushups / OAHS flag prep
  let handstand = prerequisites.needsPushupFoundation
    ? -1
    : levelRank >= 3
      ? 3
      : levelRank === 2
        ? 2
        : 0;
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
  // -1: cannot do strict pull-ups yet -> band-assisted / eccentric pull-up negatives & scapular rows
  // 0: beginner (1-7 pull-ups) -> strict pull-ups & explosive chest pulls
  // 1: 8-12 pull-ups -> explosive chest-to-bar pull-ups
  // 2: kipping/band muscle-up -> strict bar muscle-up negatives & transitions
  // 3: strict muscle-up / 15+ pull-ups -> weighted / strict muscle-ups & explosive waist pull-ups
  // 4: weighted/ring muscle-up / OAP -> heavy weighted muscle-ups & one-arm pull-up progressions
  let muscleUp = prerequisites.needsPullupFoundation
    ? -1
    : levelRank >= 3
      ? 3
      : levelRank === 2
        ? 2
        : levelRank === 1
          ? 1
          : 0;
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

function buildBaselineSyntheticText(movementBaseline = null, recentLogs = []) {
  const tokens = [];
  const b = movementBaseline && typeof movementBaseline === 'object' ? movementBaseline : null;
  if (b) {
    if (Number(b.front_lever_hold_seconds) >= 12) tokens.push('full front lever');
    else if (Number(b.front_lever_hold_seconds) >= 6) tokens.push('straddle front lever');
    else if (Number(b.front_lever_hold_seconds) >= 3) tokens.push('tuck front lever');

    if (Number(b.planche_hold_seconds) >= 12) tokens.push('full planche');
    else if (Number(b.planche_hold_seconds) >= 6) tokens.push('straddle planche');
    else if (Number(b.planche_hold_seconds) >= 3) tokens.push('tuck planche');

    if (Number(b.handstand_hold_seconds) >= 20) tokens.push('freestanding handstand');
    else if (Number(b.handstand_hold_seconds) >= 5) tokens.push('handstand');

    if (Number(b.muscle_ups) >= 5) tokens.push('strict muscle up');
    else if (Number(b.muscle_ups) >= 1) tokens.push('muscle up');

    if (Number(b.pull_ups) >= 15) tokens.push(`${Number(b.pull_ups)} pull-ups`);
    if (Number(b.pistol_squats) >= 5) tokens.push('pistol squat');
    if (Number(b.dragon_flags) >= 3) tokens.push('dragon flag');
    if (Number(b.weighted_pull_up_lbs) >= 45) tokens.push(`weighted pull-up +${Number(b.weighted_pull_up_lbs)}`);
    if (Number(b.bench_press_1rm) >= 225) tokens.push(`bench ${Number(b.bench_press_1rm)}`);
    if (Number(b.back_squat_1rm) >= 300) tokens.push(`squat ${Number(b.back_squat_1rm)}`);
    if (Number(b.deadlift_1rm) >= 365) tokens.push(`deadlift ${Number(b.deadlift_1rm)}`);

    if (Array.isArray(b.custom_entries)) {
      b.custom_entries.forEach((entry) => {
        if (entry?.name) tokens.push(`${entry.name} ${entry.value || ''}`.trim());
      });
    }
  }

  if (Array.isArray(recentLogs)) {
    recentLogs.slice(0, 6).forEach((log) => {
      const completed = Array.isArray(log?.exercises_completed) ? log.exercises_completed : [];
      completed.forEach((ex) => {
        if (!ex?.name) return;
        const w = Number(ex.weight_achieved);
        const r = Number.parseInt(String(ex.reps_achieved || ''), 10);
        if (Number.isFinite(w) && w >= 185 && /bench/i.test(ex.name)) tokens.push(`bench ${w}`);
        if (Number.isFinite(w) && w >= 255 && /squat/i.test(ex.name)) tokens.push(`squat ${w}`);
        if (Number.isFinite(w) && w >= 315 && /deadlift|rdl/i.test(ex.name)) tokens.push(`deadlift ${w}`);
        if (Number.isFinite(r) && r >= 15 && /pull[\s-]*up/i.test(ex.name)) tokens.push(`${r} pull-ups`);
      });
    });
  }

  return tokens.join(' ; ').toLowerCase();
}

export function extractLivePerformanceSnapshot(options = {}) {
  const b =
    options.movementBaseline && typeof options.movementBaseline === 'object'
      ? options.movementBaseline
      : null;
  const logs = Array.isArray(options.recentLogs) ? options.recentLogs : [];
  const unit = options.unit === 'metric' ? 'kg' : 'lbs';

  const baselineFacts = [];
  if (b) {
    const pushNum = (key, label, u = '') => {
      const n = Number(b[key]);
      if (Number.isFinite(n) && n > 0) baselineFacts.push(`${label}: ${n}${u}`);
    };
    pushNum('push_ups', 'Push-Ups Max', ' reps');
    pushNum('pull_ups', 'Pull-Ups Max', ' reps');
    pushNum('dips', 'Dips Max', ' reps');
    pushNum('squats', 'Bodyweight Squats Max', ' reps');
    pushNum('pistol_squats', 'Pistol Squats Max', ' reps');
    pushNum('muscle_ups', 'Muscle-Ups Max', ' reps');
    pushNum('handstand_hold_seconds', 'Handstand Hold', 's');
    pushNum('l_sit_hold_seconds', 'L-Sit Hold', 's');
    pushNum('front_lever_hold_seconds', 'Front Lever Hold', 's');
    pushNum('planche_hold_seconds', 'Planche Hold', 's');
    pushNum('bench_press_1rm', 'Bench Press 1RM', ` ${unit}`);
    pushNum('back_squat_1rm', 'Back Squat 1RM', ` ${unit}`);
    pushNum('deadlift_1rm', 'Deadlift 1RM', ` ${unit}`);
    pushNum('overhead_press_1rm', 'Overhead Press 1RM', ` ${unit}`);
    pushNum('barbell_row_1rm', 'Barbell Row 1RM', ` ${unit}`);
    pushNum('romanian_deadlift_1rm', 'RDL 1RM', ` ${unit}`);
    pushNum('weighted_pull_up_lbs', 'Weighted Pull-Up PR', ` +${unit}`);
    pushNum('weighted_dip_lbs', 'Weighted Dip PR', ` +${unit}`);
    if (Array.isArray(b.custom_entries)) {
      b.custom_entries.slice(0, 6).forEach((entry) => {
        if (entry?.name && entry?.value) {
          baselineFacts.push(`${entry.name}: ${entry.value}`);
        }
      });
    }
  }

  const latestByExercise = {};
  for (const log of logs) {
    const items = Array.isArray(log?.exercises_completed) ? log.exercises_completed : [];
    for (const item of items) {
      const cleanName = String(item?.name || '').trim();
      if (!cleanName) continue;
      const key = cleanName.toLowerCase();
      if (latestByExercise[key]) continue;
      latestByExercise[key] = {
        name: cleanName,
        sets_completed: Number(item.sets_completed) || null,
        reps_achieved: item.reps_achieved || '',
        weight_achieved: item.weight_achieved || '',
        effort: item.effort || '',
        date: log?.date || '',
      };
    }
  }

  const recentExerciseFacts = Object.values(latestByExercise)
    .slice(0, 12)
    .map((ex) => {
      const weightPart = ex.weight_achieved ? ` @ ${ex.weight_achieved}${unit}` : '';
      const effortPart = ex.effort ? ` [${ex.effort}]` : '';
      return `${ex.name}: ${ex.sets_completed ?? '?'}×${ex.reps_achieved || '?'}${weightPart}${effortPart}`;
    });

  return {
    unit,
    baseline: b,
    baselineFacts,
    latestByExercise,
    recentExerciseFacts,
  };
}

export function parseAthleteSkillAndStrengthCalibration(options = {}) {
  const level = normalizeFitnessLevel(options.level || options.fitnessLevel);
  let levelRank = LEVEL_RANK[level] ?? 1;

  const syntheticBaselineText = buildBaselineSyntheticText(
    options.movementBaseline,
    options.recentLogs
  );
  const rawMasteredText = buildMasteredText(options);
  const masteredText = [rawMasteredText, syntheticBaselineText].filter(Boolean).join(' ; ');
  const fullContextText = [
    options.currentSkills,
    options.goalDescription,
    options.primary_goal,
    options.requirements,
    options.equipment,
    syntheticBaselineText,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  // Promote effective level if stated skills/lifts/maxes clearly exceed selected badge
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

  // Detect explicit foundational prerequisite gaps (e.g., beginner wanting a muscle-up who cannot do a pull-up yet)
  const b = options.movementBaseline && typeof options.movementBaseline === 'object' ? options.movementBaseline : null;
  const pullupZeroInBaseline = b && b.pull_ups !== undefined && b.pull_ups !== null && String(b.pull_ups) !== '' && Number(b.pull_ups) <= 0;
  const pushupZeroInBaseline = b && b.push_ups !== undefined && b.push_ups !== null && String(b.push_ups) !== '' && Number(b.push_ups) <= 0;
  const dipZeroInBaseline = b && b.dips !== undefined && b.dips !== null && String(b.dips) !== '' && Number(b.dips) <= 0;

  const needsPullupFoundation = Boolean(
    pullupZeroInBaseline ||
      /\b(?:can'?t|cannot|unable\s+to|zero|0|never\s+done|struggle\s+to)\s+(?:do\s+)?(?:a\s+|any\s+|strict\s+)?pull[\s-]*ups?\b|\bno\s+pull[\s-]*ups?\s+(?:yet|currently)\b/i.test(
        fullContextText
      )
  );
  const needsPushupFoundation = Boolean(
    pushupZeroInBaseline ||
      /\b(?:can'?t|cannot|unable\s+to|zero|0)\s+(?:do\s+)?(?:a\s+|any\s+|strict\s+)?push[\s-]*ups?\b/i.test(
        fullContextText
      )
  );
  const needsDipFoundation = Boolean(
    dipZeroInBaseline ||
      /\b(?:can'?t|cannot|unable\s+to|zero|0)\s+(?:do\s+)?(?:a\s+|any\s+)?dips?\b/i.test(
        fullContextText
      )
  );

  const prerequisites = {
    needsPullupFoundation,
    needsPushupFoundation,
    needsDipFoundation,
  };

  const effectiveLevel =
    levelRank >= 3
      ? 'elite'
      : levelRank === 2
        ? 'advanced'
        : levelRank === 1
          ? 'intermediate'
          : 'beginner';

  const skillStage = detectSkillLadderStage(masteredText, levelRank, prerequisites);

  // Detect goals requested anywhere in goals/description/currentSkills (ignoring negative exclusions)
  const positiveGoalText = fullContextText.replace(
    /\b(?:no|not|avoid|skip|without|don'?t\s+(?:want|do|include))\s+(?:[a-z]+\s+){0,2}[a-z]+\b/g,
    ' '
  );
  const wantsFrontLever = /front[\s-]*lever/.test(positiveGoalText);
  const wantsPlanche = /planche/.test(positiveGoalText);
  const wantsHandstand = /handstand|\bhspu\b|press\s*to\s*handstand|90[\s-]*degree/.test(positiveGoalText);
  const wantsMuscleUp = /muscle[\s-]*up|one[\s-]*arm\s*pull|\boap\b/.test(positiveGoalText);
  const wantsHumanFlag = /human[\s-]*flag/.test(positiveGoalText);
  const wantsLsitVsit = /[lv][\s-]*sit|manna/.test(positiveGoalText);

  // Equipment constraints (so weight calibration still honors dumbbell-only / home gym / rings-only)
  const equipText = String(options.equipment || '').toLowerCase();
  const hasBarbellAccess =
    !equipText ||
    /full\s*gym|barbell|squat\s*rack|power\s*rack|olympic|commercial\s*gym/.test(equipText);
  const dumbbellsOnly =
    /dumbbell[s]?\s*only|only\s*dumbbell[s]?|no\s*barbell/.test(equipText) ||
    (/dumbbell/.test(equipText) && !/barbell|rack|full\s*gym|cable|machine/.test(equipText));
  const hasRings = /ring/.test(equipText);
  const liveSnapshot = extractLivePerformanceSnapshot(options);

  return {
    selectedLevel: level,
    effectiveLevel,
    levelRank,
    masteredText,
    prerequisites,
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
    liveSnapshot,
  };
}

/**
 * Picks the exact next progressive skill exercise given the athlete's mastered stage AND
 * prerequisite readiness + strict equipment ownership.
 * - Never regresses an athlete with e.g. Front Lever Touch down to Tuck FL.
 * - Never throws a beginner who cannot do a pull-up directly into Explosive Chest-to-Bar / Muscle-Ups.
 */
export function selectCalibratedSkillExercise(
  skillType,
  calibration,
  isEveryDay = false,
  eq = {}
) {
  const sets = isEveryDay ? 3 : 4;
  const stage = calibration?.skillStage || {};
  const prereq = calibration?.prerequisites || {};
  const hasBar = !eq?.noPullupBar;
  const hasRings = Boolean(!eq?.noRings && (eq?.hasRings || calibration?.hasRings));
  const hasBands = !eq?.noBands;

  if (skillType === 'frontLever') {
    const s = stage.frontLever ?? 0;
    if (!hasBar) {
      return {
        name: 'Hollow Body Supine Floor Lat Pullover & Superman Compression',
        sets,
        reps: '12-15 / 20s',
        rest_seconds: 90,
        notes: 'Straight-arm lat depression & hollow trunk tension built cleanly on the floor without a bar (2 RIR).',
        activation_cue: 'Press hands into floor/towel with locked elbows and brace hollow core.',
      };
    }
    if (s < 0 || prereq.needsPullupFoundation) {
      return {
        name: 'Active Scapular Pulls & Tuck Hollow Hang Foundation',
        sets: 3,
        reps: '8-10 / 15-20s',
        rest_seconds: 120,
        notes: 'Front lever pathway step 1: build straight-arm scapular depression and active pulling foundation before tuck levers (2 RIR).',
        activation_cue: 'Lock elbows straight, pull shoulders away from ears, and tuck ribs tightly.',
      };
    }
    if (s >= 5) {
      return {
        name: 'Front Lever Touch Holds & Full Front Lever Pull-to-Touch',
        sets,
        reps: '4-6s / 3-4 reps',
        rest_seconds: 180,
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
        rest_seconds: 150,
        notes: 'Progress straddle lever toward full extension while keeping shoulder blades packed (1-2 RIR).',
        activation_cue: 'Depress shoulders away from ears and drive hips to bar height.',
      };
    }
    if (s === 2) {
      return {
        name: 'Single-Leg / Half-Lay Front Lever Holds & Adv Tuck Pulls',
        sets,
        reps: '10-15s',
        rest_seconds: 150,
        notes: 'Extend leverage cleanly past advanced tuck without breaking flat back line (1-2 RIR).',
        activation_cue: 'Lock elbows completely straight and engage lats downward.',
      };
    }
    if (s === 1) {
      return {
        name: 'Advanced Tuck Front Lever Holds & Scapular Pulls',
        sets,
        reps: '12-18s',
        rest_seconds: 120,
        notes: 'Open hip angle to 90 degrees past basic tuck with flat thoracic posture (2 RIR).',
        activation_cue: 'Push shoulder blades down and pull arms back like a straight-arm pulldown.',
      };
    }
    return {
      name: 'Tuck Front Lever Hold / Negatives',
      sets: isEveryDay ? 3 : 4,
      reps: '15-20s',
      rest_seconds: 120,
      notes: 'Front lever pulling foundation performed first while CNS is fresh (2 RIR).',
      activation_cue: 'Keep elbows locked straight and depress shoulder blades.',
    };
  }

  if (skillType === 'planche') {
    const s = stage.planche ?? 0;
    if (s < 0 || prereq.needsPushupFoundation) {
      return {
        name: 'Incline Scapular Protraction Plank & Planche Lean Prep',
        sets: 3,
        reps: '15-25s',
        rest_seconds: 120,
        notes: 'Planche pathway step 1: build straight-arm protraction and wrist resilience before heavy leans (2 RIR).',
        activation_cue: 'Spread shoulder blades wide, lock elbows, and lean smoothly forward.',
      };
    }
    if (s >= 5) {
      return {
        name: hasRings
          ? 'Full Planche Push-ups / Press to Handstand & Ring Maltese Prep'
          : 'Full Planche Push-ups & Press to Handstand',
        sets,
        reps: '3-5',
        rest_seconds: 180,
        notes: 'Elite straight-arm & bent-arm planche strength while CNS & biceps tendons are fresh (1-2 RIR).',
        activation_cue: 'Protract scapulae maximally, turn elbows forward, lock core hollow.',
      };
    }
    if (s === 4) {
      return {
        name: 'Straddle Planche Push-ups & Half-Lay / Full Planche Holds',
        sets,
        reps: '4-8s / 3-5 reps',
        rest_seconds: 180,
        notes: 'Advance straddle planche mastery into dynamic presses and full-body holds (1-2 RIR).',
        activation_cue: 'Lean shoulders far ahead of wrists and lock elbows tightly.',
      };
    }
    if (s === 3) {
      return {
        name: 'Straddle Planche Holds & Bent-Arm Straddle Negatives',
        sets,
        reps: '6-10s',
        rest_seconds: 150,
        notes: 'Progress beyond advanced tuck into straddle planche balance and tendon conditioning (1-2 RIR).',
        activation_cue: 'Push ground away, abduct glutes cleanly, and protract hard.',
      };
    }
    if (s === 2) {
      return {
        name: 'Advanced Tuck Planche Holds & Tuck Planche Push-ups',
        sets,
        reps: '8-12s',
        rest_seconds: 150,
        notes: 'Extend hips behind wrists cleanly from tuck planche base (1-2 RIR).',
        activation_cue: 'Lock elbows straight and grip parallettes/floor tightly.',
      };
    }
    if (s === 1) {
      return {
        name: 'Tuck Planche Holds & Deep Planche Lean Push-ups',
        sets,
        reps: '10-15s',
        rest_seconds: 120,
        notes: 'Straight-arm planche elevation off floor/parallettes while fresh (2 RIR).',
        activation_cue: 'Protract shoulders forward over fingertips and brace core.',
      };
    }
    return {
      name: 'Pseudo-Planche Push-ups (Controlled Protraction)',
      sets,
      reps: '6-8',
      rest_seconds: 120,
      notes: 'Planche strength foundation; stop 2 reps before wrist/form fatigue.',
      activation_cue: 'Lean shoulders forward of wrists and protract scapulae.',
    };
  }

  if (skillType === 'handstand') {
    const s = stage.handstand ?? 0;
    if (s < 0 || prereq.needsPushupFoundation) {
      return {
        name: 'Elevated Box Pike Hold & Scapular Wall Shoulder Taps',
        sets: 3,
        reps: '20-30s',
        rest_seconds: 120,
        notes: 'Handstand pathway step 1: build overhead shoulder stability and wrist tolerance safely (2 RIR).',
        activation_cue: 'Push the floor away tall through shoulders and brace ribs down.',
      };
    }
    if (s >= 5) {
      return {
        name: 'Strict 90-Degree Push-ups & Deficit Freestanding HSPU',
        sets,
        reps: '3-5',
        rest_seconds: 180,
        notes: 'Elite overhead pressing and shoulder transition mastery performed fresh (1-2 RIR).',
        activation_cue: 'Control shoulder forward lean into planche angle before pressing vertical.',
      };
    }
    if (s === 4) {
      return {
        name: 'Freestanding Handstand Push-ups (HSPU) & Press to Handstand',
        sets,
        reps: '4-6',
        rest_seconds: 150,
        notes: 'High-skill overhead pressing and straight-arm compression press while fresh (1-2 RIR).',
        activation_cue: 'Stay stacked through wrists and shoulders; drive toes upward.',
      };
    }
    if (s === 3) {
      return {
        name: eq?.hasParallettes
          ? 'Strict Parallette / Wall Handstand Push-ups (Full ROM)'
          : 'Strict Wall Handstand Push-ups (Full ROM)',
        sets,
        reps: '5-8',
        rest_seconds: 150,
        notes: 'Deep vertical overhead pressing on wall/parallettes (1-2 RIR).',
        activation_cue: 'Lower head ahead of hands in tripod path and lock elbows overhead.',
      };
    }
    if (s === 2) {
      return {
        name: 'Freestanding Handstand Holds & Slow Wall HSPU Eccentrics',
        sets,
        reps: '20-35s / 3-4 neg',
        rest_seconds: 120,
        notes: 'Refine freestanding balance endurance and build overhead pressing strength (1-2 RIR).',
        activation_cue: 'Claw fingertips into floor and lock ribs over hips.',
      };
    }
    if (s === 1) {
      return {
        name: 'Wall Handstand Shoulder Taps & Heel-Pull Balance Entries',
        sets,
        reps: '20-30s',
        rest_seconds: 120,
        notes: 'Transition from static wall holds to active balance control (2 RIR).',
        activation_cue: 'Push tall through shoulders and lightly float heels off wall.',
      };
    }
    return {
      name: 'Chest-to-Wall Handstand Alignment Hold',
      sets,
      reps: '25-35s',
      rest_seconds: 120,
      notes: 'High-priority handstand skill practice while CNS is fresh; stop 2-3s before form breaks.',
      activation_cue: 'Push tall through shoulders and lock ribs down.',
    };
  }

  if (skillType === 'muscleUp') {
    const s = stage.muscleUp ?? 0;
    if (!hasBar) {
      return {
        name: 'Floor/Towel Explosive Lat Pullover & Straight-Bar Transition Push',
        sets: 3,
        reps: '8-10',
        rest_seconds: 120,
        notes: 'Muscle-up pathway without overhead bar: build pulling sweep and transition pressing power (2 RIR).',
        activation_cue: 'Drive elbows downward aggressively from overhead while bracing hollow body.',
      };
    }
    if (s < 0 || prereq.needsPullupFoundation) {
      return {
        name: hasBands
          ? 'Band-Assisted Strict Pull-ups & Slow Pull-up Negatives'
          : 'Strict Slow Pull-up Negatives (5s Lowering) & Scapular Pulls',
        sets: 3,
        reps: '4-6',
        rest_seconds: 120,
        notes: 'Muscle-up prerequisite pathway: build your first strict pull-ups & scapular depression before high pulls or transitions (2 RIR).',
        activation_cue: 'Pull shoulders down away from ears and control every second of the lowering phase.',
      };
    }
    if (s >= 4) {
      return {
        name: hasRings
          ? 'Heavy Weighted / Strict Ring Muscle-Ups & OAP Archer Pulls'
          : 'Heavy Weighted Bar Muscle-Ups & One-Arm Archer Pull-ups',
        sets,
        reps: '3-5',
        rest_seconds: 180,
        notes: 'Explosive elite upper-pull transition & unilateral pulling power while fresh (1-2 RIR).',
        activation_cue: 'Initiate false/overhand grip cleanly, pull chest explosively into transition.',
      };
    }
    if (s === 3) {
      return {
        name: hasRings
          ? 'Strict Ring / Weighted Bar Muscle-Ups'
          : 'Strict Weighted Bar Muscle-Ups & Explosive Pull-to-Waist',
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
        rest_seconds: 150,
        notes: 'Eliminate kip and build fast chest-to-hip pulling speed (1-2 RIR).',
        activation_cue: 'Drive bar straight to lower chest/hips with explosive lat pull.',
      };
    }
    if (s === 0) {
      return {
        name: 'Strict Chest-to-Bar Pull-ups & False-Grip Hang Transition Drills',
        sets: 3,
        reps: '4-6',
        rest_seconds: 150,
        notes: 'Muscle-up foundation: build clean vertical pulling strength toward 8-10 strict pull-ups (2 RIR).',
        activation_cue: 'Depress shoulders first, pull elbows down past ribs with zero kip.',
      };
    }
    return {
      name: 'Explosive High Pull-ups (Chest-to-Bar)',
      sets,
      reps: '4-6',
      rest_seconds: 150,
      notes: 'Muscle-up pulling speed foundation performed fresh (2 RIR).',
      activation_cue: 'Initiate with lats and drive elbows down fast.',
    };
  }

  if (skillType === 'humanFlag') {
    if (prereq.needsPullupFoundation) {
      return {
        name: 'Side Plank Scapular Push-Outs & Hanging Oblique Raises',
        sets: 3,
        reps: '20s / 8-10',
        rest_seconds: 120,
        notes: 'Human flag pathway step 1: build lateral core and bottom-arm shoulder stability first (2 RIR).',
        activation_cue: 'Push bottom shoulder tall and stack hips vertically.',
      };
    }
    return {
      name: 'Vertical / Tuck Human Flag Holds & Lateral Shoulder Press-Outs',
      sets: isEveryDay ? 3 : 4,
      reps: '8-12s each',
      rest_seconds: 150,
      notes: 'Anti-gravity lateral press-pull flag progression while fresh (2 RIR).',
      activation_cue: 'Pull top arm straight down and push bottom arm aggressively away.',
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
    `- ZERO-REGRESSION RULE (CRITICAL): NEVER prescribe beginner prerequisites for skills or strength levels the athlete ALREADY possesses. You MUST anchor Week 1 right at or one measurable step above what they already do, progressing toward their stated goals.`,
    `- GOALS BEYOND CURRENT ABILITY (PATHWAY RULE): If a goal (such as a Muscle-Up, Handstand Push-up, Front Lever, or heavy lift) exceeds the athlete's current ability (e.g., cannot perform a pull-up yet), NEVER silently drop the goal AND NEVER prescribe the unready target movement raw. Train the exact prerequisite pathway (assisted/eccentric pull-ups, scapular strength, transition mechanics, supporting dips/rows) and progress step-by-step across the 12 weeks.`
  );

  // Explicit prerequisite alerts when athlete lacks base strength for a stated skill goal
  if (cal.prerequisites?.needsPullupFoundation && (cal.wantsMuscleUp || cal.wantsFrontLever)) {
    lines.push(
      `- PULL-UP PREREQUISITE PATHWAY REQUIRED: Athlete cannot currently perform unassisted pull-ups. For ${cal.wantsMuscleUp ? 'Muscle-Up' : ''}${cal.wantsMuscleUp && cal.wantsFrontLever ? ' & ' : ''}${cal.wantsFrontLever ? 'Front Lever' : ''} goals, start Week 1 with Band-Assisted Pull-ups / Strict Slow Pull-up Negatives / Active Scapular Pulls / Inverted Rows + Parallel Bar Support & Dips, progressing cleanly toward unassisted strict pull-ups and transition work.`
    );
  }
  if (cal.prerequisites?.needsPushupFoundation && (cal.wantsPlanche || cal.wantsHandstand)) {
    lines.push(
      `- PUSH-UP PREREQUISITE PATHWAY REQUIRED: Athlete lacks a strict floor push-up baseline. Start overhead/planche pathways with Incline Push-ups, Scapular Protraction Planks, and Elevated Box Pike Holds before full planche leans or wall handstands.`
    );
  }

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
      `- MUSCLE-UP CALIBRATION: Athlete ALREADY HAS Strict Muscle-Ups (${s.muscleUp >= 4 ? 'Weighted/Ring/OAP tier' : 'Strict Bar tier'}). NEVER program Jumping Pull-ups, Inverted Rows as primary work, or basic Bar Muscle-Up Negatives. Use ${s.muscleUp >= 4 ? 'Weighted/Ring Muscle-Ups, One-Arm Pull-up progressions, or Heavy Weighted Pull-ups' : 'Strict Weighted/Bar Muscle-Ups & Explosive Pull-to-Waist'}.`
    );
  }

  if (cal.effectiveLevel === 'advanced' || cal.effectiveLevel === 'elite') {
    lines.push(
      `- ${cal.effectiveLevel.toUpperCase()} EXERCISE SELECTION MANDATE: Avoid beginner fillers (no Bench Dips, Incline/Knee Push-ups, Bodyweight-only Deep Squats for strong lifters, or low-skill Machine-only starter circuits unless equipment/injury requires it). Use serious ${cal.effectiveLevel}-caliber exercises, calibrated sets/rep brackets, and 120–180s rests on heavy primary lifts or high-skill holds.`
    );
  }

  const snap = cal.liveSnapshot;
  if (snap?.baselineFacts?.length) {
    lines.push(
      `- RECORDED MOVEMENT MAXES ("My Maxes" — USE THESE AS EXACT STARTING BENCHMARKS): ${snap.baselineFacts.join(', ')}. Calibrate starting rep ranges, working loads (~70-82% 1RM for strength/hypertrophy compounds), and skill progressions directly to these recorded numbers!`
    );
  }
  if (snap?.recentExerciseFacts?.length) {
    lines.push(
      `- RECENT LIVE WORKOUT LOG PERFORMANCE (ANCHOR & PROGRESS FROM HERE): ${snap.recentExerciseFacts.join(' | ')}. Start the new week cleanly aligned with what the athlete just completed and apply sensible progressive overload without jumping unrealistically.`
    );
  }

  return lines.join('\n');
}

function roundToPlate(val, unit = 'lbs') {
  const step = unit === 'kg' ? 2.5 : 5;
  return Math.max(step, Math.round(val / step) * step);
}

/**
 * Calibrates starting rep targets, hold durations, and working-weight cues across a Week 1
 * microcycle using the athlete's recorded Movement Maxes ("My Maxes") and recent live logs,
 * ensuring workouts start at their true current ability level.
 */
export function applyBaselineCalibrationsToMicrocycle(microcycle, options = {}) {
  if (!microcycle || !Array.isArray(microcycle.days)) return microcycle;
  const cal = parseAthleteSkillAndStrengthCalibration(options);
  const snap = cal.liveSnapshot || extractLivePerformanceSnapshot(options);
  const b = snap?.baseline || {};
  const unit = snap?.unit || 'lbs';
  const latestMap = snap?.latestByExercise || {};

  if (!b && Object.keys(latestMap).length === 0) {
    return microcycle;
  }

  const days = microcycle.days.map((day) => {
    const isRecovery = Boolean(
      day?.fatigue_tier === 'low_cns' ||
        /active\s+recovery|joint\s+(?:care|restoration)|mobility\s*&/i.test(
          `${day?.day_name || ''} ${day?.workout_type || ''}`
        )
    );
    if (isRecovery || !Array.isArray(day?.exercises)) return day;

    const calibratedExercises = day.exercises.map((ex) => {
      const name = String(ex?.name || '');
      const lower = name.toLowerCase();
      let updated = { ...ex };

      // Skip timed cardio finishers
      if (/\bmin(?:utes?)?\b/i.test(String(updated.reps || ''))) {
        return updated;
      }

      // 1. Direct recent live workout log match -> anchor / nudge from last logged performance
      const recent = latestMap[lower];
      if (recent) {
        const loggedReps = Number.parseInt(String(recent.reps_achieved || ''), 10);
        const loggedWeight = Number(recent.weight_achieved);
        const effort = String(recent.effort || '').toLowerCase();

        if (Number.isFinite(loggedReps) && loggedReps > 0) {
          const nextLow =
            effort === 'hard'
              ? Math.max(3, loggedReps - 1)
              : effort === 'easy'
                ? Math.min(25, loggedReps + 1)
                : Math.max(3, loggedReps);
          const nextHigh = Math.min(30, nextLow + 2);
          if (!/\b(?:s|sec|each)\b/i.test(String(updated.reps || ''))) {
            updated.reps = `${nextLow}-${nextHigh}`;
          }
        }
        if (Number.isFinite(loggedWeight) && loggedWeight > 0) {
          const suggested =
            effort === 'easy'
              ? roundToPlate(loggedWeight + (unit === 'kg' ? 2.5 : 5), unit)
              : loggedWeight;
          const cueText = `Last live log: ${loggedReps || recent.reps_achieved || '?'} reps @ ${loggedWeight} ${unit} → Start around ${suggested} ${unit}.`;
          if (!String(updated.notes || '').includes('Last live log:')) {
            updated.notes = `${updated.notes ? `${updated.notes} • ` : ''}${cueText}`;
          }
        }
        return updated;
      }

      // 2. Calisthenics bodyweight movement maxes -> keep rep targets submax (1-2 RIR), never impossible or trivial
      const calibrateBodyweightRepBracket = (maxReps, minFloor = 3) => {
        if (!Number.isFinite(maxReps) || maxReps <= 0) return null;
        if (maxReps >= 18 && options.trainingType !== 'calisthenics') {
          return {
            reps: '6-10',
            note: `Max is ${maxReps} unweighted — add external weight so failure is near ~8–10 reps (1-2 RIR).`,
          };
        }
        const high = Math.max(minFloor + 1, Math.min(20, Math.floor(maxReps * 0.85)));
        const low = Math.max(minFloor, Math.min(high - 1, Math.floor(maxReps * 0.65)));
        return {
          reps: `${low}-${high}`,
          note: `Calibrated to your ${maxReps}-rep max (target ${low}-${high} crisp reps, 1-2 RIR).`,
        };
      };

      if (/pull[\s-]*up|chin[\s-]*up/i.test(lower) && !/weighted|lever|muscle|scapular/i.test(lower)) {
        const pullCal = calibrateBodyweightRepBracket(Number(b.pull_ups), 3);
        if (pullCal) {
          updated.reps = pullCal.reps;
          if (!String(updated.notes || '').includes('Calibrated to your')) {
            updated.notes = `${updated.notes ? `${updated.notes} • ` : ''}${pullCal.note}`;
          }
        }
      } else if (/weighted.*pull[\s-]*up/i.test(lower) && Number(b.weighted_pull_up_lbs) > 0) {
        const wMax = Number(b.weighted_pull_up_lbs);
        const startAdded = roundToPlate(wMax * 0.72, unit);
        const noteStr = `Calibrated to +${wMax} ${unit} PR → target +${startAdded} ${unit} working sets (1-2 RIR).`;
        if (!String(updated.notes || '').includes('Calibrated to +')) {
          updated.notes = `${updated.notes ? `${updated.notes} • ` : ''}${noteStr}`;
        }
      } else if (/push[\s-]*up/i.test(lower) && !/handstand|planche|pike|pseudo/i.test(lower)) {
        const pushCal = calibrateBodyweightRepBracket(Number(b.push_ups), 4);
        if (pushCal) {
          updated.reps = pushCal.reps;
          if (!String(updated.notes || '').includes('Calibrated to your')) {
            updated.notes = `${updated.notes ? `${updated.notes} • ` : ''}${pushCal.note}`;
          }
        }
      } else if (/dip/i.test(lower) && !/weighted/i.test(lower)) {
        const dipCal = calibrateBodyweightRepBracket(Number(b.dips), 4);
        if (dipCal) {
          updated.reps = dipCal.reps;
          if (!String(updated.notes || '').includes('Calibrated to your')) {
            updated.notes = `${updated.notes ? `${updated.notes} • ` : ''}${dipCal.note}`;
          }
        }
      } else if (/weighted.*dip/i.test(lower) && Number(b.weighted_dip_lbs) > 0) {
        const wMax = Number(b.weighted_dip_lbs);
        const startAdded = roundToPlate(wMax * 0.74, unit);
        const noteStr = `Calibrated to +${wMax} ${unit} Dip PR → target +${startAdded} ${unit} working sets (1-2 RIR).`;
        if (!String(updated.notes || '').includes('Calibrated to +')) {
          updated.notes = `${updated.notes ? `${updated.notes} • ` : ''}${noteStr}`;
        }
      }

      // 3. Barbell / Gym 1RM calibration -> add concrete starting working-weight guidance
      const apply1RMHint = (rmVal, label, pctLow = 0.72, pctHigh = 0.8) => {
        if (!Number.isFinite(rmVal) || rmVal <= 0) return;
        const lowLoad = roundToPlate(rmVal * pctLow, unit);
        const highLoad = roundToPlate(rmVal * pctHigh, unit);
        const hint = `Calibrated to ${rmVal} ${unit} ${label} 1RM → start sets at ${lowLoad}-${highLoad} ${unit} (1-2 RIR).`;
        if (!String(updated.notes || '').includes('1RM →')) {
          updated.notes = `${updated.notes ? `${updated.notes} • ` : ''}${hint}`;
        }
      };

      if (/bench\s*press/i.test(lower) && !/incline|dumbbell/i.test(lower)) {
        apply1RMHint(Number(b.bench_press_1rm), 'Bench');
      } else if (/back\s*squat/i.test(lower)) {
        apply1RMHint(Number(b.back_squat_1rm), 'Squat');
      } else if (/front\s*squat/i.test(lower)) {
        apply1RMHint(Number(b.front_squat_1rm || (b.back_squat_1rm ? Number(b.back_squat_1rm) * 0.8 : 0)), 'Front Squat');
      } else if (/romanian\s*deadlift|\brdl\b/i.test(lower)) {
        apply1RMHint(Number(b.romanian_deadlift_1rm || (b.deadlift_1rm ? Number(b.deadlift_1rm) * 0.75 : 0)), 'RDL', 0.7, 0.78);
      } else if (/deadlift/i.test(lower)) {
        apply1RMHint(Number(b.deadlift_1rm), 'Deadlift');
      } else if (/overhead.*press/i.test(lower)) {
        apply1RMHint(Number(b.overhead_press_1rm), 'OHP');
      } else if (/barbell.*row|pendlay/i.test(lower)) {
        apply1RMHint(Number(b.barbell_row_1rm), 'Barbell Row');
      } else if (/hip\s*thrust/i.test(lower)) {
        apply1RMHint(Number(b.hip_thrust_1rm), 'Hip Thrust');
      }

      return updated;
    });

    return {
      ...day,
      exercises: calibratedExercises,
    };
  });

  return {
    ...microcycle,
    days,
  };
}

