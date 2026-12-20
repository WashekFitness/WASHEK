import React from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { ShieldCheck, Lock, EyeOff, ArrowLeft, Database, Cpu } from 'lucide-react';
import { BRAND_LOGO_SRC, handleBrandLogoError } from '@/lib/brandLogo';
import { LEGAL_CONFIG, LEGAL_VERSION } from '@/lib/legalConfig';
import { useIsPublicLayout } from '@/components/layout/PublicPageLayout';

export default function Privacy() {
  const isPublicLayout = useIsPublicLayout();
  const navigate = useNavigate();

  const handleBack = () => {
    if (typeof window !== 'undefined' && window.history.state?.idx > 0) {
      navigate(-1);
      return;
    }
    navigate('/');
  };

  return (
    <div className="container max-w-4xl mx-auto px-4 py-8 space-y-6">
      {!isPublicLayout && (
        <div className="hidden sm:flex items-center gap-3 mb-2">
          <button
            type="button"
            onClick={handleBack}
            aria-label="Go back"
            className="flex items-center justify-center w-10 h-10 -ml-2 rounded-xl text-muted-foreground hover:text-foreground hover:bg-muted/60 active:bg-muted transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <Link to="/" className="flex items-center gap-2.5">
            <img
              src={BRAND_LOGO_SRC}
              onError={handleBrandLogoError}
              alt={LEGAL_CONFIG.brandName}
              className="w-8 h-8 rounded-xl object-contain shadow-sm"
            />
            <span className="font-heading font-bold text-base tracking-wide text-foreground">
              {LEGAL_CONFIG.brandName}
            </span>
          </Link>
        </div>
      )}

      <div className="space-y-2">
        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-semibold bg-primary/10 text-primary border border-primary/20">
          <ShieldCheck className="w-3.5 h-3.5" />
          {LEGAL_CONFIG.brandName} Privacy
        </div>
        <h1 className="text-3xl font-extrabold tracking-tight font-heading">Privacy Policy</h1>
        <p className="text-sm text-muted-foreground">
          Last updated: {LEGAL_CONFIG.lastUpdated} · Version {LEGAL_VERSION}
        </p>
      </div>

      {/* Plain-Language Transparency Summary */}
      <Card className="border-primary/30 bg-primary/5">
        <CardContent className="pt-6 space-y-2 text-xs text-muted-foreground leading-relaxed">
          <p className="font-bold text-sm text-foreground">
            Full Transparency Notice — Every Way Your Data Is Collected &amp; Used
          </p>
          <p>
            By creating a {LEGAL_CONFIG.brandName} account, completing onboarding, logging workouts or meals, messaging Coach Kael, or uploading photos or videos, you acknowledge and consent to every data collection, storage, caching, and processing activity described in this Privacy Policy. We explain below exactly what data we collect, why we collect it, which service providers receive it, how long it stays on your device and in the cloud, and how you can export or permanently delete it at any time.
          </p>
        </CardContent>
      </Card>

      {/* 1. Information We Collect */}
      <Card className="border-border/80 bg-card/60">
        <CardHeader>
          <CardTitle className="text-lg font-bold flex items-center gap-2">
            <Lock className="w-5 h-5 text-primary" />
            1. Every Category of Information We Collect
          </CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground space-y-3 leading-relaxed">
          <p>
            {LEGAL_CONFIG.entityName} collects only the information you provide directly or that is automatically generated as you use {LEGAL_CONFIG.brandName} features:
          </p>
          <ul className="space-y-2 list-disc list-inside text-xs">
            <li>
              <strong>Account, Identity &amp; Legal Consent Records:</strong> First and last name, email address, hashed password and authentication tokens, optional profile avatar photo, country, timezone, UI language, unit system (metric/imperial), theme preference, and ISO timestamps and version records of your Terms of Service, Privacy Policy, age verification, guardian consent (if applicable), health waiver, and auto-renewal consents.
            </li>
            <li>
              <strong>Body Metrics, Health, Injury &amp; Biometric Inputs:</strong> Gender, age, height, body-weight check-in history, training experience level, fitness/weight goals, goal timelines, available equipment, injury/pain notes, weekly training days, preferred session lengths, movement baselines, and AI-assisted body-composition / body-fat estimates.
            </li>
            <li>
              <strong>Workout Programs, Live Logs &amp; Recovery Data:</strong> Generated 12-week periodized training programs, exercise substitutions, completed workout logs (sets, reps, loads, durations, notes), rest-day schedules, daily training streaks, weekly muscle-group set volume (Muscle Heatmap), and 7-day program regeneration cooldown timestamps.
            </li>
            <li>
              <strong>Nutrition, Meal Photos, Saved Meals &amp; Barcodes:</strong> Daily food and calorie/macronutrient logs, calculated macro targets, custom/saved meal presets, meal photos you upload or capture for AI food analysis, and packaged-product UPC/EAN barcode digits scanned for nutritional lookup.
            </li>
            <li>
              <strong>Form Lab Videos &amp; Private Progress Photos:</strong> Workout video clips or extracted video frames submitted to Form Lab for AI movement/technique scoring, rep counting, and hold timing; voluntary compressed progress photos (with optional tags/dates/side-by-side comparisons); and the AI feedback returned for your account.
            </li>
            <li>
              <strong>Coach Kael Conversations, Quotas &amp; Support Inquiries:</strong> Chat prompts and replies exchanged with Coach Kael, monthly message-usage counters, and support/contact messages (name, email, message text) sent via our Contact page or email.
            </li>
            <li>
              <strong>Billing, Subscription &amp; Trial Metadata:</strong> Stripe customer and subscription identifiers, plan tier (Free, Progress, Performance, Elite), subscription lifecycle status (active, trialing, past due, canceled), cancellation timestamps, and per-tier 7-day free trial eligibility markers. We never receive, see, or store raw credit/debit card numbers, bank account numbers, or CVV codes.
            </li>
            <li>
              <strong>Technical, Device &amp; Session Metadata:</strong> Browser/app session cookies, HTTP request headers needed for authentication/security, error diagnostics, and locally cached offline state (detailed in Section 5).
            </li>
          </ul>
        </CardContent>
      </Card>

      {/* 2. Exact Purposes for Every Data Use */}
      <Card className="border-border/80 bg-card/60">
        <CardHeader>
          <CardTitle className="text-lg font-bold flex items-center gap-2">
            <Database className="w-5 h-5 text-primary" />
            2. Exactly How &amp; Why We Use Every Piece of Data
          </CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground space-y-2.5 leading-relaxed">
          <p className="text-xs">
            We use your information strictly for the following disclosed product, billing, safety, and operational purposes—never for hidden profiling or third-party ad networks:
          </p>
          <ul className="space-y-1.5 list-disc list-inside text-xs">
            <li>
              <strong>Account Access &amp; Cross-Device Sync:</strong> Authenticating sign-ins, maintaining encrypted sessions, sending password resets and account confirmations, and keeping your workouts, logs, nutrition, photos, Kael chat history, and settings synced across devices.
            </li>
            <li>
              <strong>Personalized Training &amp; Muscle-Safety Engine:</strong> Generating adaptive 12-week programs tailored to your stats, goals, equipment, schedule, and injury exclusions; enforcing weekly muscle-volume caps and 48-hour recovery spacing; and adjusting upcoming weeks based on logged performance.
            </li>
            <li>
              <strong>Contextual AI Coaching (Coach Kael):</strong> Packaging relevant context from your profile, active workout split, recent workout logs, movement baselines, and nutrition targets with each chat request so Coach Kael can give coherent, goal-specific answers and—on eligible plans—apply requested workout or log edits.
            </li>
            <li>
              <strong>Computer-Vision Analysis (Form Lab &amp; Progress Photos):</strong> Processing your uploaded workout video frames/clips and progress photos via server-side vision AI solely to generate exercise rep counts, hold times, alignment cues, corrective drills, and approximate visual body-composition trends for your private account.
            </li>
            <li>
              <strong>Nutrition &amp; Food Estimation:</strong> Calculating personalized calorie/macro targets from your body stats and training schedule, resetting daily totals at midnight in your timezone, estimating food macros from uploaded meal photos, and looking up packaged food labels by barcode digits.
            </li>
            <li>
              <strong>Interface Localization &amp; Translation:</strong> Translating static app interface labels when you choose a non-English language (user-submitted health logs and private photos are not placed into shared UI label translation caches).
            </li>
            <li>
              <strong>Subscriptions, Trial Integrity &amp; Quotas:</strong> Processing Stripe Checkouts, administering one 7-day free trial per eligible paid plan tier per athlete, verifying active subscription entitlements, enforcing monthly Coach Kael message limits, and executing immediate cancellations.
            </li>
            <li>
              <strong>Customer Support, Security, Anti-Abuse &amp; Legal Proof:</strong> Responding to Contact inquiries, preventing unauthorized access, paywall/quota bypass, or trial/payment fraud, enforcing our Terms, complying with valid legal obligations/tax rules, and preserving audit proof of your legal consents.
            </li>
          </ul>
        </CardContent>
      </Card>

      {/* 3. Legal Bases, AI & Biometric Privacy */}
      <Card className="border-border/80 bg-card/60">
        <CardHeader>
          <CardTitle className="text-lg font-bold flex items-center gap-2">
            <EyeOff className="w-5 h-5 text-primary" />
            3. Legal Bases (GDPR Art. 6 &amp; Art. 9), AI &amp; Biometric Clarifications
          </CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground space-y-2.5 leading-relaxed">
          <p className="text-xs">
            Where GDPR, UK GDPR, or US state health/biometric privacy laws apply, we rely on: (a) <strong>Contract Performance</strong> to run your account, workout programming, and paid subscriptions; (b) <strong>Your Explicit, Voluntary Informed Consent (GDPR Art. 9(2)(a) and equivalent state health/biometric consent laws)</strong> whenever you enter health/injury metrics, log body stats, or submit Form Lab clips, meal scans, or progress photos (which you may withdraw at any time by deleting the media or deleting your account); and (c) <strong>Legitimate Interests &amp; Legal Compliance</strong> for platform security, fraud/trial-abuse prevention, and legally required billing records.
          </p>
          <p className="text-xs">
            <strong>Biometric &amp; Visual Media Clarification:</strong> Form Lab videos and Progress Photos are processed programmatically solely to return movement cues, rep/hold measurements, and visual fitness estimates inside your private account. {LEGAL_CONFIG.brandName} does <strong>not</strong> extract or sell government-ID facial recognition templates, does <strong>not</strong> use your photos or videos to identify you across external databases, and does <strong>not</strong> publish your private media publicly.
          </p>
          <p className="text-xs">
            <strong>AI Data Handling &amp; Third-Party API Terms:</strong> Your private workout logs, training videos, chat messages, nutrition records, and progress photos are sent through authenticated server-side endpoints to Google&apos;s Gemini API solely to generate responses for your session. Your inputs and photos are{' '}
            <strong>never sold, never shared for cross-context behavioral advertising, never published publicly, and never used by {LEGAL_CONFIG.entityName} to train its own AI models</strong>. However, when the service operates on an unpaid/free Google Gemini API tier, Google may retain, review, or use submitted content to improve its services in accordance with Google&apos;s Gemini API terms. This policy will be updated if and when processing moves exclusively to a paid, no-training API tier.
          </p>
        </CardContent>
      </Card>

      {/* 4. Third-Party Service Providers & Disclosures */}
      <Card className="border-border/80 bg-card/60">
        <CardHeader>
          <CardTitle className="text-lg font-bold flex items-center gap-2">
            <Cpu className="w-5 h-5 text-primary" />
            4. Third-Party Service Providers &amp; Legal Disclosures
          </CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground space-y-2.5 leading-relaxed">
          <p className="text-xs">
            We share only the specific data required with trusted infrastructure providers operating under contractual security and confidentiality obligations:
          </p>
          <ul className="space-y-1.5 list-disc list-inside text-xs">
            <li>
              <strong>Supabase:</strong> Encrypted authentication, Row-Level Security (RLS) protected PostgreSQL storage, server-side edge functions, and strictly private cloud media buckets (accessible only to your authenticated account via 60-second expiring signed URLs, with hard deletion of both storage files and database rows when removed or replaced) for avatars, progress photos, and Form Lab uploads.
            </li>
            <li>
              <strong>Stripe (including Stripe Managed Payments):</strong> Payment method collection, 7-day free trial billing, recurring monthly subscription billing, tax/VAT handling, receipts, and webhook lifecycle updates.
            </li>
            <li>
              <strong>Google Gemini (Server-Side API):</strong> Encrypted-in-transit AI processing for Coach Kael coaching, 12-week microcycle generation, Form Lab movement analysis, meal photo nutrition estimation, non-medical progress-photo coaching feedback (for eligible 18+ users with explicit consent), and UI label translation. When using an unpaid/free API tier, Google&apos;s applicable free-tier API terms govern Google&apos;s handling of submitted content.
            </li>
            <li>
              <strong>OpenFoodFacts:</strong> Public nutrition database queried strictly by product barcode digits when you scan packaged food barcodes (no name, email, or account identifiers sent).
            </li>
            <li>
              <strong>Resend, Email &amp; Cloud Hosting Infrastructure:</strong> Routing Contact form submissions, password resets, email verifications, and hosting the web application and API endpoints.
            </li>
            <li>
              <strong>Legal Compliance, Safety &amp; Corporate Transitions:</strong> We may disclose necessary records if required by subpoena, court order, or applicable law; to investigate fraud, chargebacks, or security attacks; to enforce our Terms; or as part of a merger, acquisition, or asset transfer where the successor honors equivalent privacy protections.
            </li>
          </ul>
          <p className="text-xs">
            Data may be stored and processed in the United States or other jurisdictions where our cloud infrastructure operates, under standard contractual and encryption safeguards.
          </p>
        </CardContent>
      </Card>

      {/* 5. Cookies, Local Device Storage & Children */}
      <Card className="border-border/80 bg-card/60">
        <CardHeader>
          <CardTitle className="text-lg font-bold">5. Local Device Storage, Cookies, Offline Caching &amp; Age Rules</CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground space-y-2.5 leading-relaxed">
          <p className="text-xs">
            <strong>Strictly Necessary Cookies &amp; Local Browser Storage:</strong> {LEGAL_CONFIG.brandName} uses strictly necessary session cookies alongside browser storage (`localStorage`, `sessionStorage`, `IndexedDB`, and Progressive Web App service-worker caches) to keep you signed in across tabs, preserve theme/language/unit settings, cache your active workout program, logs, nutrition entries, Coach Kael history, and progress-photo thumbnails for fast load speeds and offline training continuity, and sync pending offline edits once reconnected. We do <strong>not</strong> use third-party advertising or cross-site tracking cookies. Signing out or deleting your account clears active local session caches, and you may clear browser storage anytime via your browser settings.
          </p>
          <p className="text-xs">
            <strong>Children Under {LEGAL_CONFIG.minimumAge} (COPPA) &amp; Youth Safeguards:</strong> {LEGAL_CONFIG.brandName} is not directed to children under {LEGAL_CONFIG.minimumAge}, and account creation is strictly blocked for anyone under {LEGAL_CONFIG.minimumAge}. Users aged {LEGAL_CONFIG.minimumAge} to {LEGAL_CONFIG.adultAge - 1} must obtain parent or legal guardian review and permission during onboarding, receive safe minimum daily calorie protections without extreme deficits, and do not have access to AI Progress Photo Analysis (which is restricted to users 18 and older). If you believe a child under {LEGAL_CONFIG.minimumAge} has provided personal data without authorization, contact us immediately and we will promptly delete it.
          </p>
        </CardContent>
      </Card>

      {/* 6. Rights, Retention, Export & Deletion */}
      <Card className="border-border/80 bg-card/60">
        <CardHeader>
          <CardTitle className="text-lg font-bold">6. Your Privacy Rights (GDPR / CCPA / CPRA), Retention, Export &amp; Deletion</CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground space-y-2.5 leading-relaxed">
          <p className="text-xs">
            Depending on where you live (including the EEA, UK, California under CCPA/CPRA, and other US states with consumer privacy or health-privacy laws), you have the right to know what personal information we collect, access and receive a portable copy of your data, request correction of inaccurate profile records, withdraw optional consent, limit sensitive data use, and delete your account and data without discrimination.
          </p>
          <ul className="space-y-1.5 list-disc list-inside text-xs">
            <li>
              <strong>Self-Serve Data Export:</strong> Download a complete machine-readable JSON copy of your profile, consent timestamps, workout programs/logs, nutrition logs, saved meals, weight history, progress photo metadata, Form Lab analyses, and Coach Kael history anytime inside <strong>Settings → Export My Data</strong>.
            </li>
            <li>
              <strong>Self-Serve Permanent Deletion:</strong> Permanently delete your account, cancel active Stripe subscriptions, and wipe associated cloud database rows and uploaded media files anytime inside <strong>Settings → Delete Account</strong> (or delete individual progress photos directly on the Progress Photos page).
            </li>
            <li>
              <strong>Retention Schedule &amp; Security Notices:</strong> We retain your active account data only for as long as your account remains open or as needed to provide the service. Upon account deletion, operational profile, fitness, nutrition, AI chat, and media records are purged from active systems, except minimal billing, tax, chargeback-defense, or anti-fraud audit logs retained only as required or permitted by law. We notify affected users of data security incidents as required by applicable law.
            </li>
          </ul>
          <div className="pt-2 border-t border-border/50 text-xs space-y-1">
            <p>
              <strong>Data Controller:</strong> {LEGAL_CONFIG.entityName} ({LEGAL_CONFIG.mailingAddress})
            </p>
            <p>
              <strong>Privacy &amp; Data Requests:</strong> Contact us via the{' '}
              <Link to="/contact" className="text-primary underline hover:text-primary/80">
                Contact page
              </Link>{' '}
              or email <span className="text-primary font-mono">{LEGAL_CONFIG.contactEmail}</span>. See also our{' '}
              <Link to="/terms" className="text-primary underline hover:text-primary/80">
                Terms of Service
              </Link>
              .
            </p>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
