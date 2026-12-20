import { useState, useRef, useEffect } from 'react';

import {
  Camera,
  Package,
  Loader2,
  Lock,
  AlertCircle,
} from 'lucide-react';

import {
  Card,
} from '@/components/ui/card';

import {
  supabaseApi,
} from '@/lib/supabaseApi';

import {
  fetchServerEntitlement,
  resolveValidSupabaseSession,
  syncStripeSubscription,
} from '@/lib/stripeCheckout';
import {
  applySubscriptionUpgrade,
  canAccess,
  resolveEffectivePlan,
} from '@/lib/subscription';

import FoodEditModal from './FoodEditModal';


/*
 * ============================================================
 * FOOD MEMORY
 * ============================================================
 */

const FOOD_MEMORY_KEY =
  'washek_food_memory';


function getFoodMemory() {
  try {
    const raw =
      localStorage.getItem(
        FOOD_MEMORY_KEY
      );

    if (!raw) {
      return {};
    }

    const parsed =
      JSON.parse(raw);

    return parsed &&
      typeof parsed === 'object'
      ? parsed
      : {};
  } catch {
    return {};
  }
}


function saveFoodMemory(
  foods
) {
  try {
    const memory =
      getFoodMemory();

    for (
      const food of
      foods || []
    ) {
      const name =
        String(
          food?.food_name ||
            ''
        )
          .trim()
          .toLowerCase();

      if (!name) {
        continue;
      }

      memory[name] = {
        calories:
          food.calories,

        protein_g:
          food.protein_g,

        carbs_g:
          food.carbs_g,

        fat_g:
          food.fat_g,

        serving_size:
          food.serving_size,
      };
    }

    localStorage.setItem(
      FOOD_MEMORY_KEY,
      JSON.stringify(
        memory
      )
    );
  } catch (
    error
  ) {
    console.warn(
      '[FoodScanner] Could not save food memory:',
      error
    );
  }
}


function buildMemoryContext() {
  const memory =
    getFoodMemory();

  const entries =
    Object.entries(
      memory
    );

  if (
    !entries.length
  ) {
    return '';
  }

  /*
   * Keep this deliberately small.
   * A huge history makes the multimodal request unnecessarily large.
   */
  const recent =
    entries.slice(
      -8
    );

  const lines =
    recent
      .map(
        ([
          name,
          value,
        ]) =>
          `- ${name}: ${value.calories ?? '?'} kcal, ${value.protein_g ?? '?'}g protein, ${value.carbs_g ?? '?'}g carbs, ${value.fat_g ?? '?'}g fat (${value.serving_size || 'per serving'})`
      )
      .join(
        '\n'
      );

  return `

PREVIOUSLY CORRECTED FOODS:
These are reference examples only. Use them when the same food is visibly present.

${lines}
`;
}


/*
 * ============================================================
 * NUMBER / NORMALIZATION HELPERS
 * ============================================================
 */

function numberOrZero(
  value
) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? Math.max(0, value) : 0;
  }
  const str = String(value ?? '').replace(/,/g, '').trim();
  if (!str) return 0;
  const direct = Number(str);
  if (Number.isFinite(direct)) {
    return Math.max(0, direct);
  }
  const match = str.match(/-?\d+(?:\.\d+)?/);
  if (!match) return 0;
  const extracted = Number(match[0]);
  return Number.isFinite(extracted) ? Math.max(0, extracted) : 0;
}


function normalizeFood(
  food
) {
  if (
    !food ||
    typeof food !==
      'object'
  ) {
    return null;
  }

  const foodName =
    String(
      food.food_name ||
        food.name ||
        food.item ||
        food.title ||
        food.product_name ||
        food.dish_name ||
        ''
    ).trim();

  if (
    !foodName
  ) {
    return null;
  }

  return {
    food_name:
      foodName,

    serving_size:
      String(
        food.serving_size ||
          food.serving ||
          food.portion ||
          food.portion_size ||
          'Estimated serving'
      ).trim(),

    calories:
      Math.round(
        numberOrZero(
          food.calories ?? food.kcal ?? food.energy_kcal
        )
      ),

    protein_g:
      Number(
        numberOrZero(
          food.protein_g ?? food.protein ?? food.proteinGrams
        ).toFixed(
          1
        )
      ),

    carbs_g:
      Number(
        numberOrZero(
          food.carbs_g ?? food.carbs ?? food.carbohydrates_g ?? food.carbohydrates ?? food.carbsGrams
        ).toFixed(
          1
        )
      ),

    fat_g:
      Number(
        numberOrZero(
          food.fat_g ?? food.fat ?? food.fats_g ?? food.total_fat_g ?? food.fatGrams
        ).toFixed(
          1
        )
      ),
  };
}


function normalizeFoods(
  value
) {
  if (
    Array.isArray(
      value
    )
  ) {
    return value
      .map(
        normalizeFood
      )
      .filter(
        Boolean
      );
  }

  if (
    value &&
    typeof value ===
      'object'
  ) {
    const listCandidate =
      value.foods ||
      value.items ||
      value.food_items ||
      value.meals ||
      value.dishes ||
      value.detected_foods ||
      value.products;

    if (
      Array.isArray(
        listCandidate
      )
    ) {
      return listCandidate
        .map(
          normalizeFood
        )
        .filter(
          Boolean
        );
    }

    if (value.meal && typeof value.meal === 'object') {
      return normalizeFoods(value.meal);
    }
    if (value.nutrition && typeof value.nutrition === 'object') {
      return normalizeFoods(value.nutrition);
    }

    const one =
      normalizeFood(
        value
      );

    return one
      ? [one]
      : [];
  }

  return [];
}


/*
 * ============================================================
 * AI JSON PARSER
 * ============================================================
 */

function tryParseJsonString(candidate) {
  const tryParse = (s) => {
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
    const repaired = candidate.replace(/,\s*([}\]])/g, '$1');
    try {
      return { ok: true, value: tryParse(repaired) };
    } catch {
      return { ok: false, value: null };
    }
  }
}

function extractBalancedSegments(text) {
  const segments = [];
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

function parseFoodAIResult(
  value,
  depth = 0
) {
  if (depth > 4 || value == null) {
    return null;
  }

  if (
    typeof value ===
      'object'
  ) {
    if (Array.isArray(value)) {
      return value;
    }
    if (value.result !== undefined && value.result !== null) {
      return parseFoodAIResult(value.result, depth + 1);
    }
    if (value.foods || value.items || value.food_items || value.meals || value.food_name || value.name) {
      return value;
    }
    if (value.content !== undefined && value.content !== null) {
      return parseFoodAIResult(value.content, depth + 1);
    }
    if (value.response !== undefined && value.response !== null) {
      return parseFoodAIResult(value.response, depth + 1);
    }
    if (value.text !== undefined && value.text !== null) {
      return parseFoodAIResult(value.text, depth + 1);
    }
    return value;
  }

  if (
    typeof value !==
    'string'
  ) {
    return null;
  }

  const rawText = value.replace(/^\uFEFF/, '').trim();
  if (!rawText) {
    return null;
  }

  const fenceMatch = rawText.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  const text = fenceMatch
    ? fenceMatch[1].trim()
    : rawText
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();

  const direct = tryParseJsonString(text);
  if (direct.ok) {
    return direct.value;
  }

  const segments = extractBalancedSegments(text).sort((a, b) => b.length - a.length);
  for (const seg of segments) {
    const parsedSeg = tryParseJsonString(seg);
    if (parsedSeg.ok && parsedSeg.value && typeof parsedSeg.value === 'object') {
      return parsedSeg.value;
    }
  }

  const firstBrace = text.indexOf('{');
  const lastBrace = text.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    const braceRes = tryParseJsonString(text.slice(firstBrace, lastBrace + 1));
    if (braceRes.ok) return braceRes.value;
  }

  const firstBracket = text.indexOf('[');
  const lastBracket = text.lastIndexOf(']');
  if (firstBracket >= 0 && lastBracket > firstBracket) {
    const bracketRes = tryParseJsonString(text.slice(firstBracket, lastBracket + 1));
    if (bracketRes.ok) return bracketRes.value;
  }

  // Last-ditch recovery: extract any complete food item objects even if outer wrapper was cut off
  if (/"food_name"|"name"|"calories"/i.test(text)) {
    const recoveredItems = extractBalancedSegments(text)
      .map((seg) => tryParseJsonString(seg))
      .filter((res) => res.ok && res.value && typeof res.value === 'object' && !Array.isArray(res.value) && (res.value.food_name || res.value.name))
      .map((res) => res.value);
    if (recoveredItems.length > 0) {
      return { foods: recoveredItems };
    }
  }

  return null;
}


/*
 * ============================================================
 * FAST IMAGE COMPRESSION FOR INSTANT AI PROCESSING
 * ============================================================
 */

async function compressImageForAI(file, maxDimension = 1280, quality = 0.82) {
  return new Promise((resolve) => {
    try {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => {
        URL.revokeObjectURL(url);
        let { width, height } = img;
        if (width > maxDimension || height > maxDimension) {
          if (width > height) {
            height = Math.round((height * maxDimension) / width);
            width = maxDimension;
          } else {
            width = Math.round((width * maxDimension) / height);
            height = maxDimension;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, width);
        canvas.height = Math.max(1, height);
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        resolve(dataUrl);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        resolve(null);
      };
      img.src = url;
    } catch {
      resolve(null);
    }
  });
}

function readFileAsDataUrl(file) {
  return new Promise((resolve) => {
    try {
      const reader = new FileReader();
      reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(file);
    } catch {
      resolve(null);
    }
  });
}

async function detectBarcodeValueFromFile(file) {
  try {
    if (
      typeof window === 'undefined' ||
      typeof window.BarcodeDetector !== 'function' ||
      typeof window.createImageBitmap !== 'function'
    ) {
      return null;
    }
    const detector = new window.BarcodeDetector({
      formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128'],
    });
    const bitmap = await window.createImageBitmap(file);
    try {
      const detected = await Promise.race([
        detector.detect(bitmap),
        new Promise((resolve) => setTimeout(() => resolve([]), 450)),
      ]);
      if (Array.isArray(detected) && detected.length > 0) {
        const raw = String(detected[0]?.rawValue || '').replace(/\D/g, '');
        if (/^\d{8,14}$/.test(raw)) {
          return raw;
        }
      }
    } finally {
      if (typeof bitmap.close === 'function') {
        bitmap.close();
      }
    }
  } catch {
    // Browser lacks BarcodeDetector or barcode unreadable — gracefully fall back to Vision
  }
  return null;
}

async function lookupOpenFoodFactsBarcode(barcode) {
  const cleanCode = String(barcode || '').replace(/\D/g, '');
  if (!/^\d{8,14}$/.test(cleanCode)) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2200);
  try {
    const res = await fetch(
      `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(cleanCode)}.json?fields=product_name,brands,serving_size,nutriments`,
      { signal: controller.signal }
    );
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    if (!data || data.status !== 1 || !data.product) return null;

    const p = data.product;
    const n = p.nutriments || {};
    const hasServingData =
      Number.isFinite(Number(n['energy-kcal_serving'])) &&
      (Number.isFinite(Number(n.proteins_serving)) ||
        Number.isFinite(Number(n.carbohydrates_serving)) ||
        Number.isFinite(Number(n.fat_serving)));

    if (!hasServingData) {
      return null;
    }

    const calories = Math.round(numberOrZero(n['energy-kcal_serving']));
    const protein_g = Number(numberOrZero(n.proteins_serving).toFixed(1));
    const carbs_g = Number(numberOrZero(n.carbohydrates_serving).toFixed(1));
    const fat_g = Number(numberOrZero(n.fat_serving).toFixed(1));

    if (calories <= 0 && protein_g <= 0 && carbs_g <= 0 && fat_g <= 0) {
      return null;
    }

    const rawName = String(p.product_name || '').trim();
    const rawBrand = String(p.brands || '').split(',')[0].trim();
    if (!rawName) return null;

    const food_name =
      rawBrand && !rawName.toLowerCase().includes(rawBrand.toLowerCase())
        ? `${rawBrand} ${rawName}`
        : rawName;

    return {
      food_name,
      serving_size: String(p.serving_size || '1 serving').trim(),
      calories,
      protein_g,
      carbs_g,
      fat_g,
    };
  } catch {
    clearTimeout(timer);
    return null;
  }
}

/*
 * ============================================================
 * PROMPTS
 * ============================================================
 */

function buildFoodPrompt() {
  return `
You are Kael, an expert registered sports dietitian and computer-vision food analyst for WASHEK.

Analyze the supplied food photograph with maximum nutritional and portion-size precision.

STEP 1 — SEPARATE EVERY VISIBLE COMPONENT:
- Break mixed plates, bowls, sandwiches, salads, and platters down into distinct items (proteins, starches/grains, vegetables/fruit, sauces/dressings, cheeses, toppings, cooking fats/oils, and caloric beverages) instead of lumping them into one vague guess unless it is truly a single unified dish.
- Identify specific preparation methods and leanness cuts clearly supported by visual texture (e.g., grilled vs. crispy breaded/fried, skin-on vs. skinless poultry, lean sirloin vs. marbled ribeye, white rice vs. fried rice, steamed vs. oil-roasted vegetables, regular vs. creamy/oil-based dressing).

STEP 2 — 3D PORTION VOLUME & COOKED VS. RAW WEIGHT CALIBRATION:
- Anchor scale against visual landmarks in the photo: standard dinner plate diameter (~10–11 in / 26–28 cm), salad plate (~8 in), standard bowls (~2–3 cups rimmed vs. deep), cutlery/fork prongs, glasses, hands, take-out clamshells, or food thicknesses.
- Estimate volume/weight using cooked-state nutrient densities for prepared food (e.g., 100g cooked chicken breast ≈ 165 kcal, 31g P; 1 cup/158g cooked white rice ≈ 205 kcal, 45g C; 100g cooked 85% lean ground beef ≈ 250 kcal, 26g P, 15g F; 1 large egg ≈ 72 kcal, 6.3g P, 5g F) rather than underestimating or confusing raw vs. cooked weights.
- Explicitly separate visible high-density additions: pan-sear sheen/pooled oil (~40–120 kcal / 4.5–13.5g fat per tsp–tbsp visible sheen), butter pats, cheese shreds/slices, mayo/creamy sauces, glazes, avocado, nuts, seeds, and dressings (on the side vs. heavily dressed). Do NOT double-count oils already built into fried/breaded entries, and do NOT hallucinate invisible ingredients.

STEP 3 — MACRO-CALORIE ARITHMETIC & SANITY CHECK:
- Compute calories and macros cleanly against USDA FoodData Central standard averages scaled to the exact visible portion.
- Enforce strict Atwater reconciliation before finalizing every item:
  calories ≈ (4 × protein_g) + (4 × carbs_g) + (9 × fat_g), allowing small variance only for high-fiber or alcohol items. Never return physically impossible macro/calorie mismatches.
- Never inflate protein just because a meal looks fitness-oriented, and never assume glossy roasted meats, restaurant stir-fries, or creamy pastas are fat-free.
- Express serving_size concretely with both household measure AND gram/oz estimate when clear (e.g., "1.5 cups (235 g)" or "6 oz cooked (170 g)"). Use whole-number calories and one-decimal grams (or clean integers).

Return ONLY valid JSON. Do not use Markdown, commentary, or \`\`\` fences.

Return exactly this structure:

{
  "foods": [
    {
      "food_name": "specific food name & prep method",
      "serving_size": "precise visible portion (unit + g/oz)",
      "calories": 0,
      "protein_g": 0,
      "carbs_g": 0,
      "fat_g": 0
    }
  ]
}

${buildMemoryContext()}
`;
}


function buildBarcodePrompt() {
  return `
You are Kael's precision nutrition-label and packaged-food analyst for WASHEK.

Analyze the supplied food package, barcode, or Nutrition Facts image carefully.

ACCURACY RULES:
- When the Nutrition Facts panel is readable: transcribe the EXACT printed serving size (e.g., "1 bar (60g)" or "2/3 cup (55g)"), printed calories, protein (g), total carbohydrate (g), and total fat (g) for ONE printed serving.
- Watch carefully for "Per Serving" vs. "Per Container" vs. "Per 100g" multi-column labels — ALWAYS report the primary single-serving column and state both household measure and gram weight in serving_size.
- Verify Atwater sanity: printed calories should align with 4*protein + 4*carbs + 9*fat (accounting for dietary fiber, sugar alcohols, and FDA rounding). Re-read blurry digits (3 vs 8, 5 vs 6, 1 vs 7) carefully before responding.
- If only the front of the package or partial branding is visible without legible Nutrition Facts, identify the exact brand, flavor, and variant and provide the accurate manufacturer label values for 1 standard serving — never fabricate random numbers, and state "[Unreadable label — approximate standard product match]" in food_name if certainty is limited.

Return ONLY valid JSON. Do not use Markdown, commentary outside the JSON, or \`\`\` fences.

Return exactly:

{
  "food_name": "brand and exact product name",
  "serving_size": "exact serving size with gram/ml weight",
  "calories": 0,
  "protein_g": 0,
  "carbs_g": 0,
  "fat_g": 0
}

${buildMemoryContext()}
`;
}


/*
 * ============================================================
 * COMPONENT
 * ============================================================
 */

export default function FoodScanner({
  onFoodDetected,
  onSaveToMeals,
  user = null,
  userPlan = 'free',
  defaultMealType = 'breakfast',
}) {
  const [
    scanning,
    setScanning,
  ] =
    useState(
      false
    );

  const [
    scanMode,
    setScanMode,
  ] =
    useState(
      null
    );

  const [
    pendingFoods,
    setPendingFoods,
  ] =
    useState(
      null
    );

  const [
    error,
    setError,
  ] =
    useState(
      ''
    );

  const inputRef =
    useRef(
      null
    );

  const hasScanRef = useRef(false);
  const scanPathsRef = useRef([]);
  const scanCleanupSentRef = useRef(false);

  const triggerFoodScanCleanup = ({ keepalive = false } = {}) => {
    const paths = Array.isArray(scanPathsRef.current) ? scanPathsRef.current : [];
    if (!hasScanRef.current && paths.length === 0) return;
    if (keepalive && scanCleanupSentRef.current) return;
    if (keepalive) scanCleanupSentRef.current = true;
    hasScanRef.current = false;
    scanPathsRef.current = [];
    supabaseApi.storage
      .cleanupEphemeral?.('food_scan', {
        paths,
        keepalive,
      })
      ?.catch?.(() => false);
  };

  useEffect(() => {
    supabaseApi.storage.cleanupEphemeral?.('food_scan')?.catch?.(() => false);

    const handleLeave = () => {
      if (hasScanRef.current || scanPathsRef.current.length > 0) {
        triggerFoodScanCleanup({ keepalive: true });
      }
    };

    window.addEventListener('pagehide', handleLeave);
    return () => {
      window.removeEventListener('pagehide', handleLeave);
      handleLeave();
    };
  }, []);


  /*
   * ----------------------------------------------------------
   * ACCESS
   * ----------------------------------------------------------
   */

  const snapLocked =
    !canAccess(
      user || userPlan,
      'snap_food'
    );

  const barcodeLocked =
    !canAccess(
      user || userPlan,
      'scan_barcode'
    );


  /*
   * ----------------------------------------------------------
   * RESET INPUT
   * ----------------------------------------------------------
   */

  const resetFileInput =
    () => {
      if (
        inputRef.current
      ) {
        inputRef.current.value =
          '';
      }
    };


  /*
   * ----------------------------------------------------------
   * OPEN CAMERA/GALLERY
   * ----------------------------------------------------------
   */

  const openScanner =
    (
      mode
    ) => {
      setError(
        ''
      );

      setScanMode(
        mode
      );

      window.setTimeout(
        () => {
          inputRef.current?.click();
        },
        50
      );
    };


  /*
   * ==========================================================
   * FOOD PHOTO
   * ==========================================================
   */

  const handleFoodPhoto =
    async (
      event
    ) => {
      const file =
        event.target
          ?.files?.[0];

      if (
        !file
      ) {
        return;
      }

      if (
        snapLocked
      ) {
        setError(
          'Food scanning is available on the Progress plan and above.'
        );

        resetFileInput();

        return;
      }

      setScanning(
        true
      );

      setScanMode(
        'photo'
      );

      setError(
        ''
      );

      try {
        /*
         * ------------------------------------------------------
         * VALIDATE IMAGE
         * ------------------------------------------------------
         */

        const isImageFile =
          Boolean(file.type && file.type.startsWith('image/')) ||
          /\.(jpe?g|png|webp|heic|heif|gif|bmp|avif)$/i.test(file.name || '');

        if (!isImageFile) {
          throw new Error(
            'Please choose an image of your food.'
          );
        }


        // Compress in-browser for fast AI vision while preserving crisp portion & ingredient detail
        const imageUrl =
          (await compressImageForAI(file, 1280, 0.86)) ||
          (await readFileAsDataUrl(file));

        if (!imageUrl) {
          throw new Error('The food photo could not be prepared.');
        }

        /*
         * ------------------------------------------------------
         * AI REQUEST
         *
         * NO response_json_schema HERE.
         *
         * This is the actual fix for the OpenRouter 404:
         *
         * "No endpoints found that can handle the requested
         * parameters."
         * ------------------------------------------------------
         */

        console.log(
          '[FoodScanner] Starting high-speed food image analysis.'
        );

        let rawResult =
          await supabaseApi.ai.invoke(
            {
              type:
                'food_scan',

              prompt:
                buildFoodPrompt(),

              file_urls: [
                imageUrl,
              ],

              plan: resolveEffectivePlan(user || userPlan) || 'free',

              email: user?.email || null,

              user_id: user?.id || null,
            }
          );

        if (
          rawResult?.__ai_error &&
          (rawResult.code === 'SUBSCRIPTION_REQUIRED' ||
            rawResult.code === 'FEATURE_REQUIRES_PLAN' ||
            /requires the (progress|performance|elite) plan/i.test(String(rawResult.message || ''))) &&
          !snapLocked
        ) {
          let verifiedPlan = null;
          let verifiedStatus = 'active';
          let verifiedTs = Date.now();
          const ent = await fetchServerEntitlement({
            userId: user?.id,
            email: user?.email,
          }).catch(() => null);
          if (ent?.active && canAccess(ent.plan, 'snap_food')) {
            verifiedPlan = ent.plan;
            verifiedStatus = ent.status || 'active';
            verifiedTs = ent.timestamp || Date.now();
          } else {
            const synced = await syncStripeSubscription({
              planKey: resolveEffectivePlan(user || userPlan) || 'progress',
            }).catch(() => null);
            if (synced?.verified && canAccess(synced.plan, 'snap_food')) {
              verifiedPlan = synced.plan;
              verifiedStatus = synced.status || 'active';
            }
          }
          if (verifiedPlan) {
            applySubscriptionUpgrade(verifiedPlan, verifiedStatus, {
              persistReceipt: true,
              timestamp: verifiedTs,
              syncServer: false,
            });
            await resolveValidSupabaseSession(true).catch(() => null);
            rawResult = await supabaseApi.ai.invoke({
              type: 'food_scan',
              prompt: buildFoodPrompt(),
              file_urls: [imageUrl],
              plan: verifiedPlan,
              email: user?.email || null,
              user_id: user?.id || null,
            });
          }
        }

        if (rawResult?.__ai_error) {
          throw new Error(
            rawResult.message ||
              'Food analysis could not be completed right now.'
          );
        }


        /*
         * ------------------------------------------------------
         * PARSE MODEL OUTPUT
         * ------------------------------------------------------
         */

        const parsedResult =
          parseFoodAIResult(
            rawResult
          );

        if (
          !parsedResult
        ) {
          throw new Error(
            'Kael returned an unreadable food analysis. Please try another photo.'
          );
        }


        const foods =
          normalizeFoods(
            parsedResult
          );


        if (
          !foods.length
        ) {
          throw new Error(
            'Kael could not identify any food items in that photo. Try a clearer photo with the entire meal visible.'
          );
        }


        /*
         * ------------------------------------------------------
         * SAVE MEMORY
         * ------------------------------------------------------
         */

        saveFoodMemory(
          foods
        );


        /*
         * ------------------------------------------------------
         * OPEN EDIT/CONFIRMATION
         * ------------------------------------------------------
 */

        hasScanRef.current = true;
        scanCleanupSentRef.current = false;
        if (typeof imageUrl === 'string' && !imageUrl.startsWith('data:') && !imageUrl.startsWith('blob:')) {
          scanPathsRef.current = [imageUrl];
        }

        setPendingFoods(
          {
            foods: foods.map((f) => ({
              ...f,
              meal_type: f.meal_type || defaultMealType || 'breakfast',
            })),

            imageUrl,
          }
        );

      } catch (
        caught
      ) {
        console.error(
          '[FoodScanner] Food scan failed:',
          caught
        );

        setError(
          caught?.message ||
            'Food analysis failed. Please try again.'
        );
      } finally {
        setScanning(
          false
        );

        setScanMode(
          null
        );

        resetFileInput();
      }
    };


  /*
   * ==========================================================
   * BARCODE / PACKAGE PHOTO
   * ==========================================================
   */

  const handleBarcodePhoto =
    async (
      event
    ) => {
      const file =
        event.target
          ?.files?.[0];

      if (
        !file
      ) {
        return;
      }

      if (
        barcodeLocked
      ) {
        setError(
          'Package scanning is available on the Progress plan and above.'
        );

        resetFileInput();

        return;
      }

      setScanning(
        true
      );

      setScanMode(
        'barcode'
      );

      setError(
        ''
      );

      try {
        const isImageFile =
          Boolean(file.type && file.type.startsWith('image/')) ||
          /\.(jpe?g|png|webp|heic|heif|gif|bmp|avif)$/i.test(file.name || '');

        if (!isImageFile) {
          throw new Error(
            'Please choose an image of the package or nutrition label.'
          );
        }


        // Run instant native barcode scan + image compression in parallel;
        // if manufacturer data is found in OpenFoodFacts, skip the AI round-trip entirely.
        const [detectedBarcode, imageUrl] = await Promise.all([
          detectBarcodeValueFromFile(file),
          compressImageForAI(file, 1408, 0.88).then((res) => res || readFileAsDataUrl(file)),
        ]);

        if (!imageUrl) {
          throw new Error('The package photo could not be prepared.');
        }

        if (detectedBarcode) {
          const directFood = await lookupOpenFoodFactsBarcode(detectedBarcode);
          if (directFood) {
            saveFoodMemory([directFood]);
            hasScanRef.current = true;
            scanCleanupSentRef.current = false;
            if (typeof imageUrl === 'string' && !imageUrl.startsWith('data:') && !imageUrl.startsWith('blob:')) {
              scanPathsRef.current = [imageUrl];
            }
            setPendingFoods({
              foods: [
                {
                  ...directFood,
                  meal_type: defaultMealType || 'breakfast',
                },
              ],
              imageUrl,
            });
            return;
          }
        }

        /*
         * Fallback to Vision Nutrition Facts reading when no readable barcode match exists.
         */

        let rawResult =
          await supabaseApi.ai.invoke(
            {
              type:
                'food_barcode',

              prompt:
                buildBarcodePrompt(),

              file_urls: [
                imageUrl,
              ],

              plan: resolveEffectivePlan(user || userPlan) || 'free',

              email: user?.email || null,

              user_id: user?.id || null,
            }
          );

        if (
          rawResult?.__ai_error &&
          (rawResult.code === 'SUBSCRIPTION_REQUIRED' ||
            rawResult.code === 'FEATURE_REQUIRES_PLAN' ||
            /requires the (progress|performance|elite) plan/i.test(String(rawResult.message || ''))) &&
          !barcodeLocked
        ) {
          let verifiedPlan = null;
          let verifiedStatus = 'active';
          let verifiedTs = Date.now();
          const ent = await fetchServerEntitlement({
            userId: user?.id,
            email: user?.email,
          }).catch(() => null);
          if (ent?.active && canAccess(ent.plan, 'scan_barcode')) {
            verifiedPlan = ent.plan;
            verifiedStatus = ent.status || 'active';
            verifiedTs = ent.timestamp || Date.now();
          } else {
            const synced = await syncStripeSubscription({
              planKey: resolveEffectivePlan(user || userPlan) || 'progress',
            }).catch(() => null);
            if (synced?.verified && canAccess(synced.plan, 'scan_barcode')) {
              verifiedPlan = synced.plan;
              verifiedStatus = synced.status || 'active';
            }
          }
          if (verifiedPlan) {
            applySubscriptionUpgrade(verifiedPlan, verifiedStatus, {
              persistReceipt: true,
              timestamp: verifiedTs,
              syncServer: false,
            });
            await resolveValidSupabaseSession(true).catch(() => null);
            rawResult = await supabaseApi.ai.invoke({
              type: 'food_barcode',
              prompt: buildBarcodePrompt(),
              file_urls: [imageUrl],
              plan: verifiedPlan,
              email: user?.email || null,
              user_id: user?.id || null,
            });
          }
        }

        if (rawResult?.__ai_error) {
          throw new Error(
            rawResult.message ||
              'Package analysis could not be completed right now.'
          );
        }


        const parsedResult =
          parseFoodAIResult(
            rawResult
          );


        if (
          !parsedResult
        ) {
          throw new Error(
            'Kael returned an unreadable label analysis. Try a clearer photo of the Nutrition Facts panel.'
          );
        }


        const foods =
          normalizeFoods(
            parsedResult
          );


        if (
          !foods.length
        ) {
          throw new Error(
            'Kael could not read that package. Try a clearer photo of the Nutrition Facts label.'
          );
        }


        saveFoodMemory(
          foods
        );


        hasScanRef.current = true;
        scanCleanupSentRef.current = false;
        if (typeof imageUrl === 'string' && !imageUrl.startsWith('data:') && !imageUrl.startsWith('blob:')) {
          scanPathsRef.current = [imageUrl];
        }

        setPendingFoods(
          {
            foods: foods.map((f) => ({
              ...f,
              meal_type: f.meal_type || defaultMealType || 'breakfast',
            })),

            imageUrl,
          }
        );

      } catch (
        caught
      ) {
        console.error(
          '[FoodScanner] Package scan failed:',
          caught
        );

        setError(
          caught?.message ||
            'Package analysis failed. Please try again.'
        );
      } finally {
        setScanning(
          false
        );

        setScanMode(
          null
        );

        resetFileInput();
      }
    };


  /*
   * ==========================================================
   * FILE ROUTER
   * ==========================================================
   *
   * One hidden input is used for both modes.
   */

  const handleFileChange =
    async (
      event
    ) => {
      if (
        scanMode ===
        'barcode'
      ) {
        await handleBarcodePhoto(
          event
        );

        return;
      }

      await handleFoodPhoto(
        event
      );
    };


  /*
   * ==========================================================
   * CONFIRM FOOD
   * ==========================================================
   */

  const handleConfirm =
    (
      items
    ) => {
      const foods =
        normalizeFoods(
          items
        );

      if (
        !foods.length
      ) {
        setError(
          'There were no valid food items to save.'
        );

        return;
      }

      /*
       * Remember corrected values for future scans.
       */

      saveFoodMemory(
        foods
      );


      /*
       * Send each detected food back to the nutrition
       * tracker exactly as before.
       */

      for (
        const food of
        foods
      ) {
        onFoodDetected(
          food
        );
      }


      triggerFoodScanCleanup();

      setPendingFoods(
        null
      );

      setError(
        ''
      );
    };


  /*
   * ==========================================================
   * CANCEL EDIT
   * ==========================================================
   */

  const handleCancel =
    () => {
      triggerFoodScanCleanup();

      setPendingFoods(
        null
      );

      setError(
        ''
      );
    };


  /*
   * ==========================================================
   * EDIT MODAL
   * ==========================================================
   */

  if (
    pendingFoods
  ) {
    return (
      <FoodEditModal
        foods={
          pendingFoods.foods
        }

        imageUrl={
          pendingFoods.imageUrl
        }

        defaultMealType={
          defaultMealType
        }

        onSaveToMeals={
          onSaveToMeals
        }

        onConfirm={
          handleConfirm
        }

        onCancel={
          handleCancel
        }
      />
    );
  }


  /*
   * ==========================================================
   * SCANNING UI
   * ==========================================================
   */

  if (
    scanning
  ) {
    return (
      <Card className="p-8 flex flex-col items-center gap-3">

        <Loader2 className="w-10 h-10 text-primary animate-spin" />

        <p className="font-heading font-bold">
          {scanMode ===
          'barcode'
            ? 'Reading your food label…'
            : 'Analyzing your food…'}
        </p>

        <p className="text-sm text-muted-foreground text-center">
          Kael is identifying the food and estimating its nutrition.
        </p>

      </Card>
    );
  }


  /*
   * ==========================================================
   * MAIN UI
   * ==========================================================
   */

  return (
    <div className="space-y-3">

      {error && (
        <Card className="p-3 border-destructive/30 bg-destructive/5">

          <div className="flex items-start gap-2">

            <AlertCircle className="w-4 h-4 text-destructive shrink-0 mt-0.5" />

            <div className="flex-1">

              <p className="text-xs font-semibold text-destructive">
                Food analysis failed
              </p>

              <p className="text-xs text-muted-foreground mt-1 break-words">
                {
                  error
                }
              </p>

              <button
                type="button"
                className="text-xs font-semibold text-primary mt-2"
                onClick={() =>
                  setError(
                    ''
                  )
                }
              >
                Dismiss
              </button>

            </div>

          </div>

        </Card>
      )}


      <input
        ref={
          inputRef
        }

        type="file"

        accept="image/*"

        capture="environment"

        className="hidden"

        onChange={
          handleFileChange
        }
      />


      <div className="flex items-center justify-between px-1 mb-1">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground font-heading">
          Scanner
        </span>
        <span className="text-xs text-primary font-medium flex items-center gap-1 capitalize">
          Adding to <strong className="font-bold">{defaultMealType}</strong>
        </span>
      </div>

      <div className="grid grid-cols-2 gap-3">

        {/* SNAP FOOD */}

        <Card
          className={`
            p-5
            flex
            flex-col
            items-center
            gap-2
            transition-all
            ${
              snapLocked
                ? 'opacity-60'
                : 'cursor-pointer hover:border-primary/40 active:scale-[0.98]'
            }
          `}

          onClick={() => {
            if (
              snapLocked
            ) {
              setError(
                'Food scanning is available on the Progress plan and above.'
              );

              return;
            }

            openScanner(
              'photo'
            );
          }}
        >

          <div
            className={`
              w-12
              h-12
              rounded-2xl
              flex
              items-center
              justify-center
              ${
                snapLocked
                  ? 'bg-muted'
                  : 'bg-primary/15'
              }
            `}
          >

            {snapLocked ? (
              <Lock className="w-6 h-6 text-muted-foreground" />
            ) : (
              <Camera className="w-6 h-6 text-primary" />
            )}

          </div>

          <p className="font-heading font-bold text-sm">
            Snap Food
          </p>

          <p className="text-[10px] text-muted-foreground text-center">
            {snapLocked
              ? 'Progress plan+'
              : 'Take a photo of your meal'}
          </p>

        </Card>


        {/* SCAN PACKAGE */}

        <Card
          className={`
            p-5
            flex
            flex-col
            items-center
            gap-2
            transition-all
            ${
              barcodeLocked
                ? 'opacity-60'
                : 'cursor-pointer hover:border-primary/40 active:scale-[0.98]'
            }
          `}

          onClick={() => {
            if (
              barcodeLocked
            ) {
              setError(
                'Package scanning is available on the Progress plan and above.'
              );

              return;
            }

            openScanner(
              'barcode'
            );
          }}
        >

          <div
            className={`
              w-12
              h-12
              rounded-2xl
              flex
              items-center
              justify-center
              ${
                barcodeLocked
                  ? 'bg-muted'
                  : 'bg-accent/15'
              }
            `}
          >

            {barcodeLocked ? (
              <Lock className="w-6 h-6 text-muted-foreground" />
            ) : (
              <Package className="w-6 h-6 text-accent" />
            )}

          </div>

          <p className="font-heading font-bold text-sm">
            Scan Package
          </p>

          <p className="text-[10px] text-muted-foreground text-center">
            {barcodeLocked
              ? 'Progress plan+'
              : 'Photo of food packaging'}
          </p>

        </Card>

      </div>

    </div>
  );
}
