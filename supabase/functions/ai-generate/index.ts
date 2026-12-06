import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods':
    'POST, OPTIONS',
};

const OPENROUTER_URL =
  'https://openrouter.ai/api/v1/chat/completions';
const MEDIA_BUCKET =
  Deno.env.get('SUPABASE_MEDIA_BUCKET') ||
  'user-media';

/*
 * Explicit FREE fallback chain (September 2026).
 * Provider-level fallback stays enabled so each model can still
 * fail over between providers.
 */
const FREE_TEXT_MODELS = [
  'google/gemma-4-26b-a4b-it:free',
  'google/gemma-4-31b-it:free',
  'nvidia/nemotron-3-super-120b-a12b:free',
];

const FREE_VISION_MODELS = [
  'google/gemma-4-26b-a4b-it:free',
  'google/gemma-4-31b-it:free',
  'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
];

const ALLOWED_TYPES = new Set([
  'general',
  'structure',
  'microcycle',
  'live_workout',
  'live_workout_adjustment',
  'kael',
  'form_analysis',
  'progress_photo',
  'weekly_update',
  'food_scan',
  'food_barcode',
]);

const VISUAL_TYPES = new Set([
  'form_analysis',
  'progress_photo',
  'food_scan',
  'food_barcode',
]);

const STRICT_JSON_TYPES = new Set([
  'structure',
  'microcycle',
  'live_workout_adjustment',
]);

function getResponseFormat(type: string) {
  if (type === 'microcycle' || STRICT_JSON_TYPES.has(type)) {
    return { type: 'json_object' };
  }
  return null;
}

const SERVER_FEATURE_PLANS: Record<string, string> = {
  form_analysis: 'elite',
  progress_photo: 'performance',
  food_scan: 'progress',
  food_barcode: 'progress',
};

const PLAN_HIERARCHY = [
  'free',
  'progress',
  'performance',
  'elite',
];

const FULLY_ACTIVE_STATUSES = new Set([
  'active',
  'trialing',
]);

const GRACE_ELIGIBLE_STATUSES = new Set([
  'past_due',
  'unpaid',
]);

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json',
    },
  });
}

/* ============================================================
 * SUPABASE AUTH
 * ============================================================ */
function getSupabaseAnonKey() {
  const publishableKeysRaw = Deno.env.get('SUPABASE_PUBLISHABLE_KEYS');
  if (publishableKeysRaw) {
    try {
      const keys = JSON.parse(publishableKeysRaw);
      if (keys?.default) return keys.default;
    } catch {
      // Fall through.
    }
  }
  return Deno.env.get('SUPABASE_ANON_KEY') || '';
}

function getServiceRoleKey() {
  return (
    Deno.env.get('SERVICE_ROLE_KEY') ||
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ||
    ''
  );
}

async function requireUser(req: Request) {
  const authHeader = req.headers.get('Authorization');
  if (!authHeader) {
    throw new Error('Missing authorization header.');
  }
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const supabaseKey = getSupabaseAnonKey();
  if (!supabaseUrl || !supabaseKey) {
    throw new Error(
      'Supabase function authentication is not configured.'
    );
  }
  const client = createClient(supabaseUrl, supabaseKey, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data, error } = await client.auth.getUser();
  if (error || !data.user) {
    throw new Error('Not authenticated.');
  }
  return data.user;
}

/* ============================================================
 * SUBSCRIPTION AUTHORIZATION
 * ============================================================ */
function normalizePlan(value: unknown) {
  const plan = String(value || 'free').trim().toLowerCase();
  return PLAN_HIERARCHY.includes(plan) ? plan : 'free';
}

function hasRequiredPlan(userPlan: string, requiredPlan: string) {
  const userIndex = PLAN_HIERARCHY.indexOf(userPlan);
  const requiredIndex = PLAN_HIERARCHY.indexOf(requiredPlan);
  return (
    userIndex >= 0 &&
    requiredIndex >= 0 &&
    userIndex >= requiredIndex
  );
}

async function syncPlanFromStripeForAi(params: {
  userId: string;
  email?: string | null;
  profile: any;
  supabaseUrl: string;
}) {
  const stripeKey = Deno.env.get('STRIPE_SECRET_KEY') || '';
  const serviceRoleKey = getServiceRoleKey();
  if (!stripeKey) return null;

  const stripeFetch = async (path: string) => {
    const res = await fetch(`https://api.stripe.com/v1/${path}`, {
      headers: { Authorization: `Bearer ${stripeKey}` },
    });
    if (!res.ok) return null;
    return res.json().catch(() => null);
  };

  const priceIdMap: Record<string, string> = {
    'price_1TTYrbRuQpZftYKRoSyLbQ0c': 'progress',
    'price_1TTYs8RuQpZftYKR8ZzpNg7x': 'performance',
    'price_1UMu52RuQpZftYKRmxHnmglG': 'elite',
    'price_1TTYsWRuQpZftYKRKIm8V10E': 'elite',
  };
  const mapEnv = (envName: string, tier: string) => {
    const val = (Deno.env.get(envName) || '').trim();
    if (val) priceIdMap[val] = tier;
  };
  mapEnv('STRIPE_PRICE_PROGRESS', 'progress');
  mapEnv('STRIPE_PRICE_PERFORMANCE', 'performance');
  mapEnv('STRIPE_PRICE_ELITE', 'elite');

  const mapStripeSubPlan = (sub: any): string | null => {
    const metaPlan = String(sub?.metadata?.plan || '').toLowerCase().trim();
    if (PLAN_HIERARCHY.includes(metaPlan) && metaPlan !== 'free') return metaPlan;
    const priceItem = sub?.items?.data?.[0]?.price;
    const pid = priceItem?.id ? String(priceItem.id).trim() : '';
    if (pid && priceIdMap[pid]) return priceIdMap[pid];
    const amt = Number(priceItem?.unit_amount ?? 0);
    if (amt === 999) return 'progress';
    if (amt === 1799) return 'performance';
    if (amt === 3499) return 'elite';
    return null;
  };

  const cancelMs =
    params.profile?.subscription_cancelled_at &&
    (params.profile?.subscription_plan === 'free' || params.profile?.subscription_status === 'canceled')
      ? Date.parse(String(params.profile.subscription_cancelled_at)) || 0
      : 0;

  const isCreatedAfterCancel = (createdSec: unknown) => {
    const ms = Number(createdSec || 0) * 1000;
    return !(cancelMs > 0 && ms > 0 && ms <= cancelMs);
  };

  const candidateCustomerIds = new Set<string>();
  if (params.profile?.stripe_customer_id && String(params.profile.stripe_customer_id).startsWith('cus_')) {
    candidateCustomerIds.add(String(params.profile.stripe_customer_id));
  }

  const entitledSubs: any[] = [];
  if (params.profile?.stripe_subscription_id && String(params.profile.stripe_subscription_id).startsWith('sub_')) {
    const directSub = await stripeFetch(`subscriptions/${encodeURIComponent(String(params.profile.stripe_subscription_id))}`);
    const st = String(directSub?.status || '').toLowerCase().trim();
    if ((FULLY_ACTIVE_STATUSES.has(st) || GRACE_ELIGIBLE_STATUSES.has(st)) && isCreatedAfterCancel(directSub?.created)) {
      entitledSubs.push(directSub);
    }
  }

  const cleanEmail = params.email ? String(params.email).toLowerCase().trim() : '';
  if (entitledSubs.length === 0 && cleanEmail) {
    const listRes = await stripeFetch(`customers?email=${encodeURIComponent(cleanEmail)}&limit=10`);
    for (const c of listRes?.data || []) {
      if (c?.id && !c.deleted) candidateCustomerIds.add(c.id);
    }
    for (const custId of candidateCustomerIds) {
      const subsRes = await stripeFetch(`subscriptions?customer=${encodeURIComponent(custId)}&status=all&limit=10`);
      for (const s of subsRes?.data || []) {
        const st = String(s?.status || '').toLowerCase().trim();
        if ((FULLY_ACTIVE_STATUSES.has(st) || GRACE_ELIGIBLE_STATUSES.has(st)) && isCreatedAfterCancel(s?.created)) {
          entitledSubs.push(s);
        }
      }
    }
  }

  if (entitledSubs.length === 0) return null;

  let bestPlan = 'free';
  let bestStatus = 'inactive';
  let bestSub: any = null;
  for (const s of entitledSubs) {
    const mapped = mapStripeSubPlan(s);
    if (mapped && (bestPlan === 'free' || hasRequiredPlan(mapped, bestPlan))) {
      bestPlan = mapped;
      bestStatus = String(s?.status || 'active').toLowerCase().trim();
      bestSub = s;
    }
  }

  if (bestPlan === 'free' || !bestSub) return null;

  if (serviceRoleKey) {
    try {
      const admin = createClient(params.supabaseUrl, serviceRoleKey);
      const custId = typeof bestSub.customer === 'string' ? bestSub.customer : bestSub.customer?.id || null;
      const priceId = bestSub?.items?.data?.[0]?.price?.id || null;
      await admin
        .from('profiles')
        .update({
          subscription_plan: bestPlan,
          subscription_status: bestStatus,
          subscription_cancelled_at: null,
          stripe_subscription_id: bestSub.id,
          ...(custId ? { stripe_customer_id: custId } : {}),
          ...(priceId ? { stripe_price_id: priceId } : {}),
          updated_at: new Date().toISOString(),
        })
        .eq('id', params.userId);
    } catch {
      // ignore non-fatal DB sync error
    }
  }

  return { plan: bestPlan, status: bestStatus };
}

async function getUserPlan(req: Request, user: any) {
  const authHeader = req.headers.get('Authorization');
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const supabaseKey = getSupabaseAnonKey();
  if (!authHeader || !supabaseUrl || !supabaseKey) {
    throw new Error(
      'Supabase function authentication is not configured.'
    );
  }
  const client = createClient(supabaseUrl, supabaseKey, {
    global: { headers: { Authorization: authHeader } },
  });
  const serviceRoleKey = getServiceRoleKey();
  const lookupClient = serviceRoleKey ? createClient(supabaseUrl, serviceRoleKey) : client;
  const { data, error } = await lookupClient
    .from('profiles')
    .select(
      'id, email, subscription_plan, subscription_status, subscription_grace_until, subscription_cancelled_at, stripe_subscription_id, stripe_customer_id'
    )
    .eq('id', user.id)
    .maybeSingle();

  if (error) {
    console.error('[AI] PROFILE LOOKUP ERROR', {
      userId: user.id,
      message: error.message,
    });
    throw new Error('Unable to verify subscription status.');
  }

  const status = String(data?.subscription_status || '').toLowerCase();
  const graceUntil = data?.subscription_grace_until
    ? new Date(data.subscription_grace_until)
    : null;
  const withinGracePeriod =
    GRACE_ELIGIBLE_STATUSES.has(status) &&
    graceUntil !== null &&
    !Number.isNaN(graceUntil.getTime()) &&
    graceUntil.getTime() > Date.now();

  const isEntitled =
    FULLY_ACTIVE_STATUSES.has(status) || withinGracePeriod;

  const plan = normalizePlan(
    isEntitled ? data?.subscription_plan : 'free'
  );
  return { plan, status, profile: data, supabaseUrl };
}

async function enforcePlanAccess(
  req: Request,
  user: any,
  type: string,
  body: any = {}
) {
  let requiredPlan = SERVER_FEATURE_PLANS[type] || null;
  if (type === 'live_workout_adjustment') {
    const isPostWorkoutAdaptation =
      Boolean(body?.schema?.properties?.adjusted_exercises) ||
      Boolean(body?.response_json_schema?.properties?.adjusted_exercises) ||
      (typeof body?.prompt === 'string' && body.prompt.includes('POST-WORKOUT FEEDBACK'));
    requiredPlan = isPostWorkoutAdaptation ? 'progress' : 'elite';
  }

  if (!requiredPlan) {
    return { allowed: true, plan: null, requiredPlan: null };
  }

  let { plan, profile, supabaseUrl } = await getUserPlan(req, user);
  if (!hasRequiredPlan(plan, requiredPlan)) {
    const synced = await syncPlanFromStripeForAi({
      userId: user.id,
      email: user.email || profile?.email || null,
      profile,
      supabaseUrl,
    }).catch(() => null);
    if (synced?.plan && hasRequiredPlan(synced.plan, requiredPlan)) {
      plan = synced.plan;
    }
  }

  if (!hasRequiredPlan(plan, requiredPlan)) {
    return { allowed: false, plan, requiredPlan };
  }
  return { allowed: true, plan, requiredPlan };
}

/* ============================================================
 * KAEL MESSAGE QUOTA (SERVER-ENFORCED)
 * ============================================================ */
async function claimKaelMessageServerSide(req: Request, timezone?: string) {
  const authHeader = req.headers.get('Authorization');
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const supabaseKey = getSupabaseAnonKey();
  if (!authHeader || !supabaseUrl || !supabaseKey) {
    throw new Error(
      'Supabase function authentication is not configured.'
    );
  }
  const client = createClient(supabaseUrl, supabaseKey, {
    global: { headers: { Authorization: authHeader } },
  });
  let { data, error } = timezone
    ? await client.rpc('claim_kael_message', { p_timezone: timezone })
    : await client.rpc('claim_kael_message');
  if (error && error.code === 'PGRST202') {
    const fallbackRes = await client.rpc('claim_kael_message');
    data = fallbackRes.data;
    error = fallbackRes.error;
  }
  if (error) {
    console.error('[AI] KAEL QUOTA RPC ERROR', {
      message: error.message,
    });
    throw new Error(
      'Unable to verify your Kael message quota. Please try again.'
    );
  }
  return data;
}

/* ============================================================
 * STORAGE / MEDIA
 * ============================================================ */
function isHttpUrl(value: string) {
  return /^https?:\/\//i.test(value);
}
function isDataUrl(value: string) {
  return /^data:/i.test(value);
}
function looksLikeVideoUrl(value: string) {
  return /\.(mp4|mpeg|mov|webm|m4v)(\?|$)/i.test(value);
}

async function resolveStoragePath(rawValue: string, userId: string) {
  const value = String(rawValue || '').trim();
  if (!value) throw new Error('Empty media path.');

  if (isDataUrl(value)) return value;

  let bucketHint = '';
  let path = value;
  const objectMarker = '/storage/v1/object/';
  const markerIndex = path.indexOf(objectMarker);
  if (markerIndex >= 0 && !path.includes('/storage/v1/object/sign/')) {
    const afterMarker = path.slice(markerIndex + objectMarker.length);
    const parts = afterMarker.split('/');
    if (parts.length >= 3) {
      parts.shift();
      bucketHint = parts.shift() || '';
      if (parts.length > 0) {
        path = decodeURIComponent(parts.join('/').split('?')[0]);
      }
    }
  } else if (isHttpUrl(value)) {
    return value;
  }

  const expectedPrefix = `${userId}/`;
  if (!path.startsWith(expectedPrefix)) {
    throw new Error(
      'The requested media does not belong to the authenticated user.'
    );
  }

  const serviceRoleKey = getServiceRoleKey();
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  if (!serviceRoleKey || !supabaseUrl) {
    throw new Error(
      'SERVICE_ROLE_KEY is not configured for private media access.'
    );
  }

  const admin = createClient(supabaseUrl, serviceRoleKey);
  const candidateBuckets = Array.from(
    new Set([bucketHint, MEDIA_BUCKET, 'user-media', 'washek-media', 'media'].filter(Boolean))
  );

  let lastErrorMsg = '';
  for (const bucket of candidateBuckets) {
    const { data, error } = await admin.storage
      .from(bucket)
      .createSignedUrl(path, 3600);
    if (!error && data?.signedUrl) {
      return data.signedUrl;
    }
    if (error?.message) lastErrorMsg = error.message;
  }

  console.error('[AI] STORAGE SIGNED URL ERROR', {
    path,
    candidateBuckets,
    message: lastErrorMsg || 'No signed URL returned.',
  });
  throw new Error(
    `Unable to access uploaded media: ${
      lastErrorMsg || 'signed URL could not be created.'
    }`
  );
}

async function resolveAllMedia(fileUrls: unknown[], userId: string) {
  if (!Array.isArray(fileUrls)) return [];
  const limited = fileUrls
    .slice(0, 8)
    .map((value) => String(value || '').trim())
    .filter(Boolean);

  const resolved: string[] = [];
  for (const value of limited) {
    resolved.push(await resolveStoragePath(value, userId));
  }
  return resolved;
}

/* ============================================================
 * OPENROUTER MESSAGE BUILDING
 * ============================================================ */
function buildMessageContent(prompt: string, fileUrls: string[]) {
  if (!fileUrls?.length) return prompt;

  const content: Array<Record<string, unknown>> = [
    { type: 'text', text: prompt },
  ];

  for (const rawUrl of fileUrls) {
    const url = String(rawUrl || '').trim();
    if (!url) continue;
    const lower = url.toLowerCase();

    if (lower.startsWith('data:video/')) {
      content.push({ type: 'video_url', video_url: { url } });
      continue;
    }
    if (lower.startsWith('data:image/')) {
      content.push({ type: 'image_url', image_url: { url } });
      continue;
    }
    if (looksLikeVideoUrl(lower)) {
      content.push({ type: 'video_url', video_url: { url } });
      continue;
    }
    content.push({ type: 'image_url', image_url: { url } });
  }
  return content;
}

/* ============================================================
 * RESPONSE PARSING
 * ============================================================ */
function extractText(responseJson: any) {
  const message = responseJson?.choices?.[0]?.message;
  const content = message?.content;
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        return part?.text || part?.content || '';
      })
      .join('')
      .trim();
  }
  return '';
}

function stripMarkdownCodeFence(value: string) {
  return String(value || '')
    .replace(/^\uFEFF/, '')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

/*
 * Defensive JSON recovery for free models.
 *
 * Free models frequently return one of these defective shapes:
 *
 *   {\n
 *   {
 *     "microcycle": { ... }
 *   }
 *
 *   {{ "microcycle": { ... } }}
 *
 *   Some prose then { "microcycle": { ... } }
 *
 * This parser:
 * 1. Tries normal JSON.parse
 * 2. Strips a single extra outer brace pair
 * 3. Finds every balanced {...} object and prefers the one
 *    that actually contains a "microcycle" key
 * 4. Falls back to the longest balanced object
 */
function tryParseJson(value: string) {
  let cleaned = stripMarkdownCodeFence(value);
  if (!cleaned) return null;

  // Normalise common leading/trailing junk that free models add.
  cleaned = cleaned
    .replace(/^\s*\{\s*\{\s*/, '{') // leading {{\n  or {\n{
    .replace(/\s*\}\s*\}\s*$/, '}') // trailing }}
    .replace(/,\s*([}\]])/g, '$1')
    .trim();

  // 1. Straight parse.
  try {
    return JSON.parse(cleaned);
  } catch {
    // continue
  }

  // 2. Exact {{ ... }} recovery (after the normalisation above this is rare).
  if (cleaned.startsWith('{{') && cleaned.endsWith('}}')) {
    try {
      return JSON.parse(cleaned.slice(1, -1).trim());
    } catch {
      // continue
    }
  }

  // 3. Collect every balanced JSON object.
  const candidates: string[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < cleaned.length; i += 1) {
    const char = cleaned[i];
    if (inString) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (char === '\\') {
        escaped = true;
        continue;
      }
      if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === '{') {
      if (depth === 0) start = i;
      depth += 1;
      continue;
    }
    if (char === '}') {
      if (depth > 0) depth -= 1;
      if (depth === 0 && start >= 0) {
        candidates.push(cleaned.slice(start, i + 1));
        start = -1;
      }
    }
  }

  // Prefer objects that look like our microcycle payload.
  const scored = candidates
    .map((c) => {
      try {
        const obj = JSON.parse(c);
        const hasMicrocycle =
          obj &&
          typeof obj === 'object' &&
          obj.microcycle &&
          Array.isArray(obj.microcycle.days);
        return {
          raw: c,
          obj,
          score: hasMicrocycle ? 2 : 1,
          len: c.length,
        };
      } catch {
        return null;
      }
    })
    .filter(Boolean) as Array<{
    raw: string;
    obj: any;
    score: number;
    len: number;
  }>;

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return b.len - a.len;
  });

  if (scored.length > 0) {
    return scored[0].obj;
  }

  // 4. Last-ditch: second opening brace → last closing brace
  const firstBrace = cleaned.indexOf('{');
  const secondBrace =
    firstBrace >= 0 ? cleaned.indexOf('{', firstBrace + 1) : -1;
  const lastBrace = cleaned.lastIndexOf('}');
  if (secondBrace >= 0 && lastBrace > secondBrace) {
    try {
      return JSON.parse(cleaned.slice(secondBrace, lastBrace + 1));
    } catch {
      // check array below
    }
  }

  const firstBracket = cleaned.indexOf('[');
  const lastBracket = cleaned.lastIndexOf(']');
  if (firstBracket >= 0 && lastBracket > firstBracket) {
    try {
      return JSON.parse(cleaned.slice(firstBracket, lastBracket + 1));
    } catch {
      // no recoverable JSON
    }
  }

  return null;
}

/* ============================================================
 * MODEL SELECTION
 * ============================================================ */
function getModelsForRequest(type: string, hasMedia: boolean) {
  if (hasMedia || VISUAL_TYPES.has(type)) {
    return FREE_VISION_MODELS;
  }
  return FREE_TEXT_MODELS;
}

function getRetryBudget(type: string, hasMedia: boolean) {
  if (type === 'microcycle') {
    return {
      maxAttempts: 2,
      perAttemptMs: 65000,
      abortMs: 60000,
      sleepMs: 2000,
    };
  }
  if (hasMedia) {
    return {
      maxAttempts: 3,
      perAttemptMs: 20000,
      abortMs: 16000,
      sleepMs: 2000,
    };
  }
  return {
    maxAttempts: 4,
    perAttemptMs: 20000,
    abortMs: 16000,
    sleepMs: 2000,
  };
}

/* ============================================================
 * OPENROUTER ERROR HELPERS
 * ============================================================ */
function getErrorMessage(raw: any, fallback: string) {
  const message = raw?.error?.message || raw?.message || raw?.error;
  if (typeof message === 'string') return message;
  return fallback;
}

function shouldRetryStatus(status: number) {
  return (
    status === 408 ||
    status === 409 ||
    status === 425 ||
    status === 429 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504
  );
}

function sleep(milliseconds: number) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function withDeadline<T>(
  promise: Promise<T>,
  ms: number,
  label: string
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const timeoutError = new Error(`${label} timed out.`);
      (timeoutError as any).status = 504;
      reject(timeoutError);
    }, ms);

    promise
      .then((value) => {
        clearTimeout(timer);
        resolve(value);
      })
      .catch((error) => {
        clearTimeout(timer);
        reject(error);
      });
  });
}

/* ============================================================
 * GOOGLE GEMINI & OPENROUTER REQUESTS
 * ============================================================ */
async function callGoogleGemini(
  apiKey: string,
  type: string,
  prompt: string,
  fileUrls: string[]
) {
  const parts: Array<Record<string, unknown>> = [];

  for (const rawUrl of fileUrls) {
    const url = String(rawUrl || '').trim();
    if (!url) continue;

    if (url.startsWith('data:')) {
      const match = url.match(/^data:([^;,]*)(?:;[^,]*)?;base64,(.+)$/i);
      if (match && match[2]) {
        const mime = match[1] && match[1].includes('/') ? match[1] : 'image/jpeg';
        parts.push({
          inlineData: {
            mimeType: mime,
            data: match[2],
          },
        });
      }
    } else if (url.startsWith('http://') || url.startsWith('https://')) {
      try {
        const res = await fetch(url);
        if (res.ok) {
          const buffer = await res.arrayBuffer();
          const bytes = new Uint8Array(buffer);
          let binary = '';
          const chunkSize = 0x8000;
          for (let i = 0; i < bytes.length; i += chunkSize) {
            binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
          }
          const base64 = btoa(binary);
          const mimeType = res.headers.get('content-type') || 'image/jpeg';
          parts.push({
            inlineData: {
              mimeType,
              data: base64,
            },
          });
        }
      } catch (fetchErr) {
        console.warn('[Gemini Edge] Image fetch error:', fetchErr);
      }
    }
  }

  parts.push({ text: prompt });

  const isJson =
    STRICT_JSON_TYPES.has(type) ||
    type === 'microcycle' ||
    type === 'live_workout_adjustment' ||
    type === 'form_analysis' ||
    type === 'food_scan' ||
    type === 'food_barcode' ||
    type === 'progress_photo' ||
    type === 'weekly_update';

  const body: Record<string, unknown> = {
    contents: [{ parts }],
    generationConfig: isJson ? { responseMimeType: 'application/json' } : {},
  };

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent?key=${apiKey}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    }
  );

  const raw = await response.json();
  if (!response.ok) {
    throw new Error(raw?.error?.message || `Google Gemini request failed with status ${response.status}`);
  }

  const candidateParts = raw?.candidates?.[0]?.content?.parts || [];
  const outputText = Array.isArray(candidateParts)
    ? candidateParts
        .filter((p: any) => !p?.thought && typeof p?.text === 'string')
        .map((p: any) => p.text)
        .join('')
        .trim()
    : '';
  return {
    outputText,
    model: 'gemini-3.1-flash-lite',
    usage: raw?.usageMetadata || null,
  };
}

async function callOpenRouter(
  apiKey: string,
  models: string[],
  type: string,
  prompt: string,
  fileUrls: string[],
  abortMs: number = 16000
) {
  const hasMedia = fileUrls.length > 0;
  const responseFormat = hasMedia ? null : getResponseFormat(type);
  const content = buildMessageContent(prompt, fileUrls);

  const messages: Array<Record<string, unknown>> = [];
  if (responseFormat) {
    messages.push({
      role: 'system',
      content:
        'Respond with a single valid JSON object and nothing else — no prose, no markdown code fences.',
    });
  }
  messages.push({
    role: 'user',
    content,
  });

  const payload: Record<string, unknown> = {
    models,
    messages,
    stream: false,
    temperature: 0.2,
    ...(responseFormat ? { response_format: responseFormat } : {}),
    max_tokens:
      type === 'microcycle'
        ? 8000
        : type === 'structure'
          ? 2500
          : type === 'form_analysis'
            ? 3000
            : type === 'food_scan'
              ? 2500
              : type === 'progress_photo'
                ? 2500
                : 4000,
    provider: {
      allow_fallbacks: true,
    },
  };

  console.log('[AI] Trying OpenRouter FREE model fallback chain', {
    type,
    models,
    mediaCount: fileUrls.length,
  });

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), abortMs);

  let response: Response;
  try {
    response = await fetch(OPENROUTER_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'HTTP-Referer':
          Deno.env.get('OPENROUTER_SITE_URL') ||
          'https://washekfitness.com',
        'X-OpenRouter-Title':
          Deno.env.get('OPENROUTER_SITE_NAME') || 'WASHEK',
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } catch (error) {
    const aborted = (error as any)?.name === 'AbortError';
    const timeoutError = new Error(
      aborted
        ? 'OpenRouter request timed out.'
        : error instanceof Error
          ? error.message
          : 'OpenRouter request failed.'
    );
    (timeoutError as any).status = aborted ? 504 : 502;
    throw timeoutError;
  } finally {
    clearTimeout(timeout);
  }

  const raw = await response.json().catch(() => ({}));

  if (!response.ok) {
    console.error('[AI] OpenRouter error:', {
      type,
      models,
      status: response.status,
      error: raw,
    });
    const error = new Error(
      getErrorMessage(
        raw,
        `OpenRouter request failed with status ${response.status}.`
      )
    );
    (error as any).status = response.status;
    (error as any).raw = raw;
    throw error;
  }

  const outputText = extractText(raw);
  if (!outputText) {
    const error = new Error('OpenRouter returned no assistant content.');
    (error as any).status = 502;
    throw error;
  }

  console.log('[AI] OpenRouter success', {
    type,
    model: raw?.model || models[0],
    requestedModels: models,
    usage: raw?.usage || null,
  });

  return {
    outputText,
    model: raw?.model || models[0],
    usage: raw?.usage || null,
  };
}

/* ============================================================
 * MAIN FUNCTION
 * ============================================================ */
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const user = await requireUser(req);
    const body = await req.json();
    const type = String(body?.type || 'general');
    const prompt = String(body?.prompt || '').trim();
    const rawFileUrls = Array.isArray(body?.file_urls)
      ? body.file_urls
      : [];

    if (!ALLOWED_TYPES.has(type)) {
      return json(
        {
          success: false,
          error: `Unsupported AI request type: ${type}`,
        },
        400
      );
    }
    if (!prompt) {
      return json(
        {
          success: false,
          error: 'Missing prompt.',
        },
        400
      );
    }

    /* --------------------------------------------------------
     * PLAN ACCESS
     * ------------------------------------------------------ */
    const access = await enforcePlanAccess(req, user, type, body);
    if (!access.allowed) {
      console.warn('[AI] PLAN DENIED', {
        userId: user.id,
        type,
        currentPlan: access.plan,
        requiredPlan: access.requiredPlan,
      });
      return json(
        {
          success: false,
          error: `This AI feature requires the ${access.requiredPlan} plan.`,
          error_code: 'FEATURE_REQUIRES_PLAN',
          current_plan: access.plan,
          required_plan: access.requiredPlan,
          type,
        },
        403
      );
    }

    /* --------------------------------------------------------
     * KAEL MESSAGE QUOTA
     * ------------------------------------------------------ */
    let kaelQuota: any = null;
    if (type === 'kael') {
      const reqTz = String(
        req.headers.get('x-timezone') || (body as any)?.timezone || ''
      ).trim() || undefined;
      try {
        kaelQuota = await claimKaelMessageServerSide(req, reqTz);
      } catch (quotaError) {
        console.error('[AI] KAEL QUOTA ERROR', {
          userId: user.id,
          error:
            quotaError instanceof Error
              ? quotaError.message
              : quotaError,
        });
        return json(
          {
            success: false,
            error:
              quotaError instanceof Error
                ? quotaError.message
                : 'Unable to verify your Kael message quota.',
            error_code: 'KAEL_QUOTA_ERROR',
          },
          500
        );
      }
      if (!kaelQuota?.allowed) {
        console.warn('[AI] KAEL LIMIT REACHED', {
          userId: user.id,
          quota: kaelQuota,
        });
        return json(
          {
            success: false,
            error: 'You have reached your monthly Kael message limit.',
            error_code: 'KAEL_LIMIT_REACHED',
            quota: kaelQuota,
            type,
          },
          429
        );
      }
    }

    /* --------------------------------------------------------
     * AI PROVIDER & KEY
     * ------------------------------------------------------ */
    const geminiKey =
      Deno.env.get('GEMINI_API_KEY') ||
      Deno.env.get('GOOGLE_API_KEY');
    const openrouterKey = Deno.env.get('OPENROUTER_API_KEY');

    if (!geminiKey && !openrouterKey) {
      return json(
        {
          success: false,
          error: 'GEMINI_API_KEY is not configured.',
        },
        500
      );
    }

    /* --------------------------------------------------------
     * RESOLVE PRIVATE MEDIA
     * ------------------------------------------------------ */
    let fileUrls: string[] = [];
    if (rawFileUrls.length) {
      try {
        fileUrls = await resolveAllMedia(rawFileUrls, user.id);
      } catch (mediaError) {
        console.error('[AI] MEDIA RESOLUTION ERROR', {
          userId: user.id,
          type,
          error: mediaError,
        });
        return json(
          {
            success: false,
            error:
              mediaError instanceof Error
                ? mediaError.message
                : 'Unable to access uploaded media.',
            error_code: 'MEDIA_ACCESS_ERROR',
          },
          400
        );
      }
    }

    const hasMedia = fileUrls.length > 0;

    /* --------------------------------------------------------
     * MODEL + RETRIES
     * ------------------------------------------------------ */
    const models = getModelsForRequest(type, hasMedia);
    const failures: Array<Record<string, unknown>> = [];

    const { maxAttempts, perAttemptMs, abortMs, sleepMs } =
      getRetryBudget(type, hasMedia);

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        const result = await withDeadline(
          geminiKey
            ? callGoogleGemini(geminiKey, type, prompt, fileUrls)
            : callOpenRouter(
                openrouterKey!,
                models,
                type,
                prompt,
                fileUrls,
                abortMs
              ),
          perAttemptMs,
          geminiKey ? 'Google Gemini request' : 'OpenRouter request'
        );

        const parsed = tryParseJson(result.outputText);

        if (type === 'microcycle') {
          if (
            !parsed ||
            typeof parsed !== 'object' ||
            !(parsed as any).microcycle ||
            !Array.isArray((parsed as any).microcycle.days) ||
            (parsed as any).microcycle.days.length === 0
          ) {
            console.error(
              '[AI] Expected valid microcycle JSON but received an invalid structured response',
              {
                userId: user.id,
                type,
                outputSnippet: result.outputText.slice(0, 2000),
              }
            );
            const structuredError = new Error(
              'The AI returned an invalid workout structure. Please try again.'
            );
            (structuredError as any).status = 502;
            throw structuredError;
          }
        }

        return json(
          {
            success: true,
            result: parsed ?? result.outputText,
            type,
            model: result.model,
            usage: result.usage,
            quota: kaelQuota,
          },
          200
        );
      } catch (error) {
        const status = Number((error as any)?.status || 0);
        const message =
          error instanceof Error
            ? error.message
            : 'Unknown OpenRouter error.';

        failures.push({
          attempt: attempt + 1,
          models,
          status,
          message,
        });

        console.warn('[AI] Free model attempt failed', {
          type,
          attempt: attempt + 1,
          models,
          status,
          message,
        });

        if (status && !shouldRetryStatus(status)) {
          break;
        }
      }

      if (attempt < maxAttempts - 1) {
        await sleep(sleepMs);
      }
    }

    console.error(
      '[AI] All free OpenRouter model fallback attempts failed',
      {
        type,
        userId: user.id,
        failures,
      }
    );

    return json(
      {
        success: false,
        error:
          'The free AI service is temporarily unavailable. Please try again shortly.',
        error_code: 'FREE_AI_UNAVAILABLE',
        type,
        attempts: failures,
      },
      503
    );
  } catch (error) {
    console.error('[AI] Edge function error:', error);
    return json(
      {
        success: false,
        error:
          error instanceof Error
            ? error.message
            : 'AI request failed.',
      },
      500
    );
  }
});
