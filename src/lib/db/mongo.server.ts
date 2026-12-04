// Server-only MongoDB access. Import from other *.server.ts modules, or load
// inside server handlers with `await import('@/lib/db/mongo.server')`.
import type { PlanId, Product } from '@/lib/mavera/plans.server';
import type { ProductionRequest, StageId } from '@/lib/mavera/production-shared';
import { MongoClient, type ClientSession, type Collection, type Db } from 'mongodb';

export type AgencyDoc = { id: string; name: string; created_at: Date };
export type AgencyMembershipDoc = { agency_id: string; user_id: string; role: 'admin' };
export type SubAccountDoc = {
  id: string;
  agency_id: string;
  client_id: string;
  name: string;
  timezone: string;
  monthly_video_limit: number;
  /** Missing on older accounts: the default plan's image allowance applies. */
  monthly_image_limit?: number;
  /** Tokens a month for AI images and videos; missing = the plan's tokens (tokenAllowance). */
  monthly_tokens?: number;
  /** The business's name for its AI Social Media Growth Manager (null or missing = default name). */
  assistant_name?: string | null;
  created_at: Date;
  /** Bumped inside transactions so concurrent writers on one sub-account conflict and retry, like SELECT ... FOR UPDATE. */
  lock_version?: number;
  /** Idempotency-Key of the provisioning request that created it (e.g. mavera-tenant-<id>), used by /mavera/welcome. */
  idempotency_key?: string | null;
  /** The plan bought on mavera.ai/pricing (missing on accounts made before plans: they have Socials). */
  plan?: PlanId;
  /** What the plan opens: socials, front_desk, chat. */
  products?: Product[];
  monthly_voice_minutes?: number;
  phone_numbers?: number;
  monthly_outreach_people?: number;
  /** Stripe customer the purchase came from; one business per customer. */
  stripe_customer_id?: string | null;
  /** From Stripe: active, past_due (still open while payment is retried) or cancelled (allowances set to 0). */
  subscription_status?: SubscriptionStatus;
  /** When the last subscription change happened (Stripe's event time when given), so older events are ignored. */
  subscription_updated_at?: Date;
  /** Content allowance emails sent this month (80 and 100). */
  content_alerts?: { month: string; levels: number[] };
  /** Answers to the first questions every plan is asked (onboarding), shared with Front Desk to set up the agent. */
  onboarding?: OnboardingAnswers;
  /** Videos are made by our production team instead of the content service. On unless an agency admin sets false. */
  managed_videos?: boolean;
  /**
   * Set when the business's last person deleted their login: the plan is cancelled with Mavera billing, the Stripe
   * customer link is dropped (kept in former_stripe_customer_id) and its business ID is no longer held for a new sign-up.
   */
  deleted_at?: Date | null;
  former_stripe_customer_id?: string | null;
};
export type OnboardingAnswers = {
  agent_name?: string; website?: string; description?: string; audience?: string;
  challenge?: string; wants?: string; goal?: string; saved_at?: Date;
};
export type SubscriptionStatus = 'active' | 'past_due' | 'cancelled';
export type SubAccountMembershipDoc = {
  sub_account_id: string; user_id: string; role: 'admin' | 'member'; revoked_at: Date | null;
  /** Set when the person deleted their own login; the email is kept so the team can still see who it was. */
  account_deleted_at?: Date | null; former_email?: string | null;
};
export type InvitationDoc = {
  id: string;
  sub_account_id: string;
  email: string;
  role: 'admin' | 'member';
  token_hash: string;
  invited_by: string;
  expires_at: Date;
  accepted_at: Date | null;
  revoked_at: Date | null;
  created_at: Date;
};
/** name: a campaign made from the customer's own upload has no brief, so the name they gave it is kept here ('' once looked up and none found). */
export type SubAccountJobDoc = { job_id: string; sub_account_id: string; created_at: Date; name?: string };
export type ReservationState = 'reserved' | 'accepted' | 'done' | 'released' | 'uncertain';
export type VideoReservationDoc = {
  id: string;
  sub_account_id: string;
  user_id: string;
  month_key: string;
  requested: number;
  charged: number;
  /** Images this campaign asked for (counted against the monthly image allowance unless released). */
  images?: number;
  /** Set when the campaign finishes: images actually created. Failed images are given back. */
  images_charged?: number;
  /** AI videos' length: each charged video costs `video_rate` tokens a second. Missing for managed videos (charged when marked ready) and older rows. */
  video_seconds?: number;
  /** Video tokens a second (20, 40 or 60, by the agents chosen); 40 when missing. */
  video_rate?: number;
  job_id: string | null;
  state: ReservationState;
  /** "revise" when the video was used by editing or regenerating a post (post_id says which). */
  kind?: 'campaign' | 'revise';
  post_id?: string | null;
  created_at: Date;
};
/** A video our production team is making for a business with managed videos (one per campaign). */
export type ProductionDoc = {
  id: string; job_id: string; sub_account_id: string; client_id: string; business: string;
  brief: string; direction: Record<string, string> | null; videos: number; platforms: string[];
  requested_by: string | null; status: 'in_production' | 'ready';
  stages: { id: StageId; progress: number; started_at: Date | null; done_at: Date | null }[];
  video_urls: string[]; created_at: Date; due_at: Date; ready_at: Date | null; updated_at: Date;
  /** Everything the customer asked for (missing on the first requests). */
  request?: ProductionRequest | null;
  /** The customer's ready email: when, to whom, and who it couldn't reach. */
  notification?: { sent_at: Date; to: string[]; failed: string[]; subject: string } | null;
  /** How far the team's upload of the finished video(s) has got (shown live to the customer). */
  upload?: { percent: number; updated_at: Date } | null;
  /** Each finished video's length in seconds as the team's browser read it (null when it couldn't). */
  video_durations?: (number | null)[];
  /** Tokens taken for each video when it was marked ready. */
  token_charges?: { index: number; seconds: number; tokens: number }[] | null;
};
/** Tokens taken outside a request: one row per managed video when it's marked ready (id video:<production>:<index>). */
export type TokenChargeDoc = {
  id: string; sub_account_id: string; month_key: string;
  /** video: a managed video delivered. adjustment: an agency admin added tokens (negative `tokens`) or took them away. */
  kind: 'video' | 'adjustment'; tokens: number; seconds: number | null;
  label: string; production_id: string | null; job_id: string | null; video_index: number | null;
  /** Where a video's length came from: the file itself, the team's browser, or the length asked for. */
  source: 'file' | 'browser' | 'request' | 'default' | 'admin';
  /** Who made an adjustment. */
  created_by?: string | null;
  created_at: Date;
};
/** Better Auth's `user` collection; `_id` is the user's UUID string. */
export type AuthUserDoc = {
  _id: string; name: string; email: string; emailVerified: boolean; image?: string | null; createdAt: Date; updatedAt: Date;
  /** When the user finished or skipped the welcome tour (so it starts by itself only once, on any device). */
  tour_completed_at?: Date | null;
  /** True from provisioning until the user chooses their own password (cleared on password reset). */
  password_setup_pending?: boolean;
};
/** Better Auth's `account` collection; email/password logins use providerId "credential". */
export type AuthAccountDoc = { _id: string; accountId: string; providerId: string; userId: string; password?: string | null; createdAt: Date; updatedAt: Date };
/** Stored results of provisioning requests, replayed for a repeated Idempotency-Key (expires after 24 hours). */
export type IdempotencyDoc = { key: string; request_hash: string; state: 'pending' | 'done'; status?: number; body?: unknown; created_at: Date };
/** One-use redirect tokens (by jti) already accepted; each row expires with its token. */
export type UsedTokenDoc = { _id: string; expires_at: Date };
/** Fixed-window request counters for the public API (expire automatically). */
export type RateLimitDoc = { _id: string; count: number; expires_at: Date };
/**
 * A deleted business to report to Mavera billing (account-deleted), which cancels its Stripe subscription. Saved in
 * the same transaction as the deletion and retried until billing confirms, so no subscription keeps charging.
 */
export type BillingDeletionDoc = {
  /** The business (sub-account) ID: one report per business. */
  id: string;
  stripe_customer_id: string | null;
  email: string | null;
  created_at: Date;
  attempts: number;
  next_attempt_at: Date;
  done_at: Date | null;
  last_error: string | null;
  result?: unknown;
};

export type Collections = {
  agencies: Collection<AgencyDoc>;
  agencyMemberships: Collection<AgencyMembershipDoc>;
  subAccounts: Collection<SubAccountDoc>;
  subAccountMemberships: Collection<SubAccountMembershipDoc>;
  invitations: Collection<InvitationDoc>;
  jobs: Collection<SubAccountJobDoc>;
  reservations: Collection<VideoReservationDoc>;
  users: Collection<AuthUserDoc>;
  authAccounts: Collection<AuthAccountDoc>;
  idempotency: Collection<IdempotencyDoc>;
  rateLimits: Collection<RateLimitDoc>;
  usedTokens: Collection<UsedTokenDoc>;
  productions: Collection<ProductionDoc>;
  tokenCharges: Collection<TokenChargeDoc>;
  billingDeletions: Collection<BillingDeletionDoc>;
};

type MongoState = { client: MongoClient; db: Db; indexes?: Promise<void> | undefined; connecting?: Promise<void> | undefined };
const globalMongo = globalThis as typeof globalThis & { __maveraMongo?: MongoState };

/** One client per server process; reused across dev hot reloads. The driver connects lazily on first use. */
export function getMongo(): MongoState {
  if (globalMongo.__maveraMongo) return globalMongo.__maveraMongo;
  const uri = process.env['MONGODB_URI'];
  if (!uri) {
    const message = 'Missing MONGODB_URI environment variable. Add it to .env.local (local) or your hosting settings.';
    console.error(`[MongoDB] ${message}`);
    throw new Error('Database is not configured');
  }
  const client = new MongoClient(uri, { appName: 'mavera-brand-studio' });
  const db = client.db(process.env['MONGODB_DB'] || 'mavera');
  globalMongo.__maveraMongo = { client, db };
  return globalMongo.__maveraMongo;
}

function collectionsFor(db: Db): Collections {
  return {
    agencies: db.collection<AgencyDoc>('agencies'),
    agencyMemberships: db.collection<AgencyMembershipDoc>('agency_memberships'),
    subAccounts: db.collection<SubAccountDoc>('sub_accounts'),
    subAccountMemberships: db.collection<SubAccountMembershipDoc>('sub_account_memberships'),
    invitations: db.collection<InvitationDoc>('sub_account_invitations'),
    jobs: db.collection<SubAccountJobDoc>('sub_account_jobs'),
    reservations: db.collection<VideoReservationDoc>('video_reservations'),
    users: db.collection<AuthUserDoc>('user'),
    authAccounts: db.collection<AuthAccountDoc>('account'),
    idempotency: db.collection<IdempotencyDoc>('api_idempotency'),
    rateLimits: db.collection<RateLimitDoc>('api_rate_limits'),
    usedTokens: db.collection<UsedTokenDoc>('redirect_token_uses'),
    productions: db.collection<ProductionDoc>('video_productions'),
    tokenCharges: db.collection<TokenChargeDoc>('token_charges'),
    billingDeletions: db.collection<BillingDeletionDoc>('billing_deletions'),
  };
}

/** The same keys and uniqueness rules the Postgres tables enforced. */
async function ensureIndexes(c: Collections) {
  await Promise.all([
    c.agencies.createIndex({ id: 1 }, { unique: true }),
    c.agencyMemberships.createIndex({ agency_id: 1, user_id: 1 }, { unique: true }),
    c.agencyMemberships.createIndex({ user_id: 1 }),
    c.subAccounts.createIndex({ id: 1 }, { unique: true }),
    c.subAccounts.createIndex({ client_id: 1 }, { unique: true }),
    c.subAccounts.createIndex({ agency_id: 1, name: 1 }),
    c.subAccountMemberships.createIndex({ sub_account_id: 1, user_id: 1 }, { unique: true }),
    c.subAccountMemberships.createIndex({ user_id: 1 }),
    c.invitations.createIndex({ id: 1 }, { unique: true }),
    c.invitations.createIndex({ token_hash: 1 }, { unique: true }),
    c.invitations.createIndex({ sub_account_id: 1, created_at: -1 }),
    c.jobs.createIndex({ job_id: 1 }, { unique: true }),
    c.reservations.createIndex({ id: 1 }, { unique: true }),
    c.reservations.createIndex({ job_id: 1 }, { unique: true, partialFilterExpression: { job_id: { $type: 'string' } } }),
    c.reservations.createIndex({ sub_account_id: 1, month_key: 1 }),
    c.idempotency.createIndex({ key: 1 }, { unique: true }),
    c.idempotency.createIndex({ created_at: 1 }, { expireAfterSeconds: 24 * 60 * 60 }),
    c.rateLimits.createIndex({ expires_at: 1 }, { expireAfterSeconds: 0 }),
    c.usedTokens.createIndex({ expires_at: 1 }, { expireAfterSeconds: 0 }),
    c.subAccounts.createIndex({ idempotency_key: 1 }, { partialFilterExpression: { idempotency_key: { $type: 'string' } } }),
    c.productions.createIndex({ id: 1 }, { unique: true }),
    c.productions.createIndex({ job_id: 1 }, { unique: true }),
    c.productions.createIndex({ status: 1, due_at: 1 }),
    c.tokenCharges.createIndex({ id: 1 }, { unique: true }),
    c.tokenCharges.createIndex({ sub_account_id: 1, month_key: 1 }),
    c.billingDeletions.createIndex({ id: 1 }, { unique: true }),
    c.billingDeletions.createIndex({ done_at: 1, next_attempt_at: 1 }),
    c.subAccounts.createIndex({ stripe_customer_id: 1 }, { unique: true, partialFilterExpression: { stripe_customer_id: { $type: 'string' } } }),
  ]);
}

/**
 * Connects (once) before use. When a connection attempt fails, the driver leaves the
 * client permanently closed, so the client is reset here and the next request
 * reconnects instead of failing until the server restarts. The same client object is
 * kept, so Better Auth's reference to it stays valid.
 */
export async function ensureConnected(): Promise<void> {
  const state = getMongo();
  state.connecting ??= state.client.connect().then(
    () => undefined,
    async (error: unknown) => {
      state.connecting = undefined;
      state.indexes = undefined;
      await state.client.close().catch(() => undefined);
      console.error('[MongoDB] Connection failed; the next request will retry', error instanceof Error ? `${error.name}: ${error.message}` : error);
      throw error;
    },
  );
  await state.connecting;
}

/** True for errors that mean the database is unreachable right now (worth retrying). */
export function isDatabaseUnavailable(error: unknown): boolean {
  const name = error instanceof Error ? error.name : '';
  return /^Mongo(ServerSelection|Network|NetworkTimeout|TopologyClosed|NotConnected)Error$/.test(name);
}

export async function collections(): Promise<Collections> {
  await ensureConnected();
  const state = getMongo();
  const c = collectionsFor(state.db);
  state.indexes ??= ensureIndexes(c).catch((error: unknown) => {
    state.indexes = undefined;
    console.error('[MongoDB] Could not create indexes', error);
  });
  await state.indexes;
  return c;
}

/** Runs `fn` in a transaction, retrying on write conflicts. Throwing inside aborts it. */
export async function withTransaction<T>(fn: (session: ClientSession) => Promise<T>): Promise<T> {
  await ensureConnected();
  const { client } = getMongo();
  return client.withSession((session) => session.withTransaction(() => fn(session)));
}
