import { createContext, useContext, useEffect, useRef } from 'react';
import { Outlet, Link, useLocation, useNavigate } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';
import Footer from '@/components/layout/Footer';
import { BRAND_LOGO_SRC, handleBrandLogoError } from '@/lib/brandLogo';
import { useAuth } from '@/lib/AuthContext';

const PublicLayoutContext = createContext(false);

export function useIsPublicLayout() {
  return useContext(PublicLayoutContext);
}

export default function PublicPageLayout() {
  const location = useLocation();
  const navigate = useNavigate();
  const scrollRef = useRef(null);
  const { isAuthenticated, signupOnboardingPending, user } = useAuth();

  const needsOnboarding = Boolean(
    isAuthenticated && (signupOnboardingPending || user?.onboarded === false)
  );
  const fallbackPath = needsOnboarding ? '/onboarding' : '/login';
  const actionLabel = needsOnboarding ? 'Continue Setup' : 'Sign In';

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0, behavior: 'auto' });
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, [location.pathname]);

  const handleBack = () => {
    if (typeof window !== 'undefined' && window.history.state?.idx > 0) {
      navigate(-1);
      return;
    }
    navigate(fallbackPath, { replace: true });
  };

  return (
    <PublicLayoutContext.Provider value={true}>
      <div
        ref={scrollRef}
        className="relative min-h-[100dvh] bg-background font-body flex flex-col overflow-x-hidden"
      >
        {/* Ambient Atmosphere */}
        <div className="fixed -top-28 left-[18%] w-[520px] h-[520px] bg-primary/15 dark:bg-primary/20 rounded-full blur-[140px] pointer-events-none z-0" />
        <div className="fixed bottom-0 right-[10%] w-[440px] h-[440px] bg-emerald-500/10 dark:bg-emerald-500/15 rounded-full blur-[140px] pointer-events-none z-0" />

        {/* Clean Public Top Bar (Outside the App Shell) */}
        <header
          className="sticky top-0 z-40 border-b border-border/70 bg-background/85 dark:bg-card/85 backdrop-blur-xl"
          style={{ paddingTop: 'env(safe-area-inset-top, 0px)' }}
        >
          <div className="max-w-4xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                onClick={handleBack}
                aria-label="Go back"
                className="flex items-center justify-center w-9 h-9 -ml-1.5 rounded-xl border border-border/70 bg-muted/50 text-muted-foreground hover:text-foreground hover:bg-muted active:scale-95 transition-all shrink-0 cursor-pointer"
              >
                <ArrowLeft className="w-4 h-4 pointer-events-none" />
              </button>

              <Link
                to={fallbackPath}
                className="flex items-center gap-2 min-w-0"
              >
                <img
                  src={BRAND_LOGO_SRC}
                  onError={handleBrandLogoError}
                  alt="WASHEK"
                  className="w-7 h-7 rounded-lg object-contain shrink-0"
                />
                <span className="font-heading font-bold text-sm tracking-wider text-foreground">
                  WASHEK
                </span>
              </Link>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <nav aria-label="Public links" className="hidden sm:flex items-center gap-1 mr-1">
                {[
                  { to: '/about', label: 'About' },
                  { to: '/contact', label: 'Contact' },
                  { to: '/terms', label: 'Terms' },
                  { to: '/privacy', label: 'Privacy' },
                ].map((item) => {
                  const active = location.pathname === item.to;
                  return (
                    <Link
                      key={item.to}
                      to={item.to}
                      className={`px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                        active
                          ? 'bg-primary/10 text-primary font-semibold'
                          : 'text-muted-foreground hover:text-foreground hover:bg-muted/50'
                      }`}
                    >
                      {item.label}
                    </Link>
                  );
                })}
              </nav>

              <Button asChild size="sm" className="h-9 rounded-xl px-3.5 text-xs font-heading font-semibold">
                <Link to={fallbackPath}>{actionLabel}</Link>
              </Button>
            </div>
          </div>
        </header>

        {/* Public Page Content + Public Footer */}
        <main className="relative z-10 flex-1 w-full max-w-4xl mx-auto px-4 sm:px-6 pt-6 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] sm:pb-4 flex flex-col">
          <div className="flex-1">
            <Outlet />
          </div>
          <Footer />
        </main>
      </div>
    </PublicLayoutContext.Provider>
  );
}
