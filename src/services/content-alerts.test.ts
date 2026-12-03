import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Collections } from '@/lib/db/mongo.server';

const { sendMail } = vi.hoisted(() => ({ sendMail: vi.fn(async (_mail: { to: string; subject: string; html: string }) => true) }));
vi.mock('@/lib/mail.server', () => ({ sendMail }));
vi.stubEnv('FRONTEND_URL', 'https://social.mavera.ai');
const { contentAlertEmail, contentUse, maybeSendContentAlert } = await import('./content-alerts');

type Doc = Record<string, any>;
const matches = (doc: Doc, f: Doc) => Object.entries(f).every(([k, v]) => v && typeof v === 'object' && '$in' in v ? (v.$in as unknown[]).includes(doc[k]) : v === null ? doc[k] == null : doc[k] === v);
const collection = (rows: Doc[]) => ({
  rows,
  findOne: async (f: Doc) => rows.find((r) => matches(r, f)) ?? null,
  find: (f: Doc) => ({ toArray: async () => rows.filter((r) => matches(r, f)) }),
  updateOne: async (f: Doc, u: Doc) => { const d = rows.find((r) => matches(r, f)); if (d) Object.assign(d, u['$set']); },
});
const now = new Date('2026-12-10T12:00:00Z');
function db(videos: number, images: number, plan = 'socials') {
  return {
    subAccounts: collection([{ id: 'a1', name: 'Bloom Cafe', timezone: 'Europe/London', monthly_video_limit: 10, monthly_image_limit: 30, plan }]),
    reservations: collection([{ sub_account_id: 'a1', month_key: '2026-12', charged: videos, images, images_charged: images, video_seconds: 8, state: 'done' }]),
    subAccountMemberships: collection([{ sub_account_id: 'a1', user_id: 'u1', role: 'admin', revoked_at: null }, { sub_account_id: 'a1', user_id: 'u2', role: 'member', revoked_at: null }]),
    users: collection([{ _id: 'u1', email: 'owner@bloom.example' }, { _id: 'u2', email: 'member@bloom.example' }]),
    tokenCharges: collection([]),
  } as unknown as Collections & { subAccounts: { rows: Doc[] }; reservations: { rows: Doc[] } };
}

describe('content allowance emails', () => {
  beforeEach(() => sendMail.mockClear());

  // Socials: 5,960 tokens. Images are 106 tokens; these AI videos are 8 seconds (320 tokens).
  it('works out the highest threshold of tokens reached', async () => {
    const d = db(5, 30);
    expect(await contentUse(d, d.subAccounts.rows[0] as never, now)).toMatchObject({ tokens: { used: 4780, limit: 5960 }, level: 80 });
    const full = db(10, 30);
    expect((await contentUse(full, full.subAccounts.rows[0] as never, now)).level).toBe(100);
    const low = db(2, 5);
    expect((await contentUse(low, low.subAccounts.rows[0] as never, now)).level).toBe(0);
  });

  it('emails the admins once at 80% and once at 100%, pointing to an upgrade', async () => {
    const d = db(5, 30);
    await maybeSendContentAlert(d, 'a1', now);
    await maybeSendContentAlert(d, 'a1', now);
    expect(sendMail).toHaveBeenCalledTimes(1);
    const first = sendMail.mock.calls[0]![0];
    expect(first.to).toBe('owner@bloom.example');
    expect(first.subject).toBe("Bloom Cafe has used 80% of this month's tokens");
    expect(first.html).toContain('4,780 of 5,960 tokens');
    expect(first.html).toContain('an AI image is 106 tokens');
    expect(first.html).toContain('Upgrade to Mavera Compact');
    expect(first.html).toContain('23,960 tokens a month for AI videos and images');
    expect(first.html).toContain('href="https://social.mavera.ai/billing"');
    d.reservations.rows[0]!['charged'] = 10;
    await maybeSendContentAlert(d, 'a1', now);
    expect(sendMail).toHaveBeenCalledTimes(2);
    expect(sendMail.mock.calls[1]![0].subject).toBe("Bloom Cafe has used this month's tokens");
    await maybeSendContentAlert(d, 'a1', now);
    expect(sendMail).toHaveBeenCalledTimes(2);
  });

  it('offers a conversation, not an upgrade, on Compact (the biggest plan)', () => {
    const m = contentAlertEmail('Bloom Cafe', { month: '2026-12', tokens: { used: 23960, limit: 23960 }, level: 100 }, 'compact', 'https://x/billing');
    expect(m.html).toContain('Talk to us');
    expect(m.html).not.toContain('Upgrade to Mavera Compact');
  });
});
