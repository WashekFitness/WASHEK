import React from 'react';
import { Link } from 'react-router-dom';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { ShieldCheck, Lock, EyeOff, ArrowLeft } from 'lucide-react';
import { BRAND_LOGO_SRC, handleBrandLogoError } from '@/lib/brandLogo';
import { LEGAL_CONFIG, LEGAL_VERSION } from '@/lib/legalConfig';

export default function Privacy() {
  return (
    <div className="container max-w-4xl mx-auto px-4 py-8 space-y-6">
      <div className="hidden sm:flex items-center gap-3 mb-2">
        <Link
          to="/"
          aria-label="Back to home"
          className="flex items-center justify-center w-10 h-10 -ml-2 rounded-xl text-muted-foreground hover:text-foreground hover:bg-muted/60 active:bg-muted transition-colors"
        >
          <ArrowLeft className="w-5 h-5" />
        </Link>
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

      <Card className="border-border/80 bg-card/60">
        <CardHeader>
          <CardTitle className="text-lg font-bold flex items-center gap-2">
            <Lock className="w-5 h-5 text-primary" />
            1. Information We Collect
          </CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground space-y-3 leading-relaxed">
          <p>
            {LEGAL_CONFIG.entityName} collects only the information necessary to deliver personalized strength programming, AI coaching, nutrition tracking, and account security:
          </p>
          <ul className="space-y-1.5 list-disc list-inside text-xs">
            <li>
              <strong>Account &amp; Consent Records:</strong> Name, email address, hashed authentication credentials, age/onboarding metrics, timestamps of your Terms/Privacy/Health Waiver consents, timezone, language, and unit preferences.
            </li>
            <li>
              <strong>Health, Training &amp; Biometric Inputs:</strong> Training style, fitness goals, injury notes, height, weight check-in history, 12-week workout programs, completed workout logs, movement baselines, and rest-day logs.
            </li>
            <li>
              <strong>Nutrition &amp; Food Scans:</strong> Logged meals, custom/saved meal presets, macro targets, scanned meal photos, and UPC/EAN barcode product lookups.
            </li>
            <li>
              <strong>Form Lab &amp; Progress Photos:</strong> Workout video clips/frames submitted for Form Lab analysis and voluntary compressed progress photos stored securely for your account.
            </li>
            <li>
              <strong>Coach Kael Conversations &amp; Support Inquiries:</strong> Your chat threads with Coach Kael and support messages.
            </li>
            <li>
              <strong>Billing Metadata:</strong> Plan tier, active/trialing/canceled status, and trial eligibility synced from Stripe. We never receive or store raw credit/debit card numbers or CVV codes.
            </li>
          </ul>
        </CardContent>
      </Card>

      <Card className="border-border/80 bg-card/60">
        <CardHeader>
          <CardTitle className="text-lg font-bold flex items-center gap-2">
            <EyeOff className="w-5 h-5 text-primary" />
            2. Legal Bases (GDPR Art. 6 &amp; Art. 9) &amp; AI Handling
          </CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground space-y-2.5 leading-relaxed">
          <p className="text-xs">
            Where GDPR or UK GDPR applies, we process personal data under: (a) <strong>Contract Performance</strong> (operating your account, workout programming, and subscriptions); (b) <strong>Your Explicit Consent (Art. 9(2)(a))</strong> for health-related fitness metrics, injury notes, weight logs, Form Lab clips, and progress photos (which you may withdraw at any time); and (c) <strong>Legitimate Interests &amp; Legal Compliance</strong> (security, fraud prevention, and tax/billing records).
          </p>
          <p className="text-xs">
            When you message Coach Kael, scan food, or analyze Form Lab clips or progress photos, requests are sent over encrypted server endpoints to enterprise AI providers (Google Gemini). Your private workout logs, training videos, chat messages, and progress photos are{' '}
            <strong>never sold, never shared for cross-context behavioral advertising, never published publicly, and never used to train public AI models</strong>.
          </p>
        </CardContent>
      </Card>

      <Card className="border-border/80 bg-card/60">
        <CardHeader>
          <CardTitle className="text-lg font-bold">3. Trusted Service Providers &amp; Data Transfers</CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground space-y-2 leading-relaxed">
          <p>
            We share only the minimum data needed with infrastructure and lookup partners:
          </p>
          <ul className="space-y-1.5 list-disc list-inside text-xs">
            <li><strong>Supabase:</strong> Encrypted authentication, PostgreSQL database storage, and private storage buckets for user media.</li>
            <li><strong>Stripe:</strong> Payment processing, 7-day free trial management, and recurring monthly subscription lifecycle billing.</li>
            <li><strong>Google Gemini (Server-Side AI):</strong> Encrypted AI processing for Coach Kael, Form Lab video reviews, meal analysis, and workout periodization.</li>
            <li><strong>OpenFoodFacts:</strong> Public nutrition database queried strictly by product barcode digits when you scan packaged food barcodes (no personal identifiers sent).</li>
            <li><strong>Email &amp; Hosting Infrastructure:</strong> Password resets, account verification, and Contact form routing.</li>
          </ul>
          <p className="text-xs">
            Data may be processed in the United States or other jurisdictions where our cloud infrastructure operates, under standard contractual and encryption safeguards.
          </p>
        </CardContent>
      </Card>

      <Card className="border-border/80 bg-card/60">
        <CardHeader>
          <CardTitle className="text-lg font-bold">4. Children&apos;s Privacy (COPPA), Cookies &amp; Offline Caching</CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground space-y-2.5 leading-relaxed">
          <p className="text-xs">
            <strong>Children Under {LEGAL_CONFIG.minimumAge}:</strong> {LEGAL_CONFIG.brandName} is not directed to children under {LEGAL_CONFIG.minimumAge}, and we do not knowingly collect personal information from anyone under {LEGAL_CONFIG.minimumAge}. If you believe a child under {LEGAL_CONFIG.minimumAge} provided personal data, contact us immediately and we will promptly delete it.
          </p>
          <p className="text-xs">
            <strong>Cookies &amp; Offline PWA Storage:</strong> We use strictly necessary session cookies and browser storage (no third-party advertising trackers) to keep you signed in and allow offline workout/nutrition access. Signing out or deleting your account clears local session state.
          </p>
        </CardContent>
      </Card>

      <Card className="border-border/80 bg-card/60">
        <CardHeader>
          <CardTitle className="text-lg font-bold">5. Your Privacy Rights (GDPR / CCPA / CPRA), Export &amp; Deletion</CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground space-y-2.5 leading-relaxed">
          <p className="text-xs">
            Depending on your jurisdiction (including the EEA, UK, California under CCPA/CPRA, and other US states), you have the right to know, access, receive a portable copy of, correct, limit sensitive data use, and delete your personal information without discrimination. <strong>We do not &quot;sell&quot; or &quot;share&quot; your personal information</strong> for monetary consideration or targeted cross-site advertising.
          </p>
          <ul className="space-y-1.5 list-disc list-inside text-xs">
            <li>
              <strong>Export Your Data:</strong> Download a complete machine-readable JSON copy of your profile, workout logs, nutrition logs, progress metadata, and Coach Kael history anytime inside <strong>Settings → Export My Data</strong>.
            </li>
            <li>
              <strong>Permanent Deletion:</strong> Permanently delete your account, cancel any active Stripe subscription, and wipe associated cloud database records and uploaded photos/videos anytime inside <strong>Settings → Delete Account</strong>.
            </li>
            <li>
              <strong>Retention &amp; Incident Notice:</strong> We retain account records while your account is active (and delete upon account deletion, except minimal legally mandated billing/tax audit records) and notify affected users of security incidents as required by law.
            </li>
          </ul>
          <div className="pt-2 border-t border-border/50 text-xs space-y-1">
            <p>
              <strong>Data Controller:</strong> {LEGAL_CONFIG.entityName} ({LEGAL_CONFIG.mailingAddress})
            </p>
            <p>
              <strong>Privacy Requests:</strong> Contact us via the{' '}
              <Link to="/contact" className="text-primary underline hover:text-primary/80">
                Contact form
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


