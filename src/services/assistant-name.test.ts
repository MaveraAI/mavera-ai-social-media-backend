import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@/http';
import { toSubAccount } from '@/lib/mavera/tenant.server';

// Access checks are tested in tenant.server; here: who may name the assistant, and what is stored.
const accountById = vi.hoisted(() => vi.fn());
vi.mock('@/lib/mavera/tenant.server', async (orig) => ({ ...(await orig<object>()), accountById }));
const { setAssistantName } = await import('./tenant');

function ctx() {
  const updates: unknown[] = [];
  const db = { subAccounts: { updateOne: async (...a: unknown[]) => { updates.push(a); } } };
  return { c: { db, userId: 'me', user: {} } as unknown as AuthContext, updates };
}
const account = { id: '11111111-1111-4111-8111-111111111111', agency_id: 'agency', client_id: 'acme', name: 'Acme', timezone: 'Europe/London', monthly_video_limit: 10, monthly_image_limit: 30 };

describe("the AI Social Media Growth Manager's name", () => {
  it('saves it on the business for its admins, and an empty name goes back to the default', async () => {
    accountById.mockResolvedValue(account);
    const { c, updates } = ctx();
    await expect(setAssistantName(c, { account_id: '11111111-1111-4111-8111-111111111111', name: '  Maya ' })).resolves.toEqual({ ok: true, assistant_name: 'Maya' });
    expect(updates[0]).toEqual([{ id: '11111111-1111-4111-8111-111111111111' }, { $set: { assistant_name: 'Maya' } }]);
    expect(accountById).toHaveBeenLastCalledWith(c.db, 'me', '11111111-1111-4111-8111-111111111111', true);
    await expect(setAssistantName(c, { account_id: '11111111-1111-4111-8111-111111111111', name: '' })).resolves.toEqual({ ok: true, assistant_name: null });
  });

  it('refuses people who are not admins of the business, and very long names', async () => {
    accountById.mockRejectedValueOnce(new Error('Administrator access required'));
    await expect(setAssistantName(ctx().c, { account_id: '11111111-1111-4111-8111-111111111111', name: 'Maya' })).rejects.toThrow('Administrator access required');
    accountById.mockResolvedValue(account);
    await expect(setAssistantName(ctx().c, { account_id: '11111111-1111-4111-8111-111111111111', name: 'x'.repeat(41) })).rejects.toThrow(/40 characters/);
  });

  it('comes back with the business in the account list', () => {
    const doc = { ...account, created_at: new Date('2026-12-01'), assistant_name: 'Nova' };
    expect(toSubAccount(doc)).toMatchObject({ assistant_name: 'Nova' });
    const { assistant_name: _unset, ...older } = doc;
    expect(toSubAccount(older)).toMatchObject({ assistant_name: null });
  });
});
