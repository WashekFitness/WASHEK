import { useLocation, useNavigate } from 'react-router-dom';
import {
  ChevronLeft,
} from 'lucide-react';
import { useAuth } from '@/lib/AuthContext';
import AppSettingsModal from '@/components/AppSettingsModal';
import PWAInstallButton from '@/components/pwa/PWAInstallButton';
import { BRAND_LOGO_SRC, handleBrandLogoError } from '@/lib/brandLogo';
import { getPlanLabel, resolveEffectivePlan } from '@/lib/subscription';

const ROOT_PATHS = ['/', '/program', '/nutrition', '/profile', '/kael'];

const PAGE_NAMES = {
  '/': 'Home',
  '/program': 'Program',
  '/nutrition': 'Nutrition',
  '/profile': 'Profile',
  '/progress': 'Progress',
  '/photos': 'Progress Photos',
  '/formlab': 'Form Lab',
  '/about': 'About',
  '/contact': 'Support',
  '/terms': 'Terms',
  '/privacy': 'Privacy',
};

export default function MobileHeader({ scrollRef }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { user } = useAuth();

  const pathname = location.pathname;
  const isRoot = ROOT_PATHS.includes(pathname);

  // Derive human-readable section label
  let pageTitle = PAGE_NAMES[pathname];
  if (!pageTitle) {
    if (pathname.startsWith('/program/day/')) {
      pageTitle = 'Workout';
    } else {
      pageTitle = 'WASHEK';
    }
  }

  const handleScrollToTop = (e) => {
    e?.stopPropagation?.();
    scrollRef?.current?.scrollTo({ top: 0, behavior: 'smooth' });
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const plan = resolveEffectivePlan(user);
  const isUpgraded = plan !== 'free';

  return (
    <header
      onClick={handleScrollToTop}
      className="mobile-top-header fixed top-0 left-0 right-0 z-40 sm:hidden bg-background/88 dark:bg-card/88 backdrop-blur-2xl border-b border-border/70 dark:border-primary/20 shadow-[0_4px_20px_rgba(37,99,235,0.08)] dark:shadow-[0_4px_25px_rgba(0,0,0,0.45)] select-none pointer-events-auto transition-colors cursor-pointer"
      style={{
        paddingTop: 'max(0.5rem, env(safe-area-inset-top, 0px))',
      }}
      title="Tap to scroll to top"
    >
      <div className="h-[60px] px-4 flex items-center justify-between gap-3">
        {/* Left Side: Back button or Logo + Title */}
        <div className="flex items-center gap-2.5 min-w-0">
          {!isRoot ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                navigate(-1);
              }}
              aria-label="Go back"
              className="flex items-center justify-center w-10 h-10 -ml-1 rounded-xl bg-muted/60 dark:bg-card/40 border border-border/70 text-muted-foreground hover:text-foreground active:scale-95 transition-all shrink-0 cursor-pointer"
            >
              <ChevronLeft className="w-5 h-5 pointer-events-none" />
            </button>
          ) : null}

          <button
            type="button"
            onClick={handleScrollToTop}
            aria-label="Scroll to top of page"
            className="flex items-center gap-2.5 text-left active:opacity-85 transition-opacity min-w-0 group cursor-pointer"
          >
            <div className="relative p-0.5 rounded-xl bg-gradient-to-br from-primary/30 to-primary/5 border border-primary/25 shadow-sm shadow-primary/15 shrink-0 group-hover:scale-105 transition-transform">
              <img
                src={BRAND_LOGO_SRC}
                onError={handleBrandLogoError}
                alt="WASHEK"
                className="w-8 h-8 rounded-[10px] object-contain shrink-0 pointer-events-none"
              />
            </div>

            <div className="flex flex-col min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="font-heading font-black text-[15px] tracking-wider text-foreground uppercase leading-none">
                  WASHEK
                </span>
                {isUpgraded && (
                  <span className="text-[10px] font-heading font-extrabold px-1.5 py-0.5 rounded-md bg-primary/15 text-primary border border-primary/25 uppercase tracking-wider leading-none">
                    {getPlanLabel(plan)}
                  </span>
                )}
              </div>
              <span className="text-[11px] font-semibold text-muted-foreground tracking-wide truncate leading-none mt-1">
                {pageTitle}
              </span>
            </div>
          </button>
        </div>

        {/* Right Side: Quick Settings & Install */}
        <div className="flex items-center gap-2 shrink-0">
          <PWAInstallButton
            compact
            className="flex items-center gap-1.5 rounded-xl bg-primary/15 hover:bg-primary/25 text-primary border border-primary/25 px-3 py-2 text-xs font-semibold transition-all active:scale-95"
          />
          <AppSettingsModal
            triggerClassName="w-10 h-10 min-w-10 min-h-10 rounded-xl bg-muted/60 dark:bg-card/40 border-border/70 hover:bg-muted text-muted-foreground hover:text-foreground shadow-none"
            iconClassName="w-[18px] h-[18px]"
          />
        </div>
      </div>
    </header>
  );
}
