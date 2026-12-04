// Brands, campaigns and publishing through the n8n content API. Same rules as before the
// frontend/backend split: every call checks the user's access to the brand first.
import { z } from 'zod';
import type { AuthContext } from '@/http';
import type { Collections } from '@/lib/db/mongo.server';
import { withTransaction } from '@/lib/db/mongo.server';
import { defaultPlan } from '@/lib/mavera/plans.server';
import { smRequest as sm } from '@/lib/mavera/sm-api.server';
import { missingQuestions } from './director-questions';
import { BRAND_LIMITS, directorRequestSchema, type DirectorQuestion, REFERENCE_MAX_BYTES, decodedSize, referenceUploadSchema, type ReferenceFile, brandSchema, clientIdSchema, jobIdFromPostId, jobSchema, planCounts, planRequestSchema, publishSchema, rescheduleSchema, cancelScheduleSchema, reviseSchema, validate, versionSchema, type PlanResult, type Brand, type GhlAccount, type Job, type Post, type Progress, type PublishResult } from '@/lib/mavera/sm-shared';
import { hasProduct, monthKey, videoRate, type SubAccount } from '@/lib/mavera/tenant-shared';
import { maybeSendContentAlert } from '@/services/content-alerts';
import { productionForJob, startProduction } from '@/services/production';
import { accountForClient, requireAgency, reserveVideos, subAccountAccess, visibleAccounts } from '@/lib/mavera/tenant.server';

/** The business profile saved with a managed video request, for the production team. */
const PROFILE_FIELDS = ['description', 'audience', 'tone', 'colours', 'website', 'language', 'rules', 'logo_url', 'timezone', 'video_finish', 'music_url', 'subtitles'];
const profileFor = (brand: Brand) => Object.fromEntries(Object.entries(brand as Record<string, unknown>)
  .filter(([k, v]) => PROFILE_FIELDS.includes(k) && v !== null && v !== undefined && String(v).trim() !== '')
  .map(([k, v]) => [k, String(v).slice(0, 2000)]));
const defaultVideoLimit = () => defaultPlan().monthly_video_limit;
const defaultImageLimit = () => defaultPlan().monthly_image_limit;

/** GHL tokens, sub-account and user IDs stay server-side; users never see them. */
function safeBrand(brand: Brand): Brand {
  const { ghl_token: _t, ghl_location_id: _l, ghl_user_id: _u, ...safe } = brand as Brand & Record<string, unknown>;
  return safe as Brand;
}
/** Creating, changing and publishing content needs a plan with Socials (Solo on its own doesn't include it). */
export function requireSocials(account: Pick<SubAccount, 'products'>) {
  if (!hasProduct(account, 'socials')) throw new Error('Your plan does not include Socials. Change your plan in Manage plan & billing to create and publish content.');
}
/**
 * A campaign as the app expects it. Campaigns made from a customer's own upload have no brief (prompt is null), and
 * every page shows the brief as the campaign's name, so they get the name the customer gave the upload (name), or
 * "Your upload".
 */
export function normalizeJob<T extends Job | null | undefined>(job: T, name?: string | null): T {
  if (!job || (typeof job.prompt === 'string' && job.prompt.trim())) return job;
  const title = (job as { title?: unknown }).title;
  const best = [title, name].find((t): t is string => typeof t === 'string' && !!t.trim());
  return { ...job, prompt: best ? best.trim() : 'Your upload' };
}
const needsName = (job: Job) => !(typeof job.prompt === 'string' && job.prompt.trim());
/** The first post title in a campaign (an upload's name). */
const firstTitle = (posts: Post[] | undefined) => posts?.map((p) => p.title?.trim()).find((t): t is string => !!t) ?? '';

/** Saves the name of a campaign made from an upload (kept with the campaign's owner). */
export async function saveCampaignName(db: Collections, jobId: string, subAccountId: string, name: string) {
  await db.jobs.updateOne({ job_id: jobId }, { $setOnInsert: { job_id: jobId, sub_account_id: subAccountId, created_at: new Date() }, $set: { name } }, { upsert: true });
}

/**
 * Upload campaigns get their saved names. Older ones (from before names were saved) are looked up once from their
 * post's title, a few per request, and saved.
 */
async function nameUploads(db: Collections, jobs: Job[], subAccountId: string) {
  const unnamed = jobs.filter(needsName);
  if (!unnamed.length) return jobs;
  const saved = await db.jobs.find({ job_id: { $in: unnamed.map((j) => j.job_id) } }).toArray();
  const names = new Map(saved.filter((d) => typeof d.name === 'string').map((d) => [d.job_id, d.name!]));
  for (const job of unnamed.filter((j) => !names.has(j.job_id)).slice(0, 5)) {
    try {
      const detail = await sm<{ job: Job | null; posts?: Post[] }>(`sm/job?job_id=${encodeURIComponent(job.job_id)}`);
      const name = firstTitle(detail.posts);
      names.set(job.job_id, name);
      await saveCampaignName(db, job.job_id, subAccountId, name);
    } catch { /* shown as "Your upload" this time; tried again next time */ }
  }
  return jobs.map((j) => (needsName(j) ? normalizeJob(j, names.get(j.job_id)) : j));
}

export async function jobForAccount(db: Collections, userId: string, jobId: string) {
  const result = await sm<{ job: Job | null; progress?: Progress; done: boolean; posts: Post[] }>(`sm/job?job_id=${encodeURIComponent(jobId)}`);
  if (!result.job) throw new Error('Campaign not found');
  result.job = normalizeJob(result.job, firstTitle(result.posts));
  const account = await accountForClient(db, userId, result.job.client_id);
  return { result, account };
}

export async function listBrands(ctx: AuthContext, input: unknown) {
  const data = validate(z.object({ client_id: clientIdSchema.optional() }))(input ?? {});
  const accounts = (await visibleAccounts(ctx.db, ctx.userId).catch(() => { throw new Error('Could not load sub-accounts'); }))
    .filter((a) => !data.client_id || a.client_id === data.client_id);
  return (await Promise.all(accounts.map(async (a) => {
    const r = await sm<{ brands: Brand[] }>(`sm/brands?client_id=${encodeURIComponent(a.client_id)}`);
    return r.brands.filter((b) => b.client_id === a.client_id).map(safeBrand);
  }))).flat();
}

export async function importExistingBrands(ctx: AuthContext) {
  const { db, userId } = ctx;
  const agency = await requireAgency(db, userId);
  const { brands } = await sm<{ brands: Brand[] }>('sm/brands');
  const videoLimit = defaultVideoLimit();
  try {
    if (brands.length) await db.subAccounts.bulkWrite(brands.map((b) => ({ updateOne: {
      filter: { client_id: b.client_id },
      update: { $setOnInsert: { id: crypto.randomUUID(), agency_id: agency, client_id: b.client_id, name: b.name, timezone: b.timezone || 'Europe/London', monthly_video_limit: videoLimit, monthly_image_limit: defaultImageLimit(), created_at: new Date() } },
      upsert: true,
    } })), { ordered: false });
  } catch (error) {
    console.error('importExistingBrands failed', error);
    throw new Error('Could not assign existing businesses');
  }
  for (const account of await visibleAccounts(db, userId)) {
    const { jobs } = await sm<{ jobs: Job[] }>(`sm/jobs?client_id=${encodeURIComponent(account.client_id)}&limit=100`);
    for (const job of jobs.filter((j) => j.client_id === account.client_id)) {
      await db.jobs.updateOne({ job_id: job.job_id }, { $setOnInsert: { job_id: job.job_id, sub_account_id: account.id, created_at: new Date() } }, { upsert: true })
        .catch(() => { throw new Error('Could not assign existing campaign history'); });
      if (await db.reservations.findOne({ job_id: job.job_id })) continue;
      const detail = await sm<{ job: Job | null; done: boolean; posts: Post[] }>(`sm/job?job_id=${encodeURIComponent(job.job_id)}`);
      if (detail.job?.client_id !== account.client_id) throw new Error('Campaign ownership mismatch');
      const requested = job.video_posts ?? detail.posts.filter((p) => p.type === 'video').length;
      const charged = detail.done ? detail.posts.filter((p) => p.type === 'video' && p.status === 'ready').length : requested;
      const imagesCreated = detail.posts.filter((p) => p.type === 'image' && p.status === 'ready').length;
      await db.reservations.insertOne({
        id: crypto.randomUUID(), sub_account_id: account.id, user_id: userId, month_key: monthKey(new Date(job.created_at), account.timezone),
        requested, charged, images: job.image_posts ?? detail.posts.filter((p) => p.type === 'image').length, ...(detail.done ? { images_charged: imagesCreated } : {}),
        job_id: job.job_id, state: detail.done ? 'done' : 'accepted', created_at: new Date(job.created_at),
      }).catch(() => { throw new Error('Could not import video usage history'); });
    }
  }
  return { count: brands.length };
}

export async function saveBrand(ctx: AuthContext, input: unknown) {
  const data = validate(brandSchema)(input);
  const { db, userId } = ctx;
  const existing = await db.subAccounts.findOne({ client_id: data.client_id });
  const visible = !!existing && await subAccountAccess(db, userId, existing);
  let agency: string | undefined;
  if (visible) await accountForClient(db, userId, data.client_id, true);
  else {
    agency = await requireAgency(db, userId);
    const upstream = await sm<{ brands: Brand[] }>(`sm/brands?client_id=${encodeURIComponent(data.client_id)}`);
    if (upstream.brands.length) throw new Error('This Business ID already exists. Import existing businesses or choose another name.');
  }
  if (data.timezone) { try { new Intl.DateTimeFormat('en', { timeZone: data.timezone }).format(); } catch { throw new Error('Choose a valid timezone'); } }
  // n8n assigns the GHL sub-account and user itself a few seconds after saving (ghl_status).
  const saved = (await sm<{ ok: boolean; brand: Brand }>('sm/brands', { method: 'POST', body: data })).brand;
  if (agency) {
    await db.subAccounts.insertOne({ id: crypto.randomUUID(), agency_id: agency, client_id: data.client_id, name: data.name, timezone: data.timezone || 'Europe/London', monthly_video_limit: defaultVideoLimit(), monthly_image_limit: defaultImageLimit(), created_at: new Date() })
      .catch(() => { throw new Error('Business saved but sub-account assignment needs administrator attention'); });
  } else {
    await db.subAccounts.updateOne({ client_id: data.client_id }, { $set: { name: data.name, ...(data.timezone ? { timezone: data.timezone } : {}) } })
      .catch(() => { throw new Error('Could not update sub-account settings'); });
  }
  return safeBrand(saved);
}

/**
 * Upload one reference file (image or PDF, max 10 MB) for a brand's next content request.
 * Anyone who can create content for the brand may upload; the file goes to the content service's storage.
 */
export async function uploadReference(ctx: AuthContext, clientId: string, input: unknown) {
  const id = validate(clientIdSchema)(clientId);
  const data = validate(referenceUploadSchema)(input);
  requireSocials(await accountForClient(ctx.db, ctx.userId, id));
  const size = decodedSize(data.data);
  if (size < 1) throw new Error('The file is empty');
  if (size > REFERENCE_MAX_BYTES) throw new Error('File is larger than 10 MB');
  const r = await sm<{ ok: boolean; reference?: ReferenceFile }>('sm/reference', {
    method: 'POST', body: { client_id: id, file_name: data.file_name, mime_type: data.mime_type, data: data.data },
  });
  if (!r.reference?.url) throw new Error('Upload to storage failed. Please retry.');
  return r.reference;
}

/** True when a reference URL is one of this brand's uploads (https, under refs/<client_id>/). */
export function referenceBelongsTo(url: string, clientId: string) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.pathname.includes(`/refs/${clientId}/`);
  } catch { return false; }
}

export async function createJob(ctx: AuthContext, input: unknown) {
  const data = validate(jobSchema)(input);
  const { db, userId } = ctx;
  const account = await accountForClient(db, userId, data.client_id);
  requireSocials(account);
  // References must be files uploaded for this brand (the content service stores them under refs/<client_id>/).
  if (data.references?.some((r) => !referenceBelongsTo(r.url, data.client_id))) throw new Error('Attach files uploaded for this business only');
  if (data.references && !data.references.length) delete data.references;
  // Every post is written from the business profile, so it must be filled in first (the app asks for it too;
  // this also stops a page opened before that check from starting generic content).
  const { brands } = await sm<{ brands: Brand[] }>(`sm/brands?client_id=${encodeURIComponent(data.client_id)}`);
  const brand = (brands ?? []).find((b) => b.client_id === data.client_id);
  if (!brand?.description?.trim() || !brand.audience?.trim()) {
    throw new Error('Fill in your business profile first (what you do and who you are for), then create content.');
  }
  // An approved plan decides the numbers: the content service makes one post per calendar row, so the
  // allowance is reserved for exactly those.
  if (data.approved_plan) {
    const counts = planCounts(data.approved_plan.calendar);
    data.image_posts = counts.images;
    data.video_posts = counts.videos;
  }
  // Managed videos: the content service keeps a place for each video but doesn't make it; our team does (and the
  // video's tokens are taken when it's marked ready, at its actual length).
  const managed = account.managed_videos !== false && data.video_posts > 0;
  const reservation = await reserveVideos(db, withTransaction, userId, account.id, data.video_posts, data.image_posts, { videoSeconds: data.video_seconds ?? null, videoRate: videoRate(data.agents), managed });
  try {
    const result = await sm<{ status: string; job_id: string }>('sm/create-content', { method: 'POST', body: managed ? { ...data, managed_videos: true } : data });
    if (managed) {
      await startProduction(db, {
        jobId: result.job_id, account, brief: data.prompt, direction: data.direction, videos: data.video_posts, platforms: data.platforms ?? brand.platforms ?? [], userId,
        request: {
          images: data.image_posts, videos: data.video_posts, platforms: data.platforms ?? brand.platforms ?? [],
          start_date: data.start_date ?? null, plan_days: data.plan_days ?? null, image_aspect_ratio: data.image_aspect_ratio ?? null,
          video_seconds: data.video_seconds ?? null, video_provider: data.video_provider ?? null, agents: data.agents ?? null,
          references: (data.references ?? []).map((f) => ({ name: f.name, url: f.url, ...(f.note ? { note: f.note } : {}) })),
          plan: data.approved_plan ?? null,
          profile: profileFor(brand),
        },
      })
        .catch((error: unknown) => console.error('[production] Could not start production for', result.job_id, error));
    }
    const tracked = await Promise.all([
      db.jobs.insertOne({ job_id: result.job_id, sub_account_id: account.id, created_at: new Date() }).then(() => true, () => false),
      db.reservations.updateOne({ id: reservation }, { $set: { job_id: result.job_id, state: 'accepted' } }).then(() => true, () => false),
    ]);
    if (tracked.includes(false)) throw new Error('Generation accepted but usage tracking needs administrator attention');
    await maybeSendContentAlert(db, account.id);
    return result;
  } catch (e) {
    // Uncertain acceptance keeps the reservation counted, so a retry cannot double spend.
    await db.reservations.updateOne({ id: reservation, state: 'reserved' }, { $set: { state: 'uncertain' } });
    throw e;
  }
}

/** The business profile fields the website reader may suggest (never the name, ID or social accounts). */
const WEBSITE_FIELDS = ['description', 'audience', 'tone', 'colours', 'rules', 'language', 'logo_url'] as const;
export type WebsiteProfile = Partial<Record<(typeof WEBSITE_FIELDS)[number], string>>;
const websiteSchema = z.object({
  client_id: clientIdSchema,
  website: z.string().trim().max(BRAND_LIMITS.website).regex(/^https?:\/\/[^\s/$.?#][^\s]*$/i, 'Enter a website address, e.g. https://example.com'),
});

/**
 * Read the business's website (sm/brand-from-website) and suggest its profile: what it does, who it is for, how it
 * sounds, colours, logo. Nothing is saved here; the app fills in the empty profile fields and saves them as usual.
 */
export async function readWebsite(ctx: AuthContext, input: unknown): Promise<{ profile: WebsiteProfile }> {
  const data = validate(websiteSchema)(input);
  await accountForClient(ctx.db, ctx.userId, data.client_id, true);
  const result = await sm<{ profile?: Record<string, unknown> }>('sm/brand-from-website', { method: 'POST', body: data });
  const profile: WebsiteProfile = {};
  for (const field of WEBSITE_FIELDS) {
    const value = result.profile?.[field];
    if (typeof value !== 'string' || !value.trim()) continue;
    if (field === 'logo_url' && !/^https:\/\/\S+$/i.test(value.trim())) continue;
    profile[field] = value.trim().slice(0, BRAND_LIMITS[field]);
  }
  return { profile };
}

// ---------- The AI director: questions only about what the idea is missing ----------

export { missingQuestions };

/**
 * Keeps only well-formed questions from the content service: up to 3, each with 2-5 short options. An empty list is a
 * valid answer (the idea already covers everything); null means the reply couldn't be used.
 */
export function cleanDirectorQuestions(raw: unknown): DirectorQuestion[] | null {
  const raw_list = (raw as { questions?: unknown })?.questions;
  if (!Array.isArray(raw_list)) return null;
  const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : '');
  const questions = raw_list.flatMap((q, i) => {
    const item = (q ?? {}) as Record<string, unknown>;
    const question = text(item['question'], 120);
    const options = (Array.isArray(item['options']) ? item['options'] : []).map((o) => text(o, 80)).filter(Boolean).slice(0, 5);
    const id = text(item['id'], 40).toLowerCase().replace(/[^a-z0-9_-]/g, '') || `q${i + 1}`;
    return question && options.length >= 2 ? [{ id, question, options }] : [];
  }).slice(0, 3);
  return raw_list.length && !questions.length ? null : questions;
}

/**
 * The AI director reads the customer's idea and asks only about what it's missing (0-3 questions): written by AI in
 * the content service (sm/video/director-questions), or, when that isn't there yet, slow or fails, our own check of
 * the brief. No questions means the idea is complete and the videos are made straight away.
 */
export async function directorQuestions(ctx: AuthContext, input: unknown): Promise<{ questions: DirectorQuestion[]; source: 'ai' | 'built_in' }> {
  const data = validate(directorRequestSchema)(input);
  requireSocials(await accountForClient(ctx.db, ctx.userId, data.client_id));
  try {
    const result = await sm<unknown>('sm/video/director-questions', { method: 'POST', body: data, timeoutMs: 20_000 });
    const questions = cleanDirectorQuestions(result);
    if (questions) return { questions, source: 'ai' };
  } catch (error) {
    console.warn('[director] Using our own check of the brief', error instanceof Error ? error.message : error);
  }
  // The business profile says what kind of business it is when the idea doesn't (for answers that fit it).
  const profile = await sm<{ brands?: Brand[] }>(`sm/brands?client_id=${encodeURIComponent(data.client_id)}`, { timeoutMs: 8_000 })
    .then((r) => { const b = r.brands?.find((x) => x.client_id === data.client_id); return [b?.name, b?.description].filter(Boolean).join(' '); })
    .catch(() => '');
  return { questions: missingQuestions(data.brief, profile), source: 'built_in' };
}

/**
 * The content service's recommended plan for a campaign: focus, mix of post types and a calendar. Nothing is
 * created and no allowance is used; the customer approves it first and then sends it with createJob.
 */
export async function planContent(ctx: AuthContext, input: unknown) {
  const data = validate(planRequestSchema)(input);
  requireSocials(await accountForClient(ctx.db, ctx.userId, data.client_id));
  return sm<PlanResult>('sm/plan', { method: 'POST', body: data });
}

/** Ask the content service to check Social Planner now for this campaign's posts (it also checks every 15 minutes). */
export async function syncPublishStatus(ctx: AuthContext, input: unknown) {
  const data = validate(z.object({ job_id: z.string().regex(/^[A-Za-z0-9_-]{3,100}$/) }))(input);
  await jobForAccount(ctx.db, ctx.userId, data.job_id);
  return sm<{ ok?: boolean }>('sm/publish/sync', { method: 'POST', body: { job_id: data.job_id } });
}

export async function listJobs(ctx: AuthContext, input: unknown) {
  const data = validate(z.object({ client_id: clientIdSchema }))(input);
  const account = await accountForClient(ctx.db, ctx.userId, data.client_id);
  const result = await sm<{ jobs: Job[] }>(`sm/jobs?client_id=${encodeURIComponent(data.client_id)}&limit=100`);
  return nameUploads(ctx.db, (result.jobs ?? []).filter((j) => j.client_id === data.client_id), account.id);
}

export async function getJob(ctx: AuthContext, input: unknown) {
  const data = validate(z.object({ job_id: z.string().regex(/^[A-Za-z0-9_-]{3,100}$/) }))(input);
  const { result, account } = await jobForAccount(ctx.db, ctx.userId, data.job_id);
  if (result.done) {
    // Only what was actually created counts: failed videos and images are given back.
    // Campaigns finished before images were given back (no images_charged yet) are corrected too.
    // Videos our team is still making (in_production) are being made, so they stay counted.
    const ready = (type: 'image' | 'video') => result.posts.filter((p) => p.type === type && (p.status === 'ready' || (p.status as string) === 'in_production')).length;
    await ctx.db.reservations.updateOne(
      { job_id: data.job_id, sub_account_id: account.id, $or: [{ state: { $in: ['accepted', 'uncertain'] } }, { state: 'done', images_charged: { $exists: false } }] },
      { $set: { state: 'done', charged: ready('video'), images_charged: ready('image') } },
    );
  }
  // Videos made by our team: the production overview (each stage, how far it has got, when it'll be ready).
  const production = await productionForJob(ctx.db, data.job_id);
  if (!production) return result;
  // The app shows a video our team is making like one still being created (with the agents' progress).
  const posts = result.posts.map((p) => ((p.status as string) === 'in_production' ? { ...p, status: 'generating' as const } : p));
  return { ...result, posts, production };
}

export async function loadGhlAccounts(ctx: AuthContext, input: unknown) {
  const data = validate(z.object({ client_id: clientIdSchema }))(input);
  await accountForClient(ctx.db, ctx.userId, data.client_id, true);
  return (await sm<{ ok: boolean; accounts: GhlAccount[] }>(`sm/ghl-accounts?client_id=${encodeURIComponent(data.client_id)}`)).accounts ?? [];
}

/**
 * Edit (same media with one change) or regenerate a post. Video changes cost real money, so each one
 * uses 1 video from the brand's monthly allowance; image changes are free (like image-only campaigns).
 */
export async function revisePost(ctx: AuthContext, input: unknown) {
  const data = validate(reviseSchema)(input);
  const { result, account } = await jobForAccount(ctx.db, ctx.userId, jobIdFromPostId(data.post_id));
  requireSocials(account);
  const post = result.posts.find((p) => p.post_id === data.post_id);
  if (!post) throw new Error('Post not found in this campaign');
  if (post.type === 'video' && await productionForJob(ctx.db, jobIdFromPostId(data.post_id))) {
    throw new Error('Changes to this video are made by our production team. Reply to your "video is ready" email and we will take care of it.');
  }
  if (post.edit_status === 'editing') throw new Error('This post is already being changed. Please wait until it finishes.');
  if (data.mode === 'edit' && post.status !== 'ready') throw new Error('Only ready posts can be edited. Use Regenerate instead.');
  if (data.mode === 'regenerate' && post.status === 'generating') throw new Error('This post is still being created. Please wait until it finishes.');

  const reservation = post.type === 'video' ? await reserveVideos(ctx.db, withTransaction, ctx.userId, account.id, 1) : null;
  const tag = { kind: 'revise' as const, post_id: data.post_id };
  try {
    const response = await sm<{ ok: boolean; post_id: string; mode: string; status: string }>('sm/post/revise', {
      method: 'POST', body: { post_id: data.post_id, mode: data.mode, ...(data.instruction ? { instruction: data.instruction } : {}) },
    });
    if (reservation) {
      await ctx.db.reservations.updateOne({ id: reservation }, { $set: { ...tag, state: 'done' } });
      await maybeSendContentAlert(ctx.db, account.id);
    }
    return response;
  } catch (error) {
    if (reservation) {
      // A rejected request gives the video back; a timeout may still have been accepted, so it stays counted.
      const uncertain = error instanceof Error && /took too long|Could not reach/.test(error.message);
      await ctx.db.reservations.updateOne({ id: reservation }, { $set: uncertain ? { ...tag, state: 'uncertain' } : { ...tag, state: 'released', charged: 0 } });
    }
    throw error;
  }
}

/** Switch a post to an earlier version; publishing uses the selected one. */
export async function setPostVersion(ctx: AuthContext, input: unknown) {
  const data = validate(versionSchema)(input);
  const { result } = await jobForAccount(ctx.db, ctx.userId, jobIdFromPostId(data.post_id));
  const post = result.posts.find((p) => p.post_id === data.post_id);
  if (!post) throw new Error('Post not found in this campaign');
  if (post.edit_status === 'editing') throw new Error('Please wait until the current change finishes.');
  if (post.versions && !post.versions.some((v) => v.version_id === data.version_id)) throw new Error('That version is no longer available.');
  try {
    return await sm<{ ok: boolean }>('sm/post/version', { method: 'POST', body: { post_id: data.post_id, version_id: data.version_id } });
  } catch (error) {
    if (error instanceof Error && /\b404\b|not found/i.test(error.message)) throw new Error('That version is no longer available.');
    throw error;
  }
}

/** Move a scheduled post to a new time (sm/publish/reschedule updates the Social Planner post). */
export async function reschedulePost(ctx: AuthContext, input: unknown) {
  const data = validate(rescheduleSchema)(input);
  const { result } = await jobForAccount(ctx.db, ctx.userId, data.job_id);
  if (!result.posts.some((p) => p.post_id === data.post_id)) throw new Error('Post does not belong to this campaign');
  if (new Date(data.schedule_at).getTime() < Date.now() + 2 * 60_000) throw new Error('Choose a time at least 5 minutes from now.');
  return sm<PublishResult>('sm/publish/reschedule', { method: 'POST', body: { post_id: data.post_id, schedule_at: data.schedule_at, ...(data.platform ? { platform: data.platform } : {}) } });
}

/** Take a scheduled post off Social Planner (sm/publish/cancel deletes the Social Planner post). */
export async function cancelScheduledPost(ctx: AuthContext, input: unknown) {
  const data = validate(cancelScheduleSchema)(input);
  const { result } = await jobForAccount(ctx.db, ctx.userId, data.job_id);
  if (!result.posts.some((p) => p.post_id === data.post_id)) throw new Error('Post does not belong to this campaign');
  return sm<PublishResult>('sm/publish/cancel', { method: 'POST', body: { post_id: data.post_id, ...(data.platform ? { platform: data.platform } : {}) } });
}

/**
 * How each connected account's published posts performed (sm/insights): likes, comments and shares per post with
 * its time, GHL's 7-day statistics, and a weekday x hour heat map. Used for each business's own best times to post.
 */
export async function insights(ctx: AuthContext, input: unknown) {
  const data = validate(z.object({ client_id: clientIdSchema, days: z.number().int().min(7).max(365).optional() }))(input);
  const account = await accountForClient(ctx.db, ctx.userId, data.client_id);
  return sm<Record<string, unknown>>('sm/insights', { method: 'POST', body: { client_id: data.client_id, days: data.days ?? 90, timezone: account.timezone } });
}

export async function publishPosts(ctx: AuthContext, input: unknown) {
  const data = validate(publishSchema)(input);
  if (!data.job_id) throw new Error('Campaign ID required');
  const { result, account } = await jobForAccount(ctx.db, ctx.userId, data.job_id);
  requireSocials(account);
  if (data.post_ids?.some((postId) => !result.posts.some((p) => p.post_id === postId))) throw new Error('Post does not belong to this campaign');
  const body = data.post_ids ? { ...data, job_id: undefined } : data;
  return sm<PublishResult>('sm/publish', { method: 'POST', body });
}
