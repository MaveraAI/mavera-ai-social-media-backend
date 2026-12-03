import { describe, expect, it, vi } from 'vitest';
import type { Collections } from '@/lib/db/mongo.server';
import { processBillingDeletions, retryDelayMs, sendAccountDeleted } from './account-deleted.server';

type Doc = Record<string, any>;
const matches = (d: Doc, f: Doc) => Object.entries(f).every(([k, v]) => {
  if (v && typeof v === 'object' && !(v instanceof Date) && '$lte' in v) return d[k] <= v.$lte;
  if (v && typeof v === 'object' && !(v instanceof Date) && '$in' in v) return (v.$in as unknown[]).includes(d[k]);
  if (v instanceof Date) return d[k]?.getTime() === v.getTime();
  return v === null ? d[k] == null : d[k] === v;
});
function jobs(rows: Doc[]) {
  return {
    rows,
    find: (f: Doc) => { const c = { sort: () => c, limit: () => c, toArray: async () => rows.filter((r) => matches(r, f)) }; return c; },
    findOneAndUpdate: async (f: Doc, u: Doc) => { const d = rows.find((r) => matches(r, f)); if (d) Object.assign(d, u['$set']); return d ?? null; },
    updateOne: async (f: Doc, u: Doc) => { const d = rows.find((r) => matches(r, f)); if (d) Object.assign(d, u['$set']); },
  };
}
const now = new Date('2026-12-03T12:00:00Z');
const job = (over: Doc = {}) => ({ id: 'biz-1', stripe_customer_id: 'cus_1', email: 'owner@example.com', created_at: now, attempts: 0, next_attempt_at: now, done_at: null, last_error: null, ...over });
const env = { SM_API_SECRET: 'secret' };

describe('telling billing a business was deleted', () => {
  it('posts the Stripe customer, email and business ID with the shared secret', async () => {
    const fetcher = vi.fn(async () => Response.json({ cancelledSubscriptions: 1, workspace: 'reset', released: true }));
    await expect(sendAccountDeleted(job(), env, fetcher)).resolves.toEqual({ ok: true, result: { cancelledSubscriptions: 1, workspace: 'reset', released: true } });
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://backend.mavera.ai/api/billing/suite/platform/account-deleted');
    expect((init.headers as Record<string, string>)['x-sm-secret']).toBe('secret');
    expect(JSON.parse(init.body as string)).toEqual({ stripe_customer_id: 'cus_1', email: 'owner@example.com', business_id: 'biz-1' });
  });
  it('marks it done when billing confirms, and retries later on a 502', async () => {
    const d = { billingDeletions: jobs([job(), job({ id: 'biz-2' })]) } as unknown as Collections & { billingDeletions: { rows: Doc[] } };
    const fetcher = vi.fn(async (_u: string, init: RequestInit) => JSON.parse(init.body as string).business_id === 'biz-1' ? Response.json({ ok: true }) : new Response('', { status: 502 }));
    await expect(processBillingDeletions(d, { now, env, fetcher })).resolves.toBe(1);
    const [done, failed] = d.billingDeletions.rows;
    expect(done).toMatchObject({ done_at: expect.any(Date), attempts: 1, last_error: null });
    expect(failed).toMatchObject({ done_at: null, attempts: 1, last_error: 'Billing answered 502' });
    expect(failed!['next_attempt_at'].getTime()).toBe(now.getTime() + 5 * 60_000);
    // Not due yet: nothing is sent again.
    await processBillingDeletions(d, { now, env, fetcher });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('waits longer after each failure, up to 6 hours', () => {
    expect([1, 2, 3].map(retryDelayMs)).toEqual([5 * 60_000, 10 * 60_000, 20 * 60_000]);
    expect(retryDelayMs(20)).toBe(6 * 3600_000);
  });
});
