/**
 * Athlete Skill, Strength & Experience Calibration Engine
 *
 * Ensures BOTH AI prompts AND deterministic scientific baselines accurately
 * reflect an athlete's current level, mastered skills, working lifts, and
 * stated goals — NEVER regressing advanced/elite athletes down to beginner
 * prerequisites they have already surpassed.
 */

const NEGATION_PATTERN =
  /\b(?:can'?t|cannot|unable\s+to|not(?:\s+yet)?\s+(?:able\s+to|do|hold|perform|a|an|the)?|do\s+not\s+have|don'?t\s+have|haven'?t\s+(?:done|held|mastered|achieved)|never\s+(?:done|held|mastered|achieved)|working\s+(?:on|toward(?:s)?)|want(?:ing)?\s+to\s+(?:learn|achieve|master|get)|trying\s+to|struggl(?:e|ing)\s+with|not\s+comfortable\s+with|goal\s*(?:is|:))\b/i;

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
    .split(/[\n,;•]+|(?:\.\s+)|(?:\b(?:but|however|although|whereas)\b)|(?:\b(?:and\s+(?:i\s+)?(?:want|trying|aiming|goal)|looking\s+to)\b)/i)
    .map((c) => c.trim())
    .filter(Boolean);
}

function isNegatedMasteryClause(clause = '') {
  const text = String(clause || '').toLowerCase();
  const negation = NEGATION_PATTERN.exec(text);
  if (!negation) return false;
  const skillMention = /front\s*lever|back\s*lever|planche|handstand|muscle[\s-]*up|one[\s-]*arm\s*pull|human\s*flag|[lv][\s-]*sit|manna|pistol\s*squat|iron\s*cross|pull[\s-]*ups?|chin[\s-]*ups?|push[\s-]*ups?|dips?|squat|bench|deadlift|press|row/i.exec(text);
  return !skillMention || negation.index <= skillMention.index;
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
    if (/^(?:no|zero|none|working\s+on\s+first|learning\s+first)\b/i.test(trimmed)) continue;
    // A negative capability statement must never be interpreted as mastery,
    // even when conversational phrasing starts with "I" (e.g. "I can't do X").
    if (isNegatedMasteryClause(trimmed)) continue;
    const beforeWant = trimmed.split(/\b(?:want(?:ing)?\s+to|trying\s+to|working\s+(?:toward|towards|on)|learning|learn(?:ing)?|improve|master|achieve|develop|progress(?:ing)?\s+to|goal\s*(?:is|:))\b/i)[0]?.trim();
    if (beforeWant && !isNegatedMasteryClause(beforeWant)) positiveClauses.push(beforeWant);
  }

  // Also capture explicit "I already have / can do / hold X" statements in
  // goal/requirement text, but filter out mixed or explicitly negative clauses.
  const alreadyMatches = `${goalDesc}. ${requirements}`.match(
    /\b(?:already\s+(?:have|do|hold|mastered|hit|can\s+do)|currently\s+(?:have|hold|do|squat|bench|deadlift|pull|dip|press)|can\s+already\s+(?:do|hold))\s+[^.;\n]+/gi
  );
  if (alreadyMatches) {
    for (const match of alreadyMatches) {
      for (const clause of splitPositiveSkillClauses(match)) {
        const beforeWant = clause.split(/\b(?:want(?:ing)?\s+to|trying\s+to|working\s+(?:toward|towards|on)|learning|learn(?:ing)?|improve|master|achieve|develop|progress(?:ing)?\s+to|goal\s*(?:is|:))\b/i)[0]?.trim();
        if (beforeWant && !isNegatedMasteryClause(beforeWant)) positiveClauses.push(beforeWant);
      }
    }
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
  // Skill readiness is movement-specific. A general fitness badge must never
  // imply that an athlete has mastered a front-lever progression.
  let frontLever = 0;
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
  }

  // Planche ladder:
  // 0: lean/none -> lean & pseudo-planche pushups
  // 1: frog stand / pseudo planche -> tuck planche
  // 2: tuck planche -> adv tuck planche & tuck pushups
  // 3: adv tuck planche -> straddle planche hold & bent-arm press
  // 4: straddle planche -> full planche hold & straddle planche push-ups
  // 5: full planche / maltese -> full planche push-ups & ring maltese prep
  let planche = 0;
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
  }

  // Handstand / HSPU ladder:
  // 0: wall hold -> chest-to-wall HS
  // 1: wall hs -> shoulder taps / freestanding entries
  // 2: freestanding hs -> freestanding balance + wall HSPU negatives
  // 3: wall hspu -> strict wall/parallette HSPU & freestanding kick-press
  // 4: freestanding hspu / hspu -> deep freestanding HSPU & press to HS
  // 5: 90 deg pushup / oahs -> 90-degree pushups / OAHS flag prep
  let handstand = 0;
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
  let muscleUp = 0;
  if (/one[\s-]*arm\s*pull[\s-]*up|\boap\b|weighted\s*muscle[\s-]*up|ring\s*muscle[\s-]*up/.test(masteredText)) {
    muscleUp = Math.max(muscleUp, 4);
  } else if (/kipping\s*muscle[\s-]*up|band(?:ed|\s+assisted)\s*muscle[\s-]*up/.test(masteredText)) {
    muscleUp = Math.max(muscleUp, 2);
  } else if (/strict\s*(?:bar\s*)?muscle[\s-]*up|muscle[\s-]*ups?\b/.test(masteredText)) {
    muscleUp = Math.max(muscleUp, 3);
  } else if (/\b(?:8|9|10|11|12|13|14|15|16|17|18|19|2\d)\s*(?:strict\s*)?pull[\s-]*ups?\b/.test(masteredText)) {
    muscleUp = Math.max(muscleUp, 1);
  }

  // Back Lever ladder:
  // 0: skin the cat / german hang prep -> tucked back lever
  // 1: tuck back lever -> adv tuck / single-leg back lever
  // 2: straddle back lever -> full back lever
  // 3: full back lever -> full back lever pulls / supinated BL mastery
  let backLever = 0;
  if (/full\s*back\s*lever|back\s*lever\s*pull/.test(masteredText)) {
    backLever = Math.max(backLever, 3);
  } else if (/straddle\s*back\s*lever/.test(masteredText)) {
    backLever = Math.max(backLever, 2);
  } else if (/tuck\s*back\s*lever|skin\s*the\s*cat/.test(masteredText)) {
    backLever = Math.max(backLever, 1);
  }

  // L-Sit / V-Sit / Compression ladder:
  // 0: tucked L-sit -> one-leg / full floor L-sit
  // 1: L-sit -> high L-sit / V-sit prep
  // 2: V-sit / manna -> V-sit holds & press transitions
  let lsit = 0;
  if (/v[\s-]*sit|manna/.test(masteredText)) {
    lsit = Math.max(lsit, 2);
  } else if (/l[\s-]*sit/.test(masteredText)) {
    lsit = Math.max(lsit, 1);
  }

  // Flag / One-Arm Chin / Rings Cross flags
  const hasHumanFlag = /human\s*flag/.test(masteredText);
  const hasIronCross = /iron\s*cross/.test(masteredText);
  const hasPistolSquat = /pistol\s*squat/.test(masteredText);

  return {
    frontLever,
    planche,
    handstand,
    muscleUp,
    backLever,
    lsit,
    hasHumanFlag,
    hasIronCross,
    hasPistolSquat,
  };
}

function normalizeContextValue(value) {
  if (Array.isArray(value)) {
    return value.map((item) => normalizeContextValue(item)).filter(Boolean).join(' ');
  }
  if (value && typeof value === 'object') {
    return String(value.value || value.label || value.name || '').trim();
  }
  return typeof value === 'string' || typeof value === 'number'
    ? String(value).trim()
    : '';
}

function getEquipmentContext(options = {}) {
  return normalizeContextValue(
    options.equipment ?? options.available_equipment ?? options.availableEquipment
  ).toLowerCase();
}

function buildBaselineSyntheticText(movementBaseline = null, recentLogs = []) {
  const tokens = [];
  const b = movementBaseline && typeof movementBaseline === 'object' ? movementBaseline : null;
  if (b) {
    // Duration alone does not identify the variation (e.g. tuck vs full lever,
    // wall vs freestanding handstand). Keep the raw measurements in the live
    // snapshot, but do not invent a mastered stage without a named variation.
    if (Number(b.front_lever_hold_seconds) > 0) tokens.push(`front lever hold duration ${Number(b.front_lever_hold_seconds)} seconds; variation unspecified`);
    if (Number(b.planche_hold_seconds) > 0) tokens.push(`planche hold duration ${Number(b.planche_hold_seconds)} seconds; variation unspecified`);
    if (Number(b.handstand_hold_seconds) > 0) tokens.push(`handstand hold duration ${Number(b.handstand_hold_seconds)} seconds; wall or freestanding variation unspecified`);

    // A numeric count proves that some muscle-up variation was reported, but
    // does not prove strict, ring, or weighted technique. Keep the stage
    // conservative until the athlete names the exact mastered variation.
    if (Number(b.muscle_ups) >= 1) tokens.push('kipping muscle up (variation/technique not verified)');

    if (Number(b.pull_ups) >= 8) tokens.push(`${Number(b.pull_ups)} pull-ups`);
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
  const currentSkillsText = normalizeContextValue(
    options.currentSkills ?? options.current_skills
  );
  const currentSkillsShowActiveIntent = /\b(?:want(?:s)?\s+to|trying\s+to|working\s+(?:toward|towards|on)|learning|learn|improve|master|achieve|develop|progress(?:ing)?\s+to)\b/i.test(
    currentSkillsText
  );
  // A skill named as something the user already owns is not automatically a
  // requested program goal. Include current-skill text only when it explicitly
  // describes active development intent.
  const goalIntentText = [
    options.goalDescription,
    options.primary_goal,
    options.goal,
    options.requirements,
    options.training_requirements,
    options.fitnessGoals,
    options.fitness_goals,
    options.weightGoals,
    options.weight_goals,
    currentSkillsShowActiveIntent ? currentSkillsText : '',
  ]
    .map(normalizeContextValue)
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
    // Structured onboarding goal values are frequently snake_case. Normalize
    // separators once so every skill detector sees the same natural-language form.
    .replace(/[_-]+/g, ' ');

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

  const effectiveLevel =
    levelRank >= 3
      ? 'elite'
      : levelRank === 2
        ? 'advanced'
        : levelRank === 1
          ? 'intermediate'
          : 'beginner';

  const skillStage = detectSkillLadderStage(masteredText);

  // Detect goals requested anywhere in goals/description/currentSkills
  const wantsFrontLever = /front[\s-]*lever/.test(goalIntentText);
  const wantsBackLever = /back[\s-]*lever|skin\s*the\s*cat/.test(goalIntentText);
  const wantsPlanche = /planche|maltese/.test(goalIntentText);
  const wantsHandstand = /handstand|\bhspu\b|press\s*to\s*handstand|90[\s-]*degree/.test(goalIntentText);
  const wantsMuscleUp = /muscle[\s-]*up|one[\s-]*arm\s*pull|\boap\b/.test(goalIntentText);
  const wantsHumanFlag = /human[\s-]*flag/.test(goalIntentText);
  const wantsLsitVsit = /[lv][\s-]*sit|manna/.test(goalIntentText);
  const wantsPistolSquat = /pistol[\s-]*squat/.test(goalIntentText);

  // Equipment constraints (so weight calibration still honors dumbbell-only / home gym / rings-only)
  const equipText = getEquipmentContext(options);
  const hasRecognizedEquipment = /\b(?:full\s*gym|commercial\s*gym|barbell|dumbbells?|kettlebells?|weighted?\s*vest|dip\s*belts?|weight\s*plates?|cables?|machines?|bands?|rings?|parallettes?|pull[\s-]?up\s*bars?|dip\s*bars?|bench(?:es)?|rack|trx|suspension\s*trainer|bodyweight\s*only|no\s*equipment|floor\s*only|calisthenics\s*only|none)\b/.test(equipText);
  const equipmentUnknown = !equipText.trim() || !hasRecognizedEquipment;
  const hasBarbellAccess =
    !equipmentUnknown &&
    /full\s*gym|commercial\s*gym|barbell|squat\s*rack|power\s*rack|olympic/.test(equipText);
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
    skillStage,
    wantsFrontLever,
    wantsBackLever,
    wantsPlanche,
    wantsHandstand,
    wantsMuscleUp,
    wantsHumanFlag,
    wantsLsitVsit,
    wantsPistolSquat,
    hasBarbellAccess,
    dumbbellsOnly,
    hasRings,
    equipmentUnknown,
    equipmentText: equipText,
    liveSnapshot,
  };
}

/**
 * Picks the exact next progressive skill exercise given the athlete's mastered stage,
 * so an athlete with e.g. Front Lever Touch starts at Front Lever Touch / Pulls, NEVER Tuck FL.
 */
export function selectCalibratedSkillExercise(skillType, calibration, isEveryDay = false) {
  const sets = isEveryDay ? 3 : 4;
  const stage = calibration?.skillStage || {};
  const levelRank = calibration?.levelRank ?? 1;
  const baseline = calibration?.liveSnapshot?.baseline || {};
  const masteredText = String(calibration?.masteredText || '').toLowerCase();
  const pullTextMatch = masteredText.match(/\b(\d+)\s*(?:strict\s*)?pull[\s-]*ups?\b/);
  const pushTextMatch = masteredText.match(/\b(\d+)\s*(?:strict\s*)?push[\s-]*ups?\b/);
  const pullMax = Math.max(Number(baseline.pull_ups) || 0, Number(pullTextMatch?.[1]) || 0);
  const pushMax = Math.max(Number(baseline.push_ups) || 0, Number(pushTextMatch?.[1]) || 0);

  if (skillType === 'frontLever') {
    const s = stage.frontLever ?? 0;
    if (s === 0) {
      return pullMax >= 8
        ? {
            name: 'Tuck Front Lever Holds with Foot-Assisted Progression',
            sets: 3,
            reps: '6-10s',
            rest_seconds: 90,
            notes: 'Entry-level front-lever position practice. Use foot assistance to keep the exact tuck shape and stop before shoulder or elbow position changes (3 RIR).',
            activation_cue: 'Keep elbows locked, ribs tucked, and shoulder blades depressed; reduce assistance only when every hold is controlled.',
          }
        : {
            name: 'Scapular Pull-ups & Active Straight-Arm Dead Hangs (Front Lever Prerequisite)',
            sets: 3,
            reps: '6-8 reps / 10-20s hang',
            rest_seconds: 75,
            notes: 'Build straight-arm shoulder control and grip tolerance before horizontal lever holds. Stop well before joint or tendon discomfort (3 RIR).',
            activation_cue: 'Keep elbows straight and move only through controlled scapular depression.',
          };
    }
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
    if (s === 0) {
      return pushMax >= 15
        ? {
            name: 'Pseudo-Planche Push-ups with Measured Forward-Lean Holds',
            sets: 3,
            reps: '5-8 reps / 10-15s lean',
            rest_seconds: 90,
            notes: 'Entry-level straight-arm loading with a measurable forward-lean position. Keep elbows locked during holds and stop before wrist pain or loss of protraction (3 RIR).',
            activation_cue: 'Record shoulder position relative to wrists and increase lean only when control is unchanged.',
          }
        : {
            name: 'Planche Protraction Plank Leans & Wrist Preparation',
            sets: 3,
            reps: '15-20s',
            rest_seconds: 75,
            notes: 'Build wrist tolerance, scapular protraction, and hollow-body control before loading harder planche variations (3 RIR).',
            activation_cue: 'Use a comfortable hand angle, lock elbows, and push shoulder blades apart without joint pain.',
          };
    }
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
    if (s === 0) {
      return pushMax >= 10
        ? {
            name: 'Chest-to-Wall Handstand Alignment Holds',
            sets: 3,
            reps: '15-25s',
            rest_seconds: 90,
            notes: 'Build stacked overhead alignment with a wall safety constraint; progress only after repeatable, pain-free holds with ribs controlled (3 RIR).',
            activation_cue: 'Push tall through shoulders, squeeze glutes, and keep ribs stacked over pelvis.',
          }
        : {
            name: 'Elevated Pike Holds & Controlled Wall-Walk Progressions',
            sets: 3,
            reps: '15-20s',
            rest_seconds: 75,
            notes: 'Build overhead shoulder endurance and trunk alignment before full handstand loading (3 RIR). Use a range you can control safely.',
            activation_cue: 'Push the floor away and keep ribs stacked without arching the lower back.',
          };
    }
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
    if (s === 0) {
      return pullMax >= 8
        ? {
            name: 'Explosive High Pull-up Progressions (Chest-to-Bar Intent)',
            sets: 3,
            reps: '3-5',
            rest_seconds: 120,
            notes: 'Develop upward pulling height without assuming muscle-up transition readiness. End each set when pull height or control drops (3 RIR).',
            activation_cue: 'Pull fast while keeping the trunk controlled; do not kip or chase failed reps.',
          }
        : {
            name: 'Strict Pull-up Foundations / Controlled Assisted Negatives (Muscle-up Prerequisite)',
            sets: 3,
            reps: '4-6',
            rest_seconds: 90,
            notes: 'Build clean vertical pulling strength before explosive pulls or transition drills. Use assistance as needed and stop with 2-3 RIR.',
            activation_cue: 'Initiate with controlled scapular depression and avoid swinging.',
          };
    }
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

  if (skillType === 'backLever') {
    const s = stage.backLever ?? 0;
    if (s === 0) {
      return {
        name: 'German Hang Stretch & Active Skin-the-Cat Prep (Back Lever Prereq)',
        sets: 3,
        reps: '15-20s / 3 reps',
        rest_seconds: 90,
        notes: 'Condition shoulder extension & biceps tendon safely before lever holds (2-3 RIR).',
        activation_cue: 'Keep elbows soft-locked only as tolerated and depress shoulders.',
      };
    }
    if (s >= 3) {
      return {
        name: 'Full Back Lever Holds & Supinated Lever Pulls',
        sets,
        reps: '8-12s',
        rest_seconds: 150,
        notes: 'Horizontal full back lever strength with strict shoulder & bicep tendon control (1-2 RIR).',
        activation_cue: 'Squeeze glutes into rigid hollow body line without lower-back sag.',
      };
    }
    if (s === 2) {
      return {
        name: 'Straddle Back Lever Holds & Controlled Negatives',
        sets,
        reps: '8-12s',
        rest_seconds: 120,
        notes: 'Progress straddle back lever alignment cleanly while protecting elbow tendons (1-2 RIR).',
        activation_cue: 'Protract shoulders slightly and keep chest proud.',
      };
    }
    return {
      name: 'Tuck / Advanced Tuck Back Lever Holds',
      sets: isEveryDay ? 3 : 4,
      reps: '12-18s',
      rest_seconds: 105,
      notes: 'Build horizontal shoulder extension & tendon tolerance smoothly (2 RIR).',
      activation_cue: 'Keep hips level with shoulders and lock elbows carefully.',
    };
  }

  if (skillType === 'humanFlag') {
    if (stage.hasHumanFlag) {
      return {
        name: 'Straddle / Tuck Human Flag Holds & Flag Negatives',
        sets: isEveryDay ? 3 : 4,
        reps: '6-10s each side',
        rest_seconds: 150,
        notes: 'Lateral core & push-pull shoulder lock stability performed fresh (1-2 RIR).',
        activation_cue: 'Push bottom arm strongly while pulling top shoulder down away from ear.',
      };
    }
    return {
      name: 'Vertical Flag Pole Holds & Side Plank Compression (Human Flag Prereq)',
      sets: 3,
      reps: '12-18s each side',
      rest_seconds: 90,
      notes: 'Step 1 prerequisite toward Human Flag: build lateral oblique & bottom-arm push strength (2 RIR).',
      activation_cue: 'Stack hips vertically and push bottom shoulder away from pole.',
    };
  }

  if (skillType === 'lsit') {
    const s = stage.lsit ?? 0;
    if (s >= 2) {
      return {
        name: 'V-Sit Holds & Pike Compression Pulses',
        sets: 3,
        reps: '10-15s',
        rest_seconds: 90,
        notes: 'High compression flexibility & triceps depression strength (1-2 RIR).',
        activation_cue: 'Push hands hard into floor/parallettes and pull thighs toward ribs.',
      };
    }
    if (s === 1) {
      return {
        name: 'Full Floor / Parallette L-Sit Holds',
        sets: 3,
        reps: '15-25s',
        rest_seconds: 75,
        notes: 'Locked-knee hip flexor & scapular depression endurance (2 RIR).',
        activation_cue: 'Press shoulders down away from ears and point toes.',
      };
    }
    return {
      name: 'Tucked L-Sit & Seated Pike Compression Holds (L-Sit Prereq)',
      sets: 3,
      reps: '15-20s',
      rest_seconds: 75,
      notes: 'Step 1 prerequisite toward L-Sit: build scapular depression and active hip compression (2-3 RIR).',
      activation_cue: 'Lock elbows straight and lift hips clear off floor.',
    };
  }

  if (skillType === 'pistolSquat') {
    if (stage.hasPistolSquat) {
      return {
        name: 'Full Tempo Pistol Squats (Single-Leg Balance)',
        sets: 3,
        reps: '5-8 each leg',
        rest_seconds: 120,
        notes: 'Controlled 3s eccentric single-leg strength & ankle dorsiflexion (1-2 RIR).',
        activation_cue: 'Grip floor with tripod foot and drive knee cleanly over toes.',
      };
    }
    return {
      name: 'Box-Assisted / Shrimp Pistol Squat Progressions (Pistol Prereq)',
      sets: 3,
      reps: '6-8 each leg',
      rest_seconds: 90,
      notes: 'Step 1 prerequisite toward Pistol Squat: single-leg balance & bottom-range stability (2 RIR).',
      activation_cue: 'Lower slowly onto box/support without collapsing inward.',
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
    `- ZERO-REGRESSION & PREREQUISITE RULE (CRITICAL): NEVER prescribe beginner prerequisites for skills or strength levels the athlete ALREADY possesses — anchor Week 1 right at or one measurable step above what they already do. CONVERSELY, if a stated goal is currently beyond the athlete's ability (${cal.effectiveLevel === 'beginner' ? 'beginner/missing baseline' : 'absent prerequisite strength'}), construct an explicit prerequisite -> intermediate -> target progression pathway rather than assigning unattainable advanced moves on Day 1.`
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

  if (cal.wantsBackLever) {
    lines.push(
      `- BACK LEVER CALIBRATION: Athlete requested Back Lever work (stage ${s.backLever}/3). Match exact readiness (${s.backLever >= 2 ? 'Straddle/Full Back Lever holds' : s.backLever === 1 ? 'Tuck/Adv Tuck Back Lever' : 'German Hang & Skin-the-Cat tendon prep'}) with >=105s rest to protect distal biceps tendons.`
    );
  }
  if (cal.wantsHumanFlag) {
    lines.push(
      `- HUMAN FLAG CALIBRATION: Include structured ${s.hasHumanFlag || cal.levelRank >= 2 ? 'Straddle/Tuck Human Flag holds' : 'Vertical Flag Pole & lateral core prerequisites'} on fresh upper/skill slots.`
    );
  }
  if (cal.wantsLsitVsit) {
    lines.push(
      `- L-SIT / V-SIT CALIBRATION: Program ${s.lsit >= 2 ? 'V-Sit & Pike Compression' : s.lsit === 1 ? 'Full L-Sit Holds' : 'Tucked L-Sit & Compression Prereqs'} cleanly.`
    );
  }

  if (cal.effectiveLevel === 'advanced' || cal.effectiveLevel === 'elite') {
    lines.push(
      `- ${cal.effectiveLevel.toUpperCase()} EXERCISE SELECTION MANDATE: Avoid beginner fillers (no Bench Dips, Incline/Knee Push-ups, Bodyweight-only Deep Squats for strong lifters, or low-skill Machine-only starter circuits unless equipment/injury requires it). Use serious ${cal.effectiveLevel}-caliber exercises, calibrated sets/rep brackets, and 150–210s rests on heavy primary lifts or high-skill holds.`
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
          // Store the load as structured metadata as well as readable notes.
          // The existing UI ignores these additive fields, while deload and
          // validation code can use them without guessing from prose.
          updated.prescribed_load = suggested;
          updated.prescribed_load_min = suggested;
          updated.prescribed_load_max = suggested;
          updated.prescribed_load_unit = unit;
          updated.prescribed_load_source = 'recent_logged_performance';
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
        updated.prescribed_load = startAdded;
        updated.prescribed_load_min = startAdded;
        updated.prescribed_load_max = startAdded;
        updated.prescribed_load_unit = unit;
        updated.prescribed_load_source = 'weighted_pull_up_pr_estimate';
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
        updated.prescribed_load = startAdded;
        updated.prescribed_load_min = startAdded;
        updated.prescribed_load_max = startAdded;
        updated.prescribed_load_unit = unit;
        updated.prescribed_load_source = 'weighted_dip_pr_estimate';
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
        updated.prescribed_load_min = lowLoad;
        updated.prescribed_load_max = highLoad;
        updated.prescribed_load = Math.round(((lowLoad + highLoad) / 2) * 10) / 10;
        updated.prescribed_load_unit = unit;
        updated.prescribed_load_source = 'estimated_1rm_range';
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
