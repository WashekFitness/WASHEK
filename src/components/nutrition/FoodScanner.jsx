import { useState, useRef } from 'react';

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
  const parsed =
    Number(
      value
    );

  if (
    !Number.isFinite(
      parsed
    )
  ) {
    return 0;
  }

  return Math.max(
    0,
    parsed
  );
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
          'Estimated serving'
      ).trim(),

    calories:
      Math.round(
        numberOrZero(
          food.calories
        )
      ),

    protein_g:
      Number(
        numberOrZero(
          food.protein_g ?? food.protein
        ).toFixed(
          1
        )
      ),

    carbs_g:
      Number(
        numberOrZero(
          food.carbs_g ?? food.carbs
        ).toFixed(
          1
        )
      ),

    fat_g:
      Number(
        numberOrZero(
          food.fat_g ?? food.fat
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
    if (
      Array.isArray(
        value.foods
      )
    ) {
      return value.foods
        .map(
          normalizeFood
        )
        .filter(
          Boolean
        );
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
 *
 * Food Scan intentionally does NOT request JSON schema from
 * openrouter/free anymore.
 *
 * The model returns ordinary text containing JSON.
 * We parse it ourselves here.
 */

function parseFoodAIResult(
  value
) {
  if (
    value &&
    typeof value ===
      'object'
  ) {
    if (value.result !== undefined) {
      if (typeof value.result === 'object') return value.result;
      if (typeof value.result === 'string') value = value.result;
    } else if (typeof value.content === 'string') {
      value = value.content;
    } else {
      return value;
    }
  }

  if (
    typeof value !==
    'string'
  ) {
    return null;
  }

  let text =
    value.trim();

  /*
   * Remove a markdown JSON fence.
   */
  text =
    text.replace(
      /^```(?:json)?\s*/i,
      ''
    );

  text =
    text.replace(
      /\s*```$/i,
      ''
    );

  /*
   * First attempt: whole response is JSON.
   */
  try {
    return JSON.parse(
      text
    );
  } catch {
    /*
     * Some free models may put a little text before/after
     * the JSON. Attempt to extract the outermost object.
     */
  }

  const firstBrace =
    text.indexOf(
      '{'
    );

  const lastBrace =
    text.lastIndexOf(
      '}'
    );

  if (
    firstBrace >= 0 &&
    lastBrace >
      firstBrace
  ) {
    const candidate =
      text.slice(
        firstBrace,
        lastBrace +
          1
      );

    try {
      return JSON.parse(
        candidate
      );
    } catch {
      return null;
    }
  }

  /*
   * Also support an array response just in case.
   */

  const firstBracket =
    text.indexOf(
      '['
    );

  const lastBracket =
    text.lastIndexOf(
      ']'
    );

  if (
    firstBracket >= 0 &&
    lastBracket >
      firstBracket
  ) {
    const candidate =
      text.slice(
        firstBracket,
        lastBracket +
          1
      );

    try {
      return JSON.parse(
        candidate
      );
    } catch {
      return null;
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
You are Kael, the nutrition-analysis system for WASHEK.

Analyze the supplied food photograph as accurately as possible.

IDENTIFY:
- Every distinct visible food item that can reasonably be identified.
- Specific food names when the image supports them.
- Visible sauces, dressings, oils, toppings, breading, or other visible ingredients.

ESTIMATE:
- Visible serving size.
- Calories.
- Protein grams.
- Carbohydrate grams.
- Fat grams.

IMPORTANT ACCURACY RULES:
- A photograph does not provide laboratory precision, so return a defensible estimate rather than false precision.
- Estimate the amount actually visible, not a generic restaurant serving. Use plate/container size, item count, thickness, volume, and relative scale when available.
- Account for visible calorie-dense additions such as oils, butter, cheese, dressings, sauces, breading, nuts, and toppings when they are reasonably identifiable.
- Do not invent hidden ingredients. If an ingredient cannot be supported by the image, do not add it just to make the numbers fit.
- Prefer standard nutrition references for recognizable foods and scale them to the estimated visible portion.
- Perform a final nutrition sanity check before returning the answer. Calories should be broadly compatible with the reported protein, carbohydrates, and fat (about 4 kcal/g protein + 4 kcal/g carbs + 9 kcal/g fat, allowing for fiber, rounding, and normal food-label differences).
- If the macro-derived calorie estimate and stated calories differ substantially, revisit the portion size and macro estimates and correct the inconsistency.
- Do not inflate protein simply because a food is associated with fitness or a high-protein diet.
- Do not assume cooking oil, sauces, or dressings are zero-calorie when they are visibly present; estimate only what is reasonably supported.
- If portion size is uncertain, choose the most defensible midpoint estimate and make the serving_size description explicit.
- Use sensible one-decimal precision for grams and whole-number calories; do not manufacture extra precision.

Return ONLY valid JSON.

Do not use Markdown.
Do not add an explanation before or after the JSON.
Do not wrap the JSON in \`\`\` fences.

Return exactly this structure:

{
  "foods": [
    {
      "food_name": "specific food name",
      "serving_size": "estimated visible serving",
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
You are Kael's nutrition-label analysis system for WASHEK.

Analyze the supplied food package or Nutrition Facts image.

When the Nutrition Facts label is readable:
- use the printed serving size
- use the printed calories
- use the printed protein
- use the printed carbohydrates
- use the printed fat

Do NOT invent printed nutrition values.

If the exact product or label cannot be read, make that clear in the product name rather than pretending certainty.

Return ONLY valid JSON.

Do not use Markdown.
Do not add commentary outside the JSON.

Return exactly:

{
  "food_name": "product name",
  "serving_size": "serving size",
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

        if (
          !file.type.startsWith(
            'image/'
          )
        ) {
          throw new Error(
            'Please choose an image of your food.'
          );
        }


        // Compress in-browser for fast AI vision while preserving portion & ingredient detail
        const imageUrl =
          (await compressImageForAI(file, 896, 0.78)) ||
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
        if (
          !file.type.startsWith(
            'image/'
          )
        ) {
          throw new Error(
            'Please choose an image of the package or nutrition label.'
          );
        }


        // Run instant native barcode scan + image compression in parallel;
        // if manufacturer data is found in OpenFoodFacts, skip the AI round-trip entirely.
        const [detectedBarcode, imageUrl] = await Promise.all([
          detectBarcodeValueFromFile(file),
          compressImageForAI(file, 1152, 0.82).then((res) => res || readFileAsDataUrl(file)),
        ]);

        if (!imageUrl) {
          throw new Error('The package photo could not be prepared.');
        }

        if (detectedBarcode) {
          const directFood = await lookupOpenFoodFactsBarcode(detectedBarcode);
          if (directFood) {
            saveFoodMemory([directFood]);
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
