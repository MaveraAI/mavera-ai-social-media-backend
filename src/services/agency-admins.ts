// Agency admins add another agency admin: they choose the person's name, email and password, then share them. The
// login works at once (email already confirmed). Someone who already has a login keeps their password and is only
// given agency admin access.
import { z } from 'zod';
import { hashPassword } from 'better-auth/crypto';
import type { AuthContext } from '@/http';
import { withTransaction } from '@/lib/db/mongo.server';
import { validate } from '@/lib/mavera/sm-shared';
import { requireAgency } from '@/lib/mavera/tenant.server';
import { AGENCY_ADMIN_PASSWORD_MIN } from '@/lib/mavera/tenant-shared';

const addSchema = z.object({
  name: z.string({ error: 'Enter their name' }).trim().min(1, 'Enter their name').max(100, 'Keep the name under 100 characters'),
  email: z.string({ error: 'Enter their email address' }).trim().toLowerCase().email('Enter a valid email address').max(254, 'Enter a shorter email address'),
  password: z.string({ error: 'Enter a password' })
    .min(AGENCY_ADMIN_PASSWORD_MIN, `The password must be at least ${AGENCY_ADMIN_PASSWORD_MIN} characters`)
    .max(128, 'The password must be 128 characters or fewer'),
});

type Deps = { hash: (password: string) => Promise<string>; tx: typeof withTransaction };
const defaults: Deps = { hash: hashPassword, tx: withTransaction };

/** Creates (or, for an existing login, promotes) an agency admin of the signed-in admin's agency. */
export async function addAgencyAdmin(ctx: AuthContext, input: unknown, deps: Deps = defaults) {
  const data = validate(addSchema)(input);
  const agencyId = await requireAgency(ctx.db, ctx.userId);
  const membership = (userId: string) => ({ agency_id: agencyId, user_id: userId, role: 'admin' as const });
  const existing = await ctx.db.users.findOne({ email: data.email });
  if (existing) {
    const r = await ctx.db.agencyMemberships.updateOne({ agency_id: agencyId, user_id: existing._id }, { $set: membership(existing._id) }, { upsert: true });
    return { ok: true as const, created: false, already: r.upsertedCount === 0 && r.modifiedCount === 0, name: existing.name, email: existing.email };
  }
  const password = await deps.hash(data.password);
  const userId = crypto.randomUUID();
  const now = new Date();
  await deps.tx(async (session) => {
    await ctx.db.users.insertOne({ _id: userId, name: data.name, email: data.email, emailVerified: true, image: null, createdAt: now, updatedAt: now }, { session });
    await ctx.db.authAccounts.insertOne({ _id: crypto.randomUUID(), accountId: userId, providerId: 'credential', userId, password, createdAt: now, updatedAt: now }, { session });
    await ctx.db.agencyMemberships.insertOne(membership(userId), { session });
  }).catch((error: unknown) => {
    if ((error as { code?: number })?.code === 11000) throw new Error('That email address already has a login. Try again to make them an agency admin.');
    throw error;
  });
  console.info('[agency] Agency admin added', { by: ctx.userId, userId });
  return { ok: true as const, created: true, already: false, name: data.name, email: data.email };
}
