// Accounts, usage, members and invitations. Same rules as before the frontend/backend split;
// every function authorizes through lib/mavera/tenant.server before reading or writing.
import { z } from 'zod';
import type { AuthContext } from '@/http';
import { withTransaction } from '@/lib/db/mongo.server';
import { sendMail } from '@/lib/mail.server';
import { invitationEmail } from '@/lib/email-template.server';
import { invitationState } from '@/lib/mavera/invitation-state';
import { validate } from '@/lib/mavera/sm-shared';
import { ASSISTANT_NAME_MAX, MAX_TOKEN_ADJUSTMENT, formatTokens, monthKey, remaining, type MonthlyUsage } from '@/lib/mavera/tenant-shared';
import { imagesUsed } from '@/lib/mavera/tenant.server';
import { tokenUsage } from '@/lib/mavera/tokens.server';
import { accountById, acceptInvitationFor, changeMemberAccess, isAgencyAdmin, iso, requireAgency, subAccountAccess, visibleAccounts } from '@/lib/mavera/tenant.server';
import { isAllowedOrigin } from '@/config';

const id = z.string().uuid();
async function sha256(value: string) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function listAccounts({ db, userId }: AuthContext) {
  try {
    const [accounts, agencyMemberships, roles, user] = await Promise.all([
      visibleAccounts(db, userId),
      db.agencyMemberships.countDocuments({ user_id: userId }),
      db.subAccountMemberships.find({ user_id: userId, revoked_at: null }, { projection: { _id: 0, sub_account_id: 1, role: 1 } }).toArray(),
      db.users.findOne({ _id: userId }, { projection: { tour_completed_at: 1 } }),
    ]);
    return {
      accounts, agencyAdmin: agencyMemberships > 0, roles: roles.map((r) => ({ sub_account_id: r.sub_account_id, role: r.role })),
      tourCompleted: !!user?.tour_completed_at,
    };
  } catch (error) {
    console.error('listAccounts failed', error);
    throw new Error('Could not load sub-accounts');
  }
}

/** The user finished or skipped the welcome tour; it won't start by itself again on any device. */
export async function completeTour({ db, userId }: AuthContext) {
  await db.users.updateOne({ _id: userId }, { $set: { tour_completed_at: new Date() } })
    .catch(() => { throw new Error('Could not save your tour progress'); });
  return { ok: true };
}

export async function accountUsage(ctx: AuthContext, input: unknown) {
  const data = validate(z.object({ account_id: id }))(input);
  const account = await accountById(ctx.db, ctx.userId, data.account_id);
  const month = monthKey(new Date(), account.timezone);
  const rows = await ctx.db.reservations.find({ sub_account_id: account.id, month_key: month }, { projection: { _id: 0, charged: 1, images: 1, images_charged: 1, state: 1 } }).toArray()
    .catch(() => { throw new Error('Could not load usage'); });
  const used = rows.reduce((n, r) => n + r.charged, 0);
  const images = imagesUsed(rows);
  const tokens = await tokenUsage(ctx.db, account, month).catch(() => { throw new Error('Could not load usage'); });
  // The line-by-line usage history is for the Mavera team (agency admins) only; businesses see their totals.
  const team = await isAgencyAdmin(ctx.db, ctx.userId, account.agency_id);
  return {
    month, limit: account.monthly_video_limit, used, remaining: remaining(account.monthly_video_limit, used),
    images: { limit: account.monthly_image_limit, used: images, remaining: remaining(account.monthly_image_limit, images) },
    tokens: team ? tokens : { ...tokens, history: [] },
  } satisfies MonthlyUsage;
}

/**
 * Agency admins add tokens to a business's balance this month (positive) or take them away (negative), with an
 * optional note. Saved as a line in the business's usage history; the monthly allowance itself doesn't change.
 */
export async function adjustTokens(ctx: AuthContext, input: unknown) {
  const data = validate(z.object({
    account_id: id,
    tokens: z.number().int('Use a whole number of tokens').min(-MAX_TOKEN_ADJUSTMENT).max(MAX_TOKEN_ADJUSTMENT).refine((n) => n !== 0, 'Enter how many tokens to add or remove'),
    note: z.string().trim().max(200, 'Keep the note under 200 characters').optional(),
  }))(input);
  const account = await accountById(ctx.db, ctx.userId, data.account_id);
  await requireAgency(ctx.db, ctx.userId, account.agency_id);
  const now = new Date();
  const amount = formatTokens(Math.abs(data.tokens));
  const label = `${data.tokens > 0 ? `${amount} tokens added` : `${amount} tokens removed`} by the Mavera team${data.note ? `: ${data.note}` : ''}`;
  await ctx.db.tokenCharges.insertOne({
    id: `adjust:${crypto.randomUUID()}`, sub_account_id: account.id, month_key: monthKey(now, account.timezone), kind: 'adjustment',
    tokens: -data.tokens, seconds: null, label, production_id: null, job_id: null, video_index: null, source: 'admin',
    created_by: ctx.userId, created_at: now,
  }).catch(() => { throw new Error('Could not change the tokens'); });
  return { ok: true as const, tokens: await tokenUsage(ctx.db, account, monthKey(now, account.timezone)) };
}

export async function setVideoLimit(ctx: AuthContext, input: unknown) {
  const data = validate(z.object({
    account_id: id, limit: z.number().int().min(0).max(100000).optional(), image_limit: z.number().int().min(0).max(100000).optional(),
    tokens: z.number().int('Use a whole number of tokens').min(0, 'Tokens cannot be negative').max(10_000_000).optional(),
  }))(input);
  const account = await accountById(ctx.db, ctx.userId, data.account_id);
  await requireAgency(ctx.db, ctx.userId, account.agency_id);
  const changes = {
    ...(data.limit !== undefined ? { monthly_video_limit: data.limit } : {}),
    ...(data.image_limit !== undefined ? { monthly_image_limit: data.image_limit } : {}),
    ...(data.tokens !== undefined ? { monthly_tokens: data.tokens } : {}),
  };
  if (!Object.keys(changes).length) throw new Error('Enter the monthly tokens');
  await ctx.db.subAccounts.updateOne({ id: account.id }, { $set: changes })
    .catch(() => { throw new Error('Could not save the allowance'); });
  return { ok: true };
}

/** Name the business's AI Social Media Growth Manager (business admins). An empty name goes back to the default. */
export async function setAssistantName(ctx: AuthContext, input: unknown) {
  const data = validate(z.object({ account_id: id, name: z.string().trim().max(ASSISTANT_NAME_MAX, `Keep the name to ${ASSISTANT_NAME_MAX} characters or fewer`) }))(input);
  const account = await accountById(ctx.db, ctx.userId, data.account_id, true);
  const name = data.name || null;
  await ctx.db.subAccounts.updateOne({ id: account.id }, { $set: { assistant_name: name } })
    .catch(() => { throw new Error('Could not save the name'); });
  return { ok: true, assistant_name: name };
}

const answer = (max: number) => z.string().trim().max(max).optional();
/**
 * The answers to the first questions every plan is asked (agent name, website or a short description, the biggest
 * challenge and what the AI should achieve). Saved on the business so Front Desk can set the agent up from them.
 */
export async function saveOnboarding(ctx: AuthContext, input: unknown) {
  const data = validate(z.object({
    account_id: id, agent_name: answer(ASSISTANT_NAME_MAX), website: answer(300), description: answer(1000), audience: answer(500),
    challenge: answer(500), wants: answer(500), goal: z.enum(['awareness', 'enquiries', 'leads', 'sales', 'engagement']).optional(),
  }))(input);
  const account = await accountById(ctx.db, ctx.userId, data.account_id, true);
  const { account_id: _id, ...answers } = data;
  const set: Record<string, unknown> = { 'onboarding.saved_at': new Date() };
  for (const [key, value] of Object.entries(answers)) if (value) set[`onboarding.${key}`] = value;
  await ctx.db.subAccounts.updateOne({ id: account.id }, { $set: set })
    .catch(() => { throw new Error('Could not save your answers'); });
  return { ok: true };
}

export async function accountPeople(ctx: AuthContext, input: unknown) {
  const data = validate(z.object({ account_id: id }))(input);
  const { db, userId } = ctx;
  const account = await accountById(db, userId, data.account_id, true);
  const [rows, agencyMembers, invitations] = await Promise.all([
    db.subAccountMemberships.find({ sub_account_id: account.id }).toArray(),
    db.agencyMemberships.find({ agency_id: account.agency_id, role: 'admin' }).toArray(),
    db.invitations.find({ sub_account_id: account.id }).sort({ created_at: -1 }).toArray(),
  ]).catch(() => { throw new Error('Could not load members'); });
  const users = await db.users.find({ _id: { $in: rows.map((r) => r.user_id) } }, { projection: { email: 1 } }).toArray();
  const emails = new Map(users.map((u) => [u._id, u.email]));
  // A person who deleted their login has no user record any more (older deletions weren't marked).
  const members = rows.map((r) => {
    const deleted = !!r.account_deleted_at || !emails.has(r.user_id);
    return {
      user_id: r.user_id, role: r.role, revoked_at: iso(r.revoked_at), email: emails.get(r.user_id) ?? r.former_email ?? 'Email not available',
      account_deleted: deleted, account_deleted_at: iso(r.account_deleted_at),
      protected: deleted || r.user_id === userId || agencyMembers.some((m) => m.user_id === r.user_id),
    };
  });
  return {
    members,
    invitations: invitations.map((i) => ({ id: i.id, email: i.email, role: i.role, expires_at: iso(i.expires_at)!, accepted_at: iso(i.accepted_at), revoked_at: iso(i.revoked_at) })),
  };
}

export async function changeMember(ctx: AuthContext, input: unknown) {
  const data = validate(z.object({ account_id: id, user_id: id, role: z.enum(['admin', 'member', 'remove', 'restore']) }))(input);
  await accountById(ctx.db, ctx.userId, data.account_id, true);
  if (data.user_id === ctx.userId) throw new Error('You cannot change your own access here');
  try {
    await changeMemberAccess(ctx.db, withTransaction, ctx.userId, data.account_id, data.user_id, data.role);
  } catch (error) {
    console.error('changeMember failed', error);
    throw new Error('Could not change access');
  }
  return { ok: true };
}

export async function inviteMember(ctx: AuthContext, input: unknown) {
  const data = validate(z.object({ account_id: id, email: z.string().email().max(254), role: z.enum(['admin', 'member']), origin: z.string().url() }))(input);
  // The invitation link must point at one of our own frontends.
  if (!isAllowedOrigin(new URL(data.origin).origin)) throw new Error('Invalid invitation origin');
  const account = await accountById(ctx.db, ctx.userId, data.account_id, true);
  const token = crypto.randomUUID() + crypto.randomUUID();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
  await ctx.db.invitations.insertOne({
    id: crypto.randomUUID(), sub_account_id: account.id, email: data.email.toLowerCase(), role: data.role, token_hash: await sha256(token),
    invited_by: ctx.userId, expires_at: expiresAt, accepted_at: null, revoked_at: null, created_at: now,
  }).catch(() => { throw new Error('Could not create invitation'); });
  const url = `${new URL(data.origin).origin}/invite?token=${encodeURIComponent(token)}`;
  const emailed = await sendMail({ to: data.email, ...invitationEmail(url, account.name, data.role, expiresAt) });
  return { url, emailed };
}

export async function revokeInvitation(ctx: AuthContext, input: unknown) {
  const data = validate(z.object({ account_id: id, invitation_id: id }))(input);
  await accountById(ctx.db, ctx.userId, data.account_id, true);
  await ctx.db.invitations.updateOne({ id: data.invitation_id, sub_account_id: data.account_id, accepted_at: null }, { $set: { revoked_at: new Date() } })
    .catch(() => { throw new Error('Could not revoke invitation'); });
  return { ok: true };
}

export async function acceptInvitation(ctx: AuthContext, input: unknown) {
  const data = validate(z.object({ token: z.string().min(32).max(200) }))(input);
  try {
    const accountId = await acceptInvitationFor(ctx.db, withTransaction, ctx.user, await sha256(data.token));
    return { ok: true, accountId };
  } catch (error) {
    console.error('acceptInvitation failed', error instanceof Error ? error.message : error);
    throw new Error('Invitation unavailable, expired, or for a different verified email');
  }
}

export async function inspectInvitation(ctx: AuthContext, input: unknown) {
  const data = validate(z.object({ token: z.string().min(32).max(200) }))(input);
  const { db, userId } = ctx;
  const user = await db.users.findOne({ _id: userId });
  if (!user?.emailVerified || !user.email) throw new Error('Confirm your email before checking this invitation.');
  // A token alone never exposes another recipient's invitation or brand details.
  const invitation = await db.invitations.findOne({ token_hash: await sha256(data.token), email: user.email.toLowerCase() })
    .catch(() => { throw new Error('Could not check your invitation. Please retry.'); });
  if (!invitation) return { state: 'invalid' as const, name: null, accountId: null, role: null, expiresAt: null, canOpen: false };
  const state = invitationState({ accepted_at: iso(invitation.accepted_at), revoked_at: iso(invitation.revoked_at), expires_at: iso(invitation.expires_at)! });
  const brand = await db.subAccounts.findOne({ id: invitation.sub_account_id });
  const canOpen = !!brand && await subAccountAccess(db, userId, brand);
  return { state, name: brand?.name ?? 'this brand', accountId: invitation.sub_account_id, role: invitation.role, expiresAt: iso(invitation.expires_at), canOpen };
}
