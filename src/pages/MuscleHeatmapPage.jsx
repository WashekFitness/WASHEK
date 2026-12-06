import { useState, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  ChevronLeft,
  Flame,
  Activity,
  AlertTriangle,
  CheckCircle2,
  Info,
  Clock,
  Dumbbell,
  Target,
  ChevronDown,
  Layers,
  Sparkles,
} from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import RealisticAnatomyMap from '@/components/dashboard/RealisticAnatomyMap';
import {
  calculateWeeklyMuscleDistribution,
  MUSCLE_GROUPS,
} from '@/lib/muscleDistribution';
import { supabaseApi } from '@/lib/supabaseApi';
import { normalizeWorkoutProgram } from '@/lib/expandMicrocycles';
import {
  getCachedLogs,
  getCachedProgramsList,
} from '@/lib/cacheStore';

export default function MuscleHeatmapPage() {
  const navigate = useNavigate();

  const { data: user } = useQuery({
    queryKey: ['current-user'],
    queryFn: () => supabaseApi.auth.me(),
  });

  const storedUser = (() => {
    try {
      const raw = localStorage.getItem('washek_user');
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  })();

  const effectiveUser = user || storedUser;
  const userKey = effectiveUser?.email || effectiveUser?.id || 'athlete';

  const { data: programs = [] } = useQuery({
    queryKey: ['programs', userKey],
    queryFn: async () => {
      return await supabaseApi.entities.WorkoutProgram.filter(
        { status: 'active' },
        '-created_at',
        5
      );
    },
    initialData: () => getCachedProgramsList(userKey),
    staleTime: 5 * 60 * 1000,
  });

  const { data: logs = [] } = useQuery({
    queryKey: ['logs', userKey],
    queryFn: async () => {
      const emailFilter = effectiveUser?.email;
      return await supabaseApi.entities.WorkoutLog.filter(
        emailFilter ? { created_by: emailFilter } : { created_by: userKey },
        '-date',
        100
      );
    },
    initialData: () => getCachedLogs(userKey),
    staleTime: 5 * 60 * 1000,
  });

  const activeProgram = programs[0] ? normalizeWorkoutProgram(programs[0]) : null;
  const currentWeekNum = activeProgram?.current_week || 1;

  // View state
  const [mode, setMode] = useState('logged'); // 'logged' (actual sets/reps) | 'plan' (program target)
  const [regionFilter, setRegionFilter] = useState('all'); // 'all' | 'upper' | 'lower' | 'core'
  const [selectedMuscle, setSelectedMuscle] = useState(null);
  const [showLegend, setShowLegend] = useState(false);

  // Compute distribution based on real sets, reps, and hold times
  const distributionData = useMemo(() => {
    return calculateWeeklyMuscleDistribution({
      program: activeProgram,
      logs,
      currentWeekNum,
    });
  }, [activeProgram, logs, currentWeekNum]);

  const {
    muscleGroups,
    totalPlannedSets,
    totalLoggedSets,
    totalPlannedReps,
    totalLoggedReps,
    totalPlannedHold,
    totalLoggedHold,
    pushPullRatio,
    insights,
    activeLogsCount,
  } = distributionData;

  const currentTotalSets = mode === 'logged' ? totalLoggedSets : totalPlannedSets;
  const currentTotalReps = mode === 'logged' ? totalLoggedReps : totalPlannedReps;
  const currentTotalHold = mode === 'logged' ? totalLoggedHold : totalPlannedHold;

  const filteredGroups = useMemo(() => {
    if (regionFilter === 'all') return muscleGroups;
    return muscleGroups.filter((mg) => mg.region === regionFilter);
  }, [muscleGroups, regionFilter]);

  const selectedGroupDetails = useMemo(() => {
    if (!selectedMuscle) return null;
    return muscleGroups.find((mg) => mg.id === selectedMuscle);
  }, [muscleGroups, selectedMuscle]);

  return (
    <div className="px-4 sm:px-6 pb-12 pt-2 max-w-6xl mx-auto space-y-6 animate-in fade-in duration-300">
      {/* Top Executive Navigation & Breadcrumb */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <Button
            variant="ghost"
            size="icon"
            onClick={() => navigate(-1)}
            aria-label="Go back"
            className="w-10 h-10 rounded-2xl bg-secondary/80 border border-border/80 hover:bg-secondary active:scale-95 transition-all shrink-0 cursor-pointer text-foreground"
          >
            <ChevronLeft className="w-5 h-5 pointer-events-none" />
          </Button>

          <div>
            <div className="flex items-center gap-2">
              <h1 className="font-heading font-black text-xl sm:text-2xl tracking-tight text-foreground">
                Muscle Heatmap & Biomechanics
              </h1>
              <span className="text-[10px] font-mono uppercase tracking-wider font-bold text-emerald-400 bg-emerald-500/10 px-2.5 py-0.5 rounded-full border border-emerald-500/25">
                Live Anatomy
              </span>
            </div>
            <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
              Weekly muscle group load distribution, fatigue debt & MRV optimization
            </p>
          </div>
        </div>

        {/* Global Summary Stats Telemetry Bar */}
        <div className="flex items-center gap-3 sm:gap-5 px-4 py-2.5 bg-card border border-border/80 rounded-2xl shadow-xs shrink-0 self-start sm:self-auto">
          <div>
            <span className="text-muted-foreground block text-[10px] font-mono uppercase tracking-wider font-semibold">
              Total Volume
            </span>
            <span className="font-heading font-black text-foreground text-sm sm:text-base tabular-nums">
              {currentTotalSets} <span className="text-xs font-normal text-muted-foreground">sets</span>
            </span>
          </div>
          <div className="h-7 w-px bg-border/80" />
          <div>
            <span className="text-muted-foreground block text-[10px] font-mono uppercase tracking-wider font-semibold">
              Reps Executed
            </span>
            <span className="font-heading font-black text-foreground text-sm sm:text-base tabular-nums">
              {currentTotalReps} <span className="text-xs font-normal text-muted-foreground">reps</span>
            </span>
          </div>
          <div className="h-7 w-px bg-border/80" />
          <div>
            <span className="text-muted-foreground block text-[10px] font-mono uppercase tracking-wider font-semibold">
              Hold Time
            </span>
            <span className="font-heading font-black text-foreground text-sm sm:text-base tabular-nums">
              {currentTotalHold} <span className="text-xs font-normal text-muted-foreground">s</span>
            </span>
          </div>
        </div>
      </div>

      {/* Mode & Perspective Segmented Controls */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-2 rounded-2xl bg-secondary/40 border border-border/70">
        <div className="flex items-center gap-1.5 p-1 bg-secondary/80 rounded-xl text-xs w-full sm:w-auto">
          <button
            type="button"
            onClick={() => setMode('logged')}
            className={`flex-1 sm:flex-none px-4 py-2 font-mono text-xs uppercase tracking-wider font-semibold rounded-lg transition-all ${
              mode === 'logged'
                ? 'bg-primary text-primary-foreground shadow-sm shadow-primary/30'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            Recorded Sessions ({activeLogsCount} logged)
          </button>
          <button
            type="button"
            onClick={() => setMode('plan')}
            className={`flex-1 sm:flex-none px-4 py-2 font-mono text-xs uppercase tracking-wider font-semibold rounded-lg transition-all ${
              mode === 'plan'
                ? 'bg-primary text-primary-foreground shadow-sm shadow-primary/30'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            Program Baseline (Week {currentWeekNum})
          </button>
        </div>

        {/* Anatomical Region Segmented Filter */}
        <div className="flex items-center gap-1 p-1 bg-secondary/80 rounded-xl text-xs overflow-x-auto">
          {[
            { id: 'all', label: 'All Regions' },
            { id: 'upper', label: 'Upper' },
            { id: 'lower', label: 'Lower' },
            { id: 'core', label: 'Core' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setRegionFilter(tab.id)}
              className={`px-3 py-1.5 font-medium rounded-lg whitespace-nowrap transition-all ${
                regionFilter === tab.id
                  ? 'bg-card text-foreground shadow-xs font-semibold'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Main Layout: Realistic Anatomy (Left) + Breakdown Cards (Right) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Anatomical Heatmap Vector Model */}
        <div className="lg:col-span-5 flex flex-col space-y-4">
          <div className="rounded-3xl bg-card border border-border/80 p-5 sm:p-6 shadow-xl">
            <RealisticAnatomyMap
              distribution={muscleGroups}
              selectedMuscle={selectedMuscle}
              onSelectMuscle={(id) => setSelectedMuscle(selectedMuscle === id ? null : id)}
              mode={mode}
            />
          </div>

          {/* Symmetrical Structural Balance Box */}
          <Card className="p-5 rounded-3xl bg-card border border-border/80 shadow-lg">
            <div className="flex items-center justify-between text-xs mb-2.5">
              <span className="font-heading font-bold text-foreground text-sm">Push : Pull Structural Ratio</span>
              <span className="font-mono font-bold text-primary text-sm">
                {mode === 'logged' ? pushPullRatio.logged : pushPullRatio.plan} : 1.0
              </span>
            </div>
            <div className="w-full h-2 bg-secondary rounded-full overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-primary to-accent rounded-full transition-all duration-500"
                style={{
                  width: `${Math.min(
                    100,
                    (parseFloat(mode === 'logged' ? pushPullRatio.logged : pushPullRatio.plan) /
                      2) *
                      100
                  )}%`,
                }}
              />
            </div>
            <p className="text-[11px] text-muted-foreground mt-2.5 leading-relaxed">
              Target balance is 0.90 – 1.25. Keeps anterior and posterior shoulder stabilizers aligned to prevent impingement and postural degradation.
            </p>
          </Card>
        </div>

        {/* Muscle Group List & Set/Rep Breakdown */}
        <div className="lg:col-span-7 flex flex-col space-y-3">
          {filteredGroups.map((mg) => {
            const sets = mode === 'logged' ? mg.loggedSets : mg.plannedSets;
            const reps = mode === 'logged' ? mg.loggedReps : mg.plannedReps;
            const holdSecs = mode === 'logged' ? mg.loggedHoldSeconds : mg.plannedHoldSeconds;
            const zone = mode === 'logged' ? mg.loggedZone : mg.plannedZone;
            const isSelected = selectedMuscle === mg.id;

            const percentage = Math.min(100, Math.round((sets / mg.mrv) * 100));

            return (
              <div
                key={mg.id}
                onClick={() => setSelectedMuscle(isSelected ? null : mg.id)}
                className={`p-4 rounded-2xl border transition-all cursor-pointer ${
                  isSelected
                    ? 'border-primary/80 bg-primary/[0.04] ring-1 ring-primary/40 shadow-md'
                    : 'border-border/80 hover:border-border hover:bg-secondary/30 bg-card shadow-xs'
                }`}
              >
                <div className="flex items-center justify-between text-xs mb-2">
                  <div className="flex items-center gap-3">
                    <div
                      className="w-3.5 h-3.5 rounded-full shrink-0 shadow-xs"
                      style={{ backgroundColor: zone.barColor }}
                    />
                    <div>
                      <span className="font-heading font-black text-foreground text-sm sm:text-base">
                        {mg.name}
                      </span>
                      <span className="text-[11px] font-mono text-muted-foreground block -mt-0.5">
                        {mg.anatomicalLabel}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-3 text-right">
                    <div>
                      <span className="font-heading font-black text-foreground text-sm sm:text-base block tabular-nums">
                        {sets}{' '}
                        <span className="text-[11px] font-normal text-muted-foreground">
                          sets
                        </span>
                      </span>
                      <span className="text-[11px] font-mono text-muted-foreground block">
                        {holdSecs > 0 ? `${holdSecs}s hold` : `${reps} reps`}
                      </span>
                    </div>

                    {/* Scientific Status Badge */}
                    <span
                      className={`text-[10px] font-mono uppercase tracking-wider font-bold px-2.5 py-1 rounded-full border ${zone.bgClass}`}
                    >
                      {zone.label}
                    </span>
                  </div>
                </div>

                {/* Volume Benchmark Heat Bar */}
                <div className="relative w-full h-2.5 bg-secondary rounded-full overflow-hidden mt-3">
                  {/* Optimal Adaptive Volume Zone (10-18 sets) Shaded Marker */}
                  <div
                    className="absolute top-0 bottom-0 bg-emerald-500/20 border-x border-emerald-500/40"
                    style={{
                      left: `${(mg.targetMin / mg.mrv) * 100}%`,
                      width: `${((mg.targetMax - mg.targetMin) / mg.mrv) * 100}%`,
                    }}
                    title="Optimal Stimulus Zone (10-18 sets)"
                  />

                  {/* Dynamic Set Fill */}
                  <div
                    className="h-full rounded-full transition-all duration-500"
                    style={{
                      width: `${Math.max(percentage, sets > 0 ? 5 : 0)}%`,
                      backgroundColor: zone.barColor,
                    }}
                  />
                </div>

                <div className="flex items-center justify-between text-[10px] text-muted-foreground mt-2 font-mono">
                  <span>MED: {mg.targetMin} sets</span>
                  <span className="text-emerald-400 font-semibold">Sweet Spot: {mg.targetMin}–{mg.targetMax}</span>
                  <span>MRV: {mg.mrv} sets</span>
                </div>

                {/* Expanded Contributor Details (Actual exercises and reps achieved) */}
                {isSelected && (
                  <div className="mt-3.5 pt-3.5 border-t border-border/80 text-xs animate-in fade-in duration-200">
                    <p className="text-xs font-medium text-foreground mb-1.5 leading-relaxed">
                      {zone.description}
                    </p>
                    <p className="text-xs text-muted-foreground leading-relaxed">
                      <span className="font-semibold text-foreground">Coach Kael's Directive:</span>{' '}
                      {zone.advice}
                    </p>

                    {/* Contributing Exercise History */}
                    {mg.contributors[mode]?.length > 0 ? (
                      <div className="mt-3 space-y-2">
                        <p className="text-[10px] font-mono font-bold text-muted-foreground uppercase tracking-wider">
                          Exercise Volume Contribution:
                        </p>
                        <div className="grid grid-cols-1 gap-1.5 mt-1">
                          {mg.contributors[mode].map((ex, i) => (
                            <div
                              key={i}
                              className="flex items-center justify-between bg-secondary/50 border border-border/60 px-3.5 py-2 rounded-xl text-xs"
                            >
                              <span className="font-semibold text-foreground">
                                {ex.name}
                              </span>
                              <span className="text-[11px] font-mono text-muted-foreground">
                                {ex.sets} sets · {ex.displayText}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : (
                      <p className="text-[11px] text-muted-foreground mt-2.5 italic">
                        No logged movements recorded for this muscle group in the selected period.
                      </p>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Diagnostics & Overtraining Alerts Panel */}
      {insights.length > 0 && (
        <Card className="p-6 rounded-3xl bg-card border border-border/80 shadow-xl">
          <div className="flex items-center gap-2.5 mb-4">
            <Flame className="w-5 h-5 text-accent" />
            <p className="font-heading font-black text-base text-foreground">
              Volume & Fatigue Diagnostics
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            {insights.map((insight, idx) => (
              <div
                key={idx}
                className={`p-4 rounded-2xl border flex items-start gap-3.5 text-xs ${
                  insight.type === 'warning'
                    ? 'bg-amber-500/10 border-amber-500/30 text-amber-900 dark:text-amber-200'
                    : insight.type === 'info'
                      ? 'bg-sky-500/10 border-sky-500/30 text-sky-900 dark:text-sky-200'
                      : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-900 dark:text-emerald-200'
                }`}
              >
                {insight.type === 'warning' ? (
                  <AlertTriangle className="w-5 h-5 text-amber-500 shrink-0 mt-0.5" />
                ) : insight.type === 'info' ? (
                  <Info className="w-5 h-5 text-sky-500 shrink-0 mt-0.5" />
                ) : (
                  <CheckCircle2 className="w-5 h-5 text-emerald-500 shrink-0 mt-0.5" />
                )}
                <div>
                  <p className="font-heading font-bold text-sm text-foreground">{insight.title}</p>
                  <p className="text-xs opacity-90 mt-1 leading-relaxed">{insight.message}</p>
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* Scientific Volume Landmark Reference Guide */}
      <Card className="p-6 rounded-3xl bg-card border border-border/80 shadow-xl">
        <button
          type="button"
          onClick={() => setShowLegend(!showLegend)}
          className="flex items-center justify-between w-full text-xs font-semibold text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
        >
          <div className="flex items-center gap-2.5">
            <Info className="w-4 h-4 text-primary" />
            <span className="font-heading font-black text-base text-foreground">
              Scientific Volume Landmark Reference Guide (Sets/Week)
            </span>
          </div>
          <ChevronDown
            className={`w-4 h-4 transition-transform ${showLegend ? 'rotate-180' : ''}`}
          />
        </button>

        {showLegend && (
          <div className="mt-5 grid grid-cols-1 sm:grid-cols-5 gap-3 text-xs animate-in fade-in duration-200">
            <div className="p-4 rounded-2xl bg-sky-500/10 border border-sky-500/20">
              <span className="font-mono font-bold text-sky-500 block text-sm">&lt; 6 sets</span>
              <span className="font-heading font-bold text-foreground mt-1 block">Undertrained</span>
              <p className="text-[11px] text-muted-foreground mt-1.5 leading-relaxed">
                Below Minimum Effective Dose. Insufficient stimulus to drive ongoing hypertrophy.
              </p>
            </div>
            <div className="p-4 rounded-2xl bg-blue-500/10 border border-blue-500/20">
              <span className="font-mono font-bold text-blue-500 block text-sm">6–9 sets</span>
              <span className="font-heading font-bold text-foreground mt-1 block">Maintenance</span>
              <p className="text-[11px] text-muted-foreground mt-1.5 leading-relaxed">
                Preserves muscle mass and tendon integrity with almost zero systemic fatigue.
              </p>
            </div>
            <div className="p-4 rounded-2xl bg-emerald-500/10 border border-emerald-500/20">
              <span className="font-mono font-bold text-emerald-500 block text-sm">10–18 sets</span>
              <span className="font-heading font-bold text-foreground mt-1 block">Optimal Stimulus (MAV)</span>
              <p className="text-[11px] text-muted-foreground mt-1.5 leading-relaxed">
                Maximum Adaptive Volume. Sweet spot for maximum rate of muscle & strength gains.
              </p>
            </div>
            <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/20">
              <span className="font-mono font-bold text-amber-500 block text-sm">19–24 sets</span>
              <span className="font-heading font-bold text-foreground mt-1 block">High Fatigue</span>
              <p className="text-[11px] text-muted-foreground mt-1.5 leading-relaxed">
                Overreaching zone. High mechanical tension accompanied by heavy fatigue debt.
              </p>
            </div>
            <div className="p-4 rounded-2xl bg-rose-500/10 border border-rose-500/20">
              <span className="font-mono font-bold text-rose-500 block text-sm">&gt; 24 sets</span>
              <span className="font-heading font-bold text-foreground mt-1 block">Overtraining (&gt; MRV)</span>
              <p className="text-[11px] text-muted-foreground mt-1.5 leading-relaxed">
                Exceeds recovery capacity. Diminishing gains, joint soreness, and injury risk.
              </p>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}
