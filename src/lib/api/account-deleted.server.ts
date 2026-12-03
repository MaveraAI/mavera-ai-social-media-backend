// Server-only: tells Mavera billing that a business was deleted (POST .../billing/suite/platform/account-deleted), so
// its plan subscription is cancelled in Stripe straight away and the email can buy again. Each deleted business is a
// billing_deletions row saved with the deletion itself; it's sent at once and retried until billing confirms.
import type { BillingDeletionDoc, Collections } from '@/lib/db/mongo.server';

type Env = Record<string, string | undefined>;
type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

export const accountDeletedUrl = (env: Env = process.env) =>
  env['ACCOUNT_DELETED_WEBHOOK_URL'] || 'https://backend.mavera.ai/api/billing/suite/platform/account-deleted';

/** Wait before the next try: 5 minutes, doubling, at most 6 hours. */
export const retryDelayMs = (attempts: number) => Math.min(6 * 3600_000, 5 * 60_000 * 2 ** Math.max(0, attempts - 1));

/** Sends one deleted business. Billing answers 2xx when done; anything else (502: Stripe couldn't cancel) is retried. */
export async function sendAccountDeleted(job: Pick<BillingDeletionDoc, 'id' | 'stripe_customer_id' | 'email'>, env: Env = process.env, fetcher: Fetcher = fetch) {
  const secret = env['SM_API_SECRET'];
  if (!secret) return { ok: false as const, error: 'SM_API_SECRET is not set' };
  try {
    const res = await fetcher(accountDeletedUrl(env), {
      method: 'POST',
      headers: { 'x-sm-secret': secret, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...(job.stripe_customer_id ? { stripe_customer_id: job.stripe_customer_id } : {}),
        ...(job.email ? { email: job.email } : {}),
        business_id: job.id,
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const body = await res.json().catch(() => null) as unknown;
    if (res.ok) return { ok: true as const, result: body };
    return { ok: false as const, error: `Billing answered ${res.status}` };
  } catch (error) {
    return { ok: false as const, error: error instanceof Error ? error.message : 'Request failed' };
  }
}

/**
 * Sends the deleted businesses that are due (all of them, or just `ids`). Each row is claimed first (its next try
 * moved on), so two servers never send the same one at once. Never throws.
 */
export async function processBillingDeletions(db: Collections, opts: { ids?: string[]; now?: Date; env?: Env; fetcher?: Fetcher; limit?: number } = {}) {
  const now = opts.now ?? new Date();
  let sent = 0;
  try {
    const due = await db.billingDeletions.find({ done_at: null, next_attempt_at: { $lte: now }, ...(opts.ids ? { id: { $in: opts.ids } } : {}) })
      .sort({ next_attempt_at: 1 }).limit(opts.limit ?? 20).toArray();
    for (const job of due) {
      const attempts = job.attempts + 1;
      const claimed = await db.billingDeletions.findOneAndUpdate(
        { id: job.id, done_at: null, next_attempt_at: job.next_attempt_at },
        { $set: { attempts, next_attempt_at: new Date(now.getTime() + retryDelayMs(attempts)) } },
      );
      if (!claimed) continue;
      const r = await sendAccountDeleted(job, opts.env, opts.fetcher);
      if (r.ok) {
        await db.billingDeletions.updateOne({ id: job.id }, { $set: { done_at: new Date(), last_error: null, result: r.result ?? null } });
        console.info('[account-deleted] Billing cancelled the deleted business', { businessId: job.id });
        sent++;
      } else {
        await db.billingDeletions.updateOne({ id: job.id }, { $set: { last_error: r.error } });
        console.warn('[account-deleted] Billing not told yet; will retry', { businessId: job.id, attempts, error: r.error });
      }
    }
  } catch (error) {
    console.error('[account-deleted] Could not process deleted businesses', error instanceof Error ? error.message : error);
  }
  return sent;
}
