import { useEffect, useState } from 'react';
import { useAuth } from '@/lib/AuthContext';
import { supabaseApi } from '@/lib/supabaseApi';
import {
  useQuery,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query';
import {
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
} from '@/components/ui/tabs';
import CycleOverview from '@/components/program/CycleOverview';
import WeeklyPlan from '@/components/program/WeeklyPlan';
import {
  Dumbbell,
  Play,
  Loader2,
  AlertCircle,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { normalizeWorkoutProgram } from '@/lib/expandMicrocycles';
import { getCachedProgramsList, setCachedProgramsList } from '@/lib/cacheStore';

export default function Program() {
  const queryClient = useQueryClient();
  const { user: authUser, isLoadingAuth } = useAuth();
  const [user, setUser] = useState(() => authUser);

  // Sync with AuthContext
  useEffect(() => {
    if (authUser) {
      setUser(authUser);
    }
  }, [authUser]);

  /*
   * ==========================================================
   * LOAD CURRENT USER PROFILE
   * ==========================================================
   */
  useEffect(() => {
    let mounted = true;

    supabaseApi.auth
      .me()
      .then(currentUser => {
        if (mounted && currentUser) {
          setUser(currentUser);
        }
      })
      .catch(error => {
        console.debug('[Program] User sync note:', error?.message || error);
      });

    const handleSessionRecovered = () => {
      queryClient.invalidateQueries({ queryKey: ['programs'] });
      queryClient.invalidateQueries({ queryKey: ['logs'] });
    };
    window.addEventListener('washek_session_recovered', handleSessionRecovered);

    return () => {
      mounted = false;
      window.removeEventListener('washek_session_recovered', handleSessionRecovered);
    };
  }, [queryClient]);

  const effectiveUser = user || authUser;
  const userKey = effectiveUser?.email || effectiveUser?.id || 'athlete';

  /*
   * ==========================================================
   * LOAD ACTIVE PROGRAM
   * Immediately hydrates from synchronous local cacheStore.
   * ==========================================================
   */
  const {
    data: programs = [],
    isLoading,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: ['programs', userKey],
    queryFn: async () => {
      const res = await supabaseApi.entities.WorkoutProgram.filter(
        { status: 'active' },
        '-created_at',
        10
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

  /*
   * ==========================================================
   * SELECT ACTIVE PROGRAM
   * ==========================================================
   */

  const rawProgram =
    programs?.[0] ||
    null;

  const program =
    rawProgram
      ? normalizeWorkoutProgram(
          rawProgram
        )
      : null;

  /*
   * ==========================================================
   * LOG WORKOUT
   * ==========================================================
   */

  const logMutation =
    useMutation({
      mutationFn:
        data =>
          supabaseApi.entities.WorkoutLog.create(
            data
          ),

      onSuccess:
        () => {
          queryClient.invalidateQueries(
            {
              queryKey: [
                'logs',
              ],
            }
          );
        },

      onError:
        error => {
          console.error(
            '[Program] Workout log failed:',
            error
          );

          toast.error(
            error?.message ||
              'Could not save the workout.'
          );
        },
    });

  /*
   * ==========================================================
   * INITIAL LOADING
   * ==========================================================
   */
  if ((isLoading && !programs.length) || (isLoadingAuth && !effectiveUser)) {
    return (
      <div className="flex items-center justify-center min-h-[70vh]">
        <Loader2 className="w-8 h-8 animate-spin text-primary" />
      </div>
    );
  }

  /*
   * ==========================================================
   * LOAD ERROR
   * ==========================================================
   */
  if (isError && !program) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[70vh] px-6 text-center">
        <AlertCircle className="w-14 h-14 text-destructive mb-4" />

        <h2 className="font-heading text-xl font-bold mb-2">
          Program couldn't be loaded
        </h2>

        <p className="text-sm text-muted-foreground max-w-sm mb-6">
          {error?.message ||
            'There was a problem loading your workout program.'}
        </p>

        <div className="flex flex-col sm:flex-row items-center gap-3 w-full max-w-xs">
          <Button
            type="button"
            className="w-full h-11 rounded-xl"
            onClick={() => refetch()}
          >
            Try Again
          </Button>

          <Link to="/onboarding" className="w-full">
            <Button
              type="button"
              variant="outline"
              className="w-full h-11 rounded-xl"
            >
              Build New Program
            </Button>
          </Link>
        </div>
      </div>
    );
  }

  /*
   * ==========================================================
   * NO PROGRAM
   * ==========================================================
   */
  if (!program) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[70vh] px-6 text-center">
        <div className="w-16 h-16 rounded-2xl bg-primary/10 border border-primary/20 flex items-center justify-center mb-5 shadow-lg shadow-primary/10">
          <Dumbbell className="w-8 h-8 text-primary" />
        </div>

        <h2 className="font-heading text-2xl font-bold mb-2">
          No Program Yet
        </h2>

        <p className="text-sm text-muted-foreground max-w-sm mb-6">
          Set up your personalized 12-week periodized program tailored to your goals, equipment, and experience.
        </p>

        <Link to="/onboarding">
          <Button className="h-12 px-7 rounded-xl font-heading font-semibold text-sm shadow-md">
            <Dumbbell className="w-4 h-4 mr-2" />
            Build My 12-Week Program
          </Button>
        </Link>
      </div>
    );
  }

  /*
   * ==========================================================
   * PROGRAM
   * ==========================================================
   */
  return (
    <div className="px-4 sm:px-6 pb-12 max-w-6xl mx-auto space-y-6 animate-in fade-in duration-300">

      {/* Program Master Banner */}
      <div className="relative overflow-hidden rounded-3xl bg-card border border-border/80 p-6 sm:p-8 shadow-2xl">
        <div className="absolute top-0 right-0 w-80 h-80 bg-gradient-to-bl from-primary/15 via-blue-500/10 to-transparent rounded-full blur-3xl pointer-events-none" />

        <div className="relative z-10 flex flex-col md:flex-row md:items-center md:justify-between gap-6">
          <div className="space-y-2">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-primary/10 border border-primary/25 text-xs font-semibold text-primary font-heading tracking-wide uppercase">
              <Dumbbell className="w-3.5 h-3.5" />
              12-Week Adaptive Periodization
            </div>

            <h1 className="font-heading text-3xl sm:text-4xl font-extrabold tracking-tight text-foreground">
              {program.program_name || 'My Workout Program'}
            </h1>

            <div className="flex flex-wrap items-center gap-2 text-xs sm:text-sm text-muted-foreground pt-1">
              <span className="font-medium text-foreground">{program.duration_weeks || 12} Weeks</span>
              <span>·</span>
              <span className="capitalize">{program.fitness_level ? `${program.fitness_level} Level` : 'Calibrated Level'}</span>
              {program.goal && (
                <>
                  <span>·</span>
                  <span className="text-primary font-medium">{program.goal}</span>
                </>
              )}
            </div>
          </div>

          {/* Quick Actions & Live Workout CTA */}
          <div className="flex items-center gap-3 shrink-0">
            <Link
              to="/live-workout"
              aria-label="Launch Live Workout"
              className="inline-flex h-12 px-6 items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-primary via-blue-600 to-indigo-600 text-white font-heading font-bold text-sm shadow-[0_0_25px_rgba(37,99,235,0.45)] hover:shadow-[0_0_35px_rgba(37,99,235,0.65)] hover:scale-[1.02] active:scale-[0.98] transition-all"
            >
              <Play className="w-4 h-4 fill-white shrink-0" />
              <span>Launch Live Workout</span>
            </Link>
          </div>
        </div>
      </div>

      {/* Tabs Layout */}
      <Tabs defaultValue="weekly" className="w-full">
        <div className="flex items-center justify-between mb-6">
          <TabsList className="bg-secondary/60 p-1 rounded-2xl border border-border/80 backdrop-blur-md">
            <TabsTrigger
              value="weekly"
              className="px-6 py-2.5 rounded-xl font-heading font-semibold text-xs sm:text-sm data-[state=active]:bg-card data-[state=active]:text-primary data-[state=active]:shadow-md transition-all"
            >
              Weekly Schedule
            </TabsTrigger>
            <TabsTrigger
              value="overview"
              className="px-6 py-2.5 rounded-xl font-heading font-semibold text-xs sm:text-sm data-[state=active]:bg-card data-[state=active]:text-primary data-[state=active]:shadow-md transition-all"
            >
              12-Week Macrocycle
            </TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="weekly" className="mt-0 focus-visible:outline-none">
          <WeeklyPlan
            program={program}
            onLogWorkout={data =>
              logMutation.mutate({
                ...data,
                program_id: program.id,
              })
            }
          />
        </TabsContent>

        <TabsContent value="overview" className="mt-0 focus-visible:outline-none">
          <CycleOverview program={program} />
        </TabsContent>
      </Tabs>

    </div>
  );
}
