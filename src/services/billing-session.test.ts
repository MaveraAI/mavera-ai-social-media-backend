import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@/http';
import { billingSession, paymentLink } from './platform';

type Doc = Record<string, any>;
const account = { id: '6f1c1b1e-1111-4222-8333-944455556666', agency_id: 'mavera', client_id: 'bloom', name: 'Bloom', timezone: 'Europe/London', monthly_video_limit: 5, created_at: new Date(), stripe_customer_id: 'cus_123' };
function ctx(over: Doc = {}) {
  const one = (rows: Doc[]) => ({ findOne: async (f: Doc) => rows.find((r) => Object.entries(f).every(([k, v]) => r[k] === v || (v === null && r[k] == null))) ?? null });
  const db = { subAccounts: one([{ ...account, ...over }]), agencyMemberships: one([]), subAccountMemberships: one([{ sub_account_id: account.id, user_id: 'me', role: 'admin', revoked_at: null }]) };
  return { db, userId: 'me', user: { id: 'me', email: 'owner@bloom.example', emailVerified: true } } as unknown as AuthContext;
}
const env = { SM_API_SECRET: 'secret', STRIPE_PAYMENT_LINKS: '{"growth_team":"https://buy.stripe.com/growth"}' };
afterEach(() => vi.unstubAllGlobals());

describe('changing plan and managing billing', () => {
  it("opens Stripe's portal to confirm the new plan, coming back to the billing page", async () => {
    const fetchMock = vi.fn(async () => Response.json({ ok: true, url: 'https://billing.stripe.com/p/session/x', mode: 'change_plan' }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(billingSession(ctx(), { account_id: account.id, plan: 'growth_team' }, env)).resolves.toEqual({ url: 'https://billing.stripe.com/p/session/x', mode: 'change_plan' });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://mavera.app.n8n.cloud/webhook/billing/session');
    expect((init.headers as Record<string, string>)['x-sm-secret']).toBe('secret');
    expect(JSON.parse(init.body as string)).toEqual({ stripe_customer_id: 'cus_123', plan: 'growth_team', return_url: expect.stringMatching(/\/billing$/) });
  });

  it('opens the normal portal without a plan', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true, url: 'https://billing.stripe.com/p/session/y', mode: 'manage' })));
    await expect(billingSession(ctx(), { account_id: account.id }, env)).resolves.toEqual({ url: 'https://billing.stripe.com/p/session/y', mode: 'manage' });
  });

  it("sends them to the plan's payment link when there's no subscription", async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: false, code: 'no_active_subscription' }, { status: 409 })));
    const r = await billingSession(ctx(), { account_id: account.id, plan: 'growth_team' }, env);
    expect(r.mode).toBe('payment_link');
    expect(r.url).toContain('https://buy.stripe.com/growth');
    expect(r.url).toContain(`client_reference_id=${account.id}`);
    const noCustomer = await billingSession(ctx({ stripe_customer_id: null }), { account_id: account.id, plan: 'growth_team' }, env);
    expect(noCustomer.mode).toBe('payment_link');
    await expect(billingSession(ctx({ stripe_customer_id: null }), { account_id: account.id, plan: 'socials' }, env)).rejects.toThrow(/Contact us/);
  });

  it('never sends a business on an active plan to a payment link, even without a linked Stripe customer', async () => {
    const fetchMock = vi.fn(async () => Response.json({ ok: true, url: 'https://billing.stripe.com/p/session/z', mode: 'change_plan' }));
    vi.stubGlobal('fetch', fetchMock);
    const r = await billingSession(ctx({ stripe_customer_id: null, plan: 'compact_starter', subscription_status: 'active' }), { account_id: account.id, plan: 'growth_team' }, env);
    expect(r).toEqual({ url: 'https://billing.stripe.com/p/session/z', mode: 'change_plan' });
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({ business_id: account.id, email: 'owner@bloom.example', plan: 'growth_team', return_url: expect.stringMatching(/\/billing$/) });
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: false }, { status: 404 })));
    await expect(billingSession(ctx({ stripe_customer_id: null, plan: 'compact_starter', subscription_status: 'active' }), { account_id: account.id, plan: 'growth_team' }, env)).rejects.toThrow(/Your plan is active/);
  });

  it('is only for the business admins', async () => {
    const c = ctx();
    (c.db as any).subAccountMemberships = { findOne: async (f: Doc) => (f['role'] === 'admin' ? null : { role: 'member' }) };
    await expect(billingSession(c, { account_id: account.id, plan: 'growth_team' }, env)).rejects.toThrow(/Administrator/);
  });

  it('reads payment links safely', () => {
    expect(paymentLink('growth_team', env)).toBe('https://buy.stripe.com/growth');
    expect(paymentLink('growth_team', { STRIPE_PAYMENT_LINKS: 'not json' })).toBeNull();
  });
});
