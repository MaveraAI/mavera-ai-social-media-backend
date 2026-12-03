import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@/http';

const account = { id: 'acc-1', agency_id: 'mavera', timezone: 'Europe/London', plan: 'compact_starter' };
const { agencyAdmin } = vi.hoisted(() => ({ agencyAdmin: { on: true } }));
vi.mock('@/lib/mavera/tenant.server', async (orig) => ({
  ...(await orig<object>()),
  accountById: vi.fn(async () => account),
  requireAgency: vi.fn(async () => { if (!agencyAdmin.on) throw new Error('Agency administrator access required'); return 'mavera'; }),
  isAgencyAdmin: vi.fn(async () => agencyAdmin.on),
}));
const { accountUsage, adjustTokens } = await import('./tenant');

function ctx() {
  const rows: Record<string, unknown>[] = [];
  const db = {
    tokenCharges: { rows, insertOne: async (d: Record<string, unknown>) => { rows.push(d); }, find: () => ({ toArray: async () => rows }) },
    reservations: { find: () => ({ toArray: async () => [] }) },
  };
  return { db, userId: 'admin', user: {} } as unknown as AuthContext & { db: typeof db };
}

describe('agency admins change a business’s tokens', () => {
  it('adds tokens to this month and records it in the history', async () => {
    agencyAdmin.on = true;
    const c = ctx();
    const r = await adjustTokens(c, { account_id: '0b6f1f8e-2b3c-4d5e-8f90-1a2b3c4d5e6f', tokens: 2000, note: 'Goodwill' });
    expect(c.db.tokenCharges.rows[0]).toMatchObject({ kind: 'adjustment', tokens: -2000, label: '2,000 tokens added by the Mavera team: Goodwill', created_by: 'admin' });
    expect(r.tokens).toMatchObject({ allowance: 10000, added: 2000, limit: 10000, used: 0, remaining: 12000, bonus: 2000 });
    const r2 = await adjustTokens(c, { account_id: '0b6f1f8e-2b3c-4d5e-8f90-1a2b3c4d5e6f', tokens: -500 });
    expect(r2.tokens).toMatchObject({ added: 1500, limit: 10000 });
    expect(c.db.tokenCharges.rows[1]).toMatchObject({ label: '500 tokens removed by the Mavera team' });
  });
  it('needs an agency admin and a whole, non-zero number', async () => {
    agencyAdmin.on = true;
    await expect(adjustTokens(ctx(), { account_id: '0b6f1f8e-2b3c-4d5e-8f90-1a2b3c4d5e6f', tokens: 0 })).rejects.toThrow(/add or remove/);
    await expect(adjustTokens(ctx(), { account_id: '0b6f1f8e-2b3c-4d5e-8f90-1a2b3c4d5e6f', tokens: 1.5 })).rejects.toThrow(/whole number/);
    agencyAdmin.on = false;
    await expect(adjustTokens(ctx(), { account_id: '0b6f1f8e-2b3c-4d5e-8f90-1a2b3c4d5e6f', tokens: 100 })).rejects.toThrow(/Agency administrator/);
  });
});

describe('the usage history', () => {
  it('goes to agency admins only; the business sees its totals', async () => {
    const c = ctx();
    agencyAdmin.on = true;
    await adjustTokens(c, { account_id: '0b6f1f8e-2b3c-4d5e-8f90-1a2b3c4d5e6f', tokens: 100 });
    (c.db as any).reservations = { find: () => ({ toArray: async () => [{ charged: 0, images: 2, state: 'charged', created_at: new Date() }] }) };
    const team = await accountUsage(c, { account_id: '0b6f1f8e-2b3c-4d5e-8f90-1a2b3c4d5e6f' });
    expect(team.tokens.history.length).toBeGreaterThan(0);
    agencyAdmin.on = false;
    const client = await accountUsage(c, { account_id: '0b6f1f8e-2b3c-4d5e-8f90-1a2b3c4d5e6f' });
    expect(client.tokens).toMatchObject({ history: [], used: team.tokens.used, limit: team.tokens.limit });
    agencyAdmin.on = true;
  });
});
