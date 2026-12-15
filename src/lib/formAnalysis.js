// ── Calisthenics & Weightlifting exercise list for FormLab ──
// category: 'hold' = static isometric skill, 'dynamic' = rep-based movement

export const FORM_EXERCISES = [
  // Calisthenics — Push
  { name: 'Push-up', category: 'dynamic' },
  { name: 'Pseudo Planche Push-up', category: 'dynamic' },
  { name: 'Archer Push-up', category: 'dynamic' },
  { name: 'Diamond Push-up', category: 'dynamic' },
  { name: 'Decline Push-up', category: 'dynamic' },
  { name: 'Ring Push-up', category: 'dynamic' },
  { name: 'Dip', category: 'dynamic' },
  { name: 'Weighted Dip', category: 'dynamic' },
  { name: 'Ring Dip', category: 'dynamic' },
  { name: 'Pike Push-up', category: 'dynamic' },
  { name: 'Handstand Push-up', category: 'dynamic' },

  // Calisthenics — Pull
  { name: 'Pull-up', category: 'dynamic' },
  { name: 'Weighted Pull-up', category: 'dynamic' },
  { name: 'Chin-up', category: 'dynamic' },
  { name: 'Weighted Chin-up', category: 'dynamic' },
  { name: 'Australian Row', category: 'dynamic' },
  { name: 'Scapular Pull-up', category: 'dynamic' },
  { name: 'Archer Pull-up', category: 'dynamic' },
  { name: 'Typewriter Pull-up', category: 'dynamic' },
  { name: 'Muscle-up', category: 'dynamic' },
  { name: 'Bar Muscle-up', category: 'dynamic' },
  { name: 'Ring Muscle-up', category: 'dynamic' },

  // Weightlifting — Squats & Lower Body
  { name: 'Barbell Back Squat', category: 'dynamic' },
  { name: 'Barbell Front Squat', category: 'dynamic' },
  { name: 'Goblet Squat', category: 'dynamic' },
  { name: 'Hack Squat', category: 'dynamic' },
  { name: 'Bulgarian Split Squat', category: 'dynamic' },
  { name: 'Dumbbell Lunge', category: 'dynamic' },
  { name: 'Walking Lunge', category: 'dynamic' },
  { name: 'Leg Press', category: 'dynamic' },
  { name: 'Calf Raise', category: 'dynamic' },

  // Weightlifting — Hinges & Deadlifts
  { name: 'Deadlift', category: 'dynamic' },
  { name: 'Conventional Deadlift', category: 'dynamic' },
  { name: 'Sumo Deadlift', category: 'dynamic' },
  { name: 'Romanian Deadlift (RDL)', category: 'dynamic' },
  { name: 'Trap Bar Deadlift', category: 'dynamic' },
  { name: 'Barbell Hip Thrust', category: 'dynamic' },
  { name: 'Good Morning', category: 'dynamic' },
  { name: 'Kettlebell Swing', category: 'dynamic' },

  // Weightlifting — Horizontal & Vertical Press
  { name: 'Bench Press', category: 'dynamic' },
  { name: 'Incline Bench Press', category: 'dynamic' },
  { name: 'Dumbbell Bench Press', category: 'dynamic' },
  { name: 'Incline Dumbbell Press', category: 'dynamic' },
  { name: 'Overhead Press', category: 'dynamic' },
  { name: 'Dumbbell Shoulder Press', category: 'dynamic' },
  { name: 'Arnold Press', category: 'dynamic' },

  // Weightlifting — Rows, Pulldowns & Accessories
  { name: 'Barbell Row', category: 'dynamic' },
  { name: 'Pendlay Row', category: 'dynamic' },
  { name: 'Dumbbell Row', category: 'dynamic' },
  { name: 'Seated Cable Row', category: 'dynamic' },
  { name: 'T-Bar Row', category: 'dynamic' },
  { name: 'Lat Pulldown', category: 'dynamic' },
  { name: 'Face Pull', category: 'dynamic' },
  { name: 'Barbell Bicep Curl', category: 'dynamic' },
  { name: 'Dumbbell Curl', category: 'dynamic' },
  { name: 'Hammer Curl', category: 'dynamic' },
  { name: 'Preacher Curl', category: 'dynamic' },
  { name: 'Tricep Pushdown', category: 'dynamic' },
  { name: 'Overhead Tricep Extension', category: 'dynamic' },
  { name: 'Skull Crusher', category: 'dynamic' },
  { name: 'Lateral Raise', category: 'dynamic' },
  { name: 'Dumbbell Fly', category: 'dynamic' },
  { name: 'Barbell Shrug', category: 'dynamic' },

  // Olympic & Explosive Lifts
  { name: 'Power Clean', category: 'dynamic' },
  { name: 'Hang Clean', category: 'dynamic' },
  { name: 'Clean & Jerk', category: 'dynamic' },
  { name: 'Snatch', category: 'dynamic' },
  { name: 'Hang Snatch', category: 'dynamic' },
  { name: 'Thruster', category: 'dynamic' },

  // Bodyweight Legs
  { name: 'Bodyweight Squat', category: 'dynamic' },
  { name: 'Pistol Squat', category: 'dynamic' },
  { name: 'Shrimp Squat', category: 'dynamic' },
  { name: 'Cossack Squat', category: 'dynamic' },
  { name: 'Jump Squat', category: 'dynamic' },
  { name: 'Nordic Curl', category: 'dynamic' },

  // Core
  { name: 'Hanging Leg Raise', category: 'dynamic' },
  { name: 'Toes to Bar', category: 'dynamic' },
  { name: 'Hanging Windshield Wiper', category: 'dynamic' },
  { name: 'Dragon Flag', category: 'dynamic' },
  { name: 'Hollow Body Hold', category: 'hold' },
  { name: 'Plank', category: 'hold' },
  { name: 'Weighted Plank', category: 'hold' },
  { name: 'Wall Sit', category: 'hold' },
  { name: 'L-Sit', category: 'hold' },
  { name: 'V-Sit', category: 'hold' },
  { name: 'Tuck Planche', category: 'hold' },
  { name: 'Adv Tuck Planche', category: 'hold' },
  { name: 'Straddle Planche', category: 'hold' },
  { name: 'Full Planche', category: 'hold' },
  { name: 'Front Lever', category: 'hold' },
  { name: 'Back Lever', category: 'hold' },
  { name: 'Tuck Front Lever', category: 'hold' },
  { name: 'Adv Tuck Front Lever', category: 'hold' },
  { name: 'Straddle Front Lever', category: 'hold' },

  // Handstand & static holds
  { name: 'Handstand', category: 'hold' },
  { name: 'Wall Handstand Hold', category: 'hold' },
  { name: 'Handstand Press (Pike to HS)', category: 'dynamic' },
  { name: 'One-Arm Handstand', category: 'hold' },
  { name: 'Human Flag', category: 'hold' },
  { name: 'Elbow Lever', category: 'hold' },
  { name: 'Dead Hang', category: 'hold' },
  { name: "Farmer's Hold", category: 'hold' },

  // Other
  { name: 'Other / Custom', category: 'dynamic' },
];

// ── Check if an exercise is a static isometric hold ──────────

export function isStaticHoldExercise(exerciseName = '', category = '') {
  if (category === 'hold') return true;
  if (!exerciseName || typeof exerciseName !== 'string') return false;
  const normalized = exerciseName.trim().toLowerCase();

  const found = FORM_EXERCISES.find((e) => e.name.toLowerCase() === normalized);
  if (found) return found.category === 'hold';

  // Specific dynamic movements that contain static words (e.g. "hang clean", "push-up", "raise")
  const dynamicDisqualifiers = [
    'push-up',
    'pushup',
    'push up',
    'press',
    'dip',
    'pull-up',
    'pullup',
    'pull up',
    'chin-up',
    'chinup',
    'chin up',
    'muscle-up',
    'muscleup',
    'muscle up',
    'pulldown',
    'pushdown',
    'raise',
    'curl',
    'squat',
    'row',
    'deadlift',
    'rdl',
    'clean',
    'snatch',
    'jerk',
    'lunge',
    'thrust',
    'extension',
    'fly',
    'shrug',
    'swing',
    'kickback',
    'crusher',
    'thruster',
    'pull',
    'wiper',
    'flag',
  ];
  // Note: "human flag" is a hold, whereas "dragon flag" is dynamic
  if (normalized.includes('human flag')) return true;
  if (dynamicDisqualifiers.some((d) => normalized.includes(d))) {
    return false;
  }

  // Common static isometric hold identifiers
  const staticPatterns = [
    'hold',
    'hang',
    'plank',
    'wall sit',
    'l-sit',
    'lsit',
    'v-sit',
    'vsit',
    'manna',
    'lever',
    'planche',
    'handstand',
    'isometric',
    'static',
  ];

  return staticPatterns.some((p) => normalized.includes(p));
}

// ── Check if a training type includes calisthenics ──────────

export function hasCalisthenics(
  trainingType
) {
  if (
    !trainingType
  ) {
    return true;
  }

  return (
    trainingType ===
      'calisthenics' ||
    trainingType ===
      'weighted_calisthenics' ||
    trainingType ===
      'hybrid'
  );
}

// ── Weighted Scoring Model (100% total) ──────────

export const DEFAULT_CATEGORY_WEIGHTS = {
  mechanics_technique: 0.30,
  rom_completion: 0.20,
  alignment_positioning: 0.20,
  stability_control: 0.15,
  tempo_execution: 0.10,
  set_consistency: 0.05,
};

export const HOLD_CATEGORY_WEIGHTS = {
  mechanics_technique: 0.25,
  rom_completion: 0.10,
  alignment_positioning: 0.25,
  stability_control: 0.25,
  tempo_execution: 0.05,
  set_consistency: 0.10,
};

export const EXPLOSIVE_CATEGORY_WEIGHTS = {
  mechanics_technique: 0.35,
  rom_completion: 0.15,
  alignment_positioning: 0.20,
  stability_control: 0.15,
  tempo_execution: 0.10,
  set_consistency: 0.05,
};

export function getExerciseScoringWeights(exerciseName = '', category = 'dynamic') {
  const isHold = isStaticHoldExercise(exerciseName, category);
  if (isHold) {
    return { ...HOLD_CATEGORY_WEIGHTS };
  }
  const normalized = String(exerciseName || '').toLowerCase();
  if (/\b(clean|snatch|jerk|swing|thruster|muscle[- ]?up|jump)\b/.test(normalized)) {
    return { ...EXPLOSIVE_CATEGORY_WEIGHTS };
  }
  return { ...DEFAULT_CATEGORY_WEIGHTS };
}

// ── Exercise-Specific Biomechanical Standards ──────────

export function getExerciseBiomechanicalProfile(exerciseName = '', category = 'dynamic') {
  const ex = String(exerciseName || '').trim().toLowerCase();
  const isHold = isStaticHoldExercise(exerciseName, category);

  if (isHold) {
    if (ex.includes('handstand')) {
      return {
        family: 'Handstand / Inverted Balance Hold',
        criteria:
          'Wrist/finger balance over base of support, fully locked elbows, elevated/pushed shoulders, stacked ribcage over pelvis (avoiding excessive lower-back banana arch), tight line through legs/toes, and sustained balance without stepping/kicking down.',
        holdRule:
          'Start timer only once balanced/established (after kick-up settle); stop when athlete steps down, drops, collapses elbow/shoulder alignment substantially, or exits frame.',
      };
    }
    if (ex.includes('planche')) {
      return {
        family: 'Planche Hold',
        criteria:
          'Locked straight elbows, strong scapular protraction and depression, appropriate shoulder lean ahead of wrists, posterior pelvic tilt (hollow lumbar without lower-back sag), and clean target progression shape (tuck, straddle, or full).',
        holdRule:
          'Count confirmed duration holding elevated body off support with required elbow lockout and line; stop when feet touch down, elbows collapse, or hip line drops substantially.',
      };
    }
    if (ex.includes('lever')) {
      return {
        family: 'Lever Hold (Front / Back)',
        criteria:
          'Straight-arm elbow lockout, active scapular depression/retraction (front lever) or protraction/depression stability (back lever), horizontal torso/hip line for the intended progression without hip pike or sag.',
        holdRule:
          'Count confirmed time maintaining horizontal progression angle and straight arms; stop when hips drop steeply below tolerance, arms bend significantly, or athlete dismounts.',
      };
    }
    if (ex.includes('l-sit') || ex.includes('v-sit') || ex.includes('lsit') || ex.includes('vsit')) {
      return {
        family: 'L-Sit / V-Sit Compression Hold',
        criteria:
          'Locked elbows, strong shoulder depression (chest lifted away from shoulders), pelvis supported off floor/parallettes, hip compression raising legs to horizontal (L-sit) or higher (V-sit) with straight knees.',
        holdRule:
          'Count confirmed time legs and hips remain elevated at target angle; stop when heels/hips touch down or legs drop far below horizontal.',
      };
    }
    if (ex.includes('wall sit')) {
      return {
        family: 'Wall Sit',
        criteria:
          'Back flat against wall, thighs near parallel to floor (~90° knee flexion), shins vertical, knees tracking over toes (no inward collapse), heels planted, hands off thighs.',
        holdRule:
          'Count confirmed time seated at required depth with back supported and hands off legs; stop when athlete rises early, collapses, or pushes off knees.',
      };
    }
    if (ex.includes('dead hang') || ex.includes('farmer')) {
      return {
        family: ex.includes('farmer') ? "Farmer's Hold" : 'Dead Hang / Passive-Active Hang',
        criteria:
          'Symmetric grip, controlled shoulder capsule engagement (no jerky swinging), braced trunk, feet fully clear of floor (dead hang) or upright braced posture with packed shoulders (farmer hold).',
        holdRule:
          'Count confirmed time fully suspended / holding load in position; stop when feet touch down, hands release, or load is lowered.',
      };
    }
    if (ex.includes('hollow')) {
      return {
        family: 'Hollow Body Hold',
        criteria:
          'Lower lumbar spine pressed flat against floor (no gap/arch), shoulder blades lifted, posterior pelvic tilt, straight legs held at height sustainable without lumbar lift.',
        holdRule:
          'Count confirmed time lower back stays anchored with limbs elevated; stop when heels/shoulders rest down or lumbar arches off floor.',
      };
    }
    return {
      family: 'Plank / Isometric Trunk Hold',
      criteria:
        'Neutral head-to-heel/knee spinal alignment, ribs stacked over pelvis, glutes/abs braced without hip sagging or high piking, stacked shoulders/elbows/wrists with active floor push.',
      holdRule:
        'Start timer once set in alignment; minor natural breathing/tremor micro-adjustments are fine, but stop when knees/hips drop, substantial hip sag/pike collapse occurs, or athlete exits.',
    };
  }

  if (/\b(squat|lunge|leg press)\b/.test(ex)) {
    return {
      family: 'Knee-Dominant Squat / Lunge Pattern',
      criteria:
        'Variation-appropriate stance and torso angle (e.g., upright front/goblet/split squat vs hip-hinged low-bar back squat), controlled descent to target depth for the variation and visible mobility, knees tracking aligned with toes (evaluating inward valgus cave fairly), midfoot/heel stability, neutral lumbar control, and complete return to tall standing lockout.',
      cycleRule:
        '1 confirmed rep = clear descent from standing starting position -> bottom depth reversal -> full ascent back to upright hip/knee extension. Exclude half-reps/unreturned descents and setup adjustments.',
    };
  }
  if (/\b(deadlift|rdl|romanian|good morning|hip thrust|swing)\b/.test(ex)) {
    return {
      family: 'Hip-Hinge / Deadlift Pattern',
      criteria:
        'Variation-specific setup (conventional vs sumo vs RDL vs trap bar vs hip thrust), neutral lumbar and thoracic bracing under load, bar/bell tracking close over midfoot/legs without forward drift, synchronized hip-and-chest rise without early hip shoot-up or hitching, clean upright lockout without excessive lumbar hyperextension, and controlled return.',
      cycleRule:
        '1 confirmed rep = clean initiation from floor/hang/bench -> full lockout/extension endpoint -> controlled return (or start-to-lockout for single/dead-stop reps). Exclude bar-rolling, hitching half-lifts, or setup shakes.',
    };
  }
  if (/\b(bench|dumbbell press|incline.*press|fly)\b/.test(ex)) {
    return {
      family: 'Horizontal Press / Chest Pattern',
      criteria:
        'Packed/retracted scapulae and stable shoulder position on bench, variation-appropriate grip and elbow angle (controlled ~45–60° tuck rather than excessive flare), stacked wrists/forearms over elbows, controlled eccentric without chest bouncing, even press path, and full elbow extension.',
      cycleRule:
        '1 confirmed rep = controlled lowering from lockout/top position -> chest/bottom turnaround -> full controlled press back to top lockout. Exclude unrack/rerack or partial quarter-presses.',
    };
  }
  if (/\b(overhead press|shoulder press|arnold|pike push|handstand push|hspu)\b/.test(ex)) {
    return {
      family: 'Vertical Overhead Press Pattern',
      criteria:
        'Stacked wrists and vertical forearms under load, clear head-through bar/body path, active ribcage/glute brace preventing excessive lower-back arch, strict lower body (unless push-press variation), and balanced overhead lockout with shoulders active.',
      cycleRule:
        '1 confirmed rep = start position -> full overhead lockout -> controlled return (or inverted descent -> bottom contact/depth -> full elbow lockout for HSPU/pike). Exclude partial pushes.',
    };
  }
  if (/\b(push-?up|dip)\b/.test(ex)) {
    return {
      family: 'Bodyweight Push-Up / Dip Pattern',
      criteria:
        'Solid plank/hollow trunk alignment (push-ups) or stable depressed shoulder/torso angle (dips), variation-specific lean/grip (e.g., pseudo-planche forward lean, diamond narrow grip), controlled descent to proper depth (chest near floor or shoulders below elbows on dips) with controlled elbow path, and full top lockout.',
      cycleRule:
        '1 confirmed rep = clean descent from top support -> full depth turnaround -> full press back to straight-arm lockout. Exclude worming half-dips or quick plank shifts.',
    };
  }
  if (/\b(pull-?up|chin-?up|muscle-?up|pulldown|row|face pull)\b/.test(ex)) {
    return {
      family: 'Pulling / Row / Muscle-Up Pattern',
      criteria:
        'Controlled start (dead-hang/full arm extension where variation calls for it), active scapular depression/retraction initiating the pull without excessive kip/torso heave, clean pulling trajectory to top endpoint (chin/chest to bar, dip lockout on muscle-up, bar/handles to torso on rows), and controlled eccentric lowering.',
      cycleRule:
        '1 confirmed rep = start position -> clear concentric pull reaching top endpoint -> controlled return to extension. Exclude micro scapular shrugs (unless specifically Scapular Pull-ups) or failed/partial pulls.',
    };
  }
  if (/\b(clean|snatch|jerk|thruster)\b/.test(ex)) {
    return {
      family: 'Olympic / Explosive Lift Pattern',
      criteria:
        'Disciplined start/first pull keeping bar close, explosive triple extension timing in second pull, fast pull-under and stable receiving rack/overhead position, and controlled stand-up/finish without unsafe press-outs or loss of balance.',
      cycleRule:
        '1 confirmed rep = lift initiation -> pull/catch -> full standing stabilization at completion.',
    };
  }
  if (/\b(curl|extension|crusher|raise|shrug|calf)\b/.test(ex)) {
    return {
      family: 'Isolation / Accessory Pattern',
      criteria:
        'Stable proximal joint/torso anchor (minimizing hip swing or momentum cheating), targeted joint isolation through full lengthened-to-shortened ROM, and controlled eccentric lowering.',
      cycleRule:
        '1 confirmed rep = full start extension/length -> peak contraction turnaround -> controlled return to start.',
    };
  }
  if (/\b(leg raise|toes to bar|wiper|dragon flag|nordic)\b/.test(ex)) {
    return {
      family: 'Core / Posterior Dynamic Pattern',
      criteria:
        'Controlled spine/pelvis tension without reckless swing momentum, target range attainment (e.g. toes/legs raised cleanly, body rigid on dragon flag/nordic), and controlled lowering.',
      cycleRule:
        '1 confirmed rep = clean start position -> target peak/extension turnaround -> controlled return.',
    };
  }
  return {
    family: 'Exercise-Specific Movement Analysis',
    criteria:
      'Identify the exact exercise and variation shown, then evaluate setup, posture, joint alignment, full variation-appropriate ROM, stability/control, tempo, and consistency across all visible repetitions.',
    cycleRule:
      '1 confirmed rep = clear initiation from start position -> movement turnaround -> return/completion at the required endpoint. Never count adjustments, shaking, partial failures, or bystanders.',
  };
}

// ── Kinematic motion & cycle analysis for auxiliary telemetry ──────────

function smoothSeries(arr) {
  const n = arr.length;
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const prev = arr[Math.max(0, i - 1)];
    const curr = arr[i];
    const next = arr[Math.min(n - 1, i + 1)];
    out[i] = (prev + curr * 2 + next) / 4;
  }
  return out;
}

export function computeKinematicMetrics(
  samples,
  category,
  windowDuration
) {
  if (!Array.isArray(samples) || samples.length < 2) {
    return {
      detectedReps: null,
      repConfidence: 'low',
      partialCycles: 0,
      detectedHoldSeconds: null,
      attemptSeconds: null,
      holdConfidence: 'low',
      holdIntervals: [],
      repTimelines: [],
      summary: '',
    };
  }

  const n = samples.length;
  const rawY = samples.map((s) => Number(s.verticalCentroid ?? 0.5));
  const rawEnergy = samples.map((s) => {
    const ce = s.centerEnergy;
    const me = Number(s.motionEnergy ?? 0);
    const be = s.borderEnergy;
    if (Number.isFinite(ce)) {
      // Suppress edge/bystander spikes when center of frame is mostly stationary
      if (Number.isFinite(be) && be > ce * 2.0 && ce < 0.015) {
        return ce * 0.5;
      }
      return ce;
    }
    return me;
  });

  const smoothedY = smoothSeries(rawY);
  const smoothedEnergy = smoothSeries(rawEnergy);

  const avgY = smoothedY.reduce((a, b) => a + b, 0) / n;
  const minY = Math.min(...smoothedY);
  const maxY = Math.max(...smoothedY);
  const rangeY = maxY - minY;
  const varianceY = smoothedY.reduce((acc, val) => acc + Math.pow(val - avgY, 2), 0) / n;
  const stdY = Math.sqrt(varianceY);
  const avgEnergy = smoothedEnergy.reduce((a, b) => a + b, 0) / n;
  const safeWindow = Math.max(0.1, Number(windowDuration) || (samples[n - 1].timestamp - samples[0].timestamp) || 0.1);

  if (category === 'hold') {
    // Static hold: distinguish total window, active attempt, and confirmed low-motion intervals.
    // Never default hold duration to elapsed video duration.
    const stabilityCeiling = Math.min(0.055, Math.max(0.014, avgEnergy * 1.15));
    const intervals = [];
    let currentStartIdx = null;
    let glitchRun = 0;

    for (let i = 0; i < n; i++) {
      const e = smoothedEnergy[i];
      // Check dark occlusion / frame dropout if luminanceMean exists
      const darkOccluded = Number.isFinite(samples[i].luminanceMean) && samples[i].luminanceMean < 0.03;
      const isStable = !darkOccluded && e <= stabilityCeiling;

      if (isStable) {
        if (currentStartIdx === null) {
          currentStartIdx = i;
        }
        glitchRun = 0;
      } else {
        // Allow isolated 1-sample wobble (slight balance adjustment), terminate on sustained motion
        if (currentStartIdx !== null) {
          glitchRun += 1;
          const isSevereBreak = e > stabilityCeiling * 2.2 || darkOccluded;
          if (glitchRun >= 2 || isSevereBreak) {
            const endIdx = Math.max(currentStartIdx, i - glitchRun);
            const dur = samples[endIdx].timestamp - samples[currentStartIdx].timestamp;
            if (dur >= 0.4) {
              intervals.push({
                start: Number(samples[currentStartIdx].timestamp.toFixed(2)),
                end: Number(samples[endIdx].timestamp.toFixed(2)),
                duration: Number(dur.toFixed(2)),
              });
            }
            currentStartIdx = null;
            glitchRun = 0;
          }
        }
      }
    }

    if (currentStartIdx !== null) {
      const endIdx = Math.max(currentStartIdx, n - 1 - glitchRun);
      const dur = samples[endIdx].timestamp - samples[currentStartIdx].timestamp;
      if (dur >= 0.4) {
        intervals.push({
          start: Number(samples[currentStartIdx].timestamp.toFixed(2)),
          end: Number(samples[endIdx].timestamp.toFixed(2)),
          duration: Number(dur.toFixed(2)),
        });
      }
    }

    const bestInterval = intervals.reduce(
      (best, cur) => (cur.duration > best.duration ? cur : best),
      { start: samples[0].timestamp, end: samples[0].timestamp, duration: 0 }
    );

    // If every frame has high chaotic motion, do NOT fabricate hold time
    const allChaotic = avgEnergy > 0.06 && bestInterval.duration < 0.5;
    const detectedHoldSeconds = allChaotic
      ? 0
      : Number(Math.min(safeWindow, bestInterval.duration).toFixed(1));

    const holdConfidence =
      bestInterval.duration >= 1.5
        ? 'high'
        : bestInterval.duration >= 0.5
          ? 'moderate'
          : 'low';

    return {
      detectedReps: null,
      repConfidence: null,
      partialCycles: 0,
      detectedHoldSeconds,
      attemptSeconds: Number(safeWindow.toFixed(1)),
      holdConfidence,
      holdIntervals: intervals,
      repTimelines: [],
      summary:
        detectedHoldSeconds > 0
          ? `Kinematic stability window: ${bestInterval.start.toFixed(2)}s–${bestInterval.end.toFixed(2)}s (${detectedHoldSeconds.toFixed(1)}s, ${holdConfidence} confidence; verify exact alignment visually).`
          : `No sustained low-motion isometric window confirmed in pixel telemetry (verify hold posture visually).`,
    };
  }

  // Dynamic movement cycle detection (strict phase-pairing + hysteresis amplitude filter)
  const effectiveRange = Math.max(rangeY, stdY * 2.2);
  if (effectiveRange < 0.032 && avgEnergy < 0.012) {
    return {
      detectedReps: 0,
      repConfidence: 'low',
      partialCycles: 0,
      detectedHoldSeconds: null,
      attemptSeconds: null,
      holdConfidence: null,
      holdIntervals: [],
      repTimelines: [],
      summary: 'Minimal vertical movement variance detected; inspect frames carefully to confirm whether any full repetition occurred.',
    };
  }

  const minProminence = Math.max(0.024, effectiveRange * 0.28);
  const extrema = []; // chronological list of alternating peaks ('max') and troughs ('min')

  // Hysteresis turning-point detector starting from index 0 (handles boundary peaks/troughs,
  // flat rest intervals, and mid-rep pauses without spurious jitter extrema).
  let dir = null;
  let initMinVal = smoothedY[0];
  let initMinIdx = 0;
  let initMaxVal = smoothedY[0];
  let initMaxIdx = 0;
  let candVal = smoothedY[0];
  let candIdx = 0;

  for (let i = 1; i < n; i++) {
    const y = smoothedY[i];
    if (dir === null) {
      if (y < initMinVal) {
        initMinVal = y;
        initMinIdx = i;
      }
      if (y > initMaxVal) {
        initMaxVal = y;
        initMaxIdx = i;
      }
      if (y - initMinVal >= minProminence) {
        extrema.push({
          index: initMinIdx,
          timestamp: samples[initMinIdx].timestamp,
          value: initMinVal,
          type: 'min',
        });
        dir = 'up';
        candVal = y;
        candIdx = i;
      } else if (initMaxVal - y >= minProminence) {
        extrema.push({
          index: initMaxIdx,
          timestamp: samples[initMaxIdx].timestamp,
          value: initMaxVal,
          type: 'max',
        });
        dir = 'down';
        candVal = y;
        candIdx = i;
      }
    } else if (dir === 'up') {
      if (y > candVal + 1e-4) {
        candVal = y;
        candIdx = i;
      } else if (candVal - y >= minProminence) {
        const dt = samples[candIdx].timestamp - extrema[extrema.length - 1].timestamp;
        if (dt >= 0.2) {
          extrema.push({
            index: candIdx,
            timestamp: samples[candIdx].timestamp,
            value: candVal,
            type: 'max',
          });
          dir = 'down';
          candVal = y;
          candIdx = i;
        }
      }
    } else if (dir === 'down') {
      if (y < candVal - 1e-4) {
        candVal = y;
        candIdx = i;
      } else if (y - candVal >= minProminence) {
        const dt = samples[candIdx].timestamp - extrema[extrema.length - 1].timestamp;
        if (dt >= 0.2) {
          extrema.push({
            index: candIdx,
            timestamp: samples[candIdx].timestamp,
            value: candVal,
            type: 'min',
          });
          dir = 'up';
          candVal = y;
          candIdx = i;
        }
      }
    }
  }

  // Close trailing return/turnaround at the end of the sequence if significant
  if (dir !== null && extrema.length > 0) {
    const last = extrema[extrema.length - 1];
    const finalType = dir === 'up' ? 'max' : 'min';
    const dt = samples[candIdx].timestamp - last.timestamp;
    const excursion = Math.abs(candVal - last.value);
    if (finalType !== last.type && excursion >= minProminence && dt >= 0.2) {
      extrema.push({
        index: candIdx,
        timestamp: samples[candIdx].timestamp,
        value: candVal,
        type: finalType,
      });
    }
  }

  // A full movement cycle requires at least 3 alternating extrema (start baseline -> turnaround -> return baseline),
  // meaning step 2 indices per complete cycle: E0 -> E1 -> E2, E2 -> E3 -> E4, etc.
  const confirmedTimelines = [];
  let partialCycles = 0;

  if (extrema.length >= 3) {
    // Dominant inflection polarity is whichever moves farthest from starting extremum
    const startPolarity = extrema[0].type;
    let idx = 0;
    while (idx + 2 < extrema.length) {
      const eStart = extrema[idx];
      const eInflect = extrema[idx + 1];
      const eEnd = extrema[idx + 2];

      if (eStart.type !== startPolarity) {
        idx += 1;
        continue;
      }

      const leg1 = Math.abs(eInflect.value - eStart.value);
      const leg2 = Math.abs(eEnd.value - eInflect.value);
      const cycleDur = eEnd.timestamp - eStart.timestamp;
      // Return leg must recover at least 55% of the excursion so partial unreturned half-reps don't count
      const ratio = leg1 > 0 ? leg2 / leg1 : 0;

      if (cycleDur >= 0.45 && leg1 >= minProminence && ratio >= 0.55) {
        confirmedTimelines.push({
          rep: confirmedTimelines.length + 1,
          startTimestamp: Number(eStart.timestamp.toFixed(2)),
          inflectionTimestamp: Number(eInflect.timestamp.toFixed(2)),
          completionTimestamp: Number(eEnd.timestamp.toFixed(2)),
          confidence: ratio >= 0.75 && leg1 >= minProminence * 1.25 ? 'high' : 'moderate',
        });
        idx += 2;
      } else {
        partialCycles += 1;
        idx += 1;
      }
    }
    if (extrema.length - idx === 2) {
      partialCycles += 1;
    }
  } else if (extrema.length === 2) {
    partialCycles = 1;
  }

  const maxPhysicalReps = Math.max(0, Math.floor(safeWindow / 0.45));
  const detectedReps = Math.min(confirmedTimelines.length, maxPhysicalReps);
  const repConfidence =
    detectedReps > 0 && effectiveRange >= 0.055 && confirmedTimelines.every((r) => r.confidence === 'high')
      ? 'high'
      : detectedReps > 0
        ? 'moderate'
        : 'low';

  const summary =
    detectedReps > 0
      ? `Kinematic phase signal suggests ~${detectedReps} full turnaround-and-return cycle(s)${partialCycles > 0 ? ` and ${partialCycles} partial/unreturned excursion(s)` : ''} (${repConfidence} signal clarity — verify visually across frames).`
      : `No full bidirectional rep cycles confirmed in pixel telemetry${partialCycles > 0 ? ` (${partialCycles} incomplete excursion detected)` : ''}; count ONLY confirmed completed repetitions visible in frames.`;

  return {
    detectedReps,
    repConfidence,
    partialCycles,
    detectedHoldSeconds: null,
    attemptSeconds: null,
    holdConfidence: null,
    holdIntervals: [],
    repTimelines: confirmedTimelines.slice(0, detectedReps),
    summary,
  };
}

// ── Frame-skipping algorithm: prioritize key movement phases ──────────

export function prioritizeKeyframeIndices(
  samples,
  category = 'dynamic',
  windowDuration = 10,
  targetCount = 16
) {
  if (!Array.isArray(samples) || samples.length <= targetCount) {
    return (samples || []).map((s, idx) => ({
      sampleIndex: idx,
      keyframeNumber: idx + 1,
      timestamp: s.timestamp,
      phase:
        s.phase ||
        (idx === 0
          ? 'Window Start / Setup'
          : idx === samples.length - 1
            ? 'Window End'
            : 'Movement Sequence'),
      priority: 100,
    }));
  }

  const n = samples.length;
  const rawY = samples.map((s) => Number(s.verticalCentroid ?? 0.5));
  const rawEnergy = samples.map((s) => Number(s.centerEnergy ?? s.motionEnergy ?? 0));
  const smoothedY = smoothSeries(rawY);
  const smoothedEnergy = smoothSeries(rawEnergy);

  const avgY = smoothedY.reduce((a, b) => a + b, 0) / n;
  const varianceY = smoothedY.reduce((acc, val) => acc + Math.pow(val - avgY, 2), 0) / n;
  const stdY = Math.sqrt(varianceY);
  const avgEnergy = smoothedEnergy.reduce((a, b) => a + b, 0) / n;

  const keyframeMap = new Map(); // index -> { priority, phase }

  // 1. Always preserve start and end boundaries
  keyframeMap.set(0, { priority: 98, phase: 'Window Start / Initial Setup' });
  keyframeMap.set(n - 1, { priority: 98, phase: 'Window End / Final State' });

  if (category === 'hold') {
    const stabilityCeiling = Math.min(0.055, Math.max(0.015, avgEnergy * 1.15));
    const holdIndices = [];
    for (let i = 0; i < n; i++) {
      if (smoothedEnergy[i] <= stabilityCeiling) {
        holdIndices.push(i);
      }
    }

    if (holdIndices.length >= 2) {
      const entryIdx = holdIndices[0];
      const exitIdx = holdIndices[holdIndices.length - 1];
      if (!keyframeMap.has(entryIdx)) {
        keyframeMap.set(entryIdx, { priority: 96, phase: 'Hold Entry / Stabilization' });
      }
      if (!keyframeMap.has(exitIdx)) {
        keyframeMap.set(exitIdx, { priority: 96, phase: 'Hold Exit / Transition' });
      }
    }

    // Even coverage across the entire hold window to spot sag, drift, or breaks
    const slots = Math.max(4, targetCount - keyframeMap.size);
    for (let s = 1; s <= slots; s++) {
      const idx = Math.round((s / (slots + 1)) * (n - 1));
      if (!keyframeMap.has(idx)) {
        keyframeMap.set(idx, {
          priority: 85,
          phase: `Hold Alignment Check (${samples[idx].timestamp.toFixed(1)}s)`,
        });
      }
    }
  } else {
    // Dynamic: detect peaks/troughs WITHOUT pre-labeling biased rep numbers
    for (let i = 1; i < n - 1; i++) {
      const isLocalMax = smoothedY[i] > smoothedY[i - 1] && smoothedY[i] >= smoothedY[i + 1];
      const isLocalMin = smoothedY[i] < smoothedY[i - 1] && smoothedY[i] <= smoothedY[i + 1];
      const significantDeviation = Math.abs(smoothedY[i] - avgY) > stdY * 0.25 || smoothedEnergy[i] > avgEnergy * 0.45;

      if (isLocalMax && significantDeviation) {
        keyframeMap.set(i, {
          priority: 95,
          phase: 'Movement Excursion Peak',
        });
      } else if (isLocalMin && significantDeviation) {
        keyframeMap.set(i, {
          priority: 95,
          phase: 'Movement Excursion Baseline',
        });
      }
    }

    // Velocity reversals for quick transitions
    for (let i = 2; i < n - 2; i++) {
      if (keyframeMap.has(i)) continue;
      const vPrev = smoothedY[i] - smoothedY[i - 1];
      const vNext = smoothedY[i + 1] - smoothedY[i];
      if (vPrev * vNext < 0 && Math.abs(vPrev - vNext) > stdY * 0.18) {
        keyframeMap.set(i, {
          priority: 88,
          phase: 'Phase Reversal / Transition',
        });
      }
    }

    // Ensure regular temporal coverage so no part of the set (early, mid, or late fatigue) goes uninspected
    const anchorCount = Math.max(4, Math.floor(targetCount * 0.45));
    for (let s = 1; s <= anchorCount; s++) {
      const idx = Math.round((s / (anchorCount + 1)) * (n - 1));
      if (!keyframeMap.has(idx)) {
        keyframeMap.set(idx, {
          priority: 80,
          phase: 'Chronological Set Coverage',
        });
      }
    }
  }

  // Fill remaining slots with highest motion-transition frames across uncovered gaps
  if (keyframeMap.size < targetCount) {
    const candidates = [];
    for (let i = 0; i < n; i++) {
      if (!keyframeMap.has(i)) {
        const score = smoothedEnergy[i] + (Math.abs(smoothedY[i] - avgY) / (stdY || 1)) * 0.1;
        candidates.push({ index: i, score });
      }
    }
    candidates.sort((a, b) => b.score - a.score);
    for (const cand of candidates) {
      if (keyframeMap.size >= targetCount) break;
      keyframeMap.set(cand.index, {
        priority: 60,
        phase: 'Movement Transition',
      });
    }
  }

  // Prune lowest-priority frames down to targetCount while keeping start/end and highest priorities
  if (keyframeMap.size > targetCount) {
    const entries = Array.from(keyframeMap.entries()).sort((a, b) => a[1].priority - b[1].priority);
    for (const [idx, data] of entries) {
      if (keyframeMap.size <= targetCount) break;
      if (data.priority >= 98) continue;
      keyframeMap.delete(idx);
    }
  }

  const finalIndices = Array.from(keyframeMap.keys()).sort((a, b) => a - b);
  return finalIndices.map((sampleIdx, keyframeNum) => ({
    sampleIndex: sampleIdx,
    keyframeNumber: keyframeNum + 1,
    timestamp: samples[sampleIdx].timestamp,
    phase: keyframeMap.get(sampleIdx).phase,
    priority: keyframeMap.get(sampleIdx).priority,
  }));
}

// ── Build the expert AI prompt for form analysis ───────────

export function buildFormAnalysisPrompt(
  exercise,
  category,
  user,
  trimStart,
  trimEnd,
  kinematicInfo = null
) {
  const firstName =
    user?.first_name ||
    user?.full_name?.split(' ')[0] ||
    'Athlete';
  const trainingType = user?.training_type || 'calisthenics';
  const injuries = user?.injuries || '';
  const typeLabel =
    {
      calisthenics: 'calisthenics',
      weighted_calisthenics: 'weighted calisthenics',
      weights: 'weight training',
      hybrid: 'hybrid (calisthenics + weights)',
    }[trainingType] || 'calisthenics';

  const isHold = isStaticHoldExercise(exercise, category);
  const weights = getExerciseScoringWeights(exercise, category);
  const bio = getExerciseBiomechanicalProfile(exercise, category);

  const trimInfo =
    trimStart != null && trimEnd != null
      ? `Analyzed window: ${trimStart.toFixed(2)}s to ${trimEnd.toFixed(2)}s (duration: ${(trimEnd - trimStart).toFixed(2)}s).`
      : 'Analyzed window: full video sequence.';

  const weightSummary = Object.entries(weights)
    .filter(([, w]) => w > 0)
    .map(([k, w]) => {
      const label = {
        mechanics_technique: 'Movement mechanics & exercise-specific technique',
        rom_completion: 'Range of motion & completion',
        alignment_positioning: 'Body positioning & joint alignment',
        stability_control: 'Stability & control',
        tempo_execution: 'Tempo & execution quality',
        set_consistency: 'Consistency throughout set/hold',
      }[k];
      return `- ${label} (${k}): ${Math.round(w * 100)}%`;
    })
    .join('\n');

  return `
You are WASHEK's expert exercise biomechanics and movement-analysis engine.
Analyze ONLY what is genuinely visible in the supplied chronological still frames.

ATHLETE CONTEXT (evaluate observable technique ONLY — never bias score by appearance, body size, muscularity, gender, weight load, equipment aesthetics, or beginner/advanced status):
- Name: ${firstName} (training context: ${typeLabel})
${injuries ? `- Reported injury/limitation notes: ${injuries}` : ''}

TARGET EXERCISE & VARIATION CHECK:
- User-selected exercise: ${exercise}
- Expected category: ${isHold ? 'Static isometric hold' : 'Dynamic rep-based movement'}
- Biomechanical family: ${bio.family}
- Specific standards to apply: ${bio.criteria}
- Variation rule: Identify the actual exercise variation visible and apply THAT variation's standards (never impose requirements from one variation onto another).

${trimInfo}
${kinematicInfo ? `\nAUXILIARY PIXEL-MOTION TELEMETRY (use strictly as a cross-check, NEVER override what your eyes observe in the frames):\n${kinematicInfo}` : ''}

============================================================
1. VISIBILITY, ASSESSABILITY & UNCERTAINTY
============================================================
Evaluate camera angle, framing, lighting, and obstruction:
- Set "assessability" to "full", "partial", or "insufficient".
- Set "camera_angle_ok": true when key joints/body line are reasonably evaluable, or false when angle/occlusion/cutoff blocks key mechanics.
- CRITICAL HONESTY RULE: Do NOT penalize aspects that cannot be evaluated from the available angle/quality, and do NOT invent errors, reps, or hold seconds when footage is insufficient. Acknowledge any limitations in "camera_angle_note" and "uncertainty_note".

============================================================
2. REPETITION COUNTING vs TIMED HOLD MEASUREMENT
============================================================
${isHold ? `STATIC ISOMETRIC HOLD RULES (THIS IS A HOLD — DO NOT COUNT REPS):
- Set "rep_count": null and "rep_breakdown": [].
- Distinguish THREE durations within the analyzed window:
  1) window_duration_s: total analyzed window duration
  2) attempt_duration_s: total time the athlete spent attempting/entering/holding
  3) confirmed_hold_seconds (and hold_time_seconds): ONLY confirmed time actively maintaining the required exercise position.
- Start timing when the required position is established. Stop counting when the athlete exits the position, breaks down substantially beyond exercise tolerance, stops, footage ends, or position becomes unassessable.
- Minor natural breathing/micro-wobbles do NOT terminate a hold, but dropping hips/knees/feet or major alignment collapse DOES.
- NEVER substitute total video duration for confirmed hold time. If no confirmed valid hold is visible, set confirmed_hold_seconds and hold_time_seconds to 0 and explain why.` : `DYNAMIC REPETITION COUNTING RULES (STRICT CYCLE DETECTION):
- Set "hold_time_seconds": null and "confirmed_hold_seconds": null.
- Movement cycle requirement for this exercise: ${bio.cycleRule}
- Count a repetition ONLY AFTER confirming the full required cycle: starting position -> initiation -> movement turnaround -> return/completion endpoint.
- DO NOT count:
  * Partial/incomplete reps that reverse early or fail to complete the cycle
  * Double-counting one repetition
  * Setup adjustments, bracing shifts, shaking, trembling, or involuntary motion
  * Movements from another person in the background or non-exercise walking/setup
- Record each candidate cycle in "rep_breakdown" with:
  * "rep": number
  * "start_time_s": number
  * "inflection_time_s": number
  * "completion_time_s": number
  * "completed": boolean (true ONLY if full cycle completed)
  * "is_partial": boolean (true if cut short / incomplete ROM cycle)
  * "confidence": "high" | "moderate" | "low"
- Confidence gate:
  * "high" + completed=true + !is_partial -> COUNT
  * "moderate" + completed=true + !is_partial -> COUNT carefully
  * "low" -> DO NOT COUNT as a confirmed rep
- Set "rep_count" strictly to the confirmed completed repetition count (0 if none completed — never invent a rep).`}

============================================================
3. WEIGHTED 1–100 SCORING MODEL (NO ARTIFICIAL FLOORS OR CEILINGS)
============================================================
Score each assessable category from 1 to 100 (or null if unassessable due to angle/occlusion):
${weightSummary}

CALIBRATION SCALE (use the ENTIRE 1–100 range objectively):
- 95–100: Exceptional technique. Extremely consistent execution with virtually no meaningful technical errors (100 is earned when execution is clean with no meaningful errors; "issues": []).
- 90–94: Excellent technique. Very strong execution with only minor imperfections.
- 80–89: Good technique. Correct overall execution with noticeable minor imperfections.
- 70–79: Above-average technique. Generally correct execution with several imperfections.
- 60–69: Average technique. Recognizable and mostly functional, but meaningful technical issues are present.
- 50–59: Below-average technique. Multiple noticeable errors compromising execution.
- 40–49: Poor technique. Significant technical problems throughout the movement.
- 25–39: Very poor technique. Major execution errors, poor control, or large mechanical deviations.
- 10–24: Extremely poor technique. Severe technical deficiencies.
- 1–9: Critically poor execution. Almost no adherence to required movement mechanics.

SCORING DISCIPLINE:
1. Evaluate ALL frames chronologically — notice early-vs-late rep fatigue breakdown OR improvement across the set. Never judge solely from one best or one worst frame.
2. Never cap scores artificially (e.g. at 85/90), never inflate bad form to be nice, and never cluster scores toward the middle.
3. Apply penalties proportionally to severity and frequency across reps/hold, and NEVER deduct twice for the exact same underlying mistake across different categories.
4. Ensure written "issues", "overall_assessment", and "category_scores" logically agree with "score".

============================================================
4. ISSUES, PRIORITY FOCUS & FEEDBACK CONSISTENCY
============================================================
- Only list "issues" that are genuinely visible and supported by the frames (return "issues": [] if no meaningful flaws exist).
- Distinguish severity accurately: "minor" | "moderate" | "major" | "critical".
- In "overall_assessment" (3–5 sentences), directly match the numerical score, note temporal progression across early vs late reps/hold if visible, and give concrete exercise-specific cues.

INTERNAL CHECKLIST BEFORE RESPONDING:
Verify exercise identity, variation mechanics, early-to-late consistency, non-duplication of penalties, confirmed completed reps (excluding partials/duplicates/non-exercise motion), confirmed valid hold time (excluding video-length substitution), score-to-feedback match, and honest uncertainty handling.

RETURN VALID RAW JSON ONLY matching this exact schema (no markdown fences):
{
  "identified_exercise": "${exercise}",
  "exercise_variation": "string",
  "is_static_hold": ${isHold ? 'true' : 'false'},
  "assessability": "full",
  "camera_angle_ok": true,
  "camera_angle_note": "string",
  "uncertainty_note": "",
  "category_scores": {
    "mechanics_technique": 88,
    "rom_completion": 86,
    "alignment_positioning": 90,
    "stability_control": 85,
    "tempo_execution": 88,
    "set_consistency": 87
  },
  "score": 88,
  "rep_count": ${isHold ? 'null' : '0'},
  "rep_confidence": "${isHold ? 'low' : 'high'}",
  "rep_breakdown": [],
  "hold_time_seconds": ${isHold ? '0' : 'null'},
  "confirmed_hold_seconds": ${isHold ? '0' : 'null'},
  "attempt_duration_s": ${isHold ? '0' : 'null'},
  "hold_start_s": null,
  "hold_end_s": null,
  "hold_confidence": "${isHold ? 'high' : 'low'}",
  "active_range_start": null,
  "active_range_end": null,
  "overall_assessment": "string",
  "issues": [
    {
      "area": "string",
      "problem": "string",
      "severity": "minor",
      "frequency": "some reps",
      "fix": "string",
      "corrective_exercises": ["string"]
    }
  ],
  "priority_focus": ["string"]
}
`;
}

// ── Deterministic Post-Analysis Calibration, Verification & Anti-Inflation ──

const BENIGN_COMPLAINT_KEYWORDS = [
  'no issue',
  'no flaw',
  'no major issue',
  'no complaints',
  'none',
  'n/a',
  'na',
  'nothing',
  'perfect',
  'flawless',
  'solid',
  'clean form',
  'textbook',
  'good form',
  'keep it up',
  'maintain current',
];

function cleanIssuesList(rawIssues, assessability, cameraAngleOk) {
  if (!Array.isArray(rawIssues)) return [];
  const filtered = rawIssues.filter((iss) => {
    if (!iss || typeof iss !== 'object') return false;
    const problem = String(iss.problem || '').trim().toLowerCase();
    const area = String(iss.area || '').trim().toLowerCase();
    const fix = String(iss.fix || '').trim().toLowerCase();
    if (!`${area} ${problem} ${fix}`.trim()) return false;
    return !BENIGN_COMPLAINT_KEYWORDS.some(
      (bk) => problem === bk || problem.startsWith(bk) || area === bk
    );
  });

  // Deduplicate overlapping issues so the same root error is never counted twice
  const sevRank = { critical: 4, major: 3, moderate: 2, minor: 1 };
  const deduped = [];

  for (const iss of filtered) {
    let sev = String(iss.severity || 'minor').toLowerCase().trim();
    if (!sevRank[sev]) sev = 'minor';

    // When visibility is blocked/insufficient, prevent unverified escalation into critical
    if (assessability === 'insufficient' || cameraAngleOk === false) {
      const probLower = String(iss.problem || '').toLowerCase();
      if (/\b(not visible|cannot see|obscured|occluded|out of frame|unclear)\b/.test(probLower)) {
        continue; // Do not log unassessable visibility gaps as mechanical errors
      }
    }

    const tokenize = (str) =>
      new Set(
        String(str || '')
          .toLowerCase()
          .split(/[^a-z0-9]+/)
          .filter((w) => w.length >= 3)
          .map((w) => (w.length > 4 && w.endsWith('s') ? w.slice(0, -1) : w))
      );

    const areaTokens = tokenize(iss.area);
    const problemTokens = tokenize(iss.problem);

    const existingIdx = deduped.findIndex((prev) => {
      const prevAreaTokens = tokenize(prev.area);
      const prevProbTokens = tokenize(prev.problem);

      let areaOverlap = 0;
      for (const t of areaTokens) {
        if (prevAreaTokens.has(t)) areaOverlap++;
      }
      const sameArea =
        areaOverlap > 0 ||
        String(prev.area || '').trim().toLowerCase() === String(iss.area || '').trim().toLowerCase();

      if (problemTokens.size === 0 || prevProbTokens.size === 0) return sameArea;
      let probOverlap = 0;
      for (const t of problemTokens) {
        if (prevProbTokens.has(t)) probOverlap++;
      }
      const probRatio = probOverlap / Math.min(problemTokens.size, prevProbTokens.size);
      // Match same root error whether area is phrased slightly differently ("Knees" vs "Knee Alignment")
      // or identical mistake repeated under two labels.
      return (sameArea && probRatio >= 0.45) || probRatio >= 0.65;
    });

    const normalizedIssue = {
      area: String(iss.area || 'Technique').trim(),
      problem: String(iss.problem || '').trim(),
      severity: sev,
      ...(iss.frequency ? { frequency: String(iss.frequency).trim() } : {}),
      fix: String(iss.fix || '').trim(),
      corrective_exercises: Array.isArray(iss.corrective_exercises)
        ? iss.corrective_exercises.map((c) => String(c || '').trim()).filter(Boolean)
        : [],
    };

    if (existingIdx >= 0) {
      if (sevRank[sev] > sevRank[deduped[existingIdx].severity]) {
        deduped[existingIdx] = normalizedIssue;
      }
    } else {
      deduped.push(normalizedIssue);
    }
  }

  return deduped;
}

function computeWeightedCategoryScore(categoryScores, weights) {
  if (!categoryScores || typeof categoryScores !== 'object') return null;
  let weightedSum = 0;
  let activeWeightSum = 0;

  for (const [key, weight] of Object.entries(weights)) {
    if (!weight || weight <= 0) continue;
    const rawVal = categoryScores[key];
    if (rawVal === null || rawVal === undefined || rawVal === '') continue;
    const num = Number(rawVal);
    if (!Number.isFinite(num)) continue;
    const clamped = Math.max(1, Math.min(100, num));
    weightedSum += clamped * weight;
    activeWeightSum += weight;
  }

  if (activeWeightSum <= 0) return null;
  return weightedSum / activeWeightSum;
}

function validateRepetitionCycles(source, rawModelReps, fallbackStart, fallbackEnd, kinematics, assessability) {
  const windowDuration = Math.max(0.1, fallbackEnd - fallbackStart);
  const rawBreakdown = Array.isArray(source.rep_breakdown) ? source.rep_breakdown : [];
  const repConfidenceGlobal = String(source.rep_confidence || '').toLowerCase().trim();

  if (rawBreakdown.length > 0) {
    const validCycles = [];

    for (const item of rawBreakdown) {
      if (!item || typeof item !== 'object') continue;
      if (item.completed === false) continue;
      if (item.is_partial === true) continue;
      if (item.is_adjustment === true || item.is_non_exercise === true || item.is_bystander === true) continue;

      const conf = String(item.confidence || 'high').toLowerCase().trim();
      if (conf === 'low') continue;

      const sTime = Number(item.start_time_s);
      const iTime = Number(item.inflection_time_s);
      const cTime = Number(item.completion_time_s);

      // Bounds check against selected analysis window (allowing small 0.25s boundary tolerance)
      if (Number.isFinite(iTime) && (iTime < fallbackStart - 0.25 || iTime > fallbackEnd + 0.25)) continue;
      if (Number.isFinite(cTime) && (cTime < fallbackStart - 0.25 || cTime > fallbackEnd + 0.25)) continue;

      if (Number.isFinite(sTime) && Number.isFinite(cTime)) {
        const dur = cTime - sTime;
        if (dur < 0.25) continue; // Reject micro-twitches / involuntary shaking
      }

      // Deduplicate duplicate entries covering the same cycle / turnaround
      const isDuplicate = validCycles.some((prev) => {
        if (Number.isFinite(iTime) && Number.isFinite(prev.inflection_time_s)) {
          if (Math.abs(iTime - prev.inflection_time_s) < 0.4) return true;
        }
        if (
          Number.isFinite(sTime) &&
          Number.isFinite(cTime) &&
          Number.isFinite(prev.start_time_s) &&
          Number.isFinite(prev.completion_time_s)
        ) {
          const overlapStart = Math.max(sTime, prev.start_time_s);
          const overlapEnd = Math.min(cTime, prev.completion_time_s);
          const overlap = Math.max(0, overlapEnd - overlapStart);
          const minLen = Math.max(0.1, Math.min(cTime - sTime, prev.completion_time_s - prev.start_time_s));
          if (overlap / minLen > 0.65) return true;
        }
        return false;
      });

      if (!isDuplicate) {
        validCycles.push({
          ...item,
          start_time_s: Number.isFinite(sTime) ? sTime : null,
          inflection_time_s: Number.isFinite(iTime) ? iTime : null,
          completion_time_s: Number.isFinite(cTime) ? cTime : null,
          confidence: conf,
        });
      }
    }

    if (rawModelReps === 0 && !validCycles.some((c) => c.confidence === 'high')) {
      return 0;
    }
    if (assessability === 'insufficient' && validCycles.length === 0) {
      return 0;
    }
    if (rawModelReps !== null && rawModelReps >= 0 && rawModelReps < validCycles.length && repConfidenceGlobal === 'low') {
      return rawModelReps;
    }
    const maxPhys = Math.max(0, Math.floor(windowDuration / 0.4));
    return maxPhys > 0 ? Math.min(validCycles.length, maxPhys) : validCycles.length;
  }

  // No structured rep_breakdown returned
  if (rawModelReps !== null) {
    if (assessability === 'insufficient' && repConfidenceGlobal === 'low') {
      return 0;
    }
    if (repConfidenceGlobal === 'low' && rawModelReps > 0) {
      return kinematics?.repConfidence === 'high' && Number.isFinite(kinematics.detectedReps)
        ? kinematics.detectedReps
        : 0;
    }
    const maxPhys = Math.max(1, Math.floor(windowDuration / 0.4));
    return Math.max(0, Math.min(Math.round(rawModelReps), maxPhys));
  }

  // Fallback to verified high/moderate kinematic telemetry ONLY (never blind "1")
  if (kinematics && kinematics.repConfidence !== 'low' && Number.isFinite(kinematics.detectedReps)) {
    return Math.max(0, kinematics.detectedReps);
  }
  return 0;
}

function validateHoldDuration(source, fallbackStart, fallbackEnd, kinematics, assessability) {
  const windowDuration = Math.max(0.1, fallbackEnd - fallbackStart);
  const rawHold =
    source.confirmed_hold_seconds ??
    source.hold_time_seconds ??
    source.hold_time ??
    source.duration_seconds;
  const holdConfidence = String(source.hold_confidence || '').toLowerCase().trim();
  const holdStart = Number(source.hold_start_s);
  const holdEnd = Number(source.hold_end_s);

  let intervalSpan = null;
  if (Number.isFinite(holdStart) && Number.isFinite(holdEnd) && holdEnd >= holdStart) {
    const clampedStart = Math.max(fallbackStart, Math.min(fallbackEnd, holdStart));
    const clampedEnd = Math.max(clampedStart, Math.min(fallbackEnd, holdEnd));
    intervalSpan = Math.round((clampedEnd - clampedStart) * 10) / 10;
  }

  if (rawHold != null && rawHold !== '' && Number.isFinite(Number(rawHold))) {
    let parsedHold = Math.max(0, Math.min(windowDuration, Math.round(Number(rawHold) * 10) / 10));

    if (intervalSpan !== null && intervalSpan > 0 && parsedHold > intervalSpan + 0.4) {
      parsedHold = intervalSpan;
    }
    if (holdConfidence === 'low' && assessability === 'insufficient') {
      return 0;
    }
    return parsedHold;
  }

  if (intervalSpan !== null && intervalSpan > 0) {
    return intervalSpan;
  }
  if (
    kinematics &&
    kinematics.holdConfidence !== 'low' &&
    Number.isFinite(kinematics.detectedHoldSeconds)
  ) {
    return Math.min(windowDuration, Math.max(0, Math.round(kinematics.detectedHoldSeconds * 10) / 10));
  }
  return 0;
}

export function calibrateFormAnalysisResult(
  value,
  {
    fallbackStart = 0,
    fallbackEnd = 10,
    kinematics = null,
    category = 'dynamic',
    exercise = '',
  } = {}
) {
  const source =
    value && typeof value === 'object'
      ? value.result && typeof value.result === 'object'
        ? value.result
        : value
      : {};

  const identifiedExercise = String(source.identified_exercise || exercise || '').trim();
  const isHold =
    typeof source.is_static_hold === 'boolean'
      ? source.is_static_hold
      : isStaticHoldExercise(identifiedExercise, source.exercise_category || category);

  const rawAssessability = String(source.assessability || '').toLowerCase().trim();
  const cameraAngleOk = source.camera_angle_ok !== false;
  const assessability = ['full', 'partial', 'insufficient'].includes(rawAssessability)
    ? rawAssessability
    : cameraAngleOk
      ? 'full'
      : 'partial';

  const finalIssues = cleanIssuesList(
    Array.isArray(source.issues) ? source.issues : source.flaws,
    assessability,
    cameraAngleOk
  );

  // Compute raw score & 6-category weighted score across the full 1-100 spectrum
  let rawScore =
    source.score ??
    source.form_score ??
    source.overall_score ??
    source.rating ??
    source.technique_score;
  let parsedScore = Number(rawScore);
  if (!Number.isFinite(parsedScore) && typeof rawScore === 'string') {
    const match = rawScore.match(/(\d+(?:\.\d+)?)/);
    if (match) parsedScore = parseFloat(match[1]);
  }
  const modelScore =
    Number.isFinite(parsedScore) && parsedScore >= 1 && parsedScore <= 100
      ? Math.round(parsedScore)
      : null;

  const weights = getExerciseScoringWeights(identifiedExercise, isHold ? 'hold' : category);
  const weightedScore = computeWeightedCategoryScore(source.category_scores, weights);

  let finalScore;
  if (weightedScore !== null && modelScore !== null) {
    finalScore = Math.round(weightedScore * 0.70 + modelScore * 0.30);
  } else if (weightedScore !== null) {
    finalScore = Math.round(weightedScore);
  } else if (modelScore !== null) {
    finalScore = modelScore;
  } else if (finalIssues.length === 0) {
    finalScore = assessability === 'insufficient' ? 75 : 96;
  } else {
    let deduction = 0;
    for (const iss of finalIssues) {
      if (iss.severity === 'critical') deduction += 35;
      else if (iss.severity === 'major') deduction += 18;
      else if (iss.severity === 'moderate') deduction += 9;
      else deduction += 4;
    }
    finalScore = Math.max(1, 100 - deduction);
  }

  // Coherent consistency bounds (NO artificial ceiling below 100 and NO artificial floor above 1):
  // Ensure written severity profile and numeric score never flatly contradict each other.
  const criticalCount = finalIssues.filter((i) => i.severity === 'critical').length;
  const majorCount = finalIssues.filter((i) => i.severity === 'major').length;
  const moderateCount = finalIssues.filter((i) => i.severity === 'moderate').length;

  if (finalIssues.length > 0) {
    if (criticalCount > 0 && finalScore > 59) {
      finalScore = 59;
    } else if (majorCount >= 2 && finalScore > 69) {
      finalScore = 69;
    } else if (majorCount === 1 && finalScore > 84) {
      finalScore = 84;
    } else if (moderateCount >= 1 && majorCount === 0 && criticalCount === 0 && finalScore > 91) {
      finalScore = 91;
    } else if (majorCount === 0 && criticalCount === 0 && moderateCount === 0 && finalScore > 94) {
      // Minor imperfections exist -> 90–94 or 80–89 range per rubric
      finalScore = 94;
    }
  } else if (assessability === 'insufficient' && finalScore > 85) {
    // Cannot certify 95–100 mastery when footage is insufficient to inspect key mechanics
    finalScore = 85;
  }

  finalScore = Math.max(1, Math.min(100, Math.round(finalScore)));

  // Reps vs Holds
  let finalRepCount = null;
  let finalHoldTime = null;

  if (isHold) {
    finalRepCount = 'N/A';
    finalHoldTime = validateHoldDuration(
      source,
      fallbackStart,
      fallbackEnd,
      kinematics,
      assessability
    );
  } else {
    finalHoldTime = 'N/A';
    const rawReps = source.rep_count ?? source.reps ?? source.repetition_count;
    let parsedReps = null;
    if (rawReps !== null && rawReps !== undefined && rawReps !== '' && rawReps !== 'N/A') {
      const n = Number(rawReps);
      if (Number.isFinite(n) && n >= 0) {
        parsedReps = Math.round(n);
      }
    }
    finalRepCount = validateRepetitionCycles(
      source,
      parsedReps,
      fallbackStart,
      fallbackEnd,
      kinematics,
      assessability
    );
  }

  const finalPriorityFocus = Array.isArray(source.priority_focus)
    ? source.priority_focus.map((p) => String(p || '').trim()).filter(Boolean)
    : Array.isArray(source.cues)
      ? source.cues.map((p) => String(p || '').trim()).filter(Boolean)
      : [];

  let finalAssessment = String(
    source.overall_assessment || source.summary || source.critique || ''
  ).trim();

  if (finalScore >= 95 && finalIssues.length === 0) {
    if (!finalPriorityFocus.length) {
      finalPriorityFocus.push('Maintain this controlled execution and alignment as load or volume progresses.');
    }
    if (!finalAssessment) {
      finalAssessment =
        'Exceptional execution across the analyzed window with strong mechanics, full variation-appropriate range of motion, and consistent stability.';
    }
  } else if (!finalAssessment) {
    if (finalScore >= 90) {
      finalAssessment = 'Excellent technique with strong overall mechanics and only minor polish cues.';
    } else if (finalScore >= 80) {
      finalAssessment = 'Good overall technique with mostly solid execution and a few minor errors to refine.';
    } else if (finalScore >= 70) {
      finalAssessment = 'Above-average execution overall with several noticeable imperfections to address.';
    } else if (finalScore >= 60) {
      finalAssessment = 'Average technique: the movement is recognizable and functional, though meaningful technical flaws are present.';
    } else if (finalScore >= 40) {
      finalAssessment = 'Below-average to poor mechanics with multiple significant errors compromising movement quality.';
    } else if (finalScore >= 25) {
      finalAssessment = 'Very poor technique with major mechanical breakdowns and inadequate control.';
    } else {
      finalAssessment = 'Severe technical deficiencies detected across the movement; rebuild mechanics before adding intensity.';
    }
  }

  if (source.uncertainty_note && !finalAssessment.includes(String(source.uncertainty_note).trim())) {
    const unc = String(source.uncertainty_note).trim();
    if (unc && assessability !== 'full') {
      finalAssessment = `${finalAssessment} Note: ${unc}`;
    }
  }

  const safeStart =
    source.active_range_start == null || !Number.isFinite(Number(source.active_range_start))
      ? fallbackStart
      : Math.max(fallbackStart, Math.min(fallbackEnd, Number(source.active_range_start)));
  const safeEnd =
    source.active_range_end == null || !Number.isFinite(Number(source.active_range_end))
      ? fallbackEnd
      : Math.max(safeStart, Math.min(fallbackEnd, Number(source.active_range_end)));

  return {
    camera_angle_ok: cameraAngleOk,
    camera_angle_note: String(source.camera_angle_note || ''),
    exercise_category: isHold ? 'hold' : 'dynamic',
    score: finalScore,
    rep_count: finalRepCount,
    hold_time_seconds: finalHoldTime,
    active_range_start: safeStart,
    active_range_end: safeEnd,
    overall_assessment: finalAssessment,
    issues: finalIssues,
    priority_focus: finalPriorityFocus,
  };
}
