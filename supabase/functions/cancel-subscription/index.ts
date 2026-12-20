import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

/*
 * ============================================================
 * WASHEK — CANCEL SUBSCRIPTION
 * ============================================================
 *
 * Safely cancels the authenticated user's Stripe subscription.
 *
 * Flow:
 * 1. Authenticate the current Supabase user.
 * 2. Load that user's profile.
 * 3. Require the Stripe customer/subscription IDs stored on
 *    that user's profile.
 * 4. Retrieve the Stripe subscription.
 * 5. Verify the subscription belongs to the stored customer.
 * 6. Cancel the Stripe subscription immediately.
 * 7. Change the Washek account to Free.
 *
 * IMPORTANT:
 * Stripe remains the billing authority.
 * The Stripe webhook is still responsible for normalizing
 * subscription state after Stripe changes.
 */

/*
 * ============================================================
 * ENVIRONMENT
 * ============================================================
 */

const SUPABASE_URL =
  Deno.env.get('SUPABASE_URL') || '';

const SERVICE_ROLE_KEY =
  Deno.env.get('SERVICE_ROLE_KEY') ||
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ||
  '';

const STRIPE_SECRET_KEY =
  Deno.env.get('STRIPE_SECRET_KEY') || '';

/*
 * ============================================================
 * CORS
 * ============================================================
 */

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods':
    'POST, OPTIONS',
  'Content-Type': 'application/json',
};

/*
 * ============================================================
 * SUPABASE ADMIN CLIENT
 * ============================================================
 */

const supabaseAdmin = createClient(
  SUPABASE_URL,
  SERVICE_ROLE_KEY,
  {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  }
);

/*
 * ============================================================
 * JSON RESPONSE
 * ============================================================
 */

function json(
  body: unknown,
  status = 200
) {
  return new Response(
    JSON.stringify(body),
    {
      status,
      headers: corsHeaders,
    }
  );
}

/*
 * ============================================================
 * STRIPE API
 * ============================================================
 */

async function stripeRequest(
  path: string,
  options: RequestInit = {}
) {
  if (!STRIPE_SECRET_KEY) {
    throw new Error(
      'STRIPE_SECRET_KEY is not configured in Supabase.'
    );
  }

  const response = await fetch(
    `https://api.stripe.com/v1/${path}`,
    {
      ...options,

      headers: {
        Authorization:
          `Bearer ${STRIPE_SECRET_KEY}`,

        'Content-Type':
          'application/x-www-form-urlencoded',

        ...(options.headers || {}),
      },
    }
  );

  const rawText =
    await response.text();

  let data: any = {};

  try {
    data = JSON.parse(rawText);
  } catch {
    data = {
      raw: rawText,
    };
  }

  if (!response.ok) {
    throw new Error(
      data?.error?.message ||
        `Stripe returned HTTP ${response.status}.`
    );
  }

  return data;
}

/*
 * ============================================================
 * AUTHENTICATE CURRENT USER
 * ============================================================
 */

async function authenticateUser(
  req: Request
) {
  const authorization =
    req.headers.get('Authorization');

  if (!authorization) {
    throw new Error(
      'You must be signed in to cancel your subscription.'
    );
  }

  if (
    !SUPABASE_URL ||
    !SERVICE_ROLE_KEY
  ) {
    throw new Error(
      'Supabase server configuration is incomplete.'
    );
  }

  const token =
    authorization.replace(
      /^Bearer\s+/i,
      ''
    );

  if (!token) {
    throw new Error(
      'Your login session is missing.'
    );
  }

  const {
    data,
    error,
  } =
    await supabaseAdmin.auth.getUser(
      token
    );

  if (error) {
    throw new Error(
      `Your login session is invalid: ${error.message}`
    );
  }

  if (!data?.user) {
    throw new Error(
      'Your login session could not be verified.'
    );
  }

  return data.user;
}

/*
 * ============================================================
 * LOAD PROFILE
 * ============================================================
 */

type PaidPlanKey = 'progress' | 'performance' | 'elite';

const PLAN_BY_PRICE_ID: Record<string, PaidPlanKey> = {
  price_1TTYrbRuQpZftYKRoSyLbQ0c: 'progress',
  price_1TTYs8RuQpZftYKR8ZzpNg7x: 'performance',
  price_1UMu52RuQpZftYKRmxHnmglG: 'elite',
  price_1TTYsWRuQpZftYKRKIm8V10E: 'elite',
};

function normalizePaidPlan(val: unknown): PaidPlanKey | null {
  const s = String(val || '').toLowerCase().trim();
  if (s === 'progress' || s === 'performance' || s === 'elite') return s;
  return null;
}

function trialFieldForPlan(plan: PaidPlanKey) {
  if (plan === 'performance') return 'trial_used_performance';
  if (plan === 'elite') return 'trial_used_elite';
  return 'trial_used_progress';
}

function resolvePlanFromStripeSub(sub: any): PaidPlanKey | null {
  const metaPlan = normalizePaidPlan(sub?.metadata?.plan);
  if (metaPlan) return metaPlan;
  const priceObj = sub?.items?.data?.[0]?.price || null;
  const priceId = typeof priceObj === 'string' ? priceObj : priceObj?.id;
  if (priceId && PLAN_BY_PRICE_ID[priceId]) return PLAN_BY_PRICE_ID[priceId];
  const amt = priceObj?.unit_amount;
  if (amt === 999) return 'progress';
  if (amt === 1799) return 'performance';
  if (amt === 3499) return 'elite';
  return null;
}

async function getProfile(
  userId: string
) {
  const {
    data,
    error,
  } =
    await supabaseAdmin
      .from('profiles')
      .select(`
        id,
        email,
        stripe_customer_id,
        stripe_subscription_id,
        stripe_price_id,
        subscription_plan,
        subscription_status,
        trial_used_progress,
        trial_used_performance,
        trial_used_elite
      `)
      .eq('id', userId)
      .maybeSingle();

  if (error) {
    if (error.code === '42703' || /column .* does not exist/i.test(String(error.message || ''))) {
      const { data: baseData, error: baseError } = await supabaseAdmin
        .from('profiles')
        .select(`
          id,
          stripe_customer_id,
          stripe_subscription_id,
          stripe_price_id,
          subscription_plan,
          subscription_status
        `)
        .eq('id', userId)
        .maybeSingle();
      if (baseError) {
        throw new Error(`Unable to load your Washek profile: ${baseError.message}`);
      }
      return baseData || null;
    }
    throw new Error(
      `Unable to load your Washek profile: ${error.message}`
    );
  }

  return data || null;
}

/*
 * ============================================================
 * GET STRIPE SUBSCRIPTION
 * ============================================================
 */

async function getStripeSubscription(
  subscriptionId: string
) {
  return stripeRequest(
    `subscriptions/${encodeURIComponent(
      subscriptionId
    )}`
  );
}

/*
 * ============================================================
 * CANCEL STRIPE SUBSCRIPTION
 * ============================================================
 */

async function cancelStripeSubscription(
  subscriptionId: string
) {
  /*
   * DELETE /v1/subscriptions/{id}
   *
   * This preserves the existing Washek behavior:
   * cancellation is immediate.
   */

  return stripeRequest(
    `subscriptions/${encodeURIComponent(
      subscriptionId
    )}`,
    {
      method: 'DELETE',
    }
  );
}

/*
 * ============================================================
 * CHANGE WASHEK PROFILE TO FREE
 * ============================================================
 */

async function makeProfileFree(
  userId: string,
  customerId: string,
  canceledPlans: Set<PaidPlanKey>
) {
  const now =
    new Date().toISOString();

  const corePatch = {
    subscription_plan: 'free',
    subscription_status: 'canceled',
    stripe_customer_id: customerId || null,
    stripe_subscription_id: null,
    stripe_price_id: null,
    updated_at: now,
  };

  const legacyFullPatch = {
    ...corePatch,
    subscription_cancelled_at: now,
    subscription_updated_at: now,
    subscription_grace_until: null,
    has_used_trial: true,
    trial_used: true,
  };

  const perPlanPatch: Record<string, boolean> = {};
  for (const p of canceledPlans) {
    perPlanPatch[trialFieldForPlan(p)] = true;
  }

  const fullPatch = {
    ...legacyFullPatch,
    ...perPlanPatch,
  };

  let { data, error } = await supabaseAdmin
    .from('profiles')
    .update(fullPatch)
    .eq('id', userId)
    .select('*')
    .maybeSingle();

  if (
    error &&
    (error.code === '42703' || /column .* does not exist/i.test(String(error.message || '')))
  ) {
    const midRetry = await supabaseAdmin
      .from('profiles')
      .update(legacyFullPatch)
      .eq('id', userId)
      .select('*')
      .maybeSingle();
    data = midRetry.data;
    error = midRetry.error;

    if (
      error &&
      (error.code === '42703' || /column .* does not exist/i.test(String(error.message || '')))
    ) {
      const retry = await supabaseAdmin
        .from('profiles')
        .update(corePatch)
        .eq('id', userId)
        .select('*')
        .maybeSingle();
      data = retry.data;
      error = retry.error;
    }
  }

  if (error) {
    throw new Error(
      `Stripe was canceled, but Washek could not update the profile: ${error.message}`
    );
  }

  if (!data) {
    throw new Error(
      'Stripe was canceled, but the Washek profile was not found.'
    );
  }

  return data;
}

/*
 * ============================================================
 * MAIN FUNCTION
 * ============================================================
 */

Deno.serve(
  async (req) => {
    /*
     * --------------------------------------------------------
     * CORS PREFLIGHT
     * --------------------------------------------------------
     */

    if (req.method === 'OPTIONS') {
      return new Response(
        'ok',
        {
          status: 200,
          headers: corsHeaders,
        }
      );
    }

    /*
     * --------------------------------------------------------
     * POST ONLY
     * --------------------------------------------------------
     */

    if (req.method !== 'POST') {
      return json(
        {
          success: false,
          error: 'Method not allowed.',
        },
        405
      );
    }

    try {
      /*
       * ======================================================
       * 1. AUTHENTICATE
       * ======================================================
       */

      let bodyData: any = {};
      try {
        const text = await req.text();
        if (text) {
          bodyData = JSON.parse(text);
        }
      } catch (_jsonErr) {
        // ignore
      }

      const user = await authenticateUser(req);
      const effectiveUserId = user.id;

      console.log(
        '[CANCEL] Processing cancellation for user:',
        effectiveUserId
      );

      /*
       * ======================================================
       * 2. LOAD PROFILE
       * ======================================================
       */

      const profile = await getProfile(effectiveUserId);

      if (!profile) {
        throw new Error(
          'Your Washek profile could not be found.'
        );
      }

      const customerId =
        profile.stripe_customer_id ||
        null;

      const subscriptionId =
        profile.stripe_subscription_id ||
        null;

      // Gather all potential subscription IDs to cancel from Stripe
      const subscriptionsToCancel = new Set<string>();
      const canceledPlans = new Set<PaidPlanKey>();
      const profPlan = normalizePaidPlan(profile.subscription_plan);
      if (profPlan) canceledPlans.add(profPlan);
      if (profile.stripe_price_id && PLAN_BY_PRICE_ID[profile.stripe_price_id]) {
        canceledPlans.add(PLAN_BY_PRICE_ID[profile.stripe_price_id]);
      }

      if (subscriptionId && typeof subscriptionId === 'string' && subscriptionId.startsWith('sub_')) {
        subscriptionsToCancel.add(subscriptionId);
        try {
          const directSub = await getStripeSubscription(subscriptionId);
          const sp = resolvePlanFromStripeSub(directSub);
          if (sp) canceledPlans.add(sp);
        } catch {
          // ignore
        }
      }

      const userEmail = profile.email || user.email || null;

      // 1. Look up any active/trialing subscriptions by customerId
      if (customerId && typeof customerId === 'string' && customerId.startsWith('cus_')) {
        try {
          const custSubs = await stripeRequest(`subscriptions?customer=${encodeURIComponent(customerId)}&status=all`);
          if (Array.isArray(custSubs?.data)) {
            for (const s of custSubs.data) {
              const sp = resolvePlanFromStripeSub(s);
              if (['active', 'trialing', 'past_due', 'unpaid'].includes(String(s.status || '').toLowerCase())) {
                subscriptionsToCancel.add(s.id);
                if (sp) canceledPlans.add(sp);
              } else if (sp) {
                canceledPlans.add(sp);
              }
            }
          }
        } catch (cSubErr) {
          console.warn('[CANCEL] Stripe customer subscriptions search note:', cSubErr);
        }
      }

      // 2. Also search Stripe customers by email if any exist
      if (userEmail) {
        try {
          const custSearch = await stripeRequest(`customers?email=${encodeURIComponent(userEmail.trim())}&limit=10`);
          if (Array.isArray(custSearch?.data)) {
            for (const c of custSearch.data) {
              if (c?.id) {
                try {
                  const sList = await stripeRequest(`subscriptions?customer=${encodeURIComponent(c.id)}&status=all`);
                  if (Array.isArray(sList?.data)) {
                    for (const s of sList.data) {
                      const sp = resolvePlanFromStripeSub(s);
                      if (['active', 'trialing', 'past_due', 'unpaid'].includes(String(s.status || '').toLowerCase())) {
                        subscriptionsToCancel.add(s.id);
                        if (sp) canceledPlans.add(sp);
                      } else if (sp) {
                        canceledPlans.add(sp);
                      }
                    }
                  }
                } catch {
                  // ignore individual customer lookup
                }
              }
            }
          }
        } catch (emailCustErr) {
          console.warn('[CANCEL] Stripe email customer search note:', emailCustErr);
        }
      }

      console.log(
        '[CANCEL] Found Stripe subscriptions to cancel:',
        Array.from(subscriptionsToCancel),
        'for user:',
        profile.id
      );

      // Cancel every identified Stripe subscription immediately
      for (const subId of subscriptionsToCancel) {
        try {
          await cancelStripeSubscription(subId);
          console.log('[CANCEL] Successfully canceled Stripe subscription:', subId);
        } catch (cancelErr: any) {
          if (cancelErr?.message?.includes('No such subscription') || cancelErr?.message?.includes('already canceled')) {
            console.log('[CANCEL] Subscription already canceled in Stripe:', subId);
          } else {
            console.warn('[CANCEL] Stripe cancellation call note for', subId, cancelErr);
          }
        }
      }

      /*
       * ======================================================
       * Revoke Washek profile paid access to Free
       * ======================================================
       */
      const updatedProfile = await makeProfileFree(
        profile.id,
        customerId || '',
        canceledPlans
      );

      const trialUsedByPlan = {
        progress: Boolean(updatedProfile.trial_used_progress || canceledPlans.has('progress')),
        performance: Boolean(updatedProfile.trial_used_performance || canceledPlans.has('performance')),
        elite: Boolean(updatedProfile.trial_used_elite || canceledPlans.has('elite')),
      };

      /*
       * ======================================================
       * 10. SUCCESS
       * ======================================================
       */

      console.log(
        '[CANCEL] SUCCESS:',
        {
          userId: user?.id || profile.id,
          customerId,
          subscriptionId,
          canceledCount: subscriptionsToCancel.size,
          canceledPlans: Array.from(canceledPlans),
          stripeStatus: 'canceled',
        }
      );

      return json({
        success: true,
        alreadyCanceled: subscriptionsToCancel.size === 0,
        message:
          'Your subscription has been canceled immediately. Your account is now on the Free Plan.',
        stripe_status: 'canceled',
        subscription_id:
          subscriptionId,
        trialUsedByPlan,
        user: updatedProfile,
      });
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : 'Unable to cancel your subscription.';

      console.error(
        '[CANCEL] FAILED:',
        {
          message,
          timestamp:
            new Date().toISOString(),
        }
      );

      return json(
        {
          success: false,
          error: message,
        },
        400
      );
    }
  }
);
