// Moving between the parts of the Mavera platform with one login.
// Front Desk (frontdesk.mavera.ai) is a separate app; a short-lived signed token takes the signed-in person there
// without a second password. Front Desk's API checks the token with the shared FRONTDESK_SSO_SECRET.
import { SignJWT } from 'jose';
import { z } from 'zod';
import type { AuthContext } from '@/http';
import { validate } from '@/lib/mavera/sm-shared';
import { hasProduct } from '@/lib/mavera/tenant-shared';
import { accountById, isAgencyAdmin } from '@/lib/mavera/tenant.server';
import { smRequest } from '@/lib/mavera/sm-api.server';
import { primaryFrontendUrl } from '@/config';

export const FRONT_DESK_AUDIENCE = 'mavera-front-desk';
export const PLATFORM_ISSUER = 'mavera-ai';
/** Long enough for one page load; the token is single use on Front Desk's side (jti). */
const TOKEN_SECONDS = 120;

export const frontDeskUrl = (env: Record<string, string | undefined> = process.env) =>
  (env['FRONTDESK_URL'] || 'https://frontdesk.mavera.ai').replace(/\/+$/, '');

/**
 * Where "Front Desk" in the platform switcher goes for this business. With FRONTDESK_SSO_SECRET set, the link
 * carries a 2-minute signed token (in the #fragment, so it never reaches server logs); without it, Front Desk's
 * own sign-in page. Only for businesses whose plan includes Front Desk.
 */
/**
 * The business's own GHL sub-account: n8n creates one for every business at sign-up (sm/brands returns it). Front
 * Desk works in it too, so agents, numbers and calendars stay with the business. Null when it can't be read.
 */
async function ghlLocationFor(clientId: string): Promise<string | null> {
  try {
    const { brands } = await smRequest<{ brands?: Array<Record<string, unknown>> }>(`sm/brands?client_id=${encodeURIComponent(clientId)}`);
    const id = brands?.find((b) => b['client_id'] === clientId)?.['ghl_location_id'];
    return typeof id === 'string' && /^[A-Za-z0-9_-]{6,64}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

export async function frontDeskLink(ctx: AuthContext, input: unknown, env: Record<string, string | undefined> = process.env) {
  // next: the Front Desk page to open, e.g. /setup for the guided setup after onboarding.
  const data = validate(z.object({ account_id: z.string().uuid(), next: z.enum(['/', '/setup']).optional() }))(input);
  const account = await accountById(ctx.db, ctx.userId, data.account_id);
  if (!hasProduct(account, 'front_desk')) throw new Error('Your plan does not include Front Desk. Change your plan in Manage plan & billing to add it.');
  const base = frontDeskUrl(env);
  const secret = env['FRONTDESK_SSO_SECRET'];
  // ?sso=off tells Front Desk's sign-in page not to send the person straight back here (no loop).
  if (!secret || secret.length < 32) return { url: `${base}/login?sso=off`, signed_in: false };
  const next = data.next && data.next !== '/' ? `?next=${encodeURIComponent(data.next)}` : '';

  const [user, membership, agencyAdmin, doc, ghlLocation] = await Promise.all([
    ctx.db.users.findOne({ _id: ctx.userId }, { projection: { name: 1, email: 1 } }),
    ctx.db.subAccountMemberships.findOne({ sub_account_id: account.id, user_id: ctx.userId, revoked_at: null }),
    isAgencyAdmin(ctx.db, ctx.userId, account.agency_id),
    ctx.db.subAccounts.findOne({ id: account.id }, { projection: { onboarding: 1 } }),
    ghlLocationFor(account.client_id),
  ]);
  // The onboarding answers, so Front Desk's setup can create the agent from them without asking again.
  const { saved_at: _saved, ...profile } = doc?.onboarding ?? {};
  const token = await new SignJWT({
    email: user?.email ?? ctx.user.email,
    name: user?.name ?? null,
    account_id: account.id,
    client_id: account.client_id,
    business_name: account.name,
    plan: account.plan ?? 'socials',
    products: account.products ?? ['socials'],
    // Voice minutes a month the plan includes, so Front Desk can count usage against them.
    voice_minutes: account.monthly_voice_minutes ?? 0,
    role: agencyAdmin || membership?.role === 'admin' ? 'admin' : 'member',
    profile,
    // The business's GHL sub-account, so a new Front Desk workspace uses it instead of the shared one.
    ...(ghlLocation ? { ghl_location_id: ghlLocation } : {}),
  })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setIssuer(PLATFORM_ISSUER)
    .setAudience(FRONT_DESK_AUDIENCE)
    .setSubject(ctx.userId)
    .setJti(crypto.randomUUID())
    .setIssuedAt()
    .setExpirationTime(`${TOKEN_SECONDS}s`)
    .sign(new TextEncoder().encode(secret));
  return { url: `${base}/sso${next}#token=${token}`, signed_in: true };
}

// ---------- Front Desk voice minutes (from the Front Desk API, server to server) ----------

export const frontDeskApiUrl = (env: Record<string, string | undefined> = process.env) =>
  (env['FRONTDESK_API_URL'] || 'https://voice-studio-api.solomonogbole.workers.dev').replace(/\/+$/, '');

async function frontDeskInternal<T>(path: string, env: Record<string, string | undefined>): Promise<T> {
  const secret = env['FRONTDESK_SSO_SECRET'];
  if (!secret || secret.length < 32) throw new Error('Front Desk usage is not available yet.');
  const res = await fetch(`${frontDeskApiUrl(env)}${path}`, { headers: { authorization: `Bearer ${secret}`, accept: 'application/json' }, signal: AbortSignal.timeout(20_000) })
    .catch(() => { throw new Error('Could not reach Front Desk. Please try again.'); });
  if (!res.ok) throw new Error('Front Desk usage is not available right now.');
  return res.json() as Promise<T>;
}

export type FrontDeskUsage = {
  linked: boolean; month?: string; included?: number | null; used?: number; extraMinutes?: number; extraMinutePence?: number | null;
  extraPence?: number | null; level?: 'none' | 'ok' | 'warning' | 'over'; spendCapPence?: number | null; capReached?: boolean; messageOnly?: boolean;
};

/** This month's Front Desk voice minutes for a business whose plan includes Front Desk (the Socials Front Desk page). */
export async function frontDeskUsage(ctx: AuthContext, input: unknown, env: Record<string, string | undefined> = process.env): Promise<FrontDeskUsage> {
  const data = validate(z.object({ account_id: z.string().uuid() }))(input);
  const account = await accountById(ctx.db, ctx.userId, data.account_id);
  if (!hasProduct(account, 'front_desk')) return { linked: false };
  return frontDeskInternal<FrontDeskUsage>(`/internal/usage?account=${encodeURIComponent(account.id)}`, env);
}

type ReportRow = { mavera_account_id: string; plan: string | null; included_minutes: number | null; used_minutes: number; extra_minutes: number; extra_minute_pence: number | null; extra_pence: number | null };

/**
 * The month's Front Desk extra minutes per business, with its Stripe customer, for billing through Stripe
 * (GET /api/public/v1/usage?month=2026-12, the provisioning secret). Businesses without extra minutes are included
 * so the totals can be checked.
 */
export async function usageReportForBilling(db: AuthContext['db'], month: string | undefined, env: Record<string, string | undefined> = process.env) {
  if (month !== undefined && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('month must look like 2026-12');
  const report = await frontDeskInternal<{ month: string; accounts: ReportRow[] }>(`/internal/usage-report${month ? `?month=${month}` : ''}`, env);
  const ids = report.accounts.map((a) => a.mavera_account_id);
  const docs = ids.length ? await db.subAccounts.find({ id: { $in: ids } }, { projection: { _id: 0, id: 1, client_id: 1, name: 1, stripe_customer_id: 1, plan: 1 } }).toArray() : [];
  const byId = new Map(docs.map((d) => [d.id, d]));
  return {
    month: report.month,
    accounts: report.accounts.map((a) => {
      const d = byId.get(a.mavera_account_id);
      return {
        account_id: a.mavera_account_id, client_id: d?.client_id ?? null, business: d?.name ?? null, stripe_customer_id: d?.stripe_customer_id ?? null,
        plan: d?.plan ?? a.plan, included_minutes: a.included_minutes, used_minutes: a.used_minutes, extra_minutes: a.extra_minutes,
        extra_minute_pence: a.extra_minute_pence, extra_pence: a.extra_pence,
      };
    }),
  };
}

// ---------- Upgrading and managing the plan ----------

/**
 * Where "Manage plan & billing" and the Upgrade buttons go: Stripe's customer portal (STRIPE_PORTAL_URL, its no-code
 * login link, with the person's email filled in), where they upgrade, downgrade, cancel or change their card.
 * Null until it's set up: the app then stays on its own Plan & billing page (we don't send people to mavera.ai/pricing).
 */
export async function billingLinks(ctx: AuthContext, env: Record<string, string | undefined> = process.env) {
  const portal = env['STRIPE_PORTAL_URL']?.trim();
  let manage: string | null = null;
  if (portal && /^https:\/\/\S+$/i.test(portal)) {
    const url = new URL(portal);
    if (ctx.user.email) url.searchParams.set('prefilled_email', ctx.user.email);
    manage = url.toString();
  }
  return { manage_url: manage };
}

/**
 * Tells Front Desk about a plan change at once (upgrade, downgrade, cancellation), so its allowance and the Socials
 * switch are right without waiting for the next sign-in from the platform. Never fails the plan change itself.
 */
export async function syncPlanToFrontDesk(change: { account_id: string; plan: string; products: string[]; monthly_voice_minutes: number }, env: Record<string, string | undefined> = process.env) {
  const secret = env['FRONTDESK_SSO_SECRET'];
  if (!secret || secret.length < 32) return false;
  try {
    const res = await fetch(`${frontDeskApiUrl(env)}/internal/plan`, {
      method: 'POST',
      headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
      body: JSON.stringify({ account: change.account_id, plan: change.plan, products: change.products, voice_minutes: change.monthly_voice_minutes }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) console.warn('[platform] Front Desk plan sync failed', { status: res.status, accountId: change.account_id });
    return res.ok;
  } catch (error) {
    console.warn('[platform] Front Desk plan sync failed', { accountId: change.account_id, message: error instanceof Error ? error.message : error });
    return false;
  }
}

// ---------- Changing plan and managing billing (Stripe's customer portal, opened by n8n) ----------

/** Plans a customer can switch to in Stripe's portal (n8n's plan names). */
export const PORTAL_PLANS = ['socials', 'solo', 'solo_socials', 'growth_team', 'compact_starter', 'compact_professional'] as const;
const billingSessionSchema = z.object({ account_id: z.string().uuid(), plan: z.enum(PORTAL_PLANS).optional() });

/** Where to buy a plan when there's no subscription to change: STRIPE_PAYMENT_LINKS = {"growth_team":"https://buy.stripe.com/…",…}. */
export function paymentLink(plan: string | undefined, env: Record<string, string | undefined> = process.env) {
  try {
    const links = JSON.parse(env['STRIPE_PAYMENT_LINKS'] || '{}') as Record<string, unknown>;
    const url = plan ? links[plan] : undefined;
    return typeof url === 'string' && /^https:\/\/\S+$/i.test(url) ? url : null;
  } catch { return null; }
}

export type BillingSession = { url: string; mode: 'change_plan' | 'manage' | 'payment_link'; already_on_plan?: boolean };

/**
 * Opens Stripe's customer portal for the business (n8n billing/session): with a plan, straight to confirming the
 * change; without one, the normal portal (cards, invoices, cancel). No subscription yet: the plan's payment link.
 * Business admins only.
 */
export async function billingSession(ctx: AuthContext, input: unknown, env: Record<string, string | undefined> = process.env): Promise<BillingSession> {
  const data = validate(billingSessionSchema)(input);
  await accountById(ctx.db, ctx.userId, data.account_id, true);
  const doc = await ctx.db.subAccounts.findOne({ id: data.account_id });
  const buy = (): BillingSession => {
    const url = paymentLink(data.plan, env);
    if (!url) throw new Error(data.plan ? "There's no active subscription to change yet. Contact us and we'll set up this plan for you." : "There's no active subscription yet, so there's no billing to manage.");
    const link = new URL(url);
    if (ctx.user.email) link.searchParams.set('prefilled_email', ctx.user.email);
    link.searchParams.set('client_reference_id', data.account_id);
    return { url: link.toString(), mode: 'payment_link' };
  };
  // A business on an active plan never goes to a payment link (it would pay twice): always the portal, found by its
  // Stripe customer or, when that isn't linked here yet, by the business and the admin's email.
  const subscribed = !!doc?.plan && doc.subscription_status !== 'cancelled' && !doc.deleted_at;
  if (!doc?.stripe_customer_id && !subscribed) return buy();
  const secret = env['SM_API_SECRET'];
  if (!secret) throw new Error('Billing is not configured');
  const who = doc?.stripe_customer_id
    ? { stripe_customer_id: doc.stripe_customer_id }
    : { business_id: data.account_id, ...(ctx.user.email ? { email: ctx.user.email.toLowerCase() } : {}) };
  const res = await fetch('https://mavera.app.n8n.cloud/webhook/billing/session', {
    method: 'POST',
    headers: { 'x-sm-secret': secret, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...who, ...(data.plan ? { plan: data.plan } : {}), return_url: `${primaryFrontendUrl()}/billing` }),
    signal: AbortSignal.timeout(20_000),
  }).catch(() => { throw new Error('Could not open billing. Please try again.'); });
  const body = await res.json().catch(() => ({})) as { ok?: boolean; url?: string; mode?: string; already_on_plan?: boolean; code?: string };
  // Billing has no live subscription for them (e.g. cancelled), so buying is right.
  if (res.status === 409 && body.code === 'no_active_subscription') return buy();
  if (!res.ok || body.ok === false || !body.url || !/^https:\/\/\S+$/i.test(body.url)) {
    console.error('[billing] Could not open the billing portal', { status: res.status, code: body.code, accountId: data.account_id, linked: !!doc?.stripe_customer_id });
    throw new Error(doc?.stripe_customer_id ? 'Could not open billing. Please try again.' : "Your plan is active, but we couldn't open its billing. Please try again, or contact us to change your plan.");
  }
  return { url: body.url, mode: body.mode === 'change_plan' ? 'change_plan' : 'manage', ...(body.already_on_plan ? { already_on_plan: true } : {}) };
}
