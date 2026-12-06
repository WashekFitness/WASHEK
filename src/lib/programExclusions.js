import {
  applyWorkoutDayNames,
  extractWeekdayFromDayName,
  parseOnboardingPreferences,
  resolveWorkoutDays,
  analyzeScheduleFatigue,
  computeSessionVolumeTarget,
} from './workoutSchedule.js';

/**
 * Program Exclusions & Premier Exercise Selection
 *
 * Rules:
 * 1. Legs are mandatory by default across all training types.
 * 2. If the user explicitly typed anywhere to NOT train legs (e.g. "no legs",
 *    "skip legs", "upper body only", "don't train legs", etc.), NEVER include legs.
 * 3. Same strict exclusion applies to any other exercise or movement pattern
 *    the user typed to avoid (e.g. "no deadlifts", "avoid bench press").
 * 4. If the athlete did NOT choose "Learn Skills" (learn_skills) in their goals,
 *    never include calisthenics skills in their workouts.
 * 5. Only choose the best, biomechanically sound, premier exercises — zero stupid
 *    or dangerous gimmick exercises.
 */

function parseGoalsList(rawGoals) {
  if (Array.isArray(rawGoals)) {
    return rawGoals
      .map((g) => String(g || '').trim().toLowerCase())
      .filter(Boolean);
  }
  if (typeof rawGoals === 'string' && rawGoals.trim()) {
    const trimmed = rawGoals.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return parsed
            .map((g) => String(g || '').trim().toLowerCase())
            .filter(Boolean);
        }
      } catch {
        // fallback to comma split
      }
    }
    return trimmed
      .split(',')
      .map((g) => g.trim().toLowerCase())
      .filter(Boolean);
  }
  return [];
}

/**
 * Determines whether calisthenics skills should be included in the workout program.
 * Returns true ONLY if the user chose "learn_skills" in their goals (or explicitly
 * requested skill training when no structured fitnessGoals array was recorded).
 */
export function hasLearnSkillsGoal(options = {}) {
  if (typeof options?.wantsSkills === 'boolean') {
    return options.wantsSkills;
  }

  const trainingType = String(
    options?.trainingType || options?.training_type || ''
  )
    .trim()
    .toLowerCase();

  if (trainingType === 'weights') {
    return false;
  }

  const combinedText = [
    options?.requirements,
    options?.training_requirements,
    options?.goalDescription,
    options?.primary_goal,
    options?.goal,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  if (
    /\b(?:no|skip|avoid|without|don'?t\s+(?:want|include|do))\s+(?:any\s+)?skills?\b/.test(
      combinedText
    )
  ) {
    return false;
  }

  const goals = parseGoalsList(
    options?.fitnessGoals ?? options?.fitness_goals
  );

  if (goals.some((g) => g === 'learn_skills' || g === 'learn skills')) {
    return true;
  }

  // Also honor explicitly typed skill goals in goalDescription/requirements (Section 3: every stated goal must be addressed)
  const positiveGoalText = [
    options?.goalDescription,
    options?.primary_goal,
    options?.goal,
    options?.requirements,
    options?.training_requirements,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
    .replace(/\b(?:no|not|avoid|skip|without|don'?t\s+(?:want|do|include))\s+(?:any\s+)?(?:[a-z]+\s+){0,2}[a-z]+\b/g, ' ');

  if (
    /\b(?:learn[\s_]+skills?|muscle[\s-]*ups?|front[\s-]*lever|back[\s-]*lever|planche|handstands?|\bhspu\b|human[\s-]*flag|manna)\b/.test(
      positiveGoalText
    )
  ) {
    return true;
  }

  return false;
}

export function isCalisthenicsSkillExercise(name = '') {
  if (!name || typeof name !== 'string') return false;
  const lower = name.toLowerCase();

  const skillPatterns = [
    /\bhand[\s-]?stand\b/,
    /\bhspu\b/,
    /\bmuscle[\s-]?ups?\b/,
    /\bplanche\b/,
    /\b(?:front|back|elbow)\s+lever\b/,
    /\blever\s+(?:hold|pull|raise|progression|tuck|straddle)\b/,
    /\bskin\s+the\s+cat\b/,
    /\bice\s+cream\s+maker\b/,
    /\bhuman\s+flag\b/,
    /\b(?:vertical|pole)\s+flag\b/,
    /\b[lv][\s-]?sits?\b/,
    /\bmanna\b/,
    /\bfrog\s+stand\b/,
    /\bcrow\s+pose\b/,
    /\bcrane\s+pose\b/,
    /\biron\s+cross\b/,
    /\bmaltese\b/,
    /\bvictorian\b/,
    /\bhefesto\b/,
    /\bdragon\s+press\b/,
    /\b90[\s-]?degree\s+(?:hold|push[\s-]?up)\b/,
  ];

  return skillPatterns.some((pattern) => pattern.test(lower));
}

export function hasUserExcludedLegs(text = '') {
  if (!text || typeof text !== 'string') return false;
  const lower = text.toLowerCase();

  const patterns = [
    /\bno\s+legs?\b/,
    /\bskip\s+legs?\b/,
    /\b(?:don'?t|do\s+not|not)\s+(?:want|need|train|do|include)\s+legs?\b/,
    /\bnot?\s+train(?:ing)?\s+legs?\b/,
    /\bupper\s+body\s+only\b/,
    /\bno\s+lower\s+body\b/,
    /\bexclude\s+legs?\b/,
    /\bavoid\s+legs?\b/,
    /\bwithout\s+legs?\b/,
    /\bno\s+leg\s+days?\b/,
    /\bzero\s+legs?\b/,
    /\bno\s+squats?\s+or\s+legs?\b/,
    /\blegs?\s+(?:injured|broken|disabled)\b/,
    /\b(?:can'?t|cannot)\s+train\s+legs?\b/,
    /\bstop\s+training\s+legs?\b/,
    /\bprefer\s+no\s+legs?\b/,
    /\bonly\s+upper\b/,
    /\bjust\s+upper\b/,
  ];

  return patterns.some((p) => p.test(lower));
}

export function isLegExercise(exerciseName = '') {
  if (!exerciseName || typeof exerciseName !== 'string') return false;
  const lower = exerciseName.toLowerCase();

  const legKeywords = [
    'squat',
    'lunge',
    'split squat',
    'deadlift',
    'rdl',
    'leg press',
    'leg curl',
    'leg extension',
    'calf',
    'calves',
    'hamstring',
    'nordic',
    'hip thrust',
    'glute bridge',
    'step-up',
    'hack squat',
    'sissy squat',
    'adductor',
    'abductor',
    'quad',
    'seated calf',
    'standing calf',
  ];

  return legKeywords.some((kw) => lower.includes(kw));
}

const AVOID_VERB_PREFIX =
  '(?:no|skip|avoid|exclude|omit|remove|never(?:\\s+do)?|hate|without|can\'?t(?:\\s+do)?|cannot(?:\\s+do)?|unable\\s+to(?:\\s+do|\\s+perform)?|not\\s+able\\s+to(?:\\s+do|\\s+perform)?|struggle\\s+(?:with|to\\s+do)|impossible\\s+to(?:\\s+do)?|don\'?t\\s+(?:want|like|include|do)|do\\s+not\\s+(?:want|like|include|do)|hurts?\\s+(?:to(?:\\s+do)?|when\\s+(?:i\\s+)?do)|painful\\s+to(?:\\s+do)?)';

const CUSTOM_STOP_WORDS = new Set([
  'do', 'doing', 'make', 'perform', 'my', 'the', 'a', 'an', 'any', 'these', 'those',
  'moves', 'movements', 'exercise', 'exercises', 'workout', 'workouts', 'things', 'it',
  'them', 'anything', 'because', 'due', 'to', 'with', 'from', 'on', 'at', 'in', 'or', 'and',
]);

function extractCustomExcludedTerms(text = '') {
  if (!text || typeof text !== 'string') return [];
  const clauses = text
    .toLowerCase()
    .split(/[.,;\n!?]+/)
    .map((c) => c.trim())
    .filter(Boolean);

  const terms = new Set();
  const triggerRegex = new RegExp(
    `\\b${AVOID_VERB_PREFIX}\\s+(?:doing\\s+|performing\\s+|any\\s+)?([a-z][a-z\\s-]{2,40})`,
    'gi'
  );

  for (const clause of clauses) {
    let match;
    triggerRegex.lastIndex = 0;
    while ((match = triggerRegex.exec(clause)) !== null) {
      let phrase = match[1]
        .replace(/\b(?:because|since|due|when|as|for|that|which|right\s+now|anymore)\b.*$/i, '')
        .trim();
      const words = phrase
        .split(/\s+/)
        .filter((w) => w.length > 2 && !CUSTOM_STOP_WORDS.has(w))
        .slice(0, 4);
      if (words.length > 0) {
        const candidate = words.join(' ').trim();
        if (candidate.length >= 4) {
          terms.add(candidate);
        }
      }
    }
  }

  return Array.from(terms);
}

export function detectUserExclusions(text = '') {
  if (!text || typeof text !== 'string') {
    return {
      noLegs: false,
      noDeadlifts: false,
      noBench: false,
      noSquats: false,
      noOverheadPress: false,
      noDips: false,
      noPullups: false,
      noPushups: false,
      noLunges: false,
      noRows: false,
      noCalfRaises: false,
      noPlyoOrJumping: false,
      noRunning: false,
      noHanging: false,
      customExcludedTerms: [],
    };
  }

  const lower = text.toLowerCase();
  const hasAvoid = (targetPattern) =>
    new RegExp(`\\b${AVOID_VERB_PREFIX}\\s+(?:doing\\s+|performing\\s+|any\\s+)?${targetPattern}\\b`, 'i').test(lower);

  return {
    noLegs: hasUserExcludedLegs(text),
    noDeadlifts:
      hasAvoid('(?:conventional\\s+|romanian\\s+)?(?:deadlifts?|rdls?)') ||
      /\bback\s+pain.*(?:deadlift|rdl|no\s+deadlift)/.test(lower),
    noBench:
      hasAvoid('(?:flat\\s+|incline\\s+|barbell\\s+|dumbbell\\s+)?bench(?:\\s+press(?:es)?)?'),
    noSquats:
      hasAvoid('(?:back\\s+|front\\s+|goblet\\s+|pistol\\s+|bulgarian\\s+split\\s+|split\\s+)?squats?'),
    noOverheadPress:
      hasAvoid('(?:overhead|shoulder|military|pike|handstand)\\s+(?:press(?:es|ing)?|push[\\s-]?ups?)') ||
      hasAvoid('ohp') ||
      /\bimpingement.*overhead/.test(lower),
    noDips:
      hasAvoid('(?:parallel\\s+bar\\s+|ring\\s+|bench\\s+|weighted\\s+)?dips?'),
    noPullups:
      hasAvoid('(?:strict\\s+|weighted\\s+|australian\\s+|inverted\\s+)?(?:pull[\\s-]?ups?|chin[\\s-]?ups?)'),
    noPushups:
      hasAvoid('(?:incline\\s+|decline\\s+|diamond\\s+|close[\\s-]?grip\\s+|weighted\\s+|standard\\s+)?push[\\s-]?ups?'),
    noLunges:
      hasAvoid('(?:walking\\s+|reverse\\s+|jumping\\s+|split\\s+)?lunges?') ||
      hasAvoid('(?:bulgarian\\s+)?split\\s+squats?'),
    noRows:
      hasAvoid('(?:barbell\\s+|bent[\\s-]?over\\s+|inverted\\s+|dumbbell\\s+|cable\\s+)?rows?'),
    noCalfRaises:
      hasAvoid('(?:standing\\s+|seated\\s+|single[\\s-]?leg\\s+)?calf\\s+raises?'),
    noPlyoOrJumping:
      hasAvoid('(?:jump(?:ing|s)?|plyo(?:metrics?)?|box\\s+jumps?|burpees?)'),
    noRunning:
      hasAvoid('(?:run(?:ning)?|jog(?:ging)?|sprint(?:ing|s)?|treadmill)'),
    noHanging:
      hasAvoid('(?:hanging\\s+(?:leg|knee)\\s+raises?|dead\\s+hangs?|hanging)'),
    customExcludedTerms: extractCustomExcludedTerms(text),
  };
}

export function isDangerousOrGimmickExercise(name = '') {
  if (!name || typeof name !== 'string') return false;
  const lower = name.toLowerCase();

  const dangerousKeywords = [
    'behind-the-neck',
    'behind the neck',
    'upright row',
    'bosu',
    'unstable surface',
    'kipping pull-up',
    'kipping dip',
    'circus',
    'smith machine behind',
  ];

  return dangerousKeywords.some((kw) => lower.includes(kw));
}

export function isOutOfDisciplineExercise(name = '', trainingType = '', eq = {}) {
  if (!name || !trainingType) return false;
  const lower = String(name).toLowerCase();

  if (trainingType === 'calisthenics') {
    if (
      /\bweighted\b.*\b(?:pull[\s-]?up|chin[\s-]?up|dip|dips|push[\s-]?up|row|pistol|squat|muscle[\s-]?up|carry)\b/.test(
        lower
      )
    ) {
      return true;
    }

    const isExplicitBodyweightVariant =
      /\b(?:bodyweight|ring|rings|nordic|inverted|pelican|sliding|plank|wall|copenhagen)\b/.test(
        lower
      ) && !/\b(?:barbell|dumbbell|kettlebell|cable|machine|smith|pulldown|leg\s+press)\b/.test(lower);
    if (isExplicitBodyweightVariant) return false;

    return /\b(?:barbell|dumbbell|kettlebell|smith\s+machine|cable|pec\s+deck|lat\s+pulldown|pulldown|leg\s+press|leg\s+extension|leg\s+curl|bench\s+press|shoulder\s+press|military\s+press|arnold\s+press|overhead\s+press|pendlay|preacher\s+curl|hammer\s+curl|bicep\s+curl|skullcrusher|pushdown|face\s+pull|goblet\s+squat|hip\s+thrust|back\s+squat|front\s+squat|hack\s+squat|sissy\s+squat|romanian\s+deadlift|deadlift|\brdl\b|lateral\s+raise|front\s+raise|farmer\s+carry|suitcase\s+carry)\b/.test(
      lower
    );
  }

  if (trainingType === 'weighted_calisthenics') {
    const isWeightedCal =
      /\bweighted\b.*\b(?:pull[\s-]?up|chin[\s-]?up|dip|dips|push[\s-]?up|inverted\s+row|row|muscle[\s-]?up|pistol|split\s+squat|lunge|ring)\b/.test(
        lower
      );
    if (isWeightedCal && !/\b(?:machine|cable|smith|pendlay|barbell\s+bent[\s-]?over)\b/.test(lower)) {
      return false;
    }

    return /\b(?:bench\s+press|pec\s+deck|cable|machine|smith\s+machine|lat\s+pulldown|pulldown|leg\s+press|leg\s+extension|seated.*leg\s+curl|lying.*leg\s+curl|seated\s+hamstring|pendlay|barbell\s+bent[\s-]?over\s+row|barbell\s+(?:back\s+|front\s+)?squat|hack\s+squat|goblet\s+squat|kettlebell|chest[\s-]?supported\s+dumbbell|dumbbell\s+(?:bench|incline|shoulder|lateral|bicep|hammer|row|rdl|lunge|step[\s-]?up|fly|skullcrusher|pullover|farmer)|arnold\s+press|lateral\s+raise|skullcrusher|pushdown|face\s+pull|preacher\s+curl|hammer\s+curl|romanian\s+deadlift|\brdl\b|hip\s+thrust)\b/.test(
      lower
    );
  }

  if (trainingType === 'weights' && !eq?.bodyweightOnly) {
    return /\b(?:front\s+lever|back\s+lever|planche|muscle[\s-]?up|handstand|\bhspu\b|human\s+flag|[lv][\s-]*sit|manna|frog\s+stand|pelican\s+curl|dragon\s+flag|ring\s+(?:dip|push[\s-]?up|row|curl|fly|support)|parallel\s+bar\s+dip|straight\s+bar\s+dip|pistol\s+squat|shrimp\s+squat|inverted\s+(?:bodyweight\s+|horizontal\s+)?row|australian\s+pull[\s-]?up|pike\s+push[\s-]?up|weighted\s+(?:strict\s+)?pull[\s-]?up|weighted\s+chin[\s-]?up|weighted\s+(?:ring\s+|deficit\s+)?push[\s-]?up|bodyweight\s+(?:deep\s+squat|ring)|knuckle\s*\/\s*wrist)\b/.test(
      lower
    );
  }

  return false;
}

export function isExerciseUnsafeForAthlete(name = '', exclusions = {}, prefs = {}) {
  if (!name) return false;
  const lower = String(name).toLowerCase();
  const inj = prefs?.injuries || {};
  const eq = prefs?.equipmentConstraints || {};
  const trainingType = prefs?.trainingType || '';

  if (isDangerousOrGimmickExercise(lower)) return true;
  if (trainingType && isOutOfDisciplineExercise(lower, trainingType, eq)) return true;

  // Explicit exercise / category exclusions
  if (exclusions.noLegs && isLegExercise(lower)) return true;
  if (exclusions.noDeadlifts && /deadlift|rdl\b/.test(lower)) return true;
  if (exclusions.noBench && /bench\s+press/.test(lower)) return true;
  if (exclusions.noSquats && /squat/.test(lower)) return true;
  if (exclusions.noOverheadPress && /(?:overhead|shoulder|military)\s+press|pike\s+push|hspu|handstand/.test(lower)) return true;
  if (exclusions.noDips && /\bdips?\b/.test(lower)) return true;
  if (exclusions.noPullups && /pull[\s-]?up|chin[\s-]?up/.test(lower)) return true;
  if (exclusions.noPushups && /push[\s-]?up/.test(lower)) return true;
  if (exclusions.noLunges && /lunge|split\s+squat/.test(lower)) return true;
  if (exclusions.noRows && /\brows?\b|inverted.*pull/.test(lower)) return true;
  if (exclusions.noCalfRaises && /\bcalf\b/.test(lower)) return true;
  if (exclusions.noPlyoOrJumping && /\bjump|plyo|burpee/.test(lower)) return true;
  if (exclusions.noRunning && /\brun|sprint|jog|treadmill/.test(lower)) return true;
  if (exclusions.noHanging && /\bhanging\b|dead\s+hang/.test(lower)) return true;

  if (Array.isArray(exclusions.customExcludedTerms) && exclusions.customExcludedTerms.length > 0) {
    for (const term of exclusions.customExcludedTerms) {
      if (term.length >= 4 && lower.includes(term)) return true;
    }
  }

  // Strict Equipment Compliance (Section 6: only use listed equipment)
  if (
    eq.bodyweightOnly &&
    /\b(?:barbell|dumbbell|dumbbells|kettlebell|kettlebells|cable|machine|pulldown|leg\s+press|goblet|arnold\s+press|pec\s+deck|hip\s+thrust|face\s+pull|pushdown|rdl)\b/.test(
      lower
    )
  ) {
    return true;
  }
  if (eq.noBarbell && /\b(?:barbells?|pendlay|ez[\s-]?bar|trap\s+bar)\b/.test(lower)) return true;
  if (eq.noDumbbells && /\b(?:dumbbells?|\bdbs?\b|goblet|arnold\s+press(?:es)?|hammer\s+curls?)\b/.test(lower)) return true;
  if (eq.noKettlebells && /\b(?:kettlebells?|\bkbs?\b)\b/.test(lower)) return true;
  if (
    eq.noBench &&
    /\b(?:bench\s+press(?:es)?|bench\s+dips?|chest[\s-]?supported|pec\s+deck|incline\s+(?:dumbbell|barbell|chest\s+fly)|flat\s+dumbbell|hip\s+thrusts?)\b/.test(
      lower
    )
  ) {
    return true;
  }
  if (
    eq.noCablesOrMachines &&
    /\b(?:cables?|machines?|lat\s+pulldowns?|pulldowns?|leg\s+press(?:es)?|leg\s+extensions?|seated.*leg\s+curls?|lying.*leg\s+curls?|pec\s+deck|face\s+pulls?|pushdowns?|pallof)\b/.test(
      lower
    )
  ) {
    return true;
  }
  if (
    eq.noPullupBar &&
    /\b(?:pull[\s-]?ups?|pullup|chin[\s-]?ups?|muscle[\s-]?ups?|front[\s-]?lever|scapular\s+pull|hanging|dead\s+hang|toes[\s-]?to[\s-]?bar|australian\s+pull[\s-]?up)\b/.test(
      lower
    )
  ) {
    return true;
  }
  if (
    eq.noDipBars &&
    /\b(?:parallel\s+bar\s+dips?|weighted\s+(?:parallel\s+bar\s+)?dips?|straight\s+bar\s+dips?|dips?\b)\b/.test(lower) &&
    !/\b(?:bench|chair|step|ring)\s+dips?\b/.test(lower)
  ) {
    return true;
  }
  if (eq.noRings && /\b(?:rings?|pelican)\b/.test(lower)) return true;
  if (eq.noBands && /\bbands?\b|\bband[\s-]?assisted\b|\bpull[\s-]?aparts?\b/.test(lower)) return true;

  // Injury / pain biomechanical safeguards
  if (inj.shoulderSensitive && /\bdips?\b|behind-the-neck|upright\s+row|overhead\s+press|military\s+press|shoulder\s+press|arnold\s+press|pike\s+push|handstand|hspu|planche|bench\s+press|lateral\s+raise|overhead.*triceps/.test(lower)) {
    return true;
  }
  if (inj.lowerBackSensitive && /deadlift|rdl\b|good\s+morning|bent-over\s+row|barbell\s+row|back\s+squat|superman|arch\s+body/.test(lower)) {
    return true;
  }
  if (inj.upperBackNeckSensitive && /shrug|behind-the-neck|barbell\s+back\s+squat|overhead\s+barbell|military\s+press/.test(lower)) {
    return true;
  }
  if (inj.kneeSensitive && /squat|lunge|leg\s+extension|leg\s+press|jump|plyo|step-up/.test(lower)) {
    return true;
  }
  if (inj.wristSensitive && /floor\s+push|standard\s+push|diamond\s+push|close-grip\s+push|pike\s+push|handstand|planche|front\s+squat|barbell\s+curl/.test(lower)) {
    return true;
  }
  if (inj.elbowSensitive && /\bdips?\b|skullcrusher|triceps?\s+extension|french\s+press|chin[\s-]?up|diamond\s+push|close-grip/.test(lower)) {
    return true;
  }
  if (inj.hipSensitive && /lunge|split\s+squat|hanging\s+(?:leg|knee)|leg\s+raise|deep\s+squat|step-up/.test(lower)) {
    return true;
  }
  if (inj.ankleFootSensitive && /calf|walking\s+lunge|jump|plyo|sprint|run/.test(lower)) {
    return true;
  }
  if (inj.chestPecSensitive && /bench\s+press|push[\s-]?up|\bdips?\b|pec\s+fly|chest\s+fly/.test(lower)) {
    return true;
  }
  if (inj.bicepTricepSensitive && /\bcurl\b|chin[\s-]?up|skullcrusher|triceps?\s+(?:pushdown|extension)|\bdips?\b|diamond\s+push/.test(lower)) {
    return true;
  }

  return false;
}

/**
 * Premier upper-body replacement exercises for when legs or restricted exercises
 * need to be replaced with the highest-yield, safest movements.
 */
export const PREMIER_UPPER_WEIGHTS = [
  {
    name: 'Neutral-Grip Dumbbell Floor Press',
    sets: 3,
    reps: '8-12',
    rest_seconds: 90,
    notes: 'Shoulder-friendly horizontal press requiring no weight bench (1-2 RIR).',
    activation_cue: 'Pin shoulder blades to floor and keep elbows at 45 degrees.',
  },
  {
    name: 'Single-Arm Dumbbell Row',
    sets: 3,
    reps: '8-12 each arm',
    rest_seconds: 90,
    notes: 'Controlled unilateral row with neutral spine and full scapular squeeze (1-2 RIR).',
    activation_cue: 'Pull elbow toward hip pocket without twisting torso.',
  },
  {
    name: 'Standing Dumbbell Lateral Raises',
    sets: 3,
    reps: '12-15',
    rest_seconds: 60,
    notes: 'Lead with elbows in scapular plane, pause briefly at parallel.',
    activation_cue: 'Depress traps and isolate medial deltoids.',
  },
  {
    name: 'Standing Dumbbell Bicep Curl',
    sets: 3,
    reps: '10-12',
    rest_seconds: 60,
    notes: 'Strict full extension at bottom and controlled supination at top (1-2 RIR).',
    activation_cue: 'Keep elbows pinned firmly beside ribcage.',
  },
  {
    name: 'Overhead Dumbbell Triceps Extension',
    sets: 3,
    reps: '10-12',
    rest_seconds: 60,
    notes: 'Deep long-head triceps stretch with smooth lockout.',
    activation_cue: 'Keep upper arms perpendicular and ribcage braced.',
  },
  {
    name: 'Dumbbell Prone Rear Delt Fly',
    sets: 3,
    reps: '12-15',
    rest_seconds: 60,
    notes: 'Postural upper-back balance and shoulder health with zero machine dependency.',
    activation_cue: 'Lead wide with thumbs outward and keep neck relaxed.',
  },
  {
    name: 'Incline Dumbbell Bench Press',
    sets: 3,
    reps: '8-10',
    rest_seconds: 90,
    notes: 'Set bench to 30 degrees. Control 3s eccentric and press to full pectoral contraction.',
    activation_cue: 'Keep elbows tucked at 45-degree angle.',
  },
  {
    name: 'Chest-Supported Dumbbell Row',
    sets: 3,
    reps: '8-10',
    rest_seconds: 90,
    notes: 'Prone on 30-degree incline. Drive elbows back without lumbar strain.',
    activation_cue: 'Initiate pull through scapular retraction.',
  },
  {
    name: 'Triceps Cable Rope Pushdowns',
    sets: 3,
    reps: '10-12',
    rest_seconds: 60,
    notes: 'Spread rope handles at lockout for maximal lateral head recruitment.',
    activation_cue: 'Pin elbows firmly against ribcage.',
  },
  {
    name: 'Rope Face Pulls with External Rotation',
    sets: 3,
    reps: '15-20',
    rest_seconds: 60,
    notes: 'Pull to eye level, thumbs pointing back to promote rotator cuff health.',
    activation_cue: 'Activate lower traps and external rotators.',
  },
  {
    name: 'Hanging Leg / Knee Raises',
    sets: 3,
    reps: '12-15',
    rest_seconds: 60,
    notes: 'Roll pelvis upward toward ribs rather than swinging hips.',
    activation_cue: 'Posterior pelvic tilt with hollow abdominal brace.',
  },
  {
    name: 'Dead Bug Core Control',
    sets: 3,
    reps: '12-16 total',
    rest_seconds: 60,
    notes: 'Keep lower back pinned flat against the floor while extending opposite arm and leg.',
    activation_cue: 'Exhale gently to lock ribs toward pelvis.',
  },
];

export const PREMIER_UPPER_CALISTHENICS = [
  {
    name: 'Incline Push-ups (Hands Elevated)',
    sets: 4,
    reps: '10-12',
    rest_seconds: 75,
    notes: 'Lower with 3s tempo, full protraction and elbow lockout at apex.',
    activation_cue: 'Maintain rigid hollow body plank throughout.',
  },
  {
    name: 'Strict Parallel Bar Dips',
    sets: 3,
    reps: '6-8',
    rest_seconds: 90,
    notes: 'Controlled descent to 90 degrees elbow bend, drive through palms.',
    activation_cue: 'Depress shoulder blades; do not shrug.',
  },
  {
    name: 'Inverted Horizontal Rows (Under Bar or Sturdy Table)',
    sets: 3,
    reps: '8-12',
    rest_seconds: 75,
    notes: 'Straight body plank, pull chest smoothly toward bar or table edge.',
    activation_cue: 'Squeeze shoulder blades together at apex.',
  },
  {
    name: 'Pike Push-ups',
    sets: 3,
    reps: '6-8',
    rest_seconds: 90,
    notes: 'Head travels forward in triangle path, press overhead to active shoulders.',
    activation_cue: 'Elevate scapulae at top lockout.',
  },
  {
    name: 'Hollow Body Hold',
    sets: 3,
    reps: '30s',
    rest_seconds: 60,
    notes: 'Lower back pressed flat against ground, arms and legs extended.',
    activation_cue: 'Posterior pelvic tilt with full abdominal brace.',
  },
  {
    name: 'Hanging Knee Raises',
    sets: 3,
    reps: '10-12',
    rest_seconds: 60,
    notes: 'Controlled curl of knees to chest without momentum swinging.',
    activation_cue: 'Compress lower abdominals and tilt pelvis.',
  },
  {
    name: 'Dead Bug Core Control',
    sets: 3,
    reps: '12-16 total',
    rest_seconds: 60,
    notes: 'Zero joint load on wrists/shoulders; keep lower back flat into the floor.',
    activation_cue: 'Brace deep core and move smoothly with breath.',
  },
  {
    name: 'Prone Y-T-W Scapular Raises',
    sets: 3,
    reps: '12-15',
    rest_seconds: 60,
    notes: 'Strengthen mid-back, rear delts, and rotator cuff with zero equipment or joint strain.',
    activation_cue: 'Pull shoulder blades down away from ears.',
  },
  {
    name: 'Arch Body (Superman) Scapular Pulls',
    sets: 3,
    reps: '12-15',
    rest_seconds: 60,
    notes: 'Posterior chain & mid-back activation on floor with zero bar required.',
    activation_cue: 'Squeeze shoulder blades down toward hips as chest lifts.',
  },
];

const SAFE_CORE_FALLBACK = {
  name: 'Dead Bug Core Control',
  sets: 3,
  reps: '12-16 total',
  rest_seconds: 60,
  notes: 'Keep lower back pressed flat against the floor throughout every rep.',
  activation_cue: 'Lock ribcage down and move limbs under strict control.',
};

/**
 * Ensures any microcycle strictly obeys:
 * 1. Leg exclusion if typed by user
 * 2. Leg inclusion if NOT excluded by user
 * 3. Specific exercise exclusions & "can't do" statements
 * 4. Comprehensive injury / pain safeguards & strict equipment inventory compliance
 * 5. Premier, safe exercise replacements (never swapping into another unsafe exercise)
 */
export function sanitizeMicrocycleExclusions(microcycle, options = {}) {
  if (!microcycle || !Array.isArray(microcycle.days)) {
    return microcycle;
  }

  const combinedUserText = [
    options.requirements,
    options.training_requirements,
    options.goalDescription,
    options.primary_goal,
    options.goal,
    options.equipment,
    options.available_equipment,
    options.currentSkills,
    options.current_skills,
    options.notes,
  ]
    .filter(Boolean)
    .join(' ');

  const exclusions = detectUserExclusions(combinedUserText);
  const prefs = parseOnboardingPreferences(options);
  const trainingType = options.trainingType || 'calisthenics';
  const wantsSkills = hasLearnSkillsGoal(options);
  const isCalisthenics =
    trainingType === 'calisthenics' || trainingType === 'weighted_calisthenics';
  const disciplinePrefs = { ...prefs, trainingType };

  const premierUpperPool = isCalisthenics
    ? PREMIER_UPPER_CALISTHENICS
    : PREMIER_UPPER_WEIGHTS;

  let upperPoolIndex = 0;
  const pickSafeCandidate = (candidates = [], usedNames = new Set()) => {
    for (const candidate of candidates) {
      if (!candidate?.name) continue;
      if (isExerciseUnsafeForAthlete(candidate.name, exclusions, disciplinePrefs)) continue;
      const key = candidate.name.toLowerCase();
      if (!usedNames.has(key)) {
        usedNames.add(key);
        return { ...candidate };
      }
    }
    return null;
  };

  const getNextSafePremierUpper = (usedNames = new Set()) => {
    for (let i = 0; i < premierUpperPool.length; i++) {
      const item = premierUpperPool[(upperPoolIndex + i) % premierUpperPool.length];
      if (isExerciseUnsafeForAthlete(item.name, exclusions, disciplinePrefs)) continue;
      const key = item.name.toLowerCase();
      if (!usedNames.has(key)) {
        upperPoolIndex = (upperPoolIndex + i + 1) % premierUpperPool.length;
        usedNames.add(key);
        return { ...item };
      }
    }
    for (let i = 0; i < premierUpperPool.length; i++) {
      const item = premierUpperPool[(upperPoolIndex + i) % premierUpperPool.length];
      if (!isExerciseUnsafeForAthlete(item.name, exclusions, disciplinePrefs)) {
        upperPoolIndex = (upperPoolIndex + i + 1) % premierUpperPool.length;
        return { ...item };
      }
    }
    return { ...SAFE_CORE_FALLBACK };
  };

  const buildSafeReplacement = (ex, usedNames) => {
    const lower = String(ex?.name || '').toLowerCase();
    const sets = Number(ex?.sets) || 3;
    const eq = prefs.equipmentConstraints;
    const inj = prefs.injuries;
    const allowWeightsHere = !isCalisthenics && !eq.bodyweightOnly;
    const candidates = [];

    // Pattern-aware safe candidates matching original training stimulus
    if (/squat|leg\s+press|lunge|split\s+squat|step-up|calf|jump/.test(lower)) {
      if (!exclusions.noLegs) {
        if (allowWeightsHere && !inj.lowerBackSensitive && !exclusions.noDeadlifts) {
          if (!eq.noDumbbells) {
            candidates.push({
              name: 'Dumbbell Romanian Deadlift (RDL)',
              sets,
              reps: '8-10',
              rest_seconds: 90,
              notes: 'Joint-friendly hip hinge loading hamstrings and glutes cleanly.',
              activation_cue: 'Push hips straight back while keeping lats packed.',
            });
          }
          if (!eq.noBarbell) {
            candidates.push({
              name: 'Barbell Romanian Deadlift (RDL)',
              sets,
              reps: '8-10',
              rest_seconds: 120,
              notes: 'Joint-friendly barbell hinge loading hamstrings and glutes cleanly.',
              activation_cue: 'Push hips straight back while keeping lats packed.',
            });
          }
        }
        if (allowWeightsHere && !eq.noBench) {
          candidates.push({
            name: eq.noBarbell ? 'Glute Bridges' : 'Barbell Hip Thrusts',
            sets,
            reps: '12-15',
            rest_seconds: 75,
            notes: 'Safe posterior chain & glute overload with minimal knee/ankle shear.',
            activation_cue: 'Drive through heels with posterior pelvic tilt.',
          });
        }
        if (allowWeightsHere && !eq.noCablesOrMachines) {
          candidates.push({
            name: 'Seated Hamstring Curls',
            sets,
            reps: '10-12',
            rest_seconds: 75,
            notes: 'Controlled knee flexion isolating hamstrings with zero axial load.',
            activation_cue: 'Control a slow 3s return on every rep.',
          });
        }
        if (isCalisthenics) {
          candidates.push({
            name: 'Nordic Hamstring Curl Negatives',
            sets,
            reps: '5-6',
            rest_seconds: 90,
            notes: 'Bodyweight hamstring resilience with full hip extension.',
            activation_cue: 'Keep hips extended and lower slowly under control.',
          });
        }
        candidates.push({
          name: 'Single-Leg Glute Bridges',
          sets,
          reps: '10-12 each leg',
          rest_seconds: 60,
          notes: 'Unilateral glute & hamstring work protecting knees and ankles.',
          activation_cue: 'Brace core and keep pelvis level.',
        });
      }
    } else if (/deadlift|rdl\b|good\s+morning|superman|arch\s+body/.test(lower)) {
      if (allowWeightsHere && !eq.noDumbbells) {
        candidates.push({
          name: eq.noBench ? 'Single-Arm Dumbbell Row' : 'Chest-Supported Dumbbell Row',
          sets,
          reps: '10-12',
          rest_seconds: 75,
          notes: 'Upper back strength without lower-back shear.',
          activation_cue: 'Squeeze shoulder blades together gently.',
        });
      }
      if (!exclusions.noLegs) {
        candidates.push({
          name: 'Single-Leg Glute Bridges',
          sets,
          reps: '12-15',
          rest_seconds: 75,
          notes: 'Targeted glute/hamstring overload with a supported neutral spine.',
          activation_cue: 'Tuck pelvis at top rather than hyperextending lumbar spine.',
        });
      }
      candidates.push({
        name: 'Prone Y-T-W Scapular Raises',
        sets,
        reps: '12-15',
        rest_seconds: 60,
        notes: 'Mid-back and posture endurance with minimal spinal compression.',
        activation_cue: 'Pull shoulders away from ears gently.',
      });
    } else if (/bench\s+press|push[\s-]?up|\bdips?\b|overhead|military|shoulder\s+press|pike\s+push|handstand|hspu|fly/.test(lower)) {
      if (!inj.chestPecSensitive && !inj.wristSensitive && !inj.shoulderSensitive) {
        if (allowWeightsHere && !eq.noDumbbells) {
          candidates.push({
            name: 'Neutral-Grip Dumbbell Floor Press',
            sets,
            reps: '8-12',
            rest_seconds: 90,
            notes: 'Joint-friendly pressing variation requiring zero bench.',
            activation_cue: 'Keep elbows tucked at 45 degrees and shoulder blades packed.',
          });
        } else if (allowWeightsHere && !eq.noBarbell && !eq.noBench) {
          candidates.push({
            name: 'Standing Barbell Overhead Press',
            sets,
            reps: '8-10',
            rest_seconds: 90,
            notes: 'Controlled barbell vertical press at 1-2 RIR.',
            activation_cue: 'Brace core and squeeze glutes.',
          });
        } else if (/\bdips?\b/.test(lower) && !eq.noDipBars) {
          candidates.push({
            name: 'Strict Parallel Bar Dips',
            sets,
            reps: '6-10',
            rest_seconds: 90,
            notes: 'Controlled depth parallel bar dips replacing ring/bench dips (1-2 RIR).',
            activation_cue: 'Depress shoulder blades and maintain upright torso.',
          });
        } else if (['elite', 'advanced'].includes(options.level) && /push[\s-]?up|dip/.test(lower)) {
          candidates.push({
            name: 'Archer & Decline Deficit Push-ups',
            sets,
            reps: '8-10',
            rest_seconds: 90,
            notes: 'High-tension unilateral pressing variation respecting equipment constraints.',
            activation_cue: 'Keep elbows tucked cleanly and brace hollow core.',
          });
        } else {
          candidates.push({
            name: 'Incline Push-ups (Hands Elevated)',
            sets,
            reps: '8-12',
            rest_seconds: 75,
            notes: 'Joint-friendly pressing variation controlling anterior capsule tension.',
            activation_cue: 'Keep elbows tucked at 45 degrees and shoulder blades packed.',
          });
        }
      }
      if (allowWeightsHere && !inj.shoulderSensitive && !inj.elbowSensitive && !eq.noCablesOrMachines) {
        candidates.push({
          name: 'Rope Face Pulls with External Rotation',
          sets,
          reps: '15-20',
          rest_seconds: 60,
          notes: 'Strengthen rear delts and rotator cuff cleanly.',
          activation_cue: 'Draw thumbs back smoothly with relaxed upper traps.',
        });
      }
      if (allowWeightsHere && !eq.noDumbbells) {
        candidates.push({
          name: eq.noBench ? 'Single-Arm Dumbbell Row' : 'Chest-Supported Dumbbell Row',
          sets,
          reps: '10-12',
          rest_seconds: 90,
          notes: 'Balanced upper-body strength avoiding irritated pushing joints.',
          activation_cue: 'Depress shoulder blades away from ears.',
        });
        if (!inj.lowerBackSensitive) {
          candidates.push({
            name: 'Bent-Over Two-Arm Dumbbell Row',
            sets,
            reps: '8-12',
            rest_seconds: 90,
            notes: 'Joint-friendly upper-back loading avoiding overhead shoulder strain.',
            activation_cue: 'Keep torso hinged cleanly and drive elbows back.',
          });
        }
        if (!inj.elbowSensitive) {
          candidates.push({
            name: 'Dumbbell Floor Skullcrusher (Neutral Grip)',
            sets,
            reps: '10-12',
            rest_seconds: 60,
            notes: 'Controlled triceps loading keeping shoulders neutral on floor.',
            activation_cue: 'Lock upper arms vertically while hinging elbows.',
          });
        }
        candidates.push({
          name: 'Bent-Over Dumbbell Rear Delt Fly',
          sets,
          reps: '12-15',
          rest_seconds: 60,
          notes: 'Posterior deltoid & scapular health balancing pressing volume.',
          activation_cue: 'Sweep elbows wide with minimal torso swing.',
        });
      }
      if (!allowWeightsHere || eq.noDumbbells) {
        candidates.push({
          name: eq.noPullupBar ? 'Prone Y-T-W Scapular Raises' : 'Inverted Bodyweight Rows',
          sets,
          reps: '10-12',
          rest_seconds: 90,
          notes: 'Balanced upper-body strength avoiding irritated pushing joints.',
          activation_cue: 'Depress shoulder blades away from ears.',
        });
      }
    } else if (/pull[\s-]?up|chin[\s-]?up|\brow\b|pulldown|curl|skullcrusher|triceps|ring|band/.test(lower)) {
      if (allowWeightsHere && !inj.lowerBackSensitive && !eq.noDumbbells) {
        candidates.push({
          name: eq.noBench ? 'Single-Arm Dumbbell Row' : 'Chest-Supported Dumbbell Row',
          sets,
          reps: '8-12',
          rest_seconds: 90,
          notes: 'Joint-friendly upper back strength with full scapular control.',
          activation_cue: 'Retract shoulder blades before driving elbows back.',
        });
        candidates.push({
          name: 'Bent-Over Two-Arm Dumbbell Row',
          sets,
          reps: '8-12',
          rest_seconds: 90,
          notes: 'Heavy dumbbell horizontal pull respecting equipment setup.',
          activation_cue: 'Brace core and pull dumbbells smoothly toward lower ribs.',
        });
      }
      if (allowWeightsHere && !eq.noDumbbells) {
        candidates.push({
          name: 'Dumbbell Hammer Curls',
          sets,
          reps: '10-12',
          rest_seconds: 60,
          notes: 'Direct brachialis & arm work avoiding irritated joints.',
          activation_cue: 'Keep elbows pinned cleanly beside ribs.',
        });
        candidates.push({
          name: 'Bent-Over Dumbbell Rear Delt Fly',
          sets,
          reps: '12-15',
          rest_seconds: 60,
          notes: 'Posterior shoulder stability using available dumbbells.',
          activation_cue: 'Lead with thumbs wide and squeeze upper back.',
        });
      }
      if (allowWeightsHere && !eq.noCablesOrMachines) {
        candidates.push({
          name: 'Neutral-Grip Lat Pulldown',
          sets,
          reps: '10-12',
          rest_seconds: 90,
          notes: 'Smooth vertical pull respecting equipment & joint comfort.',
          activation_cue: 'Lead with elbows and depress shoulder blades.',
        });
      }
      if (!eq.noPullupBar && (!allowWeightsHere || eq.noDumbbells)) {
        candidates.push({
          name: 'Strict Pull-ups',
          sets,
          reps: '6-8',
          rest_seconds: 90,
          notes: 'Clean vertical pull using available pull-up bar.',
          activation_cue: 'Depress scapulae and drive elbows to ribs.',
        });
      }
      if (!eq.noBands) {
        candidates.push({
          name: 'Resistance Band Lat Pulldown / Seated Rows',
          sets,
          reps: '12-15',
          rest_seconds: 60,
          notes: 'Controlled horizontal/vertical pulling tension with bands.',
          activation_cue: 'Retract shoulder blades before bending elbows.',
        });
      }
      if (!allowWeightsHere || eq.noDumbbells) {
        candidates.push({
          name: 'Inverted Horizontal Rows (Under Bar or Sturdy Table)',
          sets,
          reps: '10-12',
          rest_seconds: 90,
          notes: 'Horizontal pulling progression respecting equipment constraints.',
          activation_cue: 'Squeeze shoulder blades cleanly at top.',
        });
      }
      candidates.push({
        name: 'Prone Y-T-W Scapular Raises',
        sets,
        reps: '12-15',
        rest_seconds: 60,
        notes: 'Posterior shoulder & mid-back activation requiring no bars or weights.',
        activation_cue: 'Pull shoulders downward away from ears.',
      });
    }

    const picked = pickSafeCandidate(candidates, usedNames);
    if (picked) return picked;

    return getNextSafePremierUpper(usedNames);
  };

  const getNonSkillReplacement = (exercise, usedNames) => {
    const lower = String(exercise?.name || '').toLowerCase();
    const sets = Number(exercise?.sets) || 3;
    const isWeighted = trainingType === 'weighted_calisthenics';
    const isHybrid = trainingType === 'hybrid';
    const eq = prefs.equipmentConstraints;

    const candidates = [];

    if (/hand[\s-]?stand|hspu/.test(lower)) {
      if (isHybrid && !eq.noDumbbells) {
        candidates.push({
          name: 'Dumbbell Overhead Press',
          sets,
          reps: '8-10',
          rest_seconds: 90,
          notes: 'Controlled vertical push overload, 1-2 RIR.',
          activation_cue: 'Brace core and keep ribs pinned down.',
        });
      }
      candidates.push({
        name: 'Elevated Pike Push-ups',
        sets,
        reps: '6-10',
        rest_seconds: 90,
        notes: 'Control 3s descent, head travels forward of hands, leave 1-2 RIR.',
        activation_cue: 'Push shoulders away from ears at top lockout.',
      });
    } else if (/muscle[\s-]?up/.test(lower)) {
      candidates.push({
        name: isWeighted ? 'Weighted Strict Pull-ups' : 'Explosive Strict Pull-ups',
        sets,
        reps: '6-8',
        rest_seconds: 120,
        notes: 'Full dead hang to chest-to-bar pull, controlled negative, 1-2 RIR.',
        activation_cue: 'Depress shoulder blades and drive elbows to hips.',
      });
    } else if (/front\s+lever|back\s+lever|skin\s+the\s+cat|ice\s+cream|lever/.test(lower)) {
      candidates.push({
        name: isHybrid && !eq.noDumbbells && !eq.noBench ? 'Chest-Supported Dumbbell Row' : 'Inverted Horizontal Rows (Under Bar or Sturdy Table)',
        sets,
        reps: '8-12',
        rest_seconds: 90,
        notes: 'Maintain rigid plank posture, pull chest smoothly, 1-2 RIR.',
        activation_cue: 'Squeeze shoulder blades together at peak contraction.',
      });
    } else if (/planche|frog\s+stand|crow|crane|90[\s-]?degree|iron\s+cross|maltese/.test(lower)) {
      candidates.push({
        name: isWeighted ? 'Weighted Push-ups' : 'Incline Push-ups (Hands Elevated)',
        sets,
        reps: '8-12',
        rest_seconds: 90,
        notes: 'Controlled 3s lowering, full lockout and protraction at top, 1-2 RIR.',
        activation_cue: 'Screw hands into the floor and squeeze glutes.',
      });
      candidates.push({
        name: isWeighted ? 'Weighted Parallel Bar Dips' : 'Parallel Bar Dips',
        sets,
        reps: '6-10',
        rest_seconds: 90,
        notes: 'Lower under control to 90 degrees, drive through palms, 1-2 RIR.',
        activation_cue: 'Depress shoulder blades and keep core braced.',
      });
    } else if (/[lv][\s-]?sit|manna|human\s+flag|vertical\s+flag|pole\s+flag|dragon\s+press/.test(lower)) {
      candidates.push({
        name: 'Hollow Body Hold',
        sets,
        reps: '30s',
        rest_seconds: 60,
        notes: 'Press lower back flat into the floor with rigid core tension.',
        activation_cue: 'Tuck pelvis and brace abs tightly.',
      });
      candidates.push({
        name: 'Hanging Leg / Knee Raises',
        sets,
        reps: '10-12',
        rest_seconds: 60,
        notes: 'Raise legs without swinging, control the lowering phase.',
        activation_cue: 'Curl pelvis upward toward ribs.',
      });
    }

    const picked = pickSafeCandidate(candidates, usedNames);
    if (picked) return picked;

    return getNextSafePremierUpper(usedNames);
  };

  const resolvedDaysForSchedule = resolveWorkoutDays({
    ...options,
    existingDays: microcycle.days,
  });
  const prefsForSchedule = prefs;
  const scheduleFatigue = analyzeScheduleFatigue(
    resolvedDaysForSchedule,
    prefsForSchedule.sessionMinutes
  );
  const volumeTarget = computeSessionVolumeTarget({
    sessionMinutes: prefsForSchedule.sessionMinutes,
    level: options.level || options.fitnessLevel || 'intermediate',
    scheduleFatigue,
  });

  const updatedDays = microcycle.days.map((day) => {
    let dayName = day.day_name || '';
    let workoutType = day.workout_type || '';
    let exercises = Array.isArray(day.exercises) ? [...day.exercises] : [];
    const isLowCnsDay =
      day?.fatigue_tier === 'low_cns' ||
      /active\s+recovery|joint\s+(?:care|restoration|conditioning)|mobility\s*&\s*core/i.test(
        `${dayName} ${workoutType}`
      );

    // 0. If athlete did NOT choose "Learn Skills", strip skill framing and replace any skills
    if (!wantsSkills) {
      if (/skill/i.test(dayName)) {
        dayName = dayName
          .replace(/calisthenics\s+skill\s*\+\s*/gi, 'Bodyweight + ')
          .replace(/skill\s+progression\s*&\s*/gi, '')
          .replace(/skill\s+integration\s*&\s*/gi, 'Upper Hypertrophy & ')
          .replace(/\bskills?\s*&\s*/gi, 'Strength & ')
          .replace(/\bskills?\b/gi, 'Strength');
      }
      if (/skill/i.test(workoutType)) {
        workoutType = workoutType
          .replace(/\bskills?\s*&\s*/gi, 'Strength & ')
          .replace(/\bskills?\b/gi, 'Strength');
      }

      const usedNonSkillNames = new Set(
        exercises
          .filter((ex) => ex?.name && !isCalisthenicsSkillExercise(ex.name))
          .map((ex) => String(ex.name).trim().toLowerCase())
      );

      exercises = exercises.map((ex) => {
        if (isCalisthenicsSkillExercise(ex?.name)) {
          return getNonSkillReplacement(ex, usedNonSkillNames);
        }
        return ex;
      });
    }

    // 1. If user explicitly excluded legs:
    if (exclusions.noLegs) {
      const isLegDay =
        /leg|lower\s+body|posterior\s+chain|squat/i.test(dayName) ||
        /leg|lower\s+body|posterior\s+chain|squat/i.test(workoutType);

      if (isLegDay) {
        dayName = dayName.replace(
          /lower\s+body(?:\s*&\s*posterior\s+chain)?|legs?|posterior\s+chain/gi,
          'Upper Body & Core'
        );
        workoutType = 'Upper Body Hypertrophy & Core';
      }
    }

    const usedDayNames = new Set(
      exercises
        .filter((ex) => ex?.name && !isExerciseUnsafeForAthlete(ex.name, exclusions, disciplinePrefs))
        .map((ex) => String(ex.name).trim().toLowerCase())
    );

    // 2. Filter out all explicit exclusions, discipline mismatches, equipment gaps, and injury/pain risks
    exercises = exercises.map((ex) => {
      const currentName = ex?.name || '';
      if (isExerciseUnsafeForAthlete(currentName, exclusions, disciplinePrefs)) {
        return buildSafeReplacement(ex, usedDayNames);
      }
      return ex;
    });

    // Honor micro/express session caps (<=25m -> 3, <=35m -> 4, <=48m -> 5) OR cap runaway bloat beyond budget
    if (prefs.sessionMinutes && prefs.sessionMinutes <= 25 && exercises.length > 3) {
      exercises = exercises.slice(0, 3);
    } else if (prefs.sessionMinutes && prefs.sessionMinutes <= 35 && exercises.length > 4) {
      exercises = exercises.slice(0, 4);
    } else if (prefs.sessionMinutes && prefs.sessionMinutes <= 48 && exercises.length > 5) {
      exercises = exercises.slice(0, 5);
    } else if (!isLowCnsDay && exercises.length > volumeTarget.maxExercises + 1) {
      exercises = exercises.slice(0, volumeTarget.maxExercises + 1);
    } else if (isLowCnsDay && exercises.length > volumeTarget.recoveryExercises + 1) {
      exercises = exercises.slice(0, volumeTarget.recoveryExercises + 1);
    }

    if (scheduleFatigue.isHighFrequency || isLowCnsDay) {
      exercises = exercises.map((ex, idx) => {
        const currentSets = Math.max(1, Number(ex?.sets) || 3);
        const cap = isLowCnsDay
          ? 3
          : idx < 2
            ? scheduleFatigue.maxSetsPerCompound
            : scheduleFatigue.maxSetsPerAccessory;
        if (currentSets > cap) {
          return {
            ...ex,
            sets: cap,
          };
        }
        return ex;
      });
    }

    return {
      ...day,
      ...(isLowCnsDay ? { fatigue_tier: 'low_cns' } : {}),
      day_name: dayName,
      workout_type: workoutType,
      exercises,
    };
  });

  // 3. If the user did NOT exclude legs, ensure at least one day has dedicated leg training
  //    using ONLY exercises that pass all injury & equipment checks!
  if (!exclusions.noLegs) {
    const hasAnyLegs = updatedDays.some((day) =>
      day.exercises.some((ex) => isLegExercise(ex.name))
    );

    if (!hasAnyLegs && updatedDays.length >= 2) {
      const legDayIndex = Math.min(updatedDays.length >= 3 ? 2 : 1, updatedDays.length - 1);
      const targetDay = updatedDays[legDayIndex];
      const scheduledDays = resolveWorkoutDays(options);
      const weekdayPrefix =
        extractWeekdayFromDayName(targetDay?.day_name || '') ||
        scheduledDays[legDayIndex] ||
        'Thursday';

      const legPool =
        (trainingType === 'weights' || trainingType === 'hybrid') && !prefs.equipmentConstraints.bodyweightOnly
          ? [
              {
                name: prefs.equipmentConstraints.noBarbell ? 'Dumbbell Goblet Squat' : 'Barbell Back Squat',
                sets: 4,
                reps: '6-8',
                rest_seconds: 120,
                notes: 'Descend to parallel with upright torso, drive through mid-foot.',
                activation_cue: 'Screw feet into floor and spread the knees.',
              },
              {
                name: prefs.equipmentConstraints.noBarbell
                  ? 'Dumbbell Romanian Deadlift (RDL)'
                  : 'Romanian Deadlift (RDL)',
                sets: 3,
                reps: '8-10',
                rest_seconds: 120,
                notes: 'Hinge hips to rear wall until deep hamstring stretch is felt.',
                activation_cue: 'Keep load tight against legs and lats engaged.',
              },
              {
                name: prefs.equipmentConstraints.noBench ? 'Dumbbell Reverse Lunges' : 'Bulgarian Split Squats',
                sets: 3,
                reps: '8-10 each leg',
                rest_seconds: 90,
                notes: 'Control descent slowly with upright torso and balanced knee tracking.',
                activation_cue: 'Load front heel and glute continuously.',
              },
              {
                name: prefs.equipmentConstraints.noBench ? 'Single-Leg Glute Bridges' : 'Barbell Hip Thrusts',
                sets: 3,
                reps: '10-12',
                rest_seconds: 90,
                notes: 'Pause 1s at full hip extension, zero lower back hyperextension.',
                activation_cue: 'Drive through heels and tuck pelvis.',
              },
              {
                name: 'Seated Hamstring Curls',
                sets: 3,
                reps: '10-12',
                rest_seconds: 75,
                notes: 'Full stretch and 3s controlled eccentric.',
                activation_cue: 'Keep hips pinned into pad.',
              },
              {
                name: 'Standing Calf Raises',
                sets: 4,
                reps: '12-15',
                rest_seconds: 60,
                notes: '2-second pause in full stretch, explosive drive to toes.',
                activation_cue: 'Push straight through big toe ball of foot.',
              },
            ]
          : [
              {
                name:
                  trainingType === 'weighted_calisthenics'
                    ? 'Weighted Split Squats'
                    : 'Bodyweight Deep Squats',
                sets: 4,
                reps: '10-15',
                rest_seconds: 75,
                notes: 'Full depth below parallel, knees tracking over toes.',
                activation_cue: 'Push ground apart through mid-foot and heels.',
              },
              {
                name: 'Bulgarian Split Squats',
                sets: 3,
                reps: '8-10 each leg',
                rest_seconds: 75,
                notes: 'Elevate rear foot on step or bench, control descent with upright torso.',
                activation_cue: 'Keep chest lifted and load front glute.',
              },
              {
                name: 'Single-Leg Glute Bridges',
                sets: 3,
                reps: '12-15 each leg',
                rest_seconds: 60,
                notes: 'Pause 1s at top lockout for full hamstring & glute engagement.',
                activation_cue: 'Drive through heel with pelvis tucked.',
              },
              {
                name: 'Walking Lunges',
                sets: 3,
                reps: '16 total',
                rest_seconds: 60,
                notes: 'Smooth continuous steps maintaining pelvic alignment.',
                activation_cue: 'Square hips forward throughout.',
              },
              {
                name: 'Single-Leg Calf Raises',
                sets: 3,
                reps: '12-15',
                rest_seconds: 45,
                notes: 'Full stretch at bottom, pause 1s at top.',
                activation_cue: 'Push straight through big toe joint.',
              },
            ];

      const safeLegExercises = legPool
        .filter((ex) => !isExerciseUnsafeForAthlete(ex.name, exclusions, disciplinePrefs))
        .slice(0, Math.min(legPool.length, Math.max(4, volumeTarget.minExercises)));

      if (safeLegExercises.length > 0) {
        updatedDays[legDayIndex] = {
          ...targetDay,
          day_name: `${weekdayPrefix} - Lower Body Strength & Joint Care`,
          workout_type: 'Lower Body Strength',
          exercises: safeLegExercises,
        };
      }
    }
  }

  const sanitizedMicrocycle = {
    ...microcycle,
    days: updatedDays,
  };

  if (options.skipDayRenaming) {
    return sanitizedMicrocycle;
  }

  return applyWorkoutDayNames(
    sanitizedMicrocycle,
    resolveWorkoutDays({ ...options, existingDays: updatedDays })
  );
}
