import Stripe from 'npm:stripe@18.0.0';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type, stripe-signature',
  'Access-Control-Allow-Methods':
    'POST, OPTIONS',
};

const stripeSecretKey =
  Deno.env.get(
    'STRIPE_SECRET_KEY'
  );

const webhookSecret =
  Deno.env.get(
    'STRIPE_WEBHOOK_SECRET'
  );

const supabaseUrl =
  Deno.env.get(
    'SUPABASE_URL'
  );

const serviceRoleKey =
  Deno.env.get(
    'SERVICE_ROLE_KEY'
  ) ||
  /*
   * Supabase automatically provides SUPABASE_SERVICE_ROLE_KEY to
   * every Edge Function with no manual configuration required.
   * SERVICE_ROLE_KEY (no prefix) is a project-specific secret
   * that has to be set by hand and is easy to forget or lose on
   * a fresh project/redeploy. Fall back to the one that always
   * exists so this function cannot silently fail to boot.
   */
  Deno.env.get(
    'SUPABASE_SERVICE_ROLE_KEY'
  );

if (!stripeSecretKey) {
  throw new Error(
    'Missing STRIPE_SECRET_KEY'
  );
}

if (!webhookSecret) {
  throw new Error(
    'Missing STRIPE_WEBHOOK_SECRET'
  );
}

if (!supabaseUrl) {
  throw new Error(
    'Missing SUPABASE_URL'
  );
}

if (!serviceRoleKey) {
  throw new Error(
    'Missing SERVICE_ROLE_KEY (and no SUPABASE_SERVICE_ROLE_KEY fallback was available either)'
  );
}

const stripe =
  new Stripe(
    stripeSecretKey,
    {
      apiVersion:
        '2025-03-31.basil',
    }
  );

const supabase =
  createClient(
    supabaseUrl,
    serviceRoleKey,
    {
      auth: {
        persistSession:
          false,

        autoRefreshToken:
          false,
      },
    }
  );

/*
 * ============================================================
 * SUBSCRIPTION STATUS
 * ============================================================
 */

const PAID_STATUSES =
  new Set([
    'active',
    'trialing',
    'past_due',
    'unpaid',
  ]);

/*
 * ============================================================
 * PAYMENT-FAILURE GRACE PERIOD
 * ============================================================
 *
 * When a recurring payment fails, Stripe moves the subscription
 * to past_due (then eventually unpaid if all retries fail).
 *
 * Rules:
 * 1. Paid access remains available for 3 days after the FIRST
 *    failure.
 * 2. That deadline is established once and is never extended by
 *    further failed retries.
 * 3. Stripe itself is told to cancel the subscription at that
 *    same deadline, so the customer is not billed indefinitely
 *    while Washek has already downgraded them internally.
 * 4. A successful payment (status returns to active/trialing)
 *    clears the deadline and cancels the scheduled Stripe
 *    cancellation.
 *
 * The deadline is enforced by:
 * - kael_effective_plan() (Postgres, migration 016) for Kael.
 * - getUserPlan() in ai-generate/index.ts for all other
 *   plan-gated AI features.
 * ============================================================
 */

const GRACE_PERIOD_MS =
  3 *
  24 *
  60 *
  60 *
  1000;

const GRACE_ELIGIBLE_STATUSES =
  new Set([
    'past_due',
    'unpaid',
  ]);

/*
 * Decide the new subscription_grace_until value given the
 * profile's previous status/deadline and the new status just
 * received from Stripe.
 */
function computeGraceUntil(
  previousStatus:
    | string
    | null,
  previousGraceUntil:
    | string
    | null,
  newStatus: string
):
  | string
  | null {
  const normalizedPreviousStatus =
    String(
      previousStatus ||
        ''
    )
      .trim()
      .toLowerCase();

  if (
    GRACE_ELIGIBLE_STATUSES.has(
      newStatus
    )
  ) {
    /*
     * Still inside the SAME failure state as before, and a
     * deadline already exists: keep it exactly as-is. Repeated
     * payment failures must never push the deadline further
     * out.
     */
    if (
      previousGraceUntil &&
      GRACE_ELIGIBLE_STATUSES.has(
        normalizedPreviousStatus
      )
    ) {
      return previousGraceUntil;
    }

    /*
     * First failure: establish the deadline now.
     */
    return new Date(
      Date.now() +
        GRACE_PERIOD_MS
    ).toISOString();
  }

  /*
   * Any other status (active, trialing, canceled, incomplete,
   * incomplete_expired, paused, etc.) means there is no
   * currently active payment-failure grace window.
   */
  return null;
}

/*
 * Best-effort: schedule Stripe to cancel the subscription at
 * the grace deadline. This is a defense-in-depth measure — our
 * own database is what actually gates feature access — but it
 * stops Stripe from continuing to retry/charge the card well
 * past the point where Washek has already downgraded the
 * account internally.
 *
 * Failures here are logged but never thrown: they must not
 * block the profile sync, which is the authoritative part of
 * this operation.
 */
async function scheduleGracePeriodCancellation(
  subscriptionId: string,
  cancelAt: Date
) {
  try {
    await stripe.subscriptions.update(
      subscriptionId,
      {
        cancel_at:
          Math.floor(
            cancelAt.getTime() /
              1000
          ),
      }
    );

    console.log(
      '[WASHEK GRACE] Scheduled Stripe cancellation at grace deadline:',
      JSON.stringify({
        subscriptionId,
        cancelAt:
          cancelAt.toISOString(),
      })
    );
  } catch (error) {
    console.error(
      '[WASHEK GRACE] Failed to schedule Stripe cancellation:',
      JSON.stringify({
        subscriptionId,
        error:
          error instanceof
          Error
            ? error.message
            : String(error),
      })
    );
  }
}

/*
 * Best-effort: clear a previously scheduled Stripe cancellation
 * after a payment recovers. Same non-throwing contract as
 * scheduleGracePeriodCancellation().
 */
async function clearGracePeriodCancellation(
  subscriptionId: string
) {
  try {
    await stripe.subscriptions.update(
      subscriptionId,
      {
        cancel_at:
          null,
      }
    );

    console.log(
      '[WASHEK GRACE] Cleared scheduled Stripe cancellation after payment recovery:',
      subscriptionId
    );
  } catch (error) {
    console.error(
      '[WASHEK GRACE] Failed to clear scheduled Stripe cancellation:',
      JSON.stringify({
        subscriptionId,
        error:
          error instanceof
          Error
            ? error.message
            : String(error),
      })
    );
  }
}

function escapeEmailHtml(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatPlanLabel(plan: string): string {
  const normalized = String(plan || '').trim().toLowerCase();
  if (!normalized) return 'paid';
  return normalized.charAt(0).toUpperCase() + normalized.slice(1);
}

/*
 * Best-effort: notify the user by email via Resend when their
 * 3-day payment-failure grace period starts (without canceling).
 * Never throws so it cannot block the authoritative DB sync.
 */
async function sendGracePeriodStartedEmail({
  userId,
  customerId,
  toEmail,
  fullName,
  plan,
  graceUntilIso,
}: {
  userId: string;
  customerId: string | null;
  toEmail?: string | null;
  fullName?: string | null;
  plan: string;
  graceUntilIso: string;
}) {
  try {
    const resendApiKey = String(Deno.env.get('RESEND_API_KEY') || '').trim();
    if (!resendApiKey || resendApiKey.includes('YOUR_')) {
      console.warn('[WASHEK GRACE EMAIL] RESEND_API_KEY not configured; skipping grace-period notification.');
      return;
    }

    let recipient = String(toEmail || '').trim();
    if (!recipient && userId) {
      try {
        const { data: authData } = await supabase.auth.admin.getUserById(userId);
        recipient = String(authData?.user?.email || '').trim();
      } catch {
        // fall through to Stripe customer lookup
      }
    }
    if (!recipient && customerId) {
      try {
        const customer = await stripe.customers.retrieve(customerId);
        if (!('deleted' in customer) && customer.email) {
          recipient = String(customer.email).trim();
        }
      } catch {
        // ignore lookup failure
      }
    }
    if (!recipient) {
      console.warn('[WASHEK GRACE EMAIL] No recipient email found for user:', userId);
      return;
    }

    const fromAddress =
      String(Deno.env.get('CONTACT_EMAIL_FROM') || '').trim() ||
      String(Deno.env.get('CONTACT_FROM_EMAIL') || '').trim() ||
      'WASHEK <onboarding@resend.dev>';
    const appUrl = String(Deno.env.get('APP_URL') || '').trim().replace(/\/+$/, '');
    const profileUrl = appUrl ? `${appUrl}/profile` : '';
    const planLabel = formatPlanLabel(plan);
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
      console.log('[WASHEK GRACE EMAIL] Sent grace-period notice to user:', userId);
    }
  } catch (error) {
    console.error(
      '[WASHEK GRACE EMAIL] Failed to send grace-period notification:',
      error instanceof Error ? error.message : String(error)
    );
  }
}

/*
 * ============================================================
 * PRICE -> PLAN
 * ============================================================
 */

const PLAN_BY_PRICE_ID: Record<
  string,
  string
> = {
  'price_1TTYrbRuQpZftYKRoSyLbQ0c':
    'progress',

  'price_1TTYs8RuQpZftYKR8ZzpNg7x':
    'performance',

  'price_1UMu52RuQpZftYKRmxHnmglG':
    'elite',

  'price_1TTYsWRuQpZftYKRKIm8V10E':
    'elite',
};

/*
 * ============================================================
 * RESPONSE
 * ============================================================
 */

function jsonResponse(
  body: Record<string, unknown>,
  status = 200
) {
  return new Response(
    JSON.stringify(body),
    {
      status,

      headers: {
        ...corsHeaders,

        'Content-Type':
          'application/json',
      },
    }
  );
}

/*
 * ============================================================
 * METADATA HELPERS
 * ============================================================
 */

async function findUserIdByEmail(email: string | null | undefined): Promise<string | null> {
  if (!email || typeof email !== 'string' || !email.trim()) return null;
  const cleanEmail = email.trim().toLowerCase();

  try {
    const { data: profileByEmail, error: profErr } = await supabase
      .from('profiles')
      .select('id')
      .ilike('email', cleanEmail)
      .maybeSingle();
    if (!profErr && profileByEmail?.id) {
      return profileByEmail.id;
    }
  } catch {
    // fall through
  }

  try {
    const { data: rpcUserId, error: rpcErr } = await supabase.rpc('get_user_id_by_email', {
      p_email: cleanEmail,
    });
    if (!rpcErr && typeof rpcUserId === 'string' && rpcUserId.trim()) {
      return rpcUserId.trim();
    }
  } catch {
    // fall through to auth.admin pagination
  }

  try {
    for (let page = 1; page <= 10; page++) {
      const { data: authData, error: authErr } = await supabase.auth.admin.listUsers({
        page,
        perPage: 1000,
      });
      if (authErr || !authData?.users || authData.users.length === 0) break;
      const found = authData.users.find(
        (u) => u.email && u.email.toLowerCase().trim() === cleanEmail
      );
      if (found?.id) {
        return found.id;
      }
      if (authData.users.length < 1000) break;
    }
  } catch {
    // ignore auth admin lookup error
  }

  return null;
}

function getMetadataUserId(
  metadata:
    | Stripe.Metadata
    | null
    | undefined
) {
  const userId =
    metadata?.user_id;

  if (
    typeof userId ===
      'string' &&
    userId.trim()
  ) {
    return userId.trim();
  }

  return null;
}

function getMetadataPlan(
  metadata:
    | Stripe.Metadata
    | null
    | undefined
) {
  const plan =
    String(
      metadata?.plan ||
        ''
    )
      .trim()
      .toLowerCase();

  if (
    plan ===
      'progress' ||
    plan ===
      'performance' ||
    plan ===
      'elite'
  ) {
    return plan;
  }

  return null;
}

function getPlanFromPriceId(
  priceId:
    | string
    | null
    | undefined
) {
  if (!priceId) {
    return null;
  }

  return (
    PLAN_BY_PRICE_ID[
      priceId
    ] ||
    null
  );
}

function trialFieldForPlan(plan: 'progress' | 'performance' | 'elite') {
  if (plan === 'performance') return 'trial_used_performance';
  if (plan === 'elite') return 'trial_used_elite';
  return 'trial_used_progress';
}

function getSubscriptionPlan(
  subscription: Stripe.Subscription
) {
  /*
   * Metadata is authoritative.
   */

  const metadataPlan =
    getMetadataPlan(
      subscription.metadata
    );

  if (
    metadataPlan
  ) {
    return metadataPlan;
  }

  /*
   * Price ID fallback.
   */

  const priceItem =
    subscription
      .items
      .data[0]
      ?.price;

  const priceId =
    priceItem?.id;

  const planFromId =
    getPlanFromPriceId(
      priceId
    );

  if (planFromId) {
    return planFromId;
  }

  /*
   * Amount-based fallback for newly configured prices:
   * Progress: $9.99 (999 cents)
   * Performance: $17.99 (1799 cents)
   * Elite: $34.99 (3499 cents)
   */
  const unitAmount =
    priceItem?.unit_amount;

  if (unitAmount === 999) return 'progress';
  if (unitAmount === 1799) return 'performance';
  if (unitAmount === 3499) return 'elite';

  const productObj = priceItem?.product;
  const productName =
    typeof productObj === 'object' && productObj && 'name' in productObj
      ? String((productObj as any).name || '').toLowerCase()
      : '';
  if (productName.includes('elite')) return 'elite';
  if (productName.includes('performance')) return 'performance';
  if (productName.includes('progress')) return 'progress';

  return null;
}

/*
 * ============================================================
 * USER ID FROM SUBSCRIPTION
 * ============================================================
 */

function getSubscriptionUserId(
  subscription: Stripe.Subscription
) {
  return getMetadataUserId(
    subscription.metadata
  );
}

/*
 * ============================================================
 * STRIPE SUBSCRIPTION -> PROFILE
 * ============================================================
 */

async function syncSubscriptionToProfile(
  subscription: Stripe.Subscription,
  explicitUserId:
    | string
    | null = null,
  explicitPlan:
    | string
    | null = null
) {
  const userId =
    explicitUserId ||
    getSubscriptionUserId(
      subscription
    );

  if (!userId) {
    console.warn(
      `[WASHEK WEBHOOK] syncSubscriptionToProfile called without userId for ${subscription.id}. Skipping.`
    );
    return null;
  }

  const plan =
    explicitPlan ||
    getSubscriptionPlan(
      subscription
    ) ||
    'progress';

  const status =
    String(
      subscription.status ||
        ''
    )
      .trim()
      .toLowerCase();

  const entitled =
    PAID_STATUSES.has(
      status
    );

  const profilePlan =
    entitled
      ? plan
      : 'free';

  const customerId =
    typeof subscription.customer ===
    'string'
      ? subscription.customer
      : subscription.customer?.id ||
        null;

  const priceId =
    subscription
      .items
      .data[0]
      ?.price
      ?.id ||
    null;

  /*
   * ==========================================================
   * PAYMENT-FAILURE GRACE PERIOD
   * ==========================================================
   *
   * Load the profile's PRIOR status/deadline before overwriting
   * them, so we can tell whether this is a brand-new payment
   * failure (establish a deadline), a repeat failure in the
   * same dunning cycle (keep the existing deadline), or a
   * recovery (clear the deadline).
   */

  let priorProfile: any = null;
  const {
    data: priorWithGrace,
    error: priorGraceError,
  } = await supabase
    .from('profiles')
    .select('subscription_status, subscription_grace_until, email, full_name')
    .eq('id', userId)
    .maybeSingle();

  if (!priorGraceError) {
    priorProfile = priorWithGrace;
  } else {
    const { data: priorBasic, error: priorBasicError } = await supabase
      .from('profiles')
      .select('subscription_status')
      .eq('id', userId)
      .maybeSingle();
    if (priorBasicError) {
      throw new Error(
        `Failed to load existing profile before sync: ${priorBasicError.message}`
      );
    }
    priorProfile = priorBasic;
  }

  const previousStatus =
    priorProfile?.subscription_status ||
    null;

  const previousGraceUntil =
    priorProfile?.subscription_grace_until ||
    null;

  const graceUntil =
    computeGraceUntil(
      previousStatus,
      previousGraceUntil,
      status
    );

  console.log(
    '[WASHEK SYNC] Updating profile:',
    JSON.stringify({
      userId,
      subscriptionId:
        subscription.id,
      status,
      plan:
        profilePlan,
      customerId,
      priceId,
      graceUntil,
    })
  );

  const nowIso = new Date().toISOString();

  // Clear conflicting unique index holders on other profile rows before upsert
  if (subscription.id) {
    try {
      await supabase
        .from('profiles')
        .update({ stripe_subscription_id: null, updated_at: nowIso })
        .eq('stripe_subscription_id', subscription.id)
        .neq('id', userId);
    } catch {
      // ignore unique index release note
    }
  }
  if (customerId) {
    try {
      await supabase
        .from('profiles')
        .update({ stripe_customer_id: null, updated_at: nowIso })
        .eq('stripe_customer_id', customerId)
        .neq('id', userId);
    } catch {
      // ignore unique index release note
    }
  }

  const resolvedRawPlan = String(explicitPlan || getSubscriptionPlan(subscription) || (entitled ? plan : '')).toLowerCase().trim();
  const knownTrialPlan =
    resolvedRawPlan === 'progress' || resolvedRawPlan === 'performance' || resolvedRawPlan === 'elite'
      ? resolvedRawPlan
      : null;

  const corePayload = {
    subscription_plan: profilePlan,
    subscription_status: status,
    stripe_subscription_id: subscription.id,
    stripe_customer_id: customerId,
    stripe_price_id: priceId,
    updated_at: nowIso,
  };

  const legacyFullPayload = {
    ...corePayload,
    subscription_grace_until: graceUntil,
    subscription_updated_at: nowIso,
    ...(entitled
      ? { has_used_trial: true, trial_used: true, subscription_cancelled_at: null }
      : status === 'canceled' || status === 'incomplete_expired'
        ? { has_used_trial: true, trial_used: true, subscription_cancelled_at: nowIso }
        : {}),
  };

  const fullPayload = {
    ...legacyFullPayload,
    ...(knownTrialPlan ? { [trialFieldForPlan(knownTrialPlan)]: true } : {}),
  };

  let { data, error } = await supabase
    .from('profiles')
    .upsert({ id: userId, ...fullPayload }, { onConflict: 'id' })
    .select('id, subscription_plan, subscription_status, stripe_subscription_id, stripe_customer_id, stripe_price_id')
    .maybeSingle();

  if (
    error &&
    (error.code === '42703' || /column .* does not exist/i.test(String(error.message || '')))
  ) {
    const midRes = await supabase
      .from('profiles')
      .upsert({ id: userId, ...legacyFullPayload }, { onConflict: 'id' })
      .select('id, subscription_plan, subscription_status, stripe_subscription_id, stripe_customer_id, stripe_price_id')
      .maybeSingle();
    data = midRes.data;
    error = midRes.error;

    if (
      error &&
      (error.code === '42703' || /column .* does not exist/i.test(String(error.message || '')))
    ) {
      const fallbackRes = await supabase
        .from('profiles')
        .upsert({ id: userId, ...corePayload }, { onConflict: 'id' })
        .select('id, subscription_plan, subscription_status, stripe_subscription_id, stripe_customer_id, stripe_price_id')
        .maybeSingle();
      data = fallbackRes.data;
      error = fallbackRes.error;
    }
  }

  if (error) {
    throw new Error(
      `Failed to update profile ${userId}: ${error.message}`
    );
  }

  console.log(
    '[WASHEK SYNC] Profile successfully updated:',
    JSON.stringify(data || { id: userId, ...corePayload })
  );

  /*
   * A grace deadline was just established for the first time
   * this dunning cycle: tell Stripe to cancel the subscription
   * at that same deadline.
   */
  const graceJustEstablished =
    graceUntil !==
      null &&
    graceUntil !==
      previousGraceUntil;

  if (
    graceJustEstablished
  ) {
    await scheduleGracePeriodCancellation(
      subscription.id,
      new Date(
        graceUntil as string
      )
    );
    await sendGracePeriodStartedEmail({
      userId,
      customerId,
      toEmail: priorProfile?.email || null,
      fullName: priorProfile?.full_name || null,
      plan,
      graceUntilIso: graceUntil as string,
    });
  }

  /*
   * A previously active grace deadline was just cleared
   * (payment recovered): remove the scheduled Stripe
   * cancellation so the subscription keeps running normally.
   */
  const graceJustCleared =
    graceUntil ===
      null &&
    previousGraceUntil !==
      null;

  if (
    graceJustCleared
  ) {
    await clearGracePeriodCancellation(
      subscription.id
    );
  }

  return data;
}

/*
 * ============================================================
 * VERIFY PROFILE IS STILL USING THIS SUBSCRIPTION
 * ============================================================
 *
 * THIS PREVENTS THE OLD SUBSCRIPTION'S DELETE EVENT FROM
 * REPLACING THE NEW SUBSCRIPTION WITH FREE.
 * ============================================================
 */

async function profileUsesSubscription(
  userId: string,
  subscriptionId: string
) {
  const {
    data,
    error,
  } =
    await supabase
      .from('profiles')
      .select(
        'stripe_subscription_id'
      )
      .eq(
        'id',
        userId
      )
      .maybeSingle();

  if (error) {
    throw new Error(
      `Unable to verify current profile subscription: ${error.message}`
    );
  }

  return (
    data?.stripe_subscription_id ===
    subscriptionId
  );
}

/*
 * ============================================================
 * CANCEL OLD SUBSCRIPTION
 * ============================================================
 *
 * Called ONLY after the replacement Checkout has successfully
 * completed payment.
 * ============================================================
 */

async function cancelOldSubscription(
  oldSubscriptionId: string,
  newSubscriptionId: string
) {
  if (
    !oldSubscriptionId
  ) {
    return;
  }

  if (
    oldSubscriptionId ===
    newSubscriptionId
  ) {
    return;
  }

  try {
    const oldSubscription =
      await stripe.subscriptions.retrieve(
        oldSubscriptionId
      );

    if (
      oldSubscription.status ===
        'canceled' ||
      oldSubscription.status ===
        'incomplete_expired'
    ) {
      console.log(
        '[WASHEK REPLACEMENT] Old subscription already canceled:',
        oldSubscriptionId
      );

      return;
    }

    console.log(
      '[WASHEK REPLACEMENT] Canceling OLD subscription:',
      JSON.stringify({
        oldSubscriptionId,
        newSubscriptionId,
        oldStatus:
          oldSubscription.status,
      })
    );

    await stripe.subscriptions.cancel(
      oldSubscriptionId
    );

    console.log(
      '[WASHEK REPLACEMENT] OLD subscription canceled:',
      oldSubscriptionId
    );
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : String(error);
    if (errMsg.includes('No such subscription') || errMsg.includes('resource_missing')) {
      console.log('[WASHEK REPLACEMENT] Old subscription not found or already removed in Stripe:', oldSubscriptionId);
      return;
    }
    console.warn(
      `[WASHEK REPLACEMENT] Note canceling old subscription ${oldSubscriptionId}:`,
      errMsg
    );
  }
}

/*
 * ============================================================
 * CHECKOUT SESSION
 * ============================================================
 */

async function handleCheckoutCompleted(
  event: Stripe.Event
) {
  const session =
    event.data
      .object as Stripe.Checkout.Session;

  const subscriptionId =
    typeof session.subscription ===
    'string'
      ? session.subscription
      : session.subscription?.id ||
        null;

  if (!subscriptionId) {
    console.log(
      '[WASHEK CHECKOUT] Checkout has no subscription:',
      session.id
    );

    return;
  }

  /*
   * For normal card payments, Checkout is complete only after
   * the payment is successful.
   *
   * Do not cancel the old subscription if Stripe has not
   * confirmed payment.
   */

  const paymentStatus =
    String(
      session.payment_status ||
        ''
    )
      .trim()
      .toLowerCase();

  const paymentConfirmed =
    paymentStatus ===
      'paid' ||
    paymentStatus ===
      'no_payment_required';

  if (
    !paymentConfirmed
  ) {
    console.log(
      '[WASHEK CHECKOUT] Payment is not confirmed yet:',
      JSON.stringify({
        sessionId:
          session.id,

        paymentStatus,
      })
    );

    return;
  }

  /*
   * Retrieve the NEW subscription directly from Stripe.
   */

  const newSubscription =
    await stripe.subscriptions.retrieve(
      subscriptionId,
      { expand: ['items.data.price.product'] }
    );

  const sessionUserId =
    (typeof session.client_reference_id === 'string' && session.client_reference_id.trim())
      ? session.client_reference_id.trim()
      : getMetadataUserId(
          session.metadata
        );

  const subscriptionUserId =
    getSubscriptionUserId(
      newSubscription
    );

  let userId =
    subscriptionUserId ||
    sessionUserId;

  if (!userId) {
    const customerId =
      typeof session.customer === 'string'
        ? session.customer
        : (session.customer as any)?.id || null;

    if (customerId) {
      const { data: profileByCust } = await supabase
        .from('profiles')
        .select('id')
        .eq('stripe_customer_id', customerId)
        .maybeSingle();
      if (profileByCust?.id) {
        userId = profileByCust.id;
      }
    }
  }

  if (!userId) {
    const customerEmail =
      session.customer_details?.email ||
      (typeof session.customer_email === 'string' ? session.customer_email : null);

    if (customerEmail) {
      userId = await findUserIdByEmail(customerEmail);
    }
  }

  if (!userId && session.customer) {
    try {
      const custId =
        typeof session.customer === 'string'
          ? session.customer
          : (session.customer as any)?.id;
      if (custId) {
        const cust = await stripe.customers.retrieve(custId);
        if (cust && !(cust as any).deleted && (cust as any).email) {
          userId = await findUserIdByEmail((cust as any).email);
        }
      }
    } catch {
      // ignore customer retrieve fallback note
    }
  }

  if (!userId) {
    throw new Error(
      `New subscription ${subscriptionId} is missing metadata.user_id, client_reference_id, and matching account email`
    );
  }

  /*
   * Verify that the metadata on the subscription belongs to
   * the authenticated Washek account before changing anything.
   */

  if (
    subscriptionUserId &&
    sessionUserId &&
    subscriptionUserId !==
      sessionUserId
  ) {
    throw new Error(
      `Checkout session ${session.id} user_id does not match subscription ${subscriptionId}`
    );
  }

  /*
   * ==========================================================
   * 1. SYNC NEW SUBSCRIPTION FIRST
   * ==========================================================
   *
   * This makes the new subscription the current profile
   * subscription before the old subscription is canceled.
   */

  const sessionPlan =
    getMetadataPlan(session.metadata) ||
    getPlanFromPriceId(
      (session as any).line_items?.data?.[0]?.price?.id
    );

  await syncSubscriptionToProfile(
    newSubscription,
    userId,
    sessionPlan
  );

  /*
   * ==========================================================
   * 2. FIND OLD SUBSCRIPTION
   * ==========================================================
   */

  const oldSubscriptionId =
    String(
      session
        ?.metadata
        ?.old_subscription_id ||
        newSubscription
          ?.metadata
          ?.old_subscription_id ||
        ''
    ).trim();

  /*
   * ==========================================================
   * 3. CANCEL OLD ONLY AFTER NEW PAYMENT + SYNC
   * ==========================================================
   */

  if (
    oldSubscriptionId
  ) {
    await cancelOldSubscription(
      oldSubscriptionId,
      newSubscription.id
    );
  }

  console.log(
    '[WASHEK REPLACEMENT] Replacement completed:',
    JSON.stringify({
      userId,
      oldSubscriptionId:
        oldSubscriptionId ||
        null,
      newSubscriptionId:
        newSubscription.id,
      plan:
        getSubscriptionPlan(
          newSubscription
        ),
    })
  );
}

/*
 * ============================================================
 * SUBSCRIPTION EVENT
 * ============================================================
 */

async function handleSubscriptionEvent(
  event: Stripe.Event,
  subscriptionId: string
) {
  /*
   * Prevent out-of-order events for the SAME subscription using direct table checks
   * to avoid any Postgres function overload ambiguity.
   */
  try {
    const { data: existingEvent } = await supabase
      .from('stripe_subscription_events')
      .select('event_created')
      .eq('event_id', event.id)
      .maybeSingle();

    if (existingEvent) {
      console.log(
        '[WASHEK WEBHOOK] Ignoring duplicate subscription event:',
        event.id
      );
      return;
    }

    const { data: latestEvent } = await supabase
      .from('stripe_subscription_events')
      .select('event_created')
      .eq('subscription_id', subscriptionId)
      .order('event_created', { ascending: false })
      .limit(1)
      .maybeSingle();

    const eventCreatedNum = Number(event.created || 0);
    const latestCreatedNum = Number(latestEvent?.event_created || 0);

    if (latestEvent && eventCreatedNum < latestCreatedNum) {
      console.log(
        '[WASHEK WEBHOOK] Ignoring stale subscription event:',
        event.id
      );
      return;
    }

    await supabase
      .from('stripe_subscription_events')
      .upsert({
        event_id: event.id,
        event_type: event.type,
        subscription_id: subscriptionId,
        event_created: eventCreatedNum,
      }, { onConflict: 'event_id', ignoreDuplicates: true });
  } catch (err) {
    console.warn('[WASHEK WEBHOOK] Subscription event ordering check note:', err);
  }

  const subscription =
    await stripe.subscriptions.retrieve(
      subscriptionId,
      { expand: ['items.data.price.product'] }
    );

  let userId =
    getSubscriptionUserId(
      subscription
    );

  if (!userId) {
    const { data: profileBySub } = await supabase
      .from('profiles')
      .select('id')
      .eq('stripe_subscription_id', subscriptionId)
      .maybeSingle();

    if (profileBySub?.id) {
      userId = profileBySub.id;
    }
  }

  const customerId =
    typeof subscription.customer === 'string'
      ? subscription.customer
      : (subscription.customer as any)?.id || null;

  if (!userId && customerId) {
    const { data: profileByCust } = await supabase
      .from('profiles')
      .select('id')
      .eq('stripe_customer_id', customerId)
      .maybeSingle();

    if (profileByCust?.id) {
      userId = profileByCust.id;
    }
  }

  if (!userId && customerId) {
    try {
      const cust = await stripe.customers.retrieve(customerId);
      if (cust && !(cust as any).deleted && (cust as any).email) {
        userId = await findUserIdByEmail((cust as any).email);
      }
    } catch (custErr) {
      console.warn('[WASHEK WEBHOOK] Customer retrieve note:', custErr);
    }
  }

  if (!userId) {
    try {
      const sessions = await stripe.checkout.sessions.list({
        subscription: subscriptionId,
        limit: 1,
      });
      if (sessions?.data?.length > 0) {
        const s = sessions.data[0];
        const sUid = (typeof s.client_reference_id === 'string' && s.client_reference_id.trim())
          ? s.client_reference_id.trim()
          : getMetadataUserId(s.metadata);

        if (sUid) {
          userId = sUid;
        } else {
          const sEmail = s.customer_details?.email || (typeof s.customer_email === 'string' ? s.customer_email : null);
          if (sEmail) {
            userId = await findUserIdByEmail(sEmail);
          }
        }
      }
    } catch (sessErr) {
      console.warn('[WASHEK WEBHOOK] Sessions lookup note:', sessErr);
    }
  }

  if (!userId) {
    console.log(
      `[WASHEK WEBHOOK] Subscription ${subscriptionId} does not match an existing profile. Event acknowledged cleanly.`
    );
    return;
  }

  // Backfill metadata onto Stripe subscription only when missing/mismatched
  try {
    const resolvedPlan = getSubscriptionPlan(subscription) || 'progress';
    if (
      subscription.metadata?.user_id !== userId ||
      subscription.metadata?.plan !== resolvedPlan
    ) {
      await stripe.subscriptions.update(subscriptionId, {
        metadata: {
          user_id: userId,
          plan: resolvedPlan,
        },
      });
    }
  } catch (updErr) {
    console.warn('[WASHEK WEBHOOK] Subscription metadata backfill note:', updErr);
  }

  /*
   * ==========================================================
   * CRITICAL REPLACEMENT PROTECTION
   * ==========================================================
   *
   * If this event belongs to an OLD subscription that has
   * already been replaced, NEVER let it overwrite the NEW
   * subscription in profiles.
   */

  if (
    event.type ===
      'customer.subscription.deleted' &&
    !(await profileUsesSubscription(
      userId,
      subscriptionId
    ))
  ) {
    console.log(
      '[WASHEK REPLACEMENT] Ignoring deletion of old subscription:',
      JSON.stringify({
        userId,
        deletedSubscriptionId:
          subscriptionId,
      })
    );

    return;
  }

  // Even if stripe_subscription_id matched or was unset, check Stripe customer for a newer active/trialing subscription before downgrading
  if (event.type === 'customer.subscription.deleted' && customerId) {
    try {
      const custSubs = await stripe.subscriptions.list({
        customer: customerId,
        status: 'all',
        limit: 10,
        expand: ['data.items.data.price.product'],
      });
      const newerEntitled = (custSubs?.data || []).find(
        (s) => s.id !== subscriptionId && PAID_STATUSES.has(String(s.status || '').toLowerCase().trim())
      );
      if (newerEntitled) {
        console.log(
          '[WASHEK REPLACEMENT] Found newer active subscription on customer; syncing instead of downgrading:',
          JSON.stringify({ userId, deletedSubscriptionId: subscriptionId, newerSubscriptionId: newerEntitled.id })
        );
        await syncSubscriptionToProfile(newerEntitled, userId);
        return;
      }
    } catch (custCheckErr) {
      console.warn('[WASHEK WEBHOOK] Customer replacement check note:', custCheckErr);
    }
  }

  /*
   * For created/updated events, a new replacement subscription
   * is allowed to become the current subscription.
   */

  await syncSubscriptionToProfile(
    subscription,
    userId
  );
}

/*
 * ============================================================
 * INVOICE EVENT
 * ============================================================
 */

async function handleInvoiceEvent(
  event: Stripe.Event
) {
  const invoice =
    event.data
      .object as any;

  const rawSub =
    invoice.subscription ||
    invoice.parent?.subscription_details?.subscription ||
    invoice.lines?.data?.[0]?.subscription ||
    null;

  const subscriptionId =
    typeof rawSub ===
    'string'
      ? rawSub
      : rawSub?.id ||
        null;

  if (!subscriptionId) {
    console.log(
      '[WASHEK INVOICE] Invoice has no subscription:',
      event.id
    );

    return;
  }

  /*
   * Successful/failed invoice events still synchronize the
   * current Stripe subscription state.
   */

  await handleSubscriptionEvent(
    event,
    subscriptionId
  );
}

/*
 * ============================================================
 * WEBHOOK IDEMPOTENCY
 * ============================================================
 */

async function claimWebhookEvent(
  event: Stripe.Event
) {
  try {
    const {
      data,
      error,
    } =
      await supabase.rpc(
        'claim_stripe_webhook_event',
        {
          p_event_id:
            event.id,

          p_event_type:
            event.type,

          p_event_created:
            event.created,
        }
      );

    if (!error) {
      return data === true;
    }

    console.warn(
      '[WASHEK WEBHOOK] claim_stripe_webhook_event RPC fallback:',
      error.message
    );
  } catch (rpcErr) {
    console.warn('[WASHEK WEBHOOK] Idempotency RPC note:', rpcErr);
  }

  try {
    const { data: existing } = await supabase
      .from('stripe_webhook_events')
      .select('event_id, status')
      .eq('event_id', event.id)
      .maybeSingle();

    if (existing?.status === 'succeeded') {
      return false;
    }

    await supabase
      .from('stripe_webhook_events')
      .upsert(
        {
          event_id: event.id,
          event_type: event.type,
          event_created: event.created,
          status: 'processing',
        },
        { onConflict: 'event_id' }
      );
  } catch (fallbackErr) {
    console.warn('[WASHEK WEBHOOK] Table idempotency fallback skipped:', fallbackErr);
  }

  return true;
}

/*
 * ============================================================
 * WEBHOOK RESULT
 * ============================================================
 */

async function markWebhookEvent(
  eventId: string,
  status:
    | 'succeeded'
    | 'failed',
  errorMessage:
    | string
    | null = null
) {
  const {
    error,
  } =
    await supabase
      .from(
        'stripe_webhook_events'
      )
      .update({
        status,

        processed_at:
          new Date().toISOString(),

        last_error:
          errorMessage,
      })
      .eq(
        'event_id',
        eventId
      );

  if (error) {
    console.error(
      '[WASHEK WEBHOOK] Could not update webhook record:',
      error
    );
  }
}

/*
 * ============================================================
 * MAIN WEBHOOK
 * ============================================================
 */

Deno.serve(
  async (req) => {
    if (
      req.method ===
      'OPTIONS'
    ) {
      return new Response(
        'ok',
        {
          status:
            200,

          headers:
            corsHeaders,
        }
      );
    }

    if (
      req.method !==
      'POST'
    ) {
      return jsonResponse(
        {
          error:
            'Method not allowed',
        },
        405
      );
    }

    const signature =
      req.headers.get(
        'stripe-signature'
      );

    if (!signature) {
      return jsonResponse(
        {
          error:
            'Missing Stripe signature',
        },
        400
      );
    }

    /*
     * Stripe signature verification MUST use the raw body.
     */

    const body =
      await req.text();

    let event:
      Stripe.Event;

    try {
      event =
        await stripe.webhooks.constructEventAsync(
          body,
          signature,
          webhookSecret
        );
    } catch (error) {
      console.error(
        '[WASHEK WEBHOOK] Invalid Stripe signature:',
        error
      );

      return jsonResponse(
        {
          error:
            'Invalid Stripe signature',
        },
        400
      );
    }

    console.log(
      '[WASHEK WEBHOOK] Received:',
      JSON.stringify({
        id:
          event.id,

        type:
          event.type,

        created:
          event.created,
      })
    );

    try {
      /*
       * ======================================================
       * IDEMPOTENCY
       * ======================================================
       */

      const shouldProcess =
        await claimWebhookEvent(
          event
        );

      if (
        !shouldProcess
      ) {
        console.log(
          '[WASHEK WEBHOOK] Duplicate event ignored:',
          event.id
        );

        return jsonResponse({
          received:
            true,

          duplicate:
            true,
        });
      }

      /*
       * ======================================================
       * CHECKOUT
       * ======================================================
       */

      switch (
        event.type
      ) {
        case 'checkout.session.completed':
        case 'checkout.session.async_payment_succeeded': {
          await handleCheckoutCompleted(
            event
          );

          break;
        }

        /*
         * ====================================================
         * SUBSCRIPTIONS
         * ====================================================
         */

        case 'customer.subscription.created':
        case 'customer.subscription.updated':
        case 'customer.subscription.deleted':
        case 'customer.subscription.paused':
        case 'customer.subscription.resumed': {
          const subscriptionId =
            (() => {
              const object =
                event.data
                  .object as any;

              if (
                typeof object.id ===
                'string'
              ) {
                return object.id;
              }

              return null;
            })();

          if (
            !subscriptionId
          ) {
            throw new Error(
              `Could not determine subscription ID for ${event.type}`
            );
          }

          await handleSubscriptionEvent(
            event,
            subscriptionId
          );

          break;
        }

        /*
         * ====================================================
         * INVOICES
         * ====================================================
         */

        case 'invoice.paid':
        case 'invoice.payment_succeeded':
        case 'invoice.payment_failed':
        case 'invoice.finalization_failed': {
          await handleInvoiceEvent(
            event
          );

          break;
        }

        default: {
          console.log(
            '[WASHEK WEBHOOK] Event not used:',
            event.type
          );
        }
      }

      await markWebhookEvent(
        event.id,
        'succeeded'
      );

      console.log(
        '[WASHEK WEBHOOK] Successfully processed:',
        event.id
      );

      return jsonResponse({
        received:
          true,
      });
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : String(error);

      console.error(
        '[WASHEK WEBHOOK] Processing failed:',
        JSON.stringify({
          eventId:
            event.id,

          eventType:
            event.type,

          error:
            message,
        })
      );

      /*
       * Mark failed so Stripe's retry can process it again.
       */

      await markWebhookEvent(
        event.id,
        'failed',
        message
      );

      return jsonResponse(
        {
          error:
            'Webhook processing failed',
        },
        500
      );
    }
  }
);
