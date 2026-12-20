import express from 'express';
import path from 'path';
import fs from 'fs';
import os from 'os';
import crypto from 'crypto';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { createClient } from '@supabase/supabase-js';

// Load local .env / .env.local files into process.env for any variables not already set by the host environment
for (const envFile of ['.env.local', '.env']) {
  try {
    const envPath = path.join(process.cwd(), envFile);
    if (fs.existsSync(envPath)) {
      const content = fs.readFileSync(envPath, 'utf-8');
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const eqIdx = line.indexOf('=');
        if (eqIdx <= 0) continue;
        const key = line.slice(0, eqIdx).trim();
        let val = line.slice(eqIdx + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
          val = val.slice(1, -1);
        }
        if (key && !process.env[key]) {
          process.env[key] = val;
        }
      }
    }
  } catch {
    // ignore local env file read errors
  }
}

const app = express();
// Parse CLI flags and environment variables for port and host
const args = process.argv.slice(2);
function parseArg(flag: string): string | null {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === flag && args[i + 1] && !args[i + 1].startsWith('-')) {
      return args[i + 1];
    }
    if (args[i].startsWith(flag + '=')) {
      return args[i].slice(flag.length + 1);
    }
  }
  return null;
}

const cliPort = parseArg('--port') || parseArg('-p');
const cliHost = parseArg('--host') || parseArg('-h');
const isBundledProd =
  typeof __filename !== 'undefined' && __filename.endsWith('.cjs');
const isDevSandboxHost =
  Boolean(process.env.K_SERVICE && process.env.K_SERVICE.startsWith('ais-dev-'));
const isExplicitDev =
  process.env.npm_lifecycle_event === 'dev' ||
  (process.env.NODE_ENV === 'development' &&
    process.env.npm_lifecycle_event !== 'start' &&
    !isBundledProd &&
    (isDevSandboxHost || !process.env.K_SERVICE));
const isProdRuntime =
  !isExplicitDev &&
  (process.env.NODE_ENV === 'production' ||
    process.env.npm_lifecycle_event === 'start' ||
    isBundledProd ||
    Boolean(process.env.K_SERVICE || process.env.K_REVISION || process.env.CLOUD_RUN_JOB) ||
    !process.env.NODE_ENV);
const PORT = parseInt(
  cliPort ||
    (isProdRuntime ? process.env.PORT : '') ||
    '3000',
  10
);
const HOST = cliHost || process.env.HOST || '0.0.0.0';

// Body parsers with generous limits + rawBody capture for Stripe webhook signature verification
app.use(
  express.json({
    limit: '50mb',
    verify: (req: any, _res, buf) => {
      req.rawBody = buf.toString('utf8');
    },
  })
);
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Supabase configuration for backend authorization and quota enforcement
const SUPABASE_URL =
  process.env.SUPABASE_URL && !process.env.SUPABASE_URL.includes('YOUR_PROJECT_REF')
    ? process.env.SUPABASE_URL
    : process.env.VITE_SUPABASE_URL && !process.env.VITE_SUPABASE_URL.includes('YOUR_PROJECT_REF')
      ? process.env.VITE_SUPABASE_URL
      : 'https://edvvwnaxmjuvwnxineph.supabase.co';

const SUPABASE_ANON_KEY =
  process.env.SUPABASE_ANON_KEY && !process.env.SUPABASE_ANON_KEY.includes('YOUR_')
    ? process.env.SUPABASE_ANON_KEY
    : process.env.VITE_SUPABASE_ANON_KEY && !process.env.VITE_SUPABASE_ANON_KEY.includes('YOUR_')
      ? process.env.VITE_SUPABASE_ANON_KEY
      : 'sb_publishable_hR5RWMT6qfPKbONf3G783A_Log5r61I';

// Stateless Supabase client instance so Node never mutates or rotates browser auth sessions
const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
  },
});

function createStatelessSupabase(accessToken?: string) {
  return createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
    ...(accessToken
      ? { global: { headers: { Authorization: `Bearer ${accessToken}` } } }
      : {}),
  });
}

function isValidUUID(val: any): boolean {
  return (
    typeof val === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(val.trim())
  );
}

// Lazy initialization of the Google Gemini AI client
let aiClient: GoogleGenAI | null = null;
let aiClientKey = '';
let hydrogenDailyExhaustedUntil = 0;

function classifyGeminiAuthOrPermissionError(msg: string, errObj?: any) {
  const m = String(msg || '').toLowerCase();
  const isMissingKey =
    errObj?.errorCode === 'GEMINI_API_KEY_MISSING' ||
    m.includes('gemini_api_key is not configured') ||
    m.includes('api key must be set');
  const isInvalidKey =
    errObj?.errorCode === 'GEMINI_API_KEY_INVALID' ||
    m.includes('api_key_invalid') ||
    m.includes('api key not valid') ||
    m.includes('invalid api key') ||
    m.includes('api key expired');
  const isPermissionDenied =
    errObj?.errorCode === 'GEMINI_PERMISSION_DENIED' ||
    m.includes('permission_denied') ||
    m.includes('permission denied') ||
    m.includes('access_denied') ||
    m.includes('"code":403') ||
    Number(errObj?.status) === 403;

  if (isMissingKey) {
    return {
      isAuthConfigError: true,
      errorCode: 'GEMINI_API_KEY_MISSING',
      userMessage:
        'Gemini API key is not configured on the server. Please check or select a valid GEMINI_API_KEY in Settings > Secrets.',
    };
  }
  if (isInvalidKey) {
    return {
      isAuthConfigError: true,
      errorCode: 'GEMINI_API_KEY_INVALID',
      userMessage:
        'Gemini API key is invalid or expired. Please check or select a valid GEMINI_API_KEY in Settings > Secrets.',
    };
  }
  if (isPermissionDenied) {
    return {
      isAuthConfigError: true,
      errorCode: 'GEMINI_PERMISSION_DENIED',
      userMessage:
        'Gemini API permission denied (403). Please check or select a valid GEMINI_API_KEY with the Generative Language API enabled in Settings > Secrets.',
    };
  }
  return {
    isAuthConfigError: false,
    errorCode: '',
    userMessage: '',
  };
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = String(process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    const missingErr: any = new Error(
      'GEMINI_API_KEY is not configured on the server. Please check or select a valid API key in Settings > Secrets.'
    );
    missingErr.errorCode = 'GEMINI_API_KEY_MISSING';
    missingErr.statusCode = 500;
    throw missingErr;
  }
  if (!aiClient || aiClientKey !== apiKey) {
    aiClientKey = apiKey;
    aiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return aiClient;
}

// ------------------------------------------------------------
// STRIPE BILLING CONFIGURATION & SERVER HELPERS
// ------------------------------------------------------------

type PaidPlanKey = 'progress' | 'performance' | 'elite';

const STRIPE_PRICE_IDS: Record<PaidPlanKey, string> = {
  progress: 'price_1TTYrbRuQpZftYKRoSyLbQ0c',
  performance: 'price_1TTYs8RuQpZftYKR8ZzpNg7x',
  elite: 'price_1UMu52RuQpZftYKRmxHnmglG',
};

const STRIPE_PRICE_TO_PLAN: Record<string, PaidPlanKey> = {
  price_1TTYrbRuQpZftYKRoSyLbQ0c: 'progress',
  price_1TTYs8RuQpZftYKR8ZzpNg7x: 'performance',
  price_1UMu52RuQpZftYKRmxHnmglG: 'elite',
  price_1TTYsWRuQpZftYKRKIm8V10E: 'elite',
};

const STRIPE_DEFAULT_CATALOG: Record<
  PaidPlanKey,
  { priceId: string; unitAmountCents: number; currencyCode: string; formattedTotal: string }
> = {
  progress: {
    priceId: STRIPE_PRICE_IDS.progress,
    unitAmountCents: 999,
    currencyCode: 'USD',
    formattedTotal: '$9.99',
  },
  performance: {
    priceId: STRIPE_PRICE_IDS.performance,
    unitAmountCents: 1799,
    currencyCode: 'USD',
    formattedTotal: '$17.99',
  },
  elite: {
    priceId: STRIPE_PRICE_IDS.elite,
    unitAmountCents: 3499,
    currencyCode: 'USD',
    formattedTotal: '$34.99',
  },
};

const STRIPE_PAYMENT_LINKS: Record<PaidPlanKey, string> = {
  progress: 'https://buy.stripe.com/test_9B67sNcsOaiW1ETgLtg3603',
  performance: 'https://buy.stripe.com/test_8x23cx50m9eS97l52Lg3605',
  elite: 'https://buy.stripe.com/test_28E3cxboK2Qu3N1cvdg3604',
};

function toDeterministicUuid(input: string): string {
  const hex = crypto.createHash('sha256').update(String(input)).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function buildStripePaymentLinkUrl(plan: PaidPlanKey, userId?: string, email?: string): string {
  const base = STRIPE_PAYMENT_LINKS[plan];
  if (!base) return '';
  try {
    const url = new URL(base);
    if (userId) url.searchParams.set('client_reference_id', String(userId).trim());
    if (email) url.searchParams.set('prefilled_email', String(email).trim().toLowerCase());
    return url.toString();
  } catch {
    return base;
  }
}

interface PendingCheckoutRecord {
  plan: string;
  userId?: string;
  email?: string;
  sessionId?: string | null;
  trial?: boolean;
  serverSessionToken?: string;
  refreshToken?: string;
  timestamp: number;
}

interface ConfirmedRedirectRecord {
  plan: string;
  status: string;
  verifiedBy?: string;
  timestamp: number;
}

const PENDING_CHECKOUT_TTL_MS = 30 * 60 * 1000;
const CONFIRMED_REDIRECT_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days retention
const pendingCheckouts = new Map<string, PendingCheckoutRecord>();
const confirmedRedirectSubscriptions = new Map<string, ConfirmedRedirectRecord>();
const CONFIRMED_SUBSCRIPTIONS_FILE = path.join(os.tmpdir(), '.washek_confirmed_subscriptions.json');

try {
  if (fs.existsSync(CONFIRMED_SUBSCRIPTIONS_FILE)) {
    const raw = fs.readFileSync(CONFIRMED_SUBSCRIPTIONS_FILE, 'utf-8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      for (const [k, v] of Object.entries(parsed)) {
        const rec = v as ConfirmedRedirectRecord;
        if (rec?.plan && rec?.timestamp && Date.now() - Number(rec.timestamp) <= CONFIRMED_REDIRECT_TTL_MS) {
          confirmedRedirectSubscriptions.set(k, rec);
        }
      }
    }
  }
} catch (e) {
  console.debug('[Stripe] Confirmed subscriptions init note:', e);
}

function persistConfirmedSubscriptionsToDisk() {
  try {
    const obj: Record<string, ConfirmedRedirectRecord> = {};
    for (const [k, v] of confirmedRedirectSubscriptions.entries()) {
      if (v && Date.now() - Number(v.timestamp || 0) <= CONFIRMED_REDIRECT_TTL_MS) {
        obj[k] = v;
      }
    }
    fs.writeFileSync(CONFIRMED_SUBSCRIPTIONS_FILE, JSON.stringify(obj, null, 2), 'utf-8');
  } catch {
    // ignore disk persistence note
  }
}

interface KaelUsageDiskRecord {
  used: number;
  monthKey: string;
  updatedAt: number;
}

const kaelUsageDiskStore = new Map<string, KaelUsageDiskRecord>();
const KAEL_USAGE_FILE = path.join(os.tmpdir(), '.washek_kael_usage.json');

try {
  if (fs.existsSync(KAEL_USAGE_FILE)) {
    const raw = fs.readFileSync(KAEL_USAGE_FILE, 'utf-8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      for (const [k, v] of Object.entries(parsed)) {
        const rec = v as KaelUsageDiskRecord;
        if (rec && /^\d{4}-\d{2}$/.test(String(rec.monthKey || '')) && typeof rec.used === 'number') {
          kaelUsageDiskStore.set(k, {
            used: Math.max(0, Number(rec.used)),
            monthKey: String(rec.monthKey),
            updatedAt: Number(rec.updatedAt || Date.now()),
          });
        }
      }
    }
  }
} catch (e) {
  console.debug('[Kael] Disk usage init note:', e);
}

function persistKaelUsageToDisk() {
  try {
    const obj: Record<string, KaelUsageDiskRecord> = {};
    for (const [k, v] of kaelUsageDiskStore.entries()) {
      if (v && /^\d{4}-\d{2}$/.test(v.monthKey)) {
        obj[k] = v;
      }
    }
    fs.writeFileSync(KAEL_USAGE_FILE, JSON.stringify(obj, null, 2), 'utf-8');
  } catch {
    // ignore disk persistence note
  }
}

function getStoredKaelMonthlyCount(
  userId?: string | null,
  email?: string | null,
  currentMonthKey?: string | null
): number {
  if (!currentMonthKey || !/^\d{4}-\d{2}$/.test(currentMonthKey)) return 0;
  const cleanUid = userId && userId !== 'guest' ? `uid:${String(userId).trim()}` : '';
  const cleanEmail = email ? `email:${String(email).toLowerCase().trim()}` : '';
  let maxUsed = 0;
  for (const key of [cleanUid, cleanEmail]) {
    if (!key) continue;
    const rec = kaelUsageDiskStore.get(key);
    if (rec && rec.monthKey === currentMonthKey && typeof rec.used === 'number') {
      maxUsed = Math.max(maxUsed, rec.used);
    }
  }
  return maxUsed;
}

function recordStoredKaelMonthlyCount(
  userId?: string | null,
  email?: string | null,
  monthKey?: string | null,
  used?: number
): number {
  const cleanMonth = String(monthKey || '').trim();
  if (!/^\d{4}-\d{2}$/.test(cleanMonth)) return Math.max(0, Number(used || 0));
  const cleanUid = userId && userId !== 'guest' ? `uid:${String(userId).trim()}` : '';
  const cleanEmail = email ? `email:${String(email).toLowerCase().trim()}` : '';
  const existingForMonth = getStoredKaelMonthlyCount(userId, email, cleanMonth);
  const finalUsed = Math.max(existingForMonth, Math.max(0, Number(used || 0)));
  const entry: KaelUsageDiskRecord = {
    used: finalUsed,
    monthKey: cleanMonth,
    updatedAt: Date.now(),
  };
  let changed = false;
  for (const key of [cleanUid, cleanEmail]) {
    if (!key) continue;
    const prev = kaelUsageDiskStore.get(key);
    if (!prev || prev.monthKey !== cleanMonth || prev.used !== finalUsed) {
      kaelUsageDiskStore.set(key, entry);
      changed = true;
    }
  }
  if (changed) {
    persistKaelUsageToDisk();
  }
  return finalUsed;
}

function recordPendingCheckoutEntry(entry: PendingCheckoutRecord) {
  if (!entry?.plan) return;
  if (entry.userId) pendingCheckouts.set(entry.userId, entry);
  if (entry.email) pendingCheckouts.set(entry.email.toLowerCase().trim(), entry);
  pendingCheckouts.set('latest', entry);
}

function clearPendingCheckoutForUser(userId?: string | null, email?: string | null) {
  const cleanUid = userId ? String(userId).trim() : '';
  const cleanEmail = email ? String(email).toLowerCase().trim() : '';
  if (cleanUid) pendingCheckouts.delete(cleanUid);
  if (cleanEmail) pendingCheckouts.delete(cleanEmail);
  const latest = pendingCheckouts.get('latest');
  if (
    !latest ||
    (!cleanUid && !cleanEmail) ||
    (cleanUid && latest.userId === cleanUid) ||
    (cleanEmail && latest.email?.toLowerCase().trim() === cleanEmail)
  ) {
    pendingCheckouts.delete('latest');
  }
}

function getFreshPendingCheckoutEntry(userId?: string, email?: string): PendingCheckoutRecord | null {
  const cleanUid = userId ? String(userId).trim() : '';
  const cleanEmail = email ? String(email).toLowerCase().trim() : '';
  const candidates = [
    cleanUid ? pendingCheckouts.get(cleanUid) : undefined,
    cleanEmail ? pendingCheckouts.get(cleanEmail) : undefined,
    pendingCheckouts.get('latest'),
  ];
  for (const c of candidates) {
    if (c && Date.now() - c.timestamp <= PENDING_CHECKOUT_TTL_MS) {
      return c;
    }
  }
  return null;
}

function getConfirmedRedirectRecord(
  userId?: string | null,
  email?: string | null,
  cancelledAtIso?: string | null
): ConfirmedRedirectRecord | null {
  const cleanUid = userId ? String(userId).trim() : '';
  const cleanEmail = email ? String(email).toLowerCase().trim() : '';
  const rec =
    (cleanUid && confirmedRedirectSubscriptions.get(cleanUid)) ||
    (cleanEmail && confirmedRedirectSubscriptions.get(cleanEmail)) ||
    null;
  if (!rec) return null;

  const cancelMs = cancelledAtIso ? Date.parse(String(cancelledAtIso)) : 0;
  const isExpired = Date.now() - rec.timestamp > CONFIRMED_REDIRECT_TTL_MS;
  const isSupersededByCancel = Number.isFinite(cancelMs) && cancelMs > 0 && cancelMs > rec.timestamp;

  if (isExpired || isSupersededByCancel) {
    if (cleanUid) confirmedRedirectSubscriptions.delete(cleanUid);
    if (cleanEmail) confirmedRedirectSubscriptions.delete(cleanEmail);
    persistConfirmedSubscriptionsToDisk();
    return null;
  }

  return rec;
}

function getConfirmedRedirectEntitlement(
  userId?: string | null,
  email?: string | null,
  cancelledAtIso?: string | null
): string | null {
  const rec = getConfirmedRedirectRecord(userId, email, cancelledAtIso);
  return rec?.plan || null;
}

function recordConfirmedRedirectSubscription(params: {
  userId?: string | null;
  email?: string | null;
  plan: string;
  status?: string;
  verifiedBy?: string;
}) {
  const cleanPlan = String(params.plan || '').toLowerCase().trim();
  if (!['progress', 'performance', 'elite'].includes(cleanPlan)) return;
  const cleanUid = params.userId ? String(params.userId).trim() : '';
  const cleanEmail = params.email ? String(params.email).toLowerCase().trim() : '';
  const cleanStatus = String(params.status || 'active').toLowerCase().trim();
  const effectiveStatus = ['active', 'trialing', 'past_due'].includes(cleanStatus)
    ? cleanStatus
    : 'active';
  const entry: ConfirmedRedirectRecord = {
    plan: cleanPlan,
    status: effectiveStatus,
    verifiedBy: String(params.verifiedBy || 'stripe_verify'),
    timestamp: Date.now(),
  };
  if (cleanUid) confirmedRedirectSubscriptions.set(cleanUid, entry);
  if (cleanEmail) confirmedRedirectSubscriptions.set(cleanEmail, entry);
  persistConfirmedSubscriptionsToDisk();
}

function clearCheckoutEntitlementsForUser(userId?: string | null, email?: string | null) {
  const cleanUid = userId ? String(userId).trim() : '';
  const cleanEmail = email ? String(email).toLowerCase().trim() : '';
  if (cleanUid) {
    pendingCheckouts.delete(cleanUid);
    confirmedRedirectSubscriptions.delete(cleanUid);
  }
  if (cleanEmail) {
    pendingCheckouts.delete(cleanEmail);
    confirmedRedirectSubscriptions.delete(cleanEmail);
  }
  pendingCheckouts.delete('latest');
  persistConfirmedSubscriptionsToDisk();
}

function getServiceRoleSupabase() {
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SERVICE_ROLE_KEY || '').trim();
  if (!serviceKey) return null;
  return createClient(SUPABASE_URL, serviceKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

function getServerStripeConfig() {
  const secretKey = String(process.env.STRIPE_SECRET_KEY || '').trim();
  const webhookSecret = String(process.env.STRIPE_WEBHOOK_SECRET || '').trim();
  const appUrl = String(process.env.APP_URL || '').trim();
  return {
    configured: Boolean(secretKey),
    secretKey,
    webhookSecret,
    appUrl,
  };
}

async function sendGracePeriodStartedEmail({
  toEmail,
  fullName,
  plan,
  graceUntilIso,
  appUrl,
}: {
  toEmail?: string | null;
  fullName?: string | null;
  plan: string;
  graceUntilIso: string;
  appUrl?: string | null;
}) {
  try {
    const resendApiKey = String(process.env.RESEND_API_KEY || '').trim();
    if (!resendApiKey || resendApiKey.includes('YOUR_')) {
      console.warn('[WASHEK GRACE EMAIL] RESEND_API_KEY not configured; skipping grace-period notification.');
      return;
    }

    const recipient = String(toEmail || '').trim();
    if (!recipient) {
      console.warn('[WASHEK GRACE EMAIL] No recipient email available for grace-period notification.');
      return;
    }

    const fromAddress =
      String(process.env.CONTACT_FROM_EMAIL || '').trim() ||
      String(process.env.CONTACT_EMAIL_FROM || '').trim() ||
      'WASHEK <onboarding@resend.dev>';
    const cleanAppUrl = String(appUrl || '').trim().replace(/\/+$/, '');
    const profileUrl = cleanAppUrl ? `${cleanAppUrl}/profile` : '';
    const normPlan = String(plan || '').trim().toLowerCase();
    const planLabel = normPlan ? normPlan.charAt(0).toUpperCase() + normPlan.slice(1) : 'paid';
    const deadlineDate = new Date(graceUntilIso);
    const formattedDeadline = Number.isFinite(deadlineDate.getTime())
      ? `${deadlineDate.toUTCString().replace('GMT', 'UTC')}`
      : '3 days from now';

    const greetingText = fullName ? `Hi ${String(fullName).trim()},` : 'Hi,';
    const safeGreeting = escapeEmailHtml(greetingText);
    const safePlanLabel = escapeEmailHtml(planLabel);
    const safeDeadline = escapeEmailHtml(formattedDeadline);
    const safeProfileUrl = profileUrl ? escapeEmailHtml(profileUrl) : '';

    const subject = 'Action needed: Your WASHEK subscription payment failed';
    const text = [
      greetingText,
      '',
      `We weren't able to process your latest payment for your WASHEK ${planLabel} subscription.`,
      '',
      `Your account is now in a 3-day grace period so you can update your payment method without losing progress. Your paid access remains active until ${formattedDeadline}.`,
      '',
      'If payment is not updated by then, your account will automatically move back to the Free plan and your subscription will be canceled so you will not be charged again after losing access.',
      '',
      profileUrl
        ? `Update your payment method here: ${profileUrl}`
        : 'To update your payment method, open WASHEK and go to your Athlete Profile → Manage Plan.',
      '',
      'If you have any questions, reply to this email or contact washekfitness@gmail.com.',
      '',
      '— WASHEK',
    ].join('\n');

    const html = `
      <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #111; max-width: 560px;">
        <h2 style="color: #0f172a; margin-bottom: 12px;">Action needed: Payment failed</h2>
        <p>${safeGreeting}</p>
        <p>We weren&apos;t able to process your latest payment for your <strong>WASHEK ${safePlanLabel}</strong> subscription.</p>
        <p>Your account is now in a <strong>3-day grace period</strong> so you can update your payment method without interruption. Paid access stays active until <strong>${safeDeadline}</strong>.</p>
        <p>If payment is not updated by then, your account will automatically return to the Free plan and your subscription will be canceled so you won&apos;t be charged again after losing access.</p>
        ${safeProfileUrl
          ? `<p style="margin: 20px 0;"><a href="${safeProfileUrl}" style="background: #2563eb; color: #fff; text-decoration: none; padding: 10px 18px; border-radius: 8px; display: inline-block; font-weight: 600;">Update Payment Method</a></p>`
          : `<p>Open WASHEK and go to <strong>Athlete Profile → Manage Plan</strong> to update your payment method.</p>`}
        <p style="font-size: 13px; color: #475569;">Need help? Reply to this email or contact <a href="mailto:washekfitness@gmail.com">washekfitness@gmail.com</a>.</p>
        <p style="font-size: 13px; color: #475569;">— WASHEK</p>
      </div>
    `;

    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: fromAddress,
        to: [recipient],
        reply_to: 'washekfitness@gmail.com',
        subject,
        text,
        html,
      }),
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      console.error('[WASHEK GRACE EMAIL] Resend error:', res.status, errBody);
    } else {
      console.log('[WASHEK GRACE EMAIL] Sent grace-period notice to:', recipient);
    }
  } catch (error: any) {
    console.error('[WASHEK GRACE EMAIL] Failed to send grace-period notification:', error?.message || error);
  }
}

const STRIPE_MANAGED_PAYMENTS_API_VERSION = '2026-04-22.dahlia';
const STRIPE_MANAGED_PAYMENTS_FALLBACK_VERSIONS = ['2026-03-25.preview', '2025-03-31.basil'] as const;

async function stripeApiRequest(
  stripePath: string,
  secretKey: string,
  options: { method?: string; body?: URLSearchParams; stripeVersion?: string } = {}
) {
  const controller = new AbortController();
  const timerId = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch(`https://api.stripe.com/v1/${stripePath}`, {
      method: options.method || 'GET',
      headers: {
        Authorization: `Bearer ${secretKey}`,
        'Stripe-Version': options.stripeVersion || STRIPE_MANAGED_PAYMENTS_API_VERSION,
        ...(options.body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      },
      ...(options.body ? { body: options.body } : {}),
      signal: controller.signal,
    });

    const rawText = await response.text();
    let parsed: any = null;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = { raw: rawText };
    }

    if (!response.ok) {
      const err = new Error(parsed?.error?.message || `Stripe API error (${response.status})`);
      (err as any).status = response.status;
      (err as any).stripeCode = parsed?.error?.code;
      throw err;
    }

    return parsed;
  } finally {
    clearTimeout(timerId);
  }
}

function formatStripeAmount(unitAmountCents: number, currency = 'usd'): string {
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: String(currency || 'usd').toUpperCase(),
    }).format(unitAmountCents / 100);
  } catch {
    return `$${(unitAmountCents / 100).toFixed(2)}`;
  }
}

function mapStripePlan(params: {
  metadataPlan?: any;
  priceId?: string | null;
  unitAmountCents?: number | null;
}): PaidPlanKey | null {
  const metaPlan = String(params.metadataPlan || '').toLowerCase().trim();
  if (metaPlan === 'progress' || metaPlan === 'performance' || metaPlan === 'elite') {
    return metaPlan;
  }
  if (params.priceId && STRIPE_PRICE_TO_PLAN[params.priceId]) {
    return STRIPE_PRICE_TO_PLAN[params.priceId];
  }
  if (params.unitAmountCents === 999) return 'progress';
  if (params.unitAmountCents === 1799) return 'performance';
  if (params.unitAmountCents === 3499) return 'elite';
  return null;
}

function getTrialFieldForPlan(plan: PaidPlanKey): 'trial_used_progress' | 'trial_used_performance' | 'trial_used_elite' {
  if (plan === 'performance') return 'trial_used_performance';
  if (plan === 'elite') return 'trial_used_elite';
  return 'trial_used_progress';
}

async function resolveTrialUsedByPlanServer(params: {
  profile: any;
  cfg: ReturnType<typeof getServerStripeConfig>;
  email?: string | null;
}): Promise<Record<PaidPlanKey, boolean>> {
  const { profile, cfg, email } = params;
  const profilePlan = String(profile?.subscription_plan || '').toLowerCase().trim();
  const profilePricePlan = profile?.stripe_price_id ? STRIPE_PRICE_TO_PLAN[String(profile.stripe_price_id)] : undefined;

  const used: Record<PaidPlanKey, boolean> = {
    progress: Boolean(
      profile?.trial_used_progress || profilePlan === 'progress' || profilePricePlan === 'progress'
    ),
    performance: Boolean(
      profile?.trial_used_performance || profilePlan === 'performance' || profilePricePlan === 'performance'
    ),
    elite: Boolean(
      profile?.trial_used_elite || profilePlan === 'elite' || profilePricePlan === 'elite'
    ),
  };

  const customerId = profile?.stripe_customer_id ? String(profile.stripe_customer_id).trim() : '';
  const hasPriorBillingSignal = Boolean(
    customerId ||
      profile?.stripe_subscription_id ||
      profile?.has_used_trial ||
      profile?.trial_used ||
      profile?.subscription_status === 'canceled'
  );

  if (!cfg.configured || !hasPriorBillingSignal) {
    return used;
  }

  const candidateCustomerIds = new Set<string>();
  if (customerId && customerId.startsWith('cus_')) {
    candidateCustomerIds.add(customerId);
  }

  const cleanEmail = String(email || profile?.email || '').toLowerCase().trim();
  if (candidateCustomerIds.size === 0 && cleanEmail) {
    try {
      const listRes = await stripeApiRequest(
        `customers?email=${encodeURIComponent(cleanEmail)}&limit=10`,
        cfg.secretKey
      );
      for (const c of listRes?.data || []) {
        if (c?.id && !c.deleted) candidateCustomerIds.add(c.id);
      }
    } catch {
      // ignore
    }
  }

  for (const cid of candidateCustomerIds) {
    try {
      const subsRes = await stripeApiRequest(
        `subscriptions?customer=${encodeURIComponent(cid)}&status=all&limit=100`,
        cfg.secretKey
      );
      for (const sub of subsRes?.data || []) {
        const priceItem = sub?.items?.data?.[0]?.price;
        const p = mapStripePlan({
          metadataPlan: sub?.metadata?.plan,
          priceId: typeof priceItem === 'string' ? priceItem : priceItem?.id || null,
          unitAmountCents: priceItem?.unit_amount ?? null,
        });
        if (p) used[p] = true;
      }
    } catch {
      // ignore per-customer lookup note
    }
  }

  return used;
}

let cachedStripePrices: {
  fetchedAt: number;
  pricesByTier: Record<PaidPlanKey, { priceId: string; unitAmountCents: number; currencyCode: string; formattedTotal: string }>;
} | null = null;

async function updateProfileSubscriptionSafely(
  dbClient: any,
  userId: string,
  basePatch: Record<string, any>,
  extendedPatch: Record<string, any>
) {
  if (!dbClient || !userId || !isValidUUID(userId)) return;
  const attemptPatch: Record<string, any> = { ...basePatch, ...extendedPatch };
  for (let i = 0; i < 8; i++) {
    try {
      const { error } = await dbClient
        .from('profiles')
        .update(attemptPatch)
        .eq('id', userId);
      if (!error) return;
      if (error.code === '42703' || /column .* does not exist/i.test(String(error.message || ''))) {
        const unknownCol = extractServerUnknownColumn(error);
        if (unknownCol && Object.prototype.hasOwnProperty.call(attemptPatch, unknownCol)) {
          delete attemptPatch[unknownCol];
          continue;
        }
        break;
      }
      return;
    } catch {
      break;
    }
  }
  try {
    await dbClient.from('profiles').update(basePatch).eq('id', userId);
  } catch {
    // ignore fallback failure
  }
}

function verifyStripeWebhookSignature(rawBody: string, signatureHeader: string, secret: string): boolean {
  if (!rawBody || !signatureHeader || !secret) return false;
  try {
    const parts = signatureHeader.split(',').map((s) => s.trim());
    let timestamp = '';
    const v1Signatures: string[] = [];
    for (const part of parts) {
      const idx = part.indexOf('=');
      if (idx <= 0) continue;
      const key = part.slice(0, idx).trim();
      const val = part.slice(idx + 1).trim();
      if (key === 't') timestamp = val;
      if (key === 'v1' && val) v1Signatures.push(val);
    }

    if (!timestamp || v1Signatures.length === 0) return false;
    const tsNum = Number(timestamp);
    if (!Number.isFinite(tsNum) || Math.abs(Math.floor(Date.now() / 1000) - tsNum) > 300) {
      return false;
    }

    const signedPayload = `${timestamp}.${rawBody}`;
    const expectedHex = crypto.createHmac('sha256', secret).update(signedPayload, 'utf8').digest('hex');
    const expectedBuf = Buffer.from(expectedHex, 'hex');

    return v1Signatures.some((sigHex) => {
      try {
        const providedBuf = Buffer.from(sigHex, 'hex');
        return providedBuf.length === expectedBuf.length && crypto.timingSafeEqual(providedBuf, expectedBuf);
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
}

// ------------------------------------------------------------
// STRIPE API ROUTES
// ------------------------------------------------------------

app.get('/api/stripe/prices', async (_req, res) => {
  try {
    const cfg = getServerStripeConfig();
    if (!cfg.configured) {
      return res.json({
        success: true,
        source: 'catalog',
        currencyCode: 'USD',
        pricesByTier: STRIPE_DEFAULT_CATALOG,
      });
    }

    if (cachedStripePrices && Date.now() - cachedStripePrices.fetchedAt < 5 * 60 * 1000) {
      return res.json({
        success: true,
        source: 'stripe_cache',
        currencyCode: 'USD',
        pricesByTier: cachedStripePrices.pricesByTier,
      });
    }

    const nextPrices = { ...STRIPE_DEFAULT_CATALOG };
    await Promise.all(
      (['progress', 'performance', 'elite'] as const).map(async (tier) => {
        try {
          const priceObj = await stripeApiRequest(
            `prices/${encodeURIComponent(STRIPE_PRICE_IDS[tier])}`,
            cfg.secretKey
          );
          if (typeof priceObj?.unit_amount === 'number' && priceObj?.currency) {
            nextPrices[tier] = {
              priceId: priceObj.id || STRIPE_PRICE_IDS[tier],
              unitAmountCents: priceObj.unit_amount,
              currencyCode: String(priceObj.currency).toUpperCase(),
              formattedTotal: formatStripeAmount(priceObj.unit_amount, priceObj.currency),
            };
          }
        } catch (err: any) {
          console.warn(`[Stripe] Price lookup fallback for ${tier}:`, err?.message);
        }
      })
    );

    cachedStripePrices = {
      fetchedAt: Date.now(),
      pricesByTier: nextPrices,
    };

    return res.json({
      success: true,
      source: 'stripe',
      currencyCode: nextPrices.progress.currencyCode || 'USD',
      pricesByTier: nextPrices,
    });
  } catch (err: any) {
    console.warn('[Stripe] /api/stripe/prices error:', err?.message);
    return res.json({
      success: true,
      source: 'catalog_fallback',
      currencyCode: 'USD',
      pricesByTier: STRIPE_DEFAULT_CATALOG,
    });
  }
});

app.post('/api/create-checkout-session', async (req, res) => {
  try {
    const cfg = getServerStripeConfig();
    const { plan: rawPlan, app_url: rawAppUrl, email, userId, refreshToken, refreshTokens } = req.body || {};
    const plan = String(rawPlan || '').toLowerCase().trim() as PaidPlanKey;
    if (plan !== 'progress' && plan !== 'performance' && plan !== 'elite') {
      return res.status(400).json({ success: false, error: 'Invalid subscription plan.' });
    }

    const cleanEmail = email ? String(email).trim().toLowerCase() : '';
    const cleanRawUserId = userId ? String(userId).trim() : '';

    const authHeader = req.headers.authorization ? String(req.headers.authorization) : '';
    const origToken = authHeader.startsWith('Bearer ') ? authHeader.replace(/^Bearer\s+/i, '').trim() : '';
    let token = origToken;
    const clientSrvToken =
      typeof req.headers['x-washek-server-session'] === 'string'
        ? req.headers['x-washek-server-session'].trim()
        : '';

    const origIsJwtShape = Boolean(
      origToken &&
        !origToken.startsWith('vault_tok_') &&
        !origToken.startsWith('washek_sess_') &&
        origToken.split('.').length === 3
    );

    let verifiedUser: any = null;
    let recoveredSession: any = null;
    let newSrvToken = '';

    if (origIsJwtShape) {
      const localActive = await verifyActiveSupabaseJwtLocally(token);
      if (localActive?.id) {
        verifiedUser = localActive;
        cacheLiveSupabaseSession(
          {
            access_token: token,
            refresh_token: typeof refreshToken === 'string' && refreshToken.trim() ? refreshToken.trim() : undefined,
            user: localActive,
          },
          Array.isArray(refreshTokens) ? refreshTokens : []
        );
      } else {
        try {
          const { data: userData } = await Promise.race([
            createStatelessSupabase(token).auth.getUser(token),
            new Promise<{ data: null }>((resolve) => setTimeout(() => resolve({ data: null }), 3500)),
          ]);
          if (userData?.user?.id) {
            verifiedUser = userData.user;
            cacheVerifiedJwtUser(token, userData.user, Date.now() + 60_000);
            cacheLiveSupabaseSession(
              {
                access_token: token,
                refresh_token: typeof refreshToken === 'string' && refreshToken.trim() ? refreshToken.trim() : undefined,
                user: userData.user,
              },
              Array.isArray(refreshTokens) ? refreshTokens : []
            );
          }
        } catch {
          // expired or invalid JWT — attempt recovery below
        }
      }
    }

    const earlySrvProof = !verifiedUser ? verifyServerSessionFromRequest(req, cleanEmail || undefined) : null;
    const earlyExpiredProof =
      !verifiedUser && origIsJwtShape ? await verifyExpiredSupabaseJwt(origToken, cleanEmail || undefined) : null;
    const hasEarlyVerifiedProof = Boolean(earlySrvProof || earlyExpiredProof);
    const pendingForRefresh =
      !verifiedUser && hasEarlyVerifiedProof
        ? getFreshPendingCheckoutEntry(
            earlyExpiredProof?.userId || earlySrvProof?.userId || cleanRawUserId,
            earlyExpiredProof?.email || earlySrvProof?.email || cleanEmail
          )
        : null;
    const candidateRefreshTokens = [
      ...(Array.isArray(refreshTokens) ? refreshTokens : []),
      typeof refreshToken === 'string' ? refreshToken.trim() : '',
      pendingForRefresh?.refreshToken || '',
    ].filter(Boolean);

    if (!verifiedUser && (candidateRefreshTokens.length > 0 || hasEarlyVerifiedProof)) {
      const recovery = await tryRecoverSupabaseSession({
        authToken: origToken,
        refreshTokens: candidateRefreshTokens,
        serverSessionToken: clientSrvToken,
        cookieHeader: req.headers.cookie,
        targetEmail: earlyExpiredProof?.email || earlySrvProof?.email || cleanEmail,
        targetUserId: earlyExpiredProof?.userId || earlySrvProof?.userId || '',
        hasVerifiedProof: hasEarlyVerifiedProof,
      });
      if (recovery?.session?.access_token) {
        token = recovery.session.access_token;
        recoveredSession = recovery.session;
        verifiedUser = recovery.session.user || null;
        if (!verifiedUser?.id) {
          try {
            const localRec = await verifyActiveSupabaseJwtLocally(token);
            if (localRec?.id) {
              verifiedUser = localRec;
            } else {
              const { data: recUserData } = await createStatelessSupabase(token).auth.getUser(token);
              if (recUserData?.user?.id) {
                verifiedUser = recUserData.user;
              }
            }
          } catch {
            // ignore
          }
        }
        const recEmail = (verifiedUser?.email || cleanEmail || '').toLowerCase().trim();
        if (recEmail) {
          newSrvToken = createServerSessionToken(recEmail, verifiedUser?.id || cleanRawUserId);
          setServerSessionCookie(res, newSrvToken, req);
        }
      }
    }

    const hasValidJwtShape = Boolean(
      token && !token.startsWith('vault_tok_') && !token.startsWith('washek_sess_') && token.split('.').length === 3
    );
    const userClient = hasValidJwtShape ? createStatelessSupabase(token) : null;

    const srvProof = verifyServerSessionFromRequest(req, cleanEmail || undefined);
    const expiredJwtProof =
      !verifiedUser && origIsJwtShape
        ? await verifyExpiredSupabaseJwt(origToken, cleanEmail || undefined)
        : null;
    const isVerifiedCaller = Boolean(verifiedUser || recoveredSession || srvProof || expiredJwtProof);

    const adminClient = isVerifiedCaller ? getServiceRoleSupabase() : null;
    let uid =
      verifiedUser?.id ||
      expiredJwtProof?.userId ||
      (srvProof?.userId && isValidUUID(srvProof.userId) ? srvProof.userId : '') ||
      (isValidUUID(cleanRawUserId) ? cleanRawUserId : '');
    const userEmail =
      verifiedUser?.email ||
      expiredJwtProof?.email ||
      srvProof?.email ||
      cleanEmail ||
      undefined;

    if (!uid && adminClient && userEmail) {
      try {
        const { data: profByEmail } = await adminClient
          .from('profiles')
          .select('id')
          .ilike('email', userEmail)
          .maybeSingle();
        if (profByEmail?.id) {
          uid = profByEmail.id;
        }
      } catch {
        // ignore email lookup fallback error
      }
    }

    if (!uid && (cleanRawUserId || userEmail)) {
      uid = toDeterministicUuid(cleanRawUserId || userEmail || 'athlete');
    }

    if (!uid && !userEmail) {
      return res.status(401).json({
        success: false,
        code: 'AUTH_SESSION_EXPIRED',
        error: 'Please sign in to upgrade your plan.',
      });
    }

    const originHeader =
      typeof rawAppUrl === 'string' && rawAppUrl.trim()
        ? rawAppUrl.trim()
        : req.headers.origin
          ? String(req.headers.origin)
          : cfg.appUrl || `http://localhost:${PORT}`;
    const baseUrl = originHeader.replace(/\/+$/, '');

    if (!cfg.configured) {
      // Proxy strictly through Supabase Edge Function `create-checkout-session` so Managed Payments is always enabled,
      // per-plan 7-day trials are enforced server-side, and dynamic {CHECKOUT_SESSION_ID} return URLs are used.
      // Never silently downgrade to static buy.stripe.com Payment Links (which lack Managed Payments & session_id).
      if (!verifiedUser?.id || !hasValidJwtShape) {
        return res.status(401).json({
          success: false,
          code: 'AUTH_SESSION_EXPIRED',
          error: 'Could not refresh your billing session right now. Please tap Sign in once to open Stripe Checkout.',
        });
      }

      const callCheckoutEdge = async (jwtToUse: string) => {
        const edgeController = new AbortController();
        const edgeTimer = setTimeout(() => edgeController.abort(), 15000);
        const edgeRes = await fetch(`${SUPABASE_URL}/functions/v1/create-checkout-session`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${jwtToUse}`,
            apikey: SUPABASE_ANON_KEY,
          },
          body: JSON.stringify({
            plan,
            app_url: baseUrl,
          }),
          signal: edgeController.signal,
        }).finally(() => clearTimeout(edgeTimer));
        const edgeData: any = await edgeRes.json().catch(() => null);
        return { edgeRes, edgeData };
      };

      try {
        let { edgeRes, edgeData } = await callCheckoutEdge(token);

        if (edgeRes.status === 401 && (candidateRefreshTokens.length > 0 || isVerifiedCaller)) {
          const retryRec = await tryRecoverSupabaseSession({
            authToken: origToken,
            refreshTokens: candidateRefreshTokens,
            serverSessionToken: clientSrvToken,
            cookieHeader: req.headers.cookie,
            targetEmail: userEmail || cleanEmail,
            targetUserId: uid || '',
            hasVerifiedProof: isVerifiedCaller,
            forceRefresh: true,
          });
          if (retryRec?.session?.access_token && retryRec.session.access_token !== token) {
            token = retryRec.session.access_token;
            recoveredSession = retryRec.session;
            if (retryRec.session.user?.id) verifiedUser = retryRec.session.user;
            const retryEmail = (verifiedUser?.email || userEmail || cleanEmail || '').toLowerCase().trim();
            if (retryEmail) {
              newSrvToken = createServerSessionToken(retryEmail, verifiedUser?.id || uid);
              setServerSessionCookie(res, newSrvToken, req);
            }
            ({ edgeRes, edgeData } = await callCheckoutEdge(token));
          }
        }

        if (edgeRes.ok && edgeData?.success && (edgeData?.url || edgeData?.action === 'already_active')) {
          if (edgeData.url) {
            const srvToken =
              newSrvToken ||
              clientSrvToken ||
              (userEmail && isVerifiedCaller ? createServerSessionToken(userEmail, uid) : '');
            recordPendingCheckoutEntry({
              plan,
              userId: uid || undefined,
              email: userEmail || undefined,
              sessionId: edgeData.session_id || null,
              trial: typeof edgeData.trial === 'boolean' ? edgeData.trial : undefined,
              serverSessionToken: srvToken || undefined,
              refreshToken: recoveredSession?.refresh_token || candidateRefreshTokens[0] || undefined,
              timestamp: Date.now(),
            });
          }
          return res.json({
            ...edgeData,
            profile: {
              id: uid,
              email: userEmail || null,
              onboarded: true,
            },
            ...(recoveredSession ? { refreshedSession: recoveredSession } : {}),
            ...(newSrvToken ? { serverSessionToken: newSrvToken } : {}),
          });
        }
        const rawEdgeErr = String(edgeData?.error || edgeData?.message || '');
        const rawEdgeCode = String(edgeData?.code || '');
        const isEdgeGatewayJwtErr =
          /UNAUTHORIZED_INVALID_JWT|Invalid JWT/i.test(`${rawEdgeCode} ${rawEdgeErr}`);
        const friendlyErr = /price specified is inactive|only accepts active prices/i.test(rawEdgeErr)
          ? `The deployed create-checkout-session Edge Function in Supabase still returned an inactive price error. Redeploy create-checkout-session in Supabase to apply ${STRIPE_PRICE_IDS[plan]}, and verify that price is active in Stripe.`
          : isEdgeGatewayJwtErr
            ? `Supabase rejected the Edge Function request (${rawEdgeErr || rawEdgeCode || 'Invalid JWT'}). Redeploy create-checkout-session in Supabase with verify_jwt disabled (matching supabase/config.toml).`
            : rawEdgeErr || 'Unable to start Stripe Checkout right now.';
        const errStatus = edgeRes.status === 401 ? 401 : edgeRes.status >= 400 ? edgeRes.status : 502;
        console.error('[Stripe] Edge create-checkout-session error:', edgeRes.status, rawEdgeCode, rawEdgeErr);
        return res.status(errStatus).json({
          success: false,
          code: isEdgeGatewayJwtErr
            ? 'CHECKOUT_SESSION_ERROR'
            : errStatus === 401
              ? 'AUTH_SESSION_EXPIRED'
              : 'CHECKOUT_SESSION_ERROR',
          error:
            errStatus === 401 && !isEdgeGatewayJwtErr
              ? (rawEdgeErr
                  ? `Billing authorization was rejected: ${rawEdgeErr}`
                  : 'Could not refresh your billing session right now. Please tap Sign in once to open Stripe Checkout.')
              : friendlyErr,
        });
      } catch (edgeProxyErr: any) {
        console.error('[Stripe] Checkout Edge proxy error:', edgeProxyErr?.message || edgeProxyErr);
        return res.status(502).json({
          success: false,
          code: 'CHECKOUT_SESSION_ERROR',
          error: 'Unable to reach Stripe Checkout service. Please try again in a moment.',
        });
      }
    }

    const dbClient = adminClient || (verifiedUser ? userClient : null);
    let profile: any = null;
    if (dbClient && isValidUUID(uid)) {
      try {
        const { data: profData, error: profErr } = await dbClient
          .from('profiles')
          .select(
            'onboarded, email, subscription_plan, subscription_status, stripe_customer_id, stripe_subscription_id, stripe_price_id, has_used_trial, trial_used, trial_used_progress, trial_used_performance, trial_used_elite'
          )
          .eq('id', uid)
          .maybeSingle();
        if (!profErr) {
          profile = profData || null;
        } else {
          const { data: legacyProf } = await dbClient
            .from('profiles')
            .select(
              'onboarded, subscription_plan, subscription_status, stripe_customer_id, stripe_subscription_id, stripe_price_id, has_used_trial, trial_used'
            )
            .eq('id', uid)
            .maybeSingle();
          profile = legacyProf || null;
        }
      } catch {
        profile = null;
      }
    }

    const currentPlan = String(profile?.subscription_plan || 'free').toLowerCase().trim();
    const currentStatus = String(profile?.subscription_status || '').toLowerCase().trim();
    if (currentPlan === plan && ['active', 'trialing', 'past_due', 'unpaid'].includes(currentStatus)) {
      return res.json({
        success: true,
        action: 'already_active',
        plan,
      });
    }

    const trialUsedByPlan = await resolveTrialUsedByPlanServer({
      profile,
      cfg,
      email: userEmail || null,
    });
    const hasUsedTrial = trialUsedByPlan[plan];

    const customerId = profile?.stripe_customer_id ? String(profile.stripe_customer_id).trim() : '';
    let oldSubscriptionId = '';
    if (profile?.stripe_subscription_id) {
      try {
        const sub = await stripeApiRequest(
          `subscriptions/${encodeURIComponent(String(profile.stripe_subscription_id))}`,
          cfg.secretKey
        );
        if (['active', 'trialing', 'past_due', 'unpaid'].includes(String(sub?.status || '').toLowerCase())) {
          oldSubscriptionId = String(sub.id);
        }
      } catch {
        oldSubscriptionId = '';
      }
    }

    const body = new URLSearchParams();
    body.set('mode', 'subscription');
    body.set('line_items[0][price]', STRIPE_PRICE_IDS[plan]);
    body.set('line_items[0][quantity]', '1');
    body.set(
      'success_url',
      `${baseUrl}/subscription-return?plan=${encodeURIComponent(plan)}&session_id={CHECKOUT_SESSION_ID}&trial=${!hasUsedTrial}`
    );
    body.set('cancel_url', `${baseUrl}/profile?checkout=canceled`);
    body.set('client_reference_id', uid);
    if (customerId) {
      body.set('customer', customerId);
    } else if (userEmail) {
      body.set('customer_email', userEmail);
    }
    body.set('metadata[user_id]', uid);
    body.set('metadata[plan]', plan);
    body.set('metadata[has_used_trial]', String(hasUsedTrial));
    body.set('subscription_data[metadata][user_id]', uid);
    body.set('subscription_data[metadata][plan]', plan);
    if (!hasUsedTrial) {
      body.set('subscription_data[trial_period_days]', '7');
    }
    if (oldSubscriptionId) {
      body.set('metadata[old_subscription_id]', oldSubscriptionId);
      body.set('subscription_data[metadata][old_subscription_id]', oldSubscriptionId);
    }
    body.set('payment_method_collection', 'always');
    body.set('managed_payments[enabled]', 'true');

    const resolveActivePriceOnServer = async (stripeVersion: string): Promise<string | null> => {
      const expectedAmount = STRIPE_DEFAULT_CATALOG[plan].unitAmountCents;
      const tierAliases: Record<PaidPlanKey, string[]> = {
        progress: ['progress', 'daily progression'],
        performance: ['performance', 'high performance'],
        elite: ['elite', 'masterclass'],
      };
      const aliases = tierAliases[plan];
      const textMatchesPlan = (text: string) => aliases.some((a) => text.toLowerCase().includes(a));
      let productId: string | null = null;
      try {
        const existing = await stripeApiRequest(
          `prices/${encodeURIComponent(STRIPE_PRICE_IDS[plan])}?expand[]=product`,
          cfg.secretKey,
          { stripeVersion }
        );
        const prod = existing?.product;
        const prodActive = typeof prod === 'object' && prod ? prod.active !== false : true;
        if (existing?.active === true && prodActive && existing?.id) return String(existing.id);
        productId = typeof prod === 'string' ? prod : prod?.id ? String(prod.id) : null;
      } catch {
        productId = null;
      }

      const pickBest = (prices: any[], requireMatch: boolean): string | null => {
        const scored: Array<{ id: string; score: number; created: number }> = [];
        for (const p of prices || []) {
          if (!p?.id || p.active !== true) continue;
          if (p.type && p.type !== 'recurring') continue;
          const prodObj = typeof p.product === 'object' && p.product ? p.product : null;
          if (prodObj && prodObj.active === false) continue;
          const metaPlan = String(p.metadata?.plan || prodObj?.metadata?.plan || '').toLowerCase().trim();
          const combinedText = `${prodObj?.name || ''} ${prodObj?.description || ''} ${p.nickname || ''} ${p.lookup_key || ''}`;
          const metaMatches = metaPlan === plan;
          const nameMatches = textMatchesPlan(combinedText);
          const amountMatches = p.unit_amount === expectedAmount;
          if (requireMatch && !metaMatches && !nameMatches && !amountMatches) continue;
          let score = 0;
          if (metaMatches) score += 100;
          if (nameMatches) score += 60;
          if (amountMatches) score += 30;
          if (p.recurring?.interval === 'month') score += 20;
          if (score > 0 || !requireMatch) {
            scored.push({ id: String(p.id), score, created: Number(p.created || 0) });
          }
        }
        scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : b.created - a.created));
        return scored[0]?.id || null;
      };

      if (productId) {
        try {
          const prodPrices = await stripeApiRequest(
            `prices?product=${encodeURIComponent(productId)}&active=true&type=recurring&limit=20&expand[]=data.product`,
            cfg.secretKey,
            { stripeVersion }
          );
          const match = pickBest(prodPrices?.data || [], false);
          if (match) return match;
        } catch {
          // fall through
        }
      }

      try {
        const activeProducts = await stripeApiRequest(
          'products?active=true&limit=100&expand[]=data.default_price',
          cfg.secretKey,
          { stripeVersion }
        );
        const matchingProducts = (activeProducts?.data || []).filter((prod: any) => {
          if (!prod?.id || prod.active === false) return false;
          const metaPlan = String(prod.metadata?.plan || '').toLowerCase().trim();
          return metaPlan === plan || textMatchesPlan(`${prod.name || ''} ${prod.description || ''}`);
        });
        const productPriceCandidates: any[] = [];
        for (const prod of matchingProducts) {
          const defPrice = typeof prod.default_price === 'object' ? prod.default_price : null;
          if (defPrice?.id && defPrice.active === true) {
            productPriceCandidates.push({
              ...defPrice,
              product: prod,
            });
          }
          try {
            const prodPrices = await stripeApiRequest(
              `prices?product=${encodeURIComponent(prod.id)}&active=true&type=recurring&limit=20&expand[]=data.product`,
              cfg.secretKey,
              { stripeVersion }
            );
            for (const item of prodPrices?.data || []) {
              productPriceCandidates.push(item);
            }
          } catch {
            // continue
          }
        }
        const match = pickBest(productPriceCandidates, false);
        if (match) return match;
      } catch {
        // fall through
      }

      try {
        const allPrices = await stripeApiRequest(
          'prices?active=true&type=recurring&limit=100&expand[]=data.product',
          cfg.secretKey,
          { stripeVersion }
        );
        const match = pickBest(allPrices?.data || [], true);
        if (match) return match;
      } catch {
        // ignore
      }
      return null;
    };

    const triedTaxCodes = new Set<string>();
    const ensureServerManagedPaymentsTaxCode = async (
      priceId: string,
      stripeVersion: string
    ): Promise<boolean> => {
      try {
        const priceObj = await stripeApiRequest(
          `prices/${encodeURIComponent(priceId)}?expand[]=product`,
          cfg.secretKey,
          { stripeVersion }
        );
        const prodObj = priceObj?.product;
        const prodId = typeof prodObj === 'string' ? prodObj : prodObj?.id;
        const curTax = typeof prodObj === 'object' ? String(prodObj?.tax_code || '').trim() : '';
        if (!prodId) return false;
        const candidateTaxCodes = ['txcd_10103000', 'txcd_10103001', 'txcd_10000000'];
        const nextTaxCode = candidateTaxCodes.find((code) => code !== curTax && !triedTaxCodes.has(code));
        if (!nextTaxCode) return false;
        triedTaxCodes.add(nextTaxCode);
        const taxBody = new URLSearchParams();
        taxBody.set('tax_code', nextTaxCode);
        await stripeApiRequest(`products/${encodeURIComponent(String(prodId))}`, cfg.secretKey, {
          method: 'POST',
          body: taxBody,
          stripeVersion,
        });
        return true;
      } catch {
        return false;
      }
    };

    const createDirectSession = async (stripeVersion: string) => {
      const attemptCreate = async () => {
        try {
          return await stripeApiRequest('checkout/sessions', cfg.secretKey, {
            method: 'POST',
            body,
            stripeVersion,
          });
        } catch (err: any) {
          if (customerId && userEmail && /no such customer|deleted customer|resource_missing/i.test(String(err?.message || ''))) {
            body.delete('customer');
            body.set('customer_email', userEmail);
            return await stripeApiRequest('checkout/sessions', cfg.secretKey, {
              method: 'POST',
              body,
              stripeVersion,
            });
          }
          throw err;
        }
      };

      let strippedPaymentMethodCollection = false;
      for (let retry = 0; retry < 6; retry++) {
        try {
          return await attemptCreate();
        } catch (err: any) {
          const errMsg = String(err?.message || '');
          if (/price specified is inactive|only accepts active prices|no such price/i.test(errMsg)) {
            const activePriceId = await resolveActivePriceOnServer(stripeVersion);
            if (activePriceId && activePriceId !== body.get('line_items[0][price]')) {
              body.set('line_items[0][price]', activePriceId);
              continue;
            }
            throw new Error(
              `The Stripe price for the ${plan} plan (${STRIPE_PRICE_IDS[plan]}) is inactive in Stripe and no active monthly replacement price was found. Activate a monthly price for ${plan} in your Stripe Dashboard.`
            );
          }
          if (/tax_code|tax code|eligible.*product|digital/i.test(errMsg)) {
            const healedTaxCode = await ensureServerManagedPaymentsTaxCode(
              String(body.get('line_items[0][price]') || STRIPE_PRICE_IDS[plan]),
              stripeVersion
            );
            if (healedTaxCode) continue;
          }
          if (!strippedPaymentMethodCollection && /payment_method_collection/i.test(errMsg)) {
            strippedPaymentMethodCollection = true;
            body.delete('payment_method_collection');
            continue;
          }
          throw err;
        }
      }
      return await attemptCreate();
    };

    const versionsToTry = [STRIPE_MANAGED_PAYMENTS_API_VERSION, ...STRIPE_MANAGED_PAYMENTS_FALLBACK_VERSIONS];
    let session: any = null;
    let lastSessionErr: any = null;
    for (let i = 0; i < versionsToTry.length; i++) {
      try {
        session = await createDirectSession(versionsToTry[i]);
        break;
      } catch (err: any) {
        lastSessionErr = err;
        const msg = String(err?.message || '');
        const canRetryVersion =
          /invalid stripe-version|stripe-version|api version|unrecognized.*version|unknown parameter.*managed_payments|managed_payments.*unknown|managed_payments.*not.*available/i.test(
            msg
          );
        if (!canRetryVersion || i === versionsToTry.length - 1) {
          throw err;
        }
      }
    }
    if (!session) {
      throw lastSessionErr || new Error('Unable to create Stripe Checkout session.');
    }

    if (!session?.url) {
      throw new Error('Stripe did not return a Checkout URL.');
    }

    const srvToken =
      clientSrvToken ||
      (userEmail ? createServerSessionToken(userEmail, uid) : '');
    recordPendingCheckoutEntry({
      plan,
      userId: uid || undefined,
      email: userEmail || undefined,
      sessionId: session.id || null,
      trial: !hasUsedTrial,
      serverSessionToken: srvToken || undefined,
      timestamp: Date.now(),
    });

    return res.json({
      success: true,
      action: 'checkout',
      url: session.url,
      session_id: session.id,
      managed_payments_enabled: Boolean(session?.managed_payments?.enabled),
      replacing_subscription: Boolean(oldSubscriptionId),
      old_subscription_id: oldSubscriptionId || null,
      profile: {
        id: uid,
        email: userEmail || null,
        onboarded: profile?.onboarded ?? true,
      },
      ...(recoveredSession ? { refreshedSession: recoveredSession } : {}),
      ...(newSrvToken ? { serverSessionToken: newSrvToken } : {}),
    });
  } catch (err: any) {
    console.error('[Stripe] /api/create-checkout-session error:', err);
    return res.status(err?.status >= 400 ? err.status : 500).json({
      success: false,
      error: err?.message || 'Unable to create Stripe Checkout session.',
    });
  }
});

app.post('/api/stripe/verify-session', async (req, res) => {
  try {
    const { sessionId, plan: hintedPlanRaw, userId, email } = req.body || {};
    const cleanSessionId = String(sessionId || '').trim();
    const cfg = getServerStripeConfig();

    const authHeader = req.headers.authorization ? String(req.headers.authorization) : '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.replace(/^Bearer\s+/i, '').trim() : '';
    let verifiedUid = userId && isValidUUID(userId) ? String(userId).trim() : '';

    if (bearerToken && bearerToken.split('.').length === 3) {
      try {
        const { data: uData } = await createStatelessSupabase(bearerToken).auth.getUser(bearerToken);
        if (uData?.user?.id) {
          verifiedUid = uData.user.id;
        }
      } catch {
        // ignore invalid JWT lookup
      }
    }

    if (cleanSessionId && cfg.configured) {
      const sessionObj = await stripeApiRequest(
        `checkout/sessions/${encodeURIComponent(cleanSessionId)}?expand[]=subscription`,
        cfg.secretKey
      );

      const sessionUid =
        (typeof sessionObj?.client_reference_id === 'string' && isValidUUID(sessionObj.client_reference_id)
          ? sessionObj.client_reference_id.trim()
          : '') ||
        (isValidUUID(sessionObj?.metadata?.user_id) ? String(sessionObj.metadata.user_id).trim() : '');

      if (verifiedUid && sessionUid && verifiedUid !== sessionUid) {
        return res.status(403).json({
          success: false,
          verified: false,
          error: 'Checkout session does not belong to the signed-in account.',
        });
      }

      const targetUid = verifiedUid || sessionUid;
      const paymentStatus = String(sessionObj?.payment_status || '').toLowerCase().trim();
      const paymentConfirmed = paymentStatus === 'paid' || paymentStatus === 'no_payment_required';
      const subObj = typeof sessionObj?.subscription === 'object' ? sessionObj.subscription : null;
      const subId = typeof sessionObj?.subscription === 'string' ? sessionObj.subscription : subObj?.id || null;
      const customerId =
        typeof sessionObj?.customer === 'string' ? sessionObj.customer : sessionObj?.customer?.id || null;
      const subStatus = String(subObj?.status || (paymentConfirmed ? 'active' : 'incomplete')).toLowerCase().trim();
      const priceId = subObj?.items?.data?.[0]?.price?.id || null;
      const unitAmountCents = subObj?.items?.data?.[0]?.price?.unit_amount ?? null;
      const resolvedPlan =
        mapStripePlan({
          metadataPlan: subObj?.metadata?.plan || sessionObj?.metadata?.plan || hintedPlanRaw,
          priceId,
          unitAmountCents,
        }) || null;

      if (paymentConfirmed && resolvedPlan && ['active', 'trialing', 'past_due'].includes(subStatus)) {
        const adminClient = getServiceRoleSupabase();
        const dbClient =
          adminClient ||
          (bearerToken && bearerToken.split('.').length === 3 ? createStatelessSupabase(bearerToken) : null);

        let dbSynced = false;
        if (dbClient && targetUid) {
          await updateProfileSubscriptionSafely(
            dbClient,
            targetUid,
            {
              subscription_plan: resolvedPlan,
              subscription_status: subStatus,
              has_used_trial: true,
              subscription_cancelled_at: null,
              subscription_updated_at: new Date().toISOString(),
            },
            {
              stripe_subscription_id: subId,
              stripe_customer_id: customerId,
              stripe_price_id: priceId,
              [getTrialFieldForPlan(resolvedPlan)]: true,
            }
          );
          if (adminClient) {
            dbSynced = true;
          } else {
            try {
              const { data: verifyProf } = await dbClient
                .from('profiles')
                .select('subscription_plan, subscription_status')
                .eq('id', targetUid)
                .maybeSingle();
              if (
                verifyProf?.subscription_plan === resolvedPlan &&
                ['active', 'trialing', 'past_due'].includes(String(verifyProf?.subscription_status || '').toLowerCase().trim())
              ) {
                dbSynced = true;
              }
            } catch {
              dbSynced = false;
            }
          }
        }

        recordConfirmedRedirectSubscription({
          userId: targetUid || null,
          email:
            email ||
            sessionObj?.customer_details?.email ||
            (typeof sessionObj?.customer_email === 'string' ? sessionObj.customer_email : null),
          plan: resolvedPlan,
          status: subStatus,
          verifiedBy: 'stripe_session',
        });

        clearPendingCheckoutForUser(targetUid, email ? String(email) : undefined);

        return res.json({
          success: true,
          verified: true,
          dbSynced,
          sessionId: cleanSessionId,
          plan: resolvedPlan,
          status: subStatus,
          subscriptionId: subId,
          customerId,
          priceId,
        });
      }

      return res.status(202).json({
        success: false,
        verified: false,
        sessionId: cleanSessionId,
        stripePaymentStatus: paymentStatus,
        error: 'Checkout session is not yet marked paid by Stripe.',
      });
    }

    // Direct Stripe Customer & Subscription lookup when sessionId is omitted and server has STRIPE_SECRET_KEY
    const cleanEmail = email ? String(email).trim().toLowerCase() : '';
    if (cfg.configured && (verifiedUid || cleanEmail)) {
      const candidateCustomerIds = new Set<string>();
      const adminClient = getServiceRoleSupabase();
      const dbClient =
        adminClient ||
        (bearerToken && bearerToken.split('.').length === 3 ? createStatelessSupabase(bearerToken) : null);

      let profileCancelledAtMs = 0;
      if (dbClient && verifiedUid) {
        try {
          const { data: profCust } = await dbClient
            .from('profiles')
            .select('stripe_customer_id, stripe_subscription_id, subscription_cancelled_at, subscription_plan, subscription_status')
            .eq('id', verifiedUid)
            .maybeSingle();
          if (profCust?.stripe_customer_id?.startsWith('cus_')) {
            candidateCustomerIds.add(profCust.stripe_customer_id);
          }
          if (
            profCust?.subscription_cancelled_at &&
            (profCust.subscription_plan === 'free' || profCust.subscription_status === 'canceled')
          ) {
            const parsedMs = Date.parse(String(profCust.subscription_cancelled_at));
            if (Number.isFinite(parsedMs)) profileCancelledAtMs = parsedMs;
          }
        } catch {
          // ignore
        }
      }

      if (cleanEmail) {
        try {
          const searchRes = await stripeApiRequest(
            `customers/search?query=${encodeURIComponent(`email:"${cleanEmail}"`)}&limit=10`,
            cfg.secretKey
          );
          for (const c of searchRes?.data || []) {
            if (c?.id && !c.deleted) candidateCustomerIds.add(c.id);
          }
        } catch {
          // ignore search error
        }
        try {
          const listRes = await stripeApiRequest(
            `customers?email=${encodeURIComponent(cleanEmail)}&limit=10`,
            cfg.secretKey
          );
          for (const c of listRes?.data || []) {
            if (c?.id && !c.deleted) candidateCustomerIds.add(c.id);
          }
        } catch {
          // ignore list error
        }
      }

      const entitledSubs: any[] = [];
      for (const custId of candidateCustomerIds) {
        try {
          const subsRes = await stripeApiRequest(
            `subscriptions?customer=${encodeURIComponent(custId)}&status=all&limit=20`,
            cfg.secretKey
          );
          for (const sub of subsRes?.data || []) {
            const st = String(sub?.status || '').toLowerCase().trim();
            const createdMs = Number(sub?.created || 0) * 1000;
            if (profileCancelledAtMs > 0 && createdMs > 0 && createdMs <= profileCancelledAtMs) {
              continue;
            }
            if (['active', 'trialing', 'past_due'].includes(st)) {
              entitledSubs.push(sub);
            }
          }
        } catch {
          // ignore per-customer failure
        }
      }

      if (entitledSubs.length > 0) {
        entitledSubs.sort((a, b) => Number(b?.created || 0) - Number(a?.created || 0));
        const bestSub = entitledSubs[0];
        const subStatus = String(bestSub?.status || 'active').toLowerCase().trim();
        const priceId = bestSub?.items?.data?.[0]?.price?.id || null;
        const unitAmountCents = bestSub?.items?.data?.[0]?.price?.unit_amount ?? null;
        const custId =
          typeof bestSub?.customer === 'string' ? bestSub.customer : bestSub?.customer?.id || null;
        const resolvedPlan =
          mapStripePlan({
            metadataPlan: bestSub?.metadata?.plan || hintedPlanRaw,
            priceId,
            unitAmountCents,
          }) || 'progress';

        let dbSynced = false;
        if (dbClient && verifiedUid) {
          await updateProfileSubscriptionSafely(
            dbClient,
            verifiedUid,
            {
              subscription_plan: resolvedPlan,
              subscription_status: subStatus,
              has_used_trial: true,
              subscription_cancelled_at: null,
              subscription_updated_at: new Date().toISOString(),
            },
            {
              stripe_subscription_id: bestSub.id,
              stripe_customer_id: custId,
              stripe_price_id: priceId,
              [getTrialFieldForPlan(resolvedPlan)]: true,
            }
          );
          if (adminClient) {
            dbSynced = true;
          } else {
            try {
              const { data: verifyProf } = await dbClient
                .from('profiles')
                .select('subscription_plan, subscription_status')
                .eq('id', verifiedUid)
                .maybeSingle();
              if (
                verifyProf?.subscription_plan === resolvedPlan &&
                ['active', 'trialing', 'past_due'].includes(String(verifyProf?.subscription_status || '').toLowerCase().trim())
              ) {
                dbSynced = true;
              }
            } catch {
              dbSynced = false;
            }
          }
        }

        recordConfirmedRedirectSubscription({
          userId: verifiedUid || null,
          email: cleanEmail || null,
          plan: resolvedPlan,
          status: subStatus,
          verifiedBy: 'stripe_customer_lookup',
        });

        return res.json({
          success: true,
          verified: true,
          dbSynced,
          plan: resolvedPlan,
          status: subStatus,
          subscriptionId: bestSub.id,
          customerId: custId,
          priceId,
        });
      }
    }

    // When STRIPE_SECRET_KEY lives only in Supabase Edge Functions, verify directly via Edge Function
    if (!cfg.configured && (cleanSessionId.startsWith('cs_') || (bearerToken && bearerToken.split('.').length === 3))) {
      try {
        const edgeController = new AbortController();
        const edgeTimer = setTimeout(() => edgeController.abort(), 8000);
        const edgeAction = cleanSessionId.startsWith('cs_') ? 'verify_session' : 'sync_subscription';
        const edgeRes = await fetch(`${SUPABASE_URL}/functions/v1/create-checkout-session`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: SUPABASE_ANON_KEY,
            Authorization: `Bearer ${bearerToken && bearerToken.split('.').length === 3 ? bearerToken : SUPABASE_ANON_KEY}`,
          },
          body: JSON.stringify({
            action: edgeAction,
            ...(cleanSessionId ? { session_id: cleanSessionId } : {}),
            ...(hintedPlanRaw ? { plan: String(hintedPlanRaw).trim() } : {}),
            ...(verifiedUid ? { user_id: verifiedUid } : {}),
            ...(email ? { email: String(email).trim() } : {}),
          }),
          signal: edgeController.signal,
        }).finally(() => clearTimeout(edgeTimer));

        const edgeData: any = await edgeRes.json().catch(() => null);
        const edgePlan = normalizeServerPlan(edgeData?.plan);
        const edgeStatus = String(edgeData?.status || 'active').toLowerCase().trim();
        if (edgeRes.ok && edgeData?.verified && edgePlan !== 'free' && SERVER_ACTIVE_SUBSCRIPTION_STATUSES.has(edgeStatus)) {
          const cleanMail = email ? String(email).trim().toLowerCase() : null;
          clearStripeSyncCachesForUser(verifiedUid || null, cleanMail);
          recordConfirmedRedirectSubscription({
            userId: verifiedUid || null,
            email: cleanMail,
            plan: edgePlan,
            status: edgeStatus,
            verifiedBy: cleanSessionId ? 'stripe_edge_session' : 'stripe_edge_sync',
          });
          clearPendingCheckoutForUser(verifiedUid || null, cleanMail || undefined);
          return res.json({
            success: true,
            verified: true,
            dbSynced: Boolean(edgeData.db_synced ?? true),
            ...(cleanSessionId ? { sessionId: cleanSessionId } : {}),
            plan: edgePlan,
            status: edgeStatus,
            subscriptionId: edgeData.subscription_id || null,
            customerId: edgeData.customer_id || null,
          });
        }
        if (edgeRes.ok && edgeData?.downgraded) {
          const cleanMail = email ? String(email).trim().toLowerCase() : null;
          clearStripeSyncCachesForUser(verifiedUid || null, cleanMail);
          clearCheckoutEntitlementsForUser(verifiedUid || null, cleanMail);
          return res.json({
            success: false,
            verified: false,
            downgraded: true,
            plan: 'free',
            status: edgeData.status || 'canceled',
          });
        }
      } catch (edgeVerifyErr: any) {
        console.debug('[Stripe] verify-session Edge proxy note:', edgeVerifyErr?.message || edgeVerifyErr);
      }
    }

    // Fallback DB check when STRIPE_SECRET_KEY lives in Supabase Edge Functions
    const adminClient = getServiceRoleSupabase();
    if ((verifiedUid && bearerToken && bearerToken.split('.').length === 3) || (adminClient && (verifiedUid || email))) {
      const lookupClient = adminClient || createStatelessSupabase(bearerToken);
      let prof: any = null;
      if (verifiedUid) {
        const { data } = await lookupClient
          .from('profiles')
          .select('subscription_plan, subscription_status')
          .eq('id', verifiedUid)
          .maybeSingle();
        prof = data;
      } else if (adminClient && email) {
        const { data } = await adminClient
          .from('profiles')
          .select('subscription_plan, subscription_status')
          .ilike('email', String(email).trim())
          .maybeSingle();
        prof = data;
      }

      const dbPlan = String(prof?.subscription_plan || 'free').toLowerCase().trim();
      const dbStatus = String(prof?.subscription_status || 'inactive').toLowerCase().trim();
      if (['progress', 'performance', 'elite'].includes(dbPlan) && ['active', 'trialing', 'past_due'].includes(dbStatus)) {
        return res.json({
          success: true,
          verified: true,
          dbSynced: true,
          plan: dbPlan,
          status: dbStatus,
        });
      }
    }

    return res.status(202).json({
      success: false,
      verified: false,
      error: 'Awaiting Stripe webhook confirmation.',
    });
  } catch (err: any) {
    console.error('[Stripe] verify-session error:', err);
    return res.status(500).json({
      success: false,
      verified: false,
      error: err?.message || 'Failed to verify Stripe checkout session.',
    });
  }
});

app.post('/api/stripe/webhook', async (req: any, res) => {
  try {
    const cfg = getServerStripeConfig();
    if (!cfg.webhookSecret) {
      return res.status(503).json({
        success: false,
        error: 'STRIPE_WEBHOOK_SECRET is not configured on the server.',
      });
    }

    const signature = String(req.headers['stripe-signature'] || '');
    const rawBody = typeof req.rawBody === 'string' ? req.rawBody : JSON.stringify(req.body || {});
    if (!verifyStripeWebhookSignature(rawBody, signature, cfg.webhookSecret)) {
      return res.status(401).json({ success: false, error: 'Invalid Stripe webhook signature.' });
    }

    const event = req.body || {};
    const eventType = String(event?.type || '').trim();
    const obj = event?.data?.object || {};
    const adminDb = getServiceRoleSupabase();

    if (!adminDb) {
      console.warn('[Stripe Webhook] Received verified event', eventType, 'but SUPABASE_SERVICE_ROLE_KEY is unset.');
      return res.json({ received: true, persisted: false });
    }

    const GRACE_PERIOD_MS = 3 * 24 * 60 * 60 * 1000;
    const GRACE_ELIGIBLE = new Set(['past_due', 'unpaid']);

    const extractSubId = (): string => {
      if (eventType.startsWith('customer.subscription.')) {
        return typeof obj?.id === 'string' ? obj.id : '';
      }
      const rawSub =
        obj?.subscription ||
        obj?.parent?.subscription_details?.subscription ||
        obj?.lines?.data?.[0]?.subscription ||
        '';
      return typeof rawSub === 'string' ? rawSub : rawSub?.id || '';
    };

    const subIdFromEvent = extractSubId();

    const targetUserId = (() => {
      const uid = obj?.metadata?.user_id || obj?.client_reference_id;
      return isValidUUID(uid) ? String(uid).trim() : '';
    })();

    const eventEmail =
      obj?.customer_details?.email ||
      (typeof obj?.customer_email === 'string' ? obj.customer_email : '');

    const resolveUid = async (): Promise<string> => {
      if (targetUserId) return targetUserId;
      const custId = typeof obj?.customer === 'string' ? obj.customer : obj?.customer?.id;

      if (subIdFromEvent) {
        const { data: rows } = await adminDb
          .from('profiles')
          .select('id')
          .eq('stripe_subscription_id', subIdFromEvent)
          .limit(1);
        if (rows?.[0]?.id) return rows[0].id;
      }
      if (custId && adminDb) {
        const { data: rows } = await adminDb
          .from('profiles')
          .select('id')
          .eq('stripe_customer_id', custId)
          .limit(1);
        if (rows?.[0]?.id) return rows[0].id;
      }
      if (eventEmail && adminDb) {
        const { data: rows } = await adminDb
          .from('profiles')
          .select('id')
          .ilike('email', eventEmail.trim())
          .limit(1);
        if (rows?.[0]?.id) return rows[0].id;
      }
      return '';
    };

    const resolvedUid = await resolveUid();
    if (!resolvedUid) {
      return res.json({ received: true, updated: false });
    }

    const syncSubscriptionObject = async (subObj: any, fallbackEmail?: string | null) => {
      const subStatus = String(subObj?.status || '').toLowerCase().trim();
      const priceItem = subObj?.items?.data?.[0]?.price;
      const priceId = priceItem?.id || null;
      const mappedPlan = mapStripePlan({
        metadataPlan: subObj?.metadata?.plan,
        priceId,
        unitAmountCents: priceItem?.unit_amount ?? null,
      });
      const isDeleted =
        eventType === 'customer.subscription.deleted' ||
        subStatus === 'canceled' ||
        subStatus === 'incomplete_expired';

      let priorStatus = '';
      let priorGraceUntil: string | null = null;
      let priorEmail: string | null = null;
      let priorFullName: string | null = null;
      try {
        const { data: prior } = await adminDb
          .from('profiles')
          .select('subscription_status, subscription_grace_until, stripe_subscription_id, email, full_name')
          .eq('id', resolvedUid)
          .maybeSingle();
        priorStatus = String(prior?.subscription_status || '').toLowerCase().trim();
        priorGraceUntil = prior?.subscription_grace_until || null;
        priorEmail = prior?.email ? String(prior.email).trim() : null;
        priorFullName = prior?.full_name ? String(prior.full_name).trim() : null;

        // Replacement protection: never let an old replaced subscription downgrade the active one
        if (
          eventType === 'customer.subscription.deleted' &&
          prior?.stripe_subscription_id &&
          subObj?.id &&
          prior.stripe_subscription_id !== subObj.id
        ) {
          return;
        }
      } catch {
        // continue with best-effort state
      }

      let graceUntil: string | null = null;
      if (GRACE_ELIGIBLE.has(subStatus)) {
        if (priorGraceUntil && GRACE_ELIGIBLE.has(priorStatus)) {
          graceUntil = priorGraceUntil;
        } else {
          graceUntil = new Date(Date.now() + GRACE_PERIOD_MS).toISOString();
        }
      }

      const withinGrace =
        GRACE_ELIGIBLE.has(subStatus) &&
        Boolean(graceUntil) &&
        Date.parse(String(graceUntil)) > Date.now();
      const isEntitled =
        subStatus === 'active' ||
        subStatus === 'trialing' ||
        withinGrace;

      clearStripeSyncCachesForUser(resolvedUid, fallbackEmail || eventEmail || null);
      if (isDeleted || !isEntitled) {
        clearCheckoutEntitlementsForUser(resolvedUid, fallbackEmail || eventEmail || null);
      } else if (mappedPlan) {
        recordConfirmedRedirectSubscription({
          userId: resolvedUid,
          email: fallbackEmail || eventEmail || null,
          plan: mappedPlan,
          status: subStatus || 'active',
          verifiedBy: 'stripe_webhook',
        });
      }

      await updateProfileSubscriptionSafely(
        adminDb,
        resolvedUid,
        {
          subscription_plan: isEntitled && mappedPlan ? mappedPlan : 'free',
          subscription_status: subStatus || (isDeleted ? 'canceled' : 'inactive'),
          has_used_trial: true,
          subscription_updated_at: new Date().toISOString(),
          subscription_grace_until: graceUntil,
          ...(isDeleted || !isEntitled
            ? { subscription_cancelled_at: new Date().toISOString() }
            : { subscription_cancelled_at: null }),
        },
        {
          stripe_subscription_id: isDeleted ? null : subObj?.id || null,
          stripe_customer_id: typeof subObj?.customer === 'string' ? subObj.customer : subObj?.customer?.id || null,
          stripe_price_id: isDeleted ? null : priceId,
          ...(mappedPlan ? { [getTrialFieldForPlan(mappedPlan)]: true } : {}),
        }
      );

      // Schedule or clear automatic Stripe cancellation at the 3-day grace deadline
      const graceJustSet = graceUntil !== null && graceUntil !== priorGraceUntil;
      if (cfg.configured && subObj?.id) {
        const graceCleared = graceUntil === null && priorGraceUntil !== null && (subStatus === 'active' || subStatus === 'trialing');
        if (graceJustSet) {
          const cancelUnix = Math.floor(Date.parse(graceUntil!) / 1000);
          stripeApiRequest(`subscriptions/${encodeURIComponent(subObj.id)}`, cfg.secretKey, {
            method: 'POST',
            body: new URLSearchParams({ cancel_at: String(cancelUnix) }),
          }).catch(() => {});
        } else if (graceCleared) {
          stripeApiRequest(`subscriptions/${encodeURIComponent(subObj.id)}`, cfg.secretKey, {
            method: 'POST',
            body: new URLSearchParams({ cancel_at: '' }),
          }).catch(() => {});
        }
      }

      if (!isDeleted && GRACE_ELIGIBLE.has(subStatus) && graceJustSet && graceUntil) {
        sendGracePeriodStartedEmail({
          toEmail: priorEmail || fallbackEmail || eventEmail || null,
          fullName: priorFullName,
          plan: mappedPlan || 'paid',
          graceUntilIso: graceUntil,
          appUrl: cfg.appUrl,
        }).catch(() => {});
      }
    };

    if (eventType === 'checkout.session.completed' || eventType === 'checkout.session.async_payment_succeeded') {
      const paymentStatus = String(obj?.payment_status || '').toLowerCase().trim();
      if (paymentStatus === 'paid' || paymentStatus === 'no_payment_required') {
        const plan = mapStripePlan({ metadataPlan: obj?.metadata?.plan }) || 'progress';
        const subId = typeof obj?.subscription === 'string' ? obj.subscription : obj?.subscription?.id || null;
        const custId = typeof obj?.customer === 'string' ? obj.customer : obj?.customer?.id || null;
        const derivedStatus = paymentStatus === 'no_payment_required' ? 'trialing' : 'active';
        clearStripeSyncCachesForUser(resolvedUid, eventEmail || null);
        recordConfirmedRedirectSubscription({
          userId: resolvedUid,
          email: eventEmail || null,
          plan,
          status: derivedStatus,
          verifiedBy: 'stripe_webhook',
        });
        await updateProfileSubscriptionSafely(
          adminDb,
          resolvedUid,
          {
            subscription_plan: plan,
            subscription_status: derivedStatus,
            has_used_trial: true,
            subscription_grace_until: null,
            subscription_cancelled_at: null,
            subscription_updated_at: new Date().toISOString(),
          },
          {
            stripe_subscription_id: subId,
            stripe_customer_id: custId,
            [getTrialFieldForPlan(plan)]: true,
          }
        );
      }
    } else if (
      eventType === 'customer.subscription.created' ||
      eventType === 'customer.subscription.updated' ||
      eventType === 'customer.subscription.deleted' ||
      eventType === 'customer.subscription.paused' ||
      eventType === 'customer.subscription.resumed'
    ) {
      await syncSubscriptionObject(obj, eventEmail);
    } else if (
      eventType === 'invoice.paid' ||
      eventType === 'invoice.payment_succeeded' ||
      eventType === 'invoice.payment_failed' ||
      eventType === 'invoice.finalization_failed'
    ) {
      if (subIdFromEvent && cfg.configured) {
        const liveSub = await stripeApiRequest(
          `subscriptions/${encodeURIComponent(subIdFromEvent)}`,
          cfg.secretKey
        ).catch(() => null);
        if (liveSub?.id) {
          await syncSubscriptionObject(liveSub, eventEmail);
        }
      } else if (eventType === 'invoice.payment_failed' || eventType === 'invoice.finalization_failed') {
        await syncSubscriptionObject(
          {
            id: subIdFromEvent || null,
            status: 'past_due',
            customer: obj?.customer || null,
            metadata: obj?.metadata || {},
            items: obj?.lines || { data: [] },
          },
          eventEmail
        );
      }
    }

    return res.json({ received: true, updated: true, eventType });
  } catch (err: any) {
    console.error('[Stripe] webhook error:', err);
    return res.status(500).json({ success: false, error: err?.message || 'Webhook processing error.' });
  }
});

app.post('/api/checkout/process', async (req, res) => {
  try {
    const token = req.headers.authorization ? String(req.headers.authorization).replace(/^Bearer\s+/i, '').trim() : '';
    if (!token || token.startsWith('vault_tok_') || token.startsWith('washek_sess_') || token.split('.').length !== 3) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required to verify checkout.',
      });
    }

    const userClient = createStatelessSupabase(token);
    const { data: userData, error: userErr } = await userClient.auth.getUser(token);
    if (userErr || !userData?.user?.id) {
      return res.status(401).json({
        success: false,
        error: 'Invalid or expired session.',
      });
    }

    let { data: profile, error: procProfErr } = await userClient
      .from('profiles')
      .select('subscription_plan, subscription_status, stripe_price_id, has_used_trial, trial_used, trial_used_progress, trial_used_performance, trial_used_elite')
      .eq('id', userData.user.id)
      .maybeSingle();

    if (procProfErr && (procProfErr.code === '42703' || /column .* does not exist/i.test(String(procProfErr.message || '')))) {
      const fallback = await userClient
        .from('profiles')
        .select('subscription_plan, subscription_status, has_used_trial, trial_used')
        .eq('id', userData.user.id)
        .maybeSingle();
      profile = fallback.data;
    }

    const dbPlan = String(profile?.subscription_plan || 'free').toLowerCase().trim();
    const dbStatus = String(profile?.subscription_status || 'inactive').toLowerCase().trim();
    const isVerified =
      ['progress', 'performance', 'elite'].includes(dbPlan) &&
      ['active', 'trialing', 'past_due'].includes(dbStatus);

    if (!isVerified) {
      return res.status(402).json({
        success: false,
        verified: false,
        plan: 'free',
        status: dbStatus || 'inactive',
        error: 'Payment has not been confirmed by Stripe yet.',
      });
    }

    const trialUsedByPlan = {
      progress: Boolean(profile?.trial_used_progress || dbPlan === 'progress'),
      performance: Boolean(profile?.trial_used_performance || dbPlan === 'performance'),
      elite: Boolean(profile?.trial_used_elite || dbPlan === 'elite'),
    };

    return res.json({
      success: true,
      verified: true,
      message: `Verified ${dbPlan.charAt(0).toUpperCase() + dbPlan.slice(1)} plan.`,
      plan: dbPlan,
      status: dbStatus,
      hasUsedTrial: Boolean(profile?.has_used_trial || profile?.trial_used),
      trialUsedByPlan,
    });
  } catch (err: any) {
    console.error('[API] checkout verify error:', err);
    res.status(500).json({ success: false, error: err?.message || 'Failed to verify payment' });
  }
});

app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    backend: 'Google Gemini',
    model: 'gemini-3.5-flash-lite',
    hasKey: Boolean(process.env.GEMINI_API_KEY),
    billingProvider: 'stripe',
    supabaseConfigured: Boolean(SUPABASE_URL && SUPABASE_ANON_KEY),
    hasServiceRole: Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY),
  });
});

async function findAndCancelStripeSubscriptions(params: {
  cfg: ReturnType<typeof getServerStripeConfig>;
  profileReadClient: any;
  targetUuid?: string;
  targetEmail?: string;
  bodySubscriptionId?: string;
}): Promise<{
  foundIds: string[];
  canceledIds: string[];
  errors: string[];
  profilePlan: string;
  profileStatus: string;
  stripeSubscriptionId: string;
  stripeCustomerId: string;
  canceledPlans: PaidPlanKey[];
}> {
  const { cfg, profileReadClient, targetUuid = '', targetEmail = '', bodySubscriptionId = '' } = params;
  const subscriptionsToCancel = new Set<string>();
  const customerIds = new Set<string>();
  const errors: string[] = [];
  const canceledIds: string[] = [];
  const canceledPlanSet = new Set<PaidPlanKey>();

  if (typeof bodySubscriptionId === 'string' && /^sub_[a-zA-Z0-9]+$/.test(bodySubscriptionId.trim())) {
    subscriptionsToCancel.add(bodySubscriptionId.trim());
  }

  let profilePlan = 'free';
  let profileStatus = 'inactive';
  let stripeSubscriptionId = '';
  let stripeCustomerId = '';
  let stripeCheckoutSessionId = '';

  if (profileReadClient && isValidUUID(targetUuid)) {
    try {
      let prof: any = null;
      const { data: fullProf, error: fullErr } = await profileReadClient
        .from('profiles')
        .select('id, stripe_subscription_id, stripe_customer_id, stripe_price_id, stripe_checkout_session_id, subscription_plan, subscription_status')
        .eq('id', targetUuid)
        .maybeSingle();

      if (!fullErr && fullProf) {
        prof = fullProf;
      } else if (fullErr && (fullErr.code === '42703' || /column .* does not exist/i.test(String(fullErr.message || '')))) {
        const { data: extProf, error: extErr } = await profileReadClient
          .from('profiles')
          .select('id, stripe_subscription_id, stripe_customer_id, stripe_price_id, subscription_plan, subscription_status')
          .eq('id', targetUuid)
          .maybeSingle();
        if (!extErr && extProf) {
          prof = extProf;
        } else {
          const { data: baseProf } = await profileReadClient
            .from('profiles')
            .select('id, subscription_plan, subscription_status')
            .eq('id', targetUuid)
            .maybeSingle();
          prof = baseProf;
        }
      }

      if (prof) {
        profilePlan = normalizeServerPlan(prof.subscription_plan);
        profileStatus = String(prof.subscription_status || '').toLowerCase().trim();
        if (profilePlan === 'progress' || profilePlan === 'performance' || profilePlan === 'elite') {
          canceledPlanSet.add(profilePlan);
        }
        if (prof.stripe_price_id && STRIPE_PRICE_TO_PLAN[String(prof.stripe_price_id)]) {
          canceledPlanSet.add(STRIPE_PRICE_TO_PLAN[String(prof.stripe_price_id)]);
        }
        if (prof.stripe_subscription_id && /^sub_[a-zA-Z0-9]+$/.test(String(prof.stripe_subscription_id))) {
          stripeSubscriptionId = String(prof.stripe_subscription_id);
          subscriptionsToCancel.add(stripeSubscriptionId);
        }
        if (prof.stripe_customer_id && /^cus_[a-zA-Z0-9]+$/.test(String(prof.stripe_customer_id))) {
          stripeCustomerId = String(prof.stripe_customer_id);
          customerIds.add(stripeCustomerId);
        }
        if (prof.stripe_checkout_session_id && /^cs_[a-zA-Z0-9_]+$/.test(String(prof.stripe_checkout_session_id))) {
          stripeCheckoutSessionId = String(prof.stripe_checkout_session_id);
        }
      }
    } catch {
      // safe profile lookup fallback
    }
  }

  if (cfg.configured) {
    const cancelableStatuses = new Set(['active', 'trialing', 'past_due', 'unpaid', 'paused']);

    // 1. Check checkout session ID if saved on profile
    if (stripeCheckoutSessionId) {
      try {
        const cs = await stripeApiRequest(`checkout/sessions/${encodeURIComponent(stripeCheckoutSessionId)}`, cfg.secretKey);
        const csSubId = typeof cs?.subscription === 'string' ? cs.subscription : cs?.subscription?.id;
        const csCustId = typeof cs?.customer === 'string' ? cs.customer : cs?.customer?.id;
        const csPlan = mapStripePlan({ metadataPlan: cs?.metadata?.plan });
        if (csPlan) canceledPlanSet.add(csPlan);
        if (csSubId && /^sub_[a-zA-Z0-9]+$/.test(csSubId)) subscriptionsToCancel.add(csSubId);
        if (csCustId && /^cus_[a-zA-Z0-9]+$/.test(csCustId)) customerIds.add(csCustId);
      } catch {
        // ignore missing/expired checkout session
      }
    }

    // 2. Look up all matching customers by targetEmail (both search & exact list)
    const cleanTargetEmail = String(targetEmail || '').toLowerCase().trim();
    if (cleanTargetEmail) {
      const safeEmailForQuery = cleanTargetEmail.replace(/[\\"']/g, '');
      if (safeEmailForQuery) {
        try {
          const searchRes = await stripeApiRequest(
            `customers/search?query=${encodeURIComponent(`email:"${safeEmailForQuery}"`)}&limit=20`,
            cfg.secretKey
          );
          for (const c of searchRes?.data || []) {
            if (c?.id && !c.deleted) customerIds.add(c.id);
          }
        } catch {
          // ignore search failure
        }
      }
      try {
        const custList = await stripeApiRequest(
          `customers?email=${encodeURIComponent(cleanTargetEmail)}&limit=20`,
          cfg.secretKey
        );
        for (const c of custList?.data || []) {
          if (c?.id && !c.deleted) customerIds.add(c.id);
        }
      } catch (eErr) {
        console.warn('[Stripe] Email customer lookup note:', eErr);
      }
    }

    // 3. Collect all non-canceled subscriptions across every customer ID
    for (const custId of customerIds) {
      try {
        const custSubs = await stripeApiRequest(
          `subscriptions?customer=${encodeURIComponent(custId)}&status=all&limit=20`,
          cfg.secretKey
        );
        for (const s of custSubs?.data || []) {
          const st = String(s?.status || '').toLowerCase().trim();
          const pItem = s?.items?.data?.[0]?.price;
          const sp = mapStripePlan({
            metadataPlan: s?.metadata?.plan,
            priceId: typeof pItem === 'string' ? pItem : pItem?.id || null,
            unitAmountCents: pItem?.unit_amount ?? null,
          });
          if (sp) canceledPlanSet.add(sp);
          if (s?.id && cancelableStatuses.has(st)) {
            subscriptionsToCancel.add(s.id);
          }
        }
      } catch (cErr) {
        console.warn('[Stripe] Customer subscriptions lookup note:', cErr);
      }
    }

    // 4. Search subscriptions by metadata userId/user_id (handles different email used at Stripe Checkout)
    if (targetUuid && isValidUUID(targetUuid)) {
      for (const metaKey of ['userId', 'user_id']) {
        try {
          const subSearch = await stripeApiRequest(
            `subscriptions/search?query=${encodeURIComponent(`metadata['${metaKey}']:'${targetUuid}'`)}&limit=10`,
            cfg.secretKey
          );
          for (const s of subSearch?.data || []) {
            const st = String(s?.status || '').toLowerCase().trim();
            const pItem = s?.items?.data?.[0]?.price;
            const sp = mapStripePlan({
              metadataPlan: s?.metadata?.plan,
              priceId: typeof pItem === 'string' ? pItem : pItem?.id || null,
              unitAmountCents: pItem?.unit_amount ?? null,
            });
            if (sp) canceledPlanSet.add(sp);
            if (s?.id && cancelableStatuses.has(st)) {
              subscriptionsToCancel.add(s.id);
            }
          }
        } catch {
          // ignore subscription search unavailability
        }
      }
    }

    // 5. Cancel every collected Stripe subscription immediately
    for (const sId of subscriptionsToCancel) {
      try {
        await stripeApiRequest(`subscriptions/${encodeURIComponent(sId)}`, cfg.secretKey, {
          method: 'DELETE',
        });
        canceledIds.push(sId);
        console.log('[Stripe] Canceled subscription in Stripe:', sId);
      } catch (stripeErr: any) {
        const msg = String(stripeErr?.message || '');
        if (
          stripeErr?.status === 404 ||
          stripeErr?.stripeCode === 'resource_missing' ||
          /already canceled|not active|no such subscription/i.test(msg)
        ) {
          canceledIds.push(sId);
        } else {
          errors.push(msg || `Failed to cancel subscription ${sId}`);
          console.warn('[Stripe] Failed to cancel subscription:', sId, msg);
        }
      }
    }
  }

  return {
    foundIds: Array.from(subscriptionsToCancel),
    canceledIds,
    errors,
    profilePlan,
    profileStatus,
    stripeSubscriptionId,
    stripeCustomerId,
    canceledPlans: Array.from(canceledPlanSet),
  };
}

async function handleCancelStripeSubscription(req: express.Request, res: express.Response) {
  try {
    const { userId, email, accessToken, refreshToken, subscriptionId: bodySubId } = req.body || {};
    const cleanEmail = email ? String(email).trim().toLowerCase() : '';
    const authHeader = req.headers.authorization ? String(req.headers.authorization) : '';
    const origAuthToken =
      (authHeader.startsWith('Bearer ') ? authHeader.replace(/^Bearer\s+/i, '').trim() : '') ||
      (typeof accessToken === 'string' ? accessToken.trim() : '');
    let token = origAuthToken;
    const clientRefreshToken = typeof refreshToken === 'string' ? refreshToken.trim() : '';
    const clientSrvToken =
      typeof req.headers['x-washek-server-session'] === 'string'
        ? req.headers['x-washek-server-session'].trim()
        : '';

    let recoveredSession: any = null;
    let recoveredSyncNeeded = false;
    let verifiedLiveUser: any = null;
    let newSrvToken = '';

    const origIsJwtShape = Boolean(
      origAuthToken &&
        !origAuthToken.startsWith('vault_tok_') &&
        !origAuthToken.startsWith('washek_sess_') &&
        origAuthToken.split('.').length === 3
    );

    if (origIsJwtShape) {
      try {
        const { data: liveData, error: liveErr } = await createStatelessSupabase(token).auth.getUser(token);
        if (!liveErr && liveData?.user?.id) {
          verifiedLiveUser = liveData.user;
        }
      } catch {
        // expired or invalid JWT — attempt recovery below
      }
    }

    if (!verifiedLiveUser) {
      const earlySrvProofCancel = verifyServerSessionFromRequest(req, cleanEmail || undefined);
      const earlyExpProofCancel = origIsJwtShape
        ? await verifyExpiredSupabaseJwt(origAuthToken, cleanEmail || undefined)
        : null;
      const recovery = await tryRecoverSupabaseSession({
        authToken: origAuthToken,
        refreshToken: clientRefreshToken,
        serverSessionToken: clientSrvToken,
        cookieHeader: req.headers.cookie,
        targetEmail: earlyExpProofCancel?.email || earlySrvProofCancel?.email || cleanEmail,
        targetUserId: earlyExpProofCancel?.userId || earlySrvProofCancel?.userId || '',
        hasVerifiedProof: Boolean(earlySrvProofCancel || earlyExpProofCancel),
      });
      if (recovery?.session?.access_token) {
        token = recovery.session.access_token;
        recoveredSession = recovery.session;
        verifiedLiveUser = recovery.session.user || null;
        if (!verifiedLiveUser?.id) {
          try {
            const { data: recUserData } = await createStatelessSupabase(token).auth.getUser(token);
            if (recUserData?.user?.id) {
              verifiedLiveUser = recUserData.user;
            }
          } catch {
            // ignore
          }
        }
        const recEmail = (verifiedLiveUser?.email || cleanEmail || '').toLowerCase().trim();
        if (recEmail) {
          newSrvToken = createServerSessionToken(recEmail, verifiedLiveUser?.id || userId);
          setServerSessionCookie(res, newSrvToken, req);
        }
      } else if (recovery?.syncNeeded) {
        recoveredSyncNeeded = true;
      }
    }

    // Verify fallback cryptographic proofs so expired Supabase JWTs / server sessions NEVER lock out signed-in users
    const srvProof = verifyServerSessionFromRequest(req, cleanEmail || undefined);
    const expiredJwtProof =
      !verifiedLiveUser && origIsJwtShape
        ? await verifyExpiredSupabaseJwt(origAuthToken, cleanEmail || undefined)
        : null;
    const hasCryptographicProof = Boolean(
      verifiedLiveUser || recoveredSession || srvProof || expiredJwtProof || recoveredSyncNeeded
    );

    if (!hasCryptographicProof) {
      return res.status(401).json({
        success: false,
        code: 'AUTH_SESSION_EXPIRED',
        error: 'Please sign in to cancel your subscription.',
      });
    }

    const adminClient = getServiceRoleSupabase();
    let uid =
      verifiedLiveUser?.id ||
      recoveredSession?.user?.id ||
      expiredJwtProof?.userId ||
      (srvProof?.userId && isValidUUID(srvProof.userId) ? srvProof.userId : '') ||
      (isValidUUID(userId) ? String(userId) : '');
    const targetEmail = (
      verifiedLiveUser?.email ||
      recoveredSession?.user?.email ||
      expiredJwtProof?.email ||
      srvProof?.email ||
      cleanEmail ||
      ''
    )
      .toLowerCase()
      .trim();

    if (!uid && adminClient && targetEmail) {
      try {
        const { data: profByEmail } = await adminClient
          .from('profiles')
          .select('id')
          .ilike('email', targetEmail)
          .maybeSingle();
        if (profByEmail?.id) {
          uid = profByEmail.id;
        }
      } catch {
        // ignore lookup error
      }
    }

    // Refresh server session token when caller authenticated via expired JWT or server proof
    if (!newSrvToken && targetEmail && (expiredJwtProof || srvProof || verifiedLiveUser)) {
      newSrvToken = createServerSessionToken(targetEmail, uid || userId);
      setServerSessionCookie(res, newSrvToken, req);
    }

    const hasLiveJwt = Boolean(
      verifiedLiveUser?.id &&
        token &&
        !token.startsWith('vault_tok_') &&
        !token.startsWith('washek_sess_') &&
        token.split('.').length === 3
    );
    const userClient = hasLiveJwt ? createStatelessSupabase(token) : null;
    const cfg = getServerStripeConfig();

    // If Stripe secret lives only in Supabase Edge Function secrets and we hold a live JWT,
    // invoke the Edge Function from the server so Stripe + Postgres both cancel cleanly.
    if (!cfg.configured && hasLiveJwt) {
      try {
        const edgeRes = await fetch(`${SUPABASE_URL}/functions/v1/cancel-subscription`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
            apikey: SUPABASE_ANON_KEY,
          },
          body: JSON.stringify({
            userId: uid || undefined,
            email: targetEmail || undefined,
          }),
        });
        const edgeData: any = await edgeRes.json().catch(() => null);
        if (edgeRes.ok && edgeData?.success !== false) {
          clearCheckoutEntitlementsForUser(
            userId ? String(userId) : uid ? String(uid) : undefined,
            targetEmail || cleanEmail
          );
          clearStripeSyncCachesForUser(
            userId ? String(userId) : uid ? String(uid) : undefined,
            targetEmail || cleanEmail
          );
          return res.json({
            ...edgeData,
            success: true,
            plan: 'free',
            status: 'canceled',
            hasUsedTrial: true,
            ...(recoveredSession ? { refreshedSession: recoveredSession } : {}),
            ...(newSrvToken ? { serverSessionToken: newSrvToken } : {}),
          });
        }
      } catch (edgeCancelErr) {
        console.debug('[Stripe] cancel-subscription Edge proxy note:', edgeCancelErr);
      }
    }

    // Collect and cancel all matching Stripe subscriptions when Stripe API is configured on Express
    const cancelResult = await findAndCancelStripeSubscriptions({
      cfg,
      profileReadClient: adminClient || userClient,
      targetUuid: uid,
      targetEmail,
      bodySubscriptionId: typeof bodySubId === 'string' ? bodySubId : '',
    });
    const subscriptionsToCancel = new Set(cancelResult.foundIds);

    // Update Supabase profile to free/canceled using service role if available, otherwise live user client
    const dbClient = adminClient || userClient;
    const perPlanCancelPatch: Record<string, boolean> = {};
    for (const cp of cancelResult.canceledPlans || []) {
      perPlanCancelPatch[getTrialFieldForPlan(cp)] = true;
    }

    if (dbClient && isValidUUID(uid)) {
      await updateProfileSubscriptionSafely(
        dbClient,
        uid,
        {
          subscription_plan: 'free',
          subscription_status: 'canceled',
          has_used_trial: true,
          subscription_cancelled_at: new Date().toISOString(),
          subscription_updated_at: new Date().toISOString(),
        },
        {
          stripe_subscription_id: null,
          stripe_price_id: null,
          ...perPlanCancelPatch,
        }
      );
    }

    let updatedProfile: any = null;
    if (dbClient && isValidUUID(uid)) {
      try {
        const { data: profAfter, error: profAfterErr } = await dbClient
          .from('profiles')
          .select('id, subscription_plan, subscription_status, trial_used_progress, trial_used_performance, trial_used_elite')
          .eq('id', uid)
          .maybeSingle();
        if (!profAfterErr && profAfter) {
          updatedProfile = profAfter;
        } else {
          const { data: baseAfter } = await dbClient
            .from('profiles')
            .select('id, subscription_plan, subscription_status')
            .eq('id', uid)
            .maybeSingle();
          if (baseAfter) updatedProfile = baseAfter;
        }
      } catch {
        // ignore read failure
      }
    }

    const trialUsedByPlan = {
      progress: Boolean(updatedProfile?.trial_used_progress || cancelResult.canceledPlans.includes('progress')),
      performance: Boolean(updatedProfile?.trial_used_performance || cancelResult.canceledPlans.includes('performance')),
      elite: Boolean(updatedProfile?.trial_used_elite || cancelResult.canceledPlans.includes('elite')),
    };

    clearCheckoutEntitlementsForUser(
      userId ? String(userId) : uid ? String(uid) : undefined,
      targetEmail || cleanEmail
    );
    clearStripeSyncCachesForUser(
      userId ? String(userId) : uid ? String(uid) : undefined,
      targetEmail || cleanEmail
    );

    return res.json({
      success: true,
      alreadyCanceled: subscriptionsToCancel.size === 0,
      localOnly: !dbClient || !isValidUUID(uid),
      message: 'Subscription canceled. Account is now on Free Plan.',
      plan: 'free',
      status: 'canceled',
      hasUsedTrial: true,
      trialUsedByPlan,
      user: updatedProfile || (uid ? { id: uid, subscription_plan: 'free', subscription_status: 'canceled', ...perPlanCancelPatch } : null),
      ...(recoveredSession ? { refreshedSession: recoveredSession } : {}),
      ...(newSrvToken ? { serverSessionToken: newSrvToken } : {}),
    });
  } catch (err: any) {
    console.error('[Stripe] cancel-subscription error:', err);
    return res.status(500).json({
      success: false,
      error: err?.message || 'Failed to cancel subscription',
    });
  }
}

app.post('/api/cancel-subscription', handleCancelStripeSubscription);

app.post('/api/checkout/pending', (req, res) => {
  try {
    const { userId, email, plan, sessionId, trial, serverSessionToken, refreshToken } = req.body || {};
    const cleanPlan = String(plan || '').toLowerCase().trim();
    const cleanEmail = email ? String(email).trim().toLowerCase() : '';
    const cleanUid = userId ? String(userId).trim() : '';
    const hdrSrvTok =
      typeof req.headers['x-washek-server-session'] === 'string'
        ? req.headers['x-washek-server-session'].trim()
        : '';
    const cookies = parseCookies(req.headers.cookie);
    const resolvedSrvToken =
      (typeof serverSessionToken === 'string' && serverSessionToken.trim()) ||
      hdrSrvTok ||
      cookies['washek_srv_sess'] ||
      '';
    const cleanRefresh = typeof refreshToken === 'string' ? refreshToken.trim() : '';

    if (cleanPlan && ['progress', 'performance', 'elite'].includes(cleanPlan)) {
      recordPendingCheckoutEntry({
        plan: cleanPlan,
        userId: cleanUid || undefined,
        email: cleanEmail || undefined,
        sessionId: sessionId ? String(sessionId).trim() : null,
        trial: typeof trial === 'boolean' ? trial : undefined,
        serverSessionToken: resolvedSrvToken || undefined,
        refreshToken: cleanRefresh || undefined,
        timestamp: Date.now(),
      });
    }
    res.json({ success: true, plan: cleanPlan || null });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message });
  }
});

app.post('/api/checkout/pending/clear', (req, res) => {
  try {
    const { userId, email } = req.body || {};
    clearPendingCheckoutForUser(userId ? String(userId) : null, email ? String(email) : null);
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message });
  }
});

app.get('/api/checkout/pending', (req, res) => {
  try {
    const userId = req.query.userId ? String(req.query.userId).trim() : '';
    const email = req.query.email ? String(req.query.email).toLowerCase().trim() : '';
    const found = getFreshPendingCheckoutEntry(userId, email);
    res.json({
      success: true,
      plan: found?.plan || null,
      sessionId: found?.sessionId || null,
      trial: typeof found?.trial === 'boolean' ? found.trial : null,
      userId: found?.userId || null,
      email: found?.email || null,
      serverSessionToken: found?.serverSessionToken || null,
      timestamp: found?.timestamp || null,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message });
  }
});

const edgeStripeSyncCache = new Map<string, { plan: string; status: string; timestamp: number; checkedAt: number; downgraded?: boolean }>();
const edgeStripeSyncInFlight = new Map<
  string,
  Promise<{ active: boolean; plan: string; status: string; timestamp: number; downgraded?: boolean } | null>
>();

async function syncStripeEntitlementViaSupabaseEdge(params: {
  rawToken?: string | null;
  userId?: string | null;
  email?: string | null;
  cancelledAtIso?: string | null;
}): Promise<{ active: boolean; plan: string; status: string; timestamp: number; downgraded?: boolean } | null> {
  const rawToken = params.rawToken ? String(params.rawToken).trim() : '';
  const userId = params.userId ? String(params.userId).trim() : '';
  const cleanEmail = params.email ? String(params.email).toLowerCase().trim() : '';
  if (!rawToken || rawToken.split('.').length !== 3) {
    return null;
  }

  const cacheKey = userId || cleanEmail || rawToken.slice(-24);
  const cached = edgeStripeSyncCache.get(cacheKey);
  if (cached && Date.now() - cached.checkedAt < 30_000) {
    if (cached.downgraded) {
      return { active: false, plan: 'free', status: cached.status || 'canceled', timestamp: cached.timestamp, downgraded: true };
    }
    if (cached.plan !== 'free' && SERVER_ACTIVE_SUBSCRIPTION_STATUSES.has(cached.status)) {
      const cancelMs = params.cancelledAtIso ? Date.parse(String(params.cancelledAtIso)) : 0;
      if (!cancelMs || cached.timestamp > cancelMs) {
        return { active: true, plan: cached.plan, status: cached.status, timestamp: cached.timestamp };
      }
    }
    return null;
  }

  const existingPromise = edgeStripeSyncInFlight.get(cacheKey);
  if (existingPromise) {
    return existingPromise;
  }

  const runSync = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5500);
    try {
      const fnRes = await fetch(`${SUPABASE_URL}/functions/v1/create-checkout-session`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: SUPABASE_ANON_KEY,
          Authorization: `Bearer ${rawToken}`,
        },
        body: JSON.stringify({ action: 'sync_subscription' }),
        signal: controller.signal,
      });

      const data = await fnRes.json().catch(() => null);
      const plan = normalizeServerPlan(data?.plan);
      const status = String(data?.status || 'active').toLowerCase().trim();
      if (fnRes.ok && data?.downgraded) {
        const ts = Date.now();
        edgeStripeSyncCache.set(cacheKey, { plan: 'free', status: status || 'canceled', timestamp: ts, checkedAt: ts, downgraded: true });
        return { active: false, plan: 'free', status: status || 'canceled', timestamp: ts, downgraded: true };
      }
      if (fnRes.ok && data?.verified && plan !== 'free' && SERVER_ACTIVE_SUBSCRIPTION_STATUSES.has(status)) {
        const ts = Date.now();
        edgeStripeSyncCache.set(cacheKey, { plan, status, timestamp: ts, checkedAt: ts });
        recordConfirmedRedirectSubscription({
          userId: userId || null,
          email: cleanEmail || null,
          plan,
          status,
          verifiedBy: 'stripe_edge_sync',
        });
        return { active: true, plan, status, timestamp: ts };
      }

      edgeStripeSyncCache.set(cacheKey, { plan: 'free', status: 'inactive', timestamp: Date.now(), checkedAt: Date.now() });
    } catch (err: any) {
      const isAbort = err?.name === 'AbortError' || /aborted/i.test(String(err?.message || ''));
      // Cache brief negative backoff on timeout/network errors so concurrent/repeated calls don't spam aborts
      edgeStripeSyncCache.set(cacheKey, {
        plan: 'free',
        status: 'inactive',
        timestamp: Date.now(),
        checkedAt: Date.now() - 20_000, // 10s effective cooldown
      });
      if (!isAbort) {
        console.debug('[Stripe] Edge sync_subscription check note:', err?.message || String(err));
      }
    } finally {
      clearTimeout(timer);
      edgeStripeSyncInFlight.delete(cacheKey);
    }
    return null;
  })();

  edgeStripeSyncInFlight.set(cacheKey, runSync);
  return runSync;
}

const emailStripeSyncCache = new Map<string, { plan: string; status: string; timestamp: number; checkedAt: number; customerFound?: boolean }>();

async function syncStripeEntitlementByEmail(
  email?: string | null,
  cancelledAtIso?: string | null
): Promise<{ active: boolean; plan: string; status: string; timestamp: number; customerFound?: boolean } | null> {
  const cleanEmail = email ? String(email).toLowerCase().trim() : '';
  if (!cleanEmail || !cleanEmail.includes('@')) return null;

  const cfg = getServerStripeConfig();
  if (!cfg.configured) return null;

  const cancelMs = cancelledAtIso ? Date.parse(String(cancelledAtIso)) : 0;
  const cached = emailStripeSyncCache.get(cleanEmail);
  if (cached && Date.now() - cached.checkedAt < 30_000) {
    if (cached.plan !== 'free' && SERVER_ACTIVE_SUBSCRIPTION_STATUSES.has(cached.status)) {
      if (!cancelMs || cached.timestamp > cancelMs) {
        return { active: true, plan: cached.plan, status: cached.status, timestamp: cached.timestamp, customerFound: true };
      }
    }
    if (cached.customerFound && cached.plan === 'free') {
      return { active: false, plan: 'free', status: cached.status || 'canceled', timestamp: cached.timestamp, customerFound: true };
    }
    return null;
  }

  try {
    const customersRes = await stripeApiRequest(
      `customers?email=${encodeURIComponent(cleanEmail)}&limit=10`,
      cfg.secretKey
    );
    const customers = Array.isArray(customersRes?.data) ? customersRes.data : [];
    let bestPlan = 'free';
    let bestStatus = 'inactive';
    let bestCreatedMs = 0;
    let sawTerminalStatus = '';

    for (const cust of customers) {
      if (!cust?.id) continue;
      const subsRes = await stripeApiRequest(
        `subscriptions?customer=${encodeURIComponent(cust.id)}&status=all&limit=5`,
        cfg.secretKey
      );
      const subs = Array.isArray(subsRes?.data) ? subsRes.data : [];
      for (const sub of subs) {
        const subStatus = String(sub?.status || '').toLowerCase().trim();
        if (!SERVER_ACTIVE_SUBSCRIPTION_STATUSES.has(subStatus)) {
          if (['canceled', 'unpaid', 'incomplete_expired'].includes(subStatus)) {
            sawTerminalStatus = subStatus;
          }
          continue;
        }
        const createdMs = Number(sub?.created || 0) * 1000;
        if (cancelMs && createdMs && createdMs < cancelMs) continue;
        const priceItem = sub?.items?.data?.[0]?.price;
        const mappedPlan = mapStripePlan({
          metadataPlan: sub?.metadata?.plan,
          priceId: priceItem?.id || null,
          unitAmountCents: priceItem?.unit_amount ?? null,
        });
        if (mappedPlan && (bestPlan === 'free' || hasRequiredServerPlan(mappedPlan, bestPlan))) {
          bestPlan = mappedPlan;
          bestStatus = subStatus;
          bestCreatedMs = Math.max(bestCreatedMs, createdMs || Date.now());
        }
      }
    }

    if (bestPlan !== 'free' && SERVER_ACTIVE_SUBSCRIPTION_STATUSES.has(bestStatus)) {
      const ts = bestCreatedMs || Date.now();
      emailStripeSyncCache.set(cleanEmail, {
        plan: bestPlan,
        status: bestStatus,
        timestamp: ts,
        checkedAt: Date.now(),
        customerFound: true,
      });
      recordConfirmedRedirectSubscription({
        email: cleanEmail,
        plan: bestPlan,
        status: bestStatus,
        verifiedBy: 'stripe_email_sync',
      });
      return { active: true, plan: bestPlan, status: bestStatus, timestamp: ts, customerFound: true };
    }

    const terminalStatus = sawTerminalStatus || 'canceled';
    emailStripeSyncCache.set(cleanEmail, {
      plan: 'free',
      status: customers.length > 0 ? terminalStatus : 'inactive',
      timestamp: Date.now(),
      checkedAt: Date.now(),
      customerFound: customers.length > 0,
    });
    if (customers.length > 0) {
      clearCheckoutEntitlementsForUser(null, cleanEmail);
      return { active: false, plan: 'free', status: terminalStatus, timestamp: Date.now(), customerFound: true };
    }
  } catch (err) {
    console.debug('[Stripe] syncStripeEntitlementByEmail note:', err);
  }
  return null;
}

function clearStripeSyncCachesForUser(userId?: string | null, email?: string | null) {
  const cleanUid = userId ? String(userId).trim() : '';
  const cleanEmail = email ? String(email).toLowerCase().trim() : '';
  if (cleanUid) edgeStripeSyncCache.delete(cleanUid);
  if (cleanEmail) {
    edgeStripeSyncCache.delete(cleanEmail);
    emailStripeSyncCache.delete(cleanEmail);
  }
}

async function resolveAuthProfileEntitlement(params: {
  email?: string | null;
  userId?: string | null;
  profileRow?: any | null;
  accessToken?: string | null;
}) {
  const cleanEmail = params.email ? String(params.email).toLowerCase().trim() : '';
  const cleanUid = params.userId ? String(params.userId).trim() : '';
  let profileRow = params.profileRow || null;

  const adminDb = getServiceRoleSupabase();
  if (!profileRow && adminDb) {
    try {
      if (cleanUid && isValidUUID(cleanUid)) {
        const { data } = await adminDb
          .from('profiles')
          .select('*')
          .eq('id', cleanUid)
          .maybeSingle();
        if (data) profileRow = data;
      }
      if (!profileRow && cleanEmail) {
        const { data } = await adminDb
          .from('profiles')
          .select('*')
          .ilike('email', cleanEmail)
          .maybeSingle();
        if (data) profileRow = data;
      }
    } catch {
      // ignore service role profile lookup error
    }
  }

  let effectivePlan = resolveEffectivePlanFromServerRecords({
    profileRow,
    userId: profileRow?.id || cleanUid || null,
    email: cleanEmail || null,
  });

  const redirectRec = getConfirmedRedirectRecord(
    profileRow?.id || cleanUid || null,
    cleanEmail || null,
    profileRow?.subscription_cancelled_at || null
  );

  let effectiveStatus =
    effectivePlan !== 'free'
      ? (SERVER_ACTIVE_SUBSCRIPTION_STATUSES.has(String(profileRow?.subscription_status || '').toLowerCase().trim()) &&
          normalizeServerPlan(profileRow?.subscription_plan) === effectivePlan
          ? String(profileRow.subscription_status).toLowerCase().trim()
          : redirectRec?.status || 'active')
      : String(profileRow?.subscription_status || 'inactive').toLowerCase().trim() || 'inactive';

  let edgeDowngraded = false;
  if (params.accessToken) {
    const syncedEdge = await syncStripeEntitlementViaSupabaseEdge({
      rawToken: params.accessToken,
      userId: profileRow?.id || cleanUid || null,
      email: cleanEmail || null,
      cancelledAtIso: profileRow?.subscription_cancelled_at || null,
    });
    if (syncedEdge?.downgraded) {
      edgeDowngraded = true;
    } else if (
      syncedEdge?.active &&
      syncedEdge.plan !== 'free' &&
      hasRequiredServerPlan(syncedEdge.plan, effectivePlan) &&
      syncedEdge.plan !== effectivePlan
    ) {
      effectivePlan = syncedEdge.plan;
      effectiveStatus = syncedEdge.status || 'active';
    }
  }

  const shouldCheckEmailStripe =
    Boolean(cleanEmail) &&
    (edgeDowngraded || effectiveStatus !== 'canceled');

  if (shouldCheckEmailStripe) {
    const syncedStripe = await syncStripeEntitlementByEmail(
      cleanEmail,
      profileRow?.subscription_cancelled_at || null
    );
    if (syncedStripe?.active && syncedStripe.plan !== 'free') {
      edgeDowngraded = false;
      if (hasRequiredServerPlan(syncedStripe.plan, effectivePlan) && syncedStripe.plan !== effectivePlan) {
        effectivePlan = syncedStripe.plan;
        effectiveStatus = syncedStripe.status || 'active';
      }
      if (!SERVER_ACTIVE_SUBSCRIPTION_STATUSES.has(effectiveStatus)) {
        effectiveStatus = syncedStripe.status || 'active';
      }
    } else if (syncedStripe?.customerFound && !syncedStripe.active && effectivePlan !== 'free') {
      effectivePlan = 'free';
      effectiveStatus = syncedStripe.status || 'canceled';
      clearCheckoutEntitlementsForUser(profileRow?.id || cleanUid || null, cleanEmail || null);
      const targetUid = profileRow?.id || (isValidUUID(cleanUid) ? cleanUid : '');
      if (adminDb && targetUid) {
        updateProfileSubscriptionSafely(adminDb, targetUid, {
          subscription_plan: 'free',
          subscription_status: effectiveStatus,
          subscription_grace_until: null,
          subscription_cancelled_at: new Date().toISOString(),
          subscription_updated_at: new Date().toISOString(),
        }, {
          stripe_subscription_id: null,
        }).catch(() => {});
      }
    } else if (edgeDowngraded && !syncedStripe && !getServerStripeConfig().configured) {
      effectivePlan = 'free';
      effectiveStatus = 'canceled';
      clearCheckoutEntitlementsForUser(profileRow?.id || cleanUid || null, cleanEmail || null);
    }
  } else if (edgeDowngraded && !getServerStripeConfig().configured) {
    effectivePlan = 'free';
    effectiveStatus = 'canceled';
    clearCheckoutEntitlementsForUser(profileRow?.id || cleanUid || null, cleanEmail || null);
  }

  return {
    subscription_plan: effectivePlan,
    subscription_status: effectiveStatus,
    subscription_tier: effectivePlan,
    profileRow,
  };
}

app.get('/api/stripe/entitlement', async (req, res) => {
  try {
    const queryEmail = req.query.email ? String(req.query.email).toLowerCase().trim() : '';
    const queryCancelledAt = req.query.cancelledAt ? String(req.query.cancelledAt).trim() : null;
    const srvProof = verifyServerSessionFromRequest(req, queryEmail || undefined);

    const authHeader = req.headers.authorization;
    let rawToken =
      authHeader && authHeader.startsWith('Bearer ')
        ? authHeader.replace(/^Bearer\s+/i, '').trim()
        : '';
    const headerRefresh =
      typeof req.headers['x-washek-refresh-token'] === 'string'
        ? req.headers['x-washek-refresh-token'].trim()
        : '';
    const headerSrvSess =
      typeof req.headers['x-washek-server-session'] === 'string'
        ? req.headers['x-washek-server-session'].trim()
        : '';
    const hasJwt =
      Boolean(rawToken) &&
      !rawToken.startsWith('vault_tok_') &&
      !rawToken.startsWith('washek_sess_') &&
      rawToken.split('.').length === 3;

    let verifiedJwtUid = '';
    let verifiedJwtEmail = '';
    let userClient: any = null;
    let isValidLiveJwt = false;
    let recoveredSession: any = null;
    let newSrvToken = '';

    if (hasJwt) {
      const localActive = await verifyActiveSupabaseJwtLocally(rawToken);
      if (localActive?.id) {
        userClient = createStatelessSupabase(rawToken);
        verifiedJwtUid = localActive.id;
        verifiedJwtEmail = localActive.email ? String(localActive.email).toLowerCase().trim() : '';
        isValidLiveJwt = true;
      } else {
        try {
          userClient = createStatelessSupabase(rawToken);
          const { data: authData } = await Promise.race([
            userClient.auth.getUser(rawToken),
            new Promise<{ data: null }>((resolve) => setTimeout(() => resolve({ data: null }), 3000)),
          ]);
          if (authData?.user?.id) {
            verifiedJwtUid = authData.user.id;
            verifiedJwtEmail = authData.user.email ? String(authData.user.email).toLowerCase().trim() : '';
            isValidLiveJwt = true;
            cacheVerifiedJwtUser(rawToken, authData.user, Date.now() + 60_000);
          }
        } catch {
          // ignore and try expired JWT JWKS signature
        }
      }
      if (!verifiedJwtUid) {
        const expId = await verifyExpiredSupabaseJwt(rawToken);
        if (expId?.userId) {
          verifiedJwtUid = expId.userId;
          verifiedJwtEmail = expId.email || '';
        }
      }
    }

    // Only attempt recovery on GET /api/stripe/entitlement when we have a cryptographically verified proof
    // or a refresh token — AND always return any rotated session back to the client so single-use tokens are NEVER discarded!
    const hasEntVerifiedProof = Boolean(srvProof || verifiedJwtUid);
    if (!isValidLiveJwt && (headerRefresh || hasEntVerifiedProof)) {
      try {
        const rec = await tryRecoverSupabaseSession({
          authToken: hasJwt ? rawToken : '',
          refreshToken: headerRefresh,
          serverSessionToken: headerSrvSess,
          cookieHeader: req.headers.cookie,
          targetEmail: verifiedJwtEmail || srvProof?.email || queryEmail || '',
          targetUserId: verifiedJwtUid || srvProof?.userId || '',
          hasVerifiedProof: hasEntVerifiedProof,
        });
        if (rec?.session?.access_token) {
          rawToken = rec.session.access_token;
          recoveredSession = rec.session;
          userClient = createStatelessSupabase(rawToken);
          isValidLiveJwt = true;
          if (rec.session.user?.id) verifiedJwtUid = rec.session.user.id;
          if (rec.session.user?.email) {
            verifiedJwtEmail = String(rec.session.user.email).toLowerCase().trim();
          }
          const recEmailForSrv = verifiedJwtEmail || srvProof?.email || queryEmail || '';
          if (recEmailForSrv) {
            newSrvToken = createServerSessionToken(recEmailForSrv, verifiedJwtUid || srvProof?.userId || undefined);
            setServerSessionCookie(res, newSrvToken, req);
          }
        }
      } catch {
        // ignore recovery note
      }
    }

    const effectiveUid = verifiedJwtUid || srvProof?.userId || '';
    const effectiveEmail = verifiedJwtEmail || srvProof?.email || '';

    if (!effectiveUid && !effectiveEmail) {
      return res.json({ active: false, plan: 'free', status: 'inactive' });
    }

    const entFullSelect =
      'id, email, subscription_plan, subscription_status, subscription_grace_until, subscription_cancelled_at, subscription_updated_at, stripe_customer_id, stripe_subscription_id, stripe_price_id, has_used_trial, trial_used, trial_used_progress, trial_used_performance, trial_used_elite';
    const entBaseSelect =
      'id, email, subscription_plan, subscription_status, subscription_grace_until, subscription_cancelled_at, subscription_updated_at';
    const adminDb = getServiceRoleSupabase();
    const lookupDb = adminDb || userClient;
    let profRow: any = null;
    if (lookupDb) {
      try {
        if (effectiveUid && isValidUUID(effectiveUid)) {
          const { data, error: eErr } = await lookupDb
            .from('profiles')
            .select(entFullSelect)
            .eq('id', effectiveUid)
            .maybeSingle();
          if (!eErr) {
            profRow = data;
          } else {
            const { data: baseData } = await lookupDb
              .from('profiles')
              .select(entBaseSelect)
              .eq('id', effectiveUid)
              .maybeSingle();
            profRow = baseData;
          }
        }
        if (!profRow && effectiveEmail) {
          const { data, error: eErr } = await lookupDb
            .from('profiles')
            .select(entFullSelect)
            .ilike('email', effectiveEmail)
            .maybeSingle();
          if (!eErr) {
            profRow = data;
          } else {
            const { data: baseData } = await lookupDb
              .from('profiles')
              .select(entBaseSelect)
              .ilike('email', effectiveEmail)
              .maybeSingle();
            profRow = baseData;
          }
        }
      } catch {
        // ignore profile lookup error
      }
    }

    const cancelledAt = profRow?.subscription_cancelled_at || queryCancelledAt || null;
    let bestPlan = resolveEffectivePlanFromServerRecords({
      profileRow: profRow,
      userId: profRow?.id || effectiveUid || null,
      email: effectiveEmail || null,
    });
    const rec = getConfirmedRedirectRecord(profRow?.id || effectiveUid, effectiveEmail, cancelledAt);
    const dbStatus = String(profRow?.subscription_status || '').toLowerCase().trim();
    let bestStatus =
      bestPlan !== 'free'
        ? (isServerStatusWithinGrace(dbStatus, profRow?.subscription_grace_until) &&
            normalizeServerPlan(profRow?.subscription_plan) === bestPlan
            ? dbStatus
            : rec?.status || 'active')
        : (dbStatus || 'inactive');
    let bestTimestamp = rec?.timestamp || Date.now();
    let bestVerifiedBy = rec?.verifiedBy || (bestPlan !== 'free' ? 'postgres_profile' : 'none');

    let edgeDowngraded = false;
    let edgeStatus = 'canceled';
    if (isValidLiveJwt) {
      const synced = await syncStripeEntitlementViaSupabaseEdge({
        rawToken,
        userId: profRow?.id || effectiveUid,
        email: effectiveEmail,
        cancelledAtIso: cancelledAt,
      });
      if (synced?.downgraded) {
        edgeDowngraded = true;
        edgeStatus = synced.status || 'canceled';
      } else if (
        synced?.active &&
        synced.plan !== 'free' &&
        hasRequiredServerPlan(synced.plan, bestPlan) &&
        synced.plan !== bestPlan
      ) {
        bestPlan = synced.plan;
        bestStatus = synced.status || 'active';
        bestTimestamp = synced.timestamp;
        bestVerifiedBy = 'stripe_edge_sync';
      }
    }

    if (effectiveEmail && (edgeDowngraded || bestStatus !== 'canceled')) {
      const emailSynced = await syncStripeEntitlementByEmail(effectiveEmail, cancelledAt);
      if (emailSynced?.active && emailSynced.plan !== 'free') {
        edgeDowngraded = false;
        if (hasRequiredServerPlan(emailSynced.plan, bestPlan) && emailSynced.plan !== bestPlan) {
          bestPlan = emailSynced.plan;
          bestStatus = emailSynced.status || 'active';
          bestTimestamp = emailSynced.timestamp;
          bestVerifiedBy = 'stripe_email_sync';
        } else if (!isServerStatusWithinGrace(bestStatus, profRow?.subscription_grace_until)) {
          bestStatus = emailSynced.status || 'active';
          bestTimestamp = emailSynced.timestamp;
          bestVerifiedBy = 'stripe_email_sync';
        }
        const targetUid = profRow?.id || (isValidUUID(effectiveUid) ? effectiveUid : '');
        const writeDb = adminDb || (isValidLiveJwt ? userClient : null);
        if (writeDb && targetUid && (!profRow || normalizeServerPlan(profRow.subscription_plan) !== bestPlan)) {
          updateProfileSubscriptionSafely(writeDb, targetUid, {
            subscription_plan: bestPlan,
            subscription_status: bestStatus,
            subscription_grace_until: null,
            subscription_cancelled_at: null,
            subscription_updated_at: new Date().toISOString(),
          }, {}).catch(() => {});
        }
      } else if (emailSynced?.customerFound && !emailSynced.active) {
        bestPlan = 'free';
        bestStatus = emailSynced.status || 'canceled';
        bestVerifiedBy = 'stripe_email_sync';
        clearCheckoutEntitlementsForUser(profRow?.id || effectiveUid || null, effectiveEmail || null);
        const targetUid = profRow?.id || (isValidUUID(effectiveUid) ? effectiveUid : '');
        if (adminDb && targetUid) {
          updateProfileSubscriptionSafely(adminDb, targetUid, {
            subscription_plan: 'free',
            subscription_status: bestStatus,
            subscription_grace_until: null,
            subscription_cancelled_at: new Date().toISOString(),
            subscription_updated_at: new Date().toISOString(),
          }, {
            stripe_subscription_id: null,
          }).catch(() => {});
        }
      } else if (edgeDowngraded && !emailSynced && !getServerStripeConfig().configured) {
        bestPlan = 'free';
        bestStatus = edgeStatus;
        bestVerifiedBy = 'stripe_edge_sync';
        clearCheckoutEntitlementsForUser(profRow?.id || effectiveUid || null, effectiveEmail || null);
      }
    } else if (edgeDowngraded && !getServerStripeConfig().configured) {
      bestPlan = 'free';
      bestStatus = edgeStatus;
      bestVerifiedBy = 'stripe_edge_sync';
      clearCheckoutEntitlementsForUser(profRow?.id || effectiveUid || null, effectiveEmail || null);
    }

    const trialUsedByPlan = await resolveTrialUsedByPlanServer({
      profile: profRow,
      cfg: getServerStripeConfig(),
      email: effectiveEmail || profRow?.email || null,
    });
    if (bestPlan === 'progress' || bestPlan === 'performance' || bestPlan === 'elite') {
      trialUsedByPlan[bestPlan] = true;
    }

    if (bestPlan !== 'free' && isServerStatusWithinGrace(bestStatus, profRow?.subscription_grace_until)) {
      recordConfirmedRedirectSubscription({
        userId: profRow?.id || effectiveUid || null,
        email: effectiveEmail || null,
        plan: bestPlan,
        status: bestStatus,
        verifiedBy: bestVerifiedBy,
      });
      return res.json({
        active: true,
        plan: bestPlan,
        status: bestStatus,
        graceUntil: profRow?.subscription_grace_until || null,
        timestamp: bestTimestamp,
        verifiedBy: bestVerifiedBy,
        trialUsedByPlan,
        ...(recoveredSession ? { recoveredSession } : {}),
        ...(newSrvToken ? { serverSessionToken: newSrvToken } : {}),
      });
    }

    return res.json({
      active: false,
      plan: 'free',
      status: bestStatus || 'inactive',
      downgraded: bestStatus === 'canceled' || bestStatus === 'unpaid' || bestStatus === 'incomplete_expired',
      trialUsedByPlan,
      ...(recoveredSession ? { recoveredSession } : {}),
      ...(newSrvToken ? { serverSessionToken: newSrvToken } : {}),
    });
  } catch (err: any) {
    return res.status(500).json({ active: false, plan: 'free', error: err?.message });
  }
});

app.post('/api/stripe/confirm-redirect', async (req, res) => {
  try {
    const { userId, email, sessionId } = req.body || {};
    const cleanUid = userId ? String(userId).trim() : '';
    const cleanEmail = email ? String(email).toLowerCase().trim() : '';
    const cleanSessionId = sessionId ? String(sessionId).trim() : '';

    const authHeader = req.headers.authorization ? String(req.headers.authorization) : '';
    const rawToken = authHeader.startsWith('Bearer ') ? authHeader.replace(/^Bearer\s+/i, '').trim() : '';
    const isJwt =
      Boolean(rawToken) &&
      !rawToken.startsWith('vault_tok_') &&
      !rawToken.startsWith('washek_sess_') &&
      rawToken.split('.').length === 3;

    let callerUid = '';
    let callerEmail = '';
    let liveJwt = false;
    if (isJwt) {
      try {
        const { data: uData } = await createStatelessSupabase(rawToken).auth.getUser(rawToken);
        if (uData?.user?.id) {
          callerUid = uData.user.id;
          callerEmail = uData.user.email ? String(uData.user.email).toLowerCase().trim() : '';
          liveJwt = true;
        }
      } catch {
        // ignore
      }
      if (!callerUid) {
        const exp = await verifyExpiredSupabaseJwt(rawToken);
        if (exp?.userId) {
          callerUid = exp.userId;
          callerEmail = exp.email || '';
        }
      }
    }

    const srvProof = verifyServerSessionFromRequest(req, cleanEmail || callerEmail || undefined);
    const verifiedUid = callerUid || (srvProof?.userId && isValidUUID(srvProof.userId) ? srvProof.userId : '') || cleanUid;
    const verifiedEmail = callerEmail || srvProof?.email || cleanEmail;

    if (!callerUid && !srvProof && !cleanSessionId) {
      return res.status(401).json({ success: false, verified: false, error: 'Authentication required.' });
    }

    const cfg = getServerStripeConfig();
    const adminDb = getServiceRoleSupabase();
    let confirmedPlan: PaidPlanKey | null = null;
    let confirmedStatus = 'active';
    let resolvedSubId: string | null = null;
    let resolvedCustomerId: string | null = null;
    let resolvedPriceId: string | null = null;
    let targetUid = verifiedUid;
    let targetEmail = verifiedEmail;

    // 1. Verify Stripe Checkout Session directly if sessionId is supplied and Stripe key exists
    if (cleanSessionId && cfg.configured) {
      const sessionObj = await stripeApiRequest(
        `checkout/sessions/${encodeURIComponent(cleanSessionId)}?expand[]=subscription`,
        cfg.secretKey
      );
      const sessionUid =
        (typeof sessionObj?.client_reference_id === 'string' && isValidUUID(sessionObj.client_reference_id)
          ? sessionObj.client_reference_id.trim()
          : '') ||
        (isValidUUID(sessionObj?.metadata?.user_id) ? String(sessionObj.metadata.user_id).trim() : '');
      const sessionEmail = String(
        sessionObj?.customer_details?.email || sessionObj?.customer_email || ''
      ).toLowerCase().trim();

      if (verifiedUid && sessionUid && verifiedUid !== sessionUid) {
        return res.status(403).json({ success: false, verified: false, error: 'Session does not belong to user.' });
      }
      if (!sessionUid && verifiedEmail && sessionEmail && verifiedEmail !== sessionEmail) {
        return res.status(403).json({ success: false, verified: false, error: 'Session email mismatch.' });
      }

      const paymentStatus = String(sessionObj?.payment_status || '').toLowerCase().trim();
      const paymentConfirmed = paymentStatus === 'paid' || paymentStatus === 'no_payment_required';
      const subObj = typeof sessionObj?.subscription === 'object' ? sessionObj.subscription : null;
      resolvedSubId = typeof sessionObj?.subscription === 'string' ? sessionObj.subscription : subObj?.id || null;
      resolvedCustomerId =
        typeof sessionObj?.customer === 'string' ? sessionObj.customer : sessionObj?.customer?.id || null;
      resolvedPriceId = subObj?.items?.data?.[0]?.price?.id || null;
      const subStatus = String(subObj?.status || (paymentConfirmed ? 'active' : 'incomplete')).toLowerCase().trim();
      const mapped = mapStripePlan({
        metadataPlan: subObj?.metadata?.plan || sessionObj?.metadata?.plan,
        priceId: resolvedPriceId,
        unitAmountCents: subObj?.items?.data?.[0]?.price?.unit_amount ?? null,
      });

      if (paymentConfirmed && mapped && SERVER_ACTIVE_SUBSCRIPTION_STATUSES.has(subStatus)) {
        confirmedPlan = mapped;
        confirmedStatus = subStatus;
        targetUid = verifiedUid || sessionUid;
        targetEmail = verifiedEmail || sessionEmail;
      }
    }

    let edgeDbSynced = false;

    // 1.5. When STRIPE_SECRET_KEY lives in Supabase Edge Functions and session_id was returned, verify via Edge Function
    if (!confirmedPlan && !cfg.configured && cleanSessionId.startsWith('cs_')) {
      try {
        const edgeController = new AbortController();
        const edgeTimer = setTimeout(() => edgeController.abort(), 8000);
        const edgeRes = await fetch(`${SUPABASE_URL}/functions/v1/create-checkout-session`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: SUPABASE_ANON_KEY,
            Authorization: `Bearer ${liveJwt ? rawToken : SUPABASE_ANON_KEY}`,
          },
          body: JSON.stringify({
            action: 'verify_session',
            session_id: cleanSessionId,
            ...(req.body?.plan ? { plan: String(req.body.plan).trim() } : {}),
            ...(targetUid ? { user_id: targetUid } : {}),
            ...(targetEmail ? { email: targetEmail } : {}),
          }),
          signal: edgeController.signal,
        }).finally(() => clearTimeout(edgeTimer));

        const edgeData: any = await edgeRes.json().catch(() => null);
        const edgePlan = normalizeServerPlan(edgeData?.plan);
        const edgeStatus = String(edgeData?.status || 'active').toLowerCase().trim();
        if (edgeRes.ok && edgeData?.verified && edgePlan !== 'free' && SERVER_ACTIVE_SUBSCRIPTION_STATUSES.has(edgeStatus)) {
          confirmedPlan = edgePlan as PaidPlanKey;
          confirmedStatus = edgeStatus;
          resolvedSubId = edgeData.subscription_id || resolvedSubId;
          resolvedCustomerId = edgeData.customer_id || resolvedCustomerId;
          edgeDbSynced = Boolean(edgeData.db_synced ?? true);
        }
      } catch (edgeConfirmErr: any) {
        console.debug('[Stripe] confirm-redirect Edge session verify note:', edgeConfirmErr?.message || edgeConfirmErr);
      }
    }

    // 2. Otherwise verify via Edge Function / Stripe email lookup / Postgres profile
    if (!confirmedPlan && liveJwt) {
      const synced = await syncStripeEntitlementViaSupabaseEdge({
        rawToken,
        userId: targetUid,
        email: targetEmail,
      });
      if (synced?.active && synced.plan !== 'free') {
        confirmedPlan = synced.plan as PaidPlanKey;
        confirmedStatus = synced.status || 'active';
        edgeDbSynced = true;
      }
    }

    if (!confirmedPlan && targetEmail) {
      const emailSynced = await syncStripeEntitlementByEmail(targetEmail);
      if (emailSynced?.active && emailSynced.plan !== 'free') {
        confirmedPlan = emailSynced.plan as PaidPlanKey;
        confirmedStatus = emailSynced.status || 'active';
      }
    }

    if (!confirmedPlan && adminDb) {
      let profRow: any = null;
      if (targetUid && isValidUUID(targetUid)) {
        const { data } = await adminDb
          .from('profiles')
          .select('id, subscription_plan, subscription_status')
          .eq('id', targetUid)
          .maybeSingle();
        profRow = data;
      } else if (targetEmail) {
        const { data } = await adminDb
          .from('profiles')
          .select('id, subscription_plan, subscription_status')
          .ilike('email', targetEmail)
          .maybeSingle();
        profRow = data;
      }
      const dbPlan = normalizeServerPlan(profRow?.subscription_plan);
      const dbStatus = String(profRow?.subscription_status || '').toLowerCase().trim();
      if (dbPlan !== 'free' && SERVER_ACTIVE_SUBSCRIPTION_STATUSES.has(dbStatus)) {
        confirmedPlan = dbPlan as PaidPlanKey;
        confirmedStatus = dbStatus;
        if (!targetUid && profRow?.id) targetUid = profRow.id;
      }
    }

    if (!confirmedPlan) {
      return res.status(202).json({
        success: false,
        verified: false,
        error: 'Awaiting Stripe payment verification.',
      });
    }

    clearStripeSyncCachesForUser(targetUid || null, targetEmail || null);
    recordConfirmedRedirectSubscription({
      userId: targetUid || null,
      email: targetEmail || null,
      plan: confirmedPlan,
      status: confirmedStatus,
      verifiedBy: cleanSessionId ? 'stripe_session' : 'stripe_sync',
    });

    clearPendingCheckoutForUser(targetUid || null, targetEmail || null);

    let dbSynced = edgeDbSynced;
    if (adminDb && targetUid && isValidUUID(targetUid)) {
      await updateProfileSubscriptionSafely(
        adminDb,
        targetUid,
        {
          subscription_plan: confirmedPlan,
          subscription_status: confirmedStatus,
          has_used_trial: true,
          trial_used: true,
          subscription_cancelled_at: null,
          subscription_updated_at: new Date().toISOString(),
        },
        {
          ...(cleanSessionId ? { stripe_checkout_session_id: cleanSessionId } : {}),
          ...(resolvedSubId ? { stripe_subscription_id: resolvedSubId } : {}),
          ...(resolvedCustomerId ? { stripe_customer_id: resolvedCustomerId } : {}),
          ...(resolvedPriceId ? { stripe_price_id: resolvedPriceId } : {}),
          [getTrialFieldForPlan(confirmedPlan)]: true,
        }
      );
      dbSynced = true;
    }

    return res.json({
      success: true,
      verified: true,
      plan: confirmedPlan,
      status: confirmedStatus,
      dbSynced,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Confirm redirect failed.' });
  }
});

// Full permanent account deletion endpoint with automatic Stripe subscription cancellation and Supabase Auth deletion
app.post('/api/user/delete-account', async (req, res) => {
  try {
    const {
      userId,
      email,
      refreshToken,
      refreshTokens,
      serverSessionToken,
      subscriptionId: bodySubId,
      password,
    } = req.body || {};
    const cleanEmail = email ? String(email).trim().toLowerCase() : '';
    const cleanId = userId ? String(userId).trim() : '';
    const confirmPassword =
      typeof password === 'string' && password.length > 0 && password.length <= 512 ? password : '';

    const authHeader = req.headers.authorization ? String(req.headers.authorization) : '';
    const rawToken = authHeader.startsWith('Bearer ') ? authHeader.replace(/^Bearer\s+/i, '').trim() : '';
    const headerRefreshToken =
      typeof req.headers['x-washek-refresh-token'] === 'string'
        ? req.headers['x-washek-refresh-token'].trim()
        : '';
    const bodyRefreshList = Array.isArray(refreshTokens)
      ? refreshTokens
          .filter((item: unknown): item is string => typeof item === 'string' && item.trim().length > 0)
          .map((item: string) => item.trim())
          .slice(0, 5)
      : [];
    const clientSrvToken =
      (typeof serverSessionToken === 'string' && serverSessionToken.trim()) ||
      (typeof req.headers['x-washek-server-session'] === 'string'
        ? req.headers['x-washek-server-session'].trim()
        : '');

    let pendingCheckoutRefresh = '';
    const pendingMatch = getFreshPendingCheckoutEntry(cleanId, cleanEmail);
    if (
      pendingMatch?.refreshToken &&
      (!clientSrvToken || !pendingMatch.serverSessionToken || pendingMatch.serverSessionToken === clientSrvToken)
    ) {
      pendingCheckoutRefresh = pendingMatch.refreshToken;
    }

    const candidateRefreshTokens = Array.from(
      new Set(
        [
          typeof refreshToken === 'string' ? refreshToken.trim() : '',
          headerRefreshToken,
          ...bodyRefreshList,
          pendingCheckoutRefresh,
        ].filter(Boolean)
      )
    ).slice(0, 6);
    const clientRefreshToken = candidateRefreshTokens[0] || '';

    const isJwt =
      Boolean(rawToken) &&
      !rawToken.startsWith('vault_tok_') &&
      !rawToken.startsWith('washek_sess_') &&
      rawToken.split('.').length === 3;

    let verifiedLiveUser: any = null;
    let liveJwt = '';

    if (isJwt) {
      try {
        const { data: uData, error: uErr } = await createStatelessSupabase(rawToken).auth.getUser(rawToken);
        if (!uErr && uData?.user?.id) {
          verifiedLiveUser = uData.user;
          liveJwt = rawToken;
        }
      } catch {
        // expired or invalid JWT — attempt recovery below
      }
    }

    let recoveredSession: any = null;
    if (!verifiedLiveUser && candidateRefreshTokens.length > 0) {
      const earlySrvProofDel =
        verifyServerSessionToken(clientSrvToken, cleanEmail || undefined) ||
        verifyServerSessionFromRequest(req, cleanEmail || undefined);
      const earlyExpProofDel = isJwt ? await verifyExpiredSupabaseJwt(rawToken, cleanEmail || undefined) : null;
      const recovery = await tryRecoverSupabaseSession({
        authToken: rawToken,
        refreshToken: clientRefreshToken,
        refreshTokens: candidateRefreshTokens,
        serverSessionToken: clientSrvToken,
        cookieHeader: req.headers.cookie,
        targetEmail: earlyExpProofDel?.email || earlySrvProofDel?.email || cleanEmail,
        targetUserId: earlyExpProofDel?.userId || earlySrvProofDel?.userId || '',
        hasVerifiedProof: Boolean(earlySrvProofDel || earlyExpProofDel),
      });
      if (recovery?.session?.access_token) {
        recoveredSession = recovery.session;
        liveJwt = recovery.session.access_token;
        verifiedLiveUser = recovery.session.user || null;
        if (!verifiedLiveUser?.id) {
          try {
            const { data: recUserData } = await createStatelessSupabase(liveJwt).auth.getUser(liveJwt);
            if (recUserData?.user?.id) {
              verifiedLiveUser = recUserData.user;
            }
          } catch {
            // ignore
          }
        }
      }
    }

    const srvProof =
      verifyServerSessionToken(clientSrvToken, cleanEmail || verifiedLiveUser?.email || undefined) ||
      verifyServerSessionFromRequest(req, cleanEmail || verifiedLiveUser?.email || undefined);
    const expiredJwtProof =
      !verifiedLiveUser && isJwt
        ? await verifyExpiredSupabaseJwt(rawToken, cleanEmail || undefined)
        : null;
    let verifiedCallerUid =
      verifiedLiveUser?.id ||
      recoveredSession?.user?.id ||
      expiredJwtProof?.userId ||
      srvProof?.userId ||
      '';
    let verifiedCallerEmail = (
      verifiedLiveUser?.email ||
      recoveredSession?.user?.email ||
      expiredJwtProof?.email ||
      srvProof?.email ||
      ''
    )
      .toLowerCase()
      .trim();

    if (!verifiedCallerUid && !verifiedCallerEmail) {
      return res.status(401).json({ success: false, supabaseDeleted: false, error: 'Authentication required to delete account.' });
    }

    if (
      cleanId &&
      verifiedCallerUid &&
      cleanId !== verifiedCallerUid &&
      (!cleanEmail || cleanEmail !== verifiedCallerEmail)
    ) {
      return res.status(403).json({ success: false, supabaseDeleted: false, error: 'You are not authorized to delete another user account.' });
    }
    if (cleanEmail && verifiedCallerEmail && cleanEmail !== verifiedCallerEmail) {
      return res.status(403).json({ success: false, supabaseDeleted: false, error: 'Account email does not match signed-in session.' });
    }

    // ALWAYS require a non-empty password confirmation before canceling subscriptions or deleting data.
    if (!confirmPassword) {
      return res.status(400).json({
        success: false,
        supabaseDeleted: false,
        reauthRequired: true,
        code: 'auth/password-required',
        error: 'Please enter your current password to permanently delete your account.',
      });
    }

    // Resolve authoritative email if the verified session proof only carried a UUID.
    const adminClientForLookup = getServiceRoleSupabase();
    if (!verifiedCallerEmail && verifiedCallerUid && adminClientForLookup) {
      try {
        const { data: lookupData } = await adminClientForLookup.auth.admin.getUserById(verifiedCallerUid);
        if (lookupData?.user?.email) {
          verifiedCallerEmail = String(lookupData.user.email).toLowerCase().trim();
        }
      } catch {
        // handled below
      }
    }

    if (!verifiedCallerEmail) {
      return res.status(409).json({
        success: false,
        supabaseDeleted: false,
        reauthRequired: true,
        code: 'auth/reauth-required',
        error: 'Unable to determine your account email to verify your password. Please sign out, sign back in, and try again.',
      });
    }

    // Strictly verify the submitted password against Supabase Auth for the verified caller's email.
    // Neither a live JWT nor an admin client can bypass this check.
    try {
      const { data: reauthData, error: reauthErr } = await createStatelessSupabase().auth.signInWithPassword({
        email: verifiedCallerEmail,
        password: confirmPassword,
      });
      if (!reauthErr && reauthData?.session?.access_token && reauthData?.user?.id) {
        const reauthEmail = String(reauthData.user.email || '').toLowerCase().trim();
        if (
          (reauthEmail && reauthEmail !== verifiedCallerEmail) ||
          (verifiedCallerUid && isValidUUID(verifiedCallerUid) && reauthData.user.id !== verifiedCallerUid)
        ) {
          return res.status(403).json({
            success: false,
            supabaseDeleted: false,
            error: 'Verified account identity does not match signed-in session.',
          });
        }
        verifiedLiveUser = reauthData.user;
        liveJwt = reauthData.session.access_token;
        verifiedCallerUid = reauthData.user.id;
        verifiedCallerEmail = reauthEmail || verifiedCallerEmail;
      } else {
        const errMsg = String(reauthErr?.message || '');
        const isRateLimited =
          (reauthErr as any)?.status === 429 || /rate limit|too many requests/i.test(errMsg);
        const isBadPassword = /invalid login credentials|invalid grant|invalid email/i.test(errMsg);
        if (isRateLimited) {
          return res.status(429).json({
            success: false,
            supabaseDeleted: false,
            reauthRequired: true,
            code: 'auth/rate-limited',
            error: 'Too many password attempts. Please wait a moment and try again.',
          });
        }
        return res.status(isBadPassword ? 401 : 502).json({
          success: false,
          supabaseDeleted: false,
          reauthRequired: true,
          code: isBadPassword ? 'auth/invalid-password' : 'auth/reauth-failed',
          error: isBadPassword
            ? 'Incorrect password. Your account was not deleted. Please try again.'
            : 'Unable to verify your password right now. Your account was not deleted. Please try again.',
        });
      }
    } catch {
      return res.status(502).json({
        success: false,
        supabaseDeleted: false,
        reauthRequired: true,
        code: 'auth/reauth-failed',
        error: 'Unable to reach authentication service to verify your password. Your account was not deleted.',
      });
    }

    const edgeDeleted = false;
    const targetEmail = verifiedCallerEmail || cleanEmail;
    const targetId = verifiedCallerUid || cleanId;
    if (!targetId && !targetEmail) {
      return res.status(400).json({ success: false, error: 'User identifier required' });
    }

    const adminClient = getServiceRoleSupabase();
    const userClient = liveJwt ? createStatelessSupabase(liveJwt) : null;
    const dbClient = adminClient || userClient || supabase;

    // Resolve the real Supabase Auth UUID when possible
    let targetUuid = isValidUUID(targetId) ? targetId : '';
    let supabaseUserConfirmedAbsent = false;

    if (!targetUuid && adminClient && targetEmail) {
      try {
        const { data: profByEmail } = await adminClient
          .from('profiles')
          .select('id')
          .eq('email', targetEmail)
          .maybeSingle();
        if (profByEmail?.id && isValidUUID(String(profByEmail.id))) {
          targetUuid = String(profByEmail.id);
        }
      } catch {
        // profiles may not have an email column; check auth.admin.listUsers below
      }

      if (!targetUuid) {
        try {
          let page = 1;
          const perPage = 1000;
          let foundUser: any = null;
          let listFailed = false;
          while (page <= 10) {
            const { data: listData, error: listErr } = await adminClient.auth.admin.listUsers({
              page,
              perPage,
            });
            if (listErr) {
              listFailed = true;
              break;
            }
            const users = Array.isArray(listData?.users) ? listData.users : [];
            foundUser = users.find((u: any) => String(u?.email || '').toLowerCase().trim() === targetEmail);
            if (foundUser || users.length < perPage) {
              break;
            }
            page += 1;
          }
          if (foundUser?.id && isValidUUID(String(foundUser.id))) {
            targetUuid = String(foundUser.id);
          } else if (!listFailed) {
            supabaseUserConfirmedAbsent = true;
          }
        } catch {
          // ignore listUsers fallback failure
        }
      }
    }

    // If Express lacks service-role privileges AND we do not have a live verified Supabase JWT,
    // require inline password confirmation BEFORE modifying subscriptions, storage, or DB rows.
    if (!adminClient && !liveJwt && !edgeDeleted && !supabaseUserConfirmedAbsent) {
      console.warn('[API] delete-account requires fresh Supabase session verification:', {
        targetUuid,
        targetEmail,
        hasAdminClient: false,
        hasLiveJwt: false,
      });
      return res.status(409).json({
        success: false,
        supabaseDeleted: false,
        reauthRequired: true,
        code: 'auth/reauth-required',
        error:
          'Please confirm your password to verify your cloud session and permanently delete your account.',
      });
    }

    // 1. Discover and immediately cancel ALL active Stripe subscriptions for this user BEFORE modifying/deleting any data
    const cfg = getServerStripeConfig();
    const cancelResult = await findAndCancelStripeSubscriptions({
      cfg,
      profileReadClient: dbClient,
      targetUuid,
      targetEmail,
      bodySubscriptionId: typeof bodySubId === 'string' ? bodySubId : '',
    });

    const stripeSubscriptionId = cancelResult.stripeSubscriptionId || null;
    const hasBillableProfileSub =
      (['progress', 'performance', 'elite'].includes(cancelResult.profilePlan) &&
        ['active', 'trialing', 'past_due', 'unpaid', 'paused'].includes(cancelResult.profileStatus)) ||
      Boolean(stripeSubscriptionId);

    // 2. If Express lacks STRIPE_SECRET_KEY (or found no local Stripe key/match for a paid profile), invoke Supabase cancel-subscription Edge Function while profile & JWT are still intact
    let edgeCancelOk = false;
    let edgeCancelErrMsg = '';
    if (liveJwt && (!cfg.configured || (cancelResult.canceledIds.length === 0 && hasBillableProfileSub))) {
      try {
        const edgeCancelController = new AbortController();
        const edgeCancelTimer = setTimeout(() => edgeCancelController.abort(), 12000);
        try {
          const edgeCancelRes = await fetch(`${SUPABASE_URL.replace(/\/+$/, '')}/functions/v1/cancel-subscription`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${liveJwt}`,
              apikey: SUPABASE_ANON_KEY,
            },
            body: JSON.stringify({
              userId: targetUuid || undefined,
              email: targetEmail || undefined,
              subscriptionId: (typeof bodySubId === 'string' && bodySubId.trim()) || stripeSubscriptionId || undefined,
            }),
            signal: edgeCancelController.signal,
          });
          const edgeCancelData: any = await edgeCancelRes.json().catch(() => null);
          if (edgeCancelRes.ok && edgeCancelData?.success !== false) {
            edgeCancelOk = true;
          } else {
            edgeCancelErrMsg =
              edgeCancelData?.error ||
              edgeCancelData?.message ||
              `Edge cancel-subscription returned HTTP ${edgeCancelRes.status}.`;
          }
        } finally {
          clearTimeout(edgeCancelTimer);
        }
      } catch (edgeCancelErr: any) {
        edgeCancelErrMsg = edgeCancelErr?.message || 'Unable to reach subscription cancellation service.';
      }
    }

    const stripeCanceled = cancelResult.canceledIds.length > 0 || edgeCancelOk;

    // Prevent deleting the account if an active Stripe subscription explicitly failed to cancel
    if (!edgeDeleted) {
      if (cancelResult.errors.length > 0) {
        console.error('[API] delete-account aborted because Stripe subscription cancel failed:', cancelResult.errors);
        return res.status(502).json({
          success: false,
          supabaseDeleted: false,
          subscriptionCanceled: false,
          error:
            'We could not cancel your active Stripe subscription yet, so your account was not deleted. Please try again or cancel your subscription first under Profile -> Manage Plan.',
        });
      }
      if (!cfg.configured && hasBillableProfileSub && !edgeCancelOk) {
        console.error('[API] delete-account aborted because paid subscription cancellation could not be verified:', {
          targetUuid,
          targetEmail,
          hasLiveJwt: Boolean(liveJwt),
          edgeCancelErrMsg,
        });
        return res.status(409).json({
          success: false,
          supabaseDeleted: false,
          subscriptionCanceled: false,
          error:
            edgeCancelErrMsg ||
            'Unable to cancel your active paid subscription before deleting your account. Please cancel your subscription under Profile -> Manage Plan (or sign out and back in with your email and password) and try again.',
        });
      }
    }

    // If local Express lacks service-role privileges, delegate deletion to the privileged Supabase Edge Function FIRST
    // so it runs the strict sequence: (1) ${userId}/ storage delete -> (2) Postgres tables delete -> (3) auth user wipe.
    if (!adminClient && !edgeDeleted && liveJwt) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15000);
        try {
          const edgeRes = await fetch(`${SUPABASE_URL.replace(/\/+$/, '')}/functions/v1/delete-account`, {
            method: 'POST',
            headers: {
              apikey: SUPABASE_ANON_KEY,
              Authorization: `Bearer ${liveJwt}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({}),
            signal: controller.signal,
          });
          const edgeJson = await edgeRes.json().catch(() => null);
          if (edgeRes.ok && edgeJson?.success !== false) {
            clearPendingCheckoutForUser(targetUuid || targetId, targetEmail);
            clearCheckoutEntitlementsForUser(targetUuid || targetId, targetEmail);
            clearStripeSyncCachesForUser(targetUuid || targetId, targetEmail);
            clearServerSessionCookie(res, req);
            return res.json({
              success: true,
              supabaseDeleted: true,
              message: 'User account and all associated data & uploads permanently deleted from Supabase.',
              subscriptionCanceled: stripeCanceled || !hasBillableProfileSub,
              canceledSubscriptionIds: cancelResult.canceledIds,
              storageFilesRemoved: Number(edgeJson?.storageFilesRemoved || 0),
              storageCleanupOk: true,
            });
          }
        } finally {
          clearTimeout(timer);
        }
      } catch {
        // Fall through to best-effort local cleanup below
      }
    }

    // 3. Exhaustively delete ALL Supabase Storage uploads tied to this account across ALL candidate buckets
    //    and ${userId}/ prefixes BEFORE modifying or deleting DB rows or Auth user.
    const storageClient = adminClient || userClient;
    let totalStorageFilesRemoved = 0;
    const storageCleanupErrors: string[] = [];

    if (storageClient) {
      const candidateBuckets = Array.from(
        new Set(
          [
            process.env.SUPABASE_MEDIA_BUCKET,
            process.env.VITE_SUPABASE_MEDIA_BUCKET,
            'user-media',
            'washek-media',
            'media',
            'avatars',
          ]
            .map((b) => String(b || '').trim())
            .filter(Boolean)
        )
      );

      const candidatePrefixes = new Set<string>();
      const addPrefix = (val: any) => {
        const clean = String(val || '').trim().replace(/^\/+|\/+$/g, '');
        if (clean) candidatePrefixes.add(clean);
      };
      addPrefix(targetUuid);
      addPrefix(verifiedCallerUid);
      addPrefix(cleanId);
      addPrefix(targetId);
      if (cleanId) addPrefix(toDeterministicUuid(cleanId));
      if (targetId) addPrefix(toDeterministicUuid(targetId));
      if (targetEmail) {
        addPrefix(targetEmail);
        addPrefix(toDeterministicUuid(targetEmail));
      }

      // Collect any explicit storage paths stored on DB records before rows are wiped
      const dbReferencedPaths = new Set<string>();
      const extractPathsFromRows = (rows: any[], columns: string[]) => {
        if (!Array.isArray(rows)) return;
        for (const row of rows) {
          for (const col of columns) {
            const p = getServerStoragePath(row?.[col]);
            if (p) dbReferencedPaths.add(p);
          }
        }
      };

      const fetchTableMediaRefs = async (table: string, cols: string[]) => {
        const selectStr = cols.join(',');
        if (targetUuid) {
          try {
            const { data } = await dbClient
              .from(table)
              .select(selectStr)
              .eq(table === 'profiles' ? 'id' : 'user_id', targetUuid);
            extractPathsFromRows(data || [], cols);
          } catch {
            // ignore missing table/column
          }
        }
        if (targetEmail && table !== 'profiles') {
          for (const emailCol of ['email', 'created_by']) {
            try {
              const { data } = await dbClient.from(table).select(selectStr).eq(emailCol, targetEmail);
              extractPathsFromRows(data || [], cols);
            } catch {
              // ignore missing column
            }
          }
        }
      };

      await Promise.all([
        fetchTableMediaRefs('progress_photos', ['photo_url']),
        fetchTableMediaRefs('form_analyses', ['video_url']),
        fetchTableMediaRefs('profiles', ['avatar_url', 'photo_url']),
      ]);

      const isIgnorableBucketError = (err: any) => {
        const msg = String(err?.message || err?.error || '').toLowerCase();
        const code = String(err?.statusCode || err?.status || '');
        return (
          code === '404' ||
          msg.includes('not found') ||
          msg.includes('does not exist') ||
          msg.includes('no such bucket')
        );
      };

      const collectPathsUnderPrefix = async (bucket: string, prefix: string, outSet: Set<string>, depth = 0) => {
        if (!prefix || depth > 6) return;
        let offset = 0;
        const pageSize = 100;
        const subFolders: string[] = [];

        while (true) {
          const { data: items, error: listErr } = await storageClient.storage
            .from(bucket)
            .list(prefix, { limit: pageSize, offset });

          if (listErr) {
            if (!isIgnorableBucketError(listErr)) {
              storageCleanupErrors.push(`[${bucket}/${prefix}] ${listErr.message || String(listErr)}`);
            }
            break;
          }
          if (!Array.isArray(items) || items.length === 0) break;

          for (const item of items) {
            if (!item?.name) continue;
            const fullPath = `${prefix}/${item.name}`;
            if (!item.id) {
              subFolders.push(fullPath);
            } else {
              outSet.add(fullPath);
            }
          }

          if (items.length < pageSize) break;
          offset += pageSize;
        }

        for (const sub of subFolders) {
          await collectPathsUnderPrefix(bucket, sub, outSet, depth + 1);
        }
      };

      for (const bucket of candidateBuckets) {
        const bucketPathsToDelete = new Set<string>();

        for (const refPath of dbReferencedPaths) {
          let clean = refPath;
          if (clean.startsWith(`${bucket}/`)) {
            clean = clean.slice(bucket.length + 1);
          }
          if (clean) bucketPathsToDelete.add(clean);
        }

        for (const prefix of candidatePrefixes) {
          await collectPathsUnderPrefix(bucket, prefix, bucketPathsToDelete);
        }

        const allPaths = Array.from(bucketPathsToDelete);
        for (let i = 0; i < allPaths.length; i += 100) {
          const chunk = allPaths.slice(i, i + 100);
          try {
            const { error: remErr } = await storageClient.storage.from(bucket).remove(chunk);
            if (remErr && !isIgnorableBucketError(remErr)) {
              storageCleanupErrors.push(`[${bucket} remove] ${remErr.message || String(remErr)}`);
            } else {
              totalStorageFilesRemoved += chunk.length;
            }
          } catch (remEx: any) {
            if (!isIgnorableBucketError(remEx)) {
              storageCleanupErrors.push(`[${bucket} remove ex] ${remEx?.message || String(remEx)}`);
            }
          }
        }

        // Verification pass for prefixes that had files to guarantee zero leftovers
        if (allPaths.length > 0) {
          const leftoverSet = new Set<string>();
          for (const prefix of candidatePrefixes) {
            await collectPathsUnderPrefix(bucket, prefix, leftoverSet);
          }
          if (leftoverSet.size > 0) {
            const leftovers = Array.from(leftoverSet);
            for (let i = 0; i < leftovers.length; i += 100) {
              const { error: retryRemErr } = await storageClient.storage.from(bucket).remove(leftovers.slice(i, i + 100));
              if (retryRemErr && !isIgnorableBucketError(retryRemErr)) {
                storageCleanupErrors.push(`[${bucket} verify-remove] ${retryRemErr.message || String(retryRemErr)}`);
              }
            }
            const remainingAfterRetry = new Set<string>();
            for (const prefix of candidatePrefixes) {
              await collectPathsUnderPrefix(bucket, prefix, remainingAfterRetry);
            }
            if (remainingAfterRetry.size > 0) {
              storageCleanupErrors.push(`[${bucket}] ${remainingAfterRetry.size} file(s) still remain after deletion`);
            }
          }
        }
      }
    }

    if (adminClient && storageCleanupErrors.length > 0 && !edgeDeleted) {
      console.error('[API] delete-account aborted because private storage wipe failed:', storageCleanupErrors);
      return res.status(502).json({
        success: false,
        supabaseDeleted: false,
        error: 'We could not finish removing all stored media files yet, so your account deletion was aborted. Please try again.',
      });
    }

    // 4. Delete all Supabase user data tables
    const userTables = [
      'daily_ai_usage',
      'workout_logs',
      'nutrition_logs',
      'nutrition_entries',
      'saved_meals',
      'weight_history',
      'progress_photos',
      'movement_baselines',
      'form_analyses',
      'kael_messages',
      'kael_usage',
      'weekly_update_usage',
      'program_week_generations',
      'program_week_generation',
      'stripe_checkout_locks',
      'workout_programs',
      'user_settings',
      'contact_messages',
      'profiles',
    ];

    for (const table of userTables) {
      try {
        if (targetUuid) {
          if (table === 'profiles') {
            await dbClient.from(table).delete().eq('id', targetUuid);
          } else {
            await dbClient.from(table).delete().eq('user_id', targetUuid);
          }
        }
        if (targetEmail && table !== 'profiles') {
          await dbClient.from(table).delete().eq('email', targetEmail);
        }
      } catch (tableErr) {
        console.debug(`[API] Table ${table} delete note:`, tableErr);
      }
    }

    // 5. Permanently delete the user from Supabase Auth (auth.users)
    let supabaseAuthDeleted = Boolean(edgeDeleted) || supabaseUserConfirmedAbsent;
    let supabaseDeleteError = '';

    if (!supabaseAuthDeleted && adminClient && targetUuid) {
      try {
        const { error: adminDelErr } = await adminClient.auth.admin.deleteUser(targetUuid);
        if (
          !adminDelErr ||
          /not found|user_not_found|404/i.test(adminDelErr.message || '')
        ) {
          supabaseAuthDeleted = true;
        } else {
          supabaseDeleteError = adminDelErr.message || 'Unable to delete Auth user via admin client.';
        }
      } catch (adminErr: any) {
        supabaseDeleteError = adminErr?.message || 'Admin Auth user deletion failed.';
      }
    }

    if (!supabaseAuthDeleted && liveJwt) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15000);
        try {
          const edgeRes = await fetch(`${SUPABASE_URL.replace(/\/+$/, '')}/functions/v1/delete-account`, {
            method: 'POST',
            headers: {
              apikey: SUPABASE_ANON_KEY,
              Authorization: `Bearer ${liveJwt}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({}),
            signal: controller.signal,
          });
          const edgeJson = await edgeRes.json().catch(() => null);
          if (edgeRes.ok && edgeJson?.success !== false) {
            supabaseAuthDeleted = true;
          } else if (edgeRes.status === 401 && /user from sub claim in jwt does not exist|not found/i.test(String(edgeJson?.error || edgeJson?.message || ''))) {
            supabaseAuthDeleted = true;
          } else {
            supabaseDeleteError =
              edgeJson?.error ||
              edgeJson?.message ||
              `Supabase delete-account function returned HTTP ${edgeRes.status}.`;
          }
        } finally {
          clearTimeout(timer);
        }
      } catch (edgeCallErr: any) {
        supabaseDeleteError = edgeCallErr?.message || 'Failed to reach Supabase delete-account function.';
      }
    }

    if (!supabaseAuthDeleted) {
      const effectiveDeleteError =
        supabaseDeleteError ||
        (adminClient || liveJwt
          ? 'Supabase could not confirm permanent deletion of your account. Please try again.'
          : 'Please confirm your password to verify your cloud session and permanently delete your account.');
      const needsReauth = !adminClient && !liveJwt;
      if (needsReauth) {
        console.warn('[API] delete-account requires re-authentication:', {
          targetUuid,
          targetEmail,
        });
      } else {
        console.error('[API] delete-account could not remove user from Supabase Auth:', {
          targetUuid,
          targetEmail,
          hasAdminClient: Boolean(adminClient),
          hasLiveJwt: Boolean(liveJwt),
          supabaseDeleteError: effectiveDeleteError,
        });
      }
      return res.status(needsReauth ? 409 : 500).json({
        success: false,
        supabaseDeleted: false,
        ...(needsReauth ? { reauthRequired: true, code: 'auth/reauth-required' } : {}),
        error: effectiveDeleteError,
      });
    }

    // Clear any pending checkout and clear server session cookie
    clearPendingCheckoutForUser(targetUuid || targetId, targetEmail);
    clearCheckoutEntitlementsForUser(targetUuid || targetId, targetEmail);
    clearStripeSyncCachesForUser(targetUuid || targetId, targetEmail);
    clearServerSessionCookie(res, req);

    res.json({
      success: true,
      supabaseDeleted: true,
      message: 'User account and all associated data & uploads permanently deleted from Supabase.',
      subscriptionCanceled: stripeCanceled || !hasBillableProfileSub,
      canceledSubscriptionIds: cancelResult.canceledIds,
      storageFilesRemoved: totalStorageFilesRemoved,
      storageCleanupOk: storageCleanupErrors.length === 0,
    });
  } catch (err: any) {
    console.error('[API] delete-account error:', err);
    res.status(500).json({ success: false, supabaseDeleted: false, error: err?.message || 'Failed to delete account' });
  }
});

// GDPR Art. 20 / CCPA Right-to-Know self-serve JSON data export endpoint (strictly authenticated to caller)
app.post('/api/user/export-data', async (req, res) => {
  try {
    const { userId, email, refreshToken, serverSessionToken } = req.body || {};
    const cleanEmail = email ? String(email).trim().toLowerCase() : '';
    const cleanId = userId ? String(userId).trim() : '';

    const authHeader = req.headers.authorization ? String(req.headers.authorization) : '';
    const rawToken = authHeader.startsWith('Bearer ') ? authHeader.replace(/^Bearer\s+/i, '').trim() : '';
    const clientRefreshToken =
      (typeof refreshToken === 'string' && refreshToken.trim()) ||
      (typeof req.headers['x-washek-refresh-token'] === 'string'
        ? req.headers['x-washek-refresh-token'].trim()
        : '');
    const clientSrvToken =
      (typeof serverSessionToken === 'string' && serverSessionToken.trim()) ||
      (typeof req.headers['x-washek-server-session'] === 'string'
        ? req.headers['x-washek-server-session'].trim()
        : '');

    const isJwt =
      Boolean(rawToken) &&
      !rawToken.startsWith('vault_tok_') &&
      !rawToken.startsWith('washek_sess_') &&
      rawToken.split('.').length === 3;

    let verifiedLiveUser: any = null;
    let liveJwt = '';

    if (isJwt) {
      try {
        const { data: uData, error: uErr } = await createStatelessSupabase(rawToken).auth.getUser(rawToken);
        if (!uErr && uData?.user?.id) {
          verifiedLiveUser = uData.user;
          liveJwt = rawToken;
        }
      } catch {
        // invalid or expired JWT
      }
    }

    let recoveredSession: any = null;
    if (!verifiedLiveUser) {
      const earlySrvProofPortal =
        verifyServerSessionToken(clientSrvToken, cleanEmail || undefined) ||
        verifyServerSessionFromRequest(req, cleanEmail || undefined);
      const earlyExpProofPortal = isJwt ? await verifyExpiredSupabaseJwt(rawToken, cleanEmail || undefined) : null;
      const recovery = await tryRecoverSupabaseSession({
        authToken: rawToken,
        refreshToken: clientRefreshToken,
        serverSessionToken: clientSrvToken,
        cookieHeader: req.headers.cookie,
        targetEmail: earlyExpProofPortal?.email || earlySrvProofPortal?.email || cleanEmail,
        targetUserId: earlyExpProofPortal?.userId || earlySrvProofPortal?.userId || '',
        hasVerifiedProof: Boolean(earlySrvProofPortal || earlyExpProofPortal),
      });
      if (recovery?.session?.access_token) {
        recoveredSession = recovery.session;
        liveJwt = recovery.session.access_token;
        verifiedLiveUser = recovery.session.user || null;
        if (!verifiedLiveUser?.id) {
          try {
            const { data: recUserData } = await createStatelessSupabase(liveJwt).auth.getUser(liveJwt);
            if (recUserData?.user?.id) {
              verifiedLiveUser = recUserData.user;
            }
          } catch {
            // ignore
          }
        }
      }
    }

    const srvProof =
      verifyServerSessionToken(clientSrvToken, cleanEmail || verifiedLiveUser?.email || undefined) ||
      verifyServerSessionFromRequest(req, cleanEmail || verifiedLiveUser?.email || undefined);
    const expiredJwtProof =
      !verifiedLiveUser && isJwt
        ? await verifyExpiredSupabaseJwt(rawToken, cleanEmail || undefined)
        : null;
    const verifiedCallerUid =
      verifiedLiveUser?.id ||
      recoveredSession?.user?.id ||
      expiredJwtProof?.userId ||
      srvProof?.userId ||
      '';
    const verifiedCallerEmail = (
      verifiedLiveUser?.email ||
      recoveredSession?.user?.email ||
      expiredJwtProof?.email ||
      srvProof?.email ||
      ''
    )
      .toLowerCase()
      .trim();

    if (!verifiedCallerUid && !verifiedCallerEmail) {
      return res.status(401).json({ success: false, error: 'Authentication required to export account data.' });
    }

    if (
      cleanId &&
      verifiedCallerUid &&
      cleanId !== verifiedCallerUid &&
      (!cleanEmail || cleanEmail !== verifiedCallerEmail)
    ) {
      return res.status(403).json({ success: false, error: 'You are not authorized to export another user account.' });
    }
    if (cleanEmail && verifiedCallerEmail && cleanEmail !== verifiedCallerEmail) {
      return res.status(403).json({ success: false, error: 'Account email does not match signed-in session.' });
    }

    const targetEmail = verifiedCallerEmail || cleanEmail;
    const targetId = verifiedCallerUid || cleanId;
    const adminClient = getServiceRoleSupabase();
    const userClient = liveJwt ? createStatelessSupabase(liveJwt) : null;
    const dbClient = adminClient || userClient;

    if (!dbClient) {
      return res.status(401).json({
        success: false,
        error: 'Cloud session verification unavailable. Please sign out, sign back in, and retry exporting your data.',
      });
    }

    let targetUuid = isValidUUID(targetId) ? targetId : '';
    if (!targetUuid && adminClient && targetEmail) {
      try {
        const { data: profByEmail } = await adminClient
          .from('profiles')
          .select('id')
          .eq('email', targetEmail)
          .maybeSingle();
        if (profByEmail?.id && isValidUUID(String(profByEmail.id))) {
          targetUuid = String(profByEmail.id);
        }
      } catch {
        // ignore missing email column fallback
      }
    }

    const exportTables = [
      'profiles',
      'user_settings',
      'workout_programs',
      'workout_logs',
      'movement_baselines',
      'nutrition_logs',
      'nutrition_entries',
      'saved_meals',
      'weight_history',
      'progress_photos',
      'form_analyses',
      'kael_messages',
      'contact_messages',
    ];

    const records: Record<string, any[]> = {};
    for (const table of exportTables) {
      try {
        const rowMap = new Map<string, any>();
        if (targetUuid) {
          const idCol = table === 'profiles' ? 'id' : 'user_id';
          const { data } = await dbClient.from(table).select('*').eq(idCol, targetUuid);
          if (Array.isArray(data)) {
            data.forEach((r: any, idx: number) => rowMap.set(String(r?.id ?? `uid_${idx}`), r));
          }
        }
        if (targetEmail && table !== 'profiles') {
          for (const emailCol of ['email', 'created_by']) {
            try {
              const { data } = await dbClient.from(table).select('*').eq(emailCol, targetEmail);
              if (Array.isArray(data)) {
                data.forEach((r: any, idx: number) => rowMap.set(String(r?.id ?? `${emailCol}_${idx}`), r));
              }
            } catch {
              // ignore column not present on table
            }
          }
        }
        records[table] = Array.from(rowMap.values());
      } catch {
        records[table] = [];
      }
    }

    const activeUserMeta = verifiedLiveUser?.user_metadata || recoveredSession?.user?.user_metadata || {};
    const exportData = {
      exported_at: new Date().toISOString(),
      account: {
        user_id: targetUuid || targetId || null,
        email: targetEmail || null,
      },
      legal_consents: {
        terms_accepted_at: activeUserMeta?.terms_accepted_at || null,
        privacy_accepted_at: activeUserMeta?.privacy_accepted_at || null,
        legal_version: activeUserMeta?.legal_version || null,
        health_waiver_accepted_at: activeUserMeta?.health_waiver_accepted_at || null,
        health_waiver_version: activeUserMeta?.health_waiver_version || null,
        age_verified_at: activeUserMeta?.age_verified_at || null,
        parental_consent_confirmed_at: activeUserMeta?.parental_consent_confirmed_at || null,
      },
      records,
    };

    res.setHeader('Content-Disposition', `attachment; filename="washek-data-export-${new Date().toISOString().slice(0, 10)}.json"`);
    return res.json({ success: true, exportData });
  } catch (err: any) {
    console.error('[API] export-data error:', err);
    return res.status(500).json({ success: false, error: err?.message || 'Failed to export account data' });
  }
});

// ------------------------------------------------------------
// SESSION & CREDENTIAL HELPERS (STRICT SUPABASE AUTH)
// ------------------------------------------------------------
// Authentication is strictly backed by Supabase Auth so accounts work
// consistently across all devices only when the correct password is supplied.

// ------------------------------------------------------------
// CRYPTOGRAPHIC SERVER SESSION & SUPABASE JWKS RECOVERY HELPERS
// ------------------------------------------------------------
const SESSION_SECRET_FILE = path.join(os.tmpdir(), '.washek_session_secret');
let cachedSessionSecret: string | null = null;
function getSessionSecret(): string {
  if (cachedSessionSecret) return cachedSessionSecret;
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16) {
    cachedSessionSecret = process.env.SESSION_SECRET;
    return cachedSessionSecret;
  }
  try {
    if (fs.existsSync(SESSION_SECRET_FILE)) {
      const existing = fs.readFileSync(SESSION_SECRET_FILE, 'utf-8').trim();
      if (existing.length >= 32) {
        cachedSessionSecret = existing;
        return cachedSessionSecret;
      }
    }
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(SESSION_SECRET_FILE, generated, { encoding: 'utf-8', mode: 0o600 });
    cachedSessionSecret = generated;
    return cachedSessionSecret;
  } catch {
    cachedSessionSecret = crypto.randomBytes(32).toString('hex');
    return cachedSessionSecret;
  }
}

function createServerSessionToken(email: string, userId?: string): string {
  const cleanEmail = String(email || '').toLowerCase().trim();
  if (!cleanEmail) return '';
  const payload = {
    email: cleanEmail,
    userId: userId ? String(userId) : undefined,
    iat: Date.now(),
    exp: Date.now() + 30 * 24 * 60 * 60 * 1000,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyServerSessionToken(token: string, expectedEmail?: string): { email: string; userId?: string } | null {
  try {
    const parts = String(token || '').trim().split('.');
    if (parts.length !== 2) return null;
    const [encoded, providedSig] = parts;
    const expectedSig = crypto
      .createHmac('sha256', getSessionSecret())
      .update(encoded)
      .digest('base64url');
    const bufA = Buffer.from(providedSig, 'utf-8');
    const bufB = Buffer.from(expectedSig, 'utf-8');
    if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
      return null;
    }
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8'));
    if (!parsed?.email || Number(parsed?.exp || 0) < Date.now()) {
      return null;
    }
    const cleanEmail = String(parsed.email).toLowerCase().trim();
    if (expectedEmail && cleanEmail !== expectedEmail.toLowerCase().trim()) {
      return null;
    }
    return { email: cleanEmail, userId: parsed.userId };
  } catch {
    return null;
  }
}

function parseCookies(cookieHeader?: string): Record<string, string> {
  const map: Record<string, string> = {};
  if (!cookieHeader) return map;
  for (const part of String(cookieHeader).split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const key = part.slice(0, idx).trim();
      const val = part.slice(idx + 1).trim();
      try {
        map[key] = decodeURIComponent(val);
      } catch {
        map[key] = val;
      }
    }
  }
  return map;
}

function setServerSessionCookie(res: express.Response, token: string, req?: express.Request) {
  if (!token) return;
  const host = String(req?.headers?.host || '');
  const isHttps =
    req?.headers?.['x-forwarded-proto'] === 'https' ||
    req?.protocol === 'https' ||
    host.includes('run.app');
  const attrs = [
    `washek_srv_sess=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${30 * 24 * 60 * 60}`,
  ];
  if (isHttps) {
    attrs.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    attrs.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', attrs.join('; '));
}

function clearServerSessionCookie(res: express.Response, req?: express.Request) {
  const host = String(req?.headers?.host || '');
  const isHttps =
    req?.headers?.['x-forwarded-proto'] === 'https' ||
    req?.protocol === 'https' ||
    host.includes('run.app');
  const attrs = [
    'washek_srv_sess=',
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ];
  if (isHttps) {
    attrs.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    attrs.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', attrs.join('; '));
}

function verifyServerSessionFromRequest(req: express.Request, expectedEmail?: string) {
  const headerToken =
    typeof req.headers['x-washek-server-session'] === 'string'
      ? req.headers['x-washek-server-session'].trim()
      : '';
  if (headerToken) {
    const verifiedHeader = verifyServerSessionToken(headerToken, expectedEmail);
    if (verifiedHeader) return verifiedHeader;
  }
  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies['washek_srv_sess'] || '';
  if (!cookieToken) return null;
  // For cookie-authenticated POST/PUT/PATCH/DELETE requests, enforce same-origin or custom header
  if (req.method && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method.toUpperCase())) {
    const origin = String(req.headers.origin || '');
    const expectedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    const hasCustomHeader = Boolean(req.headers['x-requested-with'] || req.headers['x-washek-server-session'] || req.headers.authorization);
    if (!hasCustomHeader && origin && expectedHost) {
      try {
        if (new URL(origin).host !== expectedHost) {
          return null;
        }
      } catch {
        return null;
      }
    }
  }
  return verifyServerSessionToken(cookieToken, expectedEmail);
}

let cachedJwks: { keys: any[]; fetchedAt: number } | null = null;
async function getSupabasePublicJwks(): Promise<any[]> {
  if (cachedJwks && Date.now() - cachedJwks.fetchedAt < 1000 * 60 * 60) {
    return cachedJwks.keys;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const r = await fetch(`${SUPABASE_URL}/auth/v1/.well-known/jwks.json`, {
      signal: controller.signal,
    });
    if (r.ok) {
      const json = await r.json();
      if (Array.isArray(json?.keys)) {
        cachedJwks = { keys: json.keys, fetchedAt: Date.now() };
        return json.keys;
      }
    }
  } catch {
    // ignore JWKS fetch error
  } finally {
    clearTimeout(timer);
  }
  return cachedJwks?.keys || [];
}

const verifiedActiveJwtCache = new Map<string, { id: string; email: string; user_metadata?: any; expMs: number; cachedAt: number }>();

function cacheVerifiedJwtUser(token: string, user: { id: string; email?: string | null; user_metadata?: any }, expMs: number) {
  if (!token || !user?.id) return;
  const key = crypto.createHash('sha256').update(token).digest('hex');
  if (verifiedActiveJwtCache.size >= 500) {
    const oldest = verifiedActiveJwtCache.keys().next().value;
    if (oldest) verifiedActiveJwtCache.delete(oldest);
  }
  verifiedActiveJwtCache.set(key, {
    id: String(user.id),
    email: String(user.email || '').toLowerCase().trim(),
    user_metadata: user.user_metadata || undefined,
    expMs,
    cachedAt: Date.now(),
  });
}

function getCachedVerifiedJwtUser(token: string) {
  if (!token) return null;
  const key = crypto.createHash('sha256').update(token).digest('hex');
  const hit = verifiedActiveJwtCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.cachedAt > 60_000 || (hit.expMs && hit.expMs <= Date.now() + 5000)) {
    verifiedActiveJwtCache.delete(key);
    return null;
  }
  return hit;
}

async function verifyActiveSupabaseJwtLocally(token: string): Promise<{ id: string; email: string; user_metadata?: any; expMs: number } | null> {
  try {
    const cached = getCachedVerifiedJwtUser(token);
    if (cached) return cached;

    const parts = String(token || '').trim().split('.');
    if (parts.length !== 3) return null;
    const [headerB64, payloadB64, sigB64] = parts;
    const header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf-8'));
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf-8'));

    if (!payload?.sub) return null;
    const expectedIss = `${SUPABASE_URL.replace(/\/+$/, '')}/auth/v1`;
    if (payload.iss !== expectedIss) return null;

    const expMs = Number(payload.exp || 0) * 1000;
    if (!Number.isFinite(expMs) || expMs <= Date.now() + 5000) {
      return null;
    }

    const alg = String(header?.alg || '');
    if (!['ES256', 'RS256', 'EdDSA'].includes(alg)) {
      return null;
    }

    const keys = await getSupabasePublicJwks();
    const matchingKey = keys.find((k) => (!header.kid || k.kid === header.kid) && (!k.alg || k.alg === alg)) || keys[0];
    if (!matchingKey) return null;

    const pubKey = crypto.createPublicKey({ key: matchingKey, format: 'jwk' });
    const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, 'utf-8');
    const rawSig = Buffer.from(sigB64, 'base64url');

    const ok =
      alg === 'ES256'
        ? crypto.verify('sha256', signingInput, { key: pubKey, dsaEncoding: 'ieee-p1363' }, rawSig)
        : alg === 'EdDSA'
          ? crypto.verify(null, signingInput, pubKey, rawSig)
          : crypto.verify('sha256', signingInput, pubKey, rawSig);

    if (!ok) return null;

    const user = {
      id: String(payload.sub),
      email: String(payload.email || '').toLowerCase().trim(),
      user_metadata: payload.user_metadata && typeof payload.user_metadata === 'object' ? payload.user_metadata : undefined,
      expMs,
    };
    cacheVerifiedJwtUser(token, user, expMs);
    return user;
  } catch {
    return null;
  }
}

async function verifyExpiredSupabaseJwt(token: string, expectedEmail?: string): Promise<{ userId: string; email: string } | null> {
  try {
    const parts = String(token || '').trim().split('.');
    if (parts.length !== 3) return null;
    const [headerB64, payloadB64, sigB64] = parts;
    const header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf-8'));
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf-8'));

    if (!payload?.sub || !payload?.email) return null;
    const expectedIss = `${SUPABASE_URL.replace(/\/+$/, '')}/auth/v1`;
    if (payload.iss !== expectedIss) return null;

    const cleanPayloadEmail = String(payload.email).toLowerCase().trim();
    if (expectedEmail && cleanPayloadEmail !== expectedEmail.toLowerCase().trim()) {
      return null;
    }

    // Reject ancient tokens expired more than 30 days ago
    if (payload.exp && Date.now() - Number(payload.exp) * 1000 > 30 * 24 * 60 * 60 * 1000) {
      return null;
    }

    const alg = String(header?.alg || '');
    if (!['ES256', 'RS256', 'EdDSA'].includes(alg)) {
      return null;
    }

    const keys = await getSupabasePublicJwks();
    const matchingKey = keys.find((k) => (!header.kid || k.kid === header.kid) && (!k.alg || k.alg === alg)) || keys[0];
    if (!matchingKey) return null;

    const pubKey = crypto.createPublicKey({ key: matchingKey, format: 'jwk' });
    const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, 'utf-8');
    const rawSig = Buffer.from(sigB64, 'base64url');

    const ok =
      alg === 'ES256'
        ? crypto.verify('sha256', signingInput, { key: pubKey, dsaEncoding: 'ieee-p1363' }, rawSig)
        : alg === 'EdDSA'
          ? crypto.verify(null, signingInput, pubKey, rawSig)
          : crypto.verify('sha256', signingInput, pubKey, rawSig);
    if (!ok) return null;

    return { userId: String(payload.sub), email: cleanPayloadEmail };
  } catch {
    return null;
  }
}

// In-memory single-flight refresh deduplication & short-lived rotated-token cache.
// Strictly memory-only (never written to disk) so concurrent or stale requests never trigger
// Supabase Refresh Token Reuse Detection and revoke a user's session family.
const ROTATED_REFRESH_TTL_MS = 3 * 60 * 1000;
const LIVE_USER_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_SESSION_CACHE_ENTRIES = 500;

const inFlightRefreshMap = new Map<string, Promise<{ session: any | null; syncNeeded: boolean }>>();
const rotatedRefreshCache = new Map<string, { session: any; cachedAt: number }>();
const latestUserLiveSessionCache = new Map<string, { session: any; cachedAt: number }>();

function hashSessionKey(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

function getTokenExpMs(accessToken: string): number {
  try {
    const parts = String(accessToken || '').split('.');
    if (parts.length !== 3) return 0;
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf-8'));
    const exp = Number(payload?.exp || 0);
    return Number.isFinite(exp) && exp > 0 ? exp * 1000 : 0;
  } catch {
    return 0;
  }
}

function pruneMapCap<T>(map: Map<string, T>) {
  while (map.size > MAX_SESSION_CACHE_ENTRIES) {
    const oldestKey = map.keys().next().value;
    if (!oldestKey) break;
    map.delete(oldestKey);
  }
}

function cacheLiveSupabaseSession(session: any, previousRefreshTokens: string[] = []) {
  if (!session?.access_token) return;
  const now = Date.now();
  const prevList = Array.from(
    new Set(
      previousRefreshTokens
        .map((t) => String(t || '').trim())
        .filter(Boolean)
    )
  );
  for (const prevTok of prevList) {
    const key = hashSessionKey(prevTok);
    rotatedRefreshCache.delete(key);
    rotatedRefreshCache.set(key, { session, cachedAt: now });
  }
  pruneMapCap(rotatedRefreshCache);

  const uid = session?.user?.id ? String(session.user.id).trim() : '';
  const email = session?.user?.email ? String(session.user.email).toLowerCase().trim() : '';
  if (uid) {
    const uKey = `uid:${uid}`;
    latestUserLiveSessionCache.delete(uKey);
    latestUserLiveSessionCache.set(uKey, { session, cachedAt: now });
  }
  if (email) {
    const eKey = `email:${email}`;
    latestUserLiveSessionCache.delete(eKey);
    latestUserLiveSessionCache.set(eKey, { session, cachedAt: now });
  }
  pruneMapCap(latestUserLiveSessionCache);
}

function clearCachedUserLiveSession(userId?: string | null, email?: string | null) {
  if (userId) latestUserLiveSessionCache.delete(`uid:${String(userId).trim()}`);
  if (email) latestUserLiveSessionCache.delete(`email:${String(email).toLowerCase().trim()}`);
}

function getFreshCachedRotatedSession(refreshTok: string): any | null {
  const key = hashSessionKey(refreshTok);
  const entry = rotatedRefreshCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.cachedAt > ROTATED_REFRESH_TTL_MS) {
    rotatedRefreshCache.delete(key);
    return null;
  }
  return entry.session;
}

function getCachedLiveSessionForVerifiedUser(userId?: string, email?: string): any | null {
  const now = Date.now();
  const keys = [
    userId ? `uid:${String(userId).trim()}` : '',
    email ? `email:${String(email).toLowerCase().trim()}` : '',
  ].filter(Boolean);
  for (const k of keys) {
    const entry = latestUserLiveSessionCache.get(k);
    if (!entry) continue;
    if (now - entry.cachedAt > LIVE_USER_SESSION_TTL_MS) {
      latestUserLiveSessionCache.delete(k);
      continue;
    }
    return entry.session;
  }
  return null;
}

async function refreshSingleTokenLocked(
  refreshToken: string,
  allSuppliedTokens: string[]
): Promise<{ session: any | null; syncNeeded: boolean }> {
  const key = hashSessionKey(refreshToken);

  const cachedRotated = getFreshCachedRotatedSession(refreshToken);
  if (cachedRotated?.access_token) {
    return { session: cachedRotated, syncNeeded: false };
  }

  const existing = inFlightRefreshMap.get(key);
  if (existing) {
    return existing;
  }

  const promise = (async () => {
    try {
      const { data: refreshed, error: refreshErr } = await createStatelessSupabase().auth.refreshSession({
        refresh_token: refreshToken,
      });
      if (!refreshErr && refreshed?.session?.access_token) {
        cacheLiveSupabaseSession(refreshed.session, [refreshToken, ...allSuppliedTokens]);
        return { session: refreshed.session, syncNeeded: false };
      }
      // If another request just rotated this token moments before we entered GoTrue, re-check cache.
      const raced = getFreshCachedRotatedSession(refreshToken);
      if (raced?.access_token) {
        return { session: raced, syncNeeded: false };
      }
      return { session: null, syncNeeded: false };
    } catch {
      return { session: null, syncNeeded: false };
    } finally {
      inFlightRefreshMap.delete(key);
    }
  })();

  inFlightRefreshMap.set(key, promise);
  return promise;
}

async function tryRecoverSupabaseSession(opts: {
  authToken?: string;
  refreshToken?: string;
  refreshTokens?: string[];
  serverSessionToken?: string;
  cookieHeader?: string;
  targetEmail?: string;
  targetUserId?: string;
  hasVerifiedProof?: boolean;
  forceRefresh?: boolean;
}): Promise<{ session: any | null; syncNeeded: boolean }> {
  const candidates = Array.from(
    new Set(
      [
        ...(Array.isArray(opts.refreshTokens) ? opts.refreshTokens : []),
        opts.refreshToken || '',
      ]
        .map((t) => String(t || '').trim())
        .filter(Boolean)
    )
  ).slice(0, 6);

  // 1. Check rotated-token reuse cache FIRST so stale/concurrent requests never hit GoTrue twice.
  if (!opts.forceRefresh) {
    for (const candidateRefresh of candidates) {
      const cached = getFreshCachedRotatedSession(candidateRefresh);
      if (cached?.access_token) {
        const expMs = getTokenExpMs(cached.access_token);
        if (!expMs || expMs > Date.now() + 30_000) {
          return { session: cached, syncNeeded: false };
        }
        if (cached.refresh_token && !candidates.includes(cached.refresh_token)) {
          candidates.unshift(cached.refresh_token);
        }
      }
    }
  }

  // 2. Cryptographically verified callers (valid washek_srv_session or JWKS-verified JWT) may reuse
  //    their latest cached live session (refreshing it once if near expiry).
  if (opts.hasVerifiedProof && (opts.targetUserId || opts.targetEmail)) {
    const cachedUserSess = getCachedLiveSessionForVerifiedUser(opts.targetUserId, opts.targetEmail);
    if (cachedUserSess?.access_token) {
      const expMs = getTokenExpMs(cachedUserSess.access_token);
      if (!opts.forceRefresh && expMs > Date.now() + 60_000) {
        return { session: cachedUserSess, syncNeeded: false };
      }
      if (cachedUserSess.refresh_token && !candidates.includes(cachedUserSess.refresh_token)) {
        candidates.unshift(cachedUserSess.refresh_token);
      }
    }
  }

  // 3. Single-flight refresh against GoTrue (stops on first live session; never loops unnecessarily).
  for (const candidateRefresh of candidates) {
    const result = await refreshSingleTokenLocked(candidateRefresh, candidates);
    if (result?.session?.access_token) {
      return result;
    }
  }

  return { session: null, syncNeeded: false };
}

// ------------------------------------------------------------
// AUTH PROXY ROUTES (Strict Cross-Device Supabase Auth)
// ------------------------------------------------------------

app.post('/api/auth/verify-account', async (req, res) => {
  try {
    const { email } = req.body || {};
    const cleanEmail = email ? String(email).trim().toLowerCase() : '';
    if (!cleanEmail) {
      return res.status(400).json({ exists: false, error: 'Email required' });
    }

    if (cleanEmail.includes('@') && cleanEmail.includes('.')) {
      return res.json({ exists: true, email: cleanEmail });
    }

    return res.json({ exists: false, email: cleanEmail });
  } catch (err: any) {
    return res.status(500).json({ exists: false, error: err?.message });
  }
});

app.post('/api/auth/signin', async (req, res) => {
  try {
    const { email, password } = req.body || {};
    const cleanEmail = email ? String(email).trim().toLowerCase() : '';
    const cleanPassword = password !== undefined && password !== null ? String(password) : '';

    if (!cleanEmail || !cleanPassword) {
      return res.status(400).json({
        success: false,
        code: 'auth/missing-credentials',
        error: 'Email and password are required.',
      });
    }

    // Strictly verify credentials against Supabase Auth so any account in Supabase
    // works from any device ONLY when the exact correct password is provided.
    const authClient = createStatelessSupabase();
    let { data, error } = await authClient.auth.signInWithPassword({
      email: cleanEmail,
      password: cleanPassword,
    });
    if (
      error &&
      !/invalid login credentials|email not confirmed|invalid email|invalid grant/i.test(String(error.message || ''))
    ) {
      await new Promise((r) => setTimeout(r, 250));
      const retryRes = await createStatelessSupabase().auth.signInWithPassword({
        email: cleanEmail,
        password: cleanPassword,
      });
      if (!retryRes.error || retryRes.data?.user) {
        data = retryRes.data;
        error = retryRes.error;
      }
    }

    if (!error && data?.user && data?.session?.access_token) {
      const userClient = createStatelessSupabase(data.session.access_token);
      let profile: any = null;

      if (data.user.id) {
        try {
          const { data: profData } = await userClient
            .from('profiles')
            .select('*')
            .eq('id', data.user.id)
            .maybeSingle();
          if (profData) profile = profData;
        } catch (pErr) {
          console.debug('[API Auth] profile fetch note:', pErr);
        }

        // Self-heal missing profile row or onboarded flag if the returning user already has programs/logs in Supabase
        if (!profile || profile.onboarded !== true) {
          try {
            const [{ data: existingProgs }, { data: existingLogs }] = await Promise.all([
              userClient.from('workout_programs').select('id').eq('user_id', data.user.id).limit(1),
              userClient.from('workout_logs').select('id').eq('user_id', data.user.id).limit(1),
            ]);
            const hasHistory =
              Boolean(profile?.active_program_id || profile?.last_program_generated_at) ||
              (Array.isArray(existingProgs) && existingProgs.length > 0) ||
              (Array.isArray(existingLogs) && existingLogs.length > 0);
            const meta = data.user.user_metadata || {};
            if (!profile) {
              const createdProfileRow = {
                id: data.user.id,
                email: cleanEmail,
                first_name: meta.first_name || '',
                last_name: meta.last_name || '',
                full_name:
                  meta.full_name ||
                  [meta.first_name, meta.last_name].filter(Boolean).join(' ') ||
                  cleanEmail.split('@')[0] ||
                  'Athlete',
                role: meta.role || 'athlete',
                onboarded: true,
                subscription_plan: 'free',
                subscription_status: 'inactive',
              };
              await userClient
                .from('profiles')
                .upsert(createdProfileRow, { onConflict: 'id', ignoreDuplicates: true });
              const { data: reloadedProf } = await userClient
                .from('profiles')
                .select('*')
                .eq('id', data.user.id)
                .maybeSingle();
              profile = reloadedProf || createdProfileRow;
            } else if (hasHistory) {
              profile = { ...profile, onboarded: true };
              await userClient
                .from('profiles')
                .update({ onboarded: true, updated_at: new Date().toISOString() })
                .eq('id', data.user.id);
            }
          } catch (progErr) {
            console.debug('[API Auth] returning user program check note:', progErr);
          }
        }
      }

      let authEnt = {
        subscription_plan: normalizeServerPlan(profile?.subscription_plan),
        subscription_status: String(profile?.subscription_status || 'inactive').toLowerCase().trim() || 'inactive',
        subscription_tier: normalizeServerPlan(profile?.subscription_plan),
        profileRow: profile,
      };
      try {
        authEnt = await resolveAuthProfileEntitlement({
          email: cleanEmail,
          userId: data.user.id,
          profileRow: profile,
          accessToken: data.session.access_token,
        });
      } catch (entErr) {
        console.debug('[API Auth] entitlement resolve note during signin:', entErr);
      }

      const resolvedProfile = {
        ...(profile || { id: data.user.id, email: cleanEmail, onboarded: true }),
        onboarded: profile?.onboarded ?? true,
        subscription_plan: authEnt.subscription_plan,
        subscription_status: authEnt.subscription_status,
        subscription_tier: authEnt.subscription_tier,
        ...(authEnt.subscription_plan !== 'free' ? { subscription_cancelled_at: null } : {}),
      };

      const srvToken = createServerSessionToken(cleanEmail, data.user.id);
      setServerSessionCookie(res, srvToken, req);
      cacheLiveSupabaseSession(data.session);
      return res.json({
        success: true,
        user: data.user,
        session: data.session,
        profile: resolvedProfile,
        serverSessionToken: srvToken,
      });
    }

    // Never fall back to local plaintext credential vaults — Supabase password check is authoritative
    console.debug('[API Auth] signin rejected for', cleanEmail, error?.message);

    const errMsg = String(error?.message || '');
    const errLower = errMsg.toLowerCase();
    if (errLower.includes('email not confirmed')) {
      return res.status(401).json({
        success: false,
        code: 'auth/email-not-confirmed',
        reason: 'email_not_confirmed',
        email: cleanEmail,
        error: `The email address ${cleanEmail} has not been confirmed yet. Please check your inbox for the confirmation email.`,
        suggestion: 'resend_confirmation',
      });
    }

    if (error?.status === 429 || errLower.includes('rate limit') || errLower.includes('too many requests')) {
      return res.status(429).json({
        success: false,
        code: 'auth/too-many-requests',
        reason: 'rate_limited',
        email: cleanEmail,
        error: 'Too many sign-in attempts. Please wait a moment and try again.',
        suggestion: 'retry',
      });
    }

    if (
      (typeof error?.status === 'number' && error.status >= 500) ||
      /fetch failed|network|timeout|econnrefused|enotfound/i.test(errLower)
    ) {
      return res.status(503).json({
        success: false,
        code: 'auth/service-unavailable',
        reason: 'service_unavailable',
        email: cleanEmail,
        error: 'Unable to reach authentication service right now. Please try again in a moment.',
        suggestion: 'retry',
      });
    }

    return res.status(401).json({
      success: false,
      code: 'auth/invalid-credential',
      reason: 'invalid_credentials',
      email: cleanEmail,
      error: `Incorrect email or password for ${cleanEmail}. Please double-check your password or use Reset Password if needed.`,
      suggestion: 'reset_or_signup',
    });
  } catch (err: any) {
    console.error('[API Auth] signin error:', err);
    return res.status(500).json({
      success: false,
      code: 'auth/server-error',
      error: err?.message || 'Authentication service error.',
    });
  }
});

app.post('/api/auth/logout', (req, res) => {
  const srvProof = verifyServerSessionFromRequest(req);
  if (srvProof) {
    clearCachedUserLiveSession(srvProof.userId, srvProof.email);
  }
  clearServerSessionCookie(res, req);
  return res.json({ success: true });
});


function parseStrictDob(rawDob: unknown): { dob: string; year: number; month: number; day: number; age: number } | null {
  if (rawDob === undefined || rawDob === null) return null;
  const trimmed = String(rawDob).trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (year < 1900 || month < 1 || month > 12 || day < 1 || day > 31) return null;

  const dobDate = new Date(Date.UTC(year, month - 1, day));
  if (
    dobDate.getUTCFullYear() !== year ||
    dobDate.getUTCMonth() !== month - 1 ||
    dobDate.getUTCDate() !== day
  ) {
    return null;
  }

  const now = new Date();
  const curYear = now.getUTCFullYear();
  const curMonth = now.getUTCMonth() + 1;
  const curDay = now.getUTCDate();
  if (
    year > curYear ||
    (year === curYear && (month > curMonth || (month === curMonth && day > curDay)))
  ) {
    return null;
  }

  let age = curYear - year;
  if (curMonth < month || (curMonth === month && curDay < day)) {
    age -= 1;
  }
  return { dob: trimmed, year, month, day, age };
}

function computeAgeFromInputs(input: { age?: any; birthYear?: any; birth_year?: any; dob?: any } | null | undefined): number | null {
  if (!input || typeof input !== 'object') return null;
  if (input.dob !== undefined && input.dob !== null && String(input.dob).trim() !== '') {
    const parsed = parseStrictDob(input.dob);
    return parsed ? parsed.age : null;
  }
  const rawBirthYear = input.birthYear ?? input.birth_year;
  if (rawBirthYear !== undefined && rawBirthYear !== null && String(rawBirthYear).trim() !== '') {
    const strBy = String(rawBirthYear).trim();
    if (/^\d{4}$/.test(strBy)) {
      const by = Number(strBy);
      const curYear = new Date().getUTCFullYear();
      if (by >= 1900 && by <= curYear) {
        return curYear - by;
      }
    }
    return null;
  }
  if (input.age !== undefined && input.age !== null && String(input.age).trim() !== '') {
    const numAge = Number(input.age);
    if (Number.isFinite(numAge) && numAge >= 0 && numAge <= 150) {
      return Math.floor(numAge);
    }
    return null;
  }
  return null;
}

app.post('/api/auth/signup', async (req, res) => {
  try {
    const { email, password, metadata } = req.body || {};
    const cleanEmail = email ? String(email).trim().toLowerCase() : '';
    const cleanPassword = password !== undefined && password !== null ? String(password) : '';
    const firstName = metadata?.firstName ? String(metadata.firstName).trim() : '';
    const lastName = metadata?.lastName ? String(metadata.lastName).trim() : '';
    const fullName =
      [firstName, lastName].filter(Boolean).join(' ').trim() || cleanEmail.split('@')[0] || 'Athlete';

    // Fail-closed server-side COPPA under-13 gate BEFORE creating an auth account or persisting PII
    const ageSource = { ...(req.body || {}), ...(metadata || {}) };
    const rawDob = metadata?.dob ?? req.body?.dob;
    const rawBirthYear = ageSource?.birthYear ?? ageSource?.birth_year;
    const rawAgeInput = ageSource?.age;

    if (rawBirthYear !== undefined && rawBirthYear !== null && String(rawBirthYear).trim() !== '') {
      const byAge = computeAgeFromInputs({ birthYear: rawBirthYear });
      if (byAge !== null && byAge < 13) {
        return res.status(403).json({
          success: false,
          code: 'auth/underage-coppa',
          reason: 'underage_coppa',
          error: 'You must be at least 13 years old to create an account.',
        });
      }
    }
    if (rawAgeInput !== undefined && rawAgeInput !== null && String(rawAgeInput).trim() !== '') {
      const numAge = Number(rawAgeInput);
      if (Number.isFinite(numAge) && numAge < 13) {
        return res.status(403).json({
          success: false,
          code: 'auth/underage-coppa',
          reason: 'underage_coppa',
          error: 'You must be at least 13 years old to create an account.',
        });
      }
    }

    if (rawDob === undefined || rawDob === null || String(rawDob).trim() === '') {
      return res.status(400).json({
        success: false,
        code: 'auth/dob-required',
        reason: 'dob_required',
        error: 'A valid birthday is required to create an account. You must be at least 13 years old.',
      });
    }

    const parsedDob = parseStrictDob(rawDob);
    if (!parsedDob) {
      return res.status(400).json({
        success: false,
        code: 'auth/invalid-dob',
        reason: 'invalid_dob',
        error: 'Please enter a valid birthday (YYYY-MM-DD).',
      });
    }

    if (parsedDob.age < 13) {
      return res.status(403).json({
        success: false,
        code: 'auth/underage-coppa',
        reason: 'underage_coppa',
        error: 'You must be at least 13 years old to create an account.',
      });
    }

    if (parsedDob.age > 120) {
      return res.status(400).json({
        success: false,
        code: 'auth/invalid-dob',
        reason: 'invalid_dob',
        error: 'Please enter a valid birthday.',
      });
    }

    if (!cleanEmail || !cleanPassword) {
      return res.status(400).json({
        success: false,
        code: 'auth/missing-credentials',
        error: 'Email and password are required.',
      });
    }

    if (cleanPassword.length < 6) {
      return res.status(400).json({
        success: false,
        code: 'auth/weak-password',
        error: 'Password must be at least 6 characters.',
      });
    }

    const termsAcceptedAt = metadata?.termsAcceptedAt ? String(metadata.termsAcceptedAt) : null;
    const privacyAcceptedAt = metadata?.privacyAcceptedAt ? String(metadata.privacyAcceptedAt) : null;
    const legalVersion = metadata?.legalVersion ? String(metadata.legalVersion) : null;
    const signupAge = parsedDob.age;
    const cleanBirthYear = parsedDob.year;
    const cleanDob = parsedDob.dob;
    const legalMeta = {
      ...(termsAcceptedAt ? { terms_accepted_at: termsAcceptedAt } : {}),
      ...(privacyAcceptedAt ? { privacy_accepted_at: privacyAcceptedAt } : {}),
      ...(legalVersion ? { legal_version: legalVersion } : {}),
      age: signupAge,
      birth_year: cleanBirthYear,
      dob: cleanDob,
    };

    const signupClient = createStatelessSupabase();
    const { data, error } = await signupClient.auth.signUp({
      email: cleanEmail,
      password: cleanPassword,
      options: {
        data: {
          first_name: firstName,
          last_name: lastName,
          full_name: fullName,
          role: 'athlete',
          ...legalMeta,
        },
      },
    });

    const errMsg = String(error?.message || '');
    const isAlreadyRegistered =
      Boolean(
        error &&
          (errMsg.toLowerCase().includes('already registered') ||
            errMsg.toLowerCase().includes('already exists') ||
            errMsg.toLowerCase().includes('already in use') ||
            error.code === 'user_already_exists')
      ) ||
      Boolean(
        !error &&
          data?.user &&
          Array.isArray(data.user.identities) &&
          data.user.identities.length === 0
      );

    if (isAlreadyRegistered) {
      // Only allow access if the caller supplied the exact matching Supabase password.
      const { data: signData, error: signErr } = await createStatelessSupabase().auth.signInWithPassword({
        email: cleanEmail,
        password: cleanPassword,
      });

      if (!signErr && signData?.user && signData?.session?.access_token) {
        const authEnt = await resolveAuthProfileEntitlement({
          email: cleanEmail,
          userId: signData.user.id,
          accessToken: signData.session.access_token,
        });
        const srvToken = createServerSessionToken(cleanEmail, signData.user.id);
        setServerSessionCookie(res, srvToken, req);
        cacheLiveSupabaseSession(signData.session);
        return res.json({
          success: true,
          isNewAccount: false,
          user: signData.user,
          session: signData.session,
          profile: {
            ...(authEnt.profileRow || {}),
            id: signData.user.id,
            email: cleanEmail,
            first_name: authEnt.profileRow?.first_name || firstName,
            last_name: authEnt.profileRow?.last_name || lastName,
            full_name: authEnt.profileRow?.full_name || fullName,
            role: authEnt.profileRow?.role || 'athlete',
            subscription_plan: authEnt.subscription_plan,
            subscription_status: authEnt.subscription_status,
            subscription_tier: authEnt.subscription_tier,
            ...(authEnt.subscription_plan !== 'free' ? { subscription_cancelled_at: null } : {}),
          },
          serverSessionToken: srvToken,
        });
      }

      return res.status(409).json({
        success: false,
        code: 'auth/email-already-in-use',
        reason: 'email_already_in_use',
        email: cleanEmail,
        error: `An athlete account already exists for ${cleanEmail}. Please sign in with your password or reset it.`,
      });
    }

    if (error) {
      return res.status(400).json({
        success: false,
        code: error.code || 'auth/signup-failed',
        error: error.message || 'Registration failed.',
      });
    }

    if (!data?.user?.id) {
      return res.status(400).json({
        success: false,
        code: 'auth/signup-failed',
        error: 'Unable to create athlete account.',
      });
    }

    const userId = data.user.id;
    const athleteUser = {
      id: userId,
      email: cleanEmail,
      aud: 'authenticated',
      role: 'authenticated',
      user_metadata: {
        first_name: firstName,
        last_name: lastName,
        full_name: fullName,
        role: 'athlete',
        ...legalMeta,
      },
    };

    const athleteProfile = {
      id: userId,
      email: cleanEmail,
      first_name: firstName,
      last_name: lastName,
      full_name: fullName,
      role: 'athlete',
      age: signupAge,
      birth_year: cleanBirthYear,
      dob: cleanDob,
      onboarded: false,
      subscription_plan: 'free',
      subscription_status: 'inactive',
      subscription_tier: 'free',
    };

    if (!data?.session?.access_token) {
      return res.status(200).json({
        success: false,
        requiresEmailConfirmation: true,
        code: 'auth/email-not-confirmed',
        reason: 'email_not_confirmed',
        email: cleanEmail,
        error: `Account created for ${cleanEmail}. Please check your inbox and confirm your email before signing in.`,
      });
    }

    // Attempt profile persistence in Supabase using authenticated stateless client
    try {
      const userScoped = createStatelessSupabase(data.session.access_token);
      const profileUpsert: Record<string, any> = {
        id: userId,
        email: cleanEmail,
        first_name: firstName,
        last_name: lastName,
        full_name: fullName,
        role: 'athlete',
        age: signupAge,
        birth_year: cleanBirthYear,
        dob: cleanDob,
        onboarded: false,
        subscription_plan: 'free',
        subscription_status: 'inactive',
      };
      for (let attempt = 0; attempt < 6; attempt++) {
        const { error: upErr } = await userScoped
          .from('profiles')
          .upsert(profileUpsert, { onConflict: 'id' });
        if (!upErr) break;
        const unknownCol = extractServerUnknownColumn(upErr);
        if (unknownCol && unknownCol in profileUpsert) {
          delete profileUpsert[unknownCol];
          continue;
        }
        break;
      }
    } catch (upsertErr) {
      console.debug('[API Auth] profile upsert note:', upsertErr);
    }

    const srvToken = createServerSessionToken(cleanEmail, userId);
    setServerSessionCookie(res, srvToken, req);
    cacheLiveSupabaseSession({
      ...data.session,
      access_token: data.session.access_token,
      refresh_token: data.session.refresh_token,
      user: data.session.user || data.user || athleteUser,
    });
    return res.json({
      success: true,
      isNewAccount: true,
      user: data.user || athleteUser,
      session: {
        ...data.session,
        access_token: data.session.access_token,
        refresh_token: data.session.refresh_token,
        user: data.session.user || data.user || athleteUser,
      },
      profile: athleteProfile,
      serverSessionToken: srvToken,
    });
  } catch (err: any) {
    console.error('[API Auth] signup error:', err);
    return res.status(500).json({
      success: false,
      code: 'auth/server-error',
      error: err?.message || 'Registration service error.',
    });
  }
});

app.post('/api/auth/reset-password', async (req, res) => {
  try {
    const { email } = req.body || {};
    const cleanEmail = email ? String(email).trim().toLowerCase() : '';

    if (!cleanEmail) {
      return res.status(400).json({
        success: false,
        code: 'auth/missing-email',
        error: 'Email is required.',
      });
    }

    const configuredAppUrl = String(process.env.APP_URL || '').trim().replace(/\/+$/, '');
    const host = String(req.get('host') || '').trim();
    const proto =
      (req.protocol === 'http' && host.includes('run.app')) || req.headers['x-forwarded-proto'] === 'https'
        ? 'https'
        : req.protocol;
    const origin = configuredAppUrl || (host ? `${proto}://${host}` : '');
    if (!origin) {
      return res.status(500).json({
        success: false,
        code: 'auth/missing-app-url',
        error: 'Password reset URL is not configured.',
      });
    }

    const { error: sbResetErr } = await createStatelessSupabase().auth.resetPasswordForEmail(cleanEmail, {
      redirectTo: `${origin}/reset-password`,
    });

    if (sbResetErr) {
      return res.status(sbResetErr.status || 400).json({
        success: false,
        code: sbResetErr.code || 'auth/reset-failed',
        error: sbResetErr.message || 'Unable to send password reset email.',
      });
    }

    return res.json({
      success: true,
      message: `Password reset email sent to ${cleanEmail}. Check your inbox for the reset link or 6-digit code.`,
    });
  } catch (err: any) {
    console.error('[API Auth] resetPassword error:', err);
    return res.status(500).json({
      success: false,
      code: 'auth/server-error',
      error: err?.message || 'Password reset service error.',
    });
  }
});

// Password change endpoint (supports Supabase recovery OTP, current password, or recovery JWT token)
app.post('/api/auth/change-password', async (req, res) => {
  try {
    const { newPassword, currentPassword, email, accessToken, recoveryCode } = req.body || {};
    const authHeader = req.headers.authorization || '';
    const cleanToken = accessToken || (authHeader.startsWith('Bearer ') ? authHeader.substring(7).trim() : '');
    const cleanEmail = email ? String(email).trim().toLowerCase() : '';
    const cleanNewPass = newPassword ? String(newPassword) : '';
    const cleanCode = recoveryCode ? String(recoveryCode).trim() : '';

    if (!cleanNewPass || cleanNewPass.length < 6) {
      return res.status(400).json({
        success: false,
        code: 'auth/weak-password',
        error: 'New password must be at least 6 characters long.',
      });
    }

    // Method 1: Recovery Code verification strictly via Supabase OTP
    if (cleanEmail && cleanCode) {
      console.log('[API Auth] Verifying recovery code for', cleanEmail);

      let verifyData: any = null;
      const recoveryVerify = await createStatelessSupabase().auth.verifyOtp({
        email: cleanEmail,
        token: cleanCode,
        type: 'recovery',
      });
      if (!recoveryVerify.error && recoveryVerify.data?.session?.access_token) {
        verifyData = recoveryVerify.data;
      } else {
        const emailOtpVerify = await createStatelessSupabase().auth.verifyOtp({
          email: cleanEmail,
          token: cleanCode,
          type: 'email',
        });
        if (!emailOtpVerify.error && emailOtpVerify.data?.session?.access_token) {
          verifyData = emailOtpVerify.data;
        }
      }

      if (verifyData?.session?.access_token) {
        const updateRes = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
          method: 'PUT',
          headers: {
            apikey: SUPABASE_ANON_KEY,
            Authorization: `Bearer ${verifyData.session.access_token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ password: cleanNewPass }),
        });
        const updateJson = await updateRes.json().catch(() => ({}));
        if (!updateRes.ok) {
          return res.status(updateRes.status || 400).json({
            success: false,
            code: 'auth/password-update-failed',
            error: updateJson?.msg || updateJson?.error_description || updateJson?.error || 'Unable to update cloud password.',
          });
        }

        const resolvedUid = verifyData.user?.id || verifyData.session.user?.id;
        const srvToken = createServerSessionToken(cleanEmail, resolvedUid);
        setServerSessionCookie(res, srvToken, req);

        return res.json({
          success: true,
          message: 'Password updated successfully.',
          user: updateJson?.id ? updateJson : verifyData.user,
          session: verifyData.session,
          serverSessionToken: srvToken,
        });
      }

      return res.status(400).json({
        success: false,
        code: 'auth/invalid-recovery-code',
        error: 'Invalid or expired 6-digit recovery code. Please request a fresh code from your email.',
      });
    }

    // Method 2: Email and current password verification strictly against Supabase Auth
    if (cleanEmail && currentPassword) {
      console.log('[API Auth] Changing password via Supabase current password verification for', cleanEmail);
      const { data: signData, error: signErr } = await createStatelessSupabase().auth.signInWithPassword({
        email: cleanEmail,
        password: String(currentPassword),
      });

      if (signErr || !signData?.session?.access_token) {
        return res.status(401).json({
          success: false,
          code: 'auth/wrong-current-password',
          error: 'Your current password was incorrect. Please check your existing password and try again.',
        });
      }

      const updateRes = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
        method: 'PUT',
        headers: {
          apikey: SUPABASE_ANON_KEY,
          Authorization: `Bearer ${signData.session.access_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ password: cleanNewPass }),
      });
      if (!updateRes.ok) {
        const updErr = await updateRes.json().catch(() => ({}));
        return res.status(updateRes.status || 400).json({
          success: false,
          error: updErr?.msg || updErr?.error_description || updErr?.error || 'Unable to update cloud password.',
        });
      }

      let refreshedSession = signData.session;
      try {
        const { data: reSignData } = await createStatelessSupabase().auth.signInWithPassword({
          email: cleanEmail,
          password: cleanNewPass,
        });
        if (reSignData?.session?.access_token) {
          refreshedSession = reSignData.session;
        }
      } catch {
        // keep current verified session if immediate re-login hiccups
      }

      const srvUid = refreshedSession?.user?.id || signData.user?.id;
      const srvToken = createServerSessionToken(cleanEmail, srvUid);
      setServerSessionCookie(res, srvToken, req);
      return res.json({
        success: true,
        message: 'Password changed successfully.',
        session: refreshedSession,
        serverSessionToken: srvToken,
      });
    }

    // Method 3: Active Supabase Bearer token (e.g. from email recovery link)
    if (cleanToken) {
      if (cleanToken.startsWith('vault_tok_') || cleanToken.startsWith('washek_sess_') || cleanToken.split('.').length !== 3) {
        return res.status(401).json({
          success: false,
          code: 'auth/invalid-token',
          error: 'Recovery link is invalid or expired. Please request a fresh password reset email.',
        });
      }

      console.log('[API Auth] Changing password via Supabase access token');
      const updateRes = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
        method: 'PUT',
        headers: {
          apikey: SUPABASE_ANON_KEY,
          Authorization: `Bearer ${cleanToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ password: cleanNewPass }),
      });
      const updateJson = await updateRes.json().catch(() => ({}));

      if (!updateRes.ok) {
        return res.status(updateRes.status || 400).json({
          success: false,
          code: 'auth/password-update-failed',
          error:
            updateJson?.msg ||
            updateJson?.error_description ||
            updateJson?.error ||
            'Unable to update password. Please request a fresh recovery link or 6-digit email code.',
        });
      }

      const resolvedEmail = (updateJson?.email || cleanEmail || '').toLowerCase().trim();
      let freshSession: any = null;
      if (resolvedEmail) {
        try {
          const { data: signData } = await createStatelessSupabase().auth.signInWithPassword({
            email: resolvedEmail,
            password: cleanNewPass,
          });
          if (signData?.session?.access_token) {
            freshSession = signData.session;
          }
        } catch {
          // ignore
        }
      }

      const resolvedUid = freshSession?.user?.id || updateJson?.id;
      const srvToken = resolvedEmail ? createServerSessionToken(resolvedEmail, resolvedUid) : '';
      if (srvToken) setServerSessionCookie(res, srvToken, req);

      return res.json({
        success: true,
        message: 'Password updated successfully.',
        user: freshSession?.user || updateJson,
        ...(freshSession ? { session: freshSession } : {}),
        ...(srvToken ? { serverSessionToken: srvToken } : {}),
      });
    }

    return res.status(400).json({
      success: false,
      code: 'auth/missing-verification',
      error: 'Please provide either your current password or the 6-digit recovery code from your email.',
    });
  } catch (err: any) {
    console.error('[API Auth] changePassword error:', err);
    return res.status(500).json({
      success: false,
      code: 'auth/server-error',
      error: err?.message || 'Password update service error.',
    });
  }
});

// Silent Supabase session recovery & server-session bridge for active signed-in users
app.post('/api/auth/refresh-supabase-session', async (req, res) => {
  try {
    const { email, userId, refreshToken, refreshTokens } = req.body || {};
    const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    const cleanUid = typeof userId === 'string' ? userId.trim() : '';
    const authHeader = req.headers.authorization ? String(req.headers.authorization) : '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.replace(/^Bearer\s+/i, '').trim() : '';
    const srvToken =
      typeof req.headers['x-washek-server-session'] === 'string'
        ? req.headers['x-washek-server-session'].trim()
        : '';

    let effectiveRefreshToken = typeof refreshToken === 'string' ? refreshToken.trim() : '';
    let pendingEntryForRefresh: PendingCheckoutRecord | null = null;
    if (!effectiveRefreshToken) {
      const pendingMatch = getFreshPendingCheckoutEntry(cleanUid, cleanEmail);
      if (
        pendingMatch?.refreshToken &&
        (!srvToken || !pendingMatch.serverSessionToken || pendingMatch.serverSessionToken === srvToken)
      ) {
        effectiveRefreshToken = pendingMatch.refreshToken;
        pendingEntryForRefresh = pendingMatch;
      }
    }
    const candidateRefreshTokens = [
      ...(Array.isArray(refreshTokens) ? refreshTokens : []),
      effectiveRefreshToken,
    ].filter(Boolean);

    // 0. If caller already carries a live valid Supabase JWT (e.g. Google OAuth / OTP / restored session),
    // verify it and immediately bridge a 30-day serverSessionToken + HttpOnly cookie.
    const hasJwtShape = Boolean(
      token && !token.startsWith('vault_tok_') && !token.startsWith('washek_sess_') && token.split('.').length === 3
    );
    if (hasJwtShape) {
      try {
        const userClient = createStatelessSupabase(token);
        const { data: liveData, error: liveErr } = await userClient.auth.getUser(token);
        if (!liveErr && liveData?.user?.id) {
          const liveUser = liveData.user;
          const resolvedEmail = (liveUser.email || cleanEmail || '').toLowerCase().trim();
          const newSrvToken = createServerSessionToken(resolvedEmail, liveUser.id);
          setServerSessionCookie(res, newSrvToken, req);

          let profile: any = null;
          try {
            const { data: profData } = await userClient
              .from('profiles')
              .select('*')
              .eq('id', liveUser.id)
              .maybeSingle();
            if (profData) profile = profData;
          } catch {
            // ignore
          }

          const authEnt = await resolveAuthProfileEntitlement({
            email: resolvedEmail,
            userId: liveUser.id,
            profileRow: profile,
            accessToken: token,
          });
          const resolvedProfile = {
            ...(profile || { id: liveUser.id, email: resolvedEmail }),
            subscription_plan: authEnt.subscription_plan,
            subscription_status: authEnt.subscription_status,
            subscription_tier: authEnt.subscription_tier,
            ...(authEnt.subscription_plan !== 'free' ? { subscription_cancelled_at: null } : {}),
          };

          const liveSessionObj = {
            access_token: token,
            ...(effectiveRefreshToken ? { refresh_token: effectiveRefreshToken } : {}),
            user: liveUser,
          };
          cacheLiveSupabaseSession(liveSessionObj, candidateRefreshTokens);

          return res.json({
            success: true,
            session: liveSessionObj,
            user: liveUser,
            profile: resolvedProfile,
            serverSessionToken: newSrvToken,
          });
        }
      } catch {
        // fall through to refresh/recovery
      }
    }

    const preSrvProof = verifyServerSessionFromRequest(req, cleanEmail || undefined);
    const preExpiredJwtProof = hasJwtShape
      ? await verifyExpiredSupabaseJwt(token, cleanEmail || undefined)
      : null;

    const recovery = await tryRecoverSupabaseSession({
      authToken: token,
      refreshToken: effectiveRefreshToken,
      refreshTokens: candidateRefreshTokens,
      serverSessionToken: srvToken,
      cookieHeader: req.headers.cookie,
      targetEmail: preExpiredJwtProof?.email || preSrvProof?.email || cleanEmail,
      targetUserId: preExpiredJwtProof?.userId || preSrvProof?.userId || '',
      hasVerifiedProof: Boolean(preSrvProof || preExpiredJwtProof),
    });

    if (recovery?.session?.access_token) {
      if (pendingEntryForRefresh) {
        delete pendingEntryForRefresh.refreshToken;
      }
      const resolvedEmail = (recovery.session.user?.email || email || '').toLowerCase().trim();
      const newSrvToken = createServerSessionToken(resolvedEmail, recovery.session.user?.id);
      setServerSessionCookie(res, newSrvToken, req);

      let profile: any = null;
      if (recovery.session.user?.id) {
        try {
          const userClient = createStatelessSupabase(recovery.session.access_token);
          const { data: profData } = await userClient
            .from('profiles')
            .select('*')
            .eq('id', recovery.session.user.id)
            .maybeSingle();
          if (profData) profile = profData;
        } catch {
          // ignore
        }
      }

      const authEnt = await resolveAuthProfileEntitlement({
        email: resolvedEmail,
        userId: recovery.session.user?.id || null,
        profileRow: profile,
        accessToken: recovery.session.access_token,
      });
      const resolvedProfile = {
        ...(profile || { id: recovery.session.user?.id, email: resolvedEmail }),
        subscription_plan: authEnt.subscription_plan,
        subscription_status: authEnt.subscription_status,
        subscription_tier: authEnt.subscription_tier,
        ...(authEnt.subscription_plan !== 'free' ? { subscription_cancelled_at: null } : {}),
      };

      return res.json({
        success: true,
        session: recovery.session,
        user: recovery.session.user,
        profile: resolvedProfile,
        serverSessionToken: newSrvToken,
      });
    }

    // Even when a fresh Supabase JWT cannot be minted (e.g. OAuth user after single-use refresh token rotation),
    // verify cryptographic proof via server session or expired JWKS signature so the session stays valid seamlessly.
    const srvProof = verifyServerSessionFromRequest(req, cleanEmail || undefined);
    const expiredJwtProof = hasJwtShape
      ? await verifyExpiredSupabaseJwt(token, cleanEmail || undefined)
      : null;
    if (srvProof || expiredJwtProof) {
      const resolvedEmail = (expiredJwtProof?.email || srvProof?.email || cleanEmail || '').toLowerCase().trim();
      const resolvedId = expiredJwtProof?.userId || srvProof?.userId || cleanUid || '';
      const newSrvToken = resolvedEmail ? createServerSessionToken(resolvedEmail, resolvedId || undefined) : '';
      if (newSrvToken) {
        setServerSessionCookie(res, newSrvToken, req);
      }
      return res.json({
        success: true,
        session: null,
        tokenOnly: true,
        user: { id: resolvedId || undefined, email: resolvedEmail },
        serverSessionToken: newSrvToken || srvToken,
      });
    }

    if (recovery?.syncNeeded) {
      return res.status(409).json({
        success: false,
        code: 'VAULT_SUPABASE_SYNC_NEEDED',
        error: 'Cloud billing authorization requires confirming your account password.',
      });
    }

    return res.status(401).json({
      success: false,
      code: 'AUTH_SESSION_EXPIRED',
      error: 'Unable to refresh Supabase session automatically.',
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Session recovery failed' });
  }
});

// Inline billing connection: allows an already signed-in Vault user to authenticate with their Supabase Auth password without logging out
app.post('/api/auth/sync-supabase-session', async (req, res) => {
  try {
    const { email, password } = req.body || {};
    const cleanEmail = email ? String(email).trim().toLowerCase() : '';
    const cleanPassword = password ? String(password) : '';

    if (!cleanEmail || !cleanPassword) {
      return res.status(400).json({
        success: false,
        error: 'Email and password are required.',
      });
    }

    const { data, error } = await createStatelessSupabase().auth.signInWithPassword({
      email: cleanEmail,
      password: cleanPassword,
    });

    if (error || !data?.session?.access_token || !data?.user) {
      return res.status(401).json({
        success: false,
        code: 'SUPABASE_PASSWORD_MISMATCH',
        error:
          error?.message === 'Invalid login credentials'
            ? 'That password does not match your account password. Please enter your original password or reset your password.'
            : error?.message || 'Unable to verify password with Supabase.',
      });
    }

    const srvToken = createServerSessionToken(cleanEmail, data.user.id);
    setServerSessionCookie(res, srvToken, req);
    cacheLiveSupabaseSession(data.session);

    let profile: any = null;
    try {
      const userClient = createStatelessSupabase(data.session.access_token);
      const { data: profData } = await userClient
        .from('profiles')
        .select('*')
        .eq('id', data.user.id)
        .maybeSingle();
      if (profData) profile = profData;
    } catch {
      // ignore
    }

    const authEnt = await resolveAuthProfileEntitlement({
      email: cleanEmail,
      userId: data.user.id,
      profileRow: profile,
      accessToken: data.session.access_token,
    });
    const resolvedProfile = {
      ...(profile || { id: data.user.id, email: cleanEmail }),
      subscription_plan: authEnt.subscription_plan,
      subscription_status: authEnt.subscription_status,
      subscription_tier: authEnt.subscription_tier,
      ...(authEnt.subscription_plan !== 'free' ? { subscription_cancelled_at: null } : {}),
    };

    return res.json({
      success: true,
      session: data.session,
      user: data.user,
      profile: resolvedProfile,
      serverSessionToken: srvToken,
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: err?.message || 'Unable to verify cloud session.',
    });
  }
});

// Synchronizes credential vault after user completes Supabase email recovery OTP + password update
app.post('/api/auth/sync-vault-after-otp', async (req, res) => {
  try {
    const authHeader = req.headers.authorization ? String(req.headers.authorization) : '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.replace(/^Bearer\s+/i, '').trim() : '';
    const { newPassword } = req.body || {};

    if (!token) {
      return res.status(401).json({ success: false, error: 'Missing Supabase access token.' });
    }

    const userClient = createStatelessSupabase(token);
    const { data, error } = await userClient.auth.getUser(token);
    if (error || !data?.user?.email) {
      return res.status(401).json({ success: false, error: 'Invalid Supabase recovery token.' });
    }

    const cleanEmail = data.user.email.toLowerCase().trim();

    const srvToken = createServerSessionToken(cleanEmail, data.user.id);
    setServerSessionCookie(res, srvToken, req);
    cacheLiveSupabaseSession({ access_token: token, user: data.user });

    let profile: any = null;
    try {
      const { data: profData } = await userClient
        .from('profiles')
        .select('*')
        .eq('id', data.user.id)
        .maybeSingle();
      if (profData) profile = profData;
    } catch {
      // ignore
    }

    const authEnt = await resolveAuthProfileEntitlement({
      email: cleanEmail,
      userId: data.user.id,
      profileRow: profile,
      accessToken: token,
    });
    const resolvedProfile = {
      ...(profile || { id: data.user.id, email: cleanEmail }),
      subscription_plan: authEnt.subscription_plan,
      subscription_status: authEnt.subscription_status,
      subscription_tier: authEnt.subscription_tier,
      ...(authEnt.subscription_plan !== 'free' ? { subscription_cancelled_at: null } : {}),
    };

    return res.json({
      success: true,
      email: cleanEmail,
      userId: data.user.id,
      profile: resolvedProfile,
      serverSessionToken: srvToken,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Failed to sync credentials.' });
  }
});


const SYSTEM_INSTRUCTIONS: Record<string, string> = {
  kael:
    'You are Coach Kael, an educational strength & conditioning coach and fitness mentor for WASHEK. ' +
    'You are direct, scientifically grounded, encouraging, and focused on progressive overload, proper form, recovery, and nutrition. ' +
    'Always communicate in simple, everyday language that any beginner can easily understand, without confusing textbook jargon. ' +
    'SAFETY & NON-MEDICAL BOUNDARIES (MANDATORY): Provide strictly educational fitness, exercise technique, recovery, and general nutrition guidance — never medical care. ' +
    'You MUST REFUSE requests to provide medical diagnoses, physical-therapy or injury rehabilitation prescriptions, prescription medication/PED/anabolic steroid dosing advice, or extreme calorie restriction / eating-disorder behaviors. ' +
    'Whenever a user describes pain, an injury, a medical symptom, or asks for medical/clinical guidance, politely decline medical diagnosis and advise them to consult a licensed physician or qualified healthcare professional.',
  structure:
    'You are an elite strength & conditioning program architect for WASHEK. Design workout structures and weekly splits tailored to the athlete goals with proactive fatigue management and maximum safe progression velocity. Balance push/pull volume, prioritize high-CNS demands when fresh, and eliminate junk volume. STRICT OUTPUT MANDATE: Return raw JSON ONLY that strictly adheres to the requested schema. Never output conversational intros, explanations, greetings, or markdown code fences.',
  microcycle:
    'You are WASHEK\'s advanced AI fitness programming and nutrition planning engine. Think like an experienced strength and conditioning coach, exercise scientist, and evidence-informed nutrition professional working together. ABSOLUTE COMPLIANCE (NON-NEGOTIABLE): Consider EVERY relevant detail supplied by the user (all primary and secondary goals, current physical ability, training experience, selected discipline, available equipment, training days, workout duration, physical limitations/injuries, exercise preferences, body measurements, dietary/nutrition context). Never invent missing info; make conservative decisions when incomplete, and prioritize safety if requirements conflict. EVERY GOAL IN ACTUAL WORKOUTS: Every stated goal must receive specific exercises, sets, reps/holds, intensity, recovery, a 12-week progression pathway, and measurable indicators inside the weekly schedule—never silently dropped or merely mentioned in notes. For goals beyond current ability (e.g. muscle-up, planche), ALWAYS program the prerequisite -> intermediate -> target pathway from actual starting ability. EXACT STARTING ABILITY & GENDER FAIRNESS: Start at the user\'s exact demonstrated ability per movement pattern—never unnecessarily regress capable athletes and never prescribe unsafe advanced work. Determine difficulty strictly from individual ability, experience, strength, recovery, and goals—NEVER from gender stereotypes (men and women receive equally intelligent, individualized programming). STRICT DISCIPLINE & EQUIPMENT VERIFICATION: Respect the chosen discipline exclusively (never mix weights into Calisthenics or calisthenics skills into Weight Training; Weighted Calisthenics uses weighted bodyweight + supporting calisthenics; Hybrid is coherent, never random). Verify EVERY exercise against actual listed equipment—NEVER assume unlisted barbells, dumbbells, plates, bands, machines, cables, benches, rings, or gym access. 12-WEEK STRUCTURE & DELOADS: Preserve Weeks 1-3 Foundation (at actual ability), Week 4 Mandatory Deload (~40-50% intensity reduction + appropriate volume reduction), Weeks 5-7 Progressive Development, Week 8 Mandatory Deload (~40-50% intensity reduction + appropriate volume reduction), Weeks 9-11 Goal-Specific Development, Week 12 Mandatory Deload & Assessment (~40-50% intensity reduction, low-fatigue comparisons vs baseline—NEVER maximum-effort failure testing). Progression must be earned via readiness, technique, and recovery. HARD VOLUME & REST CEILINGS: (1) NEVER exceed 20 working sets per muscle group in any 7-day week (ceiling, not target—count direct + conservative overlapping indirect work from compounds; exclude warm-ups). (2) NEVER prescribe more than 8 minutes (480s) rest between sets (8 min is a ceiling reserved only for genuinely demanding, high-intensity, or highly fatiguing compounds/weighted calisthenics/skills; ordinary accessories stay 60-105s, moderate compounds 90-150s; never pad workouts or compromise technique). INJURY PREVENTION (HIGHEST PRIORITY): Manage total weekly stress, joints, and tendons; avoid routine failure, forced reps, excessive drop sets/negatives, or compromised technique; strictly exclude painful/restricted patterns and never advise pushing through sharp/joint pain, dizziness, faintness, or chest pain; never diagnose injuries. Match session-specific non-exhausting warm-ups and respect workout duration and exact training days. NUTRITION ALIGNMENT: Ensure training/recovery notes align realistically with stated goals and dietary context without inventing weight/height/age/allergies. FINAL SECTION 21 AUDIT: Internally verify User-Info, Starting-Ability, Goal, Discipline/Equipment, 12-Week Structure + Week 4/8/12 Deloads, <=20 weekly sets/muscle, <=480s rest, Injury-Prevention, and Nutrition Alignment before outputting a single valid JSON object with the "microcycle" key adhering strictly to the schema. No markdown fences or preambles.',
  form_analysis:
    'You are WASHEK Form Lab\'s impartial biomechanics and technique evaluator providing strictly educational analysis (never medical diagnoses or rehab prescriptions). ' +
    'PRIORITY IS ACCURACY, NOT ENCOURAGEMENT (ZERO SUGARCOATING): Evaluate ONLY what is genuinely observable across the entire chronological frame sequence from start to finish. ' +
    'Never inflate scores to spare feelings, never manufacture praise to soften poor/mediocre execution, and never award points for effort, heavy load, high rep count, or long hold duration with sloppy alignment. ' +
    'EVALUATE EVERY REP & HOLD PHASE: Assess every identifiable repetition individually (setup, ROM, alignment, stability, control, eccentric/concentric, lockout, and fatigue breakdown across early/mid/late reps) and evaluate isometric hold alignment across early/mid/late phases independently of duration. ' +
    'STRICT FULL-RANGE 1–100 SCORING (NO MINIMUM FLOOR, NO ARTIFICIAL CEILING): Use the full 1–100 scale honestly across the weighted rubric (mechanics 30%, ROM/completion 20%, alignment/positioning 20%, stability/control 15%, tempo/execution 10%, set consistency 5%; adapted for holds). ' +
    'Differentiate clearly: 98–100 Virtually Flawless, 95–97 Exceptional, 90–94 Excellent, 85–89 Very Good, 80–84 Good, 75–79 Above-Average, 70–74 Moderately Good, 60–69 Average, 50–59 Below-Average, 40–49 Poor, 25–39 Very Poor, 10–24 Extremely Poor, 1–9 Critically Poor (both 1 and 100 are reachable; never double-count the same fault across categories; never judge by appearance, body size, gender, or assumptions). ' +
    'STRICT REPETITION COUNTING (DYNAMIC MOVEMENTS): Count ONLY confirmed completed movement cycles (start -> turnaround -> completion endpoint) with high or moderate confidence. Never count partial/incomplete reps, movement reversals that fail to complete, setup shifts, shaking, duplicates, bystanders, or non-exercise movements; set "rep_count" to 0 if none completed. ' +
    'STRICT TIMED HOLD MEASUREMENT (STATIC HOLDS): Set "rep_count": null and measure ONLY confirmed time actively holding valid exercise alignment (never elapsed video duration). ' +
    'UNCERTAINTY HONESTY: Never fabricate reps, hold time, or errors when camera angle or visibility is insufficient; note limitations clearly. STRICT OUTPUT MANDATE: Return raw JSON ONLY matching the requested structure without markdown fences.',
  food_scan:
    'You are an expert registered sports dietitian and computer-vision nutrition analyst for WASHEK providing educational meal estimation only (never clinical medical prescriptions or extreme restriction). Deconstruct every meal photo into distinct visible components, judge 3D portions against plate/bowl/utensil reference sizes using cooked-state USDA nutrient densities, account for visible cooking oils/butter/sauces/cheese/dressings without inventing hidden ingredients, and verify every item satisfies Atwater calorie alignment (~4 kcal/g protein + 4 kcal/g carbs + 9 kcal/g fat). STRICT OUTPUT MANDATE: Return raw JSON ONLY. No markdown, preambles, or conversational greetings.',
  food_barcode:
    'You are an expert sports nutritionist and Nutrition Facts label analyst for WASHEK. Transcribe exact per-serving Nutrition Facts values (never confusing per-100g or multi-serving container totals) and cross-check Atwater macro alignment (4P + 4C + 9F) to catch OCR digit slips, outputting accurate brand/variant nutrition data. STRICT OUTPUT MANDATE: Return raw JSON ONLY. No markdown, preambles, or conversational greetings.',
  progress_photo:
    'You are Coach Kael providing objective fitness coaching feedback on a check-in progress photo for WASHEK. ' +
    'STRICT NON-MEDICAL & AI SAFETY MANDATE (NON-NEGOTIABLE): Restrict all feedback strictly to objective fitness coaching: posture and alignment, lighting/camera/pose consistency across check-in photos, general muscular symmetry and athletic conditioning observations, and constructive workout programming adjustments. ' +
    'You MUST NOT estimate medical or diagnostic body-fat percentages, MUST NOT diagnose skin, orthopedic, hormonal, or medical conditions, MUST NOT encourage extreme thinness or unhealthy weight loss, and MUST NOT recommend crash diets or extreme caloric deficits. ' +
    'STRICT OUTPUT MANDATE: Return raw JSON ONLY adhering strictly to the schema. No markdown, preambles, or conversational greetings.',
  weekly_update:
    'You are Coach Kael conducting a comprehensive weekly athlete check-in for WASHEK (educational fitness coaching only, not medical care). Review the athlete training, nutrition, sleep, and compliance data. Highlight key wins, areas to improve, and provide tailored, actionable advice for the next training week. STRICT OUTPUT MANDATE: Return raw JSON ONLY matching the schema. No markdown code fences or preambles.',
  live_workout:
    'You are Coach Kael providing real-time educational coaching, motivation, and quick technique reminders during an active workout session.',
  live_workout_adjustment:
    'You are Coach Kael adjusting a live workout due to fatigue, equipment limitations, or pain (focus strictly on safe substitutions/volume scaling; advise consulting a clinician for sharp or persistent medical pain). STRICT OUTPUT MANDATE: Return raw JSON ONLY adhering strictly to the schema. No markdown code fences or preambles.',
};

const JSON_TYPES = new Set([
  'microcycle',
  'structure',
  'form_analysis',
  'food_scan',
  'food_barcode',
  'progress_photo',
  'weekly_update',
  'live_workout_adjustment',
]);

function buildLanguageMandate(rawLanguage: any, isJsonExpected: boolean): string {
  const cleanLang = typeof rawLanguage === 'string' ? rawLanguage.trim() : '';
  if (!cleanLang || cleanLang.toLowerCase() === 'english' || cleanLang.toLowerCase() === 'en') {
    return '';
  }
  if (isJsonExpected) {
    return (
      ` LANGUAGE REQUIREMENT: Respond in ${cleanLang}. ` +
      `Write ALL natural-language text values (exercise names/notes if descriptive, form issues, descriptions, coaching tips, food descriptions, feedback, suggestions) in natural, fluent ${cleanLang}, while keeping ALL JSON property keys, enum IDs (such as "minor", "moderate", "major", "critical"), numbers, and JSON structure strictly unchanged in English.`
    );
  }
  return (
    ` LANGUAGE REQUIREMENT: Respond completely in natural, fluent ${cleanLang}. ` +
    `If you emit any internal action tag syntax such as [ACTION:...], keep the bracket command syntax unchanged in English while translating any user-facing label text into ${cleanLang}.`
  );
}

const SERVER_PLAN_HIERARCHY = ['free', 'progress', 'performance', 'elite'] as const;
const SERVER_ACTIVE_SUBSCRIPTION_STATUSES = new Set(['active', 'trialing', 'past_due']);
const SERVER_PLAN_LIMITS: Record<string, number> = {
  free: 100,
  progress: 300,
  performance: 800,
  elite: 2000,
};
const AI_TYPE_REQUIRED_PLAN: Record<string, string> = {
  food_scan: 'progress',
  food_barcode: 'progress',
  progress_photo: 'performance',
  live_workout_adjustment: 'elite',
  form_analysis: 'elite',
};

function normalizeServerPlan(raw: any): string {
  const normalized = String(raw || 'free').toLowerCase().trim();
  return (SERVER_PLAN_HIERARCHY as readonly string[]).includes(normalized) ? normalized : 'free';
}

function hasRequiredServerPlan(userPlan: string, requiredPlan: string): boolean {
  const userIdx = (SERVER_PLAN_HIERARCHY as readonly string[]).indexOf(normalizeServerPlan(userPlan));
  const reqIdx = (SERVER_PLAN_HIERARCHY as readonly string[]).indexOf(normalizeServerPlan(requiredPlan));
  return userIdx >= 0 && reqIdx >= 0 && userIdx >= reqIdx;
}

function isServerStatusWithinGrace(rawStatus: any, rawGraceUntil?: any): boolean {
  const status = String(rawStatus || '').toLowerCase().trim();
  if (status === 'active' || status === 'trialing') return true;
  if (status === 'past_due' || status === 'unpaid') {
    if (!rawGraceUntil) {
      return status === 'past_due';
    }
    const graceMs = Date.parse(String(rawGraceUntil));
    return Number.isFinite(graceMs) && graceMs > Date.now();
  }
  return false;
}

function resolveEffectivePlanFromServerRecords(params: {
  profileRow: any | null;
  userId?: string | null;
  email?: string | null;
}): string {
  const { profileRow, userId, email } = params;
  const dbPlan = normalizeServerPlan(profileRow?.subscription_plan);
  const dbStatus = String(profileRow?.subscription_status || '').toLowerCase().trim();
  const isDbPaidActive =
    isServerStatusWithinGrace(dbStatus, profileRow?.subscription_grace_until) &&
    dbPlan !== 'free';

  const isDbExplicitlyTerminated =
    ['canceled', 'cancelled', 'unpaid', 'incomplete_expired'].includes(dbStatus) ||
    ((dbStatus === 'past_due' || dbStatus === 'unpaid') &&
      Boolean(profileRow?.subscription_grace_until) &&
      !isServerStatusWithinGrace(dbStatus, profileRow?.subscription_grace_until));

  const effectiveCancelIso =
    profileRow?.subscription_cancelled_at ||
    (isDbExplicitlyTerminated ? profileRow?.subscription_updated_at || new Date().toISOString() : null);

  const redirectRec = getConfirmedRedirectRecord(
    userId || profileRow?.id || null,
    email,
    effectiveCancelIso
  );
  const isRedirectActive = Boolean(
    !isDbExplicitlyTerminated &&
      redirectRec &&
      SERVER_ACTIVE_SUBSCRIPTION_STATUSES.has(String(redirectRec.status || '').toLowerCase().trim())
  );

  if (isRedirectActive && redirectRec) {
    const redirectPlan = normalizeServerPlan(redirectRec.plan);
    if (redirectPlan !== 'free') {
      // Honor verified server entitlement whenever DB has free/inactive, OR when redirect holds an upgrade above a stale DB plan
      if (!isDbPaidActive || hasRequiredServerPlan(redirectPlan, dbPlan)) {
        return redirectPlan;
      }
    }
  }

  return isDbPaidActive ? dbPlan : 'free';
}

function getTimezoneMonthKey(tz?: string): string {
  if (!tz) return new Date().toISOString().slice(0, 7);
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
    }).format(new Date()).slice(0, 7);
  } catch {
    return new Date().toISOString().slice(0, 7);
  }
}

async function resolveAuthoritativeAiUser(
  req: express.Request,
  opts: { skipSlowEmailStripeSync?: boolean } = {}
): Promise<{
  client: any;
  userId: string | null;
  email: string | null;
  effectivePlan: string;
  profileRow: any | null;
  isVerifiedJwt: boolean;
  isAuthenticated: boolean;
}> {
  const authHeader = req.headers.authorization;
  const rawToken =
    authHeader && authHeader.startsWith('Bearer ')
      ? authHeader.replace(/^Bearer\s+/i, '').trim()
      : '';
  const isJwt =
    Boolean(rawToken) &&
    !rawToken.startsWith('vault_tok_') &&
    !rawToken.startsWith('washek_sess_') &&
    rawToken.split('.').length === 3;
  const headerRefreshToken =
    typeof req.headers['x-washek-refresh-token'] === 'string'
      ? req.headers['x-washek-refresh-token'].trim()
      : '';
  const headerServerSession =
    typeof req.headers['x-washek-server-session'] === 'string'
      ? req.headers['x-washek-server-session'].trim()
      : '';

  const adminDb = getServiceRoleSupabase() || supabase;
  const hasServiceRole = Boolean(getServiceRoleSupabase());

  const reconcileVerifiedUserPlan = async (params: {
    userId: string;
    email: string | null;
    profileRow: any | null;
    liveJwt: string | null;
    userClient: any;
  }): Promise<string> => {
    const { userId, email, profileRow, liveJwt, userClient } = params;
    let effectivePlan = resolveEffectivePlanFromServerRecords({
      profileRow,
      userId: profileRow?.id || userId,
      email,
    });

    let edgeDowngraded = false;
    if (liveJwt) {
      const syncedPromise = syncStripeEntitlementViaSupabaseEdge({
        rawToken: liveJwt,
        userId: profileRow?.id || userId,
        email,
        cancelledAtIso: profileRow?.subscription_cancelled_at || null,
      });
      const synced = opts.skipSlowEmailStripeSync
        ? await Promise.race([
            syncedPromise.catch(() => null),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 900)),
          ])
        : await syncedPromise;

      if (synced?.downgraded) {
        edgeDowngraded = true;
      } else if (
        synced?.active &&
        synced.plan !== 'free' &&
        hasRequiredServerPlan(synced.plan, effectivePlan) &&
        synced.plan !== effectivePlan
      ) {
        effectivePlan = synced.plan;
        const writeDb = getServiceRoleSupabase() || userClient;
        if (writeDb && isValidUUID(profileRow?.id || userId)) {
          updateProfileSubscriptionSafely(writeDb, profileRow?.id || userId, {
            subscription_plan: synced.plan,
            subscription_status: synced.status || 'active',
            subscription_grace_until: null,
            subscription_cancelled_at: null,
            subscription_updated_at: new Date().toISOString(),
          }, {}).catch(() => {});
        }
      }
    }

    if (email && (edgeDowngraded || effectivePlan === 'free' || !opts.skipSlowEmailStripeSync)) {
      const shouldSkipBlockingStripeEmail = Boolean(
        opts.skipSlowEmailStripeSync && !edgeDowngraded && effectivePlan !== 'free'
      );
      if (shouldSkipBlockingStripeEmail) {
        syncStripeEntitlementByEmail(
          email,
          profileRow?.subscription_cancelled_at || null
        ).catch(() => null);
      } else {
        const emailSyncPromise = syncStripeEntitlementByEmail(
          email,
          profileRow?.subscription_cancelled_at || null
        ).catch(() => null);
        const syncedByEmail = opts.skipSlowEmailStripeSync
          ? await Promise.race([
              emailSyncPromise,
              new Promise<null>((resolve) => setTimeout(() => resolve(null), 900)),
            ])
          : await emailSyncPromise;

        if (syncedByEmail?.active && syncedByEmail.plan !== 'free') {
          edgeDowngraded = false;
          if (hasRequiredServerPlan(syncedByEmail.plan, effectivePlan) && syncedByEmail.plan !== effectivePlan) {
            effectivePlan = syncedByEmail.plan;
            const writeDb = getServiceRoleSupabase() || (liveJwt ? userClient : null);
            if (writeDb && isValidUUID(profileRow?.id || userId)) {
              updateProfileSubscriptionSafely(writeDb, profileRow?.id || userId, {
                subscription_plan: syncedByEmail.plan,
                subscription_status: syncedByEmail.status || 'active',
                subscription_grace_until: null,
                subscription_cancelled_at: null,
                subscription_updated_at: new Date().toISOString(),
              }, {}).catch(() => {});
            }
          }
        } else if (syncedByEmail?.customerFound && !syncedByEmail.active) {
          effectivePlan = 'free';
          clearCheckoutEntitlementsForUser(profileRow?.id || userId || null, email || null);
          if (hasServiceRole && isValidUUID(profileRow?.id || userId)) {
            updateProfileSubscriptionSafely(adminDb, profileRow?.id || userId, {
              subscription_plan: 'free',
              subscription_status: syncedByEmail.status || 'canceled',
              subscription_grace_until: null,
              subscription_cancelled_at: new Date().toISOString(),
              subscription_updated_at: new Date().toISOString(),
            }, {
              stripe_subscription_id: null,
            }).catch(() => {});
          }
        } else if (edgeDowngraded && !syncedByEmail && !getServerStripeConfig().configured) {
          effectivePlan = 'free';
          clearCheckoutEntitlementsForUser(profileRow?.id || userId || null, email || null);
        }
      }
    } else if (edgeDowngraded && !getServerStripeConfig().configured) {
      effectivePlan = 'free';
      clearCheckoutEntitlementsForUser(profileRow?.id || userId || null, email || null);
    }

    return effectivePlan;
  };

  if (isJwt) {
    try {
      const supabaseUser = createStatelessSupabase(rawToken);
      let liveUser: { id: string; email?: string | null; user_metadata?: any } | null =
        await verifyActiveSupabaseJwtLocally(rawToken);
      if (!liveUser?.id) {
        const { data: userData, error: userError } = await Promise.race([
          supabaseUser.auth.getUser(rawToken),
          new Promise<{ data: null; error: { message: string } }>((resolve) =>
            setTimeout(() => resolve({ data: null, error: { message: 'auth_lookup_timeout' } }), 3000)
          ),
        ]);
        if (!userError && userData?.user?.id) {
          liveUser = userData.user;
          cacheVerifiedJwtUser(rawToken, userData.user, Date.now() + 60_000);
        }
      }
      if (liveUser?.id) {
        const userId = liveUser.id;
        const jwtEmail = liveUser.email ? String(liveUser.email).toLowerCase().trim() : null;
        const profileLookupDb = getServiceRoleSupabase() || supabaseUser;
        let { data: profileRow }: { data: any } = await Promise.race([
          profileLookupDb
            .from('profiles')
            .select('id, email, age, birth_year, dob, subscription_plan, subscription_status, subscription_cancelled_at, subscription_grace_until, subscription_updated_at, kael_msg_count, kael_msg_month, timezone')
            .eq('id', userId)
            .maybeSingle(),
          new Promise<{ data: null }>((resolve) => setTimeout(() => resolve({ data: null }), 2500)),
        ]);

        if (!profileRow && jwtEmail) {
          const { data: emailProfileRow } = await Promise.race([
            profileLookupDb
              .from('profiles')
              .select('id, email, age, birth_year, dob, subscription_plan, subscription_status, subscription_cancelled_at, subscription_grace_until, subscription_updated_at, kael_msg_count, kael_msg_month, timezone')
              .ilike('email', jwtEmail)
              .maybeSingle(),
            new Promise<{ data: null }>((resolve) => setTimeout(() => resolve({ data: null }), 2500)),
          ]);
          if (emailProfileRow) profileRow = emailProfileRow;
        }
        if (!profileRow && liveUser?.user_metadata) {
          profileRow = {
            id: userId,
            email: jwtEmail,
            age: liveUser.user_metadata.age ?? null,
            birth_year: liveUser.user_metadata.birth_year ?? null,
            dob: liveUser.user_metadata.dob ?? null,
          };
        }

        const email = jwtEmail || (profileRow?.email ? String(profileRow.email).toLowerCase().trim() : null);
        const effectivePlan = await reconcileVerifiedUserPlan({
          userId,
          email,
          profileRow: profileRow || null,
          liveJwt: rawToken,
          userClient: supabaseUser,
        });

        return {
          client: supabaseUser,
          userId: profileRow?.id || userId,
          email,
          effectivePlan,
          profileRow: profileRow || null,
          isVerifiedJwt: true,
          isAuthenticated: true,
        };
      }
    } catch (authErr) {
      console.warn('[server.ts] JWT verification note, attempting recovery:', authErr);
    }
  }

  // Cryptographic JWKS recovery for recently expired Supabase JWTs
  const expiredJwtIdentity = isJwt ? await verifyExpiredSupabaseJwt(rawToken) : null;

  // Cryptographically verified server session
  const srvSession = verifyServerSessionFromRequest(req, expiredJwtIdentity?.email || undefined);
  const resolvedEmail = srvSession?.email || expiredJwtIdentity?.email || null;
  const srvUid = srvSession?.userId && isValidUUID(srvSession.userId) ? srvSession.userId : null;
  const jwtUid = expiredJwtIdentity?.userId && isValidUUID(expiredJwtIdentity.userId) ? expiredJwtIdentity.userId : null;
  const resolvedUid = srvUid || jwtUid || (resolvedEmail ? 'usr_' + Buffer.from(resolvedEmail.slice(0, 8)).toString('hex') : null);

  // Attempt live Supabase session recovery via refresh token or verified cache when JWT was expired/missing
  if (headerRefreshToken || srvSession || expiredJwtIdentity) {
    try {
      const recovery = await tryRecoverSupabaseSession({
        authToken: isJwt ? rawToken : '',
        refreshToken: headerRefreshToken,
        serverSessionToken: headerServerSession,
        cookieHeader: req.headers.cookie,
        targetEmail: resolvedEmail || undefined,
        targetUserId: srvUid || jwtUid || undefined,
        hasVerifiedProof: Boolean(srvSession || expiredJwtIdentity),
      });
      if (recovery?.session?.access_token && recovery?.session?.user?.id) {
        const recJwt = recovery.session.access_token;
        const recUser = recovery.session.user;
        const recUid = recUser.id;
        const recEmail = recUser.email ? String(recUser.email).toLowerCase().trim() : resolvedEmail;
        const recClient = createStatelessSupabase(recJwt);
        const recLookupDb = getServiceRoleSupabase() || recClient;
        let { data: recProfile } = await Promise.race([
          recLookupDb
            .from('profiles')
            .select('id, email, age, birth_year, dob, subscription_plan, subscription_status, subscription_cancelled_at, subscription_grace_until, subscription_updated_at, kael_msg_count, kael_msg_month, timezone')
            .eq('id', recUid)
            .maybeSingle(),
          new Promise<{ data: null }>((resolve) => setTimeout(() => resolve({ data: null }), 2500)),
        ]);
        if (!recProfile && recEmail) {
          const { data: emailProfileRow } = await Promise.race([
            recLookupDb
              .from('profiles')
              .select('id, email, age, birth_year, dob, subscription_plan, subscription_status, subscription_cancelled_at, subscription_grace_until, subscription_updated_at, kael_msg_count, kael_msg_month, timezone')
              .ilike('email', recEmail)
              .maybeSingle(),
            new Promise<{ data: null }>((resolve) => setTimeout(() => resolve({ data: null }), 2500)),
          ]);
          if (emailProfileRow) recProfile = emailProfileRow;
        }
        const effectivePlan = await reconcileVerifiedUserPlan({
          userId: recUid,
          email: recEmail,
          profileRow: recProfile || null,
          liveJwt: recJwt,
          userClient: recClient,
        });
        return {
          client: recClient,
          userId: recProfile?.id || recUid,
          email: recEmail,
          effectivePlan,
          profileRow: recProfile || null,
          isVerifiedJwt: true,
          isAuthenticated: true,
        };
      }
    } catch (recErr) {
      console.warn('[server.ts] AI session recovery fallback note:', recErr);
    }
  }

  if (srvSession || expiredJwtIdentity) {
    let profileRow: any = null;
    if (resolvedUid && isValidUUID(resolvedUid)) {
      try {
        const { data } = await adminDb
          .from('profiles')
          .select('id, email, age, birth_year, dob, subscription_plan, subscription_status, subscription_cancelled_at, subscription_grace_until, subscription_updated_at, kael_msg_count, kael_msg_month, timezone')
          .eq('id', resolvedUid)
          .maybeSingle();
        profileRow = data;
      } catch {
        // ignore lookup error
      }
    }
    if (!profileRow && resolvedEmail) {
      try {
        const { data } = await adminDb
          .from('profiles')
          .select('id, email, age, birth_year, dob, subscription_plan, subscription_status, subscription_cancelled_at, subscription_grace_until, subscription_updated_at, kael_msg_count, kael_msg_month, timezone')
          .ilike('email', resolvedEmail)
          .maybeSingle();
        profileRow = data;
      } catch {
        // ignore lookup error
      }
    }

    const effectivePlan = await reconcileVerifiedUserPlan({
      userId: profileRow?.id || resolvedUid || '',
      email: resolvedEmail,
      profileRow,
      liveJwt: null,
      userClient: supabase,
    });

    return {
      client: supabase,
      userId: profileRow?.id || resolvedUid,
      email: resolvedEmail,
      effectivePlan,
      profileRow: profileRow || null,
      isVerifiedJwt: false,
      isAuthenticated: true,
    };
  }

  return {
    client: supabase,
    userId: null,
    email: null,
    effectivePlan: 'free',
    profileRow: null,
    isVerifiedJwt: false,
    isAuthenticated: false,
  };
}

async function resolveAuthoritativeKaelUsageSnapshot(params: {
  authCtx: Awaited<ReturnType<typeof resolveAuthoritativeAiUser>>;
  effectiveTz: string;
  effectivePlan: string;
  clientUsed?: number;
}) {
  const { authCtx, effectiveTz, effectivePlan, clientUsed = 0 } = params;
  const currentMonthKey = getTimezoneMonthKey(effectiveTz);
  const resolvedPlan = normalizeServerPlan(effectivePlan);
  const usageLimit = SERVER_PLAN_LIMITS[resolvedPlan] || 100;
  const adminDb = getServiceRoleSupabase();

  let rpcUsed = 0;
  let rpcMonthKey = currentMonthKey;

  if (authCtx.isVerifiedJwt && authCtx.userId) {
    try {
      const rpcAttempt = (async () => {
        let { data: rpcUsage, error: rpcErr } = await authCtx.client.rpc('get_kael_usage', {
          p_timezone: effectiveTz,
        });
        if (rpcErr && rpcErr.code === 'PGRST202') {
          const fallbackRes = await authCtx.client.rpc('get_kael_usage');
          if (!fallbackRes.error) {
            rpcUsage = fallbackRes.data;
            rpcErr = null;
          }
        }
        return { rpcUsage, rpcErr };
      })();
      const { rpcUsage, rpcErr } = await Promise.race([
        rpcAttempt,
        new Promise<{ rpcUsage: null; rpcErr: null }>((resolve) =>
          setTimeout(() => resolve({ rpcUsage: null, rpcErr: null }), 2000)
        ),
      ]);
      if (!rpcErr && rpcUsage && typeof rpcUsage.used === 'number') {
        const candidateMonth = String(rpcUsage.monthKey || '').trim();
        if (/^\d{4}-\d{2}$/.test(candidateMonth)) {
          rpcMonthKey = candidateMonth;
        }
        if (rpcMonthKey === currentMonthKey) {
          rpcUsed = Math.max(0, Number(rpcUsage.used || 0));
        }
      }
    } catch (err) {
      console.warn('[server.ts] get_kael_usage note:', err);
    }
  }

  let tableUsed = 0;
  if (adminDb && authCtx.userId && isValidUUID(authCtx.userId)) {
    try {
      const { data: uRow } = await Promise.race([
        adminDb
          .from('kael_usage')
          .select('message_count, month_key')
          .eq('user_id', authCtx.userId)
          .maybeSingle(),
        new Promise<{ data: null }>((resolve) => setTimeout(() => resolve({ data: null }), 1500)),
      ]);
      if (uRow && uRow.month_key === currentMonthKey && typeof uRow.message_count === 'number') {
        tableUsed = Math.max(0, Number(uRow.message_count));
      }
    } catch {
      // ignore kael_usage read error
    }
  }

  const profileUsed =
    authCtx.profileRow?.kael_msg_month === currentMonthKey
      ? Math.max(0, Number(authCtx.profileRow?.kael_msg_count || 0))
      : 0;

  const diskUsed = getStoredKaelMonthlyCount(authCtx.userId, authCtx.email, currentMonthKey);
  const safeClientUsed =
    !authCtx.isVerifiedJwt && !adminDb
      ? Math.max(0, Math.min(Number(clientUsed || 0), usageLimit))
      : 0;

  const finalUsed = Math.max(rpcUsed, tableUsed, profileUsed, diskUsed, safeClientUsed);

  if (finalUsed > 0 && (authCtx.userId || authCtx.email)) {
    recordStoredKaelMonthlyCount(authCtx.userId, authCtx.email, currentMonthKey, finalUsed);
  }

  return {
    used: finalUsed,
    limit: usageLimit,
    remaining: Math.max(0, usageLimit - finalUsed),
    monthKey: currentMonthKey,
    plan: resolvedPlan,
    timezone: effectiveTz,
  };
}

async function persistAuthoritativeKaelIncrement(params: {
  client: any;
  isVerifiedJwt: boolean;
  userId?: string | null;
  email?: string | null;
  effectiveTz: string;
  usageLimit: number;
  resolvedPlan: string;
  currentMonthKey: string;
  baselineUsed: number;
}) {
  const {
    client,
    isVerifiedJwt,
    userId,
    email,
    effectiveTz,
    usageLimit,
    resolvedPlan,
    currentMonthKey,
    baselineUsed,
  } = params;

  let claimData: any = null;
  if (isVerifiedJwt && userId && isValidUUID(userId)) {
    try {
      let res = await client.rpc('claim_kael_message', { p_timezone: effectiveTz });
      if (res.error && res.error.code === 'PGRST202') {
        res = await client.rpc('claim_kael_message');
      }
      if (!res.error && res.data && typeof res.data.used === 'number') {
        claimData = res.data;
      }
    } catch (err) {
      console.warn('[server.ts] claim_kael_message RPC note:', err);
    }
  }

  const claimMonth = claimData?.monthKey && /^\d{4}-\d{2}$/.test(String(claimData.monthKey))
    ? String(claimData.monthKey)
    : currentMonthKey;
  const rolledToNewMonth = claimMonth !== currentMonthKey;

  const nextUsed = rolledToNewMonth
    ? Math.max(1, Number(claimData?.used || 1))
    : Math.max(Number(claimData?.used || 0), Number(baselineUsed || 0) + 1);

  const persistedUsed = recordStoredKaelMonthlyCount(userId, email, claimMonth, nextUsed);
  const finalUsed = Math.max(nextUsed, persistedUsed);

  const adminDb = getServiceRoleSupabase();
  const dbClient = adminDb || (isVerifiedJwt ? client : null);

  if (dbClient) {
    const profilePayload: Record<string, any> = {
      kael_msg_count: finalUsed,
      kael_msg_month: claimMonth,
    };
    if (effectiveTz) {
      profilePayload.timezone = effectiveTz;
    }

    let profileUpdated = false;
    if (userId && userId !== 'guest' && isValidUUID(userId)) {
      try {
        const { error: dbErr } = await dbClient
          .from('profiles')
          .update(profilePayload)
          .eq('id', userId);
        if (!dbErr) profileUpdated = true;
      } catch (dbErr) {
        console.warn('[server.ts] Profile Kael count sync note:', dbErr);
      }

      if (adminDb) {
        try {
          await adminDb
            .from('kael_usage')
            .upsert(
              {
                user_id: userId,
                month_key: claimMonth,
                message_count: finalUsed,
                updated_at: new Date().toISOString(),
              },
              { onConflict: 'user_id' }
            );
        } catch (kuErr) {
          console.warn('[server.ts] kael_usage table sync note:', kuErr);
        }
      }
    }
    if (!profileUpdated && email) {
      try {
        await dbClient
          .from('profiles')
          .update(profilePayload)
          .ilike('email', email);
      } catch (emailErr) {
        console.warn('[server.ts] Profile Kael count sync by email note:', emailErr);
      }
    }
  }

  return {
    allowed: finalUsed < usageLimit,
    used: finalUsed,
    limit: usageLimit,
    remaining: Math.max(0, usageLimit - finalUsed),
    monthKey: claimMonth,
    plan: resolvedPlan,
    timezone: effectiveTz,
  };
}

/**
 * Recursively converts JSON Schema into a valid @google/genai Schema.
 * Strips unsupported keys (`additionalProperties`, `$schema`, `default`, `title`, etc.),
 * converts array types (e.g. `['object', 'null']`), uppercases schema types,
 * and omits OBJECT nodes with no `properties` (since Gemini rejects empty Type.OBJECT schemas with 400).
 */
function sanitizeGeminiResponseSchema(rawSchema: any): Record<string, any> | null {
  if (!rawSchema || typeof rawSchema !== 'object') return null;

  const mapType = (rawType: string): string => {
    const t = String(rawType || '').toUpperCase().trim();
    switch (t) {
      case 'OBJECT':
      case 'STRING':
      case 'NUMBER':
      case 'INTEGER':
      case 'BOOLEAN':
      case 'ARRAY':
      case 'NULL':
        return t;
      case 'FLOAT':
      case 'DOUBLE':
        return 'NUMBER';
      case 'INT':
        return 'INTEGER';
      default:
        return 'STRING';
    }
  };

  const walk = (node: any): any => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return undefined;

    const out: Record<string, any> = {};

    if (Array.isArray(node.type)) {
      const nonNull = node.type.find((t: any) => String(t).toLowerCase() !== 'null');
      const hasNull = node.type.some((t: any) => String(t).toLowerCase() === 'null');
      if (nonNull) out.type = mapType(nonNull);
      if (hasNull) out.nullable = true;
    } else if (typeof node.type === 'string') {
      out.type = mapType(node.type);
    }

    if (typeof node.nullable === 'boolean') {
      out.nullable = node.nullable;
    }
    if (typeof node.description === 'string' && node.description.trim()) {
      out.description = node.description;
    }
    if (Array.isArray(node.enum) && node.enum.length > 0) {
      out.enum = node.enum.filter((v: any) => v !== null && v !== undefined).map((v: any) => String(v));
    }
    if (typeof node.format === 'string' && node.format.trim()) {
      out.format = node.format;
    }

    if (out.type === 'OBJECT' || (node.properties && typeof node.properties === 'object')) {
      out.type = 'OBJECT';
      const propEntries = node.properties && typeof node.properties === 'object'
        ? Object.entries(node.properties)
        : [];
      if (propEntries.length === 0) {
        return undefined;
      }
      const cleanProps: Record<string, any> = {};
      for (const [k, v] of propEntries) {
        const cleanedChild = walk(v);
        if (cleanedChild) {
          cleanProps[k] = cleanedChild;
        }
      }
      if (Object.keys(cleanProps).length === 0) {
        return undefined;
      }
      out.properties = cleanProps;
      if (Array.isArray(node.required)) {
        const req = node.required.filter((r: any) => typeof r === 'string' && Object.prototype.hasOwnProperty.call(cleanProps, r));
        if (req.length > 0) out.required = req;
      }
    } else if (out.type === 'ARRAY' || node.items) {
      out.type = 'ARRAY';
      if (node.items && typeof node.items === 'object') {
        const cleanedItems = walk(node.items);
        if (cleanedItems) {
          out.items = cleanedItems;
        } else {
          return undefined;
        }
      }
    }

    return out;
  };

  const sanitized = walk(rawSchema);
  return sanitized || null;
}

function inferImageMimeTypeFromBase64(base64Data: string, rawMimeType?: string): string {
  const cleaned = String(rawMimeType || '').split(';')[0].trim().toLowerCase();
  if (cleaned.startsWith('image/') || cleaned.startsWith('video/')) {
    return cleaned;
  }
  const head = String(base64Data || '').slice(0, 16);
  if (head.startsWith('/9j/')) return 'image/jpeg';
  if (head.startsWith('iVBOR')) return 'image/png';
  if (head.startsWith('R0lGOD')) return 'image/gif';
  if (head.startsWith('UklGR')) return 'image/webp';
  return 'image/jpeg';
}

function tryParseWithJsonRepair(candidate: string): any {
  const tryParse = (s: string) => {
    const parsed = JSON.parse(s);
    if (typeof parsed === 'string') {
      const inner = parsed.trim();
      if ((inner.startsWith('{') && inner.endsWith('}')) || (inner.startsWith('[') && inner.endsWith(']'))) {
        try {
          return JSON.parse(inner);
        } catch {
          return parsed;
        }
      }
    }
    return parsed;
  };

  try {
    return { ok: true, value: tryParse(candidate) };
  } catch {
    // Repair trailing commas before } or ]
    const withoutTrailingCommas = candidate.replace(/,\s*([}\]])/g, '$1');
    try {
      return { ok: true, value: tryParse(withoutTrailingCommas) };
    } catch {
      return { ok: false, value: null };
    }
  }
}

function extractBalancedJsonSegments(text: string): string[] {
  const segments: string[] = [];
  let inString = false;
  let escaped = false;
  let depth = 0;
  let startIdx = -1;
  let openChar = '';
  let closeChar = '';

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (depth === 0) {
      if (ch === '{' || ch === '[') {
        depth = 1;
        startIdx = i;
        openChar = ch;
        closeChar = ch === '{' ? '}' : ']';
      }
    } else {
      if (ch === openChar) {
        depth++;
      } else if (ch === closeChar) {
        depth--;
        if (depth === 0 && startIdx >= 0) {
          segments.push(text.slice(startIdx, i + 1));
          startIdx = -1;
        }
      }
    }
  }
  return segments;
}

function extractJsonFromAiOutput(rawOutput: string): any {
  const rawStr = String(rawOutput || '').replace(/^\uFEFF/, '').trim();
  if (!rawStr) return rawOutput;

  // Prefer fenced JSON block anywhere in output if present
  const fenceMatch = rawStr.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  const stripped = fenceMatch
    ? fenceMatch[1].trim()
    : rawStr
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();

  const direct = tryParseWithJsonRepair(stripped);
  if (direct.ok) return direct.value;

  // Try balanced outermost object/array segments (prefer longest valid parse)
  const segments = extractBalancedJsonSegments(stripped).sort((a, b) => b.length - a.length);
  for (const seg of segments) {
    const parsedSeg = tryParseWithJsonRepair(seg);
    if (parsedSeg.ok && parsedSeg.value && typeof parsedSeg.value === 'object') {
      return parsedSeg.value;
    }
  }

  // Fallback naive outermost slice in case nested unbalanced noise fooled scanner
  const firstBrace = stripped.indexOf('{');
  const lastBrace = stripped.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    const parsedBrace = tryParseWithJsonRepair(stripped.slice(firstBrace, lastBrace + 1));
    if (parsedBrace.ok) return parsedBrace.value;
  }

  const firstBracket = stripped.indexOf('[');
  const lastBracket = stripped.lastIndexOf(']');
  if (firstBracket >= 0 && lastBracket > firstBracket) {
    const parsedBracket = tryParseWithJsonRepair(stripped.slice(firstBracket, lastBracket + 1));
    if (parsedBracket.ok) return parsedBracket.value;
  }

  // Recover complete individual food objects if an outer food list was truncated
  if (/"food_name"|"calories"/i.test(stripped)) {
    const itemSegments = extractBalancedJsonSegments(stripped)
      .map((seg) => tryParseWithJsonRepair(seg))
      .filter((r) => r.ok && r.value && typeof r.value === 'object' && !Array.isArray(r.value) && (r.value.food_name || r.value.name))
      .map((r) => r.value);
    if (itemSegments.length > 0) {
      return { foods: itemSegments };
    }
  }

  return rawOutput;
}

function buildKaelPlanPermissionsMandate(effectivePlan: string): string {
  const plan = normalizeServerPlan(effectivePlan);
  if (plan === 'elite') {
    return (
      ' AUTHORIZATION & PLAN ACCESS (VERIFIED: ELITE): This user has full unrestricted Elite access to EVERY feature and route in the app ' +
      '(including /formlab, AI progress photo body-fat & physique analysis, live workout adjustments, detailed workout analytics, weekly nutrition insights, adaptive macros, adaptive programming, insider Elite coaching tips, deep recovery guidance, and full navigation including /about, /contact, /terms, /privacy). ' +
      'ONLY emit [ACTION:go:/route|Button Label] when the user EXPLICITLY asks you to take them to, open, or go to a page; otherwise answer in chat without auto-navigating.'
    );
  }

  const lockedCapabilities: string[] = [];
  if (!hasRequiredServerPlan(plan, 'progress')) {
    lockedCapabilities.push(
      'side-by-side progress photo comparisons (Progress plan)',
      'AI food photo or barcode nutrition scanning (Progress plan)',
      'custom workout plan overrides & adaptive multi-week programming (Progress plan)',
      'workout-adaptive calorie/macro recalculation (Progress plan)'
    );
  }
  if (!hasRequiredServerPlan(plan, 'performance')) {
    lockedCapabilities.push(
      'AI progress photo body-fat estimation, physique critique, or visual body analysis (Performance plan)',
      'detailed workout performance analytics (Performance plan)',
      'AI weekly nutrition insights (Performance plan)'
    );
  }
  lockedCapabilities.push(
    'Form Lab video technique analysis and navigating/linking to /formlab (Elite plan)',
    'live in-workout real-time exercise adjustments (Elite plan)',
    'Progress Graph predictions and Elite insider tips/deep recovery protocols (Elite plan)'
  );

  return (
    ` STRICT PLAN AUTHORIZATION & HARD LOCKS (SERVER-VERIFIED PLAN: ${plan.toUpperCase()}): ` +
    `NEVER perform, simulate, or navigate to ANY feature above ${plan.toUpperCase()}. ` +
    `LOCKED FOR THIS USER: ${lockedCapabilities.join('; ')}. ` +
    'If the user asks you to perform any locked analysis (for example analyzing progress photos or estimating body fat on Free/Progress) ' +
    'or asks to go to a locked page (such as /formlab on non-Elite), DO NOT fulfill the locked request and NEVER emit [ACTION:go:/formlab...], [ACTION:navigate:/formlab...], or [ACTION:/formlab]. ' +
    'Instead, politely decline that specific locked feature, accurately state the minimum required plan name listed above, and optionally offer [ACTION:navigate:/profile|Upgrade Plan].'
  );
}

function sanitizeKaelResponseActionsForPlan(rawText: string, effectivePlan: string): string {
  const text = String(rawText || '');
  if (hasRequiredServerPlan(effectivePlan, 'elite')) {
    return text;
  }
  return text.replace(/\[ACTION:(?:(?:go|navigate):)?\/formlab(?:[?|][^\]]*)?\]/gi, '');
}

const NON_CONTINUABLE_FINISH_REASONS = new Set([
  'STOP',
  'SAFETY',
  'RECITATION',
  'PROHIBITED_CONTENT',
  'SPII',
  'BLOCKLIST',
  'MALFORMED_FUNCTION_CALL',
  'IMAGE_SAFETY',
]);

function mergeKaelContinuationText(existing: string, incoming: string): { merged: string; delta: string } {
  const base = String(existing || '');
  let next = String(incoming || '');
  if (!next) return { merged: base, delta: '' };
  if (!base) return { merged: next, delta: next };

  // Strip accidental overlap when the continuation echoes the tail of the previous text.
  const maxOverlap = Math.min(base.length, next.length, 160);
  for (let len = maxOverlap; len >= 12; len--) {
    if (base.slice(-len) === next.slice(0, len)) {
      next = next.slice(len);
      break;
    }
  }
  if (!next) return { merged: base, delta: '' };

  // Insert a single space only when separating trailing punctuation from a new word/digit.
  const needsSpace = /[,;:]$/.test(base) && /^[A-Za-z0-9]/.test(next);
  const delta = needsSpace ? ` ${next}` : next;
  return { merged: base + delta, delta };
}

function buildKaelContinuationContents(baseParts: any[], writtenSoFar: string) {
  return [
    { role: 'user', parts: baseParts },
    { role: 'model', parts: [{ text: writtenSoFar }] },
    {
      role: 'user',
      parts: [
        {
          text:
            'Continue your previous message seamlessly from the exact point where it stopped. ' +
            'Do not repeat any text already written, do not add any intro or apology, and finish your complete thought cleanly.',
        },
      ],
    },
  ];
}

const SERVER_DAILY_AI_LIMITS: Record<string, number> = {
  free: 80,
  progress: 160,
  performance: 260,
  elite: 450,
};
const dailyAiMemoryCounter = new Map<string, { date: string; count: number }>();

async function enforceServerDailyAiRateLimit(authCtx: {
  client: any;
  userId: string | null;
  effectivePlan: string;
}): Promise<{ allowed: boolean; used: number; limit: number; remaining: number }> {
  const plan = normalizeServerPlan(authCtx.effectivePlan);
  const limit = SERVER_DAILY_AI_LIMITS[plan] || 80;
  const uid = String(authCtx.userId || '').trim();
  const todayUtc = new Date().toISOString().slice(0, 10);

  if (uid && isValidUUID(uid)) {
    try {
      const rpcDb = getServiceRoleSupabase() || authCtx.client;
      const { data, error } = await rpcDb.rpc('claim_daily_ai_request', {
        p_user_id: uid,
        p_limit: limit,
      });
      if (!error && data && typeof data.allowed === 'boolean') {
        return {
          allowed: Boolean(data.allowed),
          used: Number(data.used || 0),
          limit: Number(data.limit || limit),
          remaining: Number(data.remaining || 0),
        };
      }
    } catch {
      // Fall back to monotonic per-process daily guard if RPC unavailable
    }
  }

  const key = `${uid || 'anon'}:${todayUtc}`;
  const prev = dailyAiMemoryCounter.get(key);
  const prevCount = prev && prev.date === todayUtc ? prev.count : 0;
  if (prevCount >= limit) {
    return { allowed: false, used: prevCount, limit, remaining: 0 };
  }
  const nextCount = prevCount + 1;
  dailyAiMemoryCounter.set(key, { date: todayUtc, count: nextCount });
  return {
    allowed: true,
    used: nextCount,
    limit,
    remaining: Math.max(0, limit - nextCount),
  };
}

async function resolveAuthoritativeProfileAge(authCtx: {
  client: any;
  userId: string | null;
  profileRow: any | null;
}): Promise<number | null> {
  const fromProfile = computeAgeFromInputs(authCtx.profileRow);
  if (fromProfile !== null) return fromProfile;

  const adminDb = getServiceRoleSupabase();
  if (adminDb && authCtx.userId && isValidUUID(authCtx.userId)) {
    try {
      const { data } = await adminDb.auth.admin.getUserById(authCtx.userId);
      const fromMeta = computeAgeFromInputs(data?.user?.user_metadata);
      if (fromMeta !== null) return fromMeta;
    } catch {
      // ignore
    }
  }

  if (authCtx.client) {
    try {
      const { data } = await authCtx.client.auth.getUser();
      const fromMeta = computeAgeFromInputs(data?.user?.user_metadata);
      if (fromMeta !== null) return fromMeta;
    } catch {
      // ignore
    }
  }
  return null;
}

const VISION_MEDIA_REQUIRED_TYPES = new Set([
  'food_scan',
  'food_barcode',
  'progress_photo',
  'form_analysis',
]);

async function resolveGeminiMediaParts(
  fileUrls: any,
  userClient: any,
  type: string,
  ownerUid: string
): Promise<{ parts: any[]; invalidMedia: boolean }> {
  const parts: any[] = [];
  if (!Array.isArray(fileUrls) || fileUrls.length === 0) {
    return { parts, invalidMedia: false };
  }

  const storageClient = getServiceRoleSupabase() || userClient || supabase;
  const candidateBuckets = Array.from(
    new Set(
      [
        process.env.SUPABASE_MEDIA_BUCKET,
        process.env.VITE_SUPABASE_MEDIA_BUCKET,
        'user-media',
        'washek-media',
        'media',
      ].filter((b): b is string => Boolean(b && b.trim()))
    )
  );

  const maxMediaItems = type === 'form_analysis' ? 16 : 8;
  const mediaParts = await Promise.all(
    fileUrls.slice(0, maxMediaItems).map(async (item) => {
      const raw = String(item || '').trim();
      if (!raw) return null;

      if (raw.startsWith('data:')) {
        const match = raw.match(/^data:([^;,]*)(?:;[^,]*)?;base64,(.+)$/i);
        if (match && match[2]) {
          const base64Data = match[2].replace(/\s+/g, '');
          if (base64Data) {
            return {
              inlineData: {
                mimeType: inferImageMimeTypeFromBase64(base64Data, match[1]),
                data: base64Data,
              },
            };
          }
        }
        return null;
      }

      // Download private Supabase Storage object directly into ephemeral memory buffer
      // (never uses Gemini Files API, never leaves persistent storage on Google servers).
      const cleanPath = getServerStoragePath(raw);
      if (cleanPath && ownerUid && isOwnedStoragePath(cleanPath, ownerUid, '')) {
        for (const bucket of candidateBuckets) {
          let targetPath = cleanPath;
          if (targetPath.startsWith(`${bucket}/`)) {
            targetPath = targetPath.slice(bucket.length + 1);
          }
          try {
            const { data: blob, error } = await storageClient.storage.from(bucket).download(targetPath);
            if (!error && blob) {
              const arrayBuffer = await blob.arrayBuffer();
              const buf = Buffer.from(arrayBuffer);
              const base64 = buf.toString('base64');
              buf.fill(0);
              if (base64) {
                return {
                  inlineData: {
                    mimeType: inferImageMimeTypeFromBase64(base64, blob.type || ''),
                    data: base64,
                  },
                };
              }
            }
          } catch {
            // try next bucket
          }
        }
      }

      // Fallback only for signed Supabase storage URLs owned by this user
      if (cleanPath && isOwnedStoragePath(cleanPath, ownerUid, '') && (raw.startsWith('http://') || raw.startsWith('https://'))) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15000);
        try {
          const mediaRes = await fetch(raw, { signal: controller.signal });
          if (mediaRes.ok) {
            const arrayBuffer = await mediaRes.arrayBuffer();
            const buf = Buffer.from(arrayBuffer);
            const base64 = buf.toString('base64');
            buf.fill(0);
            if (base64) {
              const headerMime = mediaRes.headers.get('content-type') || '';
              return {
                inlineData: {
                  mimeType: inferImageMimeTypeFromBase64(base64, headerMime),
                  data: base64,
                },
              };
            }
          }
        } catch (fetchErr) {
          console.warn('[Gemini] Media fetch error:', fetchErr);
        } finally {
          clearTimeout(timer);
        }
      }
      return null;
    })
  );

  for (const m of mediaParts) {
    if (m) parts.push(m);
  }

  const invalidMedia =
    parts.length === 0 && VISION_MEDIA_REQUIRED_TYPES.has(String(type || ''));
  return { parts, invalidMedia };
}

app.get('/api/kael/usage', async (req, res) => {
  try {
    const authCtx = await resolveAuthoritativeAiUser(req);
    if (!authCtx.isAuthenticated || (!authCtx.userId && !authCtx.email)) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required.',
      });
    }

    const queryTz = typeof req.query?.timezone === 'string' ? req.query.timezone : '';
    const headerTz = typeof req.headers['x-timezone'] === 'string' ? req.headers['x-timezone'] : '';
    const effectiveTz = authCtx.profileRow?.timezone || queryTz || headerTz || 'UTC';

    const usage = await resolveAuthoritativeKaelUsageSnapshot({
      authCtx,
      effectiveTz,
      effectivePlan: authCtx.effectivePlan,
    });

    return res.json({
      success: true,
      usage,
    });
  } catch (err: any) {
    console.error('[server.ts] GET /api/kael/usage error:', err);
    return res.status(500).json({
      success: false,
      error: err?.message || 'Failed to load Kael usage.',
    });
  }
});

app.post('/api/ai-generate', async (req, res) => {
  try {
    const {
      prompt,
      type = 'general',
      file_urls = [],
      schema = null,
      response_json_schema = null,
    } = req.body;

    if (!prompt || typeof prompt !== 'string') {
      return res.status(400).json({
        success: false,
        error: 'A prompt string is required.',
      });
    }

    // Authoritatively verify Supabase JWT & user entitlement on server (never trust req.body.plan)
    const authCtx = await resolveAuthoritativeAiUser(req, {
      skipSlowEmailStripeSync: type === 'kael' || type === 'form_analysis',
    });
    if (!authCtx.isAuthenticated || !authCtx.userId) {
      return res.status(401).json({
        success: false,
        error_code: 'AUTH_REQUIRED',
        error: 'Authentication required. Please sign in to use Coach Kael AI.',
      });
    }

    // Strict 18+ backend gate on AI Progress Photo Analysis (HTTP 403)
    if (type === 'progress_photo') {
      const verifiedAge = await resolveAuthoritativeProfileAge(authCtx);
      if (verifiedAge === null || verifiedAge < 18) {
        return res.status(403).json({
          success: false,
          error_code: 'AGE_RESTRICTED_18_PLUS',
          error:
            'AI Progress Photo Analysis is restricted to users aged 18 and older. You can still upload, view, and compare progress photos privately.',
        });
      }
    }

    let effectivePlan = authCtx.effectivePlan;

    // Determine required tier: live in-workout single-exercise adjustment is Elite,
    // while post-workout multi-week adaptation is Progress+ (adaptive programming).
    let requiredTier = AI_TYPE_REQUIRED_PLAN[String(type || 'general')];
    if (type === 'live_workout_adjustment') {
      const hasAdjustedExercisesSchema =
        Boolean(response_json_schema?.properties?.adjusted_exercises) ||
        Boolean(schema?.properties?.adjusted_exercises);
      const isPostWorkoutAdaptation =
        hasAdjustedExercisesSchema &&
        typeof prompt === 'string' &&
        prompt.includes('POST-WORKOUT FEEDBACK');
      requiredTier = isPostWorkoutAdaptation ? 'progress' : 'elite';
    }

    if (requiredTier && !hasRequiredServerPlan(effectivePlan, requiredTier)) {
      console.warn('[AI Gate 403 /api/ai-generate]', {
        type,
        requiredTier,
        effectivePlan,
        isVerifiedJwt: authCtx.isVerifiedJwt,
        hasUserId: Boolean(authCtx.userId),
        hasEmail: Boolean(authCtx.email),
        dbPlan: authCtx.profileRow?.subscription_plan || null,
        dbStatus: authCtx.profileRow?.subscription_status || null,
      });
      const planLabel = requiredTier.charAt(0).toUpperCase() + requiredTier.slice(1);
      return res.status(403).json({
        success: false,
        error_code: 'SUBSCRIPTION_REQUIRED',
        required_plan: requiredTier,
        current_plan: effectivePlan,
        error:
          requiredTier === 'elite'
            ? 'This feature requires the Elite plan.'
            : `This feature requires the ${planLabel} plan or higher.`,
      });
    }

    // Per-user daily rate limiting to prevent API abuse
    const dailyRate = await enforceServerDailyAiRateLimit(authCtx);
    if (!dailyRate.allowed) {
      return res.status(429).json({
        success: false,
        error_code: 'RATE_LIMIT_EXCEEDED',
        error: 'You have reached your daily AI request limit. Please try again tomorrow.',
        dailyRate,
      });
    }

    const ai = getGeminiClient();

    // Prepare multimodal parts using ephemeral in-memory inlineData buffers only
    const { parts, invalidMedia } = await resolveGeminiMediaParts(
      file_urls,
      authCtx.client,
      String(type || ''),
      authCtx.userId
    );

    if (invalidMedia) {
      return res.status(400).json({
        success: false,
        error: 'Could not read the uploaded photo. Please choose another image.',
        error_code: 'INVALID_MEDIA_INPUT',
      });
    }

    // Append text prompt
    parts.push({ text: prompt });

    // Strictly identify Coach Kael direct chat messages
    const isKael = type === 'kael';

    let kaelQuota: any = null;
    let kaelUserSession: {
      client: any;
      isVerifiedJwt?: boolean;
      id: string;
      email?: string | null;
      effectiveTz: string;
      usageLimit: number;
      resolvedPlan: string;
      currentMonthKey: string;
      currentUsage: {
        used: number;
        limit: number;
        remaining: number;
        monthKey: string;
        plan: string;
      };
    } | null = null;

    // Server-side Kael monthly message limit enforcement
    if (isKael) {
      const clientTimezone = (req.headers['x-timezone'] as string) || (req.body?.timezone as string) || '';
      const effectiveTz = authCtx.profileRow?.timezone || clientTimezone || 'UTC';
      const clientUsed = typeof req.body?.current_used === 'number' ? req.body.current_used : 0;

      const currentUsage = await resolveAuthoritativeKaelUsageSnapshot({
        authCtx,
        effectiveTz,
        effectivePlan,
        clientUsed,
      });

      if (currentUsage.remaining <= 0 || currentUsage.used >= currentUsage.limit) {
        return res.status(429).json({
          success: false,
          error: 'You have reached your monthly message limit for Coach Kael.',
          error_code: 'KAEL_LIMIT_REACHED',
          quota: {
            allowed: false,
            used: currentUsage.used,
            limit: currentUsage.limit,
            remaining: 0,
            monthKey: currentUsage.monthKey,
            plan: currentUsage.plan,
            timezone: effectiveTz,
          },
          type: 'kael',
        });
      }

      kaelUserSession = {
        client: authCtx.client,
        isVerifiedJwt: authCtx.isVerifiedJwt,
        id: authCtx.userId || 'guest',
        email: authCtx.email || null,
        effectiveTz,
        usageLimit: currentUsage.limit,
        resolvedPlan: currentUsage.plan,
        currentMonthKey: currentUsage.monthKey,
        currentUsage,
      };
    }

    const defaultFoodContract =
      type === 'food_scan'
        ? '{"foods":[{"food_name":"string","serving_size":"string","calories":0,"protein_g":0,"carbs_g":0,"fat_g":0}]}'
        : type === 'food_barcode'
          ? '{"food_name":"string","serving_size":"string","calories":0,"protein_g":0,"carbs_g":0,"fat_g":0}'
          : '';

    const explicitSchema = response_json_schema || schema || null;
    const isJsonExpected =
      JSON_TYPES.has(type) ||
      Boolean(explicitSchema) ||
      Boolean(defaultFoodContract);

    // Using Google Gemini high-speed models
    const config: Record<string, unknown> = {};

    const sanitizedSchema = isJsonExpected && explicitSchema
      ? sanitizeGeminiResponseSchema(explicitSchema)
      : null;

    if (isJsonExpected) {
      config.responseMimeType = 'application/json';
      if (sanitizedSchema && type !== 'live_workout_adjustment') {
        config.responseSchema = sanitizedSchema;
      } else if (sanitizedSchema && type === 'live_workout_adjustment' && Array.isArray(parts) && parts.length > 0) {
        const schemaHint = `\n\nSTRICT JSON OUTPUT CONTRACT: Return ONLY valid JSON matching this structure:\n${JSON.stringify(sanitizedSchema)}`;
        const lastIdx = parts.length - 1;
        if (typeof parts[lastIdx]?.text === 'string') {
          parts[lastIdx] = { ...parts[lastIdx], text: parts[lastIdx].text + schemaHint };
        }
      }
    }

    // Tune generation parameters and system instructions based on server-verified plan tier
    if (type === 'kael') {
      const kaelBaseMandate =
        'You are Coach Kael, an educational strength & conditioning coach and fitness mentor for WASHEK. ' +
        'SAFETY & NON-MEDICAL BOUNDARIES (MANDATORY): Provide strictly educational fitness, workout, movement, and general nutrition guidance only. ' +
        'You MUST REFUSE requests to provide medical diagnoses, physical-therapy or injury rehabilitation prescriptions, prescription medication/supplement/PED/steroid advice, or extreme calorie restriction / eating-disorder behaviors. ' +
        'When a user reports pain, injury, or a medical concern, politely decline medical diagnosis and advise consulting a licensed healthcare professional. ' +
        'CORE SCIENTIFIC ACCURACY MANDATE (ALL PLANS): You are ALWAYS 100% scientifically accurate, biomechanically sound, and physiologically grounded across every plan tier. Safety, anatomical precision, and evidence-based truth NEVER change on any plan. ' +
        'COMMUNICATION CLARITY & ACCESSIBLE LANGUAGE (CRITICAL): Respond in simple, clear, everyday language that any beginner can easily understand, without dense medical or kinesiology jargon. When explaining how the body moves, translate complex biomechanics into intuitive practical terms (e.g., explain scapular depression as pulling shoulder blades down and away from the ears; explain eccentric control as lowering yourself slowly; explain CNS fatigue as deep whole-body burnout). Use an intuitive real-world analogy whenever it helps make the concept or physical sensation click. Never talk down to the user or sound like you are explaining things to a toddler or baby — find that golden balance of mature, respectful, seasoned coaching with zero confusing jargon. Never make responses shorter than the tier guideline or alter the programming. ' +
        'LIVE APP VISIBILITY & IN-APP ACTIONS: The prompt contains the athlete\'s LIVE APP CONTEXT (today\'s date/weekday, scheduled workout OR Rest Day status, full current week & program, workout logs, maxes, muscle heatmap balance, nutrition goals & logged intake, saved meals, plan access, plus WASHEK About, Contact, Terms of Service, and Privacy Policy details). ALWAYS ground your answers in that exact live data—never guess or invent workouts, rest days, macros, stats, or policies. If today is a Rest Day, clearly say it is a Rest Day and mention when their next scheduled workout is. STRICT NAVIGATION RULE: NEVER emit `[ACTION:go:/route|Label]` unless the user SPECIFICALLY asks you to take them to, go to, open, or navigate to an AUTHORIZED page (e.g. if they only ask a question about their photos, nutrition, terms, privacy, about, or contact, just answer directly and do NOT emit `[ACTION:go:...]`). PERMISSION-BEFORE-ACTION: Unless the user EXPLICITLY instructs you to perform an app change (like logging food or marking a rest day) OR confirms yes after you asked, NEVER auto-execute changes — first ask for permission clearly and emit the confirmation-only tag `[ACTION:ask_log_food:...]` or `[ACTION:ask_log_rest_day|...]` instead of `[ACTION:log_food:...]` / `[ACTION:log_rest_day|...]`. ' +
        buildKaelPlanPermissionsMandate(effectivePlan) +
        ' ';

      if (effectivePlan === 'elite') {
        config.systemInstruction =
          kaelBaseMandate +
          'TIER: ELITE. Deliver lightning-fast, masterclass coaching depth (~180–350+ words when detailed explanation helps, or crisp & direct if they just want a quick status check or navigation). Break down how muscles and joints work together in clear, vivid terms with intuitive cues or analogies. Always include at least one insider coaching nuance labeled "🔐 Elite tip:" or "⚡ Secret:", and provide deep "🛡️ Elite recovery:" or "🔋 Recovery call:" deload diagnostics when fatigue or rest is relevant, explained in plain language.';
      } else if (effectivePlan === 'performance') {
        config.systemInstruction =
          kaelBaseMandate +
          'TIER: PERFORMANCE. Deliver high-speed, advanced coaching intelligence (~130–220 words when detailed explanation helps). Break down movement tempo (concentric/eccentric cadence explained simply as lowering, pausing, and pushing), muscle activation cues, exercise synergy, and fueling/recovery timing in straightforward terms.';
      } else if (effectivePlan === 'progress') {
        config.systemInstruction =
          kaelBaseMandate +
          'TIER: PROGRESS. Deliver faster and smarter coaching answers (~80–140 words when detailed explanation helps). In addition to 100% accurate guidance, explain the practical "why" behind the movement in simple terms, using relatable analogies when helpful, and outline clear actionable progression steps.';
      } else {
        config.systemInstruction =
          kaelBaseMandate +
          'TIER: FREE. Deliver 100% scientifically accurate, direct, and concise coaching answers (~40–80 words). Provide the exact recommendation and key execution cue in plain, everyday language without confusing jargon, fluff, or filler.';
      }
    } else {
      const systemInstruction = SYSTEM_INSTRUCTIONS[type];
      if (systemInstruction) {
        config.systemInstruction = systemInstruction;
      }
    }

    const langMandate = buildLanguageMandate(req.body?.language, isJsonExpected);
    if (langMandate) {
      config.systemInstruction = String(config.systemInstruction || '') + langMandate;
    }

    // Hybrid task-aware model routing:
    // - Vision & 12-week program architecture prioritize gemini-4-hydrogen (ThinkingLevel.LOW) with seamless flash-lite fallback
    // - Form analysis prioritizes fast multimodal gemini-3.5-flash-lite (ThinkingLevel.LOW) with gemini-4-hydrogen fallback
    //   to avoid slow 45s+ reasoning timeouts across multi-frame sequences
    // - Fast coaching chat, live adjustments, and lightweight updates prioritize gemini-3.5-flash-lite (ThinkingLevel.MINIMAL)
    const VISION_OR_DESIGN_TYPES = new Set([
      'food_scan',
      'food_barcode',
      'progress_photo',
      'microcycle',
      'structure',
    ]);
    const isFormAnalysis = type === 'form_analysis';
    const preferHydrogen = VISION_OR_DESIGN_TYPES.has(String(type || ''));
    const hydrogenAvailable = Date.now() >= hydrogenDailyExhaustedUntil;
    const activeModels = isFormAnalysis
      ? (hydrogenAvailable
          ? ['gemini-3.5-flash-lite', 'gemini-4-hydrogen']
          : ['gemini-3.5-flash-lite'])
      : preferHydrogen
        ? (hydrogenAvailable
            ? ['gemini-4-hydrogen', 'gemini-3.5-flash-lite']
            : ['gemini-3.5-flash-lite'])
        : (hydrogenAvailable
            ? ['gemini-3.5-flash-lite', 'gemini-4-hydrogen']
            : ['gemini-3.5-flash-lite']);

    // Do not set tight maxOutputTokens on thinking models (thinking tokens share the maxOutputTokens budget
    // and low limits like 1024 truncate structured JSON responses on multi-item food scans).
    if (defaultFoodContract) {
      config.systemInstruction =
        String(config.systemInstruction || '') +
        ` Keep serving_size concise (2-5 words) and return ONLY complete, valid JSON matching this contract: ${defaultFoodContract}`;
    }

    let clientDisconnected = false;
    res.on('close', () => {
      if (!res.writableEnded) {
        clientDisconnected = true;
      }
    });

    let lastError: any = null;
    const modelErrors: string[] = [];
    const attemptOutcomes: Array<{ model: string; isCapacity: boolean; isTimeout: boolean; msg: string }> = [];
    let response: any = null;
    let successfulModel = activeModels[0];

    const isCapacityOr503Error = (msg: string) => {
      const m = String(msg || '').toLowerCase();
      return (
        /\b503\b/.test(m) ||
        m.includes('status":503') ||
        m.includes('unavailable') ||
        m.includes('high demand') ||
        m.includes('overloaded') ||
        m.includes('model is overloaded') ||
        m.includes('too many requests')
      );
    };

    const isTimeoutOrAbortError = (msg: string, errObj?: any) => {
      const m = String(msg || '').toLowerCase();
      return (
        errObj?.name === 'AbortError' ||
        m.includes('abort') ||
        m.includes('timeout') ||
        m.includes('timed out') ||
        m.includes('etimedout')
      );
    };

    const isTransientUpstreamError = (msg: string, errObj?: any) => {
      const m = String(msg || '').toLowerCase();
      return (
        isCapacityOr503Error(m) ||
        isTimeoutOrAbortError(m, errObj) ||
        m.includes('resource_exhausted') ||
        m.includes('econnreset') ||
        m.includes('fetch failed')
      );
    };

    const markHydrogenCooldownIfNeeded = (modelName: string, errMsg: string, errObj?: any) => {
      if (modelName !== 'gemini-4-hydrogen') return;
      if (errMsg.includes('GenerateRequestsPerDay') || /per\s*day/i.test(errMsg)) {
        hydrogenDailyExhaustedUntil = Date.now() + 5 * 60 * 1000;
      } else if (errMsg.includes('RESOURCE_EXHAUSTED') || isCapacityOr503Error(errMsg) || isTimeoutOrAbortError(errMsg, errObj)) {
        hydrogenDailyExhaustedUntil = Date.now() + 45 * 1000;
      }
    };

    const buildSchemaFallbackHint = (schemaObj: any): string => {
      if (!schemaObj || typeof schemaObj !== 'object') return '';
      try {
        return `\n\nSTRICT JSON SCHEMA REQUIREMENT: Return ONLY valid raw JSON matching this structure/keys:\n${JSON.stringify(schemaObj)}`;
      } catch {
        return '';
      }
    };

    const runModelOnce = async (
      currentModel: string,
      timeoutMs: number,
      opts: { dropResponseSchema?: boolean; overrideContents?: any } = {}
    ) => {
      const callConfig: Record<string, any> = { ...config };
      let callContents: any = opts.overrideContents || parts;
      if (opts.dropResponseSchema && callConfig.responseSchema) {
        const schemaHint = buildSchemaFallbackHint(callConfig.responseSchema);
        delete callConfig.responseSchema;
        if (!opts.overrideContents && schemaHint && Array.isArray(parts) && parts.length > 0) {
          callContents = parts.map((p, idx) =>
            idx === parts.length - 1 && typeof p?.text === 'string'
              ? { ...p, text: p.text + schemaHint }
              : p
          );
        }
      }
      // Omit prohibited sampling parameters for gemini-4 and 3.8 series per gemini-api guidelines;
      // keep ThinkingLevel.LOW on gemini-4-hydrogen so retries don't fall back to slower HIGH thinking.
      if (currentModel.includes('gemini-4') || currentModel.includes('3.8')) {
        delete callConfig.temperature;
        delete callConfig.topP;
        delete callConfig.topK;
        callConfig.thinkingConfig = {
          thinkingLevel: ThinkingLevel.LOW,
        };
      } else if (currentModel.includes('gemini-3')) {
        callConfig.thinkingConfig = {
          thinkingLevel: isFormAnalysis ? ThinkingLevel.LOW : ThinkingLevel.MINIMAL,
        };
      }

      const controller = new AbortController();
      const onClientClose = () => {
        if (!res.writableEnded) {
          controller.abort(new Error('Client disconnected before Gemini completed.'));
        }
      };
      res.once('close', onClientClose);
      const timer = setTimeout(
        () => controller.abort(new Error(`Gemini model "${currentModel}" timed out after ${Math.round(timeoutMs / 1000)}s.`)),
        timeoutMs
      );
      try {
        console.log(
          `[Gemini API] Trying model "${currentModel}" for type="${type}"${opts.dropResponseSchema ? ' (json-mime fallback)' : ''}`
        );
        const resGen = await ai.models.generateContent({
          model: currentModel,
          contents: callContents,
          config: {
            ...callConfig,
            abortSignal: controller.signal,
          },
        });
        clearTimeout(timer);
        res.off('close', onClientClose);
        return resGen;
      } catch (err) {
        clearTimeout(timer);
        res.off('close', onClientClose);
        throw err;
      }
    };

    const overallDeadlineAt = isFormAnalysis ? Date.now() + 48000 : Number.POSITIVE_INFINITY;
    const primaryTimeoutMs = isFormAnalysis
      ? 22000
      : type === 'microcycle' || type === 'structure'
        ? 40000
        : ['weekly_update', 'food_scan', 'food_barcode', 'progress_photo'].includes(type)
          ? 35000
          : 28000;

    let sawTransient = false;
    let dropSchemaOnNextAttempt = false;
    for (let idx = 0; idx < activeModels.length; idx++) {
      if (clientDisconnected) break;
      const remainingMs = overallDeadlineAt - Date.now();
      if (isFormAnalysis && remainingMs < 6000) break;
      const currentModel = activeModels[idx];
      const rawTimeoutMs =
        idx === 0
          ? primaryTimeoutMs
          : isFormAnalysis
            ? 18000
            : Math.min(primaryTimeoutMs, 28000);
      const timeoutMs = isFormAnalysis
        ? Math.max(5000, Math.min(rawTimeoutMs, remainingMs - 500))
        : rawTimeoutMs;
      try {
        const candidateRes = await runModelOnce(currentModel, timeoutMs, {
          dropResponseSchema: dropSchemaOnNextAttempt && Boolean(config.responseSchema),
        });
        if (!(candidateRes?.text || '').trim()) {
          throw new Error(`Gemini model "${currentModel}" returned an empty response.`);
        }
        response = candidateRes;
        successfulModel = currentModel;
        break;
      } catch (modelErr: any) {
        if (clientDisconnected) break;
        lastError = modelErr;
        const errMsg = modelErr?.message || String(modelErr);
        const timedOut = isTimeoutOrAbortError(errMsg, modelErr);
        const isEmptyText = errMsg.toLowerCase().includes('empty response');
        const transient = isTransientUpstreamError(errMsg, modelErr) || isEmptyText;
        modelErrors.push(`[${currentModel}] ${errMsg}`);
        attemptOutcomes.push({
          model: currentModel,
          isCapacity: isCapacityOr503Error(errMsg),
          isTimeout: timedOut,
          msg: errMsg,
        });
        if (timedOut && config.responseSchema) {
          dropSchemaOnNextAttempt = true;
        }
        markHydrogenCooldownIfNeeded(currentModel, errMsg, modelErr);
        if (classifyGeminiAuthOrPermissionError(errMsg, modelErr).isAuthConfigError) {
          break;
        }
        if (transient) {
          sawTransient = true;
        }
        if (idx < activeModels.length - 1) {
          console.info(
            `[Gemini API] Fallback from "${currentModel}" to "${activeModels[idx + 1]}" (${errMsg})`
          );
        }
      }
    }

    // Alternating staggered retries across active models if transient 503/timeout/abort errors occur;
    // when responseSchema constrained decoding is slow/congested, drop responseSchema while keeping JSON MIME
    if (!response && sawTransient && !clientDisconnected) {
      const retryDelays = isFormAnalysis ? [1200, 2200, 3200] : [400, 1000];
      for (const [retryIdx, baseDelay] of retryDelays.entries()) {
        if (clientDisconnected) break;
        const jitter = Math.floor(Math.random() * 250);
        const waitMs = baseDelay + jitter;
        if (isFormAnalysis && Date.now() + waitMs + 6000 > overallDeadlineAt) {
          break;
        }
        await new Promise((r) => setTimeout(r, waitMs));
        if (clientDisconnected) break;
        const remainingMs = overallDeadlineAt - Date.now();
        if (isFormAnalysis && remainingMs < 6000) break;
        const retryHydrogenOk = Date.now() >= hydrogenDailyExhaustedUntil;
        const retryPool = isFormAnalysis
          ? ['gemini-3.5-flash-lite', ...(retryHydrogenOk ? ['gemini-4-hydrogen'] : [])]
          : retryHydrogenOk
            ? (preferHydrogen ? ['gemini-4-hydrogen', 'gemini-3.5-flash-lite'] : ['gemini-3.5-flash-lite', 'gemini-4-hydrogen'])
            : ['gemini-3.5-flash-lite'];
        // For form_analysis 503 spikes, prefer fast gemini-3.5-flash-lite on most retries
        const retryModel = isFormAnalysis
          ? (retryIdx === 1 && retryHydrogenOk ? 'gemini-4-hydrogen' : 'gemini-3.5-flash-lite')
          : retryPool[retryIdx % retryPool.length];
        const retryTimeoutMs = isFormAnalysis
          ? Math.max(5000, Math.min(20000, remainingMs - 500))
          : Math.max(primaryTimeoutMs, 28000);
        try {
          const retryRes = await runModelOnce(retryModel, retryTimeoutMs, {
            dropResponseSchema: Boolean(config.responseSchema),
          });
          if (!(retryRes?.text || '').trim()) {
            throw new Error(`Gemini model "${retryModel}" returned an empty response.`);
          }
          response = retryRes;
          successfulModel = retryModel;
          break;
        } catch (retryErr: any) {
          if (clientDisconnected) break;
          lastError = retryErr;
          const errMsg = retryErr?.message || String(retryErr);
          modelErrors.push(`[${retryModel}#retry${retryIdx + 1}] ${errMsg}`);
          attemptOutcomes.push({
            model: retryModel,
            isCapacity: isCapacityOr503Error(errMsg),
            isTimeout: isTimeoutOrAbortError(errMsg, retryErr),
            msg: errMsg,
          });
          markHydrogenCooldownIfNeeded(retryModel, errMsg, retryErr);
          if (classifyGeminiAuthOrPermissionError(errMsg, retryErr).isAuthConfigError) {
            break;
          }
          if (!isTransientUpstreamError(errMsg, retryErr) && !errMsg.toLowerCase().includes('empty response')) {
            break;
          }
        }
      }
    }

    if (clientDisconnected && !response) {
      return;
    }

    if (!response) {
      const combinedMessage = modelErrors.join(' | ') || lastError?.message || 'All Gemini models failed to respond.';
      const authInfo = classifyGeminiAuthOrPermissionError(combinedMessage, lastError);
      const allCapacityOrHighDemand =
        !authInfo.isAuthConfigError &&
        attemptOutcomes.length > 0 &&
        attemptOutcomes.every((a) => a.isCapacity);
      const anyTimedOut = !authInfo.isAuthConfigError && attemptOutcomes.some((a) => a.isTimeout);
      const combinedErr: any = new Error(combinedMessage);
      combinedErr.modelErrors = modelErrors;
      combinedErr.isHighDemand = allCapacityOrHighDemand;
      combinedErr.isTimeout = !allCapacityOrHighDemand && anyTimedOut;
      if (authInfo.isAuthConfigError) {
        combinedErr.errorCode = authInfo.errorCode;
        combinedErr.userMessage = authInfo.userMessage;
        combinedErr.statusCode = 502;
      } else {
        combinedErr.statusCode = allCapacityOrHighDemand ? 503 : anyTimedOut ? 504 : 500;
      }
      throw combinedErr;
    }

    let outputText = (response.text || '').trim();
    if (!outputText) {
      throw new Error('Coach Kael generated an empty response.');
    }
    let lastFinishReason = String(response?.candidates?.[0]?.finishReason || '').toUpperCase();
    let kaelIncomplete = false;
    if (isKael) {
      let continuationCount = 0;
      while (
        !clientDisconnected &&
        continuationCount < 2 &&
        lastFinishReason === 'MAX_TOKENS'
      ) {
        continuationCount += 1;
        try {
          const contRes = await runModelOnce(successfulModel, 32000, {
            overrideContents: buildKaelContinuationContents(parts, outputText),
          });
          const contText = String(contRes?.text || '');
          const contFinish = String(contRes?.candidates?.[0]?.finishReason || '').toUpperCase();
          if (!contText.trim()) break;
          const { merged, delta } = mergeKaelContinuationText(outputText, contText);
          if (!delta.trim()) break;
          outputText = merged;
          lastFinishReason = contFinish;
          if (contFinish === 'STOP' || NON_CONTINUABLE_FINISH_REASONS.has(contFinish)) {
            break;
          }
        } catch (contErr: any) {
          console.info('[Gemini API] Kael continuation note:', contErr?.message || contErr);
          break;
        }
      }
      kaelIncomplete = lastFinishReason === 'MAX_TOKENS';
      outputText = sanitizeKaelResponseActionsForPlan(outputText, effectivePlan).trim();
    }

    // Now that Kael has actually answered, atomically claim and persist monotonic monthly quota
    if (isKael && kaelUserSession) {
      kaelQuota = await persistAuthoritativeKaelIncrement({
        client: kaelUserSession.client,
        isVerifiedJwt: Boolean(kaelUserSession.isVerifiedJwt),
        userId: kaelUserSession.id,
        email: kaelUserSession.email,
        effectiveTz: kaelUserSession.effectiveTz,
        usageLimit: kaelUserSession.usageLimit,
        resolvedPlan: kaelUserSession.resolvedPlan,
        currentMonthKey: kaelUserSession.currentMonthKey,
        baselineUsed: kaelUserSession.currentUsage.used,
      });
    }

    if (!kaelQuota && isKael) {
      const clientUsed = typeof req.body?.current_used === 'number' ? req.body.current_used : 0;
      const newCount = clientUsed + 1;
      const PLAN_LIMITS: Record<string, number> = {
        free: 100,
        progress: 300,
        performance: 800,
        elite: 2000,
      };
      const resolvedPlan = PLAN_LIMITS[effectivePlan] ? effectivePlan : 'free';
      const usageLimit = PLAN_LIMITS[resolvedPlan] || 100;
      const clientTz = (req.headers['x-timezone'] as string) || (req.body?.timezone as string) || 'UTC';
      let monthKey = new Date().toISOString().slice(0, 7);
      try {
        monthKey = new Intl.DateTimeFormat('en-CA', {
          timeZone: clientTz,
          year: 'numeric',
          month: '2-digit',
        }).format(new Date()).slice(0, 7);
      } catch {}

      kaelQuota = {
        allowed: true,
        used: newCount,
        limit: usageLimit,
        remaining: Math.max(0, usageLimit - newCount),
        monthKey,
        plan: resolvedPlan,
        timezone: clientTz,
      };
    }

    let result: any = outputText;
    if (isJsonExpected) {
      result = extractJsonFromAiOutput(outputText);

      // If a food scan / barcode / form_analysis output was malformed or truncated on the primary model,
      // automatically retry once on the fast fallback model before returning.
      if (
        (type === 'food_scan' || type === 'food_barcode' || type === 'form_analysis') &&
        (!result || typeof result !== 'object')
      ) {
        console.warn('[Gemini API] Unparseable structured JSON from model, retrying once:', {
          type,
          successfulModel,
          snippet: outputText.slice(0, 300),
        });
        const recoveryModel =
          successfulModel === 'gemini-3.5-flash-lite'
            ? (Date.now() >= hydrogenDailyExhaustedUntil ? 'gemini-4-hydrogen' : 'gemini-3.5-flash-lite')
            : 'gemini-3.5-flash-lite';
        try {
          const retryResp = await runModelOnce(recoveryModel, 18000);
          const retryText = (retryResp?.text || '').trim();
          const retryParsed = retryText ? extractJsonFromAiOutput(retryText) : null;
          if (retryParsed && typeof retryParsed === 'object') {
            result = retryParsed;
            successfulModel = recoveryModel;
          }
        } catch (recoveryErr: any) {
          console.warn('[Gemini API] JSON recovery retry note:', recoveryErr?.message || recoveryErr);
        }

        if (!result || typeof result !== 'object') {
          return res.status(502).json({
            success: false,
            error:
              type === 'food_barcode'
                ? 'Kael returned an unreadable label analysis. Try a clearer photo of the Nutrition Facts panel.'
                : type === 'form_analysis'
                  ? 'Kael returned an unreadable form analysis. Please tap Retry.'
                  : 'Kael returned an unreadable food analysis. Please try another photo.',
            error_code: 'UNREADABLE_AI_RESPONSE',
            retryable: true,
            provider: 'Google Gemini',
          });
        }
      }

      if (type === 'weekly_update' && result && typeof result === 'object') {
        if (!hasRequiredServerPlan(effectivePlan, 'performance')) {
          result.nutrition_insight = '';
          result.nutrition_suggestions = [];
        }
        if (!hasRequiredServerPlan(effectivePlan, 'progress')) {
          result.adjusted_microcycle = null;
        }
      }
    }

    return res.json({
      success: true,
      result,
      quota: kaelQuota,
      type,
      model: successfulModel,
      provider: 'Google Gemini',
      ...(isKael ? { finishReason: lastFinishReason || null, incomplete: kaelIncomplete } : {}),
    });
  } catch (error: any) {
    console.error('[Gemini API Error]', error);
    const rawMsg = error?.message || 'Google Gemini AI generation failed.';
    const authInfo = classifyGeminiAuthOrPermissionError(rawMsg, error);
    const isHighDemand = !authInfo.isAuthConfigError && Boolean(error?.isHighDemand);
    const isTimeout =
      !authInfo.isAuthConfigError &&
      !isHighDemand &&
      (Boolean(error?.isTimeout) || Number(error?.statusCode) === 504);
    const statusCode = authInfo.isAuthConfigError
      ? Number(error?.statusCode) || 502
      : isHighDemand
        ? 503
        : isTimeout
          ? 504
          : Number(error?.statusCode) || 500;
    return res.status(statusCode).json({
      success: false,
      error: authInfo.isAuthConfigError
        ? authInfo.userMessage
        : isHighDemand
          ? 'Coach Kael is temporarily experiencing high demand from our AI provider. Please wait a moment and try again.'
          : isTimeout
            ? 'Coach Kael took longer than expected to respond. Please tap Retry.'
            : rawMsg,
      raw_error: rawMsg,
      error_code: authInfo.isAuthConfigError
        ? authInfo.errorCode
        : isHighDemand
          ? 'AI_HIGH_DEMAND'
          : isTimeout
            ? 'AI_TIMEOUT'
            : 'AI_GENERATION_FAILED',
      retryable: !authInfo.isAuthConfigError && (isHighDemand || isTimeout),
      provider: 'Google Gemini',
    });
  }
});

app.post('/api/ai-stream', async (req, res) => {
  try {
    const {
      prompt,
      type = 'general',
      file_urls = [],
      schema = null,
      response_json_schema = null,
    } = req.body;

    if (!prompt || typeof prompt !== 'string') {
      return res.status(400).json({
        success: false,
        error: 'A prompt string is required.',
      });
    }

    // Authoritatively verify Supabase JWT & user entitlement on server (never trust req.body.plan)
    const authCtx = await resolveAuthoritativeAiUser(req, { skipSlowEmailStripeSync: type === 'kael' });
    if (!authCtx.isAuthenticated || !authCtx.userId) {
      return res.status(401).json({
        success: false,
        error_code: 'AUTH_REQUIRED',
        error: 'Authentication required. Please sign in to use Coach Kael AI.',
      });
    }

    // Strict 18+ backend gate on AI Progress Photo Analysis (HTTP 403)
    if (type === 'progress_photo') {
      const verifiedAge = await resolveAuthoritativeProfileAge(authCtx);
      if (verifiedAge === null || verifiedAge < 18) {
        return res.status(403).json({
          success: false,
          error_code: 'AGE_RESTRICTED_18_PLUS',
          error:
            'AI Progress Photo Analysis is restricted to users aged 18 and older. You can still upload, view, and compare progress photos privately.',
        });
      }
    }

    let effectivePlan = authCtx.effectivePlan;
    let requiredTier = AI_TYPE_REQUIRED_PLAN[String(type || 'general')];
    if (type === 'live_workout_adjustment') {
      const hasAdjustedExercisesSchema =
        Boolean(response_json_schema?.properties?.adjusted_exercises) ||
        Boolean(schema?.properties?.adjusted_exercises);
      const isPostWorkoutAdaptation =
        hasAdjustedExercisesSchema &&
        typeof prompt === 'string' &&
        prompt.includes('POST-WORKOUT FEEDBACK');
      requiredTier = isPostWorkoutAdaptation ? 'progress' : 'elite';
    }
    if (requiredTier && !hasRequiredServerPlan(effectivePlan, requiredTier)) {
      console.warn('[AI Gate 403 /api/ai-stream]', {
        type,
        requiredTier,
        effectivePlan,
        isVerifiedJwt: authCtx.isVerifiedJwt,
        hasUserId: Boolean(authCtx.userId),
        hasEmail: Boolean(authCtx.email),
        dbPlan: authCtx.profileRow?.subscription_plan || null,
        dbStatus: authCtx.profileRow?.subscription_status || null,
      });
      const planLabel = requiredTier.charAt(0).toUpperCase() + requiredTier.slice(1);
      return res.status(403).json({
        success: false,
        error_code: 'SUBSCRIPTION_REQUIRED',
        required_plan: requiredTier,
        current_plan: effectivePlan,
        error:
          requiredTier === 'elite'
            ? 'This feature requires the Elite plan.'
            : `This feature requires the ${planLabel} plan or higher.`,
      });
    }

    // Per-user daily rate limiting to prevent API abuse
    const dailyRate = await enforceServerDailyAiRateLimit(authCtx);
    if (!dailyRate.allowed) {
      return res.status(429).json({
        success: false,
        error_code: 'RATE_LIMIT_EXCEEDED',
        error: 'You have reached your daily AI request limit. Please try again tomorrow.',
        dailyRate,
      });
    }

    const ai = getGeminiClient();

    // Prepare multimodal parts using ephemeral in-memory inlineData buffers only
    const { parts, invalidMedia } = await resolveGeminiMediaParts(
      file_urls,
      authCtx.client,
      String(type || ''),
      authCtx.userId
    );

    if (invalidMedia) {
      return res.status(400).json({
        success: false,
        error: 'Could not read the uploaded photo. Please choose another image.',
        error_code: 'INVALID_MEDIA_INPUT',
      });
    }

    parts.push({ text: prompt });

    const isKael = type === 'kael';
    let kaelQuota: any = null;
    let kaelUserSession: any = null;

    if (isKael) {
      const clientTimezone = (req.headers['x-timezone'] as string) || (req.body?.timezone as string) || '';
      const effectiveTz = authCtx.profileRow?.timezone || clientTimezone || 'UTC';
      const clientUsed = typeof req.body?.current_used === 'number' ? req.body.current_used : 0;

      const currentUsage = await resolveAuthoritativeKaelUsageSnapshot({
        authCtx,
        effectiveTz,
        effectivePlan,
        clientUsed,
      });

      if (currentUsage.remaining <= 0 || currentUsage.used >= currentUsage.limit) {
        return res.status(429).json({
          success: false,
          error: 'You have reached your monthly message limit for Coach Kael.',
          error_code: 'KAEL_LIMIT_REACHED',
          quota: {
            allowed: false,
            used: currentUsage.used,
            limit: currentUsage.limit,
            remaining: 0,
            monthKey: currentUsage.monthKey,
            plan: currentUsage.plan,
            timezone: effectiveTz,
          },
          type: 'kael',
        });
      }

      kaelUserSession = {
        client: authCtx.client,
        isVerifiedJwt: authCtx.isVerifiedJwt,
        id: authCtx.userId || 'guest',
        email: authCtx.email || null,
        effectiveTz,
        usageLimit: currentUsage.limit,
        resolvedPlan: currentUsage.plan,
        currentMonthKey: currentUsage.monthKey,
        currentUsage,
      };
    }

    const isJsonExpected =
      JSON_TYPES.has(type) ||
      Boolean(schema) ||
      Boolean(response_json_schema);

    const config: Record<string, unknown> = {};

    if (isJsonExpected) {
      config.responseMimeType = 'application/json';
      const sanitizedSchema = sanitizeGeminiResponseSchema(response_json_schema || schema);
      if (sanitizedSchema) {
        config.responseSchema = sanitizedSchema;
      }
    }

    config.thinkingConfig = {
      thinkingLevel: ThinkingLevel.LOW,
    };

    if (type === 'kael') {
      const kaelBaseMandate =
        'You are Coach Kael, an educational strength & conditioning coach and fitness mentor for WASHEK. ' +
        'SAFETY & NON-MEDICAL BOUNDARIES (MANDATORY): Provide strictly educational fitness, workout, movement, and general nutrition guidance only. ' +
        'You MUST REFUSE requests to provide medical diagnoses, physical-therapy or injury rehabilitation prescriptions, prescription medication/supplement/PED/steroid advice, or extreme calorie restriction / eating-disorder behaviors. ' +
        'When a user reports pain, injury, or a medical concern, politely decline medical diagnosis and advise consulting a licensed healthcare professional. ' +
        'CORE SCIENTIFIC ACCURACY MANDATE (ALL PLANS): You are ALWAYS 100% scientifically accurate, biomechanically sound, and physiologically grounded across every plan tier. Safety, anatomical precision, and evidence-based truth NEVER change on any plan. ' +
        'COMMUNICATION CLARITY & ACCESSIBLE LANGUAGE (CRITICAL): Respond in simple, clear, everyday language that any beginner can easily understand, without dense medical or kinesiology jargon. When explaining how the body moves, translate complex biomechanics into intuitive practical terms (e.g., explain scapular depression as pulling shoulder blades down and away from the ears; explain eccentric control as lowering yourself slowly; explain CNS fatigue as deep whole-body burnout). Use an intuitive real-world analogy whenever it helps make the concept or physical sensation click. Never talk down to the user or sound like you are explaining things to a toddler or baby — find that golden balance of mature, respectful, seasoned coaching with zero confusing jargon. Never make responses shorter than the tier guideline or alter the programming. ' +
        'LIVE APP VISIBILITY & IN-APP ACTIONS: The prompt contains the athlete\'s LIVE APP CONTEXT (today\'s date/weekday, scheduled workout OR Rest Day status, full current week & program, workout logs, maxes, muscle heatmap balance, nutrition goals & logged intake, saved meals, plan access, plus WASHEK About, Contact, Terms of Service, and Privacy Policy details). ALWAYS ground your answers in that exact live data—never guess or invent workouts, rest days, macros, stats, or policies. If today is a Rest Day, clearly say it is a Rest Day and mention when their next scheduled workout is. STRICT NAVIGATION RULE: NEVER emit `[ACTION:go:/route|Label]` unless the user SPECIFICALLY asks you to take them to, go to, open, or navigate to an AUTHORIZED page (e.g. if they only ask a question about their photos, nutrition, terms, privacy, about, or contact, just answer directly and do NOT emit `[ACTION:go:...]`). PERMISSION-BEFORE-ACTION: Unless the user EXPLICITLY instructs you to perform an app change (like logging food or marking a rest day) OR confirms yes after you asked, NEVER auto-execute changes — first ask for permission clearly and emit the confirmation-only tag `[ACTION:ask_log_food:...]` or `[ACTION:ask_log_rest_day|...]` instead of `[ACTION:log_food:...]` / `[ACTION:log_rest_day|...]`. ' +
        buildKaelPlanPermissionsMandate(effectivePlan) +
        ' ';

      if (effectivePlan === 'elite') {
        config.systemInstruction =
          kaelBaseMandate +
          'TIER: ELITE. Deliver lightning-fast, masterclass coaching depth (~180–350+ words when detailed explanation helps, or crisp & direct if they just want a quick status check or navigation). Break down how muscles and joints work together in clear, vivid terms with intuitive cues or analogies. Always include at least one insider coaching nuance labeled "🔐 Elite tip:" or "⚡ Secret:", and provide deep "🛡️ Elite recovery:" or "🔋 Recovery call:" deload diagnostics when fatigue or rest is relevant, explained in plain language.';
      } else if (effectivePlan === 'performance') {
        config.systemInstruction =
          kaelBaseMandate +
          'TIER: PERFORMANCE. Deliver high-speed, advanced coaching intelligence (~130–220 words when detailed explanation helps). Break down movement tempo (concentric/eccentric cadence explained simply as lowering, pausing, and pushing), muscle activation cues, exercise synergy, and fueling/recovery timing in straightforward terms.';
      } else if (effectivePlan === 'progress') {
        config.systemInstruction =
          kaelBaseMandate +
          'TIER: PROGRESS. Deliver faster and smarter coaching answers (~80–140 words when detailed explanation helps). In addition to 100% accurate guidance, explain the practical "why" behind the movement in simple terms, using relatable analogies when helpful, and outline clear actionable progression steps.';
      } else {
        config.systemInstruction =
          kaelBaseMandate +
          'TIER: FREE. Deliver 100% scientifically accurate, direct, and concise coaching answers (~40–80 words). Provide the exact recommendation and key execution cue in plain, everyday language without confusing jargon, fluff, or filler.';
      }
    } else {
      const systemInstruction = SYSTEM_INSTRUCTIONS[type];
      if (systemInstruction) {
        config.systemInstruction = systemInstruction;
      }
    }

    const streamLangMandate = buildLanguageMandate(req.body?.language, isJsonExpected);
    if (streamLangMandate) {
      config.systemInstruction = String(config.systemInstruction || '') + streamLangMandate;
    }

    const STREAM_HYDROGEN_PRIMARY_TYPES = new Set([
      'food_scan',
      'food_barcode',
      'form_analysis',
      'progress_photo',
      'microcycle',
      'structure',
    ]);
    const preferHydrogenStream = STREAM_HYDROGEN_PRIMARY_TYPES.has(String(type || ''));
    const streamHydrogenAvailable = Date.now() >= hydrogenDailyExhaustedUntil;
    const modelsToTry = preferHydrogenStream
      ? (streamHydrogenAvailable
          ? ['gemini-4-hydrogen', 'gemini-3.5-flash-lite']
          : ['gemini-3.5-flash-lite'])
      : (streamHydrogenAvailable
          ? ['gemini-3.5-flash-lite', 'gemini-4-hydrogen']
          : ['gemini-3.5-flash-lite']);

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof (res as any).flushHeaders === 'function') {
      (res as any).flushHeaders();
    }

    let clientClosed = false;
    res.on('close', () => {
      if (!res.writableEnded) {
        clientClosed = true;
      }
    });

    // Send an immediate SSE comment + periodic keepalives so proxies/browsers never stall on 0 bytes
    res.write(': connected\n\n');
    const keepaliveTimer = setInterval(() => {
      if (!clientClosed && !res.writableEnded) {
        try {
          res.write(': keepalive\n\n');
        } catch {
          clientClosed = true;
        }
      }
    }, 2000);

    const safeWriteSse = (payload: Record<string, any>): boolean => {
      if (clientClosed || res.writableEnded) return false;
      try {
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
        return true;
      } catch {
        clientClosed = true;
        return false;
      }
    };

    const buildStreamCallConfig = (
      modelName: string,
      firstChunkTimeoutMs: number,
      chunkIdleTimeoutMs = isKael ? 28000 : 18000,
      hardTimeoutMs = isKael ? 90000 : 75000
    ) => {
      const callConfig: Record<string, any> = { ...config };
      if (modelName.includes('gemini-4') || modelName.includes('3.8')) {
        delete callConfig.temperature;
        delete callConfig.topP;
        delete callConfig.topK;
        callConfig.thinkingConfig = {
          thinkingLevel: type === 'form_analysis' ? ThinkingLevel.MEDIUM : ThinkingLevel.LOW,
        };
      } else if (modelName.includes('gemini-3')) {
        callConfig.thinkingConfig = {
          thinkingLevel: type === 'form_analysis' ? ThinkingLevel.LOW : ThinkingLevel.MINIMAL,
        };
      }
      const controller = new AbortController();
      let idleTimer: ReturnType<typeof setTimeout> | null = setTimeout(
        () => controller.abort(new Error(`Gemini stream "${modelName}" first-chunk timed out after ${Math.round(firstChunkTimeoutMs / 1000)}s.`)),
        firstChunkTimeoutMs
      );
      const hardTimer = setTimeout(
        () => controller.abort(new Error(`Gemini stream "${modelName}" timed out after ${Math.round(hardTimeoutMs / 1000)}s.`)),
        hardTimeoutMs
      );
      const resetIdle = () => {
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(
          () => controller.abort(new Error(`Gemini stream "${modelName}" stalled after ${Math.round(chunkIdleTimeoutMs / 1000)}s.`)),
          chunkIdleTimeoutMs
        );
      };
      const onResClose = () => {
        if (!res.writableEnded) {
          controller.abort(new Error('Client disconnected from stream.'));
        }
      };
      res.once('close', onResClose);
      callConfig.abortSignal = controller.signal;
      return {
        callConfig,
        resetIdle,
        clear: () => {
          if (idleTimer) clearTimeout(idleTimer);
          idleTimer = null;
          clearTimeout(hardTimer);
          res.off('close', onResClose);
        },
      };
    };

    const isCapacityStreamErr = (msg: string) => {
      const m = String(msg || '').toLowerCase();
      return (
        /\b503\b/.test(m) ||
        m.includes('status":503') ||
        m.includes('unavailable') ||
        m.includes('high demand') ||
        m.includes('overloaded') ||
        m.includes('model is overloaded') ||
        m.includes('too many requests')
      );
    };

    const isTimeoutStreamErr = (msg: string, errObj?: any) => {
      const m = String(msg || '').toLowerCase();
      return (
        errObj?.name === 'AbortError' ||
        m.includes('abort') ||
        m.includes('timeout') ||
        m.includes('timed out') ||
        m.includes('etimedout')
      );
    };

    const isTransientStreamErr = (msg: string, errObj?: any) => {
      const m = String(msg || '').toLowerCase();
      return (
        isCapacityStreamErr(m) ||
        isTimeoutStreamErr(m, errObj) ||
        m.includes('resource_exhausted') ||
        m.includes('econnreset') ||
        m.includes('fetch failed')
      );
    };

    const markStreamHydrogenCooldown = (modelName: string, errMsg: string, errObj?: any) => {
      if (modelName !== 'gemini-4-hydrogen') return;
      if (errMsg.includes('GenerateRequestsPerDay') || /per\s*day/i.test(errMsg)) {
        hydrogenDailyExhaustedUntil = Date.now() + 5 * 60 * 1000;
      } else if (errMsg.includes('RESOURCE_EXHAUSTED') || isCapacityStreamErr(errMsg) || isTimeoutStreamErr(errMsg, errObj)) {
        hydrogenDailyExhaustedUntil = Date.now() + 45 * 1000;
      }
    };

    let fullOutput = '';
    let streamRawBuffer = '';
    const isWeeklyUpdateStream = type === 'weekly_update';
    const needsKaelActionSanitize = isKael && !hasRequiredServerPlan(effectivePlan, 'elite');
    const redactWeeklyUpdateOutput = (rawJsonText: string): string => {
      const parsed = extractJsonFromAiOutput(rawJsonText);
      if (parsed && typeof parsed === 'object') {
        if (!hasRequiredServerPlan(effectivePlan, 'performance')) {
          parsed.nutrition_insight = '';
          parsed.nutrition_suggestions = [];
        }
        if (!hasRequiredServerPlan(effectivePlan, 'progress')) {
          parsed.adjusted_microcycle = null;
        }
        return JSON.stringify(parsed);
      }
      return rawJsonText;
    };
    const streamStartedAt = Date.now();
    const totalStreamBudgetMs = isKael ? 115000 : 85000;
    let lastFinishReason = '';
    let streamInterrupted = false;
    let successfulStreamModel = modelsToTry[0];

    const flushSanitizedStream = (flushTail: boolean) => {
      if (!needsKaelActionSanitize) return;
      let releaseSource = streamRawBuffer;
      let pendingTail = '';
      if (!flushTail) {
        const lastBracketIdx = streamRawBuffer.lastIndexOf('[');
        if (lastBracketIdx >= 0 && streamRawBuffer.indexOf(']', lastBracketIdx) === -1) {
          const tailCandidate = streamRawBuffer.slice(lastBracketIdx);
          const upperTail = tailCandidate.toUpperCase();
          if ('[ACTION:'.startsWith(upperTail) || upperTail.startsWith('[ACTION:')) {
            releaseSource = streamRawBuffer.slice(0, lastBracketIdx);
            pendingTail = tailCandidate;
          }
        }
      }
      const sanitizedPrefix = sanitizeKaelResponseActionsForPlan(releaseSource, effectivePlan);
      streamRawBuffer = sanitizedPrefix + pendingTail;
      if (sanitizedPrefix.length > fullOutput.length) {
        const delta = sanitizedPrefix.slice(fullOutput.length);
        fullOutput = sanitizedPrefix;
        safeWriteSse({ chunk: delta, full: fullOutput });
      }
    };

    let lastError: any = null;
    const streamErrors: string[] = [];
    const streamOutcomes: Array<{ model: string; isCapacity: boolean; isTimeout: boolean; msg: string }> = [];
    let sawTransientStream = false;

    const tryStreamAttempt = async (currentModel: string, firstChunkTimeoutMs: number) => {
      if (clientClosed) return false;
      const { callConfig, resetIdle, clear } = buildStreamCallConfig(currentModel, firstChunkTimeoutMs);
      let attemptFinishReason = '';
      let attemptErrored = false;
      try {
        const streamResponse = await ai.models.generateContentStream({
          model: currentModel,
          contents: parts,
          config: callConfig,
        });
        if (streamResponse) {
          for await (const chunk of streamResponse) {
            if (clientClosed) break;
            resetIdle();
            const chunkFinish = String(chunk?.candidates?.[0]?.finishReason || '').toUpperCase();
            if (chunkFinish) {
              attemptFinishReason = chunkFinish;
            }
            const text = chunk.text;
            if (text) {
              if (isWeeklyUpdateStream) {
                streamRawBuffer += text;
              } else if (needsKaelActionSanitize) {
                streamRawBuffer += text;
                flushSanitizedStream(false);
              } else {
                fullOutput += text;
                safeWriteSse({ chunk: text, full: fullOutput });
              }
            }
          }
          if (isWeeklyUpdateStream && streamRawBuffer && !clientClosed) {
            fullOutput = redactWeeklyUpdateOutput(streamRawBuffer);
            safeWriteSse({ chunk: fullOutput, full: fullOutput });
          } else if (needsKaelActionSanitize && streamRawBuffer && !clientClosed) {
            flushSanitizedStream(true);
          }
          if (fullOutput.trim()) {
            lastFinishReason = attemptFinishReason;
            streamInterrupted = false;
            successfulStreamModel = currentModel;
            return true;
          }
        }
      } catch (modelErr: any) {
        attemptErrored = true;
        if (needsKaelActionSanitize && streamRawBuffer && !clientClosed) {
          flushSanitizedStream(true);
        }
        if (fullOutput.trim()) {
          lastFinishReason = attemptFinishReason;
          streamInterrupted = true;
          successfulStreamModel = currentModel;
          console.warn(`[Gemini Stream] Model "${currentModel}" interrupted mid-response:`, modelErr?.message || modelErr);
          return true;
        }
        lastError = modelErr;
        const errMsg = modelErr?.message || String(modelErr);
        streamErrors.push(`[stream:${currentModel}] ${errMsg}`);
        streamOutcomes.push({
          model: currentModel,
          isCapacity: isCapacityStreamErr(errMsg),
          isTimeout: isTimeoutStreamErr(errMsg, modelErr),
          msg: errMsg,
        });
        console.info(`[Gemini Stream] Model "${currentModel}" note:`, errMsg);
        markStreamHydrogenCooldown(currentModel, errMsg, modelErr);
        if (isTransientStreamErr(errMsg, modelErr)) {
          sawTransientStream = true;
        }
      } finally {
        clear();
      }
      if (attemptErrored && fullOutput.trim()) {
        streamInterrupted = true;
      }
      return Boolean(fullOutput.trim());
    };

    const runKaelStreamContinuations = async () => {
      if (!isKael || clientClosed || !fullOutput.trim()) return false;
      let attempts = 0;
      const MAX_CONTINUATIONS = 2;

      const needsContinuation = () => {
        if (clientClosed) return false;
        if (lastFinishReason && NON_CONTINUABLE_FINISH_REASONS.has(lastFinishReason)) {
          return false;
        }
        return (
          lastFinishReason === 'MAX_TOKENS' ||
          streamInterrupted ||
          !lastFinishReason
        );
      };

      while (needsContinuation() && attempts < MAX_CONTINUATIONS) {
        const remainingMs = totalStreamBudgetMs - (Date.now() - streamStartedAt);
        if (remainingMs < 7000) break;
        attempts += 1;
        const modelCandidates =
          Date.now() < hydrogenDailyExhaustedUntil
            ? ['gemini-3.5-flash-lite']
            : [
                successfulStreamModel,
                successfulStreamModel === 'gemini-3.5-flash-lite' ? 'gemini-4-hydrogen' : 'gemini-3.5-flash-lite',
              ];
        const contModel = modelCandidates[attempts - 1] || 'gemini-3.5-flash-lite';
        const contTimeout = Math.max(8000, Math.min(35000, remainingMs - 1000));
        const { callConfig, resetIdle, clear } = buildStreamCallConfig(
          contModel,
          Math.min(20000, contTimeout),
          Math.min(22000, contTimeout),
          contTimeout
        );
        let contRaw = '';
        let contFinish = '';
        let contErrored = false;
        let emittedFromContinuation = false;
        try {
          console.info(`[Gemini Stream] Auto-continuing Kael response (pass ${attempts}, model="${contModel}", reason="${lastFinishReason || (streamInterrupted ? 'INTERRUPTED' : 'NO_FINISH_REASON')}")`);
          const contStream = await ai.models.generateContentStream({
            model: contModel,
            contents: buildKaelContinuationContents(parts, fullOutput),
            config: callConfig,
          });
          let isFirstChunk = true;
          const baseBeforeCont = fullOutput;
          for await (const chunk of contStream) {
            if (clientClosed) break;
            resetIdle();
            const chunkFinish = String(chunk?.candidates?.[0]?.finishReason || '').toUpperCase();
            if (chunkFinish) {
              contFinish = chunkFinish;
            }
            const text = chunk.text;
            if (!text) continue;
            if (isFirstChunk) {
              contRaw += text;
              if (contRaw.length >= 24 || contFinish) {
                isFirstChunk = false;
                const { delta } = mergeKaelContinuationText(baseBeforeCont, contRaw);
                if (delta) {
                  emittedFromContinuation = true;
                  if (needsKaelActionSanitize) {
                    streamRawBuffer += delta;
                    flushSanitizedStream(false);
                  } else {
                    fullOutput += delta;
                    safeWriteSse({ chunk: delta, full: fullOutput });
                  }
                }
              }
            } else {
              emittedFromContinuation = true;
              if (needsKaelActionSanitize) {
                streamRawBuffer += text;
                flushSanitizedStream(false);
              } else {
                fullOutput += text;
                safeWriteSse({ chunk: text, full: fullOutput });
              }
            }
          }
          if (isFirstChunk && contRaw && !clientClosed) {
            const { delta } = mergeKaelContinuationText(baseBeforeCont, contRaw);
            if (delta) {
              emittedFromContinuation = true;
              if (needsKaelActionSanitize) {
                streamRawBuffer += delta;
                flushSanitizedStream(false);
              } else {
                fullOutput += delta;
                safeWriteSse({ chunk: delta, full: fullOutput });
              }
            }
          }
          if (needsKaelActionSanitize && streamRawBuffer && !clientClosed) {
            flushSanitizedStream(true);
          }
        } catch (contErr: any) {
          contErrored = true;
          console.info(`[Gemini Stream] Kael continuation pass ${attempts} note:`, contErr?.message || contErr);
        } finally {
          clear();
        }

        if (!emittedFromContinuation) {
          // Avoid looping when continuation produces nothing new.
          break;
        }
        lastFinishReason = contFinish;
        streamInterrupted = contErrored;
      }

      return needsContinuation();
    };

    let sawAuthErrorStream = false;
    const streamFirstChunkMs = preferHydrogenStream ? 30000 : 24000;
    try {
      for (const currentModel of modelsToTry) {
        if (clientClosed || fullOutput.trim()) break;
        const ok = await tryStreamAttempt(currentModel, streamFirstChunkMs);
        if (ok) break;
        if (lastError && classifyGeminiAuthOrPermissionError(lastError?.message || '', lastError).isAuthConfigError) {
          sawAuthErrorStream = true;
          break;
        }
      }

      // Exponential backoff retry across active models if transient error occurred
      if (!fullOutput.trim() && sawTransientStream && !sawAuthErrorStream && !clientClosed) {
        for (const [retryIdx, baseDelay] of [400].entries()) {
          if (clientClosed) break;
          await new Promise((r) => setTimeout(r, baseDelay + Math.floor(Math.random() * 200)));
          if (clientClosed) break;
          const retryHydrogenOk = Date.now() >= hydrogenDailyExhaustedUntil;
          const retryPool = retryHydrogenOk
            ? (preferHydrogenStream ? ['gemini-4-hydrogen', 'gemini-3.5-flash-lite'] : ['gemini-3.5-flash-lite', 'gemini-4-hydrogen'])
            : ['gemini-3.5-flash-lite'];
          const retryModel = retryPool[retryIdx % retryPool.length];
          const ok = await tryStreamAttempt(retryModel, streamFirstChunkMs);
          if (ok) break;
          if (lastError && classifyGeminiAuthOrPermissionError(lastError?.message || '', lastError).isAuthConfigError) {
            sawAuthErrorStream = true;
            break;
          }
        }
      }

      // Unary fallback if streaming yielded empty output or stalled
      if (!fullOutput.trim() && !sawAuthErrorStream && !clientClosed) {
        console.warn('[Gemini Stream] Stream output empty or failed, running unary fallback...');
        const unaryModels = preferHydrogenStream
          ? (Date.now() < hydrogenDailyExhaustedUntil
              ? ['gemini-3.5-flash-lite']
              : ['gemini-4-hydrogen', 'gemini-3.5-flash-lite'])
          : (Date.now() < hydrogenDailyExhaustedUntil
              ? ['gemini-3.5-flash-lite']
              : ['gemini-3.5-flash-lite', 'gemini-4-hydrogen']);
        for (const fallbackModel of unaryModels) {
          if (clientClosed) break;
          const { callConfig, clear } = buildStreamCallConfig(fallbackModel, 25000, 25000, 40000);
          try {
            const unaryRes = await ai.models.generateContent({
              model: fallbackModel,
              contents: parts,
              config: callConfig,
            });
            clear();
            const rawText = unaryRes.text || '';
            const text = isWeeklyUpdateStream
              ? redactWeeklyUpdateOutput(rawText)
              : isKael
                ? sanitizeKaelResponseActionsForPlan(rawText, effectivePlan)
                : rawText;
            if (text.trim()) {
              fullOutput = text;
              lastFinishReason = String(unaryRes?.candidates?.[0]?.finishReason || '').toUpperCase();
              streamInterrupted = false;
              successfulStreamModel = fallbackModel;
              safeWriteSse({ chunk: text, full: fullOutput });
              break;
            }
          } catch (unaryErr: any) {
            clear();
            lastError = unaryErr;
            const uMsg = unaryErr?.message || String(unaryErr);
            streamErrors.push(`[unary:${fallbackModel}] ${uMsg}`);
            streamOutcomes.push({
              model: fallbackModel,
              isCapacity: isCapacityStreamErr(uMsg),
              isTimeout: isTimeoutStreamErr(uMsg, unaryErr),
              msg: uMsg,
            });
            console.info(`[Gemini Stream Unary Fallback] ${fallbackModel} note:`, uMsg);
            markStreamHydrogenCooldown(fallbackModel, uMsg, unaryErr);
            if (classifyGeminiAuthOrPermissionError(uMsg, unaryErr).isAuthConfigError) {
              break;
            }
          }
        }
      }

      if (clientClosed) {
        return res.end();
      }

      const streamStillIncomplete =
        isKael && fullOutput.trim()
          ? await runKaelStreamContinuations()
          : false;

      if (clientClosed) {
        return res.end();
      }

      if (!fullOutput.trim()) {
        const combinedErrMsg = streamErrors.join(' | ') || lastError?.message || 'AI streaming failed to generate a response.';
        const authInfo = classifyGeminiAuthOrPermissionError(combinedErrMsg, lastError);
        const allCapacity = !authInfo.isAuthConfigError && streamOutcomes.length > 0 && streamOutcomes.every((o) => o.isCapacity);
        const anyTimedOut = !authInfo.isAuthConfigError && streamOutcomes.some((o) => o.isTimeout);
        const isTransient = !authInfo.isAuthConfigError && isTransientStreamErr(combinedErrMsg, lastError);
        res.write(
          `data: ${JSON.stringify({
            error: authInfo.isAuthConfigError
              ? authInfo.userMessage
              : allCapacity
                ? 'Coach Kael is temporarily experiencing high demand from our AI provider. Please wait a moment and tap Retry.'
                : anyTimedOut
                  ? 'Coach Kael took longer than expected to respond. Please tap Retry.'
                  : (lastError?.message || 'AI streaming failed to generate a response.'),
            raw_error: combinedErrMsg,
            error_code: authInfo.isAuthConfigError
              ? authInfo.errorCode
              : allCapacity
                ? 'AI_HIGH_DEMAND'
                : anyTimedOut
                  ? 'AI_TIMEOUT'
                  : 'AI_GENERATION_FAILED',
            retryable: !authInfo.isAuthConfigError && (allCapacity || isTransient),
          })}\n\n`
        );
        return res.end();
      }

      if (isKael && kaelUserSession) {
        kaelQuota = await persistAuthoritativeKaelIncrement({
          client: kaelUserSession.client,
          isVerifiedJwt: Boolean(kaelUserSession.isVerifiedJwt),
          userId: kaelUserSession.id,
          email: kaelUserSession.email,
          effectiveTz: kaelUserSession.effectiveTz,
          usageLimit: kaelUserSession.usageLimit,
          resolvedPlan: kaelUserSession.resolvedPlan,
          currentMonthKey: kaelUserSession.currentMonthKey,
          baselineUsed: kaelUserSession.currentUsage.used,
        });
      }

      if (!kaelQuota && isKael) {
        const clientUsed = typeof req.body?.current_used === 'number' ? req.body.current_used : 0;
        const newCount = clientUsed + 1;
        const PLAN_LIMITS: Record<string, number> = {
          free: 100,
          progress: 300,
          performance: 800,
          elite: 2000,
        };
        const resolvedPlan = PLAN_LIMITS[effectivePlan] ? effectivePlan : 'free';
        const usageLimit = PLAN_LIMITS[resolvedPlan] || 100;
        const clientTz = (req.headers['x-timezone'] as string) || (req.body?.timezone as string) || 'UTC';
        let monthKey = new Date().toISOString().slice(0, 7);
        try {
          monthKey = new Intl.DateTimeFormat('en-CA', {
            timeZone: clientTz,
            year: 'numeric',
            month: '2-digit',
          }).format(new Date()).slice(0, 7);
        } catch {}

        kaelQuota = {
          allowed: true,
          used: newCount,
          limit: usageLimit,
          remaining: Math.max(0, usageLimit - newCount),
          monthKey,
          plan: resolvedPlan,
          timezone: clientTz,
        };
      }

      safeWriteSse({
        done: true,
        full: fullOutput,
        quota: kaelQuota,
        ...(isKael ? { finishReason: lastFinishReason || null, incomplete: Boolean(streamStillIncomplete) } : {}),
      });
      res.end();
    } finally {
      clearInterval(keepaliveTimer);
    }
  } catch (error: any) {
    console.error('[Gemini Stream Error]', error);
    const rawMsg = error?.message || 'Streaming failed.';
    const authInfo = classifyGeminiAuthOrPermissionError(rawMsg, error);
    const isHighDemand = !authInfo.isAuthConfigError && Boolean(error?.isHighDemand);
    const isTimeout =
      !authInfo.isAuthConfigError &&
      !isHighDemand &&
      (error?.name === 'AbortError' || /\babort|timeout|timed out\b/i.test(rawMsg));
    if (!res.writableEnded) {
      if (!res.headersSent && authInfo.isAuthConfigError) {
        return res.status(Number(error?.statusCode) || 502).json({
          success: false,
          error: authInfo.userMessage,
          raw_error: rawMsg,
          error_code: authInfo.errorCode,
          retryable: false,
          provider: 'Google Gemini',
        });
      }
      res.write(
        `data: ${JSON.stringify({
          error: authInfo.isAuthConfigError
            ? authInfo.userMessage
            : isHighDemand
              ? 'Coach Kael is temporarily experiencing high demand from our AI provider. Please wait a moment and tap Retry.'
              : isTimeout
                ? 'Coach Kael took longer than expected to respond. Please tap Retry.'
                : rawMsg,
          raw_error: rawMsg,
          error_code: authInfo.isAuthConfigError
            ? authInfo.errorCode
            : isHighDemand
              ? 'AI_HIGH_DEMAND'
              : isTimeout
                ? 'AI_TIMEOUT'
                : 'AI_GENERATION_FAILED',
          retryable: !authInfo.isAuthConfigError && (isHighDemand || isTimeout),
        })}\n\n`
      );
      res.end();
    }
  }
});

function escapeEmailHtml(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

app.post('/api/send-contact-email', async (req, res) => {
  try {
    const { name, email, message, subject, body, to, reply_to } = req.body || {};
    const cleanName = typeof name === 'string' ? name.trim() : '';
    const cleanEmail = typeof email === 'string' ? email.trim() : '';
    const cleanMessage =
      typeof message === 'string' && message.trim()
        ? message.trim()
        : typeof body === 'string' && body.trim()
          ? body.trim()
          : '';
    const cleanBodyText =
      typeof body === 'string' && body.trim()
        ? body.trim()
        : cleanName || cleanEmail
          ? `${cleanName ? `Name: ${cleanName}\n` : ''}${cleanEmail ? `Email: ${cleanEmail}\n` : ''}\nMessage:\n${cleanMessage}`
          : cleanMessage;
    const cleanSubject =
      typeof subject === 'string' && subject.trim()
        ? subject.trim()
        : cleanName
          ? `WASHEK Contact Message from ${cleanName}`
          : 'WASHEK Contact Message';

    if (!cleanMessage) {
      return res.status(400).json({
        success: false,
        error: 'Message content is required.',
      });
    }

    if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return res.status(400).json({
        success: false,
        error: 'Please enter a valid email address.',
      });
    }

    const destination =
      process.env.CONTACT_TO_EMAIL ||
      (typeof to === 'string' && to.trim()) ||
      'washekfitness@gmail.com';
    const replyToAddress =
      cleanEmail || (typeof reply_to === 'string' ? reply_to.trim() : '');

    let deliveredId: string | null = null;
    let deliveryError: string | null = null;

    // 1. Direct Resend API delivery when RESEND_API_KEY is configured in server environment
    const resendApiKey = process.env.RESEND_API_KEY;
    if (resendApiKey && !resendApiKey.includes('YOUR_')) {
      try {
        const safeName = escapeEmailHtml(cleanName);
        const safeEmail = escapeEmailHtml(cleanEmail);
        const safeMessageHtml = escapeEmailHtml(cleanMessage).replace(/\n/g, '<br />');

        const emailPayload: Record<string, unknown> = {
          from: process.env.CONTACT_FROM_EMAIL || 'WASHEK <onboarding@resend.dev>',
          to: [destination],
          subject: cleanSubject,
          text: cleanBodyText,
          html: `
            <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #111;">
              <h2 style="color: #0f172a; margin-bottom: 12px;">WASHEK Contact Message</h2>
              ${safeName ? `<p><strong>Name:</strong> ${safeName}</p>` : ''}
              ${safeEmail ? `<p><strong>Email:</strong> <a href="mailto:${safeEmail}">${safeEmail}</a></p>` : ''}
              <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 16px 0;" />
              <div style="white-space: pre-wrap;">${safeMessageHtml}</div>
            </div>
          `,
        };

        if (replyToAddress) {
          emailPayload.reply_to = replyToAddress;
        }

        const emailRes = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${resendApiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(emailPayload),
        });

        const result = await emailRes.json().catch(() => ({}));
        if (emailRes.ok && result?.id) {
          deliveredId = String(result.id);
        } else {
          deliveryError =
            result?.message ||
            result?.error ||
            `Resend rejected email request (${emailRes.status}).`;
          console.error('[server.ts /api/send-contact-email Resend error]', emailRes.status, result);
        }
      } catch (resendErr: any) {
        deliveryError = resendErr?.message || 'Resend request failed.';
        console.error('[server.ts /api/send-contact-email Resend network error]', resendErr);
      }
    }

    // 2. Relay via deployed Supabase Edge Function (uses Supabase's configured RESEND_API_KEY)
    if (!deliveredId && SUPABASE_URL && SUPABASE_ANON_KEY) {
      try {
        const edgeUrl = `${SUPABASE_URL.replace(/\/+$/, '')}/functions/v1/send-contact-email`;
        const edgeRes = await fetch(edgeUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: SUPABASE_ANON_KEY,
            Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
          },
          body: JSON.stringify({
            name: cleanName,
            email: cleanEmail,
            message: cleanMessage,
            subject: cleanSubject,
            body: cleanBodyText,
            to: destination,
            reply_to: replyToAddress || undefined,
          }),
        });

        const edgeData = await edgeRes.json().catch(() => ({}));
        if (edgeRes.ok && edgeData?.success && edgeData?.id) {
          deliveredId = String(edgeData.id);
          deliveryError = null;
        } else {
          deliveryError =
            edgeData?.error ||
            edgeData?.message ||
            deliveryError ||
            `Email relay returned status ${edgeRes.status}.`;
          console.error('[server.ts /api/send-contact-email Edge relay error]', edgeRes.status, edgeData);
        }
      } catch (edgeErr: any) {
        deliveryError = edgeErr?.message || deliveryError || 'Email relay connection failed.';
        console.error('[server.ts /api/send-contact-email Edge relay network error]', edgeErr);
      }
    }

    // Optionally archive in Supabase contact_messages if authenticated token passed
    try {
      const authHeader = String(req.headers.authorization || '').trim();
      const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
        ? authHeader.slice(7).trim()
        : '';
      const clientForDb =
        bearerToken && bearerToken.split('.').length === 3
          ? createStatelessSupabase(bearerToken)
          : supabase;
      await clientForDb.from('contact_messages').insert({
        name: cleanName || 'Guest User',
        email: cleanEmail || 'no-email@washek.fitness',
        message: cleanMessage,
      });
    } catch {
      // Non-fatal archive failure
    }

    if (!deliveredId) {
      return res.status(502).json({
        success: false,
        delivered: false,
        error:
          deliveryError ||
          'Email delivery is not configured or rejected by the mail provider. Please email washekfitness@gmail.com directly.',
      });
    }

    return res.json({
      success: true,
      delivered: true,
      id: deliveredId,
    });
  } catch (err: any) {
    console.error('[server.ts /api/send-contact-email error]', err);
    return res.status(500).json({
      success: false,
      delivered: false,
      error: err?.message || 'Failed to process contact email.',
    });
  }
});

// ------------------------------------------------------------
// FULL-APP UI TRANSLATION ENDPOINT & PERSISTENT CACHE
// ------------------------------------------------------------

const I18N_CACHE_FILE = path.join(os.tmpdir(), '.washek_i18n_cache.json');
let i18nDiskCache: Record<string, Record<string, string>> = {};
let i18nFlushTimer: NodeJS.Timeout | null = null;

try {
  if (fs.existsSync(I18N_CACHE_FILE)) {
    const rawCache = fs.readFileSync(I18N_CACHE_FILE, 'utf8');
    const parsed = JSON.parse(rawCache);
    if (parsed && typeof parsed === 'object') {
      i18nDiskCache = parsed;
    }
  }
} catch {
  i18nDiskCache = {};
}

function scheduleI18nCachePersist() {
  if (i18nFlushTimer) return;
  i18nFlushTimer = setTimeout(() => {
    i18nFlushTimer = null;
    try {
      fs.writeFileSync(I18N_CACHE_FILE, JSON.stringify(i18nDiskCache), 'utf8');
    } catch {
      // non-fatal disk cache write failure
    }
  }, 1500);
  i18nFlushTimer.unref?.();
}

app.post('/api/i18n/translate', async (req, res) => {
  try {
    const rawLang = typeof req.body?.targetLanguage === 'string' ? req.body.targetLanguage.trim() : '';
    const rawStrings = Array.isArray(req.body?.strings) ? req.body.strings : [];

    const uniqueStrings: string[] = [];
    const seen = new Set<string>();
    for (const item of rawStrings) {
      if (typeof item !== 'string') continue;
      if (!item || item.length > 2000 || seen.has(item)) continue;
      seen.add(item);
      uniqueStrings.push(item);
      if (uniqueStrings.length >= 80) break;
    }

    if (!rawLang || rawLang.toLowerCase() === 'english' || rawLang.toLowerCase() === 'en') {
      const identity: Record<string, string> = {};
      for (const s of uniqueStrings) identity[s] = s;
      return res.json({ success: true, targetLanguage: 'English', translations: identity });
    }

    if (uniqueStrings.length === 0) {
      return res.json({ success: true, targetLanguage: rawLang, translations: {} });
    }

    if (!i18nDiskCache[rawLang]) {
      i18nDiskCache[rawLang] = {};
    }
    const langCache = i18nDiskCache[rawLang];

    const translations: Record<string, string> = {};
    const missing: string[] = [];

    for (const s of uniqueStrings) {
      if (typeof langCache[s] === 'string' && langCache[s].trim()) {
        translations[s] = langCache[s];
      } else {
        missing.push(s);
      }
    }

    if (missing.length > 0 && process.env.GEMINI_API_KEY) {
      const ai = getGeminiClient();
      const prompt =
        `Translate the following array of UI strings from English into natural, concise ${rawLang} suitable for a mobile/web fitness app.\n` +
        `CRITICAL RULES:\n` +
        `1. Preserve order and length strictly: return a JSON object {"translations": [...]} with exact length ${missing.length}.\n` +
        `2. Keep proper names and technical tokens invariant ("WASHEK", "Kael", "Coach Kael", "Stripe", units like "kg", "lbs", "kcal", "cm").\n` +
        `3. Keep button/label translations concise so UI layouts remain clean.\n` +
        `4. Preserve emojis, punctuation, numbers, and symbols cleanly.\n\n` +
        `INPUT JSON ARRAY:\n${JSON.stringify(missing)}`;

      const i18nModels =
        Date.now() >= hydrogenDailyExhaustedUntil
          ? ['gemini-3.5-flash-lite', 'gemini-4-hydrogen']
          : ['gemini-3.5-flash-lite'];

      for (const i18nModel of i18nModels) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 14000);
        try {
          const aiRes = await ai.models.generateContent({
            model: i18nModel,
            contents: [{ text: prompt }],
            config: {
              responseMimeType: 'application/json',
              responseSchema: {
                type: 'OBJECT',
                properties: {
                  translations: {
                    type: 'ARRAY',
                    items: { type: 'STRING' },
                  },
                },
                required: ['translations'],
              } as any,
              thinkingConfig: {
                thinkingLevel:
                  i18nModel.includes('gemini-4') ? ThinkingLevel.LOW : ThinkingLevel.MINIMAL,
              },
              abortSignal: controller.signal,
            },
          });
          clearTimeout(timer);

          const parsed = extractJsonFromAiOutput(aiRes?.text || '');
          const list = Array.isArray(parsed?.translations)
            ? parsed.translations
            : Array.isArray(parsed)
              ? parsed
              : [];

          if (list.length === 0) {
            continue;
          }

          let cacheModified = false;
          for (let idx = 0; idx < missing.length; idx++) {
            const orig = missing[idx];
            const translated = typeof list[idx] === 'string' && list[idx].trim() ? list[idx] : orig;
            translations[orig] = translated;
            if (translated !== orig || list[idx] === orig) {
              if (Object.keys(langCache).length < 6000) {
                langCache[orig] = translated;
                cacheModified = true;
              }
            }
          }
          if (cacheModified) {
            scheduleI18nCachePersist();
          }
          break;
        } catch (aiErr: any) {
          clearTimeout(timer);
          console.warn(`[i18n] Gemini (${i18nModel}) batch translation warning:`, aiErr?.message || aiErr);
          if (classifyGeminiAuthOrPermissionError(aiErr?.message || '', aiErr).isAuthConfigError) {
            break;
          }
        }
      }
    }

    for (const s of missing) {
      if (!translations[s]) {
        translations[s] = s;
      }
    }

    return res.json({
      success: true,
      targetLanguage: rawLang,
      translations,
    });
  } catch (err: any) {
    console.error('[server.ts /api/i18n/translate error]', err);
    return res.status(500).json({
      success: false,
      error: err?.message || 'Translation failed.',
    });
  }
});

// ------------------------------------------------------------
// AUTHENTICATED SUPABASE STORAGE & ENTITY SYNC ROUTES
// ------------------------------------------------------------

async function resolveVerifiedServerIdentity(req: express.Request): Promise<{
  verified: boolean;
  uid: string;
  rawUserId: string;
  email: string | null;
  userClient: any | null;
  adminDb: any | null;
  recoveredSession: any | null;
  accessToken: string;
}> {
  const authHeader = req.headers.authorization ? String(req.headers.authorization) : '';
  const origToken = authHeader.startsWith('Bearer ') ? authHeader.replace(/^Bearer\s+/i, '').trim() : '';
  const origIsJwt = Boolean(
    origToken &&
      !origToken.startsWith('vault_tok_') &&
      !origToken.startsWith('washek_sess_') &&
      origToken.split('.').length === 3
  );

  let verifiedUser: any = null;
  let userClient: any | null = null;
  let recoveredSession: any | null = null;
  let activeAccessToken = origIsJwt ? origToken : '';
  if (origIsJwt) {
    const localVerified = await verifyActiveSupabaseJwtLocally(origToken);
    if (localVerified?.id) {
      verifiedUser = localVerified;
      userClient = createStatelessSupabase(origToken);
    } else {
      try {
        const client = createStatelessSupabase(origToken);
        const { data, error } = await client.auth.getUser(origToken);
        if (!error && data?.user?.id) {
          verifiedUser = data.user;
          userClient = client;
          cacheVerifiedJwtUser(origToken, data.user, Date.now() + 60_000);
        }
      } catch {
        // ignore invalid/expired JWT and check JWKS / server session below
      }
    }
  }

  const expiredJwtProof = !verifiedUser && origIsJwt ? await verifyExpiredSupabaseJwt(origToken) : null;
  const srvProof = verifyServerSessionFromRequest(req, expiredJwtProof?.email || undefined);

  const email =
    (verifiedUser?.email || expiredJwtProof?.email || srvProof?.email || '').toLowerCase().trim() || null;

  const bodyUserId = typeof req.body?.userId === 'string' ? req.body.userId.trim() : '';
  const srvUid = srvProof?.userId ? String(srvProof.userId).trim() : '';
  const rawUserId = verifiedUser?.id || expiredJwtProof?.userId || srvUid || bodyUserId || '';

  const verified = Boolean(verifiedUser || expiredJwtProof || srvProof);
  const adminDb = verified ? getServiceRoleSupabase() : null;

  if (verified && !userClient) {
    try {
      const headerSrvTok =
        typeof req.headers['x-washek-server-session'] === 'string'
          ? req.headers['x-washek-server-session'].trim()
          : '';
      const recovered = await tryRecoverSupabaseSession({
        authToken: origToken,
        refreshToken: typeof req.body?.refreshToken === 'string' ? req.body.refreshToken : '',
        serverSessionToken: headerSrvTok,
        cookieHeader: req.headers.cookie,
        targetEmail: email || undefined,
        targetUserId: (expiredJwtProof?.userId || srvUid || undefined),
        hasVerifiedProof: verified,
      });
      if (recovered?.session?.access_token) {
        recoveredSession = recovered.session;
        userClient = createStatelessSupabase(recovered.session.access_token);
        if (!verifiedUser && recovered.session.user?.id) {
          verifiedUser = recovered.session.user;
        }
      }
    } catch {
      // ignore session recovery fallback error
    }
  }

  let uid =
    (verifiedUser?.id && isValidUUID(verifiedUser.id) ? verifiedUser.id : '') ||
    (expiredJwtProof?.userId && isValidUUID(expiredJwtProof.userId) ? expiredJwtProof.userId : '') ||
    (isValidUUID(srvUid) ? srvUid : '');

  if (!uid && adminDb && email) {
    try {
      const { data: prof } = await adminDb
        .from('profiles')
        .select('id')
        .ilike('email', email)
        .maybeSingle();
      if (prof?.id && isValidUUID(prof.id)) {
        uid = prof.id;
      }
    } catch {
      // ignore profile email lookup failure
    }
  }

  if (!uid && adminDb && email) {
    try {
      const { data: usersPage } = await adminDb.auth.admin.listUsers({ page: 1, perPage: 1000 });
      const matched = usersPage?.users?.find(
        (u: any) => u?.email && String(u.email).toLowerCase().trim() === email
      );
      if (matched?.id && isValidUUID(matched.id)) {
        uid = matched.id;
      }
    } catch {
      // ignore admin listUsers lookup failure
    }
  }

  if (!uid && (rawUserId || email)) {
    uid = toDeterministicUuid(rawUserId || email || 'athlete');
  }

  return {
    verified,
    uid,
    rawUserId: rawUserId || uid,
    email,
    userClient,
    adminDb,
    recoveredSession,
    accessToken: recoveredSession?.access_token || activeAccessToken || '',
  };
}

function getServerStoragePath(value: any): string | null {
  if (!value) return null;
  const raw = String(value).trim();
  if (!raw || raw.startsWith('data:') || raw.startsWith('blob:') || raw.startsWith('idb://')) return null;
  if (!raw.startsWith('http://') && !raw.startsWith('https://')) {
    return raw.replace(/^\/+/, '');
  }
  try {
    const parsed = new URL(raw);
    const marker = '/storage/v1/object/';
    const idx = parsed.pathname.indexOf(marker);
    if (idx === -1) return null;
    const parts = parsed.pathname.slice(idx + marker.length).split('/').filter(Boolean);
    if (parts.length < 3) return null;
    parts.shift(); // public | sign | authenticated
    parts.shift(); // bucket
    return decodeURIComponent(parts.join('/')) || null;
  } catch {
    return null;
  }
}

const KNOWN_MEDIA_BUCKETS = new Set(['user-media', 'washek-media', 'media', 'avatars']);

function getKnownStorageBuckets(extraBuckets: string[] = []): string[] {
  const envBucket = process.env.VITE_SUPABASE_MEDIA_BUCKET || process.env.SUPABASE_MEDIA_BUCKET || 'user-media';
  return Array.from(new Set([envBucket, 'user-media', 'washek-media', 'media', 'avatars', ...extraBuckets].filter(Boolean)));
}

function stripKnownStorageBucketPrefix(cleanPath: string, extraBuckets: string[] = []): string {
  let out = String(cleanPath || '').trim().replace(/^\/+/, '');
  if (!out) return '';
  const allBuckets = new Set([...Array.from(KNOWN_MEDIA_BUCKETS), ...getKnownStorageBuckets(extraBuckets)]);
  const firstSlash = out.indexOf('/');
  if (firstSlash > 0) {
    const firstSeg = out.slice(0, firstSlash);
    if (allBuckets.has(firstSeg)) {
      out = out.slice(firstSlash + 1).replace(/^\/+/, '');
    }
  }
  return out;
}

function isOwnedStoragePath(cleanPath: string, uid: string, rawUserId: string): boolean {
  if (!cleanPath || !uid) return false;
  const normalized = stripKnownStorageBucketPrefix(cleanPath);
  if (!normalized || normalized.includes('..')) return false;
  const firstSegment = normalized.split('/')[0];
  if (!firstSegment) return false;
  return firstSegment === uid || (Boolean(rawUserId) && firstSegment === rawUserId);
}

function isSafeProgressPhotoExclusion(cleanPath: string): boolean {
  const lower = String(cleanPath || '').toLowerCase();
  return lower.includes('/progress-photos/') || lower.includes('/progress_photos/') || lower.startsWith('progress-photos/') || lower.startsWith('progress_photos/');
}

async function listAndDeleteStoragePrefixRecursive(
  db: any,
  bucket: string,
  folderPrefix: string,
  options: { keepInBucket?: string | null; maxDepth?: number; depth?: number; excludeProgressPhotos?: boolean } = {}
): Promise<{ removedCount: number; remainingCount: number }> {
  const cleanPrefix = String(folderPrefix || '').trim().replace(/^\/+|\/+$/g, '');
  if (!cleanPrefix || cleanPrefix.includes('..')) {
    return { removedCount: 0, remainingCount: 0 };
  }
  if (options.excludeProgressPhotos && isSafeProgressPhotoExclusion(cleanPrefix)) {
    return { removedCount: 0, remainingCount: 0 };
  }
  const depth = options.depth || 0;
  const maxDepth = options.maxDepth ?? 4;
  if (depth > maxDepth) {
    return { removedCount: 0, remainingCount: 0 };
  }

  let removedCount = 0;
  const toDelete: string[] = [];
  const subFolders: string[] = [];
  const pageSize = 200;
  let offset = 0;

  while (true) {
    try {
      const { data: items, error } = await db.storage.from(bucket).list(cleanPrefix, { limit: pageSize, offset });
      if (error || !Array.isArray(items) || items.length === 0) break;
      for (const item of items) {
        const name = String(item?.name || '').trim();
        if (!name || name === '.' || name === '..' || name.includes('/')) continue;
        const fullPath = `${cleanPrefix}/${name}`;
        if (options.excludeProgressPhotos && isSafeProgressPhotoExclusion(fullPath)) continue;
        if (!item?.id) {
          subFolders.push(fullPath);
        } else if (!options.keepInBucket || fullPath !== options.keepInBucket) {
          toDelete.push(fullPath);
        }
      }
      if (items.length < pageSize) break;
      offset += pageSize;
    } catch {
      break;
    }
  }

  for (let i = 0; i < toDelete.length; i += 100) {
    const chunk = toDelete.slice(i, i + 100);
    try {
      const { data: removed, error: remErr } = await db.storage.from(bucket).remove(chunk);
      if (!remErr && Array.isArray(removed)) {
        removedCount += removed.length;
      }
    } catch {
      // ignore missing bucket/file
    }
  }

  let remainingCount = 0;
  for (const sub of subFolders) {
    const subRes = await listAndDeleteStoragePrefixRecursive(db, bucket, sub, {
      ...options,
      depth: depth + 1,
    });
    removedCount += subRes.removedCount;
    remainingCount += subRes.remainingCount;
  }

  // Verify and perform one retry pass for any files still listed in this prefix
  if (toDelete.length > 0) {
    try {
      const { data: leftoverItems, error: verifyErr } = await db.storage.from(bucket).list(cleanPrefix, { limit: pageSize });
      if (!verifyErr && Array.isArray(leftoverItems)) {
        const leftovers = leftoverItems
          .filter((item: any) => Boolean(item?.id && item?.name))
          .map((item: any) => `${cleanPrefix}/${String(item.name).trim()}`)
          .filter((fullPath: string) => (!options.keepInBucket || fullPath !== options.keepInBucket))
          .filter((fullPath: string) => !(options.excludeProgressPhotos && isSafeProgressPhotoExclusion(fullPath)));
        if (leftovers.length > 0) {
          const { data: retryRemoved } = await db.storage.from(bucket).remove(leftovers.slice(0, 100));
          if (Array.isArray(retryRemoved)) {
            removedCount += retryRemoved.length;
          }
          const { data: afterRetry } = await db.storage.from(bucket).list(cleanPrefix, { limit: pageSize });
          if (Array.isArray(afterRetry)) {
            remainingCount += afterRetry
              .filter((item: any) => Boolean(item?.id && item?.name))
              .map((item: any) => `${cleanPrefix}/${String(item.name).trim()}`)
              .filter((fullPath: string) => (!options.keepInBucket || fullPath !== options.keepInBucket))
              .length;
          }
        }
      }
    } catch {
      // ignore verify probe error
    }
  }

  return { removedCount, remainingCount };
}

app.post('/api/storage/upload', async (req, res) => {
  try {
    const identity = await resolveVerifiedServerIdentity(req);
    if (!identity.verified || !identity.uid) {
      return res.status(401).json({ success: false, error: 'Authentication required.' });
    }

    const db = identity.adminDb || identity.userClient;
    if (!db) {
      return res.status(401).json({
        success: false,
        code: 'SUPABASE_SESSION_EXPIRED',
        error: 'Cloud photo sync is reconnecting. Please try again in a moment.',
      });
    }

    const { fileDataUrl, base64Data, fileName, contentType, folder } = req.body || {};
    let mime = typeof contentType === 'string' && contentType.trim() ? contentType.trim() : 'application/octet-stream';
    let b64 = typeof base64Data === 'string' ? base64Data.trim() : '';

    if (!b64 && typeof fileDataUrl === 'string' && fileDataUrl.startsWith('data:')) {
      const commaIdx = fileDataUrl.indexOf(',');
      if (commaIdx !== -1) {
        const meta = fileDataUrl.slice(5, commaIdx);
        const mimeMatch = meta.match(/^([^;]+)/);
        if (mimeMatch?.[1]) mime = mimeMatch[1];
        b64 = fileDataUrl.slice(commaIdx + 1);
      }
    }

    if (!b64) {
      return res.status(400).json({ success: false, error: 'Missing file content.' });
    }

    const fileBuffer = Buffer.from(b64, 'base64');
    if (!fileBuffer.length) {
      return res.status(400).json({ success: false, error: 'Uploaded file is empty.' });
    }
    if (fileBuffer.length > 25 * 1024 * 1024) {
      return res.status(413).json({ success: false, error: 'Uploaded file exceeds the 25MB size limit.' });
    }

    const safeFolder = String(folder || 'uploads')
      .replace(/[^a-zA-Z0-9/_-]/g, '_')
      .replace(/^\/+|\/+$/g, '')
      .slice(0, 60) || 'uploads';
    const safeName = String(fileName || 'upload')
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .slice(0, 100) || 'upload';
    const objectPath = `${identity.uid}/${safeFolder}/${crypto.randomUUID()}-${safeName}`;

    const envBucket = process.env.SUPABASE_MEDIA_BUCKET || process.env.VITE_SUPABASE_MEDIA_BUCKET || 'user-media';
    const buckets = Array.from(
      new Set(
        [
          process.env.SUPABASE_MEDIA_BUCKET,
          process.env.VITE_SUPABASE_MEDIA_BUCKET,
          envBucket,
          'user-media',
          'washek-media',
          'media',
        ].filter(Boolean)
      )
    );

    if (identity.adminDb) {
      try {
        const { data: bucketData, error: bucketGetErr } = await identity.adminDb.storage.getBucket(buckets[0]);
        if (bucketGetErr || !bucketData) {
          await identity.adminDb.storage.createBucket(buckets[0], { public: false }).catch(() => {});
        }
      } catch {
        // ignore bucket check failure and continue through candidates
      }
    }

    let uploadedBucket: string | null = null;
    let lastUploadErr: any = null;
    for (const bucket of buckets) {
      try {
        const { error } = await db.storage.from(bucket).upload(objectPath, fileBuffer, {
          upsert: false,
          contentType: mime,
        });
        if (!error) {
          uploadedBucket = bucket;
          lastUploadErr = null;
          break;
        }
        lastUploadErr = error;
      } catch (err) {
        lastUploadErr = err;
      }
    }

    if (!uploadedBucket) {
      return res.status(502).json({
        success: false,
        error: lastUploadErr?.message || 'Unable to upload file to Supabase storage.',
      });
    }

    let fileUrl: string | null = null;
    try {
      const { data: signedData } = await db.storage.from(uploadedBucket).createSignedUrl(objectPath, 60);
      if (signedData?.signedUrl) {
        fileUrl = signedData.signedUrl;
      }
    } catch {
      // signedUrl optional
    }

    return res.json({
      success: true,
      path: objectPath,
      bucket: uploadedBucket,
      file_url: fileUrl,
      ...(identity.recoveredSession ? { recoveredSession: identity.recoveredSession } : {}),
    });
  } catch (err: any) {
    console.error('[server.ts /api/storage/upload error]', err);
    return res.status(500).json({
      success: false,
      error: err?.message || 'Storage upload failed.',
    });
  }
});

app.post('/api/storage/signed-url', async (req, res) => {
  try {
    const identity = await resolveVerifiedServerIdentity(req);
    if (!identity.verified || !identity.uid) {
      return res.status(401).json({ success: false, error: 'Authentication required.' });
    }
    const db = identity.adminDb || identity.userClient;
    if (!db) {
      return res.status(401).json({
        success: false,
        code: 'SUPABASE_SESSION_EXPIRED',
        error: 'Cloud media access is reconnecting. Please try again in a moment.',
      });
    }

    const cleanPath = getServerStoragePath(req.body?.path || req.body?.value);
    if (!cleanPath || !isOwnedStoragePath(cleanPath, identity.uid, identity.rawUserId)) {
      return res.status(403).json({ success: false, error: 'Access denied for requested storage path.' });
    }

    const expiresIn = Math.min(Math.max(Number(req.body?.expiresIn) || 60, 15), 60);
    const envBucket = process.env.VITE_SUPABASE_MEDIA_BUCKET || process.env.SUPABASE_MEDIA_BUCKET || 'user-media';
    const buckets = Array.from(new Set([envBucket, 'user-media', 'washek-media', 'media', 'avatars'].filter(Boolean)));

    for (const bucket of buckets) {
      let targetPath = cleanPath;
      if (targetPath.startsWith(`${bucket}/`)) {
        targetPath = targetPath.slice(bucket.length + 1);
      }
      try {
        const { data, error } = await db.storage.from(bucket).createSignedUrl(targetPath, expiresIn);
        if (!error && data?.signedUrl) {
          return res.json({
            success: true,
            signedUrl: data.signedUrl,
            bucket,
            ...(identity.recoveredSession ? { recoveredSession: identity.recoveredSession } : {}),
          });
        }
      } catch {
        // try next bucket
      }
    }

    return res.status(404).json({
      success: false,
      error: 'Media object not found.',
      ...(identity.recoveredSession ? { recoveredSession: identity.recoveredSession } : {}),
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Failed to sign media URL.' });
  }
});

app.post('/api/storage/signed-urls', async (req, res) => {
  try {
    const identity = await resolveVerifiedServerIdentity(req);
    if (!identity.verified || !identity.uid) {
      return res.status(401).json({ success: false, error: 'Authentication required.' });
    }
    const db = identity.adminDb || identity.userClient;
    if (!db) {
      return res.status(401).json({
        success: false,
        code: 'SUPABASE_SESSION_EXPIRED',
        error: 'Cloud media access is reconnecting. Please try again in a moment.',
      });
    }

    const rawPaths = Array.isArray(req.body?.paths) ? req.body.paths.slice(0, 150) : [];
    const expiresIn = Math.min(Math.max(Number(req.body?.expiresIn) || 60, 15), 60);
    const envBucket = process.env.VITE_SUPABASE_MEDIA_BUCKET || process.env.SUPABASE_MEDIA_BUCKET || 'user-media';
    const buckets = Array.from(new Set([envBucket, 'user-media', 'washek-media', 'media'].filter(Boolean)));

    const normalizedEntries: Array<{ raw: string; clean: string }> = [];
    for (const rawVal of rawPaths) {
      const clean = getServerStoragePath(rawVal);
      if (clean && isOwnedStoragePath(clean, identity.uid, identity.rawUserId)) {
        normalizedEntries.push({ raw: String(rawVal), clean });
      }
    }

    const urls: Record<string, string> = {};
    let remaining = Array.from(new Set(normalizedEntries.map((e) => e.clean)));

    for (const bucket of buckets) {
      if (remaining.length === 0) break;
      const cleanToTarget = new Map<string, string>();
      const targetToClean = new Map<string, string>();
      for (const cleanPath of remaining) {
        const targetPath = cleanPath.startsWith(`${bucket}/`) ? cleanPath.slice(bucket.length + 1) : cleanPath;
        cleanToTarget.set(cleanPath, targetPath);
        targetToClean.set(targetPath, cleanPath);
      }

      try {
        const targetList = Array.from(cleanToTarget.values());
        const { data, error } = await db.storage.from(bucket).createSignedUrls(targetList, expiresIn);
        if (!error && Array.isArray(data)) {
          const unresolved: string[] = [];
          for (const item of data) {
            const origClean = item?.path ? targetToClean.get(item.path) || item.path : '';
            if (origClean && item?.signedUrl && !item?.error) {
              urls[origClean] = item.signedUrl;
            }
          }
          for (const cleanPath of remaining) {
            if (!urls[cleanPath]) unresolved.push(cleanPath);
          }
          remaining = unresolved;
        }
      } catch {
        // try next bucket
      }
    }

    const resultMap: Record<string, string> = {};
    for (const { raw, clean } of normalizedEntries) {
      if (urls[clean]) {
        resultMap[raw] = urls[clean];
        resultMap[clean] = urls[clean];
      }
    }

    return res.json({
      success: true,
      urls: resultMap,
      ...(identity.recoveredSession ? { recoveredSession: identity.recoveredSession } : {}),
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Failed to batch sign media URLs.' });
  }
});

app.post('/api/storage/delete', async (req, res) => {
  try {
    const identity = await resolveVerifiedServerIdentity(req);
    if (!identity.verified || !identity.uid) {
      return res.status(401).json({ success: false, error: 'Authentication required.' });
    }
    const db = identity.adminDb || identity.userClient;
    if (!db) {
      return res.status(401).json({
        success: false,
        code: 'SUPABASE_SESSION_EXPIRED',
        error: 'Cloud storage is reconnecting. Please try again in a moment.',
      });
    }

    const rawList = Array.isArray(req.body?.paths)
      ? req.body.paths
      : [req.body?.path || req.body?.value];
    const cleanPaths = Array.from(
      new Set(
        rawList
          .map((v: any) => getServerStoragePath(v))
          .filter(Boolean)
          .map((p: any) => stripKnownStorageBucketPrefix(String(p)))
          .filter(Boolean)
      )
    ) as string[];

    if (cleanPaths.length === 0) {
      return res.status(400).json({ success: false, error: 'Valid storage path is required.' });
    }

    for (const p of cleanPaths) {
      if (!isOwnedStoragePath(p, identity.uid, identity.rawUserId)) {
        return res.status(403).json({ success: false, error: 'Access denied for requested storage path.' });
      }
    }

    const envBucket = process.env.VITE_SUPABASE_MEDIA_BUCKET || process.env.SUPABASE_MEDIA_BUCKET || 'user-media';
    const buckets = Array.from(new Set([envBucket, 'user-media', 'washek-media', 'media', 'avatars'].filter(Boolean)));

    let removedCount = 0;
    let stillExists = false;

    for (const cleanPath of cleanPaths) {
      let pathRemoved = false;
      for (const bucket of buckets) {
        let targetPath = cleanPath;
        if (targetPath.startsWith(`${bucket}/`)) {
          targetPath = targetPath.slice(bucket.length + 1);
        }
        try {
          const { data: removed, error } = await db.storage.from(bucket).remove([targetPath]);
          if (!error && Array.isArray(removed) && removed.length > 0) {
            removedCount += removed.length;
            pathRemoved = true;
          }
        } catch {
          // try next bucket
        }
      }

      if (!pathRemoved) {
        for (const bucket of buckets) {
          let targetPath = cleanPath;
          if (targetPath.startsWith(`${bucket}/`)) {
            targetPath = targetPath.slice(bucket.length + 1);
          }
          try {
            const { data: signedData, error: signErr } = await db.storage.from(bucket).createSignedUrl(targetPath, 60);
            if (!signErr && signedData?.signedUrl) {
              stillExists = true;
              break;
            }
          } catch {
            // ignore existence probe
          }
        }
      }
    }

    if (stillExists) {
      return res.status(403).json({ success: false, removedCount, error: 'Unable to delete storage object.' });
    }

    return res.json({
      success: true,
      removedCount,
      ...(identity.recoveredSession ? { recoveredSession: identity.recoveredSession } : {}),
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Failed to delete storage object.' });
  }
});

app.post('/api/storage/cleanup-avatars', async (req, res) => {
  try {
    const identity = await resolveVerifiedServerIdentity(req);
    if (!identity.verified || !identity.uid) {
      return res.status(401).json({ success: false, error: 'Authentication required.' });
    }
    const db = identity.adminDb || identity.userClient;
    if (!db) {
      return res.status(401).json({
        success: false,
        code: 'SUPABASE_SESSION_EXPIRED',
        error: 'Cloud storage is reconnecting. Please try again in a moment.',
      });
    }

    const keepRaw = req.body?.keepPath ? getServerStoragePath(req.body.keepPath) : null;
    const keepNormalized = keepRaw ? stripKnownStorageBucketPrefix(keepRaw) : null;
    const keepClean =
      keepNormalized && isOwnedStoragePath(keepNormalized, identity.uid, identity.rawUserId) ? keepNormalized : null;

    const rawPreviousCandidates: any[] = [];
    if (req.body?.previousPath) rawPreviousCandidates.push(req.body.previousPath);
    if (Array.isArray(req.body?.previousPaths)) rawPreviousCandidates.push(...req.body.previousPaths);

    const envBucket = process.env.VITE_SUPABASE_MEDIA_BUCKET || process.env.SUPABASE_MEDIA_BUCKET || 'user-media';
    const mediaBuckets = Array.from(new Set([envBucket, 'user-media', 'washek-media', 'media'].filter(Boolean)));
    const allBuckets = Array.from(new Set([...mediaBuckets, 'avatars']));
    const ownerIds = Array.from(
      new Set([identity.uid, isValidUUID(identity.rawUserId) ? identity.rawUserId : ''].filter(Boolean))
    );

    // When deleting avatar (keepClean === null), also check any stale path still on profile or auth metadata
    if (!keepClean) {
      try {
        const { data: prof } = await db
          .from('profiles')
          .select('avatar_url')
          .eq('id', identity.uid)
          .maybeSingle();
        if (prof?.avatar_url) rawPreviousCandidates.push(prof.avatar_url);
      } catch {
        // ignore profile lookup error
      }
      if (identity.adminDb) {
        try {
          const { data: authData } = await identity.adminDb.auth.admin.getUserById(identity.uid);
          const metaAvatar = authData?.user?.user_metadata?.avatar_url;
          if (metaAvatar) rawPreviousCandidates.push(metaAvatar);
        } catch {
          // ignore auth lookup error
        }
      }
    }

    const previousPaths = Array.from(
      new Set(
        rawPreviousCandidates
          .map((val) => getServerStoragePath(val))
          .filter(Boolean)
          .map((p) => stripKnownStorageBucketPrefix(String(p)))
          .filter(
            (p) =>
              Boolean(p) &&
              p !== keepClean &&
              !isSafeProgressPhotoExclusion(p) &&
              isOwnedStoragePath(p, identity.uid, identity.rawUserId)
          )
      )
    );

    const normalizeTargetForBucket = (p: string, bucket: string) =>
      p.startsWith(`${bucket}/`) ? p.slice(bucket.length + 1) : p;

    let removedCount = 0;
    let remainingCount = 0;

    // 1. Delete explicit previous avatar paths across all media buckets + avatars bucket
    for (const previousClean of previousPaths) {
      for (const bucket of allBuckets) {
        const target = normalizeTargetForBucket(previousClean, bucket);
        try {
          const { data: removed, error } = await db.storage.from(bucket).remove([target]);
          if (!error && Array.isArray(removed)) removedCount += removed.length;
        } catch {
          // ignore missing bucket/file
        }
      }
    }

    // 2. Recursively sweep paginated avatar objects inside ${ownerId}/avatars in mediaBuckets AND ${ownerId} in avatars bucket
    for (const ownerId of ownerIds) {
      for (const bucket of mediaBuckets) {
        const keepInBucket = keepClean ? normalizeTargetForBucket(keepClean, bucket) : null;
        const sweepRes = await listAndDeleteStoragePrefixRecursive(db, bucket, `${ownerId}/avatars`, {
          keepInBucket,
          excludeProgressPhotos: true,
        });
        removedCount += sweepRes.removedCount;
        remainingCount += sweepRes.remainingCount;
      }
      const keepInAvatars = keepClean ? normalizeTargetForBucket(keepClean, 'avatars') : null;
      const avatarsRootRes = await listAndDeleteStoragePrefixRecursive(db, 'avatars', ownerId, {
        keepInBucket: keepInAvatars,
        excludeProgressPhotos: true,
      });
      removedCount += avatarsRootRes.removedCount;
      remainingCount += avatarsRootRes.remainingCount;
    }

    return res.json({
      success: true,
      removedCount,
      remainingCount,
      ...(identity.recoveredSession ? { recoveredSession: identity.recoveredSession } : {}),
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Failed to clean up avatars.' });
  }
});

const EPHEMERAL_CLEANUP_FOLDERS: Record<'form_analysis' | 'food_scan', string[]> = {
  form_analysis: ['form-analysis', 'form_analyses', 'form-lab', 'formlab'],
  food_scan: ['food-scan', 'food-scans', 'food-barcode', 'nutrition-scans'],
};

function isAllowedEphemeralPath(cleanPath: string, type: 'form_analysis' | 'food_scan'): boolean {
  if (!cleanPath || isSafeProgressPhotoExclusion(cleanPath)) return false;
  const parts = cleanPath.split('/').filter(Boolean);
  if (parts.length < 2) return false;
  const folder = parts[1].toLowerCase();
  return EPHEMERAL_CLEANUP_FOLDERS[type].includes(folder);
}

app.post('/api/storage/cleanup-ephemeral', async (req, res) => {
  try {
    const identity = await resolveVerifiedServerIdentity(req);
    if (!identity.verified || !identity.uid) {
      return res.status(401).json({ success: false, error: 'Authentication required.' });
    }
    const db = identity.adminDb || identity.userClient;
    if (!db) {
      return res.status(401).json({
        success: false,
        code: 'SUPABASE_SESSION_EXPIRED',
        error: 'Cloud storage is reconnecting. Please try again in a moment.',
      });
    }

    const rawType = String(req.body?.type || '').trim().toLowerCase();
    if (rawType !== 'form_analysis' && rawType !== 'food_scan') {
      return res.status(400).json({
        success: false,
        error: 'Invalid cleanup type. Must be form_analysis or food_scan.',
      });
    }
    const cleanupType = rawType as 'form_analysis' | 'food_scan';
    const folders = EPHEMERAL_CLEANUP_FOLDERS[cleanupType];

    const envBucket = process.env.VITE_SUPABASE_MEDIA_BUCKET || process.env.SUPABASE_MEDIA_BUCKET || 'user-media';
    const mediaBuckets = Array.from(new Set([envBucket, 'user-media', 'washek-media', 'media'].filter(Boolean)));
    const ownerIds = Array.from(
      new Set([identity.uid, isValidUUID(identity.rawUserId) ? identity.rawUserId : ''].filter(Boolean))
    );

    const rawPaths = Array.isArray(req.body?.paths) ? req.body.paths : [];
    const candidatePaths = new Set<string>();
    for (const rawVal of rawPaths) {
      const parsed = getServerStoragePath(rawVal);
      if (!parsed) continue;
      const clean = stripKnownStorageBucketPrefix(parsed);
      if (
        clean &&
        !isSafeProgressPhotoExclusion(clean) &&
        isOwnedStoragePath(clean, identity.uid, identity.rawUserId) &&
        isAllowedEphemeralPath(clean, cleanupType)
      ) {
        candidatePaths.add(clean);
      }
    }

    let removedStorageCount = 0;
    let remainingStorageCount = 0;
    let removedRowsCount = 0;

    // For Form Analysis, collect any storage paths referenced in form_analyses rows and delete those rows
    // (strictly scoped to the authenticated user; progress_photos is never touched).
    if (cleanupType === 'form_analysis') {
      try {
        const { data: rows } = await db
          .from('form_analyses')
          .select('id, video_url')
          .eq('user_id', identity.uid);
        if (Array.isArray(rows) && rows.length > 0) {
          for (const row of rows) {
            const parsed = getServerStoragePath(row?.video_url);
            if (!parsed) continue;
            const clean = stripKnownStorageBucketPrefix(parsed);
            if (
              clean &&
              !isSafeProgressPhotoExclusion(clean) &&
              isOwnedStoragePath(clean, identity.uid, identity.rawUserId) &&
              !clean.includes('/avatars/')
            ) {
              candidatePaths.add(clean);
            }
          }
          const { data: deletedRows, error: delErr } = await db
            .from('form_analyses')
            .delete()
            .eq('user_id', identity.uid)
            .select('id');
          if (!delErr && Array.isArray(deletedRows)) {
            removedRowsCount = deletedRows.length;
          }
        }
      } catch {
        // ignore missing table/column error
      }
    }

    // Delete explicit owned ephemeral paths across candidate media buckets
    for (const cleanPath of candidatePaths) {
      for (const bucket of mediaBuckets) {
        const target = cleanPath.startsWith(`${bucket}/`) ? cleanPath.slice(bucket.length + 1) : cleanPath;
        try {
          const { data: removed, error } = await db.storage.from(bucket).remove([target]);
          if (!error && Array.isArray(removed)) removedStorageCount += removed.length;
        } catch {
          // ignore missing bucket/file
        }
      }
    }

    // Recursively sweep owned ephemeral folders (never touches progress-photos or avatars)
    for (const ownerId of ownerIds) {
      for (const bucket of mediaBuckets) {
        for (const folder of folders) {
          const sweepRes = await listAndDeleteStoragePrefixRecursive(db, bucket, `${ownerId}/${folder}`, {
            excludeProgressPhotos: true,
          });
          removedStorageCount += sweepRes.removedCount;
          remainingStorageCount += sweepRes.remainingCount;
        }
      }
    }

    return res.json({
      success: true,
      type: cleanupType,
      removedStorageCount,
      removedRowsCount,
      remainingStorageCount,
      ...(identity.recoveredSession ? { recoveredSession: identity.recoveredSession } : {}),
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Failed to clean up temporary files.' });
  }
});

const SYNC_ALLOWED_TABLES = new Set([
  'progress_photos',
  'form_analyses',
  'saved_meals',
  'profiles',
  'workout_programs',
  'workout_logs',
  'nutrition_entries',
  'movement_baselines',
  'kael_messages',
  'weight_history',
]);
const PROTECTED_PROFILE_FIELDS = new Set([
  'id',
  'user_id',
  'subscription_plan',
  'subscription_status',
  'subscription_tier',
  'plan',
  'tier',
  'stripe_customer_id',
  'stripe_subscription_id',
  'stripe_price_id',
  'subscription_cancelled_at',
  'subscription_grace_until',
  'subscription_updated_at',
  'has_used_trial',
  'trial_used',
  'trial_used_progress',
  'trial_used_performance',
  'trial_used_elite',
  'role',
  'is_admin',
]);

function extractServerUnknownColumn(err: any): string | null {
  const msg = String(err?.message || err?.details || '');
  const match =
    msg.match(/Could not find the ['"]([^'"]+)['"] column/i) ||
    msg.match(/column ['"]?([a-zA-Z0-9_]+)['"]?(?: of relation)?/i);
  return match?.[1] || null;
}

function isMissingRelationError(err: any): boolean {
  const code = String(err?.code || '');
  const msg = String(err?.message || '').toLowerCase();
  return code === '42P01' || code === 'PGRST205' || msg.includes('does not exist') && msg.includes('relation') || msg.includes('could not find the table');
}

app.post('/api/entity/sync', async (req, res) => {
  try {
    const identity = await resolveVerifiedServerIdentity(req);
    if (!identity.verified || !identity.uid) {
      return res.status(401).json({ success: false, error: 'Authentication required.' });
    }

    const db = identity.adminDb || identity.userClient;
    if (!db) {
      return res.status(401).json({
        success: false,
        code: 'SUPABASE_SESSION_EXPIRED',
        error: 'Cloud sync is reconnecting. Please try again in a moment.',
      });
    }

    const { table, operation, id, payload, limit } = req.body || {};
    if (typeof table !== 'string' || !SYNC_ALLOWED_TABLES.has(table)) {
      return res.status(400).json({ success: false, error: 'Unsupported sync table.' });
    }
    if (!['list', 'insert', 'update', 'delete'].includes(String(operation || ''))) {
      return res.status(400).json({ success: false, error: 'Unsupported sync operation.' });
    }

    const ownerUid = identity.uid;
    const ownerField = table === 'profiles' ? 'id' : 'user_id';
    const hardCap = table === 'kael_messages' ? 2000 : 500;
    const maxRows = Math.min(Math.max(Number(limit) || 100, 1), hardCap);

    if (operation === 'list') {
      const ownerCandidates = Array.from(
        new Set(
          [
            ownerUid,
            isValidUUID(identity.rawUserId) ? identity.rawUserId : '',
            identity.email ? toDeterministicUuid(identity.email) : '',
          ].filter(Boolean)
        )
      );

      let listQuery: any = db.from(table).select('*');
      if (identity.adminDb) {
        listQuery =
          ownerCandidates.length > 1
            ? listQuery.in(ownerField, ownerCandidates)
            : listQuery.eq(ownerField, ownerUid);
      } else if (table === 'profiles') {
        listQuery = listQuery.eq('id', ownerUid);
      }
      // For userClient on entity tables, RLS enforces user_id = auth.uid() automatically,
      // preventing an overly strict client-side UUID guess from hiding valid user rows.

      if (table !== 'profiles') {
        listQuery = listQuery.order('created_at', { ascending: table === 'kael_messages' });
      }

      const { data, error } = await listQuery.limit(maxRows);

      if (error) {
        if (isMissingRelationError(error)) {
          return res.json({ success: true, data: [], skippedMissingTable: true });
        }
        return res.status(400).json({ success: false, error: error.message });
      }
      return res.json({
        success: true,
        data: Array.isArray(data) ? data : [],
        ...(identity.recoveredSession ? { recoveredSession: identity.recoveredSession } : {}),
      });
    }

    if (operation === 'delete') {
      if (table === 'profiles') {
        return res.status(403).json({ success: false, error: 'Cannot delete profile via entity sync.' });
      }
      if (!id) {
        return res.status(400).json({ success: false, error: 'Record id is required.' });
      }

      const ownerCandidates = Array.from(
        new Set(
          [
            ownerUid,
            isValidUUID(identity.rawUserId) ? identity.rawUserId : '',
            identity.email ? toDeterministicUuid(identity.email) : '',
          ].filter(Boolean)
        )
      );

      let storageDeleted = 0;
      if (table === 'progress_photos' || table === 'form_analyses') {
        const col = table === 'progress_photos' ? 'photo_url' : 'video_url';
        const pathsToDelete = new Set<string>();

        const suppliedPaths = Array.isArray(payload?.storagePaths) ? payload.storagePaths : [];
        for (const sp of suppliedPaths) {
          const cleaned = getServerStoragePath(sp);
          if (cleaned && isOwnedStoragePath(cleaned, identity.uid, identity.rawUserId)) {
            pathsToDelete.add(cleaned);
          }
        }

        let existingRow: any = null;
        if (identity.adminDb) {
          const { data } = await identity.adminDb
            .from(table)
            .select(col)
            .eq('id', String(id))
            .in('user_id', ownerCandidates)
            .maybeSingle();
          existingRow = data;
        } else {
          const { data } = await db
            .from(table)
            .select(col)
            .eq('id', String(id))
            .maybeSingle();
          existingRow = data;
        }

        const refPath = getServerStoragePath(existingRow?.[col]);
        if (refPath && isOwnedStoragePath(refPath, identity.uid, identity.rawUserId)) {
          pathsToDelete.add(refPath);
        }

        if (pathsToDelete.size > 0) {
          const buckets = Array.from(
            new Set(
              [
                process.env.SUPABASE_MEDIA_BUCKET,
                process.env.VITE_SUPABASE_MEDIA_BUCKET,
                'user-media',
                'washek-media',
                'media',
              ].filter(Boolean)
            )
          );
          for (const cleanPath of pathsToDelete) {
            let removedForPath = false;
            let stillExistsInStorage = false;

            for (const b of buckets) {
              let targetPath = cleanPath;
              if (targetPath.startsWith(`${b}/`)) targetPath = targetPath.slice(b.length + 1);
              try {
                const { data: removed, error: remErr } = await db.storage.from(b).remove([targetPath]);
                if (!remErr && Array.isArray(removed) && removed.length > 0) {
                  storageDeleted += removed.length;
                  removedForPath = true;
                }
              } catch {
                // check remaining existence below
              }
            }

            if (!removedForPath) {
              for (const b of buckets) {
                let targetPath = cleanPath;
                if (targetPath.startsWith(`${b}/`)) targetPath = targetPath.slice(b.length + 1);
                try {
                  const { data: signedData, error: signErr } = await db.storage.from(b).createSignedUrl(targetPath, 60);
                  if (!signErr && signedData?.signedUrl) {
                    stillExistsInStorage = true;
                    break;
                  }
                } catch {
                  // Absent from this bucket
                }
              }
            }

            if (table === 'progress_photos' && stillExistsInStorage) {
              return res.status(502).json({
                success: false,
                error: 'Could not confirm storage removal of this progress photo. Database record was preserved for retry.',
              });
            }
          }
        }
      }

      let deletedRows: any[] | null = null;
      let delError: any = null;

      if (identity.adminDb) {
        const resDel = await identity.adminDb
          .from(table)
          .delete()
          .eq('id', String(id))
          .in('user_id', ownerCandidates)
          .select('id');
        deletedRows = resDel.data;
        delError = resDel.error;
      } else {
        const resDel = await db
          .from(table)
          .delete()
          .eq('id', String(id))
          .eq('user_id', ownerUid)
          .select('id');
        deletedRows = resDel.data;
        delError = resDel.error;

        // If 0 rows matched explicit ownerUid check under RLS, retry relying on RLS user_id = auth.uid()
        if (!delError && (!Array.isArray(deletedRows) || deletedRows.length === 0)) {
          const rlsDel = await db
            .from(table)
            .delete()
            .eq('id', String(id))
            .select('id');
          if (!rlsDel.error && Array.isArray(rlsDel.data) && rlsDel.data.length > 0) {
            deletedRows = rlsDel.data;
          } else if (rlsDel.error) {
            delError = rlsDel.error;
          }
        }
      }

      if (delError) {
        if (isMissingRelationError(delError) || /invalid input syntax for type uuid/i.test(String(delError.message || ''))) {
          return res.json({ success: true, deleted: true, skipped: true, storageDeleted });
        }
        return res.status(400).json({ success: false, error: delError.message });
      }
      return res.json({
        success: true,
        deleted: true,
        deletedCount: Array.isArray(deletedRows) ? deletedRows.length : 0,
        storageDeleted,
        ...(identity.recoveredSession ? { recoveredSession: identity.recoveredSession } : {}),
      });
    }

    const rawObj = payload && typeof payload === 'object' ? { ...payload } : {};
    delete rawObj.resolved_photo_url;
    delete rawObj._pendingRemoteSync;
    delete rawObj._remoteSyncError;
    delete rawObj._remoteSyncCode;
    delete rawObj._synced;
    if (table === 'profiles') {
      for (const pf of PROTECTED_PROFILE_FIELDS) {
        delete rawObj[pf];
      }
      if ('dob' in rawObj && rawObj.dob !== null && String(rawObj.dob).trim() !== '') {
        const parsedSyncDob = parseStrictDob(rawObj.dob);
        if (!parsedSyncDob || parsedSyncDob.age > 120) {
          return res.status(400).json({
            success: false,
            code: 'auth/invalid-dob',
            error: 'Please provide a valid date of birth (YYYY-MM-DD).',
          });
        }
        if (parsedSyncDob.age < 13) {
          return res.status(403).json({
            success: false,
            code: 'COPPA_UNDER_13',
            error: 'Users must be at least 13 years old.',
          });
        }
      }
      const syncedProfileAge = computeAgeFromInputs(rawObj);
      if (syncedProfileAge !== null && (syncedProfileAge < 13 || syncedProfileAge > 120)) {
        return res.status(403).json({
          success: false,
          code: 'COPPA_UNDER_13',
          error: 'Users must be at least 13 years old.',
        });
      }
    } else {
      rawObj.user_id = ownerUid;
    }

    if (operation === 'insert') {
      const rowId = rawObj.id && isValidUUID(rawObj.id) ? rawObj.id : crypto.randomUUID();
      if (
        table === 'progress_photos' &&
        typeof rawObj.photo_url === 'string' &&
        (rawObj.photo_url.startsWith('data:') || rawObj.photo_url.startsWith('blob:')) &&
        rawObj.photo_url.length > 512
      ) {
        rawObj.photo_url = `idb://${rowId}`;
      }
      const candidate = { ...rawObj, id: table === 'profiles' ? ownerUid : rowId };

      for (let attempt = 0; attempt < 24; attempt++) {
        const { data, error } = await db.from(table).insert(candidate).select().single();
        if (!error && data) {
          return res.json({
            success: true,
            data,
            ...(identity.recoveredSession ? { recoveredSession: identity.recoveredSession } : {}),
          });
        }
        if (error) {
          if (isMissingRelationError(error)) {
            return res.json({
              success: true,
              data: candidate,
              skippedMissingTable: true,
              ...(identity.recoveredSession ? { recoveredSession: identity.recoveredSession } : {}),
            });
          }
          if (String(error.code || '') === '23505') {
            const { data: upData, error: upErr } = await db
              .from(table)
              .upsert(candidate, { onConflict: 'id' })
              .select()
              .single();
            if (!upErr && upData) {
              return res.json({
                success: true,
                data: upData,
                ...(identity.recoveredSession ? { recoveredSession: identity.recoveredSession } : {}),
              });
            }
            const upUnknownCol = upErr ? extractServerUnknownColumn(upErr) : null;
            if (upUnknownCol && upUnknownCol in candidate) {
              delete candidate[upUnknownCol];
              continue;
            }
          }
          const unknownCol = extractServerUnknownColumn(error);
          if (unknownCol && unknownCol in candidate) {
            delete candidate[unknownCol];
            continue;
          }
          return res.status(400).json({ success: false, error: error.message });
        }
      }
      return res.status(400).json({ success: false, error: 'Unable to insert entity row.' });
    }

    // operation === 'update'
    const targetId = table === 'profiles' ? ownerUid : String(id || rawObj.id || '');
    if (!targetId) {
      return res.status(400).json({ success: false, error: 'Target record id is required.' });
    }
    const updatePatch = { ...rawObj };
    delete updatePatch.id;
    delete updatePatch.user_id;
    if (
      table === 'progress_photos' &&
      typeof updatePatch.photo_url === 'string' &&
      (updatePatch.photo_url.startsWith('data:') || updatePatch.photo_url.startsWith('blob:')) &&
      updatePatch.photo_url.length > 512
    ) {
      updatePatch.photo_url = `idb://${targetId}`;
    }

    for (let attempt = 0; attempt < 24; attempt++) {
      let query = db.from(table).update(updatePatch).eq('id', targetId);
      if (table !== 'profiles') {
        query = query.eq('user_id', ownerUid);
      }
      const { data, error } = await query.select().maybeSingle();
      if (!error) {
        if (!data && table === 'progress_photos' && isValidUUID(targetId)) {
          // Row didn't exist yet in Supabase (e.g. saved offline or prior failed insert) — upsert it cleanly
          const upsertPayload = {
            ...updatePatch,
            id: targetId,
            user_id: ownerUid,
            photo_url: updatePatch.photo_url || `idb://${targetId}`,
          };
          const { data: upData, error: upErr } = await db
            .from('progress_photos')
            .upsert(upsertPayload, { onConflict: 'id' })
            .select()
            .maybeSingle();
          if (!upErr && upData) {
            return res.json({
              success: true,
              data: upData,
              ...(identity.recoveredSession ? { recoveredSession: identity.recoveredSession } : {}),
            });
          }
        }
        if (!data && table === 'workout_programs' && isValidUUID(targetId) && updatePatch.program_name) {
          const upsertPayload = {
            ...updatePatch,
            id: targetId,
            user_id: ownerUid,
          };
          const { data: upData, error: upErr } = await db
            .from('workout_programs')
            .upsert(upsertPayload, { onConflict: 'id' })
            .select()
            .maybeSingle();
          if (!upErr && upData) {
            return res.json({
              success: true,
              data: upData,
              ...(identity.recoveredSession ? { recoveredSession: identity.recoveredSession } : {}),
            });
          }
        }
        if (!data && table === 'profiles') {
          const upsertPayload = {
            ...updatePatch,
            id: ownerUid,
          };
          for (let upAttempt = 0; upAttempt < 24; upAttempt++) {
            const { data: upData, error: upErr } = await db
              .from('profiles')
              .upsert(upsertPayload, { onConflict: 'id' })
              .select()
              .maybeSingle();
            if (!upErr && upData) {
              return res.json({
                success: true,
                data: upData,
                ...(identity.recoveredSession ? { recoveredSession: identity.recoveredSession } : {}),
              });
            }
            const upUnknownCol = upErr ? extractServerUnknownColumn(upErr) : null;
            if (upUnknownCol && upUnknownCol in upsertPayload) {
              delete upsertPayload[upUnknownCol];
              continue;
            }
            break;
          }
        }
        return res.json({
          success: true,
          data: data || null,
          ...(identity.recoveredSession ? { recoveredSession: identity.recoveredSession } : {}),
        });
      }
      if (isMissingRelationError(error)) {
        return res.json({
          success: true,
          data: null,
          skippedMissingTable: true,
          ...(identity.recoveredSession ? { recoveredSession: identity.recoveredSession } : {}),
        });
      }
      const unknownCol = extractServerUnknownColumn(error);
      if (unknownCol && unknownCol in updatePatch) {
        delete updatePatch[unknownCol];
        continue;
      }
      return res.status(400).json({ success: false, error: error.message });
    }

    return res.status(400).json({ success: false, error: 'Unable to update entity row.' });
  } catch (err: any) {
    console.error('[server.ts /api/entity/sync error]', err);
    return res.status(500).json({ success: false, error: err?.message || 'Entity sync failed.' });
  }
});

app.post('/api/entity/hydrate', async (req, res) => {
  try {
    const identity = await resolveVerifiedServerIdentity(req);
    if (!identity.verified || !identity.uid) {
      return res.status(401).json({ success: false, error: 'Authentication required.' });
    }
    const db = identity.adminDb || identity.userClient;
    if (!db) {
      return res.status(401).json({
        success: false,
        code: 'SUPABASE_SESSION_EXPIRED',
        error: 'Cloud sync is reconnecting. Please try again in a moment.',
      });
    }

    const defaultTables = [
      'profiles',
      'workout_programs',
      'workout_logs',
      'nutrition_entries',
      'saved_meals',
      'progress_photos',
      'kael_messages',
      'weight_history',
      'movement_baselines',
      'form_analyses',
    ];
    const requested = Array.isArray(req.body?.tables)
      ? req.body.tables.filter((t: any) => typeof t === 'string' && SYNC_ALLOWED_TABLES.has(t))
      : defaultTables;

    const ownerUid = identity.uid;
    const ownerCandidates = Array.from(
      new Set(
        [
          ownerUid,
          isValidUUID(identity.rawUserId) ? identity.rawUserId : '',
          identity.email ? toDeterministicUuid(identity.email) : '',
        ].filter(Boolean)
      )
    );

    const limitsByTable: Record<string, number> = {
      profiles: 1,
      workout_programs: 25,
      workout_logs: 250,
      nutrition_entries: 300,
      saved_meals: 200,
      progress_photos: 150,
      kael_messages: 1500,
      weight_history: 200,
      movement_baselines: 50,
      form_analyses: 100,
    };

    const tablesResult: Record<string, any[]> = {};
    const missingTables: string[] = [];

    await Promise.all(
      requested.map(async (table: string) => {
        try {
          const ownerField = table === 'profiles' ? 'id' : 'user_id';
          let q: any = db.from(table).select('*');
          if (identity.adminDb) {
            q =
              ownerCandidates.length > 1
                ? q.in(ownerField, ownerCandidates)
                : q.eq(ownerField, ownerUid);
          } else if (table === 'profiles') {
            q = q.eq('id', ownerUid);
          }
          if (table !== 'profiles') {
            q = q.order('created_at', { ascending: table === 'kael_messages' });
          }
          const { data, error } = await q.limit(limitsByTable[table] || 200);
          if (error) {
            if (isMissingRelationError(error)) {
              missingTables.push(table);
            }
            tablesResult[table] = [];
          } else {
            tablesResult[table] = Array.isArray(data) ? data : [];
          }
        } catch {
          tablesResult[table] = [];
        }
      })
    );

    // Also include latest auth user_metadata if available via admin or bearer JWT
    let authUserMeta: Record<string, any> | null = null;
    try {
      if (identity.adminDb && isValidUUID(ownerUid)) {
        const { data: adminU } = await identity.adminDb.auth.admin.getUserById(ownerUid).catch(() => ({ data: null }));
        if (adminU?.user?.user_metadata) authUserMeta = adminU.user.user_metadata;
      } else if (identity.accessToken) {
        const client = createStatelessSupabase(identity.accessToken);
        const { data: uData } = await client.auth.getUser(identity.accessToken).catch(() => ({ data: null }));
        if (uData?.user?.user_metadata) authUserMeta = uData.user.user_metadata;
      }
    } catch {
      // non-blocking metadata check
    }

    return res.json({
      success: true,
      tables: tablesResult,
      missingTables,
      authUserMeta,
      ...(identity.recoveredSession ? { recoveredSession: identity.recoveredSession } : {}),
    });
  } catch (err: any) {
    console.error('[server.ts /api/entity/hydrate error]', err);
    return res.status(500).json({ success: false, error: err?.message || 'Entity hydration failed.' });
  }
});

app.post('/api/auth/update-metadata', async (req, res) => {
  try {
    const identity = await resolveVerifiedServerIdentity(req);
    if (!identity.verified || !identity.uid) {
      return res.status(401).json({ success: false, error: 'Authentication required.' });
    }
    const rawMeta = req.body?.metadata && typeof req.body.metadata === 'object' ? { ...req.body.metadata } : {};
    for (const pf of PROTECTED_PROFILE_FIELDS) {
      delete rawMeta[pf];
    }
    if ('dob' in rawMeta && rawMeta.dob !== null && String(rawMeta.dob).trim() !== '') {
      const parsedMetaDob = parseStrictDob(rawMeta.dob);
      if (!parsedMetaDob || parsedMetaDob.age > 120) {
        return res.status(400).json({
          success: false,
          code: 'auth/invalid-dob',
          error: 'Please provide a valid date of birth (YYYY-MM-DD).',
        });
      }
      if (parsedMetaDob.age < 13) {
        return res.status(403).json({
          success: false,
          code: 'auth/underage-coppa',
          error: 'Users must be at least 13 years old.',
        });
      }
    }
    const metaAge = computeAgeFromInputs(rawMeta);
    if (metaAge !== null && (metaAge < 13 || metaAge > 120)) {
      return res.status(403).json({
        success: false,
        code: 'auth/underage-coppa',
        error: 'Users must be at least 13 years old.',
      });
    }
    if (Object.keys(rawMeta).length === 0) {
      return res.json({ success: true });
    }

    if (identity.adminDb && isValidUUID(identity.uid)) {
      const { data: existing } = await identity.adminDb.auth.admin.getUserById(identity.uid).catch(() => ({ data: null }));
      const merged = { ...(existing?.user?.user_metadata || {}), ...rawMeta };
      const { data: upd, error } = await identity.adminDb.auth.admin.updateUserById(identity.uid, {
        user_metadata: merged,
      });
      if (!error && upd?.user) {
        return res.json({ success: true, user: upd.user });
      }
    }

    const tok = identity.accessToken;
    if (tok) {
      const authRes = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
        method: 'PUT',
        headers: {
          apikey: SUPABASE_ANON_KEY,
          Authorization: `Bearer ${tok}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ data: rawMeta }),
      });
      const authJson = await authRes.json().catch(() => null);
      if (authRes.ok && authJson?.id) {
        return res.json({ success: true, user: authJson });
      }
    }

    return res.status(400).json({ success: false, error: 'Unable to sync user metadata.' });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Metadata sync failed.' });
  }
});

// ------------------------------------------------------------
// SERVER LIFECYCLE & VITE MIDDLEWARE
// ------------------------------------------------------------

async function startServer() {
  try {
    let viteInstance: any = null;
    let viteReadyPromise: Promise<any> | null = null;
    let viteInitError: any = null;

    if (!isProdRuntime) {
      viteReadyPromise = import('vite')
        .then(({ createServer: createViteServer }) =>
          createViteServer({
            server: {
              middlewareMode: true,
              hmr: false,
              ws: false,
            },
            appType: 'spa',
          })
        )
        .then((vite) => {
          viteInstance = vite;
          return vite;
        })
        .catch((err) => {
          viteInitError = err;
          console.error('[server.ts] Vite dev middleware initialization failed:', err);
          return null;
        });

      app.use(async (req, res, next) => {
        if (viteInstance) {
          return viteInstance.middlewares(req, res, next);
        }
        const vite = await viteReadyPromise;
        if (vite) {
          return vite.middlewares(req, res, next);
        }
        return next(viteInitError || new Error('Vite dev server failed to initialize'));
      });
    } else {
      const distPath = path.join(process.cwd(), 'dist');
      app.use(express.static(distPath));
      app.get('*all', (req, res) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }

    const server = app.listen(PORT, HOST, () => {
      console.log(`WASHEK server running on http://${HOST}:${PORT} with Google Gemini backend`);
    });

    server.on('error', (err: any) => {
      if (err.code === 'EADDRINUSE') {
        console.error(`[server.ts] Port ${PORT} is already in use.`);
        process.exit(1);
      } else {
        console.error('[server.ts] Server error:', err);
        process.exit(1);
      }
    });

    const shutdown = () => {
      const forceExitTimer = setTimeout(() => {
        process.exit(0);
      }, 500);
      forceExitTimer.unref();

      if (viteInstance?.close) {
        Promise.resolve(viteInstance.close()).catch(() => {});
      }
      if (typeof (server as any).closeAllConnections === 'function') {
        (server as any).closeAllConnections();
      }
      server.close(() => {
        clearTimeout(forceExitTimer);
        process.exit(0);
      });
    };
    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
  } catch (error) {
    console.error('Failed to start server:', error);
    process.exit(1);
  }
}

startServer();
