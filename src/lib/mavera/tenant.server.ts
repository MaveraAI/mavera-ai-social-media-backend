// Tenant access rules, ported from the Postgres RLS policies and SECURITY DEFINER
// functions (agency_admin, sub_account_access, reserve_sub_account_videos,
// change_sub_account_member, accept_sub_account_invitation). MongoDB has no row
// level security, so every server function must go through these checks.
import type { ClientSession } from 'mongodb';
import { defaultPlan } from '@/lib/mavera/plans.server';
import type { Collections, InvitationDoc, SubAccountDoc } from '@/lib/db/mongo.server';
import { DEFAULT_VIDEO_SECONDS, TOKENS_PER_VIDEO_SECOND, monthKey, requestTokens, tokenAllowance, type SubAccount } from './tenant-shared';
import { notEnoughTokens, tokenUsage } from './tokens.server';

type Session = ClientSession | undefined;
const noId = { projection: { _id: 0 } } as const;
const inSession = (session: Session) => (session ? { session } : {});

export function toSubAccount(doc: SubAccountDoc): SubAccount & { created_at: string } {
  return {
    id: doc.id,
    agency_id: doc.agency_id,
    client_id: doc.client_id,
    name: doc.name,
    timezone: doc.timezone,
    monthly_video_limit: doc.monthly_video_limit,
    monthly_image_limit: doc.monthly_image_limit ?? defaultPlan().monthly_image_limit,
    monthly_tokens: tokenAllowance(doc),
    assistant_name: doc.assistant_name ?? null,
    plan: doc.plan ?? 'socials',
    products: doc.products ?? ['socials'],
    subscription_status: doc.subscription_status ?? 'active',
    monthly_voice_minutes: doc.monthly_voice_minutes ?? 0,
    // Our team makes every video unless an agency admin has switched it off for this business.
    ...(doc.managed_videos === false ? { managed_videos: false } : {}),
    created_at: new Date(doc.created_at).toISOString(),
  };
}
export const iso = (value: Date | null | undefined) => (value ? new Date(value).toISOString() : null);

export async function isAgencyAdmin(c: Collections, userId: string, agencyId: string, session?: Session) {
  return !!(await c.agencyMemberships.findOne({ agency_id: agencyId, user_id: userId, role: 'admin' }, inSession(session)));
}

/** sub_account_access(): agency administrators, or an active (not revoked) member; `admin` requires the admin role. */
export async function subAccountAccess(c: Collections, userId: string, account: Pick<SubAccountDoc, 'id' | 'agency_id'>, admin = false, session?: Session) {
  if (await isAgencyAdmin(c, userId, account.agency_id, session)) return true;
  const member = await c.subAccountMemberships.findOne(
    { sub_account_id: account.id, user_id: userId, revoked_at: null, ...(admin ? { role: 'admin' as const } : {}) },
    inSession(session),
  );
  return !!member;
}

/** Every sub-account the user may see (the old sub_accounts_read policy), ordered by name. */
export async function visibleAccounts(c: Collections, userId: string) {
  const [agencies, memberships] = await Promise.all([
    c.agencyMemberships.find({ user_id: userId, role: 'admin' }).toArray(),
    c.subAccountMemberships.find({ user_id: userId, revoked_at: null }).toArray(),
  ]);
  const docs = await c.subAccounts
    .find({ $or: [{ agency_id: { $in: agencies.map((a) => a.agency_id) } }, { id: { $in: memberships.map((m) => m.sub_account_id) } }] }, noId)
    .sort({ name: 1 })
    .toArray();
  return docs.map(toSubAccount);
}

async function checkedAccount(c: Collections, userId: string, doc: SubAccountDoc | null, admin: boolean) {
  if (!doc || !(await subAccountAccess(c, userId, doc))) throw new Error('Sub-account unavailable or access denied');
  if (admin && !(await subAccountAccess(c, userId, doc, true))) throw new Error('Administrator access required');
  return toSubAccount(doc);
}
export async function accountForClient(c: Collections, userId: string, clientId: string, admin = false) {
  return checkedAccount(c, userId, await c.subAccounts.findOne({ client_id: clientId }, noId), admin);
}
export async function accountById(c: Collections, userId: string, id: string, admin = false) {
  return checkedAccount(c, userId, await c.subAccounts.findOne({ id }, noId), admin);
}
export async function requireAgency(c: Collections, userId: string, agencyId?: string) {
  const membership = await c.agencyMemberships.findOne({ user_id: userId, role: 'admin', ...(agencyId ? { agency_id: agencyId } : {}) });
  if (!membership) throw new Error('Agency administrator access required');
  return membership.agency_id;
}

/** Locks a sub-account for the rest of the transaction; concurrent writers conflict and retry. */
async function lockSubAccount(c: Collections, id: string, session: ClientSession) {
  return c.subAccounts.findOneAndUpdate({ id }, { $inc: { lock_version: 1 } }, { session, returnDocument: 'after', ...noId });
}

type Tx = <T>(fn: (session: ClientSession) => Promise<T>) => Promise<T>;

/** Images used this month: released campaigns give all their images back, finished ones keep only the images created. */
export const imagesUsed = (rows: { images?: number | undefined; images_charged?: number | undefined; state?: string | undefined }[]) =>
  rows.reduce((n, r) => n + (r.state === 'released' ? 0 : r.images_charged ?? r.images ?? 0), 0);

/**
 * reserve_sub_account_videos(): returns the reservation id, or throws when the business hasn't enough tokens left this
 * month. Images cost 106 tokens; AI videos `videoRate` (default 40) a second of `videoSeconds`. A managed video (made by our team) is
 * checked at the length asked for but only charged when it's marked ready, at its actual length.
 */
export async function reserveVideos(c: Collections, tx: Tx, userId: string, subId: string, count: number, images = 0, opts: { videoSeconds?: number | null; videoRate?: number; managed?: boolean } = {}) {
  if (!Number.isInteger(count) || count < 0 || count > 5) throw new Error('Request zero to five videos');
  if (!Number.isInteger(images) || images < 0 || images > 50) throw new Error('Request zero to fifty images');
  const seconds = opts.videoSeconds ?? DEFAULT_VIDEO_SECONDS;
  const rate = opts.videoRate ?? TOKENS_PER_VIDEO_SECOND;
  return tx(async (session) => {
    const account = await lockSubAccount(c, subId, session);
    if (!account || !(await subAccountAccess(c, userId, account, false, session))) throw new Error('Access denied');
    const month = monthKey(new Date(), account.timezone);
    const tokens = await tokenUsage(c, account, month, session);
    const needed = requestTokens(images, count, seconds, rate);
    if (needed > 0 && needed > tokens.remaining) throw new Error(notEnoughTokens(needed, tokens.remaining));
    const id = crypto.randomUUID();
    await c.reservations.insertOne(
      { id, sub_account_id: subId, user_id: userId, month_key: month, requested: count, charged: count, images, ...(count > 0 && !opts.managed ? { video_seconds: seconds, video_rate: rate } : {}), job_id: null, state: 'reserved', created_at: new Date() },
      { session },
    );
    return id;
  });
}

/** change_sub_account_member(): remove / restore keep the membership row so access can be restored later. */
export async function changeMemberAccess(c: Collections, tx: Tx, userId: string, subId: string, target: string, action: 'admin' | 'member' | 'remove' | 'restore') {
  return tx(async (session) => {
    const account = await lockSubAccount(c, subId, session);
    if (!account || !(await subAccountAccess(c, userId, account, true, session))) throw new Error('Administrator access required');
    if (target === userId) throw new Error('You cannot change your own access here');
    if (await isAgencyAdmin(c, target, account.agency_id, session)) throw new Error('Agency administrators retain agency-wide access');
    const member = await c.subAccountMemberships.findOne({ sub_account_id: subId, user_id: target }, { session });
    if (!member) throw new Error('Previously granted membership required');
    const key = { sub_account_id: subId, user_id: target };
    if (action === 'remove') {
      await c.subAccountMemberships.updateOne(key, { $set: { revoked_at: member.revoked_at ?? new Date() } }, { session });
      const user = await c.users.findOne({ _id: target }, { session });
      if (user?.email) {
        await c.invitations.updateMany(
          { sub_account_id: subId, accepted_at: null, revoked_at: null, email: user.email.toLowerCase() },
          { $set: { revoked_at: new Date() } },
          { session },
        );
      }
    } else if (action === 'restore') {
      if (member.account_deleted_at || !(await c.users.findOne({ _id: target }, { session }))) {
        throw new Error('This person deleted their account. Invite them again if they come back.');
      }
      await c.subAccountMemberships.updateOne(key, { $set: { revoked_at: null } }, { session });
    } else if (member.revoked_at === null) {
      await c.subAccountMemberships.updateOne(key, { $set: { role: action } }, { session });
    } else {
      throw new Error('Invalid access change');
    }
  });
}

/** accept_sub_account_invitation(): verified recipient only; restores a revoked membership with the invited role. */
export async function acceptInvitationFor(c: Collections, tx: Tx, user: { id: string; email: string }, tokenHash: string) {
  const record = await c.users.findOne({ _id: user.id });
  if (!record?.emailVerified) throw new Error('Verify your email first');
  const pending = await c.invitations.findOne({ token_hash: tokenHash });
  if (!pending) throw new Error('Invitation expired or unavailable');
  return tx(async (session) => {
    await lockSubAccount(c, pending.sub_account_id, session);
    const invitation: InvitationDoc | null = await c.invitations.findOne({ token_hash: tokenHash }, { session });
    if (!invitation || invitation.revoked_at || invitation.accepted_at || new Date(invitation.expires_at).getTime() <= Date.now()) {
      throw new Error('Invitation expired or unavailable');
    }
    if (invitation.email.toLowerCase() !== record.email.toLowerCase()) throw new Error('Sign in with the invited email');
    const key = { sub_account_id: invitation.sub_account_id, user_id: user.id };
    const existing = await c.subAccountMemberships.findOne(key, { session });
    if (!existing) {
      await c.subAccountMemberships.insertOne({ ...key, role: invitation.role, revoked_at: null }, { session });
    } else if (existing.revoked_at) {
      await c.subAccountMemberships.updateOne(key, { $set: { revoked_at: null, role: invitation.role } }, { session });
    }
    await c.invitations.updateOne({ id: invitation.id }, { $set: { accepted_at: new Date() } }, { session });
    return invitation.sub_account_id;
  });
}

/** Thrown when deleting an account would leave a brand or agency with nobody to run it; the message is safe to show. */
export class AccountDeletionBlocked extends Error {}

const listNames = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/**
 * Account deletion: in one transaction that locks every sub-account the user belongs to,
 * refuse when they are a brand's only admin while other people still use it (agency admins
 * don't count: the brand's own team needs an admin), or the only admin of an agency.
 * Otherwise retire all their access. Memberships are kept, revoked and marked as a deleted
 * account (with the email, so the team can see who left); unanswered invitations they sent are withdrawn.
 */
export async function leaveAllAccounts(c: Collections, tx: Tx, user: { id: string; email: string }) {
  const userId = user.id;
  return tx(async (session) => {
    const agencyRows = await c.agencyMemberships.find({ user_id: userId }, { session }).toArray();
    for (const row of agencyRows) {
      if ((await c.agencyMemberships.countDocuments({ agency_id: row.agency_id, user_id: { $ne: userId } }, { session })) === 0) {
        throw new AccountDeletionBlocked("You're the only agency administrator. Ask Mavera to add another administrator, then delete your account.");
      }
    }
    const rows = await c.subAccountMemberships.find({ user_id: userId, revoked_at: null }, { session }).toArray();
    const alone: string[] = [];
    // Businesses bought through Mavera billing that nobody else uses: deleting the login deletes the business too.
    const emptied: SubAccountDoc[] = [];
    for (const row of [...rows].sort((a, b) => a.sub_account_id.localeCompare(b.sub_account_id))) {
      const account = await lockSubAccount(c, row.sub_account_id, session);
      if (!account) continue;
      const others = await c.subAccountMemberships.find({ sub_account_id: account.id, user_id: { $ne: userId }, revoked_at: null }, { session }).toArray();
      if (others.length === 0 && !account.deleted_at && (account.plan || account.stripe_customer_id)) emptied.push(account);
      if (row.role === 'admin' && others.length > 0 && !others.some((o) => o.role === 'admin')) alone.push(account.name);
    }
    if (alone.length) {
      throw new AccountDeletionBlocked(`You're the only administrator of ${listNames(alone)}. Make someone else an administrator in Team first, then delete your account.`);
    }
    const now = new Date();
    await c.subAccountMemberships.updateMany({ user_id: userId, revoked_at: null }, { $set: { revoked_at: now } }, { session });
    await c.subAccountMemberships.updateMany({ user_id: userId }, { $set: { account_deleted_at: now, former_email: user.email } }, { session });
    await c.agencyMemberships.deleteMany({ user_id: userId }, { session });
    await c.invitations.updateMany({ invited_by: userId, accepted_at: null, revoked_at: null }, { $set: { revoked_at: now } }, { session });
    for (const account of emptied) {
      const customer = account.stripe_customer_id ?? null;
      // No more allowances, the Stripe customer is free to buy again, and billing is told (account-deleted) to cancel.
      await c.subAccounts.updateOne({ id: account.id }, { $set: {
        deleted_at: now, subscription_status: 'cancelled', subscription_updated_at: now,
        monthly_video_limit: 0, monthly_image_limit: 0, monthly_tokens: 0, monthly_voice_minutes: 0, monthly_outreach_people: 0,
        stripe_customer_id: null, former_stripe_customer_id: customer,
      } }, { session });
      await c.billingDeletions.updateOne({ id: account.id }, { $setOnInsert: {
        id: account.id, stripe_customer_id: customer, email: user.email.toLowerCase(), created_at: now,
        attempts: 0, next_attempt_at: now, done_at: null, last_error: null,
      } }, { upsert: true, session });
    }
    return { deletedBusinesses: emptied.map((a) => a.id) };
  });
}

/** Accounts come from the provisioning API; the only self sign-up allowed is for an email with a live invitation. */
export async function hasPendingInvitation(c: Collections, email: string) {
  return !!(await c.invitations.findOne({ email: email.trim().toLowerCase(), accepted_at: null, revoked_at: null, expires_at: { $gt: new Date() } }));
}
