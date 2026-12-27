import { useState, useRef, useEffect } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { queryClientInstance } from '@/lib/query-client';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Input } from '@/components/ui/input';
import { motion, AnimatePresence } from 'framer-motion';
import { ChevronRight, ChevronLeft, Zap, Target, Flame, Trophy, Dumbbell, Scale, Heart, Wind, PersonStanding, Globe, Loader2, Lock, CalendarDays, Clock, ShieldAlert } from 'lucide-react';
import { COUNTRIES, LANGUAGES, getCountryDefaults } from '@/lib/countries';
import { useAppSettings } from '@/lib/AppSettingsContext';
import { useAuth } from '@/lib/AuthContext';
import { supabase } from '@/lib/supabase';
import { supabaseApi, broadcastProfileSync, ensureValidUuid, markUserOnboarded, invalidateCurrentUserCache, clearSignupOnboardingPending } from '@/lib/supabaseApi';
import { parseStrictDob } from '@/lib/ageValidation';
import { cn } from '@/lib/utils';
import TrainingTypeSelect from '@/components/onboarding/TrainingTypeSelect';
import { CALISTHENICS_GOALS, WEIGHT_GOALS, buildWeekPrompt } from '@/lib/trainingTypes';
import {
  build12WeekMicrocycles,
  buildSingleWeekMicrocycle,
  buildScientificBaselineWeekOne,
  calibrateMicrocycleToSessionDuration,
  WEEK_CONFIGS,
} from '@/lib/periodizationEngine';
import { sanitizeMicrocycleExclusions } from '@/lib/programExclusions';
import {
  WEEKDAYS,
  WEEKDAY_SHORT,
  sortWeekdays,
  parseWorkoutDaysFromText,
  parseSessionMinutesFromText,
  analyzeScheduleFatigue,
} from '@/lib/workoutSchedule';
import { useProgramCooldown, recordProgramGenerated, checkProgramGenerationLock } from '@/lib/programCooldown';
import { calcNutritionGoals } from '@/lib/nutritionGoals';
import { setCachedActiveProgram } from '@/lib/cacheStore';
import { queueQuickStartAfterOnboarding } from '@/lib/quickStartTutorial';
import { LEGAL_VERSION } from '@/lib/legalConfig';
import { toast } from 'sonner';

const levels = [
  { value: 'beginner', label: 'Beginner', desc: '0–6 months training', icon: Flame, placeholder: 'Required — e.g. 10 push-ups, bodyweight squats, a few jumping pull-ups...' },
  { value: 'intermediate', label: 'Intermediate', desc: '6–24 months', icon: Zap, placeholder: 'Required — e.g. 8 pull-ups, 15 dips, can hold an L-sit for 5s...' },
  { value: 'advanced', label: 'Advanced', desc: '2–5 years', icon: Target, placeholder: 'Required — e.g. muscle-ups, 30s handstand, working on front lever...' },
  { value: 'elite', label: 'Elite', desc: '5+ years', icon: Trophy, placeholder: 'Required — e.g. straddle planche, full front lever 5s, learning flag...' },
];

const weightLevels = [
  { value: 'beginner', label: 'Beginner', desc: '0–6 months weight training', icon: Flame, placeholder: 'Required — e.g. new to the gym, learning squat/bench/deadlift technique, mostly machines or basic dumbbell work...' },
  { value: 'intermediate', label: 'Intermediate', desc: '6–24 months weight training', icon: Zap, placeholder: 'Required — e.g. comfortable with compound lifts, know basic gym movements, have established working weights...' },
  { value: 'advanced', label: 'Advanced', desc: '2–5 years weight training', icon: Target, placeholder: 'Required — e.g. consistent strength/hypertrophy training, experienced with free weights, structured progression...' },
  { value: 'elite', label: 'Elite', desc: '5+ years weight training', icon: Trophy, placeholder: 'Required — e.g. advanced strength/hypertrophy programming, highly experienced with compounds and specialized techniques...' },
];

const GOAL_ICONS = { Dumbbell, Scale, Trophy, Wind, Target, Heart, PersonStanding, Flame, Zap };

function SearchSelect({ value, onChange, options, placeholder }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const filtered = options.filter(o => o.toLowerCase().includes(search.toLowerCase())).slice(0, 200);

  return (
    <div className="relative">
      <button
        onClick={() => { setOpen(o => !o); setSearch(''); }}
        className="w-full h-12 px-4 rounded-2xl border-2 border-border bg-card text-sm text-left flex items-center justify-between hover:border-muted-foreground/30 transition-all"
      >
        <span data-no-translate="true" className={value ? 'text-foreground' : 'text-muted-foreground'}>
          {value || placeholder}
        </span>
        <span className="text-muted-foreground text-xs">▾</span>
      </button>

      {open && (
        <div className="absolute z-50 top-full mt-1 w-full bg-card border border-border rounded-2xl shadow-2xl overflow-hidden">
          <div className="p-2 border-b border-border">
            <input
              autoFocus
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search..."
              className="w-full h-9 px-3 text-sm bg-muted rounded-xl outline-none placeholder:text-muted-foreground"
            />
          </div>

          <div data-no-translate="true" className="max-h-52 overflow-y-auto">
            {filtered.map(opt => (
              <button
                key={opt}
                onClick={() => {
                  onChange(opt);
                  setOpen(false);
                  setSearch('');
                }}
                className={cn(
                  'w-full px-4 py-2.5 text-sm text-left hover:bg-muted/80 transition-all',
                  opt === value && 'bg-primary/10 text-primary font-semibold'
                )}
              >
                {opt}
              </button>
            ))}

            {filtered.length === 0 && (
              <p className="px-4 py-3 text-xs text-muted-foreground">No results</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function CountrySelect({ value, onChange }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const selected = COUNTRIES.find(c => c.code === value);
  const filtered = COUNTRIES.filter(c =>
    c.name.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="relative">
      <button
        onClick={() => { setOpen(o => !o); setSearch(''); }}
        className="w-full h-12 px-4 rounded-2xl border-2 border-border bg-card text-sm text-left flex items-center justify-between hover:border-muted-foreground/30 transition-all"
      >
        <span data-no-translate="true" className={selected ? 'text-foreground' : 'text-muted-foreground'}>
          {selected?.name || 'Select your country…'}
        </span>
        <span className="text-muted-foreground text-xs">▾</span>
      </button>

      {open && (
        <div className="absolute z-50 top-full mt-1 w-full bg-card border border-border rounded-2xl shadow-2xl overflow-hidden">
          <div className="p-2 border-b border-border">
            <input
              autoFocus
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search country..."
              className="w-full h-9 px-3 text-sm bg-muted rounded-xl outline-none placeholder:text-muted-foreground"
            />
          </div>

          <div data-no-translate="true" className="max-h-52 overflow-y-auto">
            {filtered.map(c => (
              <button
                key={c.code}
                onClick={() => {
                  onChange(c.code);
                  setOpen(false);
                  setSearch('');
                }}
                className={cn(
                  'w-full px-4 py-2.5 text-sm text-left hover:bg-muted/80 transition-all',
                  c.code === value && 'bg-primary/10 text-primary font-semibold'
                )}
              >
                {c.name}
              </button>
            ))}

            {filtered.length === 0 && (
              <p className="px-4 py-3 text-xs text-muted-foreground">No results</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export default function Onboarding() {
  const navigate = useNavigate();
  const { settings, updateSettings } = useAppSettings();
  const { user, setUser, completeSignupOnboarding } = useAuth();
  const { isLocked: isProgramLocked, remainingDays: programRemainingDays } = useProgramCooldown(user);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [loadingPhase, setLoadingPhase] = useState('');
  const generationStartedRef = useRef(false);
  const showProgramLocked =
    isProgramLocked && !loading && !generationStartedRef.current && user?.onboarded !== false;

  const [step, setStep] = useState(0);
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [country, setCountry] = useState(() => settings?.country || '');
  const [language, setLanguage] = useState(() => settings?.language || 'English');
  const [unit, setUnit] = useState(() => settings?.unit || 'imperial');
  const [trainingType, setTrainingType] = useState('');
  const [level, setLevel] = useState('');
  const [goalDescription, setGoalDescription] = useState('');
  const [timeframe, setTimeframe] = useState('');
  const [equipment, setEquipment] = useState('');
  const [requirements, setRequirements] = useState('');
  const [age, setAge] = useState('');
  const [weightLbs, setWeightLbs] = useState('');
  const [heightFt, setHeightFt] = useState('');
  const [heightIn, setHeightIn] = useState('');
  const [fitnessGoals, setFitnessGoals] = useState([]);
  const [currentSkills, setCurrentSkills] = useState('');
  const [gender, setGender] = useState('');
  const [weightGoals, setWeightGoals] = useState([]);
  const [workoutDays, setWorkoutDays] = useState(['Monday', 'Tuesday', 'Thursday', 'Friday']);
  const [hasToggledWorkoutDays, setHasToggledWorkoutDays] = useState(false);
  const [sessionMinutes, setSessionMinutes] = useState(60);
  const [hasSelectedDuration, setHasSelectedDuration] = useState(false);
  const [acceptedParentConsent, setAcceptedParentConsent] = useState(false);
  const [acceptedHealthWaiver, setAcceptedHealthWaiver] = useState(false);

  const handleLanguageChange = (nextLang) => {
    const clean = nextLang || 'English';
    setLanguage(clean);
    updateSettings({ language: clean });
  };

  const handleCountryChange = (code) => {
    setCountry(code);
    const defaults = getCountryDefaults(code);
    setLanguage(defaults.language);
    setUnit(defaults.unit);
    updateSettings({
      country: code,
      language: defaults.language,
      unit: defaults.unit,
    });
  };

  const toggleGoal = (val) => {
    setFitnessGoals(prev =>
      prev.includes(val)
        ? prev.filter(g => g !== val)
        : [...prev, val]
    );
  };

  const toggleWeightGoal = (val) => {
    setWeightGoals(prev =>
      prev.includes(val)
        ? prev.filter(g => g !== val)
        : [...prev, val]
    );
  };

  const toggleWorkoutDay = (day) => {
    setHasToggledWorkoutDays(true);
    setWorkoutDays(prev => {
      const next = prev.includes(day)
        ? prev.filter(d => d !== day)
        : [...prev, day];
      return sortWeekdays(next);
    });
  };

  const hasSkills =
    trainingType === 'calisthenics' ||
    trainingType === 'weighted_calisthenics' ||
    trainingType === 'hybrid';

  const wantsSkills = hasSkills && fitnessGoals.includes('learn_skills');

  const hasWeightGoals =
    trainingType === 'weights' ||
    trainingType === 'hybrid';

  // iOS back swipe: navigate through onboarding steps instead of away
  useEffect(() => {
    if (step === 0) return;

    window.history.pushState({ step }, '');

    const handler = () => setStep(s => Math.max(0, s - 1));

    window.addEventListener('popstate', handler);

    return () => window.removeEventListener('popstate', handler);
  }, [step]);

  // Preload existing user profile data so returning athletes never lose their name or stats
  useEffect(() => {
    supabaseApi.auth.me().then((p) => {
      if (!p) return;
      if (p.first_name) setFirstName(p.first_name);
      if (p.last_name) setLastName(p.last_name);
      if (p.country) setCountry(p.country);
      if (p.language && (!settings?.language || settings.language === 'English')) {
        setLanguage(p.language);
        if (p.language !== 'English') {
          updateSettings({ language: p.language });
        }
      }
      if (p.unit) setUnit(p.unit);
      if (p.training_type) setTrainingType(p.training_type);
      if (p.fitness_level) setLevel(p.fitness_level);
      if (p.primary_goal) setGoalDescription(p.primary_goal);
      if (p.age) {
        setAge(String(p.age));
      } else if (p.dob) {
        const parsedDob = parseStrictDob(p.dob);
        if (parsedDob) setAge(String(parsedDob.age));
      }
      if (p.weight_lbs) {
        const stored = p.unit === 'metric' ? Math.round(p.weight_lbs * 0.453592) : Math.round(p.weight_lbs);
        setWeightLbs(String(stored));
      }
      if (p.height_inches) {
        setHeightFt(String(Math.floor(p.height_inches / 12)));
        setHeightIn(String(p.height_inches % 12));
      } else if (p.height_cm) {
        setHeightFt(String(p.height_cm));
      }
      if (p.gender) setGender(p.gender);
      if (Array.isArray(p.fitness_goals) && p.fitness_goals.length > 0) setFitnessGoals(p.fitness_goals);
      if (Array.isArray(p.weight_goals) && p.weight_goals.length > 0) setWeightGoals(p.weight_goals);
      if (p.current_skills) setCurrentSkills(p.current_skills);
      if (p.available_equipment) setEquipment(p.available_equipment);
      if (p.training_requirements) setRequirements(p.training_requirements);
      if (Array.isArray(p.training_days) && p.training_days.length > 0) {
        setWorkoutDays(sortWeekdays(p.training_days));
      } else if (p.training_requirements) {
        const parsedDays = parseWorkoutDaysFromText(p.training_requirements);
        if (parsedDays.length > 0) setWorkoutDays(parsedDays);
      }
      const preloadedMins =
        Number(p.session_minutes) ||
        parseSessionMinutesFromText(p.training_requirements || '');
      if (Number.isFinite(preloadedMins) && preloadedMins >= 15) {
        setSessionMinutes(preloadedMins);
      }
    }).catch((err) => {
      console.debug('[Onboarding] Profile preload note:', err);
    });
  }, []);

  const handleGenerate = async () => {
    if (loading || generationStartedRef.current) return;

    if (showProgramLocked) {
      toast.error(
        `Workout program generation is locked. You can generate a new program in ${programRemainingDays} day${programRemainingDays === 1 ? '' : 's'}.`
      );
      return;
    }

    const guardAge = Number.parseInt(age, 10);
    if (!Number.isFinite(guardAge) || guardAge < 13 || guardAge > 120) {
      toast.error('You must be at least 13 years old (with a valid age) to generate a program.');
      return;
    }
    if (guardAge < 18 && !acceptedParentConsent) {
      toast.error('Parent or legal guardian permission is required for athletes under 18.');
      return;
    }
    if (!level || !currentSkills.trim()) {
      toast.error('Please select your current level and describe what you can currently do.');
      setStep(3);
      return;
    }
    if (!acceptedHealthWaiver) {
      toast.error('Please acknowledge the Health & Exercise Clearance waiver before continuing.');
      return;
    }

    generationStartedRef.current = true;
    setLoading(true);
    setProgress(8);
    setLoadingPhase('Setting up your profile…');

    updateSettings({
      country,
      language,
      unit,
    });

    try {
      let authUser = null;
      try {
        const { data: authData } = await supabase.auth.getUser();
        if (authData?.user) {
          authUser = authData.user;
        }
      } catch (err) {
        console.debug('[ONBOARDING] getUser note:', err);
      }

      if (!authUser?.id) {
        try {
          const profileUser = await supabaseApi.auth.me();
          if (profileUser) {
            authUser = profileUser;
          }
        } catch (err) {
          console.debug('[ONBOARDING] me note:', err);
        }
      }

      if (!authUser?.id) {
        try {
          const cached = localStorage.getItem('washek_user');
          if (cached) {
            authUser = JSON.parse(cached);
          }
        } catch (err) {
          console.debug('[ONBOARDING] localStorage note:', err);
        }
      }

      const rawUserId = authUser?.id || authUser?.uid || user?.id || user?.uid;
      const validUserId = ensureValidUuid(rawUserId || 'athlete-' + Date.now());
      const resolvedEmail = authUser?.email || user?.email || '';

      const parsedAge = Number.parseInt(age, 10);
      const enteredWeight = Number.parseFloat(weightLbs);
      const parsedCm = Number.parseFloat(heightFt);
      const feet = Number.parseInt(heightFt, 10) || 0;
      const inches = Number.parseInt(heightIn, 10) || 0;
      const heightInches = feet * 12 + inches;

      const weightStoredLbs = Number.isFinite(enteredWeight)
        ? unit === 'metric'
          ? enteredWeight / 0.453592
          : enteredWeight
        : null;

      const weightKgVal = Number.isFinite(enteredWeight)
        ? unit === 'metric'
          ? Math.round(enteredWeight)
          : Math.round(enteredWeight * 0.453592)
        : '';

      const weightLbsVal = Number.isFinite(weightStoredLbs)
        ? Math.round(weightStoredLbs)
        : '';

      const heightCmVal =
        unit === 'metric'
          ? (Number.isFinite(parsedCm) && parsedCm > 0 ? Math.round(parsedCm) : '')
          : (heightInches > 0 ? Math.round(heightInches * 2.54) : '');

      const textMentionedDays = !hasToggledWorkoutDays
        ? parseWorkoutDaysFromText(`${requirements} ${goalDescription}`)
        : [];
      const resolvedWorkoutDays = sortWeekdays(
        textMentionedDays.length > 0
          ? textMentionedDays
          : workoutDays.length > 0
            ? workoutDays
            : ['Monday', 'Tuesday', 'Thursday', 'Friday']
      );
      const textParsedSessionMinutes = parseSessionMinutesFromText(
        `${requirements} ${goalDescription}`
      );
      const effectiveSessionMinutes = hasSelectedDuration
        ? sessionMinutes
        : textParsedSessionMinutes || sessionMinutes || 60;

      let existingProfile = null;
      try {
        const { data: ep } = await supabase
          .from('profiles')
          .select('*')
          .eq('id', validUserId)
          .maybeSingle();
        existingProfile = ep;
      } catch (epErr) {
        console.debug('[Onboarding] Existing profile fetch note:', epErr);
      }

      const resolvedFirstName = firstName.trim() || existingProfile?.first_name || '';

      const profileData = {
        id: validUserId,
        first_name: resolvedFirstName,
        last_name: lastName.trim() || existingProfile?.last_name || '',
        training_type: trainingType,
        fitness_level: level || 'intermediate',
        primary_goal:
          goalDescription.trim() ||
          weightGoals.join(', ') ||
          fitnessGoals.join(', '),
        goal_timeframe: timeframe.trim(),
        available_equipment: equipment.trim(),
        training_requirements: requirements.trim(),
        weight_goals: weightGoals,
        fitness_goals: fitnessGoals,
        current_skills: currentSkills.trim(),
        age: Number.isFinite(parsedAge) ? parsedAge : null,
        gender: gender || null,
        weight_lbs: weightStoredLbs,
        height_inches:
          unit === 'imperial' && heightInches > 0
            ? heightInches
            : null,
        height_cm:
          unit === 'metric' &&
          Number.isFinite(parsedCm) &&
          parsedCm > 0
            ? parsedCm
            : null,
        country,
        language,
        unit,
        onboarded: true,
      };

      setProgress(25);
      setLoadingPhase('Setting up your profile…');

      try {
        await supabase
          .from('profiles')
          .upsert(profileData, { onConflict: 'id' });
        await supabase
          .from('profiles')
          .update({ onboarded: true, updated_at: new Date().toISOString() })
          .eq('id', validUserId);
      } catch (profileError) {
        console.warn('[Onboarding] Profile upsert notice:', profileError);
      }
      // Log age verification & health waiver consent timestamps in Auth user_metadata cleanly (without modifying DB column schema)
      supabase.auth
        .updateUser({
          data: {
            health_waiver_accepted_at: new Date().toISOString(),
            health_waiver_version: LEGAL_VERSION,
            age_verified_at: new Date().toISOString(),
            ...(Number.isFinite(parsedAge) && parsedAge < 18 && acceptedParentConsent
              ? { parental_consent_confirmed_at: new Date().toISOString() }
              : {}),
          },
        })
        .catch(() => {});
      markUserOnboarded(validUserId, resolvedEmail || existingProfile?.email);

      // Sync local storage so user and app immediately recognise onboarded state
      try {
        const rawLocal = localStorage.getItem('washek_user');
        const parsedLocal = rawLocal ? JSON.parse(rawLocal) : {};
        localStorage.setItem(
          'washek_user',
          JSON.stringify({
            ...parsedLocal,
            ...profileData,
            email: resolvedEmail || existingProfile?.email || parsedLocal?.email || '',
            training_days: resolvedWorkoutDays,
            session_minutes: effectiveSessionMinutes,
            id: validUserId,
            onboarded: true,
          })
        );
      } catch (lsErr) {
        console.debug('[Onboarding] LocalStorage update note:', lsErr);
      }

      setProgress(38);
      setLoadingPhase('Building your program…');

      let onboardingBaseline = null;
      let onboardingRecentLogs = [];
      try {
        const [bRes, lRes] = await Promise.allSettled([
          supabaseApi.entities.MovementBaseline.list('-recorded_date', 1),
          supabaseApi.entities.WorkoutLog.list('-date', 10),
        ]);
        if (bRes.status === 'fulfilled' && Array.isArray(bRes.value)) {
          onboardingBaseline = bRes.value[0] || null;
        }
        if (lRes.status === 'fulfilled' && Array.isArray(lRes.value)) {
          onboardingRecentLogs = lRes.value;
        }
      } catch {
        // optional telemetry tables; continue smoothly without blocking onboarding
      }

      const onboardingWorkoutLogSummary =
        Array.isArray(onboardingRecentLogs) && onboardingRecentLogs.length
          ? JSON.stringify(onboardingRecentLogs).slice(0, 12000)
          : '';

      const promptData = {
        firstName: resolvedFirstName || 'Athlete',
        language,
        trainingType,
        gender,
        level: level || 'intermediate',
        age: Number.isFinite(parsedAge) ? parsedAge : age,
        weightLbs: weightLbsVal,
        weightKg: weightKgVal,
        heightFt: unit === 'imperial' ? heightFt : '',
        heightIn: unit === 'imperial' ? heightIn : '',
        heightCm: heightCmVal,
        unit,
        currentSkills: currentSkills.trim(),
        goalDescription: profileData.primary_goal,
        timeframe: timeframe.trim(),
        equipment: equipment.trim(),
        requirements: requirements.trim(),
        fitnessGoals,
        weightGoals,
        workoutDays: resolvedWorkoutDays,
        sessionMinutes: effectiveSessionMinutes,
        movementBaseline: onboardingBaseline,
        recentLogs: onboardingRecentLogs,
        workoutLogSummary: onboardingWorkoutLogSummary,
      };

      const mesocycles = [
        {
          name: 'Foundation & Capacity',
          focus:
            'Build movement mechanics, tendon tolerance, work capacity, and baseline volume.',
          weeks: 4,
          intensity: 'moderate',
          week_start: 1,
          week_end: 4,
        },
        {
          name: 'Intensification & Overload',
          focus:
            'Progress strength, mechanical tension, training quality, and goal-specific capacity.',
          weeks: 4,
          intensity: 'moderate-high',
          week_start: 5,
          week_end: 8,
        },
        {
          name: 'Peak Mastery & PRs',
          focus:
            'Maximal motor unit recruitment, peak performance expression, and benchmark PR testing.',
          weeks: 4,
          intensity: 'high',
          week_start: 9,
          week_end: 12,
        },
      ];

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
        required: ['microcycle'],
      };

      setProgress(50);
      setLoadingPhase('Personalizing workouts…');

      let weekOne = null;
      try {
        const aiPromise = supabaseApi.ai.invoke({
          type: 'microcycle',
          prompt: buildWeekPrompt(
            trainingType,
            promptData,
            1,
            []
          ),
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
        // High-precision calibrated baseline takes over immediately with zero lag
      }

      const userOptions = {
        firstName: resolvedFirstName || 'Athlete',
        language,
        trainingType,
        level: level || 'intermediate',
        fitnessLevel: level || 'intermediate',
        fitnessGoals,
        weightGoals,
        goalDescription: profileData.primary_goal,
        timeframe: timeframe.trim(),
        equipment: equipment.trim(),
        requirements: requirements.trim(),
        currentSkills: currentSkills.trim(),
        gender: gender || null,
        age: Number.isFinite(parsedAge) ? parsedAge : null,
        workoutDays: resolvedWorkoutDays,
        sessionMinutes: effectiveSessionMinutes,
        movementBaseline: onboardingBaseline,
        recentLogs: onboardingRecentLogs,
      };

      // High-precision evidence-based calibrated baseline
      if (!weekOne) {
        weekOne = buildScientificBaselineWeekOne(userOptions);
      } else {
        weekOne = sanitizeMicrocycleExclusions(weekOne, userOptions);
        weekOne = calibrateMicrocycleToSessionDuration(weekOne, userOptions);
      }

      setProgress(60);
      setLoadingPhase('Finalizing your schedule…');

      const all12Weeks = [weekOne];

      for (let w = 2; w <= 12; w++) {
        const config = WEEK_CONFIGS.find((c) => c.weekNumber === w) || {
          weekNumber: w,
          mesoIndex: Math.floor((w - 1) / 4),
          phase: Math.min(3, Math.floor((w - 1) / 4) + 1),
          weekType: w === 4 || w === 8 || w === 12 ? 'Deload' : 'Progression',
          overload: w === 4 || w === 8 ? 'recovery' : 'volume',
          predicted_focus: `Week ${w} planned progression`,
          target_rir: '1-2 RIR',
          volume_delta: '+10%',
        };

        // Calculate scientific periodized microcycle for week w
        const weekMicrocycle = buildSingleWeekMicrocycle(weekOne, config, userOptions);

        all12Weeks.push(weekMicrocycle);

        // Responsive UI update
        await new Promise((resolve) => setTimeout(resolve, 15));
        setProgress(60 + Math.round(((w - 1) / 11) * 34));
      }

      setProgress(95);
      setLoadingPhase('Finalizing your schedule…');

      // Deactivate any existing active programs for this user
      try {
        const existingActive = await supabaseApi.entities.WorkoutProgram.filter(
          { status: 'active' },
          '-created_at',
          10
        );
        if (Array.isArray(existingActive) && existingActive.length > 0) {
          await Promise.allSettled(
            existingActive
              .filter((p) => p?.id)
              .map((p) => supabaseApi.entities.WorkoutProgram.update(p.id, { status: 'completed' }))
          );
        }
      } catch (deactErr) {
        console.debug('[Onboarding] Prior program deactivation note:', deactErr);
      }

      const nowIso = new Date().toISOString();

      const scheduleFatigue = analyzeScheduleFatigue(resolvedWorkoutDays, effectiveSessionMinutes);
      const overviewNote = scheduleFatigue.isEveryDay
        ? `A tailored 12-week daily (${resolvedWorkoutDays.length}-day) periodized program integrating ${profileData.primary_goal || 'your goals'} with built-in CNS fatigue management, 48h muscle spacing, and active recovery modulation.`
        : scheduleFatigue.isHighFrequency
          ? `A tailored 12-week (${resolvedWorkoutDays.length}-day) periodized program uniting ${profileData.primary_goal || 'your goals'} with structured recovery modulation and progressive overload.`
          : `A comprehensive 12-week periodized program tailored to ${profileData.primary_goal || 'your goals'} across Foundation, Intensification, and Peak phases with active fatigue management.`;

      const programPayload = {
        user_id: validUserId,
        created_by: resolvedEmail || existingProfile?.email || validUserId,
        created_at: nowIso,
        program_name:
          `${resolvedFirstName || 'Athlete'}'s ${
            trainingType === 'weights'
              ? 'Strength'
              : trainingType === 'hybrid'
                ? 'Hybrid'
                : 'Performance'
          } Program`,
        duration_weeks: 12,
        macrocycle: {
          overview: overviewNote,
          training_days: resolvedWorkoutDays,
          athlete_profile: {
            first_name: resolvedFirstName,
            gender: gender || null,
            age: Number.isFinite(parsedAge) ? parsedAge : null,
            unit,
            language,
            fitness_goals: fitnessGoals,
            weight_goals: weightGoals,
            goal_timeframe: timeframe.trim(),
            available_equipment: equipment.trim(),
            training_requirements: requirements.trim(),
            current_skills: currentSkills.trim(),
            workout_days: resolvedWorkoutDays,
            session_minutes: effectiveSessionMinutes,
          },
          phases: mesocycles.map(m => ({
            name: m.name,
            weeks: `${m.week_start}-${m.week_end}`,
            focus: m.focus,
          })),
        },
        mesocycles,
        microcycles: all12Weeks,
        training_type: trainingType,
        fitness_level: level || 'intermediate',
        goal:
          goalDescription.trim() ||
          weightGoals.join(', ') ||
          fitnessGoals.join(', '),
        current_week: 1,
        status: 'active',
      };

      const makeFallbackUuid = () =>
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
              const r = (Math.random() * 16) | 0;
              return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
            });

      let savedProgram = null;
      try {
        savedProgram = await supabaseApi.entities.WorkoutProgram.create({
          id: makeFallbackUuid(),
          ...programPayload,
        });
      } catch (entityErr) {
        console.warn('[ONBOARDING] entity create fallback:', entityErr);
        try {
          const {
            data,
            error: programError,
          } = await supabase
            .from('workout_programs')
            .insert({ id: makeFallbackUuid(), ...programPayload })
            .select()
            .single();

          if (programError) throw programError;
          savedProgram = data;
        } catch (insertErr) {
          console.warn('[ONBOARDING] direct insert fallback:', insertErr);
          savedProgram = {
            id: makeFallbackUuid(),
            created_at: nowIso,
            _pendingRemoteSync: true,
            ...programPayload,
          };
        }
      }

      if (!savedProgram) {
        savedProgram = {
          id: makeFallbackUuid(),
          created_at: nowIso,
          _pendingRemoteSync: true,
          ...programPayload,
        };
      }

      // Calculate individualized macros based on real athlete stats, training discipline, goals, timeframe, and planned schedule
      const personalizedNutrition = calcNutritionGoals(
        {
          ...user,
          ...profileData,
          training_days: resolvedWorkoutDays,
          session_minutes: effectiveSessionMinutes,
          goal_timeframe: timeframe.trim(),
          training_type: trainingType,
          fitness_level: level || 'intermediate',
        },
        {
          userKey: validUserId,
          program: savedProgram,
        }
      );

      // Sync schema-safe profile fields & onboarded=true directly to Postgres
      try {
        const { error: syncErr } = await supabase
          .from('profiles')
          .update({
            training_type: programPayload.training_type,
            fitness_level: programPayload.fitness_level,
            primary_goal: programPayload.goal,
            onboarded: true,
            updated_at: nowIso,
          })
          .eq('id', validUserId);
        if (syncErr) {
          await supabase
            .from('profiles')
            .update({ onboarded: true, updated_at: nowIso })
            .eq('id', validUserId);
        }
      } catch (profSyncErr) {
        console.debug('[Onboarding] Profile sync note:', profSyncErr);
      }
      const athleteEmail = resolvedEmail || existingProfile?.email || '';
      markUserOnboarded(validUserId, athleteEmail);
      queueQuickStartAfterOnboarding({
        id: validUserId,
        email: athleteEmail,
      });
      await Promise.race([
        supabaseApi.auth
          .updateMe({
            ...profileData,
            training_days: resolvedWorkoutDays,
            session_minutes: effectiveSessionMinutes,
            active_program_id: savedProgram.id,
            last_program_generated_at: nowIso,
            calorie_target: personalizedNutrition.calories,
            protein_target: personalizedNutrition.protein,
            carbs_target: personalizedNutrition.carbs,
            fat_target: personalizedNutrition.fat,
            onboarded: true,
          })
          .catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 1500)),
      ]);

      // Sync active program to localStorage for instant hydration on dashboard and profile
      try {
        localStorage.setItem('washek_active_program', JSON.stringify(savedProgram));
        setCachedActiveProgram(savedProgram, validUserId);
        if (athleteEmail) {
          setCachedActiveProgram(savedProgram, athleteEmail);
        }
      } catch (cacheErr) {
        console.debug('[Onboarding] Active program cache note:', cacheErr);
      }

      // Sync updated profile with macros and active program into localStorage & AuthContext
      let nextStoredUser = null;
      try {
        const rawLocal = localStorage.getItem('washek_user');
        const parsedLocal = rawLocal ? JSON.parse(rawLocal) : {};
        nextStoredUser = {
          ...parsedLocal,
          ...profileData,
          email: athleteEmail || parsedLocal?.email || '',
          training_days: resolvedWorkoutDays,
          session_minutes: effectiveSessionMinutes,
          id: validUserId,
          active_program_id: savedProgram.id,
          training_type: programPayload.training_type,
          fitness_level: programPayload.fitness_level,
          primary_goal: programPayload.goal,
          last_program_generated_at: nowIso,
          calorie_target: personalizedNutrition.calories,
          protein_target: personalizedNutrition.protein,
          carbs_target: personalizedNutrition.carbs,
          fat_target: personalizedNutrition.fat,
          onboarded: true,
        };
        localStorage.setItem('washek_user', JSON.stringify(nextStoredUser));
        invalidateCurrentUserCache();
        setUser?.((prev) => ({ ...(prev || {}), ...nextStoredUser }));
      } catch (uSyncErr) {
        console.debug('[Onboarding] User localStorage sync note:', uSyncErr);
      }

      try {
        window.dispatchEvent(
          new CustomEvent('washek-program-updated', { detail: { program: savedProgram } })
        );
        window.dispatchEvent(
          new CustomEvent('washek-profile-updated', { detail: { profile: nextStoredUser || profileData } })
        );
        window.dispatchEvent(new Event('washek_user_changed'));
        broadcastProfileSync('PROGRAM_UPDATED', { programId: savedProgram.id });
      } catch (evErr) {
        console.debug('[Onboarding] Event dispatch note:', evErr);
      }

      recordProgramGenerated(validUserId);
      void Promise.allSettled([
        queryClientInstance.invalidateQueries({ queryKey: ['active_program'] }),
        queryClientInstance.invalidateQueries({ queryKey: ['programs'] }),
        queryClientInstance.invalidateQueries({ queryKey: ['progress-programs'] }),
        queryClientInstance.invalidateQueries({ queryKey: ['logs'] }),
        queryClientInstance.invalidateQueries({ queryKey: ['nutrition'] }),
        queryClientInstance.invalidateQueries({ queryKey: ['workout-program-cooldown'] }),
        queryClientInstance.invalidateQueries({ queryKey: ['user_profile'] }),
        queryClientInstance.invalidateQueries({ queryKey: ['profile'] }),
      ]);

      clearSignupOnboardingPending();
      completeSignupOnboarding?.();
      setProgress(100);
      setLoadingPhase('All 12 weeks ready — opening your app!');

      await new Promise((resolve) => window.setTimeout(resolve, 180));

      navigate('/', { replace: true });
    } catch (error) {
      console.error(
        '[ONBOARDING] 12-WEEK GENERATION FAILED',
        error
      );

      const message =
        error?.message ||
        error?.details ||
        error?.hint ||
        'Failed to generate program. Please try again.';

      toast.error(message);

      setProgress(0);
      setLoadingPhase('');
      setLoading(false);
      generationStartedRef.current = false;
    }
  };

  const parsedStep2Age = Number.parseInt(age, 10);
  const ageProvided = String(age || '').trim().length > 0;
  const ageTooYoung = ageProvided && (!Number.isFinite(parsedStep2Age) || parsedStep2Age < 13);
  const ageOutOfRange = ageProvided && parsedStep2Age > 120;
  const isMinorTeen = Number.isFinite(parsedStep2Age) && parsedStep2Age >= 13 && parsedStep2Age < 18;
  const step2AgeValid =
    Number.isFinite(parsedStep2Age) &&
    parsedStep2Age >= 13 &&
    parsedStep2Age <= 120 &&
    (!isMinorTeen || acceptedParentConsent);

  const hasCurrentLevelDetails = currentSkills.trim().length > 0;

  // Step 3 continue condition
  const step3Valid =
    trainingType === 'weights'
      ? Boolean(level) && hasCurrentLevelDetails && weightGoals.length > 0
      : hasSkills
        ? Boolean(level) &&
          hasCurrentLevelDetails &&
          (!hasWeightGoals ||
            weightGoals.length > 0)
        : Boolean(level) && hasCurrentLevelDetails && weightGoals.length > 0;

  // Step 4 (generate) condition
  const step4Valid =
    acceptedHealthWaiver &&
    (hasSkills
      ? goalDescription.trim().length >= 10 &&
        equipment.trim().length > 0 &&
        workoutDays.length > 0
      : equipment.trim().length > 0 &&
        workoutDays.length > 0);

  return (
    <div className="h-[100dvh] w-full bg-background overflow-y-auto overflow-x-hidden overscroll-y-contain touch-pan-y pointer-events-auto">
      <div className="min-h-full w-full flex flex-col safe-top safe-bottom">
      <div className="px-6 pt-4 pb-4">
        <div className="flex items-center gap-2 mb-2">
          {[0, 1, 2, 3, 4].map(i => (
            <div
              key={i}
              className={cn(
                'h-1 rounded-full flex-1 transition-all duration-500',
                i <= step
                  ? 'bg-primary'
                  : 'bg-muted'
              )}
            />
          ))}
        </div>

        {showProgramLocked && (
          <div className="mt-3 p-3.5 rounded-2xl bg-primary/10 border border-primary/20 flex items-center gap-3 text-xs text-foreground">
            <Lock className="w-4 h-4 text-primary shrink-0" />
            <div className="flex-1">
              <p className="font-semibold text-primary">Program Generation Locked (7-Day Cooldown)</p>
              <p className="text-muted-foreground mt-0.5 text-[11px]">
                You generated a program recently. A new program can be built in {programRemainingDays} day{programRemainingDays === 1 ? '' : 's'} to protect your periodized fatigue management.
              </p>
            </div>
          </div>
        )}
      </div>

      <AnimatePresence mode="wait">
        {/* STEP 0: Welcome */}
        {step === 0 && (
          <motion.div
            key="welcome"
            initial={{ opacity: 0, x: 50 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -50 }}
            className="flex-1 flex flex-col px-6"
          >
            <h1 className="font-heading text-4xl font-bold mb-2 tracking-tight">
              Welcome to{' '}
              <span className="text-primary">
                WASHEK
              </span>
            </h1>

            <p className="text-muted-foreground text-lg mb-8">
              Your AI-powered training coach. Let's build
              your perfect program.
            </p>

            <div className="flex-1 flex flex-col justify-center gap-4">
              <div className="flex justify-center mb-4">
                <div className="w-32 h-32 rounded-full bg-primary/10 flex items-center justify-center border border-primary/20">
                  <Zap className="w-14 h-14 text-primary" />
                </div>
              </div>

              <div>
                <p className="text-xs text-muted-foreground mb-1 font-medium">
                  First Name
                </p>

                <Input
                  placeholder="e.g. Alex"
                  value={firstName}
                  onChange={e =>
                    setFirstName(e.target.value)
                  }
                  className="h-14 text-lg rounded-2xl"
                />
              </div>

              <div>
                <p className="text-xs text-muted-foreground mb-1 font-medium">
                  Last Name
                </p>

                <Input
                  placeholder="e.g. Johnson"
                  value={lastName}
                  onChange={e =>
                    setLastName(e.target.value)
                  }
                  className="h-14 text-lg rounded-2xl"
                />
              </div>

              <div>
                <p className="text-xs text-muted-foreground mb-1 font-medium flex items-center gap-1.5">
                  <Globe className="w-3 h-3" />
                  Country
                </p>

                <CountrySelect
                  value={country}
                  onChange={handleCountryChange}
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <p className="text-xs text-muted-foreground font-medium">
                    Language
                  </p>
                  {language && language !== 'English' && (
                    <button
                      type="button"
                      data-no-translate="true"
                      onClick={() => handleLanguageChange('English')}
                      className="text-xs font-semibold text-primary hover:underline"
                    >
                      English
                    </button>
                  )}
                </div>

                <SearchSelect
                  value={language}
                  onChange={handleLanguageChange}
                  options={LANGUAGES}
                  placeholder="Select language…"
                />
              </div>

              <div>
                <p className="text-xs text-muted-foreground mb-1 font-medium">
                  Measurement System
                </p>

                <div className="grid grid-cols-2 gap-2">
                  {[
                    {
                      value: 'metric',
                      label: 'Metric (kg, cm)',
                    },
                    {
                      value: 'imperial',
                      label: 'Imperial (lbs, ft)',
                    },
                  ].map(({ value: v, label }) => (
                    <button
                      key={v}
                      onClick={() => setUnit(v)}
                      className={cn(
                        'h-11 rounded-2xl border-2 text-sm font-semibold transition-all',
                        unit === v
                          ? 'border-primary bg-primary/10 text-foreground'
                          : 'border-border bg-card text-muted-foreground hover:border-muted-foreground/30'
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <Button
              size="lg"
              className="w-full h-14 text-lg font-heading font-semibold mb-8 mt-4"
              disabled={
                !firstName.trim() || !country
              }
              onClick={() => setStep(1)}
            >
              Get Started
              <ChevronRight className="ml-2 w-5 h-5" />
            </Button>
          </motion.div>
        )}

        {/* STEP 1: Training Type */}
        {step === 1 && (
          <motion.div
            key="training-type"
            initial={{ opacity: 0, x: 50 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -50 }}
            className="flex-1 flex flex-col px-6"
          >
            <h2 className="font-heading text-2xl font-bold mb-1">
              Choose Your Path
            </h2>

            <p className="text-muted-foreground mb-6">
              What type of training are you here for,{' '}
              {firstName || 'Athlete'}?
            </p>

            <div className="flex-1">
              <TrainingTypeSelect
                value={trainingType}
                onChange={setTrainingType}
              />
            </div>

            <div className="flex gap-3 mb-8 mt-4">
              <Button
                variant="outline"
                size="lg"
                className="h-14"
                onClick={() => setStep(0)}
              >
                <ChevronLeft className="w-5 h-5" />
              </Button>

              <Button
                size="lg"
                className="flex-1 h-14 text-lg font-heading font-semibold"
                disabled={!trainingType}
                onClick={() => setStep(2)}
              >
                Continue
                <ChevronRight className="ml-2 w-5 h-5" />
              </Button>
            </div>
          </motion.div>
        )}

        {/* STEP 2: Body Stats */}
        {step === 2 && (
          <motion.div
            key="bodystats"
            initial={{ opacity: 0, x: 50 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -50 }}
            className="flex-1 flex flex-col px-6"
          >
            <h2 className="font-heading text-2xl font-bold mb-1">
              About You
            </h2>

            <p className="text-muted-foreground mb-6">
              Your stats help us personalize nutrition goals
              and training load.
            </p>

            <div className="space-y-4 flex-1">
              <div>
                <p className="text-xs text-muted-foreground mb-2 font-medium uppercase tracking-wider">
                  Gender
                </p>

                <div className="grid grid-cols-2 gap-3">
                  {['male', 'female'].map(g => (
                    <button
                      key={g}
                      onClick={() => setGender(g)}
                      className={cn(
                        'h-12 rounded-2xl border-2 font-semibold text-sm capitalize transition-all',
                        gender === g
                          ? 'border-primary bg-primary/10 text-foreground'
                          : 'border-border bg-card text-muted-foreground hover:border-muted-foreground/30'
                      )}
                    >
                      {g === 'male'
                        ? '♂ Male'
                        : '♀ Female'}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <p className="text-xs text-muted-foreground mb-1 font-medium">
                    Age
                  </p>

                  <Input
                    type="number"
                    placeholder="e.g. 24"
                    value={age}
                    onChange={e =>
                      setAge(e.target.value)
                    }
                    className="h-12 text-base"
                  />
                </div>

                <div>
                  <p className="text-xs text-muted-foreground mb-1 font-medium">
                    Weight ({unit === 'metric' ? 'kg' : 'lbs'})
                  </p>

                  <Input
                    type="number"
                    placeholder={
                      unit === 'metric'
                        ? 'e.g. 80'
                        : 'e.g. 175'
                    }
                    value={weightLbs}
                    onChange={e =>
                      setWeightLbs(e.target.value)
                    }
                    className="h-12 text-base"
                  />
                </div>
              </div>

              <div>
                <p className="text-xs text-muted-foreground mb-1 font-medium">
                  Height
                </p>

                {unit === 'metric' ? (
                  <Input
                    type="number"
                    placeholder="Height in cm (e.g. 178)"
                    value={heightFt}
                    onChange={e =>
                      setHeightFt(e.target.value)
                    }
                    className="h-12 text-base"
                  />
                ) : (
                  <div className="grid grid-cols-2 gap-3">
                    <Input
                      type="number"
                      placeholder="Feet (e.g. 5)"
                      value={heightFt}
                      onChange={e =>
                        setHeightFt(e.target.value)
                      }
                      className="h-12 text-base"
                    />

                    <Input
                      type="number"
                      placeholder="Inches (e.g. 10)"
                      value={heightIn}
                      onChange={e =>
                        setHeightIn(e.target.value)
                      }
                      className="h-12 text-base"
                    />
                  </div>
                )}
              </div>

              {/* Age eligibility / parental consent notices */}
              {(ageTooYoung || ageOutOfRange) && (
                <div className="p-3 rounded-2xl border border-destructive/40 bg-destructive/10 text-xs text-destructive font-medium">
                  {ageTooYoung
                    ? 'You must be at least 13 years old to create a program or use WASHEK.'
                    : 'Please enter a valid age between 13 and 120.'}
                </div>
              )}
              {isMinorTeen && (
                <label className="flex items-start gap-2.5 p-3.5 rounded-2xl border border-amber-500/40 bg-amber-500/10 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={acceptedParentConsent}
                    onChange={(e) => setAcceptedParentConsent(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-border accent-primary shrink-0 cursor-pointer"
                  />
                  <span className="text-xs text-muted-foreground leading-relaxed">
                    I confirm that my parent or legal guardian has reviewed the{' '}
                    <Link to="/terms" className="text-primary underline hover:text-primary/80">
                      Terms of Service
                    </Link>{' '}
                    and{' '}
                    <Link to="/privacy" className="text-primary underline hover:text-primary/80">
                      Privacy Policy
                    </Link>{' '}
                    and gives permission for me to use WASHEK for fitness training.
                  </span>
                </label>
              )}

              {/* Calisthenics/Weighted/Hybrid: fitness goals multi-select */}
              {hasSkills && (
                <div>
                  <p className="text-xs text-muted-foreground mb-2 font-medium uppercase tracking-wider">
                    Your Goals (select all that apply)
                  </p>

                  <div className="grid grid-cols-2 gap-2">
                    {CALISTHENICS_GOALS.map(
                      ({ value, label, iconName }) => {
                        const GoalIcon =
                          GOAL_ICONS[iconName] ||
                          Dumbbell;

                        return (
                          <button
                            key={value}
                            onClick={() =>
                              toggleGoal(value)
                            }
                            aria-pressed={fitnessGoals.includes(
                              value
                            )}
                            className={cn(
                              'flex items-center gap-2 p-3 rounded-2xl border-2 text-left transition-all',
                              fitnessGoals.includes(
                                value
                              )
                                ? 'border-primary bg-primary/10 text-foreground'
                                : 'border-border bg-card text-muted-foreground hover:border-muted-foreground/30'
                            )}
                          >
                            <GoalIcon className="w-4 h-4 flex-shrink-0" />

                            <span className="text-sm font-medium">
                              {label}
                            </span>
                          </button>
                        );
                      }
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="flex gap-3 mb-8 mt-4">
              <Button
                variant="outline"
                size="lg"
                className="h-14"
                onClick={() => setStep(1)}
              >
                <ChevronLeft className="w-5 h-5" />
              </Button>

              <Button
                size="lg"
                className="flex-1 h-14 text-lg font-heading font-semibold"
                disabled={
                  !gender ||
                  !step2AgeValid ||
                  (hasSkills &&
                    fitnessGoals.length === 0)
                }
                onClick={() => setStep(3)}
              >
                Continue
                <ChevronRight className="ml-2 w-5 h-5" />
              </Button>
            </div>
          </motion.div>
        )}

        {/* STEP 3: Level+Skills OR Weight Goals */}
        {step === 3 && (
          <motion.div
            key="step3"
            initial={{ opacity: 0, x: 50 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -50 }}
            className="flex-1 flex flex-col px-6"
          >
            {hasSkills && (
              <>
                <h2 className="font-heading text-2xl font-bold mb-1">
                  Your Level
                </h2>

                <p className="text-muted-foreground mb-6">
                  Where are you in your journey,{' '}
                  {firstName || 'Athlete'}?
                </p>

                <div className="space-y-3 flex-1">
                  {levels.map(
                    ({
                      value,
                      label,
                      desc,
                      icon: Icon,
                      placeholder,
                    }) => (
                      <div key={value}>
                        <button
                          onClick={() =>
                            setLevel(value)
                          }
                          className={cn(
                            'w-full p-4 rounded-2xl border-2 text-left transition-all',
                            level === value
                              ? 'border-primary bg-primary/10'
                              : 'border-border bg-card hover:border-muted-foreground/30'
                          )}
                        >
                          <div className="flex items-center gap-3">
                            <div
                              className={cn(
                                'w-10 h-10 rounded-xl flex items-center justify-center',
                                level === value
                                  ? 'bg-primary text-primary-foreground'
                                  : 'bg-muted text-muted-foreground'
                              )}
                            >
                              <Icon className="w-5 h-5" />
                            </div>

                            <div>
                              <p className="font-semibold">
                                {label}
                              </p>

                              <p className="text-sm text-muted-foreground">
                                {desc}
                              </p>
                            </div>
                          </div>
                        </button>

                        {level === value && (
                          <div className="mt-1.5 px-1">
                            <Textarea
                              value={currentSkills}
                              onChange={e =>
                                setCurrentSkills(
                                  e.target.value
                                )
                              }
                              placeholder={
                                wantsSkills
                                  ? placeholder
                                  : value === 'beginner'
                                    ? 'Required — e.g. 10 push-ups, bodyweight squats, a few jumping pull-ups...'
                                    : value === 'intermediate'
                                      ? 'Required — e.g. 8 pull-ups, 15 dips, 20 push-ups, split squats...'
                                      : value === 'advanced'
                                        ? 'Required — e.g. 15+ pull-ups, weighted dips, deep pistol squats...'
                                        : 'Required — e.g. 20+ strict pull-ups, heavy weighted dips, high-rep bodyweight mastery...'
                              }
                              className="text-sm resize-none min-h-[72px] rounded-2xl border-primary/40 bg-primary/5 focus:border-primary leading-relaxed"
                              onClick={e =>
                                e.stopPropagation()
                              }
                            />

                            <p className="text-xs text-muted-foreground mt-1 pl-1">
                              {wantsSkills
                                ? 'What skills & moves can you currently do?'
                                : 'What exercises & reps can you currently do?'}
                            </p>
                          </div>
                        )}
                      </div>
                    )
                  )}
                </div>

                {hasWeightGoals && (
                  <div className="mt-6">
                    <p className="text-xs text-muted-foreground mb-2 font-medium uppercase tracking-wider">
                      Weight Training Goals (select all that apply)
                    </p>

                    <div className="grid grid-cols-2 gap-2">
                      {WEIGHT_GOALS.map(
                        ({
                          value,
                          label,
                          iconName,
                        }) => {
                          const GoalIcon =
                            GOAL_ICONS[iconName] ||
                            Dumbbell;

                          return (
                            <button
                              key={value}
                              onClick={() =>
                                toggleWeightGoal(
                                  value
                                )
                              }
                              aria-pressed={weightGoals.includes(
                                value
                              )}
                              className={cn(
                                'flex items-center gap-2 p-3 rounded-2xl border-2 text-left transition-all',
                                weightGoals.includes(
                                  value
                                )
                                  ? 'border-primary bg-primary/10 text-foreground'
                                  : 'border-border bg-card text-muted-foreground hover:border-muted-foreground/30'
                              )}
                            >
                              <GoalIcon className="w-4 h-4 flex-shrink-0" />

                              <span className="text-sm font-medium">
                                {label}
                              </span>
                            </button>
                          );
                        }
                      )}
                    </div>
                  </div>
                )}
              </>
            )}

            {/* ONLY ADDITION FOR PURE WEIGHT TRAINING:
                resistance-training experience level */}
            {trainingType === 'weights' && (
              <div className="mb-6">
                <h2 className="font-heading text-2xl font-bold mb-1">
                  Your Weight Training Level
                </h2>

                <p className="text-muted-foreground mb-6">
                  How experienced are you with weight training,{' '}
                  {firstName || 'Athlete'}?
                </p>

                <div className="space-y-3">
                  {weightLevels.map(
                    ({
                      value,
                      label,
                      desc,
                      icon: Icon,
                      placeholder,
                    }) => (
                      <div key={value}>
                        <button
                          onClick={() =>
                            setLevel(value)
                          }
                          className={cn(
                            'w-full p-4 rounded-2xl border-2 text-left transition-all',
                            level === value
                              ? 'border-primary bg-primary/10'
                              : 'border-border bg-card hover:border-muted-foreground/30'
                          )}
                        >
                          <div className="flex items-center gap-3">
                            <div
                              className={cn(
                                'w-10 h-10 rounded-xl flex items-center justify-center',
                                level === value
                                  ? 'bg-primary text-primary-foreground'
                                  : 'bg-muted text-muted-foreground'
                              )}
                            >
                              <Icon className="w-5 h-5" />
                            </div>

                            <div>
                              <p className="font-semibold">
                                {label}
                              </p>

                              <p className="text-sm text-muted-foreground">
                                {desc}
                              </p>
                            </div>
                          </div>
                        </button>

                        {level === value && (
                          <div className="mt-1.5 px-1">
                            <Textarea
                              value={currentSkills}
                              onChange={e =>
                                setCurrentSkills(
                                  e.target.value
                                )
                              }
                              placeholder={placeholder}
                              className="text-sm resize-none min-h-[72px] rounded-2xl border-primary/40 bg-primary/5 focus:border-primary leading-relaxed"
                              onClick={e =>
                                e.stopPropagation()
                              }
                            />

                            <p className="text-xs text-muted-foreground mt-1 pl-1">
                              What lifts, exercises, machines, or training experience do you currently have?
                            </p>
                          </div>
                        )}
                      </div>
                    )
                  )}
                </div>
              </div>
            )}

            {!hasSkills && (
              <>
                <h2 className="font-heading text-2xl font-bold mb-1">
                  Your Goals
                </h2>

                <p className="text-muted-foreground mb-6">
                  What do you want to achieve with weight training,{' '}
                  {firstName || 'Athlete'}?
                </p>

                <div className="grid grid-cols-2 gap-3 flex-1">
                  {WEIGHT_GOALS.map(
                    ({
                      value,
                      label,
                      iconName,
                    }) => {
                      const GoalIcon =
                        GOAL_ICONS[iconName] ||
                        Dumbbell;

                      return (
                        <button
                          key={value}
                          onClick={() =>
                            toggleWeightGoal(value)
                          }
                          aria-pressed={weightGoals.includes(
                            value
                          )}
                          className={cn(
                            'flex items-center gap-2 p-4 rounded-2xl border-2 text-left transition-all',
                            weightGoals.includes(
                              value
                            )
                              ? 'border-primary bg-primary/10 text-foreground'
                              : 'border-border bg-card text-muted-foreground hover:border-muted-foreground/30'
                          )}
                        >
                          <GoalIcon className="w-5 h-5 flex-shrink-0" />

                          <span className="text-sm font-medium">
                            {label}
                          </span>
                        </button>
                      );
                    }
                  )}
                </div>
              </>
            )}

            <div className="flex gap-3 mb-8 mt-4">
              <Button
                variant="outline"
                size="lg"
                className="h-14"
                onClick={() => setStep(2)}
              >
                <ChevronLeft className="w-5 h-5" />
              </Button>

              <Button
                size="lg"
                className="flex-1 h-14 text-lg font-heading font-semibold"
                disabled={!step3Valid}
                onClick={() => setStep(4)}
              >
                Continue
                <ChevronRight className="ml-2 w-5 h-5" />
              </Button>
            </div>
          </motion.div>
        )}

        {/* STEP 4: Goals/Timeframe/Equipment/Requirements */}
        {step === 4 && (
          <motion.div
            key="step4"
            initial={{ opacity: 0, x: 50 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -50 }}
            className="flex-1 flex flex-col px-6"
          >
            <div className="flex items-center gap-2 mb-1">
              <Target className="w-5 h-5 text-primary" />

              <h2 className="font-heading text-2xl font-bold">
                {hasSkills
                  ? `Tell us your goals, ${
                      firstName || 'Athlete'
                    }`
                  : `Final details, ${
                      firstName || 'Athlete'
                    }`}
              </h2>
            </div>

            <p className="text-muted-foreground mb-4">
              {hasSkills
                ? 'Describe your goals, what you want to achieve, and any limitations. The more detail you give, the more personalized your program will be.'
                : 'Add any detail behind your goals, list your available equipment, and note any requirements. The more detail you give, the more personalized your program will be.'}
            </p>

            <div className="flex-1 flex flex-col gap-3">
              {hasSkills && (
                <>
                  <Textarea
                    value={goalDescription}
                    onChange={e =>
                      setGoalDescription(
                        e.target.value
                      )
                    }
                    placeholder={
                      wantsSkills
                        ? `e.g. "I want to learn the muscle up and build a strong back. I can currently do 10 pull-ups and 15 dips. I had a shoulder injury last year so I want to take it slow on pressing movements."`
                        : `e.g. "I want to build muscle and get stronger with bodyweight training. I can currently do 10 pull-ups and 15 dips. I had a shoulder injury last year so I want to take it slow on pressing movements."`
                    }
                    className="min-h-[140px] text-sm resize-none bg-card border-border focus:border-primary rounded-2xl p-4 leading-relaxed"
                  />

                  <div className="bg-muted/50 rounded-2xl p-4 border border-border">
                    <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">
                      ⏱ Timeframe for your goals
                    </p>

                    <Textarea
                      value={timeframe}
                      onChange={e =>
                        setTimeframe(e.target.value)
                      }
                      placeholder={
                        wantsSkills
                          ? `e.g. "Muscle up in 3 months, handstand in 6 months."`
                          : `e.g. "Add 10 lbs of lean muscle and hit 15 strict pull-ups in 3 months."`
                      }
                      className="min-h-[60px] text-sm resize-none bg-card border-border focus:border-primary rounded-xl p-3 leading-relaxed"
                    />
                  </div>
                </>
              )}

              {!hasSkills && (
                <>
                  <div className="bg-muted/50 rounded-2xl p-4 border border-border">
                    <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">
                      📋 Goals summary
                    </p>

                    <p className="text-sm text-muted-foreground">
                      You selected:{' '}
                      <span className="font-semibold text-foreground">
                        {weightGoals.join(', ') ||
                          'General fitness'}
                      </span>
                    </p>
                  </div>

                  <Textarea
                    value={goalDescription}
                    onChange={e =>
                      setGoalDescription(
                        e.target.value
                      )
                    }
                    placeholder={`e.g. "I want to add 50 lbs to my squat and bring up my chest. I've been lifting for a year, currently squat 185 for 5. I have some lower back tightness so go easy on heavy spinal loading."`}
                    className="min-h-[140px] text-sm resize-none bg-card border-border focus:border-primary rounded-2xl p-4 leading-relaxed"
                  />

                  <div className="bg-muted/50 rounded-2xl p-4 border border-border">
                    <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">
                      ⏱ Timeframe for your goals
                    </p>

                    <Textarea
                      value={timeframe}
                      onChange={e =>
                        setTimeframe(e.target.value)
                      }
                      placeholder={`e.g. "Add 50 lbs to my squat in 4 months."`}
                      className="min-h-[60px] text-sm resize-none bg-card border-border focus:border-primary rounded-xl p-3 leading-relaxed"
                    />
                  </div>
                </>
              )}

              <div className="bg-muted/50 rounded-2xl p-4 border border-border">
                <div className="flex items-center justify-between gap-2 mb-2">
                  <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider flex items-center gap-1.5">
                    <CalendarDays className="w-3.5 h-3.5 text-primary" />
                    Exact workout days{' '}
                    <span className="text-destructive">*</span>
                  </p>
                  <span className="text-[11px] font-semibold text-primary">
                    {workoutDays.length}{' '}
                    {workoutDays.length === 1 ? 'day' : 'days'}/week
                  </span>
                </div>

                <div className="grid grid-cols-7 gap-1.5">
                  {WEEKDAYS.map((day) => {
                    const active = workoutDays.includes(day);
                    return (
                      <button
                        key={day}
                        type="button"
                        onClick={() => toggleWorkoutDay(day)}
                        aria-pressed={active}
                        className={cn(
                          'h-10 rounded-xl border text-xs font-semibold transition-all',
                          active
                            ? 'border-primary bg-primary text-primary-foreground shadow-xs'
                            : 'border-border bg-card text-muted-foreground hover:border-muted-foreground/40'
                        )}
                      >
                        {WEEKDAY_SHORT[day]}
                      </button>
                    );
                  })}
                </div>

                <p className="text-[10px] text-muted-foreground mt-2">
                  {workoutDays.length > 0
                    ? `Your workouts will be scheduled on: ${workoutDays.join(', ')}.`
                    : 'Select at least one day you want to train.'}
                </p>
                {workoutDays.length >= 6 && (
                  <p className="text-[10px] text-primary mt-1 font-medium">
                    High-frequency fatigue management enabled: your 12-week split automatically spaces muscle groups, caps daily sets, and schedules low-CNS active recovery sessions so you never burn out.
                  </p>
                )}
              </div>

              <div className="bg-muted/50 rounded-2xl p-4 border border-border">
                <div className="flex items-center justify-between gap-2 mb-2">
                  <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5 text-primary" />
                    Workout session length
                  </p>
                  <span className="text-[11px] font-semibold text-primary">
                    {sessionMinutes === 180
                      ? '3 hours'
                      : sessionMinutes === 150
                        ? '2.5 hours'
                        : sessionMinutes === 120
                          ? '2 hours'
                          : sessionMinutes > 60 && sessionMinutes % 60 === 0
                            ? `${sessionMinutes / 60} hours`
                            : sessionMinutes > 90
                              ? `${Math.floor(sessionMinutes / 60)}h ${sessionMinutes % 60}m`
                              : `${sessionMinutes} min`}
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-1.5">
                  {[
                    { mins: 20, label: '20 min' },
                    { mins: 30, label: '30 min' },
                    { mins: 45, label: '45 min' },
                    { mins: 60, label: '60 min' },
                    { mins: 75, label: '75 min' },
                    { mins: 90, label: '90 min' },
                    { mins: 120, label: '2 hrs' },
                    { mins: 150, label: '2.5 hrs' },
                    { mins: 180, label: '3 hrs' },
                  ].map((opt) => {
                    const active = sessionMinutes === opt.mins;
                    return (
                      <button
                        key={opt.mins}
                        type="button"
                        onClick={() => {
                          setSessionMinutes(opt.mins);
                          setHasSelectedDuration(true);
                        }}
                        aria-pressed={active}
                        className={cn(
                          'h-10 rounded-xl border text-xs font-semibold transition-all',
                          active
                            ? 'border-primary bg-primary text-primary-foreground shadow-xs'
                            : 'border-border bg-card text-muted-foreground hover:border-muted-foreground/40'
                        )}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>

                <p className="text-[10px] text-muted-foreground mt-2">
                  {sessionMinutes >= 135
                    ? `Extended ${sessionMinutes === 180 ? '3-hour' : '2.5-hour'} athletic structure: primary skills/heavy lifts, secondary compounds, weak-point hypertrophy, joint prehab, core & Zone-2 conditioning.`
                    : sessionMinutes >= 105
                      ? 'Extended 2-hour structure: heavy primary work, secondary compounds, weak-point isolations, prehab & core/conditioning.'
                      : sessionMinutes >= 68
                        ? `Extended ${sessionMinutes}-minute structure with primary & secondary compounds, targeted hypertrophy, prehab & core.`
                        : sessionMinutes <= 25
                          ? 'Ultra-dense 20-minute express pace: highest-ROI compounds with crisp rests or paired supersets so every minute counts.'
                          : sessionMinutes <= 35
                            ? 'High-efficiency 30-minute express workouts: prioritized compounds, crisp rests & targeted accessories.'
                            : 'We scale exercise count, sets, and rest intervals to fit your exact session time.'}
                </p>
              </div>

              <div className="bg-muted/50 rounded-2xl p-4 border border-border">
                <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">
                  🏋️ Available equipment{' '}
                  <span className="text-destructive">
                    *
                  </span>
                </p>

                <Textarea
                  value={equipment}
                  onChange={e =>
                    setEquipment(e.target.value)
                  }
                  placeholder={
                    hasSkills
                      ? `e.g. "Pull-up bar, dip bars, resistance bands, gymnastic rings, parallettes."`
                      : `e.g. "Full gym access: barbells, dumbbells, cables, machines, squat rack, bench." or "Home gym: dumbbells up to 50lbs, bench, pull-up bar."`
                  }
                  className="min-h-[70px] text-sm resize-none bg-card border-border focus:border-primary rounded-xl p-3 leading-relaxed"
                />

                <p className="text-[10px] text-muted-foreground mt-1.5">
                  List everything you have access to —
                  this is required.
                </p>
              </div>

              <div className="bg-muted/50 rounded-2xl p-4 border border-border">
                <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">
                  📝 Requirements & Notes
                </p>

                <Textarea
                  value={requirements}
                  onChange={e => {
                    const nextVal = e.target.value;
                    setRequirements(nextVal);
                    if (!hasSelectedDuration) {
                      const detectedMins = parseSessionMinutesFromText(nextVal);
                      if (detectedMins) setSessionMinutes(detectedMins);
                    }
                  }}
                  placeholder={`e.g. "I'd like Friday to be a balance-focused day working on handstands, stability, and coordination. I have a history of lower back pain so I want to be careful with heavy deadlifts. I also want to focus on my chest since it's lagging."`}
                  className="min-h-[80px] text-sm resize-none bg-card border-border focus:border-primary rounded-xl p-3 leading-relaxed"
                />

                <p className="text-[10px] text-muted-foreground mt-1.5">
                  Time available, injuries, limitations,
                  areas to focus on — anything that helps us
                  make your program perfect.
                </p>
              </div>

              {/* Health & Exercise Clearance / Assumption of Risk Waiver */}
              <label className="flex items-start gap-2.5 p-4 rounded-2xl border border-amber-500/35 bg-amber-500/5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={acceptedHealthWaiver}
                  onChange={(e) => setAcceptedHealthWaiver(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-border accent-primary shrink-0 cursor-pointer"
                />
                <span className="text-xs text-muted-foreground leading-relaxed">
                  <span className="inline-flex items-center gap-1 font-semibold text-foreground mr-1">
                    <ShieldAlert className="w-3.5 h-3.5 text-amber-500 inline shrink-0" />
                    Health Clearance &amp; Assumption of Risk:
                  </span>
                  I confirm I am medically able to exercise (or have consulted a physician), I will verify all weights, setup, and safety before training, and I agree to the Health Disclaimer and Waiver in the{' '}
                  <Link to="/terms" className="text-primary underline hover:text-primary/80 font-medium">
                    Terms of Service
                  </Link>
                  .
                </span>
              </label>
            </div>

            <div className="flex gap-3 mb-8 mt-4">
              <Button
                variant="outline"
                size="lg"
                className="h-14"
                disabled={loading}
                onClick={() => setStep(3)}
              >
                <ChevronLeft className="w-5 h-5" />
              </Button>

              <Button
                size="lg"
                className={cn(
                  "relative overflow-hidden flex-1 h-14 text-base sm:text-lg font-heading font-semibold transition-all",
                  showProgramLocked && "cursor-not-allowed opacity-60"
                )}
                disabled={!step4Valid || loading || showProgramLocked}
                onClick={handleGenerate}
              >
                {loading ? (
                  <>
                    {/* Visual progress fill directly inside the button */}
                    <div
                      className="absolute inset-y-0 left-0 bg-primary-foreground/20 transition-all duration-300 ease-out pointer-events-none"
                      style={{
                        width: `${Math.max(4, Math.min(100, progress))}%`,
                      }}
                    />
                    <div className="relative z-10 w-full px-2 flex items-center justify-between text-sm sm:text-base font-medium">
                      <span className="truncate flex items-center gap-2">
                        <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                        <span className="truncate">
                          {loadingPhase || 'Building your program…'}
                        </span>
                      </span>
                      <span className="font-mono font-bold pl-2 shrink-0 text-sm sm:text-base">
                        {Math.round(progress)}%
                      </span>
                    </div>
                  </>
                ) : showProgramLocked ? (
                  <div className="flex items-center justify-center gap-2 text-muted-foreground">
                    <Lock className="w-5 h-5 text-muted-foreground" />
                    <span>Build My Program (Locked · {programRemainingDays}d)</span>
                  </div>
                ) : (
                  <>
                    Build My Program
                    <ChevronRight className="ml-2 w-5 h-5" />
                  </>
                )}
              </Button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      </div>
    </div>
  );
}
