import { describe, expect, it } from 'vitest';
import type { Collections } from '@/lib/db/mongo.server';
import { planFor } from '@/lib/mavera/plans.server';
import { ApiError } from './provisioning.server';
import { parseSubscriptionUpdate, updateSubscription } from './subscriptions.server';

type Doc = Record<string, any>;
const matches = (doc: Doc, filter: Doc): boolean => Object.entries(filter).every(([k, v]) => k === '$or' ? (v as Doc[]).some((f) => matches(doc, f)) : doc[k] === v);
function collection(rows: Doc[] = []) {
  return {
    rows,
    findOne: async (f: Doc) => rows.find((r) => matches(r, f)) ?? null,
    find: (f: Doc) => ({ toArray: async () => rows.filter((r) => matches(r, f)) }),
    updateOne: async (f: Doc, u: Doc) => { const d = rows.find((r) => matches(r, f)); if (d) Object.assign(d, u['$set']); },
  };
}
function db() {
  return {
    users: collection([{ _id: 'u1', email: 'owner@example.com' }, { _id: 'u2', email: 'agency@example.com' }]),
    subAccounts: collection([
      { id: 'a1', client_id: 'bloom', monthly_video_limit: 10, monthly_image_limit: 30, plan: 'socials', products: ['socials'], stripe_customer_id: 'cus_A1', subscription_status: 'active', subscription_updated_at: new Date('2026-12-01T10:00:00Z') },
      { id: 'a2', client_id: 'brew', monthly_video_limit: 10, monthly_image_limit: 30 },
      { id: 'a3', client_id: 'cafe', monthly_video_limit: 10, monthly_image_limit: 30 },
    ]),
    subAccountMemberships: collection([
      { sub_account_id: 'a1', user_id: 'u1', role: 'admin', revoked_at: null },
      { sub_account_id: 'a2', user_id: 'u2', role: 'admin', revoked_at: null },
      { sub_account_id: 'a3', user_id: 'u2', role: 'admin', revoked_at: null },
    ]),
  } as unknown as Collections & Record<'subAccounts', { rows: Doc[] }>;
}
const update = (d: ReturnType<typeof db>, body: Doc, now = new Date('2026-12-02T10:00:00Z')) => updateSubscription(d, parseSubscriptionUpdate(body), now);

describe('plans', () => {
  it('gives each plan its products and allowances from the subscription structure', () => {
    expect(planFor('solo')).toMatchObject({ label: 'Mavera Front Desk Solo', products: ['front_desk'], monthly_video_limit: 0, monthly_image_limit: 0, monthly_voice_minutes: 30, phone_numbers: 1, monthly_outreach_people: 0, extra_minute_pence: 25 });
    expect(planFor('socials')).toMatchObject({ products: ['socials'], monthly_video_limit: 10, monthly_image_limit: 30, monthly_voice_minutes: 0, phone_numbers: 0 });
    expect(planFor('solo_socials')).toMatchObject({ products: ['socials', 'front_desk'], monthly_video_limit: 10, monthly_image_limit: 30, monthly_voice_minutes: 30, phone_numbers: 1 });
    expect(planFor('growth_team')).toMatchObject({ products: ['socials', 'front_desk', 'chat'], monthly_video_limit: 10, monthly_image_limit: 30, monthly_voice_minutes: 300, phone_numbers: 1, monthly_outreach_people: 4000, extra_minute_pence: null });
    expect(planFor('compact')).toMatchObject({ label: 'Mavera Compact', products: ['socials', 'front_desk', 'chat'], monthly_video_limit: 20, monthly_image_limit: 60, monthly_voice_minutes: 1000, phone_numbers: 1, monthly_outreach_people: 4000 });
    // Tokens: 40 for every £1 of the plan (Socials £149 = 5,960; Compact Starter 10,000; Compact Professional 25,000).
    expect(Object.fromEntries(['socials', 'solo', 'solo_socials', 'growth_team', 'compact_starter', 'compact_professional'].map((id) => [id, planFor(id as never).monthly_tokens])))
      .toEqual({ socials: 5960, solo: 0, solo_socials: 5960, growth_team: 5960, compact_starter: 10000, compact_professional: 25000 });
  });
});

describe('plan changes from Stripe', () => {
  it('upgrades the business found by its Stripe customer to the new plan and its allowances', async () => {
    const d = db();
    const r = await update(d, { stripe_customer_id: 'cus_A1', plan: 'compact', status: 'active' });
    expect(r.body.data).toMatchObject({ account_id: 'a1', applied: true, plan: 'compact', status: 'active', products: ['socials', 'front_desk', 'chat'], monthly_voice_minutes: 1000, monthly_outreach_people: 4000 });
    expect(d.subAccounts.rows[0]).toMatchObject({ plan: 'compact', monthly_tokens: 10000, monthly_voice_minutes: 1000, phone_numbers: 1, monthly_outreach_people: 4000 });
  });

  it('links the new Stripe customer to the business it was bought for (business_id = account ID or client_id)', async () => {
    const d = db();
    const r = await update(d, { business_id: 'a2', email: 'agency@example.com', stripe_customer_id: 'cus_NEW', plan: 'growth_team', status: 'active' });
    expect(r.body.data).toMatchObject({ account_id: 'a2', plan: 'growth_team' });
    expect(d.subAccounts.rows[1]).toMatchObject({ stripe_customer_id: 'cus_NEW', plan: 'growth_team' });
    await update(d, { business_id: 'cafe', stripe_customer_id: 'cus_CAFE', plan: 'socials', status: 'active' });
    expect(d.subAccounts.rows[2]).toMatchObject({ stripe_customer_id: 'cus_CAFE' });
    // Later events find it by the Stripe customer alone.
    expect((await update(d, { stripe_customer_id: 'cus_NEW', plan: 'compact_starter', status: 'active' }, new Date('2026-12-03T10:00:00Z'))).body.data).toMatchObject({ account_id: 'a2', plan: 'compact_starter' });
    await expect(update(d, { business_id: 'nope', plan: 'socials', status: 'active' })).rejects.toThrow('No business found for this business_id');
  });

  it("accepts Compact's two options and an event time with milliseconds, as Usman's Stripe flow sends them", async () => {
    expect(planFor('compact_starter')).toMatchObject({ label: 'Mavera Compact Starter', products: ['socials', 'front_desk', 'chat'], monthly_video_limit: 20, monthly_image_limit: 60, monthly_voice_minutes: 500, monthly_outreach_people: 4000 });
    expect(planFor('compact_professional')).toMatchObject({ label: 'Mavera Compact Professional', monthly_video_limit: 50, monthly_image_limit: 150, monthly_voice_minutes: 1250, monthly_outreach_people: 10000 });
    const d = db();
    const r = await update(d, { stripe_customer_id: 'cus_A1', plan: 'compact_professional', status: 'active', event_time: '2026-12-01T16:05:00.000Z' });
    expect(r.body.data).toMatchObject({ applied: true, plan: 'compact_professional', monthly_voice_minutes: 1250 });
    expect(d.subAccounts.rows[0]).toMatchObject({ plan: 'compact_professional', monthly_video_limit: 50, monthly_image_limit: 150, monthly_voice_minutes: 1250, monthly_outreach_people: 10000 });
    await update(d, { stripe_customer_id: 'cus_A1', plan: 'compact_starter', status: 'active', event_time: '2026-12-01T18:00:00.000+01:00' });
    expect(d.subAccounts.rows[0]).toMatchObject({ plan: 'compact_starter', monthly_tokens: 10000, monthly_voice_minutes: 500, monthly_outreach_people: 4000 });
  });

  it('finds the business by its owner email and links the Stripe customer the first time', async () => {
    const d = db();
    d.subAccounts.rows[0]!['stripe_customer_id'] = null;
    await update(d, { email: 'Owner@Example.com', stripe_customer_id: 'cus_NEW', plan: 'solo_socials', status: 'active' });
    expect(d.subAccounts.rows[0]).toMatchObject({ plan: 'solo_socials', stripe_customer_id: 'cus_NEW', monthly_voice_minutes: 30 });
  });

  it('keeps the login but sets every allowance to 0 when cancelled, and gives them back when active again', async () => {
    const d = db();
    await update(d, { stripe_customer_id: 'cus_A1', status: 'cancelled' });
    expect(d.subAccounts.rows[0]).toMatchObject({ plan: 'socials', subscription_status: 'cancelled', monthly_tokens: 0, monthly_video_limit: 0, monthly_image_limit: 0 });
    await update(d, { stripe_customer_id: 'cus_A1', status: 'active' }, new Date('2026-12-03T10:00:00Z'));
    expect(d.subAccounts.rows[0]).toMatchObject({ subscription_status: 'active', monthly_tokens: 5960, monthly_video_limit: 10, monthly_image_limit: 30 });
  });

  it('never brings back or re-links a deleted business', async () => {
    const d = db();
    Object.assign(d.subAccounts.rows[1]!, { deleted_at: new Date('2026-12-01T12:00:00Z'), subscription_status: 'cancelled', stripe_customer_id: null });
    const r = await update(d, { business_id: 'a2', stripe_customer_id: 'cus_NEW', plan: 'growth_team', status: 'active' });
    expect(r.body).toMatchObject({ message: 'Ignored: this business was deleted', data: { applied: false, status: 'cancelled' } });
    expect(d.subAccounts.rows[1]).toMatchObject({ stripe_customer_id: null, subscription_status: 'cancelled' });
  });
  it('keeps access while a payment is retried', async () => {
    const d = db();
    await update(d, { stripe_customer_id: 'cus_A1', status: 'past_due' });
    expect(d.subAccounts.rows[0]).toMatchObject({ subscription_status: 'past_due', monthly_video_limit: 10 });
  });

  it('ignores an event older than the last change, so out-of-order events never undo a newer one', async () => {
    const d = db();
    const r = await update(d, { stripe_customer_id: 'cus_A1', status: 'cancelled', event_time: '2026-11-30T09:00:00Z' });
    expect(r.body.data).toMatchObject({ applied: false, status: 'active' });
    expect(d.subAccounts.rows[0]).toMatchObject({ subscription_status: 'active', monthly_video_limit: 10 });
  });

  it('asks which business when the email owns several, and refuses unknown customers or a different Stripe customer', async () => {
    const d = db();
    await expect(update(d, { email: 'agency@example.com', status: 'active' })).rejects.toMatchObject({ status: 409 });
    const r = await update(d, { email: 'agency@example.com', client_id: 'cafe', plan: 'solo', status: 'active' });
    expect(r.body.data).toMatchObject({ account_id: 'a3', plan: 'solo' });
    expect(d.subAccounts.rows[2]).toMatchObject({ monthly_video_limit: 0, monthly_image_limit: 0, monthly_voice_minutes: 30 });
    await expect(update(d, { stripe_customer_id: 'cus_NOPE', status: 'active' })).rejects.toMatchObject({ status: 404 });
    await expect(update(d, { email: 'owner@example.com', stripe_customer_id: 'cus_OTHER', status: 'active' })).rejects.toMatchObject({ status: 409 });
  });

  it('lists what is wrong with the request', () => {
    try { parseSubscriptionUpdate({ plan: 'gold', status: 'paused' }); throw new Error('should fail'); }
    catch (e) {
      expect(e).toBeInstanceOf(ApiError);
      expect((e as ApiError).errors?.join(' ')).toMatch(/plan must be one of/);
      expect((e as ApiError).errors?.join(' ')).toMatch(/status must be active, past_due or cancelled/);
    }
    expect(() => parseSubscriptionUpdate({ status: 'active' })).toThrow(ApiError);
  });
});
