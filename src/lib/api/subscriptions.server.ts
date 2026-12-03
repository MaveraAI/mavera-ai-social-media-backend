// Server-only: plan changes from Stripe (upgrade, downgrade, renewal, failed payment, cancellation).
// Used by POST /api/public/v1/subscriptions/update, with the same secret as the provisioning API.
import { tokenAllowance } from '@/lib/mavera/tenant-shared';
import { z } from 'zod';
import type { Collections, SubAccountDoc, SubscriptionStatus } from '@/lib/db/mongo.server';
import { PLAN_IDS, planFor, type PlanId } from '@/lib/mavera/plans.server';
import { clientIdSchema } from '@/lib/mavera/sm-shared';
import { ApiError, stripeCustomerId } from './provisioning.server';

export const subscriptionUpdateSchema = z.object({
  /** How to find the business: the Stripe customer, else the account owner's email (plus client_id if they own several). */
  stripe_customer_id: stripeCustomerId.optional(),
  email: z.string({ error: 'email must be text' }).trim().toLowerCase().email('email must be a valid email address').max(254, 'email is too long').optional(),
  client_id: clientIdSchema.optional(),
  /** The business: our account ID (the client_reference_id our payment links send) or its client_id. */
  business_id: z.string({ error: 'business_id must be text' }).trim().min(2).max(100).optional(),
  /** The plan they have now; omit it to keep the current plan (e.g. a failed payment). */
  plan: z.enum(PLAN_IDS, { error: `plan must be one of: ${PLAN_IDS.join(', ')}` }).optional(),
  status: z.enum(['active', 'past_due', 'cancelled'], { error: 'status must be active, past_due or cancelled' }),
  /** When Stripe created the event (ISO 8601). An event older than the last change applied is ignored. */
  event_time: z.string({ error: 'event_time must be text' }).datetime({ offset: true, error: 'event_time must be an ISO 8601 date and time, e.g. 2026-12-01T10:00:00Z' }).optional(),
}).refine((d) => !!d.stripe_customer_id || !!d.email || !!d.business_id, { message: 'Send stripe_customer_id, business_id or email to say whose plan changed' });
export type SubscriptionUpdate = z.infer<typeof subscriptionUpdateSchema>;

export function parseSubscriptionUpdate(body: unknown): SubscriptionUpdate {
  const result = subscriptionUpdateSchema.safeParse(body);
  if (!result.success) throw new ApiError(400, 'Invalid request body', result.error.issues.map((i) => i.message));
  return result.data;
}

/** The business whose plan changed: by Stripe customer first, then by the email of an administrator who owns it. */
async function findAccount(db: Collections, input: SubscriptionUpdate): Promise<SubAccountDoc> {
  if (input.stripe_customer_id) {
    const byCustomer = await db.subAccounts.findOne({ stripe_customer_id: input.stripe_customer_id });
    if (byCustomer) return byCustomer;
    if (!input.email && !input.business_id) throw new ApiError(404, 'No account found for this Stripe customer');
  }
  // The business it was bought for (a payment from someone who signed up on our platform): links the new Stripe customer.
  if (input.business_id) {
    const byId = await db.subAccounts.findOne({ $or: [{ id: input.business_id }, { client_id: input.business_id }] });
    if (byId) return byId;
    if (!input.email) throw new ApiError(404, 'No business found for this business_id');
  }
  const user = await db.users.findOne({ email: input.email! });
  if (!user) throw new ApiError(404, 'No account found for this email');
  const owned = await db.subAccountMemberships.find({ user_id: user._id, role: 'admin', revoked_at: null }).toArray();
  const accounts: SubAccountDoc[] = [];
  for (const m of owned) { const a = await db.subAccounts.findOne({ id: m.sub_account_id }); if (a) accounts.push(a); }
  const matching = input.client_id ? accounts.filter((a) => a.client_id === input.client_id) : accounts;
  if (!matching.length) throw new ApiError(404, input.client_id ? 'This email does not manage a business with that client_id' : 'No account found for this email');
  if (matching.length > 1) throw new ApiError(409, 'This email manages more than one business. Send client_id or stripe_customer_id to choose one.');
  return matching[0]!;
}

/**
 * Applies a plan change: the plan, what it opens and its allowances. A cancelled plan keeps the login but sets
 * every allowance to 0; past_due keeps access while Stripe retries the payment.
 */
export async function updateSubscription(db: Collections, input: SubscriptionUpdate, now = new Date()) {
  const account = await findAccount(db, input);
  if (input.stripe_customer_id && account.stripe_customer_id && account.stripe_customer_id !== input.stripe_customer_id) {
    throw new ApiError(409, 'This business is linked to a different Stripe customer');
  }
  const happenedAt = input.event_time ? new Date(input.event_time) : now;
  const summary = (applied: boolean, doc: SubAccountDoc, ignored = 'Ignored: a newer change was already applied') => ({
    status: 200,
    body: {
      success: true,
      message: applied ? 'Subscription updated' : ignored,
      data: {
        account_id: doc.id, client_id: doc.client_id, applied, plan: doc.plan ?? 'socials', status: doc.subscription_status ?? 'active',
        products: doc.products ?? ['socials'], monthly_video_limit: doc.monthly_video_limit, monthly_image_limit: doc.monthly_image_limit ?? null, monthly_tokens: tokenAllowance(doc),
        monthly_voice_minutes: doc.monthly_voice_minutes ?? 0, phone_numbers: doc.phone_numbers ?? 0, monthly_outreach_people: doc.monthly_outreach_people ?? 0,
      },
    },
  });
  // A deleted business stays cancelled; a new purchase makes a new account (subaccounts/create).
  if (account.deleted_at) return summary(false, account, 'Ignored: this business was deleted');
  // Stripe can deliver events out of order; never let an older one undo a newer change.
  if (account.subscription_updated_at && happenedAt < account.subscription_updated_at) return summary(false, account);

  const planId: PlanId = input.plan ?? account.plan ?? 'socials';
  const plan = planFor(planId);
  const cancelled = input.status === 'cancelled';
  const changes: Partial<SubAccountDoc> = {
    plan: planId,
    products: plan.products,
    subscription_status: input.status as SubscriptionStatus,
    subscription_updated_at: happenedAt,
    monthly_video_limit: cancelled ? 0 : plan.monthly_video_limit,
    monthly_image_limit: cancelled ? 0 : plan.monthly_image_limit,
    monthly_tokens: cancelled ? 0 : plan.monthly_tokens,
    monthly_voice_minutes: cancelled ? 0 : plan.monthly_voice_minutes,
    phone_numbers: plan.phone_numbers,
    monthly_outreach_people: cancelled ? 0 : plan.monthly_outreach_people,
    ...(input.stripe_customer_id && !account.stripe_customer_id ? { stripe_customer_id: input.stripe_customer_id } : {}),
  };
  await db.subAccounts.updateOne({ id: account.id }, { $set: changes });
  return summary(true, { ...account, ...changes });
}
