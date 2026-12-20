import React from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { ShieldAlert, FileText, ArrowLeft } from 'lucide-react';
import { BRAND_LOGO_SRC, handleBrandLogoError } from '@/lib/brandLogo';
import { LEGAL_CONFIG, LEGAL_VERSION } from '@/lib/legalConfig';
import { useIsPublicLayout } from '@/components/layout/PublicPageLayout';

export default function Terms() {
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
          <FileText className="w-3.5 h-3.5" />
          {LEGAL_CONFIG.brandName} Legal
        </div>
        <h1 className="text-3xl font-extrabold tracking-tight font-heading">Terms of Service</h1>
        <p className="text-sm text-muted-foreground">
          Last updated: {LEGAL_CONFIG.lastUpdated} · Version {LEGAL_VERSION}
        </p>
      </div>

      {/* Critical Medical, Data Consent & Arbitration Summary Notice */}
      <Card className="border-amber-500/40 bg-amber-500/5">
        <CardContent className="pt-6 flex gap-4 items-start">
          <ShieldAlert className="w-6 h-6 text-amber-500 shrink-0 mt-0.5" />
          <div className="space-y-1.5">
            <h2 className="font-bold text-sm text-amber-500 uppercase tracking-wide">
              Important Health, Data Processing &amp; Dispute Notice
            </h2>
            <p className="text-xs text-muted-foreground leading-relaxed">
              {LEGAL_CONFIG.brandName}, Coach Kael, and Form Lab provide fitness programming, movement technique cues, and nutritional estimations strictly for informational and athletic purposes. {LEGAL_CONFIG.entityName} is not a licensed medical provider, physician, dietitian, or physical therapist. Always consult a physician before starting or modifying exercise or diet programs. By creating an account or using the platform, you also expressly consent to every data collection, local/cloud storage, AI processing, and service-provider transmission disclosed in our Privacy Policy. PLEASE ALSO NOTE THAT SECTION 9 CONTAINS A BINDING INDIVIDUAL ARBITRATION CLAUSE AND CLASS ACTION WAIVER AFFECTING HOW ALL DISPUTES ARE RESOLVED (WITH A 30-DAY OPT-OUT RIGHT).
            </p>
          </div>
        </CardContent>
      </Card>

      <Card className="border-border/80 bg-card/60">
        <CardHeader>
          <CardTitle className="text-lg font-bold">1. Acceptance of Terms, Informed Data Consent &amp; Age Eligibility</CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground space-y-2.5 leading-relaxed">
          <p>
            These Terms of Service (&quot;Terms&quot;) form a legally binding contract between you and{' '}
            <strong>{LEGAL_CONFIG.entityName}</strong> (&quot;{LEGAL_CONFIG.brandName}&quot;, &quot;we&quot;, &quot;us&quot;, or &quot;our&quot;). By creating an account, checking an acceptance box, completing onboarding, or using any feature of the platform, you agree to these Terms and our{' '}
            <Link to="/privacy" className="text-primary underline hover:text-primary/80">
              Privacy Policy
            </Link>
            , which is incorporated into these Terms by reference.
          </p>
          <p className="text-xs">
            <strong>Informed Consent to All Disclosed Data Uses:</strong> You acknowledge that you have read our{' '}
            <Link to="/privacy" className="text-primary underline hover:text-primary/80">
              Privacy Policy
            </Link>{' '}
            and expressly authorize {LEGAL_CONFIG.entityName} to collect, store in the cloud, cache locally on your device for offline use, and transmit to our named infrastructure, payment, nutrition-lookup, and AI providers (including Supabase, Stripe, Google Gemini, OpenFoodFacts, and email/hosting providers) the profile details, health/injury notes, workout logs, meal logs/photos, barcodes, Form Lab clips, progress photos, and Coach Kael conversations you submit, strictly for the purposes disclosed in the Privacy Policy.
          </p>
          <p className="text-xs">
            <strong>Minimum Age (COPPA) &amp; Feature Age Restrictions:</strong> You must be at least {LEGAL_CONFIG.minimumAge} years old to create an account or use {LEGAL_CONFIG.brandName}. If you are between {LEGAL_CONFIG.minimumAge} and {LEGAL_CONFIG.adultAge - 1} years old (or below the age of majority in your jurisdiction), you represent and warrant that your parent or legal guardian has reviewed these Terms and the Privacy Policy, agreed to them on your behalf, and consented to both your physical training use and the data processing described herein. AI Progress Photo Analysis is strictly restricted to users 18 years of age and older, while minor athletes (13–17) maintain manual photo storage and safe minimum nutrition floors.
          </p>
        </CardContent>
      </Card>

      <Card className="border-border/80 bg-card/60">
        <CardHeader>
          <CardTitle className="text-lg font-bold">2. Assumption of Physical Risk, Health Clearance &amp; Release</CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground space-y-2.5 leading-relaxed">
          <p className="text-xs">
            Strength training, calisthenics, gymnastic skills, weightlifting, and nutritional adjustments involve inherent risks of physical injury, muscle strain, joint stress, cardiovascular events, or death. You voluntarily assume all known and unknown risks arising from your participation in any workout, exercise cue, or nutrition plan generated or displayed by {LEGAL_CONFIG.brandName}.
          </p>
          <p className="text-xs">
            You represent that you have no known medical condition or physician restriction prohibiting physical exertion, that you will clear exercises and loads against your equipment setup and capabilities, and that you will stop immediately if you experience pain, dizziness, chest tightness, or shortness of breath. To the fullest extent permitted by law, you release and discharge {LEGAL_CONFIG.entityName} and its founders, officers, employees, and service providers from all claims arising from physical injury, illness, or training decisions resulting from your use of the platform.
          </p>
        </CardContent>
      </Card>

      <Card className="border-border/80 bg-card/60">
        <CardHeader>
          <CardTitle className="text-lg font-bold">3. Subscription Plans, Trials, Auto-Renewal &amp; Cancellations</CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground space-y-3 leading-relaxed">
          <p>
            {LEGAL_CONFIG.brandName} offers tiered access across Free, Progress, Performance, and Elite plans. Paid subscriptions are billed automatically in advance on a recurring monthly cycle through Stripe.
          </p>
          <ul className="space-y-1.5 list-disc list-inside text-xs">
            <li>
              <strong>Automatic Renewal Disclosure:</strong> Paid plans automatically renew each month at the displayed tier rate until canceled. By confirming checkout, you authorize Stripe and {LEGAL_CONFIG.entityName} to charge your chosen payment method on a recurring monthly basis.
            </li>
            <li>
              <strong>7-Day Free Trial:</strong> Eligible subscribers receive a 7-day free trial ($0 today) once per paid plan tier (Progress, Performance, and Elite — up to one 7-day trial per tier per athlete), after which the regular monthly rate automatically charges unless canceled before the trial ends. Previously used tiers remain ineligible for a second trial, and we verify eligibility using account and Stripe billing records.
            </li>
            <li>
              <strong>Monthly Coach Kael Quotas:</strong> Monthly message allowances scale by tier (Free: 100, Progress: 300, Performance: 800, Elite: 2,000) and reset on the 1st of each calendar month based on your configured timezone.
            </li>
            <li>
              <strong>How to Cancel:</strong> You may cancel anytime directly inside your Athlete Profile (<strong>Manage Plan → Cancel Subscription</strong>). Canceling stops all future recurring charges, immediately ends paid access, and returns your account to the Free baseline plan. Cancel your current plan before subscribing to a different tier to prevent duplicate subscriptions.
            </li>
            <li>
              <strong>Refunds:</strong> Charges already processed for a commenced billing cycle are non-refundable except as required by mandatory consumer protection law.
            </li>
          </ul>
        </CardContent>
      </Card>

      <Card className="border-border/80 bg-card/60">
        <CardHeader>
          <CardTitle className="text-lg font-bold">4. AI Coaching, Computer Vision (Form Lab), Photos &amp; Nutrition Estimations</CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground space-y-2.5 leading-relaxed">
          <p>
            Coach Kael, adaptive 12-week programming, Form Lab video reviews, progress photo feedback, UI translations, and food/barcode scanners rely on probabilistic AI models and external nutritional databases for educational fitness guidance only.
          </p>
          <ul className="space-y-1.5 list-disc list-inside text-xs">
            <li>
              <strong>Verification &amp; Equipment Safety:</strong> AI-generated sets, reps, exercises, substitutions, and loads are informational suggestions only. You must verify safe collar/rack/bar setup, spotters, and appropriate load selection before performing any movement.
            </li>
            <li>
              <strong>Visual Fitness Coaching &amp; Form Metrics:</strong> Posture cues, symmetry observations, alignment scores, rep counts, and hold durations generated from Progress Photos or Form Lab clips are algorithmic fitness observations—not medical diagnoses, body-fat lab measurements, or healthcare advice. Photos submitted for AI feedback are transmitted through our server to Google&apos;s Gemini API and are subject to Google&apos;s applicable API terms (note that unpaid/free Gemini API tiers may allow Google to retain or use submitted content under Google&apos;s terms).
            </li>
            <li>
              <strong>Food Scans, Barcodes &amp; Allergens:</strong> Calorie and macro outputs from meal photos or barcode lookups (including OpenFoodFacts queries) are estimates and may contain omissions or database inaccuracies. Always inspect physical packaging and ingredient labels for allergens, intolerances, or medical dietary requirements.
            </li>
          </ul>
        </CardContent>
      </Card>

      <Card className="border-border/80 bg-card/60">
        <CardHeader>
          <CardTitle className="text-lg font-bold">5. User Content, Acceptable Use &amp; DMCA Policy</CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground space-y-2.5 leading-relaxed">
          <p className="text-xs">
            You retain ownership of videos, photos, logs, nutrition entries, and messages you upload. You grant {LEGAL_CONFIG.entityName} a worldwide, non-exclusive, royalty-free, revocable license solely to host, store, compress, transmit, cache locally/in the cloud, process via our disclosed AI and infrastructure partners, back up, and display your uploads back to you in order to operate, sync, secure, and support your account.
          </p>
          <p className="text-xs">
            You agree not to upload unlawful, non-consensual, harassing, sexually explicit non-fitness, or infringing media; not to submit another person&apos;s private photos/videos without their permission; and not to scrape, reverse-engineer, bypass paywalls or message quotas, abuse trial eligibility, or interfere with platform security.
          </p>
          <p className="text-xs">
            <strong>DMCA Copyright Notice:</strong> If you believe content accessible via the service infringes your copyright, send a written notice under 17 U.S.C. § 512 to{' '}
            <span className="text-primary font-mono">{LEGAL_CONFIG.contactEmail}</span> identifying the copyrighted work, the allegedly infringing material, your contact details, and a good-faith statement under penalty of perjury.
          </p>
        </CardContent>
      </Card>

      <Card className="border-border/80 bg-card/60">
        <CardHeader>
          <CardTitle className="text-lg font-bold">6. Intellectual Property &amp; Indemnification</CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground space-y-2.5 leading-relaxed">
          <p className="text-xs">
            All {LEGAL_CONFIG.brandName} software, trademarks, UI designs, periodization logic, and branding are the exclusive property of {LEGAL_CONFIG.entityName}. We grant you a limited, revocable, non-transferable license for personal, non-commercial use in compliance with these Terms.
          </p>
          <p className="text-xs">
            <strong>Indemnification:</strong> To the fullest extent permitted by law, you agree to indemnify, defend, and hold harmless {LEGAL_CONFIG.entityName} and its founders, officers, employees, contractors, and service providers from all claims, damages, liabilities, penalties, and reasonable legal fees arising out of or relating to: (a) your use or misuse of the platform; (b) your physical training or dietary decisions; (c) media, text, or data you upload (including privacy or IP claims by third parties depicted in your uploads); or (d) your breach of these Terms or applicable law.
          </p>
        </CardContent>
      </Card>

      <Card className="border-border/80 bg-card/60">
        <CardHeader>
          <CardTitle className="text-lg font-bold">7. Disclaimer of Warranties, Data-Use Release &amp; Limitation of Liability</CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground space-y-2.5 leading-relaxed">
          <p className="text-xs">
            THE PLATFORM, ALL AI OUTPUTS, AND ALL NUTRITION OR MOVEMENT ESTIMATIONS ARE PROVIDED &quot;AS IS&quot; AND &quot;AS AVAILABLE&quot; WITHOUT WARRANTIES OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING IMPLIED WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, ACCURACY, CONTINUOUS SYNC AVAILABILITY, OR NON-INFRINGEMENT.
          </p>
          <p className="text-xs">
            <strong>Release Over Disclosed Data Processing:</strong> To the maximum extent permitted by applicable law, you waive and release any claim against {LEGAL_CONFIG.entityName} arising from any data collection, local browser caching, cloud synchronization, AI/vision processing, barcode lookup, or third-party processor transmission that we perform within the scope disclosed in our Privacy Policy and these Terms. Nothing in these Terms waives statutory rights that cannot legally be waived in your jurisdiction.
          </p>
          <p className="text-xs">
            TO THE MAXIMUM EXTENT PERMITTED BY APPLICABLE LAW, {LEGAL_CONFIG.entityName.toUpperCase()} AND ITS FOUNDERS, OFFICERS, EMPLOYEES, AND PROVIDERS SHALL NOT BE LIABLE FOR INDIRECT, INCIDENTAL, SPECIAL, CONSEQUENTIAL, OR PUNITIVE DAMAGES, PHYSICAL INJURIES, ALLERGIC REACTIONS, DATA LOSS, OR THIRD-PARTY CLOUD/AI/PAYMENT OUTAGES. IN ALL EVENTS, OUR AGGREGATE LIABILITY ARISING OUT OF OR RELATING TO THESE TERMS, OUR PRIVACY POLICY, DATA PROCESSING, OR THE SERVICE SHALL NOT EXCEED THE GREATER OF THE TOTAL SUBSCRIPTION FEES YOU PAID TO US IN THE TWELVE (12) MONTHS PRIOR TO THE CLAIM OR ONE HUNDRED U.S. DOLLARS ($100). TO THE EXTENT PERMITTED BY LAW, ANY CLAIM MUST BE BROUGHT WITHIN ONE (1) YEAR AFTER THE CAUSE OF ACTION ACCRUES OR BE PERMANENTLY BARRED.
          </p>
        </CardContent>
      </Card>

      <Card className="border-border/80 bg-card/60">
        <CardHeader>
          <CardTitle className="text-lg font-bold">8. Account Deletion &amp; Data Portability</CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground space-y-2 leading-relaxed">
          <p className="text-xs">
            You may export your personal data in JSON format or permanently delete your account (including canceling active Stripe subscriptions and removing associated cloud records and uploaded media) directly inside <strong>Settings</strong>. We may suspend or terminate accounts that violate these Terms or engage in abusive, unauthorized, or fraudulent billing activity.
          </p>
        </CardContent>
      </Card>

      <Card className="border-border/80 bg-card/60">
        <CardHeader>
          <CardTitle className="text-lg font-bold">9. Dispute Resolution, Binding Arbitration &amp; Class Waiver</CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground space-y-2.5 leading-relaxed">
          <p className="text-xs">
            <strong>Informal Resolution First:</strong> Before initiating formal proceedings regarding any dispute (including privacy, data handling, AI outputs, billing, or injury claims), please email{' '}
            <span className="text-primary font-mono">{LEGAL_CONFIG.contactEmail}</span> with your account email and a detailed description of your concern so we can attempt good-faith resolution within 30 days.
          </p>
          <p className="text-xs">
            <strong>Binding Individual Arbitration &amp; Small-Claims Carveout:</strong> Except for qualifying individual small-claims court actions or claims seeking injunctive relief for intellectual property misuse, any dispute relating to these Terms, our Privacy Policy, your data, or {LEGAL_CONFIG.brandName} will be resolved exclusively by binding individual arbitration administered under the American Arbitration Association (AAA) Consumer Arbitration Rules. <strong>YOU AND WE EACH WAIVE THE RIGHT TO A JURY TRIAL OR TO PARTICIPATE IN A CLASS, COLLECTIVE, MASS, OR REPRESENTATIVE ACTION.</strong>
          </p>
          <p className="text-xs">
            <strong>30-Day Opt-Out Right:</strong> You may opt out of binding arbitration by emailing <span className="text-primary font-mono">{LEGAL_CONFIG.contactEmail}</span> within 30 days of creating your account with your full name, account email, and a clear statement that you opt out of arbitration.
          </p>
          <p className="text-xs">
            <strong>Governing Law &amp; Venue:</strong> Unless prohibited by mandatory local consumer law, these Terms are governed by the laws of {LEGAL_CONFIG.governingLaw}, without regard to conflict-of-law principles, and any permitted court proceedings shall be brought exclusively in {LEGAL_CONFIG.venue}.
          </p>
        </CardContent>
      </Card>

      <Card className="border-border/80 bg-card/60">
        <CardHeader>
          <CardTitle className="text-lg font-bold">10. Changes to Terms, General Provisions &amp; Legal Contact</CardTitle>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground space-y-2 leading-relaxed">
          <p className="text-xs">
            We may update these Terms or our Privacy Policy from time to time by updating the version/date above and providing notice in the app or by email for material changes; continued use after updated Terms take effect constitutes acceptance. If any provision of these Terms is held unenforceable, the remaining provisions stay in full effect. These Terms and our Privacy Policy constitute the entire agreement between you and {LEGAL_CONFIG.entityName}. We are not liable for delays or outages caused by events beyond our reasonable control (force majeure), including upstream cloud, AI, payment, or internet disruptions.
          </p>
          <div className="pt-2 border-t border-border/50 text-xs space-y-1">
            <p>
              <strong>Operator:</strong> {LEGAL_CONFIG.entityName}
            </p>
            <p>
              <strong>Notice Address:</strong> {LEGAL_CONFIG.mailingAddress}
            </p>
            <p>
              <strong>Email / Support:</strong>{' '}
              <span className="text-primary font-mono">{LEGAL_CONFIG.contactEmail}</span> or via our{' '}
              <Link to="/contact" className="text-primary underline hover:text-primary/80">
                Contact page
              </Link>
              .
            </p>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
