import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@/http';

const { agencyAdmin } = vi.hoisted(() => ({ agencyAdmin: { on: true } }));
vi.mock('@/lib/mavera/tenant.server', async (orig) => ({
  ...(await orig<object>()),
  requireAgency: vi.fn(async () => { if (!agencyAdmin.on) throw new Error('Agency administrator access required'); return 'mavera'; }),
}));
const { addAgencyAdmin } = await import('./agency-admins');

type Row = Record<string, unknown>;
function ctx(users: Row[] = [], memberships: Row[] = []) {
  const accounts: Row[] = [];
  const db = {
    users: { rows: users, findOne: async (q: Row) => users.find((u) => u['email'] === q['email']) ?? null, insertOne: async (d: Row) => { users.push(d); } },
    authAccounts: { rows: accounts, insertOne: async (d: Row) => { accounts.push(d); } },
    agencyMemberships: {
      rows: memberships,
      insertOne: async (d: Row) => { memberships.push(d); },
      updateOne: async (q: Row, u: { $set: Row }) => {
        const found = memberships.find((m) => m['agency_id'] === q['agency_id'] && m['user_id'] === q['user_id']);
        if (found) { const changed = found['role'] !== u.$set['role']; Object.assign(found, u.$set); return { upsertedCount: 0, modifiedCount: changed ? 1 : 0 }; }
        memberships.push({ ...u.$set }); return { upsertedCount: 1, modifiedCount: 0 };
      },
    },
  };
  return { db, userId: 'admin-1', user: {} } as unknown as AuthContext & { db: typeof db };
}
const deps = { hash: async (p: string) => `hashed:${p}`, tx: (async (fn: (s: unknown) => Promise<unknown>) => fn(undefined)) as never };

describe('adding an agency admin', () => {
  it('creates a confirmed login with the password chosen and makes it an agency admin', async () => {
    agencyAdmin.on = true;
    const c = ctx();
    const r = await addAgencyAdmin(c, { name: ' Solomon ', email: ' New.Admin@Mavera.ai ', password: 'longenough' }, deps);
    expect(r).toMatchObject({ created: true, name: 'Solomon', email: 'new.admin@mavera.ai' });
    const user = c.db.users.rows[0]!;
    expect(user).toMatchObject({ name: 'Solomon', email: 'new.admin@mavera.ai', emailVerified: true });
    expect(c.db.authAccounts.rows[0]).toMatchObject({ providerId: 'credential', userId: user['_id'], accountId: user['_id'], password: 'hashed:longenough' });
    expect(c.db.agencyMemberships.rows).toEqual([{ agency_id: 'mavera', user_id: user['_id'], role: 'admin' }]);
  });
  it('never changes the password of someone who already has a login', async () => {
    agencyAdmin.on = true;
    const c = ctx([{ _id: 'u-janelle', name: 'Janelle', email: 'janelle@mavera.ai' }]);
    const r = await addAgencyAdmin(c, { name: 'Janelle', email: 'janelle@mavera.ai', password: 'something-new' }, deps);
    expect(r).toMatchObject({ created: false, already: false });
    expect(c.db.authAccounts.rows).toHaveLength(0);
    expect(c.db.agencyMemberships.rows).toEqual([{ agency_id: 'mavera', user_id: 'u-janelle', role: 'admin' }]);
    expect(await addAgencyAdmin(c, { name: 'Janelle', email: 'janelle@mavera.ai', password: 'something-new' }, deps)).toMatchObject({ already: true });
  });
  it('needs an agency admin, a valid email and a password of 8 characters or more', async () => {
    agencyAdmin.on = true;
    await expect(addAgencyAdmin(ctx(), { name: 'A', email: 'a@b.co', password: 'short' }, deps)).rejects.toThrow(/at least 8 characters/);
    await expect(addAgencyAdmin(ctx(), { name: 'A', email: 'not-an-email', password: 'longenough' }, deps)).rejects.toThrow(/valid email/);
    await expect(addAgencyAdmin(ctx(), { name: '', email: 'a@b.co', password: 'longenough' }, deps)).rejects.toThrow(/name/);
    agencyAdmin.on = false;
    const c = ctx();
    await expect(addAgencyAdmin(c, { name: 'A', email: 'a@b.co', password: 'longenough' }, deps)).rejects.toThrow(/Agency administrator/);
    expect(c.db.users.rows).toHaveLength(0);
  });
});
