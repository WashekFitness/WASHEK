import { useMemo, useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  ResponsiveContainer,
  Tooltip,
} from 'recharts';
import {
  Trophy,
  Flame,
  Clock,
  TrendingUp,
  Lock,
  CalendarDays,
  Activity,
  Target,
  Zap,
} from 'lucide-react';
import { Card } from '@/components/ui/card';
import PageHeader from '@/components/layout/PageHeader';
import { supabaseApi } from '@/lib/supabaseApi';
import { useAuth } from '@/lib/AuthContext';
import { fetchServerEntitlement } from '@/lib/stripeCheckout';
import {
  applySubscriptionUpgrade,
  canAccess,
  getPlanRank,
  pickHighestEffectiveUser,
  resolveEffectivePlan,
} from '@/lib/subscription';
import { calcStreak } from '@/lib/streakUtils';
import { normalizeWorkoutProgram } from '@/lib/expandMicrocycles';
import { useAppSettings } from '@/lib/AppSettingsContext';
import {
  getCachedLogs,
  setCachedLogs,
  getCachedProgramsList,
  setCachedProgramsList,
  getCachedNutrition,
  setCachedNutrition,
  getCachedStreak,
  setCachedStreak,
  setCachedLastWorkout,
} from '@/lib/cacheStore';

function pad(value) {
  return String(value).padStart(2, '0');
}

function toLocalDateKey(date = new Date()) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function dateFromKey(dateKey) {
  const [year, month, day] = String(dateKey).split('-').map(Number);
  return new Date(year, month - 1, day);
}

function addDays(dateKey, amount) {
  const date = dateFromKey(dateKey);
  date.setDate(date.getDate() + amount);
  return toLocalDateKey(date);
}

function startOfWeek(date = new Date()) {
  const result = new Date(date);
  result.setHours(0, 0, 0, 0);
  result.setDate(result.getDate() - result.getDay());
  return result;
}

function formatDate(dateKey) {
  const date = dateFromKey(dateKey);
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  });
}

function formatShortDay(dateKey) {
  return dateFromKey(dateKey).toLocaleDateString('en-US', {
    weekday: 'short',
  });
}

function uniqueDateCount(logs) {
  return new Set(
    logs
      .map((log) => log?.date)
      .filter(Boolean)
  ).size;
}

export default function Progress() {
  const queryClient = useQueryClient();
  const { user: authUser } = useAuth();
  const [, setSubTick] = useState(0);

  useEffect(() => {
    const handleSubUpdated = () => {
      queryClient.invalidateQueries({ queryKey: ['current-user'] });
      setSubTick((t) => t + 1);
    };
    window.addEventListener('washek_subscription_updated', handleSubUpdated);
    window.addEventListener('washek_user_changed', handleSubUpdated);
    return () => {
      window.removeEventListener('washek_subscription_updated', handleSubUpdated);
      window.removeEventListener('washek_user_changed', handleSubUpdated);
    };
  }, [queryClient]);

  const { data: user } = useQuery({
    queryKey: ['current-user'],
    queryFn: () => supabaseApi.auth.me(true),
  });

  const storedUser = (() => {
    try {
      const raw = localStorage.getItem('washek_user');
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  })();

  const effectiveUser = pickHighestEffectiveUser(
    pickHighestEffectiveUser(authUser, user),
    storedUser
  );

  useEffect(() => {
    let active = true;
    if (effectiveUser && !canAccess(effectiveUser, 'workout_analytics') && (effectiveUser.id || effectiveUser.email)) {
      fetchServerEntitlement({
        userId: effectiveUser.id,
        email: effectiveUser.email,
        cancelledAtIso: effectiveUser.subscription_cancelled_at || null,
      })
        .then((ent) => {
          if (!active || !ent?.active || !ent.plan || ent.plan === 'free') return;
          const curRank = getPlanRank(resolveEffectivePlan(effectiveUser));
          const entRank = getPlanRank(ent.plan);
          if (entRank > curRank) {
            applySubscriptionUpgrade(ent.plan, ent.status, {
              persistReceipt: true,
              timestamp: ent.timestamp,
              syncServer: false,
            });
            queryClient.invalidateQueries({ queryKey: ['current-user'] });
            setSubTick((t) => t + 1);
          }
        })
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, [effectiveUser?.id, effectiveUser?.email, effectiveUser?.subscription_plan, queryClient]);

  const email = effectiveUser?.email;
  const userKey = effectiveUser?.email || effectiveUser?.id || 'athlete';
  const plan = resolveEffectivePlan(effectiveUser);
  const hasWorkoutAnalytics = canAccess(
    effectiveUser || plan,
    'workout_analytics'
  );

  const { data: logs = [] } = useQuery({
    queryKey: ['progress-workout-logs', userKey],
    queryFn: async () => {
      const res = await supabaseApi.entities.WorkoutLog.filter(
        { created_by: userKey },
        '-date',
        500
      );
      if (Array.isArray(res) && res.length > 0) {
        setCachedLogs(res, userKey);
        if (res[0]) {
          setCachedLastWorkout(res[0], userKey);
        }
      }
      return res;
    },
    initialData: () => getCachedLogs(userKey),
    staleTime: 5 * 60 * 1000,
    enabled: true,
  });

  const { data: nutrition = [] } = useQuery({
    queryKey: ['progress-nutrition', userKey],
    queryFn: async () => {
      const res = await supabaseApi.entities.NutritionEntry.filter(
        { created_by: userKey },
        '-date',
        500
      );
      if (Array.isArray(res) && res.length > 0) {
        setCachedNutrition(res, userKey);
      }
      return res;
    },
    initialData: () => getCachedNutrition(userKey),
    staleTime: 5 * 60 * 1000,
    enabled: true,
  });

  const { data: programs = [] } = useQuery({
    queryKey: ['progress-programs', userKey],
    queryFn: async () => {
      const res = await supabaseApi.entities.WorkoutProgram.filter(
        { status: 'active' },
        '-created_at',
        1
      );
      if (Array.isArray(res) && res.length > 0) {
        setCachedProgramsList(res, userKey);
      }
      return res;
    },
    initialData: () => getCachedProgramsList(userKey),
    staleTime: 5 * 60 * 1000,
    enabled: true,
  });

  const { settings } = useAppSettings() || {};
  const activeProgram = programs[0] ? normalizeWorkoutProgram(programs[0]) : null;

  const todayKey = toLocalDateKey();

  const stats = useMemo(() => {
    const totalWorkouts = logs.length;

    const totalMinutes = logs.reduce(
      (sum, log) =>
        sum + Number(log?.duration_minutes || 0),
      0
    );

    const workoutDays = new Set(
      logs
        .map((log) => log?.date)
        .filter(Boolean)
    );

    const calculatedStreak = calcStreak(logs, {
      user: effectiveUser,
      program: activeProgram,
      manualRestDays: settings?.manualRestDays,
    });

    const cachedStreak = getCachedStreak(userKey);
    const streak = (Array.isArray(logs) && logs.length > 0)
      ? calculatedStreak
      : (cachedStreak || calculatedStreak);

    return {
      totalWorkouts,
      totalMinutes,
      streak,
      workoutDays: workoutDays.size,
    };
  }, [logs, effectiveUser, activeProgram, settings?.manualRestDays, userKey]);

  // Persist positive streak to cache outside of render
  useEffect(() => {
    if (stats.streak > 0) {
      setCachedStreak(stats.streak, userKey);
    }
  }, [stats.streak, userKey]);

  const weeklyData = useMemo(() => {
    const currentWeekStart = startOfWeek();

    return Array.from({ length: 8 }, (_, index) => {
      const weekStart = new Date(currentWeekStart);
      weekStart.setDate(
        currentWeekStart.getDate() -
          (7 - index) * 7
      );

      const startKey = toLocalDateKey(weekStart);
      const endKey = addDays(startKey, 7);

      const workouts = logs.filter(
        (log) =>
          log?.date >= startKey &&
          log?.date < endKey
      ).length;

      return {
        week:
          index === 7
            ? 'This week'
            : `W${index + 1}`,
        workouts,
        label: `${formatDate(
          startKey
        )}–${formatDate(
          addDays(endKey, -1)
        )}`,
      };
    });
  }, [logs]);

  const calorieData = useMemo(() => {
    return Array.from({ length: 7 }, (_, index) => {
      const dateKey = addDays(
        todayKey,
        index - 6
      );

      const calories = nutrition
        .filter(
          (entry) =>
            entry?.date === dateKey
        )
        .reduce(
          (sum, entry) =>
            sum + Number(entry?.calories || 0),
          0
        );

      return {
        day: formatShortDay(dateKey),
        calories: Math.round(calories),
      };
    });
  }, [nutrition, todayKey]);

  const analytics = useMemo(() => {
    const eightWeekLogs = logs.filter((log) => {
      const oldest = addDays(todayKey, -55);
      return (
        log?.date >= oldest &&
        log?.date <= todayKey
      );
    });

    const totalWorkouts = eightWeekLogs.length;
    const totalMinutes = eightWeekLogs.reduce(
      (sum, log) =>
        sum + Number(log?.duration_minutes || 0),
      0
    );

    const workoutDates = new Set(
      eightWeekLogs
        .map((log) => log?.date)
        .filter(Boolean)
    );

    const activeWeeks = weeklyData.filter(
      (week) => week.workouts > 0
    ).length;

    const averageWorkoutsPerWeek =
      totalWorkouts / 8;

    const averageSessionMinutes =
      totalWorkouts > 0
        ? totalMinutes / totalWorkouts
        : 0;

    const consistency =
      activeWeeks > 0
        ? (activeWeeks / 8) * 100
        : 0;

    const bestWeek = weeklyData.reduce(
      (best, week) =>
        week.workouts > best.workouts
          ? week
          : best,
      { workouts: 0, week: '—' }
    );

    const recentFourWeeks = weeklyData.slice(-4);
    const previousFourWeeks =
      weeklyData.slice(0, 4);

    const recentAverage =
      recentFourWeeks.reduce(
        (sum, week) =>
          sum + week.workouts,
        0
      ) / 4;

    const previousAverage =
      previousFourWeeks.reduce(
        (sum, week) =>
          sum + week.workouts,
        0
      ) / 4;

    let trend = 0;
    if (previousAverage > 0) {
      trend =
        ((recentAverage -
          previousAverage) /
          previousAverage) *
        100;
    } else if (recentAverage > 0) {
      trend = 100;
    }

    const totalLoggedDays =
      uniqueDateCount(eightWeekLogs);

    return {
      totalWorkouts,
      totalMinutes,
      averageWorkoutsPerWeek,
      averageSessionMinutes,
      consistency,
      bestWeek,
      trend,
      totalLoggedDays,
      workoutDates,
    };
  }, [logs, todayKey, weeklyData]);

  const recentWorkouts = useMemo(
    () =>
      [...logs]
        .filter((log) => log?.date)
        .sort((a, b) =>
          String(b.date).localeCompare(
            String(a.date)
          )
        )
        .slice(0, 5),
    [logs]
  );

  const statCards = [
    {
      label: 'Total Workouts',
      value: stats.totalWorkouts,
      icon: Trophy,
      color: 'text-primary',
    },
    {
      label: 'Current Streak',
      value: `${stats.streak} days`,
      icon: Flame,
      color: 'text-accent',
    },
    {
      label: 'Total Time',
      value: `${Math.round(
        stats.totalMinutes
      )} min`,
      icon: Clock,
      color: 'text-chart-4',
    },
  ];

  return (
    <div className="px-4 sm:px-6 pb-12 max-w-6xl mx-auto space-y-6 animate-in fade-in duration-300">
      <PageHeader
        title="Performance Analytics"
        subtitle="Longitudinal training volume, consistency & biometric telemetry"
      />

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {statCards.map(
          ({
            label,
            value,
            icon: Icon,
            color,
          }) => (
            <Card
              key={label}
              className="p-5 sm:p-6 rounded-3xl bg-card border border-border/80 shadow-lg hover:border-primary/40 transition-all flex flex-col justify-between"
            >
              <div className="flex items-center justify-between mb-3">
                <span className="text-[11px] font-mono font-semibold uppercase tracking-wider text-muted-foreground">
                  {label}
                </span>
                <div className="w-10 h-10 rounded-2xl bg-secondary/80 border border-border/80 flex items-center justify-center shadow-xs">
                  <Icon className={`w-5 h-5 ${color}`} />
                </div>
              </div>
              <p className="font-heading font-black text-2xl sm:text-3xl tracking-tight text-foreground">
                {value}
              </p>
            </Card>
          )
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card className="p-6 rounded-3xl bg-card border border-border/80 shadow-xl">
          <div className="flex items-center gap-2 mb-6">
            <TrendingUp className="w-4 h-4 text-primary" />
            <p className="font-heading font-bold text-base text-foreground">
              Weekly Workout Adherence
            </p>
          </div>

        <ResponsiveContainer
          width="100%"
          height={170}
        >
          <BarChart data={weeklyData}>
            <XAxis
              dataKey="week"
              tick={{
                fontSize: 10,
                fill: 'hsl(var(--muted-foreground))',
              }}
              axisLine={false}
              tickLine={false}
            />
            <YAxis hide />
            <Tooltip
              formatter={(value) => [
                `${value} workout${
                  value === 1 ? '' : 's'
                }`,
                'Completed',
              ]}
              labelFormatter={(_, payload) =>
                payload?.[0]?.payload?.label ||
                ''
              }
              contentStyle={{
                background:
                  'hsl(var(--card))',
                border:
                  '1px solid hsl(var(--border))',
                borderRadius: '8px',
                fontSize: 12,
              }}
            />
            <Bar
              dataKey="workouts"
              fill="hsl(var(--primary))"
              radius={[4, 4, 0, 0]}
            />
          </BarChart>
        </ResponsiveContainer>
      </Card>

      <Card className="p-6 rounded-3xl bg-card border border-border/80 shadow-xl">
        <div className="flex items-center gap-2 mb-6">
          <Flame className="w-4 h-4 text-accent" />
          <p className="font-heading font-bold text-base text-foreground">
            Daily Calories (7 days)
          </p>
        </div>

        <ResponsiveContainer
          width="100%"
          height={170}
        >
          <BarChart data={calorieData}>
            <XAxis
              dataKey="day"
              tick={{
                fontSize: 11,
                fill: 'hsl(var(--muted-foreground))',
              }}
              axisLine={false}
              tickLine={false}
            />
            <YAxis hide />
            <Tooltip
              formatter={(value) => [
                `${value} kcal`,
                'Calories',
              ]}
              contentStyle={{
                background:
                  'hsl(var(--card))',
                border:
                  '1px solid hsl(var(--border))',
                borderRadius: '12px',
                fontSize: 12,
              }}
            />
            <Bar
              dataKey="calories"
              fill="hsl(var(--accent))"
              radius={[6, 6, 0, 0]}
            />
          </BarChart>
        </ResponsiveContainer>
      </Card>
      </div>

      {/* Muscle Heatmap Performance Tool Link Card */}
      <Link to="/muscle-heatmap" className="block group">
        <Card className="p-5 sm:p-6 rounded-3xl bg-gradient-to-r from-card via-card to-emerald-950/20 border border-border/80 hover:border-emerald-500/50 hover:shadow-[0_12px_36px_-6px_rgba(16,185,129,0.2)] transition-all">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-500 group-hover:scale-105 transition-transform shadow-xs shrink-0">
                <Activity className="w-6 h-6 text-emerald-500" />
              </div>
              <div>
                <div className="flex items-center gap-2.5">
                  <p className="font-heading font-black text-base sm:text-lg text-foreground group-hover:text-emerald-400 transition-colors">
                    Interactive Muscle Heatmap
                  </p>
                  <span className="text-[10px] font-mono uppercase tracking-wider font-bold text-emerald-400 bg-emerald-500/10 px-2.5 py-0.5 rounded-full border border-emerald-500/25">
                    Live Anatomy
                  </span>
                </div>
                <p className="text-xs sm:text-sm text-muted-foreground mt-1">
                  Biomechanical load distribution, sets, reps, and hold-time intensity mapping across all major muscle groups.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-400 group-hover:translate-x-1 transition-transform shrink-0">
              <span className="hidden sm:inline font-mono uppercase tracking-wider">Inspect Model</span>
              <span className="text-base leading-none">→</span>
            </div>
          </div>
        </Card>
      </Link>

      <Card className="p-6 sm:p-7 rounded-3xl bg-card border border-border/80 shadow-xl">
        <div className="flex items-center justify-between gap-3 mb-6">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-primary/10 border border-primary/20 flex items-center justify-center text-primary">
              <TrendingUp className="w-4 h-4" />
            </div>
            <div>
              <p className="font-heading font-bold text-base text-foreground">
                Deep Workout Analytics
              </p>
              <p className="text-[11px] font-mono text-muted-foreground uppercase tracking-wider">
                Longitudinal telemetry & cadence
              </p>
            </div>
          </div>
        </div>

        {hasWorkoutAnalytics ? (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-4">
              <div className="rounded-2xl border border-border/70 bg-secondary/30 p-4">
                <div className="flex items-center gap-2 mb-1.5">
                  <Activity className="w-4 h-4 text-primary" />
                  <p className="text-[11px] font-mono text-muted-foreground uppercase tracking-wider">
                    Avg / Wk
                  </p>
                </div>
                <p className="font-heading font-black text-2xl tracking-tight text-foreground">
                  {analytics.averageWorkoutsPerWeek.toFixed(1)}
                </p>
              </div>

              <div className="rounded-2xl border border-border/70 bg-secondary/30 p-4">
                <div className="flex items-center gap-2 mb-1.5">
                  <Clock className="w-4 h-4 text-chart-4" />
                  <p className="text-[11px] font-mono text-muted-foreground uppercase tracking-wider">
                    Avg Time
                  </p>
                </div>
                <p className="font-heading font-black text-2xl tracking-tight text-foreground">
                  {Math.round(analytics.averageSessionMinutes)} <span className="text-xs font-normal text-muted-foreground">min</span>
                </p>
              </div>

              <div className="rounded-2xl border border-border/70 bg-secondary/30 p-4">
                <div className="flex items-center gap-2 mb-1.5">
                  <CalendarDays className="w-4 h-4 text-primary" />
                  <p className="text-[11px] font-mono text-muted-foreground uppercase tracking-wider">
                    8-Wk Total
                  </p>
                </div>
                <p className="font-heading font-black text-2xl tracking-tight text-foreground">
                  {analytics.totalWorkouts}
                </p>
              </div>

              <div className="rounded-2xl border border-border/70 bg-secondary/30 p-4">
                <div className="flex items-center gap-2 mb-1.5">
                  <Target className="w-4 h-4 text-accent" />
                  <p className="text-[11px] font-mono text-muted-foreground uppercase tracking-wider">
                    Peak Wk
                  </p>
                </div>
                <p className="font-heading font-black text-2xl tracking-tight text-foreground">
                  {analytics.bestWeek.workouts}{' '}
                  <span className="text-xs font-normal text-muted-foreground">
                    sessions
                  </span>
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4 mt-4">
              <div className="rounded-2xl border border-border/70 bg-secondary/30 p-4">
                <p className="text-[11px] font-mono text-muted-foreground uppercase tracking-wider mb-1">
                  Training consistency
                </p>
                <p className="font-heading font-black text-2xl tracking-tight text-foreground">
                  {Math.round(analytics.consistency)}%
                </p>
                <p className="text-xs text-muted-foreground mt-1">
                  Active training weeks recorded in the last 8-week cycle
                </p>
              </div>

              <div className="rounded-2xl border border-border/70 bg-secondary/30 p-4">
                <p className="text-[11px] font-mono text-muted-foreground uppercase tracking-wider mb-1">
                  4-Week Trend
                </p>
                <p className="font-heading font-black text-2xl tracking-tight text-foreground">
                  {analytics.trend > 0 ? '+' : ''}
                  {Math.round(analytics.trend)}%
                </p>
                <p className="text-xs text-muted-foreground mt-1">
                  Cadence delta vs. previous 4-week benchmark
                </p>
              </div>
            </div>

            <div className="rounded-2xl border border-border/70 bg-secondary/40 p-4 mt-4">
              <div className="flex items-center gap-2">
                <Zap className="w-4 h-4 text-primary" />
                <p className="text-xs font-heading font-bold text-foreground">
                  Biomechanical Velocity Assessment
                </p>
              </div>

              <p className="text-xs text-muted-foreground mt-2 leading-relaxed">
                {analytics.totalWorkouts === 0
                  ? 'Start logging workouts to build your longitudinal performance baseline.'
                  : analytics.trend > 5
                    ? 'Training frequency is in progressive overload phase. Volume adaptation is progressing optimally.'
                    : analytics.trend < -5
                      ? 'Training cadence indicates deload or recovery. Prioritize active rest and baseline session restoration.'
                      : 'Training frequency is stable within target operational parameters.'}
              </p>
            </div>

            <div className="mt-6">
              <p className="text-xs font-mono uppercase tracking-wider text-muted-foreground mb-3 font-semibold">
                Recent Training Sessions
              </p>

              {recentWorkouts.length > 0 ? (
                <div className="space-y-2">
                  {recentWorkouts.map((workout, index) => (
                    <div
                      key={workout.id || `${workout.date}-${index}`}
                      className="flex items-center justify-between rounded-2xl border border-border/60 bg-secondary/20 hover:bg-secondary/40 px-4 py-3 transition-colors"
                    >
                      <div className="min-w-0">
                        <p className="text-xs sm:text-sm font-semibold truncate text-foreground">
                          {workout.name || workout.workout_name || workout.title || 'Workout Session'}
                        </p>
                        <p className="text-[11px] font-mono text-muted-foreground mt-0.5">
                          {formatDate(workout.date)}
                        </p>
                      </div>

                      <div className="text-right shrink-0">
                        <p className="text-xs font-mono font-semibold text-primary">
                          {Number(workout.duration_minutes || 0) > 0
                            ? `${Math.round(Number(workout.duration_minutes))} min`
                            : 'Logged'}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="rounded-2xl border border-dashed border-border/70 p-6 text-center">
                  <p className="text-xs text-muted-foreground">
                    Your recent session logs will appear here once recorded.
                  </p>
                </div>
              )}
            </div>
          </>
        ) : (
          <div className="rounded-2xl border border-dashed border-border/80 p-8 text-center bg-secondary/10">
            <div className="w-10 h-10 rounded-2xl bg-secondary border border-border/80 flex items-center justify-center mx-auto mb-3 text-muted-foreground">
              <Lock className="w-5 h-5" />
            </div>
            <p className="font-heading font-black text-base text-foreground">
              Performance Analytics Locked
            </p>
            <p className="text-xs text-muted-foreground mt-1 max-w-md mx-auto leading-relaxed">
              Upgrade to Performance to unlock comprehensive longitudinal workout analytics, training cadence metrics, session duration telemetry, and cycle comparisons.
            </p>
          </div>
        )}
      </Card>
    </div>
  );
}
