import { describe, expect, it, vi } from 'vitest';
import { jwtVerify } from 'jose';
import type { AuthContext } from '@/http';
import type { Collections } from '@/lib/db/mongo.server';
const sm = vi.hoisted(() => ({ brands: [] as Array<Record<string, unknown>>, fail: false }));
vi.mock('@/lib/mavera/sm-api.server', () => ({
  smRequest: async (path: string) => {
    if (sm.fail) throw new Error('content service down');
    const id = new URL(path, 'https://x/').searchParams.get('client_id');
    return { brands: sm.brands.filter((b) => b['client_id'] === id) };
  },
}));
const { FRONT_DESK_AUDIENCE, PLATFORM_ISSUER, billingLinks, frontDeskLink, frontDeskUsage, syncPlanToFrontDesk, usageReportForBilling } = await import('./platform');

type Doc = Record<string, any>;
const matches = (doc: Doc, filter: Doc) => Object.entries(filter).every(([k, v]) => (v === null ? doc[k] == null : doc[k] === v));
const collection = (rows: Doc[] = []) => ({
  rows,
  findOne: async (f: Doc) => rows.find((r) => matches(r, f)) ?? null,
  countDocuments: async (f: Doc) => rows.filter((r) => matches(r, f)).length,
  find: (f: Doc) => ({ toArray: async () => rows.filter((r) => Object.entries(f).every(([k, v]) => v && typeof v === 'object' && '$in' in v ? (v as { $in: unknown[] }).$in.includes(r[k]) : r[k] === v)) }),
});
const ACC = '11111111-1111-4111-8111-111111111111';
const SOLO_ONLY = '22222222-2222-4222-8222-222222222222';
function ctx() {
  const db = {
    users: collection([{ _id: 'me', email: 'sara@example.com', name: 'Sara Khan' }]),
    agencyMemberships: collection(),
    subAccounts: collection([
      { id: ACC, agency_id: 'agency', client_id: 'bloom', name: 'Bloom Cafe', timezone: 'Europe/London', monthly_video_limit: 10, created_at: new Date(), plan: 'solo_socials', products: ['socials', 'front_desk'], monthly_voice_minutes: 30, stripe_customer_id: 'cus_B1', onboarding: { agent_name: 'Maya', website: 'https://bloom.example', challenge: 'Missed calls', saved_at: new Date() } },
      { id: SOLO_ONLY, agency_id: 'agency', client_id: 'socials-only', name: 'Only Socials', timezone: 'Europe/London', monthly_video_limit: 10, created_at: new Date() },
    ]),
    subAccountMemberships: collection([
      { sub_account_id: ACC, user_id: 'me', role: 'admin', revoked_at: null },
      { sub_account_id: SOLO_ONLY, user_id: 'me', role: 'member', revoked_at: null },
    ]),
  } as unknown as Collections;
  return { db, userId: 'me', user: { id: 'me', email: 'sara@example.com', emailVerified: true } } as AuthContext;
}
const secret = 's'.repeat(40);
const env = { FRONTDESK_SSO_SECRET: secret, FRONTDESK_URL: 'https://frontdesk.mavera.ai/' };

describe('switching to Front Desk', () => {
  it('signs a 2-minute token for this person and business, carried in the link fragment', async () => {
    const r = await frontDeskLink(ctx(), { account_id: ACC }, env);
    expect(r.signed_in).toBe(true);
    expect(r.url.startsWith('https://frontdesk.mavera.ai/sso#token=')).toBe(true);
    const token = r.url.split('#token=')[1]!;
    const { payload } = await jwtVerify(token, new TextEncoder().encode(secret), { issuer: PLATFORM_ISSUER, audience: FRONT_DESK_AUDIENCE });
    expect(payload).toMatchObject({ sub: 'me', email: 'sara@example.com', name: 'Sara Khan', account_id: ACC, client_id: 'bloom', business_name: 'Bloom Cafe', plan: 'solo_socials', products: ['socials', 'front_desk'], voice_minutes: 30, role: 'admin', profile: { agent_name: 'Maya', website: 'https://bloom.example', challenge: 'Missed calls' } });
    expect(payload.exp! - payload.iat!).toBe(120);
    expect(typeof payload.jti).toBe('string');
  });

  it("carries the business's own GHL sub-account (from sm/brands), and still signs in without it", async () => {
    const claims = async () => {
      const r = await frontDeskLink(ctx(), { account_id: ACC }, env);
      return (await jwtVerify(r.url.split('#token=')[1]!, new TextEncoder().encode(secret), { issuer: PLATFORM_ISSUER, audience: FRONT_DESK_AUDIENCE })).payload;
    };
    sm.brands = [{ client_id: 'bloom', ghl_location_id: 'Loc_Bloom123' }, { client_id: 'other', ghl_location_id: 'Loc_Other456' }];
    expect((await claims())['ghl_location_id']).toBe('Loc_Bloom123');
    sm.brands = [{ client_id: 'bloom', ghl_location_id: 'not a valid id!' }];
    expect(await claims()).not.toHaveProperty('ghl_location_id');
    sm.fail = true;
    expect(await claims()).not.toHaveProperty('ghl_location_id');
    sm.fail = false; sm.brands = [];
  });

  it('sends people to the Front Desk sign-in page until the shared secret is set up', async () => {
    expect(await frontDeskLink(ctx(), { account_id: ACC }, {})).toEqual({ url: 'https://frontdesk.mavera.ai/login?sso=off', signed_in: false });
  });

  it('refuses businesses whose plan has no Front Desk, and businesses the person cannot see', async () => {
    await expect(frontDeskLink(ctx(), { account_id: SOLO_ONLY }, env)).rejects.toThrow('does not include Front Desk');
    await expect(frontDeskLink(ctx(), { account_id: '33333333-3333-4333-8333-333333333333' }, env)).rejects.toThrow();
  });

  it('opens the guided setup when asked', async () => {
    const r = await frontDeskLink(ctx(), { account_id: ACC, next: '/setup' }, env);
    expect(r.url.startsWith('https://frontdesk.mavera.ai/sso?next=%2Fsetup#token=')).toBe(true);
    await expect(frontDeskLink(ctx(), { account_id: ACC, next: 'https://evil.example' }, env)).rejects.toThrow();
  });
});

describe('Front Desk voice minutes', () => {
  it("reads this month's usage from the Front Desk API with the shared secret, only for plans with Front Desk", async () => {
    const calls: Array<{ url: string; auth: string | null }> = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url, auth: new Headers(init?.headers).get('authorization') });
      return new Response(JSON.stringify({ linked: true, included: 30, used: 25, level: 'warning' }));
    }) as typeof fetch;
    try {
      const u = await frontDeskUsage(ctx(), { account_id: ACC }, env);
      expect(u).toMatchObject({ linked: true, included: 30, used: 25, level: 'warning' });
      expect(calls[0]).toEqual({ url: `https://voice-studio-api.solomonogbole.workers.dev/internal/usage?account=${ACC}`, auth: `Bearer ${secret}` });
      expect(await frontDeskUsage(ctx(), { account_id: SOLO_ONLY }, env)).toEqual({ linked: false });
      expect(calls).toHaveLength(1);
    } finally { globalThis.fetch = realFetch; }
  });

  it('adds the Stripe customer to the monthly extra-minutes report', async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({ month: '2026-12', accounts: [
      { mavera_account_id: ACC, plan: 'solo_socials', included_minutes: 30, used_minutes: 50, extra_minutes: 20, extra_minute_pence: 25, extra_pence: 500 },
    ] }))) as typeof fetch;
    try {
      const r = await usageReportForBilling(ctx().db, '2026-12', env);
      expect(r.accounts[0]).toMatchObject({ account_id: ACC, client_id: 'bloom', business: 'Bloom Cafe', stripe_customer_id: 'cus_B1', extra_minutes: 20, extra_pence: 500 });
      await expect(usageReportForBilling(ctx().db, 'December', env)).rejects.toThrow('month must look like');
    } finally { globalThis.fetch = realFetch; }
  });
});

describe('upgrading the plan', () => {
  it("opens Stripe's customer portal with the person's email filled in, and never the pricing page", async () => {
    expect(await billingLinks(ctx(), { STRIPE_PORTAL_URL: 'https://billing.stripe.com/p/login/test_123' })).toEqual({
      manage_url: 'https://billing.stripe.com/p/login/test_123?prefilled_email=sara%40example.com',
    });
    expect(await billingLinks(ctx(), {})).toEqual({ manage_url: null });
  });

  it('tells Front Desk about a plan change at once, and never fails the change when Front Desk is down', async () => {
    const realFetch = globalThis.fetch;
    const sent: Array<{ url: string; body: unknown; auth: string | null }> = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      sent.push({ url, body: JSON.parse(String(init?.body)), auth: new Headers(init?.headers).get('authorization') });
      return new Response('{}');
    }) as typeof fetch;
    try {
      expect(await syncPlanToFrontDesk({ account_id: ACC, plan: 'growth_team', products: ['socials', 'front_desk', 'chat'], monthly_voice_minutes: 300 }, env)).toBe(true);
      expect(sent[0]).toEqual({ url: 'https://voice-studio-api.solomonogbole.workers.dev/internal/plan', auth: `Bearer ${secret}`, body: { account: ACC, plan: 'growth_team', products: ['socials', 'front_desk', 'chat'], voice_minutes: 300 } });
      globalThis.fetch = (async () => { throw new Error('down'); }) as typeof fetch;
      expect(await syncPlanToFrontDesk({ account_id: ACC, plan: 'solo', products: ['front_desk'], monthly_voice_minutes: 30 }, env)).toBe(false);
    } finally { globalThis.fetch = realFetch; }
  });
});
