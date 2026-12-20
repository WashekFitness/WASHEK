import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? ''
const SERVICE_ROLE_KEY =
  Deno.env.get('SERVICE_ROLE_KEY') ??
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ??
  ''

function getSupabaseAnonKey(): string {
  const publishableKeysRaw = Deno.env.get('SUPABASE_PUBLISHABLE_KEYS')
  if (publishableKeysRaw) {
    try {
      const keys = JSON.parse(publishableKeysRaw)
      if (keys?.default) return keys.default
    } catch {
      // fall through
    }
  }
  return (
    Deno.env.get('SUPABASE_ANON_KEY') ??
    Deno.env.get('SUPABASE_PUBLISHABLE_KEY') ??
    ''
  )
}

const SUPABASE_ANON_KEY = getSupabaseAnonKey()

const STRIPE_SECRET_KEY = Deno.env.get('STRIPE_SECRET_KEY') ?? ''
const APP_URL =
  Deno.env.get('APP_URL') ||
  'https://washek.ai.studio'

if (
  !SUPABASE_URL ||
  !SERVICE_ROLE_KEY ||
  !STRIPE_SECRET_KEY ||
  !APP_URL
) {
  throw new Error('Missing required environment variables')
}

/*
 * ============================================================
 * CORS
 * ============================================================
 *
 * This function is called directly from the browser via
 * supabase.functions.invoke(). Because that call sends an
 * Authorization header and a JSON body, the browser first
 * issues a CORS preflight (OPTIONS) request. Without these
 * headers and an OPTIONS handler below, the browser blocks
 * the request before it ever reaches this function, and
 * supabase-js surfaces it as:
 *
 *   "Failed to send a request to the Edge Function"
 *
 * This matches the corsHeaders pattern already used in the
 * other Edge Functions in this project (cancel-subscription,
 * delete-account, send-contact-email, stripe-webhooks,
 * ai-generate).
 */

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods':
    'POST, OPTIONS',
}

const supabaseAdmin = createClient(
  SUPABASE_URL,
  SERVICE_ROLE_KEY,
  {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  },
)

const PRICE_IDS = {
  progress: 'price_1TTYrbRuQpZftYKRoSyLbQ0c',
  performance: 'price_1TTYs8RuQpZftYKR8ZzpNg7x',
  elite: 'price_1UMu52RuQpZftYKRmxHnmglG',
} as const

const STRIPE_MANAGED_PAYMENTS_API_VERSION = '2026-04-22.dahlia'
const STRIPE_MANAGED_PAYMENTS_FALLBACK_VERSIONS = [
  '2026-03-25.preview',
  '2025-03-31.basil',
] as const

const VALID_PLANS = new Set([
  'progress',
  'performance',
  'elite',
])

const ACTIVE_STATUSES = new Set([
  'active',
  'trialing',
  'past_due',
  'unpaid',
])

const GRACE_PERIOD_MS = 3 * 24 * 60 * 60 * 1000

function isWithinGraceWindow(status: string, graceUntil?: string | null): boolean {
  const st = String(status || '').toLowerCase().trim()
  if (st === 'active' || st === 'trialing') return true
  if (st === 'past_due' || st === 'unpaid') {
    if (!graceUntil) {
      return st === 'past_due'
    }
    const graceMs = Date.parse(String(graceUntil))
    return Number.isFinite(graceMs) && graceMs > Date.now()
  }
  return false
}

type Plan = keyof typeof PRICE_IDS

function jsonResponse(
  body: Record<string, unknown>,
  status = 200,
): Response {
  return new Response(
    JSON.stringify(body),
    {
      status,
      headers: {
        'Content-Type': 'application/json',
        ...corsHeaders,
      },
    },
  )
}

async function getAuthenticatedUser(
  req: Request,
) {
  const authorization = req.headers.get('Authorization')

  if (!authorization) {
    throw new Error('Missing Authorization header')
  }

  const token = authorization.replace(/^Bearer\s+/i, '').trim()

  if (!token) {
    throw new Error('Missing access token')
  }

  const {
    data: { user: adminVerifiedUser },
    error: adminError,
  } = await supabaseAdmin.auth.getUser(token)

  if (!adminError && adminVerifiedUser) {
    return adminVerifiedUser
  }

  if (adminError) {
    console.warn('[CHECKOUT] supabaseAdmin.auth.getUser rejected token:', adminError.message)
  }

  if (SUPABASE_ANON_KEY) {
    const supabaseUserClient = createClient(
      SUPABASE_URL,
      SUPABASE_ANON_KEY,
      {
        global: {
          headers: {
            Authorization: `Bearer ${token}`,
          },
        },
        auth: {
          autoRefreshToken: false,
          persistSession: false,
        },
      },
    )

    const {
      data: { user },
      error,
    } = await supabaseUserClient.auth.getUser(token)

    if (!error && user) {
      return user
    }
    if (error) {
      console.warn('[CHECKOUT] supabaseUserClient.auth.getUser rejected token:', error.message)
    }
  }

  const reason = adminError?.message || 'Unauthorized'
  throw new Error(`Unauthorized: ${reason}`)
}

async function stripeRequest(
  path: string,
  options: {
    method?: string
    body?: URLSearchParams
    stripeVersion?: string
  } = {},
) {
  const controller = new AbortController()
  const timerId = setTimeout(() => controller.abort(), 10_000)

  try {
    const response = await fetch(
      `https://api.stripe.com/v1/${path}`,
      {
        method: options.method ?? 'GET',
        headers: {
          Authorization: `Bearer ${STRIPE_SECRET_KEY}`,
          'Stripe-Version':
            options.stripeVersion ?? STRIPE_MANAGED_PAYMENTS_API_VERSION,
          ...(options.body
            ? {
                'Content-Type':
                  'application/x-www-form-urlencoded',
              }
            : {}),
        },
        body: options.body,
        signal: controller.signal,
      },
    )

    const text = await response.text()

    let data: any

    try {
      data = JSON.parse(text)
    } catch {
      data = {
        raw: text,
      }
    }

    if (!response.ok) {
      const message =
        data?.error?.message ??
        `Stripe request failed with status ${response.status}`

      throw new Error(message)
    }

    return data
  } finally {
    clearTimeout(timerId)
  }
}

async function getProfile(userId: string) {
  const {
    data,
    error,
  } = await supabaseAdmin
    .from('profiles')
    .select(
      [
        'subscription_plan',
        'subscription_status',
        'stripe_subscription_id',
        'stripe_customer_id',
        'stripe_price_id',
        'has_used_trial',
        'trial_used',
        'trial_used_progress',
        'trial_used_performance',
        'trial_used_elite',
        'subscription_cancelled_at',
        'subscription_grace_until',
        'subscription_updated_at',
      ].join(','),
    )
    .eq('id', userId)
    .maybeSingle()

  if (error) {
    // Graceful fallback if optional per-plan trial columns are not yet present in profiles
    const { data: midData, error: midError } = await supabaseAdmin
      .from('profiles')
      .select(
        [
          'subscription_plan',
          'subscription_status',
          'stripe_subscription_id',
          'stripe_customer_id',
          'stripe_price_id',
          'has_used_trial',
          'trial_used',
          'subscription_cancelled_at',
          'subscription_grace_until',
          'subscription_updated_at',
        ].join(','),
      )
      .eq('id', userId)
      .maybeSingle()

    if (!midError) {
      return midData
    }

    const { data: baseData, error: baseError } = await supabaseAdmin
      .from('profiles')
      .select(
        [
          'subscription_plan',
          'subscription_status',
          'stripe_subscription_id',
          'stripe_customer_id',
          'stripe_price_id',
        ].join(','),
      )
      .eq('id', userId)
      .maybeSingle()

    if (baseError) {
      throw new Error(
        `Failed to load profile: ${baseError.message}`,
      )
    }

    return baseData
  }

  return data
}

async function getStripeSubscription(
  subscriptionId: string,
) {
  return await stripeRequest(
    `subscriptions/${encodeURIComponent(subscriptionId)}`,
  )
}

async function verifySubscriptionOwnership(
  subscription: any,
  userId: string,
  profile: any,
) {
  const metadataUserId =
    subscription?.metadata?.user_id

  if (
    metadataUserId &&
    metadataUserId !== userId
  ) {
    throw new Error(
      'Current Stripe subscription does not belong to this user',
    )
  }

  const profileSubscriptionId =
    profile?.stripe_subscription_id

  if (
    profileSubscriptionId &&
    subscription?.id !== profileSubscriptionId
  ) {
    throw new Error(
      'Current Stripe subscription does not match the user profile',
    )
  }

  const profileCustomerId =
    profile?.stripe_customer_id

  const subscriptionCustomerId =
    typeof subscription?.customer === 'string'
      ? subscription.customer
      : subscription?.customer?.id

  if (
    profileCustomerId &&
    subscriptionCustomerId &&
    profileCustomerId !== subscriptionCustomerId
  ) {
    throw new Error(
      'Current Stripe customer does not match the user profile',
    )
  }
}

function getPlanFromPriceId(
  priceId: string | null | undefined,
): Plan | null {
  if (!priceId) {
    return null
  }

  for (const [plan, id] of Object.entries(PRICE_IDS)) {
    if (id === priceId) {
      return plan as Plan
    }
  }

  if (priceId === 'price_1TTYsWRuQpZftYKRKIm8V10E') {
    return 'elite'
  }

  return null
}

function trialFieldForPlan(plan: Plan): 'trial_used_progress' | 'trial_used_performance' | 'trial_used_elite' {
  if (plan === 'performance') return 'trial_used_performance'
  if (plan === 'elite') return 'trial_used_elite'
  return 'trial_used_progress'
}

function resolvePlanSyncFromSub(sub: any): Plan | null {
  const metaPlan = String(sub?.metadata?.plan || '').toLowerCase().trim()
  if (VALID_PLANS.has(metaPlan)) {
    return metaPlan as Plan
  }
  const priceObj = sub?.items?.data?.[0]?.price || null
  const priceId = typeof priceObj === 'string' ? priceObj : priceObj?.id
  const fromId = getPlanFromPriceId(priceId)
  if (fromId) return fromId
  const unitAmount = priceObj?.unit_amount
  if (unitAmount === 999) return 'progress'
  if (unitAmount === 1799) return 'performance'
  if (unitAmount === 3499) return 'elite'
  const prodObj = priceObj?.product
  const text = `${typeof prodObj === 'object' && prodObj?.name ? prodObj.name : ''} ${priceObj?.nickname || ''} ${priceObj?.lookup_key || ''}`.toLowerCase()
  if (text.includes('elite')) return 'elite'
  if (text.includes('performance')) return 'performance'
  if (text.includes('progress')) return 'progress'
  return null
}

async function resolveTrialUsedByPlan(params: {
  profile: any
  customerId: string | null
  email?: string | null
}): Promise<Record<Plan, boolean>> {
  const { profile, customerId, email } = params
  const profilePlanRaw = String(profile?.subscription_plan || '').toLowerCase().trim()
  const profilePricePlan = getPlanFromPriceId(profile?.stripe_price_id)

  const used: Record<Plan, boolean> = {
    progress: Boolean(
      profile?.trial_used_progress ||
        profilePlanRaw === 'progress' ||
        profilePricePlan === 'progress',
    ),
    performance: Boolean(
      profile?.trial_used_performance ||
        profilePlanRaw === 'performance' ||
        profilePricePlan === 'performance',
    ),
    elite: Boolean(
      profile?.trial_used_elite ||
        profilePlanRaw === 'elite' ||
        profilePricePlan === 'elite',
    ),
  }

  // Inspect Stripe subscription history for this customer when a Stripe customer exists
  // or when this account already shows canceled/legacy trial state (never sweeps unrelated brand-new accounts).
  const candidateCustomerIds = new Set<string>()
  if (customerId && customerId.startsWith('cus_')) {
    candidateCustomerIds.add(customerId)
  }

  const hasAccountPriorBillingSignal = Boolean(
    customerId ||
      profile?.stripe_subscription_id ||
      profile?.has_used_trial ||
      profile?.trial_used ||
      profile?.subscription_status === 'canceled',
  )

  const cleanEmail = String(email || '').toLowerCase().trim()
  if (hasAccountPriorBillingSignal && candidateCustomerIds.size === 0 && cleanEmail) {
    try {
      const custRes = await stripeRequest(
        `customers?email=${encodeURIComponent(cleanEmail)}&limit=10`,
      )
      for (const c of custRes?.data || []) {
        if (c?.id && !c.deleted) {
          candidateCustomerIds.add(c.id)
        }
      }
    } catch {
      // non-fatal
    }
  }

  for (const cid of candidateCustomerIds) {
    try {
      const subsRes = await stripeRequest(
        `subscriptions?customer=${encodeURIComponent(cid)}&status=all&limit=100&expand[]=data.items.data.price.product`,
      )
      for (const sub of subsRes?.data || []) {
        const subPlan = resolvePlanSyncFromSub(sub)
        if (subPlan) {
          used[subPlan] = true
        }
      }
    } catch {
      // non-fatal
    }
  }

  return used
}

const TIER_EXPECTED_AMOUNTS: Record<Plan, number> = {
  progress: 999,
  performance: 1799,
  elite: 3499,
}

const TIER_NAME_ALIASES: Record<Plan, string[]> = {
  progress: ['progress', 'daily progression'],
  performance: ['performance', 'high performance'],
  elite: ['elite', 'masterclass'],
}

async function resolveActiveStripePriceId(
  plan: Plan,
  configuredPriceId: string,
  stripeVersion: string,
): Promise<string | null> {
  const expectedAmount = TIER_EXPECTED_AMOUNTS[plan]
  const aliases = TIER_NAME_ALIASES[plan]
  let configuredProductId: string | null = null

  try {
    const existingPrice = await stripeRequest(
      `prices/${encodeURIComponent(configuredPriceId)}?expand[]=product`,
      { stripeVersion },
    )
    const prod = existingPrice?.product
    const prodActive = typeof prod === 'object' && prod ? prod.active !== false : true
    if (existingPrice?.active === true && prodActive && existingPrice?.id) {
      return String(existingPrice.id)
    }
    configuredProductId =
      typeof prod === 'string' ? prod : prod?.id ? String(prod.id) : null
  } catch {
    configuredProductId = null
  }

  const textMatchesPlan = (text: string): boolean => {
    const lower = text.toLowerCase()
    return aliases.some((alias) => lower.includes(alias))
  }

  const pickBestPrice = (prices: any[], requireNameOrMetaMatch: boolean): string | null => {
    const scored: Array<{ id: string; score: number; created: number }> = []
    for (const p of prices || []) {
      if (!p?.id || p.active !== true) continue
      if (p.type && p.type !== 'recurring') continue
      const prodObj = typeof p.product === 'object' && p.product ? p.product : null
      if (prodObj && prodObj.active === false) continue

      const metaPlan = String(
        p.metadata?.plan || prodObj?.metadata?.plan || '',
      )
        .toLowerCase()
        .trim()
      const combinedText = [
        prodObj?.name || '',
        prodObj?.description || '',
        p.nickname || '',
        p.lookup_key || '',
      ]
        .join(' ')
        .trim()
      const nameMatches = textMatchesPlan(combinedText)
      const metaMatches = metaPlan === plan
      const amountMatches = p.unit_amount === expectedAmount

      if (requireNameOrMetaMatch && !metaMatches && !nameMatches && !amountMatches) {
        continue
      }

      let score = 0
      if (metaMatches) score += 100
      if (nameMatches) score += 60
      if (amountMatches) score += 30
      if (p.recurring?.interval === 'month') score += 20

      if (score > 0 || !requireNameOrMetaMatch) {
        scored.push({
          id: String(p.id),
          score,
          created: Number(p.created || 0),
        })
      }
    }
    scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : b.created - a.created))
    return scored[0]?.id || null
  }

  // 1. Check active recurring prices on the same Product as the configured price
  if (configuredProductId) {
    try {
      const prodPrices = await stripeRequest(
        `prices?product=${encodeURIComponent(configuredProductId)}&active=true&type=recurring&limit=20&expand[]=data.product`,
        { stripeVersion },
      )
      const match = pickBestPrice(prodPrices?.data || [], false)
      if (match) return match
    } catch {
      // fall through
    }
  }

  // 2. Check active Products matching the plan name/metadata (catches recreated Products or >100 prices)
  try {
    const activeProducts = await stripeRequest(
      'products?active=true&limit=100&expand[]=data.default_price',
      { stripeVersion },
    )
    const matchingProducts = (activeProducts?.data || []).filter((prod: any) => {
      if (!prod?.id || prod.active === false) return false
      const metaPlan = String(prod.metadata?.plan || '').toLowerCase().trim()
      const text = `${prod.name || ''} ${prod.description || ''}`
      return metaPlan === plan || textMatchesPlan(text)
    })

    const productPriceCandidates: any[] = []
    for (const prod of matchingProducts) {
      const defPrice = typeof prod.default_price === 'object' ? prod.default_price : null
      if (defPrice?.id && defPrice.active === true) {
        productPriceCandidates.push({
          ...defPrice,
          product: prod,
        })
      }
      try {
        const prodPrices = await stripeRequest(
          `prices?product=${encodeURIComponent(prod.id)}&active=true&type=recurring&limit=20&expand[]=data.product`,
          { stripeVersion },
        )
        for (const item of prodPrices?.data || []) {
          productPriceCandidates.push(item)
        }
      } catch {
        // continue checking other matching products
      }
    }
    const match = pickBestPrice(productPriceCandidates, false)
    if (match) return match
  } catch {
    // fall through to price list scan
  }

  // 3. Scan active recurring prices across Stripe (up to 3 pages)
  try {
    let startingAfter = ''
    const collected: any[] = []
    for (let page = 0; page < 3; page++) {
      const query = startingAfter
        ? `prices?active=true&type=recurring&limit=100&starting_after=${encodeURIComponent(startingAfter)}&expand[]=data.product`
        : 'prices?active=true&type=recurring&limit=100&expand[]=data.product'
      const batch = await stripeRequest(query, { stripeVersion })
      const items = batch?.data || []
      collected.push(...items)
      if (!batch?.has_more || items.length === 0) break
      startingAfter = String(items[items.length - 1]?.id || '')
      if (!startingAfter) break
    }
    const match = pickBestPrice(collected, true)
    if (match) return match
  } catch {
    // ignore lookup failure
  }

  return null
}

async function createCheckoutSession(params: {
  userId: string
  email: string | undefined
  plan: Plan
  customerId: string | null
  oldSubscriptionId: string | null
  hasUsedTrial?: boolean
  appUrl?: string
}) {
  const {
    userId,
    email,
    plan,
    customerId,
    oldSubscriptionId,
    hasUsedTrial = false,
    appUrl = APP_URL,
  } = params

  const baseUrl = (appUrl || APP_URL).replace(/\/+$/, '')

  const body = new URLSearchParams()

  body.set('mode', 'subscription')
  body.set(
    'line_items[0][price]',
    PRICE_IDS[plan],
  )
  body.set(
    'line_items[0][quantity]',
    '1',
  )

  body.set(
    'success_url',
    `${baseUrl}/subscription-return?plan=${encodeURIComponent(plan)}&session_id={CHECKOUT_SESSION_ID}&trial=${!hasUsedTrial}`,
  )

  body.set(
    'cancel_url',
    `${baseUrl}/profile?checkout=canceled`,
  )

  body.set(
    'client_reference_id',
    userId,
  )

  if (customerId) {
    body.set('customer', customerId)
  } else if (email) {
    body.set('customer_email', email)
  }

  body.set(
    'metadata[user_id]',
    userId,
  )

  body.set(
    'metadata[plan]',
    plan,
  )

  body.set(
    'metadata[has_used_trial]',
    String(hasUsedTrial),
  )

  if (oldSubscriptionId) {
    body.set(
      'metadata[old_subscription_id]',
      oldSubscriptionId,
    )
  }

  body.set(
    'subscription_data[metadata][user_id]',
    userId,
  )

  body.set(
    'subscription_data[metadata][plan]',
    plan,
  )

  if (!hasUsedTrial) {
    body.set(
      'subscription_data[trial_period_days]',
      '7',
    )
  }

  if (oldSubscriptionId) {
    body.set(
      'subscription_data[metadata][old_subscription_id]',
      oldSubscriptionId,
    )
  }

  /*
   * IMPORTANT:
   *
   * Do NOT use:
   *
   * payment_settings[save_default_payment_method]
   *
   * on the Checkout Session.
   *
   * That is not a valid Checkout Session parameter.
   *
   * Checkout will handle the payment collection itself.
   */

  body.set('payment_method_collection', 'always')
  body.set('managed_payments[enabled]', 'true')

  const triedTaxCodes = new Set<string>()
  const ensureManagedPaymentsProductTaxCode = async (
    priceId: string,
    stripeVersion: string,
  ): Promise<boolean> => {
    try {
      const priceObj = await stripeRequest(
        `prices/${encodeURIComponent(priceId)}?expand[]=product`,
        { stripeVersion },
      )
      const prodObj = priceObj?.product
      const prodId = typeof prodObj === 'string' ? prodObj : prodObj?.id
      const currentTaxCode = typeof prodObj === 'object' ? String(prodObj?.tax_code || '').trim() : ''
      if (!prodId) return false
      const candidateTaxCodes = ['txcd_10103000', 'txcd_10103001', 'txcd_10000000']
      const nextTaxCode = candidateTaxCodes.find(
        (code) => code !== currentTaxCode && !triedTaxCodes.has(code),
      )
      if (!nextTaxCode) return false
      triedTaxCodes.add(nextTaxCode)
      const taxBody = new URLSearchParams()
      taxBody.set('tax_code', nextTaxCode)
      await stripeRequest(
        `products/${encodeURIComponent(String(prodId))}`,
        {
          method: 'POST',
          body: taxBody,
          stripeVersion,
        },
      )
      console.log(`[CHECKOUT] Updated Stripe Product ${prodId} tax_code to ${nextTaxCode} for Managed Payments.`)
      return true
    } catch (taxErr: any) {
      console.warn('[CHECKOUT] Unable to auto-set digital tax_code on Stripe Product:', taxErr?.message || taxErr)
      return false
    }
  }

  const createWithCustomerAndPriceFallback = async (stripeVersion: string) => {
    const attemptCreate = async () => {
      try {
        return await stripeRequest(
          'checkout/sessions',
          {
            method: 'POST',
            body,
            stripeVersion,
          },
        )
      } catch (err: any) {
        const errMsg = String(err?.message || '')
        if (customerId && email && /no such customer|deleted customer|resource_missing/i.test(errMsg)) {
          body.delete('customer')
          body.set('customer_email', email)
          return await stripeRequest(
            'checkout/sessions',
            {
              method: 'POST',
              body,
              stripeVersion,
            },
          )
        }
        throw err
      }
    }

    let strippedPaymentMethodCollection = false

    for (let retry = 0; retry < 6; retry++) {
      try {
        return await attemptCreate()
      } catch (err: any) {
        const errMsg = String(err?.message || '')
        if (/price specified is inactive|only accepts active prices|no such price/i.test(errMsg)) {
          const activePriceId = await resolveActiveStripePriceId(
            plan,
            PRICE_IDS[plan],
            stripeVersion,
          )
          if (activePriceId && activePriceId !== body.get('line_items[0][price]')) {
            console.warn(
              `[CHECKOUT] Configured price ${PRICE_IDS[plan]} for "${plan}" is inactive/missing; using active Stripe price ${activePriceId}.`,
            )
            body.set('line_items[0][price]', activePriceId)
            continue
          }
          throw new Error(
            `The Stripe price for the ${plan} plan (${PRICE_IDS[plan]}) is inactive in Stripe and no active monthly replacement price was found. Activate a monthly price for ${plan} in your Stripe Dashboard.`,
          )
        }

        if (/tax_code|tax code|eligible.*product|digital/i.test(errMsg)) {
          const activePriceId = String(body.get('line_items[0][price]') || PRICE_IDS[plan])
          const healedTaxCode = await ensureManagedPaymentsProductTaxCode(activePriceId, stripeVersion)
          if (healedTaxCode) {
            continue
          }
        }

        if (!strippedPaymentMethodCollection && /payment_method_collection/i.test(errMsg)) {
          strippedPaymentMethodCollection = true
          body.delete('payment_method_collection')
          continue
        }

        throw err
      }
    }
    return await attemptCreate()
  }

  const versionsToTry = [
    STRIPE_MANAGED_PAYMENTS_API_VERSION,
    ...STRIPE_MANAGED_PAYMENTS_FALLBACK_VERSIONS,
  ]

  let lastError: unknown = null
  for (let i = 0; i < versionsToTry.length; i++) {
    const version = versionsToTry[i]
    try {
      return await createWithCustomerAndPriceFallback(version)
    } catch (err: any) {
      lastError = err
      const errMsg = String(err?.message || '')
      const isVersionOrParamMismatch =
        /invalid stripe-version|stripe-version|api version|unrecognized.*version|unknown parameter.*managed_payments|managed_payments.*unknown|managed_payments.*not.*available/i.test(
          errMsg,
        )
      if (!isVersionOrParamMismatch || i === versionsToTry.length - 1) {
        throw err
      }
      console.warn(
        `[CHECKOUT] Retrying Checkout Session creation with Stripe-Version ${versionsToTry[i + 1]} after error on ${version}: ${errMsg}`,
      )
    }
  }

  throw lastError
}

async function resolvePlanFromStripeObjects(
  session: any,
  subscription: any,
  fallbackPlan?: string | null,
): Promise<Plan | null> {
  const metaPlan = String(
    subscription?.metadata?.plan ||
      session?.metadata?.plan ||
      '',
  )
    .toLowerCase()
    .trim()
  if (VALID_PLANS.has(metaPlan)) {
    return metaPlan as Plan
  }

  const priceObj =
    subscription?.items?.data?.[0]?.price ||
    session?.line_items?.data?.[0]?.price ||
    null
  const priceId = typeof priceObj === 'string' ? priceObj : priceObj?.id
  const fromId = getPlanFromPriceId(priceId)
  if (fromId) return fromId

  const unitAmount = priceObj?.unit_amount
  if (unitAmount === 999) return 'progress'
  if (unitAmount === 1799) return 'performance'
  if (unitAmount === 3499) return 'elite'

  let productObj = priceObj?.product
  if (typeof productObj === 'string' && productObj.startsWith('prod_')) {
    try {
      productObj = await stripeRequest(`products/${encodeURIComponent(productObj)}`)
    } catch {
      productObj = null
    }
  }

  const productMetaPlan = String(productObj?.metadata?.plan || '').toLowerCase().trim()
  if (VALID_PLANS.has(productMetaPlan)) {
    return productMetaPlan as Plan
  }

  const productName = String(
    productObj?.name ||
      priceObj?.nickname ||
      priceObj?.lookup_key ||
      '',
  )
    .toLowerCase()
    .trim()
  if (productName.includes('elite')) return 'elite'
  if (productName.includes('performance')) return 'performance'
  if (productName.includes('progress')) return 'progress'

  const cleanFallback = String(fallbackPlan || '').toLowerCase().trim()
  if (VALID_PLANS.has(cleanFallback)) {
    return cleanFallback as Plan
  }

  return null
}

async function saveVerifiedProfileSubscription(params: {
  userId: string
  email?: string | null
  plan: Plan
  subStatus: string
  customerId: string | null
  subscriptionId: string | null
  priceId: string | null
  graceUntil?: string | null
}) {
  const { userId, email, plan, subStatus, customerId, subscriptionId, priceId, graceUntil } = params
  const now = new Date().toISOString()

  // Clear conflicting unique index holders on other profile rows before upsert
  if (subscriptionId) {
    try {
      await supabaseAdmin
        .from('profiles')
        .update({ stripe_subscription_id: null, updated_at: now })
        .eq('stripe_subscription_id', subscriptionId)
        .neq('id', userId)
    } catch {
      // ignore unique index release fallback
    }
  }
  if (customerId) {
    try {
      await supabaseAdmin
        .from('profiles')
        .update({ stripe_customer_id: null, updated_at: now })
        .eq('stripe_customer_id', customerId)
        .neq('id', userId)
    } catch {
      // ignore unique index release fallback
    }
  }

  const normalizedStatus = String(subStatus || 'active').toLowerCase().trim()
  const resolvedGraceUntil =
    normalizedStatus === 'past_due' || normalizedStatus === 'unpaid'
      ? graceUntil || null
      : null

  const baseUpdate: Record<string, unknown> = {
    subscription_plan: plan,
    subscription_status: normalizedStatus,
    stripe_customer_id: customerId,
    stripe_subscription_id: subscriptionId,
    stripe_price_id: priceId,
    updated_at: now,
  }

  const fullUpdate: Record<string, unknown> = {
    ...baseUpdate,
    ...(email ? { email: String(email).toLowerCase().trim() } : {}),
    has_used_trial: true,
    trial_used: true,
    [trialFieldForPlan(plan)]: true,
    subscription_grace_until: resolvedGraceUntil,
    subscription_cancelled_at: null,
    subscription_updated_at: now,
  }

  let { error: upErr } = await supabaseAdmin
    .from('profiles')
    .upsert({ id: userId, ...fullUpdate }, { onConflict: 'id' })

  if (upErr && (upErr.code === '42703' || /column .* does not exist/i.test(upErr.message || ''))) {
    const {
      trial_used_progress: _p,
      trial_used_performance: _perf,
      trial_used_elite: _e,
      ...legacyFullUpdate
    } = fullUpdate
    const midRetry = await supabaseAdmin
      .from('profiles')
      .upsert({ id: userId, ...legacyFullUpdate }, { onConflict: 'id' })
    upErr = midRetry.error

    if (upErr && (upErr.code === '42703' || /column .* does not exist/i.test(upErr.message || ''))) {
      const retry = await supabaseAdmin
        .from('profiles')
        .upsert({ id: userId, ...baseUpdate }, { onConflict: 'id' })
      upErr = retry.error
    }
  }

  if (upErr) {
    throw new Error(`Failed to save verified subscription: ${upErr.message}`)
  }
}

async function findUserIdByEmail(email: string): Promise<string | null> {
  const normalizedEmail = email.toLowerCase().trim()
  if (!normalizedEmail) return null

  const { data: profileByEmail } = await supabaseAdmin
    .from('profiles')
    .select('id')
    .ilike('email', normalizedEmail)
    .maybeSingle()

  if (profileByEmail?.id) {
    return profileByEmail.id
  }

  const { data: rpcUserId, error: rpcErr } = await supabaseAdmin.rpc('get_user_id_by_email', {
    p_email: normalizedEmail,
  })
  if (!rpcErr && typeof rpcUserId === 'string' && rpcUserId.trim()) {
    return rpcUserId.trim()
  }

  let page = 1
  const perPage = 200
  while (page <= 10) {
    const { data, error } = await supabaseAdmin.auth.admin.listUsers({
      page,
      perPage,
    })
    if (error || !data?.users?.length) break
    const match = data.users.find(
      (u) => u.email?.toLowerCase().trim() === normalizedEmail,
    )
    if (match?.id) return match.id
    if (data.users.length < perPage) break
    page += 1
  }

  return null
}

async function syncProfileFromCheckoutSession(
  userId: string | null,
  email: string | undefined,
  sessionId: string,
  hintedPlan?: string | null,
) {
  const session = await stripeRequest(
    `checkout/sessions/${encodeURIComponent(sessionId)}?expand[]=subscription&expand[]=line_items`,
  )

  const sessionUid =
    (typeof session?.client_reference_id === 'string' && session.client_reference_id.trim()) ||
    (typeof session?.metadata?.user_id === 'string' && session.metadata.user_id.trim()) ||
    ''
  const sessionEmail = String(
    session?.customer_details?.email || session?.customer_email || '',
  )
    .toLowerCase()
    .trim()
  const userEmail = String(email || '').toLowerCase().trim()

  if (userId && sessionUid && sessionUid !== userId) {
    throw new Error('Checkout session does not belong to this Washek account.')
  }

  let targetUid = userId || sessionUid || ''
  if (!targetUid && (sessionEmail || userEmail)) {
    const lookupEmail = sessionEmail || userEmail
    const matchedByEmail = await findUserIdByEmail(lookupEmail)
    if (matchedByEmail) {
      targetUid = matchedByEmail
    }
  }

  if (!targetUid) {
    throw new Error('Could not match Checkout Session to a Washek profile.')
  }

  const paymentStatus = String(session?.payment_status || '').toLowerCase().trim()
  const paymentConfirmed =
    paymentStatus === 'paid' || paymentStatus === 'no_payment_required'

  const subObj =
    typeof session?.subscription === 'object' && session?.subscription
      ? session.subscription
      : typeof session?.subscription === 'string'
        ? await stripeRequest(
            `subscriptions/${encodeURIComponent(session.subscription)}?expand[]=items.data.price.product`,
          )
        : null

  const subStatus = String(
    subObj?.status || (paymentConfirmed ? 'active' : 'incomplete'),
  )
    .toLowerCase()
    .trim()
  const isEntitledStatus =
    subStatus === 'active' ||
    subStatus === 'trialing' ||
    subStatus === 'past_due'

  const resolvedPlan = await resolvePlanFromStripeObjects(
    session,
    subObj,
    hintedPlan,
  )

  if (!paymentConfirmed || !isEntitledStatus || !resolvedPlan) {
    return {
      verified: false,
      db_synced: false,
      payment_status: paymentStatus,
      subscription_status: subStatus,
      plan: resolvedPlan,
    }
  }

  const customerId =
    typeof session?.customer === 'string'
      ? session.customer
      : session?.customer?.id || null
  const subscriptionId = subObj?.id || (typeof session?.subscription === 'string' ? session.subscription : null)
  const priceId = subObj?.items?.data?.[0]?.price?.id || session?.line_items?.data?.[0]?.price?.id || null

  await saveVerifiedProfileSubscription({
    userId: targetUid,
    email: userEmail || sessionEmail || null,
    plan: resolvedPlan,
    subStatus,
    customerId,
    subscriptionId,
    priceId,
  })

  const oldSubId = String(
    session?.metadata?.old_subscription_id || subObj?.metadata?.old_subscription_id || '',
  ).trim()
  if (oldSubId && oldSubId !== subscriptionId) {
    try {
      await stripeRequest(`subscriptions/${encodeURIComponent(oldSubId)}`, {
        method: 'DELETE',
      })
    } catch {
      // ignore if already canceled
    }
  }

  return {
    verified: true,
    db_synced: true,
    plan: resolvedPlan,
    status: subStatus,
    subscription_id: subscriptionId,
    customer_id: customerId,
  }
}

async function syncUserSubscriptionFromStripe(
  userId: string,
  email: string | undefined,
  hintedPlan?: string | null,
) {
  const profile: any = await getProfile(userId)
  const cleanEmail = String(email || '').toLowerCase().trim()
  const rawEmail = String(email || '').trim()
  const cancelledAtMs = profile?.subscription_cancelled_at
    ? Date.parse(String(profile.subscription_cancelled_at)) || 0
    : 0
  const isCreatedAfterCancellation = (createdEpochSeconds: unknown) => {
    if (!cancelledAtMs) return true
    const createdMs = Number(createdEpochSeconds || 0) * 1000
    // Stripe stores `created` in whole integer seconds; allow 1000ms tolerance for sub-second rounding
    return createdMs + 1000 >= cancelledAtMs
  }

  const candidateCustomerIds = new Set<string>()
  if (profile?.stripe_customer_id && String(profile.stripe_customer_id).startsWith('cus_')) {
    candidateCustomerIds.add(String(profile.stripe_customer_id).trim())
  }

  const entitledSubscriptions: Array<{ sub: any; graceUntil: string | null }> = []
  let confirmedNoActiveInStripe = false
  let sawTerminalStatus = ''
  const seenSubIds = new Set<string>()

  const evaluateCandidateSub = async (sub: any) => {
    if (!sub?.id || seenSubIds.has(sub.id)) return
    seenSubIds.add(sub.id)
    const st = String(sub?.status || '').toLowerCase().trim()
    if (!isCreatedAfterCancellation(sub?.created)) {
      return
    }
    if (st === 'active' || st === 'trialing') {
      if (sub?.cancel_at && !sub?.cancel_at_period_end) {
        try {
          const body = new URLSearchParams()
          body.set('cancel_at', '')
          await stripeRequest(`subscriptions/${encodeURIComponent(sub.id)}`, {
            method: 'POST',
            body,
          })
        } catch {
          // non-fatal
        }
      }
      entitledSubscriptions.push({ sub, graceUntil: null })
      return
    }
    if (st === 'past_due' || st === 'unpaid') {
      const existingGrace = profile?.subscription_grace_until ? String(profile.subscription_grace_until) : null
      let effectiveGrace = existingGrace
      if (!effectiveGrace && st === 'past_due') {
        effectiveGrace = new Date(Date.now() + GRACE_PERIOD_MS).toISOString()
        if (!sub?.cancel_at) {
          try {
            const body = new URLSearchParams()
            body.set('cancel_at', String(Math.floor(Date.parse(effectiveGrace) / 1000)))
            await stripeRequest(`subscriptions/${encodeURIComponent(sub.id)}`, {
              method: 'POST',
              body,
            })
          } catch {
            // non-fatal
          }
        }
      }
      if (isWithinGraceWindow(st, effectiveGrace)) {
        entitledSubscriptions.push({ sub, graceUntil: effectiveGrace })
      } else {
        sawTerminalStatus = 'unpaid'
        if (st === 'past_due' || st === 'unpaid') {
          try {
            await stripeRequest(`subscriptions/${encodeURIComponent(sub.id)}`, {
              method: 'DELETE',
            })
          } catch {
            // non-fatal if already canceled
          }
        }
      }
      return
    }
    if (['canceled', 'incomplete_expired', 'paused'].includes(st)) {
      sawTerminalStatus = sawTerminalStatus || st
    }
  }

  if (profile?.stripe_subscription_id && String(profile.stripe_subscription_id).startsWith('sub_')) {
    try {
      const directSub = await stripeRequest(
        `subscriptions/${encodeURIComponent(profile.stripe_subscription_id)}?expand[]=items.data.price.product`,
      )
      confirmedNoActiveInStripe = true
      const directCustId =
        typeof directSub?.customer === 'string' ? directSub.customer : directSub?.customer?.id
      if (directCustId) {
        candidateCustomerIds.add(directCustId)
      }
      await evaluateCandidateSub(directSub)
    } catch {
      // ignore stale subscription lookup
    }
  }

  if (cleanEmail) {
    try {
      const searchRes = await stripeRequest(
        `customers/search?query=${encodeURIComponent(`email:"${cleanEmail}"`)}&limit=10`,
      )
      for (const cust of searchRes?.data || []) {
        if (cust?.id && !cust.deleted) {
          candidateCustomerIds.add(cust.id)
        }
      }
    } catch {
      // fall through to exact customers list lookup
    }

    for (const emailVariant of Array.from(new Set([cleanEmail, rawEmail].filter(Boolean)))) {
      try {
        const listRes = await stripeRequest(
          `customers?email=${encodeURIComponent(emailVariant)}&limit=10`,
        )
        for (const cust of listRes?.data || []) {
          if (cust?.id && !cust.deleted) {
            candidateCustomerIds.add(cust.id)
          }
        }
      } catch {
        // ignore list failure
      }
    }
  }

  for (const custId of candidateCustomerIds) {
    try {
      const subsRes = await stripeRequest(
        `subscriptions?customer=${encodeURIComponent(custId)}&status=all&limit=20&expand[]=data.items.data.price.product`,
      )
      confirmedNoActiveInStripe = true
      for (const sub of subsRes?.data || []) {
        await evaluateCandidateSub(sub)
      }
    } catch {
      // ignore per-customer lookup failure
    }
  }

  // Fallback: inspect recent Stripe Checkout Sessions for matching userId / client_reference_id / email
  // (covers Payment Links where customer email might differ or webhook didn't run)
  if (entitledSubscriptions.length === 0) {
    try {
      const sessionsRes = await stripeRequest('checkout/sessions?limit=30')
      const matchingPaidSessions = (sessionsRes?.data || []).filter((s: any) => {
        if (!isCreatedAfterCancellation(s?.created)) {
          return false
        }
        const paymentStatus = String(s?.payment_status || '').toLowerCase().trim()
        if (paymentStatus !== 'paid' && paymentStatus !== 'no_payment_required') {
          return false
        }
        const sUid = String(s?.client_reference_id || s?.metadata?.user_id || '').trim()
        const sEmail = String(s?.customer_details?.email || s?.customer_email || '')
          .toLowerCase()
          .trim()
        const sCust = typeof s?.customer === 'string' ? s.customer : s?.customer?.id || ''
        return (
          (sUid && sUid === userId) ||
          (cleanEmail && sEmail && sEmail === cleanEmail) ||
          (sCust && candidateCustomerIds.has(sCust))
        )
      })

      for (const s of matchingPaidSessions) {
        if (s?.customer) {
          const sCust = typeof s.customer === 'string' ? s.customer : s.customer?.id
          if (sCust) candidateCustomerIds.add(sCust)
        }
        if (s?.subscription) {
          const subId = typeof s.subscription === 'string' ? s.subscription : s.subscription?.id
          if (subId) {
            try {
              const fetchedSub = await stripeRequest(
                `subscriptions/${encodeURIComponent(subId)}?expand[]=items.data.price.product`,
              )
              confirmedNoActiveInStripe = true
              await evaluateCandidateSub(fetchedSub)
            } catch {
              // ignore missing subscription
            }
          }
        }
      }
    } catch {
      // ignore checkout session scan failure
    }
  }

  if (entitledSubscriptions.length > 0) {
    const statusPriority: Record<string, number> = {
      active: 4,
      trialing: 3,
      past_due: 2,
      unpaid: 1,
    }
    entitledSubscriptions.sort((a, b) => {
      const prioDiff =
        (statusPriority[String(b.sub?.status || '').toLowerCase()] || 0) -
        (statusPriority[String(a.sub?.status || '').toLowerCase()] || 0)
      if (prioDiff !== 0) return prioDiff
      return Number(b.sub?.created || 0) - Number(a.sub?.created || 0)
    })

    const bestEntry = entitledSubscriptions[0]
    const bestSub = bestEntry.sub
    const subStatus = String(bestSub?.status || 'active').toLowerCase().trim()
    const customerId =
      typeof bestSub?.customer === 'string'
        ? bestSub.customer
        : bestSub?.customer?.id || Array.from(candidateCustomerIds)[0] || null
    const priceId = bestSub?.items?.data?.[0]?.price?.id || null
    const resolvedPlan =
      (await resolvePlanFromStripeObjects(null, bestSub, hintedPlan)) || 'progress'

    await saveVerifiedProfileSubscription({
      userId,
      email: cleanEmail || null,
      plan: resolvedPlan,
      subStatus,
      customerId,
      subscriptionId: bestSub.id,
      priceId,
      graceUntil: bestEntry.graceUntil,
    })

    return {
      verified: true,
      db_synced: true,
      customer_found: true,
      plan: resolvedPlan,
      status: subStatus,
      grace_until: bestEntry.graceUntil,
      subscription_id: bestSub.id,
      customer_id: customerId,
    }
  }

  const firstCustomerId = Array.from(candidateCustomerIds)[0] || null
  const terminalStatus = sawTerminalStatus || 'canceled'
  const profileHasStalePaidState =
    (profile?.subscription_plan && String(profile.subscription_plan).toLowerCase() !== 'free') ||
    ['active', 'trialing', 'past_due', 'unpaid'].includes(
      String(profile?.subscription_status || '').toLowerCase().trim(),
    ) ||
    Boolean(profile?.stripe_subscription_id)

  if (confirmedNoActiveInStripe && profileHasStalePaidState) {
    const now = new Date().toISOString()
    const baseDowngrade = {
      subscription_plan: 'free',
      subscription_status: terminalStatus,
      stripe_subscription_id: null,
      ...(firstCustomerId ? { stripe_customer_id: firstCustomerId } : {}),
      updated_at: now,
    }
    const prevPlanRaw = String(profile?.subscription_plan || '').toLowerCase().trim()
    const prevPlan = VALID_PLANS.has(prevPlanRaw)
      ? (prevPlanRaw as Plan)
      : getPlanFromPriceId(profile?.stripe_price_id)
    const fullDowngrade = {
      ...baseDowngrade,
      ...(prevPlan ? { [trialFieldForPlan(prevPlan)]: true } : {}),
      subscription_grace_until: null,
      subscription_cancelled_at: now,
      subscription_updated_at: now,
    }
    let { error: downErr } = await supabaseAdmin
      .from('profiles')
      .update(fullDowngrade)
      .eq('id', userId)
    if (downErr && (downErr.code === '42703' || /column .* does not exist/i.test(downErr.message || ''))) {
      const {
        trial_used_progress: _p,
        trial_used_performance: _perf,
        trial_used_elite: _e,
        ...legacyDowngrade
      } = fullDowngrade
      const midDown = await supabaseAdmin.from('profiles').update(legacyDowngrade).eq('id', userId)
      if (midDown.error && (midDown.error.code === '42703' || /column .* does not exist/i.test(midDown.error.message || ''))) {
        await supabaseAdmin.from('profiles').update(baseDowngrade).eq('id', userId)
      }
    }

    return {
      verified: false,
      downgraded: true,
      db_synced: true,
      customer_found: candidateCustomerIds.size > 0,
      customer_id: firstCustomerId,
      plan: 'free',
      status: terminalStatus,
      reason: 'Stripe confirmed no active or in-grace subscription; account downgraded to free.',
    }
  }

  // If Stripe customer exists (even if customer row was created before subscription finished), save stripe_customer_id
  // without unlocking paid access unless an active/trialing subscription actually exists.
  if (firstCustomerId && !profile?.stripe_customer_id) {
    try {
      await supabaseAdmin
        .from('profiles')
        .upsert(
          { id: userId, stripe_customer_id: firstCustomerId, updated_at: new Date().toISOString() },
          { onConflict: 'id' },
        )
    } catch {
      // non-fatal
    }
  }

  return {
    verified: false,
    downgraded: false,
    plan: 'free',
    status: candidateCustomerIds.size > 0 ? terminalStatus : 'inactive',
    customer_found: candidateCustomerIds.size > 0,
    customer_id: firstCustomerId,
    reason:
      candidateCustomerIds.size > 0
        ? 'Stripe customer exists, but no active or trialing subscription was found yet.'
        : 'No Stripe customer found for this account yet.',
  }
}

Deno.serve(async (req) => {
  /*
   * Handle the browser's CORS preflight request first, before
   * any auth/body parsing. This MUST return 2xx with the
   * corsHeaders or the browser will never send the real POST.
   */
  if (req.method === 'OPTIONS') {
    return new Response('ok', {
      status: 200,
      headers: corsHeaders,
    })
  }

  try {
    if (req.method !== 'POST') {
      return jsonResponse(
        {
          success: false,
          error: 'Method not allowed',
        },
        405,
      )
    }

    const requestBody =
      await req.json().catch(() => null)

    const action =
      typeof requestBody?.action === 'string'
        ? requestBody.action.toLowerCase().trim()
        : 'create'

    if (action === 'verify_session') {
      const sessionId =
        typeof requestBody?.session_id === 'string'
          ? requestBody.session_id.trim()
          : ''
      if (!sessionId) {
        return jsonResponse(
          { success: false, verified: false, error: 'Missing session_id' },
          400,
        )
      }
      const optionalUser = await getAuthenticatedUser(req).catch(() => null)
      const fallbackUid =
        optionalUser?.id ||
        (typeof requestBody?.user_id === 'string' ? requestBody.user_id.trim() : null)
      const fallbackEmail =
        optionalUser?.email ||
        (typeof requestBody?.email === 'string' ? requestBody.email.trim() : undefined)
      if (!optionalUser && !sessionId.startsWith('cs_')) {
        throw new Error('Unauthorized')
      }
      const hintedPlan =
        typeof requestBody?.plan === 'string' ? requestBody.plan.trim() : null
      const verified = await syncProfileFromCheckoutSession(
        fallbackUid,
        fallbackEmail,
        sessionId,
        hintedPlan,
      )
      return jsonResponse({
        success: verified.verified,
        ...verified,
      })
    }

    if (action === 'confirm_redirect') {
      const optionalUser = await getAuthenticatedUser(req).catch(() => null)
      const sessionId =
        typeof requestBody?.session_id === 'string' && requestBody.session_id.trim().startsWith('cs_')
          ? requestBody.session_id.trim()
          : ''

      if (!optionalUser && !sessionId) {
        return jsonResponse({ success: false, verified: false, error: 'Authentication or session_id required' }, 401)
      }

      const hintedPlan =
        typeof requestBody?.plan === 'string' ? requestBody.plan.toLowerCase().trim() : null

      if (sessionId) {
        const verified = await syncProfileFromCheckoutSession(
          optionalUser?.id || (typeof requestBody?.user_id === 'string' ? requestBody.user_id.trim() : null),
          optionalUser?.email || (typeof requestBody?.email === 'string' ? requestBody.email.trim() : undefined),
          sessionId,
          hintedPlan,
        )
        return jsonResponse(
          {
            success: verified.verified,
            ...verified,
          },
          verified.verified ? 200 : 202,
        )
      }

      if (optionalUser) {
        const synced = await syncUserSubscriptionFromStripe(
          optionalUser.id,
          optionalUser.email,
          hintedPlan,
        )
        return jsonResponse(
          {
            success: synced.verified,
            ...synced,
          },
          synced.verified ? 200 : 202,
        )
      }

      return jsonResponse({ success: false, verified: false, error: 'Unable to verify redirect payment.' }, 202)
    }

    const user =
      await getAuthenticatedUser(req)

    if (action === 'sync_subscription') {
      const hintedPlan =
        typeof requestBody?.plan === 'string' ? requestBody.plan.trim() : null
      const synced = await syncUserSubscriptionFromStripe(
        user.id,
        user.email,
        hintedPlan,
      )
      return jsonResponse({
        success: synced.verified,
        ...synced,
      })
    }

    const requestedPlan =
      typeof requestBody?.plan === 'string'
        ? requestBody.plan.toLowerCase().trim()
        : ''

    const requestedAppUrl =
      typeof requestBody?.app_url === 'string' && requestBody.app_url.trim()
        ? requestBody.app_url.trim()
        : undefined

    if (!VALID_PLANS.has(requestedPlan)) {
      return jsonResponse(
        {
          success: false,
          error: 'Invalid subscription plan',
        },
        400,
      )
    }

    const plan =
      requestedPlan as Plan

    let profile =
      await getProfile(user.id)

    if (!profile) {
      await supabaseAdmin
        .from('profiles')
        .upsert(
          {
            id: user.id,
          },
          { onConflict: 'id', ignoreDuplicates: true },
        )
      profile = await getProfile(user.id)
    }

    if (!profile) {
      return jsonResponse(
        {
          success: false,
          error: 'Profile not found',
        },
        404,
      )
    }

    /*
     * If the user is already on the requested plan,
     * there is nothing to purchase.
     */
    if (
      profile.subscription_plan === plan &&
      ACTIVE_STATUSES.has(
        profile.subscription_status ?? '',
      )
    ) {
      return jsonResponse({
        success: true,
        action: 'already_active',
        plan,
      })
    }

    let customerId =
      profile.stripe_customer_id ?? null

    let oldSubscriptionId: string | null = null

    /*
     * PAID -> PAID behavior:
     *
     * 1. Find the current Stripe subscription.
     * 2. DO NOT cancel it.
     * 3. Create a completely NEW Checkout subscription.
     * 4. Put the old subscription ID in metadata.
     * 5. The webhook cancels the old subscription ONLY
     *    after the new payment/subscription succeeds.
     */
    if (profile.stripe_subscription_id) {
      try {
        const currentSubscription =
          await getStripeSubscription(
            profile.stripe_subscription_id,
          )

        await verifySubscriptionOwnership(
          currentSubscription,
          user.id,
          profile,
        )

        const stripeCustomerId =
          typeof currentSubscription.customer ===
          'string'
            ? currentSubscription.customer
            : currentSubscription.customer?.id

        if (stripeCustomerId) {
          customerId = stripeCustomerId
        }

        if (
          ACTIVE_STATUSES.has(
            currentSubscription.status,
          )
        ) {
          oldSubscriptionId =
            currentSubscription.id
        }
      } catch (subLookupErr) {
        console.warn(
          '[CHECKOUT] Ignoring stale/mismatched previous subscription:',
          subLookupErr instanceof Error
            ? subLookupErr.message
            : String(subLookupErr),
        )
        oldSubscriptionId = null
      }
    }

    const trialUsedByPlan = await resolveTrialUsedByPlan({
      profile,
      customerId,
      email: user.email,
    })
    const hasUsedTrial = trialUsedByPlan[plan]

    const session =
      await createCheckoutSession({
        userId: user.id,
        email: user.email,
        plan,
        customerId,
        oldSubscriptionId,
        hasUsedTrial,
        appUrl: requestedAppUrl,
      })

    if (!session?.url) {
      throw new Error(
        'Stripe did not return a Checkout URL',
      )
    }

    const managedPaymentsEnabled = Boolean(session?.managed_payments?.enabled)

    console.log(
      '[CHECKOUT] Created new Checkout Session',
      {
        user_id: user.id,
        plan,
        has_used_trial_for_plan: hasUsedTrial,
        session_id: session.id,
        customer_id: customerId,
        old_subscription_id:
          oldSubscriptionId,
        managed_payments_enabled: managedPaymentsEnabled,
      },
    )

    return jsonResponse({
      success: true,
      action: 'checkout',
      url: session.url,
      session_id: session.id,
      trial: !hasUsedTrial,
      trial_used_by_plan: trialUsedByPlan,
      managed_payments_enabled: managedPaymentsEnabled,
      replacing_subscription:
        Boolean(oldSubscriptionId),
      old_subscription_id:
        oldSubscriptionId,
    })
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : String(error)

    console.error(
      '[CHECKOUT] create-checkout-session failed:',
      message,
    )

    const statusCode =
      /unauthorized|missing authorization|missing access token/i.test(message)
        ? 401
        : 500

    return jsonResponse(
      {
        success: false,
        error: message,
      },
      statusCode,
    )
  }
})
