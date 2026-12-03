// Server-only: automatic sub-account creation for trusted external platforms.
// Used by POST /api/public/v1/subaccounts/create.
import { createHash, timingSafeEqual } from 'node:crypto';
import type { ClientSession } from 'mongodb';
import { z } from 'zod';
import type { Collections } from '@/lib/db/mongo.server';
import { PLAN_IDS, planFor, type PaidPlan, type Plan, type PlanId } from '@/lib/mavera/plans.server';
import { NEW_BRAND_DEFAULTS, slugify, type Brand } from '@/lib/mavera/sm-shared';

export class ApiError extends Error {
  /** `code` says which kind of failure it is, e.g. email_exists vs brand_taken (both 409). */
  constructor(public status: number, message: string, public errors?: string[], public code?: string) { super(message); }
}

// ---------- Authentication ----------
const digest = (value: string) => createHash('sha256').update(value, 'utf8').digest();

/** Bearer token check against PROVISIONING_API_SECRET (and _PREVIOUS during rotation), in constant time. */
export function isAuthorized(authorization: string | null, env: Record<string, string | undefined> = process.env): boolean {
  const current = env['PROVISIONING_API_SECRET'];
  if (!current) return false;
  const token = /^Bearer\s+(\S+)$/i.exec(authorization ?? '')?.[1];
  if (!token) return false;
  const provided = digest(token);
  const matches = (secret?: string) => !!secret && timingSafeEqual(provided, digest(secret));
  return matches(current) || matches(env['PROVISIONING_API_SECRET_PREVIOUS']);
}
export const provisioningConfigured = (env: Record<string, string | undefined> = process.env) => (env['PROVISIONING_API_SECRET']?.length ?? 0) >= 32;

// ---------- Input ----------
export const stripeCustomerId = z.string({ error: 'stripe_customer_id must be text' }).trim().regex(/^cus_[A-Za-z0-9]{1,250}$/, 'stripe_customer_id must be a Stripe customer ID, e.g. cus_123');
const validTimezone = (tz: string) => { try { new Intl.DateTimeFormat('en', { timeZone: tz }).format(); return true; } catch { return false; } };

export const provisionSchema = z.object({
  user_name: z.string({ error: 'user_name is required and must be text' }).trim().min(1, 'user_name is required').max(120, 'user_name must be 120 characters or fewer'),
  email: z.string({ error: 'email is required and must be text' }).trim().toLowerCase().email('email must be a valid email address').max(254, 'email is too long'),
  brand_name: z.string({ error: 'brand_name is required and must be text' }).trim().min(1, 'brand_name is required').max(120, 'brand_name must be 120 characters or fewer'),
  /** Optional permanent brand ID; generated from brand_name when omitted (same rule as the brand form). */
  client_id: z.string({ error: 'client_id must be text' }).regex(/^[a-z0-9-]{2,50}$/, 'client_id must be 2-50 lowercase letters, numbers or dashes').optional(),
  timezone: z.string({ error: 'timezone must be text' }).max(60).refine(validTimezone, 'timezone must be a valid IANA timezone, e.g. Europe/London').optional(),
  /** The plan bought on mavera.ai/pricing; Socials when omitted (the only product before plans). */
  plan: z.enum(PLAN_IDS, { error: `plan must be one of: ${PLAN_IDS.join(', ')}` }).optional(),
  /** The Stripe customer who paid, so later plan changes find this business. */
  stripe_customer_id: stripeCustomerId.optional(),
});
export type ProvisionInput = z.infer<typeof provisionSchema>;

export function parseProvisionInput(body: unknown): ProvisionInput {
  const result = provisionSchema.safeParse(body);
  if (!result.success) throw new ApiError(400, 'Invalid request body', result.error.issues.map((i) => i.message));
  return result.data;
}

// ---------- Rate limiting (fixed one-minute window, shared across server instances via MongoDB) ----------
export async function hitRateLimit(db: Collections, key: string, limit: number, now = Date.now()) {
  const windowMs = 60_000;
  const window = Math.floor(now / windowMs);
  const doc = await db.rateLimits.findOneAndUpdate(
    { _id: `${key}:${window}` },
    { $inc: { count: 1 }, $setOnInsert: { expires_at: new Date((window + 2) * windowMs) } },
    { upsert: true, returnDocument: 'after' },
  );
  const count = doc?.count ?? 1;
  return { allowed: count <= limit, retryAfterSeconds: Math.ceil(((window + 1) * windowMs - now) / 1000) };
}

// ---------- Idempotency ----------
export type ApiResult = { status: number; body: Record<string, unknown> };
const isDuplicateKey = (error: unknown) => !!error && typeof error === 'object' && 'code' in error && (error as { code: unknown }).code === 11000;

export function requestHash(input: ProvisionInput) {
  // The plan fields are only added when sent, so requests made before plans keep the same hash.
  const base = [input.user_name, input.email, input.brand_name, input.client_id ?? null, input.timezone ?? null];
  const paid = input.plan || input.stripe_customer_id ? [input.plan ?? null, input.stripe_customer_id ?? null] : [];
  return createHash('sha256').update(JSON.stringify([...base, ...paid])).digest('hex');
}

/** Same key + same body replays the stored success; same key + different body is rejected. */
export async function withIdempotency(db: Collections, key: string | null, hash: string, run: () => Promise<ApiResult>): Promise<ApiResult & { replayed?: boolean }> {
  if (!key) return run();
  if (!/^[A-Za-z0-9_.:-]{1,200}$/.test(key)) throw new ApiError(400, 'Idempotency-Key must be 1-200 letters, numbers, dashes, underscores, dots or colons');
  try {
    await db.idempotency.insertOne({ key, request_hash: hash, state: 'pending', created_at: new Date() });
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
    const existing = await db.idempotency.findOne({ key });
    if (!existing) throw new ApiError(409, 'A request with this Idempotency-Key is still being processed. Retry shortly.', undefined, 'request_in_progress');
    if (existing.request_hash !== hash) throw new ApiError(422, 'This Idempotency-Key was already used with a different request body', undefined, 'idempotency_key_reused');
    if (existing.state !== 'done' || existing.status === undefined) throw new ApiError(409, 'A request with this Idempotency-Key is still being processed. Retry shortly.', undefined, 'request_in_progress');
    return { status: existing.status, body: existing.body as Record<string, unknown>, replayed: true };
  }
  try {
    const result = await run();
    // Only successes are stored; a failed request can be retried with the same key.
    if (result.status >= 200 && result.status < 300) await db.idempotency.updateOne({ key }, { $set: { state: 'done', status: result.status, body: result.body } });
    else await db.idempotency.deleteOne({ key });
    return result;
  } catch (error) {
    await db.idempotency.deleteOne({ key }).catch(() => undefined);
    throw error;
  }
}

// ---------- Provisioning ----------
export type ProvisionDeps = {
  db: Collections;
  tx: <T>(fn: (session: ClientSession) => Promise<T>) => Promise<T>;
  sm: <T>(path: string, init?: { method?: string; body?: unknown }) => Promise<T>;
  hashPassword: (password: string) => Promise<string>;
  /** The paid plan from the request, or the default (Socials) plan when none was sent. */
  plan: Plan | PaidPlan;
  agencyId: string | undefined;
  sendPasswordSetup: (email: string, info: { name: string; brandName: string; plan: PlanId; tokens: number; voiceMinutes: number; phoneNumbers: number; outreach: number }) => Promise<boolean>;
};

/** PROVISIONING_AGENCY_ID, or the only agency when there is exactly one. */
export async function resolveAgencyId(db: Collections, configured: string | undefined) {
  if (configured) {
    if (!(await db.agencies.findOne({ id: configured }))) throw new ApiError(500, 'Provisioning is not configured correctly');
    return configured;
  }
  const agencies = await db.agencies.find({}, { projection: { id: 1 } }).limit(2).toArray();
  if (agencies.length !== 1 || !agencies[0]) throw new ApiError(500, 'Provisioning is not configured correctly');
  return agencies[0].id;
}

export async function provisionSubAccount(deps: ProvisionDeps, input: ProvisionInput, idempotencyKey: string | null = null): Promise<ApiResult> {
  const { db } = deps;
  const email = input.email;
  const base = input.client_id ?? slugify(input.brand_name);
  if (base.length < 2) throw new ApiError(400, 'Invalid request body', ['brand_name must contain at least 2 letters or numbers']);
  const timezone = input.timezone ?? NEW_BRAND_DEFAULTS.timezone;
  // Without a plan the account has Socials, with the configured default allowances.
  const paid: PaidPlan = 'id' in deps.plan ? deps.plan : { ...planFor('socials'), monthly_video_limit: deps.plan.monthly_video_limit, monthly_image_limit: deps.plan.monthly_image_limit };

  // Duplicate checks (unique indexes enforce them again inside the transaction).
  // Each 409 has a code: email_exists, brand_taken, stripe_customer_exists (and request_in_progress, duplicate).
  if (await db.users.findOne({ email })) throw new ApiError(409, 'An account already exists for this email', undefined, 'email_exists');
  if (input.stripe_customer_id && await db.subAccounts.findOne({ stripe_customer_id: input.stripe_customer_id })) {
    throw new ApiError(409, 'This Stripe customer already has an account. Use /subscriptions/update to change their plan.', undefined, 'stripe_customer_exists');
  }
  const holder = await db.subAccounts.findOne({ client_id: base });
  if (holder && !holder.deleted_at) throw new ApiError(409, 'A sub-account already exists for this brand. Use a different brand_name or client_id.', undefined, 'brand_taken');
  const agencyId = await resolveAgencyId(db, deps.agencyId);
  const upstreamHas = async (id: string) => !!(await deps.sm<{ brands?: Brand[] }>(`sm/brands?client_id=${encodeURIComponent(id)}`)).brands?.some((b) => b.client_id === id);
  let clientId = base;
  if (holder) {
    // The brand belonged to a business that was deleted: its content keeps that ID, so the new one gets the next
    // free ID (cronin-2, cronin-3…) and starts fresh.
    let free: string | null = null;
    for (let n = 2; n <= 50 && !free; n++) {
      const next = `${base.slice(0, 46)}-${n}`;
      if (!(await db.subAccounts.findOne({ client_id: next })) && !(await upstreamHas(next))) free = next;
    }
    if (!free) throw new ApiError(409, 'Too many businesses have used this brand name. Send a different brand_name or a client_id.', undefined, 'brand_taken');
    clientId = free;
  } else if (await upstreamHas(clientId)) {
    throw new ApiError(409, 'A brand with this ID already exists. Use a different brand_name or client_id.', undefined, 'brand_taken');
  }

  const now = new Date();
  const userId = crypto.randomUUID();
  const accountId = crypto.randomUUID();
  // Unguessable password nobody knows; the user sets their own through the emailed link.
  const passwordHash = await deps.hashPassword(Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url'));

  try {
    await deps.tx(async (session) => {
      await db.users.insertOne({ _id: userId, name: input.user_name, email, emailVerified: true, image: null, createdAt: now, updatedAt: now, password_setup_pending: true }, { session });
      await db.authAccounts.insertOne({ _id: crypto.randomUUID(), accountId: userId, providerId: 'credential', userId, password: passwordHash, createdAt: now, updatedAt: now }, { session });
      await db.subAccounts.insertOne({
        id: accountId, agency_id: agencyId, client_id: clientId, name: input.brand_name, timezone,
        monthly_video_limit: paid.monthly_video_limit, monthly_image_limit: paid.monthly_image_limit, monthly_tokens: paid.monthly_tokens, created_at: now, idempotency_key: idempotencyKey,
        plan: paid.id, products: paid.products, monthly_voice_minutes: paid.monthly_voice_minutes, phone_numbers: paid.phone_numbers, monthly_outreach_people: paid.monthly_outreach_people,
        stripe_customer_id: input.stripe_customer_id ?? null, subscription_status: 'active', subscription_updated_at: now,
      }, { session });
      await db.subAccountMemberships.insertOne({ sub_account_id: accountId, user_id: userId, role: 'admin', revoked_at: null }, { session });
    });
  } catch (error) {
    if (isDuplicateKey(error)) throw new ApiError(409, 'An account or brand with these details already exists', undefined, 'duplicate');
    throw error;
  }

  // The brand profile lives in the content service. If it can't be created, undo the
  // account so no half-created sub-account is left behind.
  try {
    await deps.sm('sm/brands', { method: 'POST', body: { client_id: clientId, name: input.brand_name, ...NEW_BRAND_DEFAULTS, timezone } });
  } catch (error) {
    await deps.tx(async (session) => {
      await db.subAccountMemberships.deleteMany({ sub_account_id: accountId }, { session });
      await db.subAccounts.deleteOne({ id: accountId }, { session });
      await db.authAccounts.deleteMany({ userId }, { session });
      await db.users.deleteOne({ _id: userId }, { session });
    });
    console.error('[provisioning] Brand profile creation failed; account rolled back', error instanceof Error ? error.message : error);
    throw new ApiError(502, 'Could not create the brand profile. Nothing was created; please retry.');
  }

  const emailed = await deps.sendPasswordSetup(email, {
    name: input.user_name, brandName: input.brand_name, plan: paid.id, tokens: paid.monthly_tokens,
    voiceMinutes: paid.monthly_voice_minutes, phoneNumbers: paid.phone_numbers, outreach: paid.monthly_outreach_people,
  }).catch(() => false);
  return {
    status: 201,
    body: {
      success: true,
      message: 'Sub-account created successfully',
      data: {
        user_id: userId,
        account_id: accountId,
        client_id: clientId,
        brand_name: input.brand_name,
        plan: deps.plan.name,
        products: paid.products,
        monthly_video_limit: paid.monthly_video_limit,
        monthly_image_limit: paid.monthly_image_limit,
        monthly_tokens: paid.monthly_tokens,
        monthly_voice_minutes: paid.monthly_voice_minutes,
        phone_numbers: paid.phone_numbers,
        monthly_outreach_people: paid.monthly_outreach_people,
        password_setup_email_sent: emailed,
      },
    },
  };
}

/** For logs: j***@example.com */
export const maskEmail = (email: string) => email.replace(/^(.).*@/, '$1***@');
