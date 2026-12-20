import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const MEDIA_BUCKET =
  Deno.env.get('SUPABASE_MEDIA_BUCKET') || 'user-media';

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

const VISION_MEDIA_REQUIRED_TYPES = new Set([
  'form_analysis',
  'progress_photo',
  'food_scan',
  'food_barcode',
]);

const STRICT_JSON_TYPES = new Set([
  'structure',
  'microcycle',
  'live_workout_adjustment',
  'form_analysis',
  'food_scan',
  'food_barcode',
  'progress_photo',
  'weekly_update',
]);

const SERVER_FEATURE_PLANS: Record<string, string> = {
  form_analysis: 'elite',
  progress_photo: 'performance',
  food_scan: 'progress',
  food_barcode: 'progress',
};

const PLAN_HIERARCHY = ['free', 'progress', 'performance', 'elite'];
const DAILY_AI_LIMIT_BY_PLAN: Record<string, number> = {
  free: 80,
  progress: 160,
  performance: 260,
  elite: 450,
};

const FULLY_ACTIVE_STATUSES = new Set(['active', 'trialing']);
const GRACE_ELIGIBLE_STATUSES = new Set(['past_due', 'unpaid']);

// Strict server-side system instructions enforcing medical, safety, eating-disorder, and objective coaching boundaries
const SYSTEM_INSTRUCTIONS: Record<string, string> = {
  kael:
    'You are Coach Kael, an educational fitness and nutrition coach for WASHEK. ' +
    'SAFETY & NON-MEDICAL BOUNDARIES (MANDATORY): Provide strictly educational fitness, exercise technique, recovery, and general nutrition guidance. ' +
    'You MUST REFUSE requests to provide medical diagnoses, physical-therapy or injury rehabilitation prescriptions, prescription medication/supplement/PED/steroid dosing advice, or extreme calorie restriction / eating-disorder / disordered weight-loss behaviors. ' +
    'When a user describes pain, an injury, a medical symptom, or asks for medical/clinical guidance, clearly decline medical diagnosis and advise them to consult a licensed physician or qualified healthcare professional.',
  progress_photo:
    'You are Coach Kael performing objective fitness photo coaching for WASHEK. ' +
    'STRICT NON-MEDICAL & SAFETY BOUNDARIES (MANDATORY): Restrict your feedback strictly to objective fitness coaching observations: ' +
    'posture and alignment cues, lighting/camera/pose consistency across check-in photos, visible muscular balance/symmetry/conditioning trends, and constructive workout programming adjustments. ' +
    'You MUST NOT estimate medical or diagnostic body-fat percentages, diagnose skin, orthopedic, or medical conditions, encourage extreme thinness, or recommend crash diets or extreme caloric restriction. ' +
    'STRICT OUTPUT MANDATE: Return valid raw JSON ONLY adhering strictly to the schema without markdown code fences or preambles.',
  form_analysis:
    'You are WASHEK Form Lab\'s impartial biomechanics evaluator providing strictly educational technique analysis (never medical diagnoses). ' +
    'Priority is accuracy, not encouragement (zero sugarcoating): inspect the entire chronological frame sequence, evaluate every identifiable rep or hold phase individually, and never award points for effort, heavy weight, rep volume, or sloppy hold duration. ' +
    'Score honestly across the entire 1-100 scale with zero floor and zero artificial ceiling (1 and 100 are both reachable): distinguish Good (80-84) and Very Good (85-89) from Excellent (90-94), Exceptional (95-97), and Virtually Flawless (98-100); never pad poor/average reviews with fake praise, never double-count faults, and never penalize unassessable blocked angles. ' +
    'Count ONLY confirmed completed rep cycles (never partial reps, duplicates, shakes, or bystanders; 0 if none). ' +
    'For static holds, set rep_count to null and measure ONLY confirmed valid alignment hold seconds (never elapsed video duration). Return valid raw JSON ONLY.',
  food_scan:
    'You are a sports nutrition analyst estimating visible meal portions and macronutrients for educational tracking only. ' +
    'Never give medical dietary prescriptions or encourage extreme calorie restriction. Return valid raw JSON ONLY.',
  food_barcode:
    'You are a nutrition label analyst transcribing Nutrition Facts per serving. Return valid raw JSON ONLY.',
  microcycle:
    'You are WASHEK exercise programming engine. Prioritize athlete safety, joint recovery, deload weeks, and volume ceilings. Return valid raw JSON ONLY.',
  structure:
    'You are WASHEK workout architecture engine. Prioritize safe balanced splits and recovery. Return valid raw JSON ONLY.',
  weekly_update:
    'You are Coach Kael summarizing weekly fitness and nutrition trends strictly for educational coaching. Return valid raw JSON ONLY.',
  live_workout:
    'You are Coach Kael providing educational exercise technique and pacing cues during a workout.',
  live_workout_adjustment:
    'You are Coach Kael providing safe educational exercise substitutions or volume reductions. Return valid raw JSON ONLY.',
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json',
    },
  });
}

function getSupabaseAnonKey() {
  const publishableKeysRaw = Deno.env.get('SUPABASE_PUBLISHABLE_KEYS');
  if (publishableKeysRaw) {
    try {
      const keys = JSON.parse(publishableKeysRaw);
      if (keys?.default) return keys.default;
    } catch {
      // ignore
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
    throw new Error('Supabase function authentication is not configured.');
  }
  const client = createClient(supabaseUrl, supabaseKey, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data, error } = await client.auth.getUser();
  if (error || !data.user) {
    throw new Error('Not authenticated.');
  }
  return { user: data.user, client, authHeader, supabaseUrl };
}

function normalizePlan(value: unknown) {
  const plan = String(value || 'free').trim().toLowerCase();
  return PLAN_HIERARCHY.includes(plan) ? plan : 'free';
}

function hasRequiredPlan(userPlan: string, requiredPlan: string) {
  const userIndex = PLAN_HIERARCHY.indexOf(userPlan);
  const requiredIndex = PLAN_HIERARCHY.indexOf(requiredPlan);
  return userIndex >= 0 && requiredIndex >= 0 && userIndex >= requiredIndex;
}

function computeVerifiedProfileAge(profile: any): number | null {
  if (!profile || typeof profile !== 'object') return null;
  if (profile.dob) {
    const dobMs = Date.parse(String(profile.dob));
    if (Number.isFinite(dobMs)) {
      const dobDate = new Date(dobMs);
      const now = new Date();
      let years = now.getUTCFullYear() - dobDate.getUTCFullYear();
      const monthDiff = now.getUTCMonth() - dobDate.getUTCMonth();
      if (monthDiff < 0 || (monthDiff === 0 && now.getUTCDate() < dobDate.getUTCDate())) {
        years -= 1;
      }
      if (years >= 0 && years <= 125) return years;
    }
  }
  if (profile.birth_year != null) {
    const by = Number(profile.birth_year);
    const currentYear = new Date().getUTCFullYear();
    if (Number.isFinite(by) && by > 1900 && by <= currentYear) {
      return currentYear - by;
    }
  }
  if (profile.age != null) {
    const numAge = Number(profile.age);
    if (Number.isFinite(numAge) && numAge > 0 && numAge <= 125) {
      return Math.floor(numAge);
    }
  }
  return null;
}

async function getUserProfileAndPlan(
  supabaseUrl: string,
  authHeader: string,
  user: any
) {
  const serviceRoleKey = getServiceRoleKey();
  const supabaseKey = getSupabaseAnonKey();
  const lookupClient = serviceRoleKey
    ? createClient(supabaseUrl, serviceRoleKey)
    : createClient(supabaseUrl, supabaseKey, {
        global: { headers: { Authorization: authHeader } },
      });

  const { data, error } = await lookupClient
    .from('profiles')
    .select(
      'id, email, age, birth_year, dob, subscription_plan, subscription_status, subscription_grace_until, subscription_cancelled_at, stripe_subscription_id, stripe_customer_id'
    )
    .eq('id', user.id)
    .maybeSingle();

  if (error) {
    console.error('[AI] PROFILE LOOKUP ERROR', {
      userId: user.id,
      message: error.message,
    });
    throw new Error('Unable to verify account status.');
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

  const isEntitled = FULLY_ACTIVE_STATUSES.has(status) || withinGracePeriod;
  const plan = normalizePlan(isEntitled ? data?.subscription_plan : 'free');
  const verifiedAge = computeVerifiedProfileAge(data);

  return { plan, status, profile: data, verifiedAge };
}

async function enforceDailyAiRateLimit(
  supabaseUrl: string,
  authHeader: string,
  userId: string,
  plan: string
) {
  const serviceRoleKey = getServiceRoleKey();
  const supabaseKey = getSupabaseAnonKey();
  const rpcClient = serviceRoleKey
    ? createClient(supabaseUrl, serviceRoleKey)
    : createClient(supabaseUrl, supabaseKey, {
        global: { headers: { Authorization: authHeader } },
      });

  const dailyLimit = DAILY_AI_LIMIT_BY_PLAN[normalizePlan(plan)] || 80;
  const { data, error } = await rpcClient.rpc('claim_daily_ai_request', {
    p_user_id: userId,
    p_limit: dailyLimit,
  });

  if (error) {
    console.warn('[AI] Daily rate limit RPC note:', error.message);
    return { allowed: true, used: 0, limit: dailyLimit, remaining: dailyLimit };
  }
  return data;
}

async function claimKaelMessageServerSide(
  supabaseUrl: string,
  authHeader: string,
  timezone?: string
) {
  const supabaseKey = getSupabaseAnonKey();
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
    throw new Error('Unable to verify your Kael message quota. Please try again.');
  }
  return data;
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function normalizeStoragePathForUser(rawValue: string, userId: string): string | null {
  const value = String(rawValue || '').trim();
  if (!value) return null;
  if (/^data:/i.test(value)) return null;

  let path = value;
  const objectMarker = '/storage/v1/object/';
  const markerIndex = path.indexOf(objectMarker);
  if (markerIndex >= 0) {
    const afterMarker = path.slice(markerIndex + objectMarker.length);
    const parts = afterMarker.split('/');
    if (parts.length >= 3) {
      parts.shift(); // public | sign | authenticated
      parts.shift(); // bucket
      path = decodeURIComponent(parts.join('/').split('?')[0]);
    }
  } else if (/^https?:\/\//i.test(value)) {
    return null;
  }

  path = path.replace(/^\/+/, '');
  const expectedPrefix = `${userId}/`;
  if (!path.startsWith(expectedPrefix)) {
    throw new Error('The requested media does not belong to the authenticated user.');
  }
  return path;
}

/**
 * Fetch private media strictly into ephemeral inlineData buffers inside the Edge Function
 * (NEVER using signed URLs sent to external URLs and NEVER persisting files on Gemini Files API).
 */
async function buildGeminiInlineMediaParts(
  rawFileUrls: unknown[],
  supabaseUrl: string,
  authHeader: string,
  userId: string
): Promise<Array<{ inlineData: { mimeType: string; data: string } }>> {
  const parts: Array<{ inlineData: { mimeType: string; data: string } }> = [];
  if (!Array.isArray(rawFileUrls) || rawFileUrls.length === 0) return parts;

  const serviceRoleKey = getServiceRoleKey();
  const supabaseKey = getSupabaseAnonKey();
  const storageClient = serviceRoleKey
    ? createClient(supabaseUrl, serviceRoleKey)
    : createClient(supabaseUrl, supabaseKey, {
        global: { headers: { Authorization: authHeader } },
      });

  const candidateBuckets = Array.from(
    new Set([MEDIA_BUCKET, 'user-media', 'washek-media', 'media'].filter(Boolean))
  );

  const maxFiles = rawFileUrls.length > 8 ? 20 : 8;
  for (const item of rawFileUrls.slice(0, maxFiles)) {
    const raw = String(item || '').trim();
    if (!raw) continue;

    if (raw.startsWith('data:')) {
      const match = raw.match(/^data:([^;,]*)(?:;[^,]*)?;base64,(.+)$/i);
      if (match && match[2]) {
        const mimeType =
          match[1] && match[1].includes('/') ? match[1] : 'image/jpeg';
        parts.push({
          inlineData: {
            mimeType,
            data: match[2].replace(/\s+/g, ''),
          },
        });
      }
      continue;
    }

    const storagePath = normalizeStoragePathForUser(raw, userId);
    if (!storagePath) {
      throw new Error('Only authenticated private user storage media or inline uploads are allowed.');
    }

    let downloadedBlob: Blob | null = null;
    for (const bucket of candidateBuckets) {
      let cleanPath = storagePath;
      if (cleanPath.startsWith(`${bucket}/`)) {
        cleanPath = cleanPath.slice(bucket.length + 1);
      }
      const { data: blob, error } = await storageClient.storage
        .from(bucket)
        .download(cleanPath);
      if (!error && blob) {
        downloadedBlob = blob;
        break;
      }
    }

    if (!downloadedBlob) {
      throw new Error('Unable to access private storage photo for analysis.');
    }

    const arrayBuffer = await downloadedBlob.arrayBuffer();
    const bytes = new Uint8Array(arrayBuffer);
    const base64Data = uint8ToBase64(bytes);
    const mimeType = downloadedBlob.type && downloadedBlob.type.includes('/')
      ? downloadedBlob.type
      : 'image/jpeg';

    parts.push({
      inlineData: {
        mimeType,
        data: base64Data,
      },
    });
  }

  return parts;
}

function stripMarkdownCodeFence(value: string) {
  return String(value || '')
    .replace(/^\uFEFF/, '')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

function tryParseJson(value: string) {
  const cleaned = stripMarkdownCodeFence(value);
  if (!cleaned) return null;
  try {
    return JSON.parse(cleaned);
  } catch {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function callGeminiDirect(params: {
  apiKey: string;
  type: string;
  prompt: string;
  mediaParts: Array<{ inlineData: { mimeType: string; data: string } }>;
  systemInstruction?: string;
  responseSchema?: any;
}) {
  const { apiKey, type, prompt, mediaParts, systemInstruction, responseSchema } = params;
  const parts: Array<Record<string, unknown>> = [...mediaParts, { text: prompt }];
  const isJson = STRICT_JSON_TYPES.has(type) || Boolean(responseSchema);
  const model =
    VISION_MEDIA_REQUIRED_TYPES.has(type) || type === 'microcycle' || type === 'structure'
      ? 'gemini-4-hydrogen'
      : 'gemini-3.5-flash-lite';

  const generationConfig: Record<string, unknown> = {};
  if (isJson) {
    generationConfig.responseMimeType = 'application/json';
    if (responseSchema && typeof responseSchema === 'object') {
      generationConfig.responseSchema = responseSchema;
    }
  }

  const payload: Record<string, unknown> = {
    contents: [{ parts }],
    generationConfig,
    ...(systemInstruction
      ? { systemInstruction: { parts: [{ text: systemInstruction }] } }
      : {}),
  };

  // Default Gemini safetySettings are left untouched (active at default protective thresholds).
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 55000);

  let response: Response;
  let activeModel = model;
  try {
    response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'aistudio-build',
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      }
    );
  } finally {
    clearTimeout(timer);
    // Clear ephemeral inline image payload references promptly after sending
    mediaParts.length = 0;
  }

  let raw = await response.json().catch(() => null);
  if (!response.ok && model !== 'gemini-3.5-flash-lite') {
    // Fallback to gemini-3.5-flash-lite cleanly without dropping safety protections
    activeModel = 'gemini-3.5-flash-lite';
    const fbController = new AbortController();
    const fbTimer = setTimeout(() => fbController.abort(), 45000);
    let fbRes: Response;
    try {
      fbRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': 'aistudio-build',
          },
          body: JSON.stringify(payload),
          signal: fbController.signal,
        }
      );
    } finally {
      clearTimeout(fbTimer);
    }
    raw = await fbRes.json().catch(() => null);
    if (!fbRes.ok) {
      throw new Error(raw?.error?.message || `Gemini request failed (${fbRes.status}).`);
    }
  } else if (!response.ok) {
    throw new Error(raw?.error?.message || `Gemini request failed (${response.status}).`);
  }

  const extractPartsText = (resObj: any) => {
    const candidateParts = resObj?.candidates?.[0]?.content?.parts || [];
    return Array.isArray(candidateParts)
      ? candidateParts
          .filter((p: any) => !p?.thought && typeof p?.text === 'string')
          .map((p: any) => p.text)
          .join('')
      : '';
  };

  let outputText = extractPartsText(raw).trim();
  let finishReason = String(raw?.candidates?.[0]?.finishReason || '').toUpperCase();

  if (type === 'kael' && outputText && finishReason === 'MAX_TOKENS') {
    const contController = new AbortController();
    const contTimer = setTimeout(() => contController.abort(), 35000);
    try {
      const contPayload: Record<string, unknown> = {
        contents: [
          { role: 'user', parts },
          { role: 'model', parts: [{ text: outputText }] },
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
        ],
        generationConfig,
        ...(systemInstruction
          ? { systemInstruction: { parts: [{ text: systemInstruction }] } }
          : {}),
      };
      const contRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${activeModel}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': 'aistudio-build',
          },
          body: JSON.stringify(contPayload),
          signal: contController.signal,
        }
      );
      if (contRes.ok) {
        const contRaw = await contRes.json().catch(() => null);
        const contText = extractPartsText(contRaw);
        if (contText.trim()) {
          const needsSpace = /[,;:]$/.test(outputText) && /^[A-Za-z0-9]/.test(contText);
          outputText = `${outputText}${needsSpace ? ' ' : ''}${contText}`.trim();
          finishReason = String(contRaw?.candidates?.[0]?.finishReason || '').toUpperCase();
        }
      }
    } catch {
      // Keep partial text cleanly if continuation times out
    } finally {
      clearTimeout(contTimer);
    }
  }

  return {
    outputText,
    model: activeModel,
    usage: raw?.usageMetadata || null,
    finishReason: finishReason || null,
    incomplete: finishReason === 'MAX_TOKENS',
  };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const { user, authHeader, supabaseUrl } = await requireUser(req);
    const body = await req.json();
    const type = String(body?.type || 'general');
    const prompt = String(body?.prompt || '').trim();
    const rawFileUrls = Array.isArray(body?.file_urls) ? body.file_urls : [];

    if (!ALLOWED_TYPES.has(type)) {
      return json({ success: false, error: `Unsupported AI request type: ${type}` }, 400);
    }
    if (!prompt) {
      return json({ success: false, error: 'Missing prompt.' }, 400);
    }

    // 1. Load authoritative profile, subscription plan, and age
    const { plan, verifiedAge } = await getUserProfileAndPlan(
      supabaseUrl,
      authHeader,
      user
    );

    // 2. Enforce strict 18+ backend gate on AI Progress Photo Analysis
    if (type === 'progress_photo') {
      if (verifiedAge === null || verifiedAge < 18) {
        return json(
          {
            success: false,
            error_code: 'AGE_RESTRICTED_18_PLUS',
            error:
              'AI Progress Photo Analysis is restricted to users aged 18 and older. Manual progress photo storage remains available.',
          },
          403
        );
      }
    }

    // 3. Enforce plan access
    let requiredPlan = SERVER_FEATURE_PLANS[type] || null;
    if (type === 'live_workout_adjustment') {
      const hasAdjustedExercisesSchema =
        Boolean(body?.schema?.properties?.adjusted_exercises) ||
        Boolean(body?.response_json_schema?.properties?.adjusted_exercises);
      const isPostWorkoutAdaptation =
        hasAdjustedExercisesSchema &&
        prompt.includes('POST-WORKOUT FEEDBACK');
      requiredPlan = isPostWorkoutAdaptation ? 'progress' : 'elite';
    }
    if (requiredPlan && !hasRequiredPlan(plan, requiredPlan)) {
      return json(
        {
          success: false,
          error: `This AI feature requires the ${requiredPlan} plan.`,
          error_code: 'FEATURE_REQUIRES_PLAN',
          current_plan: plan,
          required_plan: requiredPlan,
          type,
        },
        403
      );
    }

    // 4. Enforce per-user daily rate limit
    const dailyRate = await enforceDailyAiRateLimit(
      supabaseUrl,
      authHeader,
      user.id,
      plan
    );
    if (dailyRate && dailyRate.allowed === false) {
      return json(
        {
          success: false,
          error: 'You have reached your daily AI request limit. Please try again tomorrow.',
          error_code: 'RATE_LIMIT_EXCEEDED',
          dailyRate,
        },
        429
      );
    }

    // 5. Enforce monthly Coach Kael message quota
    let kaelQuota: any = null;
    if (type === 'kael') {
      const reqTz =
        String(req.headers.get('x-timezone') || body?.timezone || '').trim() || undefined;
      kaelQuota = await claimKaelMessageServerSide(supabaseUrl, authHeader, reqTz);
      if (!kaelQuota?.allowed) {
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

    // 6. Verify GEMINI_API_KEY strictly on the server
    const geminiKey =
      Deno.env.get('GEMINI_API_KEY') || Deno.env.get('GOOGLE_API_KEY');
    if (!geminiKey) {
      return json({ success: false, error: 'GEMINI_API_KEY is not configured.' }, 500);
    }

    // 7. Fetch private media as in-memory inlineData only (zero signed URLs leaked, zero Gemini Files API persistence)
    const mediaParts = await buildGeminiInlineMediaParts(
      rawFileUrls,
      supabaseUrl,
      authHeader,
      user.id
    );
    if (VISION_MEDIA_REQUIRED_TYPES.has(type) && mediaParts.length === 0) {
      return json(
        {
          success: false,
          error: 'Could not load image media for analysis.',
          error_code: 'INVALID_MEDIA_INPUT',
        },
        400
      );
    }

    const responseSchema = body?.response_json_schema || body?.schema || null;
    const result = await callGeminiDirect({
      apiKey: geminiKey,
      type,
      prompt,
      mediaParts,
      systemInstruction: SYSTEM_INSTRUCTIONS[type],
      responseSchema,
    });

    if (!result.outputText) {
      return json(
        { success: false, error: 'Gemini returned an empty response.' },
        502
      );
    }

    const parsed = STRICT_JSON_TYPES.has(type)
      ? tryParseJson(result.outputText)
      : null;

    return json(
      {
        success: true,
        result: parsed ?? result.outputText,
        type,
        model: result.model,
        usage: result.usage,
        quota: kaelQuota,
        ...(type === 'kael'
          ? { finishReason: result.finishReason || null, incomplete: Boolean(result.incomplete) }
          : {}),
      },
      200
    );
  } catch (error: any) {
    const msg = error instanceof Error ? error.message : 'AI request failed.';
    const status =
      /not authenticated|missing authorization/i.test(msg) ? 401 : 500;
    console.error('[AI] Edge function error:', error);
    return json({ success: false, error: msg }, status);
  }
});
