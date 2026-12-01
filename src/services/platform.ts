// Moving between the parts of the Mavera platform with one login.
// Front Desk (frontdesk.mavera.ai) is a separate app; a short-lived signed token takes the signed-in person there
// without a second password. Front Desk's API checks the token with the shared FRONTDESK_SSO_SECRET.
import { SignJWT } from 'jose';
import { z } from 'zod';
import type { AuthContext } from '@/http';
import { validate } from '@/lib/mavera/sm-shared';
import { hasProduct } from '@/lib/mavera/tenant-shared';
import { accountById, isAgencyAdmin } from '@/lib/mavera/tenant.server';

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
export async function frontDeskLink(ctx: AuthContext, input: unknown, env: Record<string, string | undefined> = process.env) {
  // next: the Front Desk page to open, e.g. /setup for the guided setup after onboarding.
  const data = validate(z.object({ account_id: z.string().uuid(), next: z.enum(['/', '/setup']).optional() }))(input);
  const account = await accountById(ctx.db, ctx.userId, data.account_id);
  if (!hasProduct(account, 'front_desk')) throw new Error('Your plan does not include Front Desk. Upgrade on mavera.ai/pricing to add it.');
  const base = frontDeskUrl(env);
  const secret = env['FRONTDESK_SSO_SECRET'];
  // ?sso=off tells Front Desk's sign-in page not to send the person straight back here (no loop).
  if (!secret || secret.length < 32) return { url: `${base}/login?sso=off`, signed_in: false };
  const next = data.next && data.next !== '/' ? `?next=${encodeURIComponent(data.next)}` : '';

  const [user, membership, agencyAdmin, doc] = await Promise.all([
    ctx.db.users.findOne({ _id: ctx.userId }, { projection: { name: 1, email: 1 } }),
    ctx.db.subAccountMemberships.findOne({ sub_account_id: account.id, user_id: ctx.userId, revoked_at: null }),
    isAgencyAdmin(ctx.db, ctx.userId, account.agency_id),
    ctx.db.subAccounts.findOne({ id: account.id }, { projection: { onboarding: 1 } }),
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
    role: agencyAdmin || membership?.role === 'admin' ? 'admin' : 'member',
    profile,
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
