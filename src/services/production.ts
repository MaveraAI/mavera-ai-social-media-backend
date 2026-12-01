// Managed videos: for businesses an agency admin has switched on, campaign videos are made by our production team
// instead of the content service. The content service only keeps a place for each video (managed_videos: true, no
// generation and no cost); we keep the production record here, email the team the brief, and the team updates each
// stage on the production page. When the finished video is attached (sm/post/attach-video) the post becomes ready
// and the customer is emailed.
import type { AuthContext } from '@/http';
import { primaryFrontendUrl } from '@/config';
import type { Collections, ProductionDoc } from '@/lib/db/mongo.server';
import { renderEmail } from '@/lib/email-template.server';
import { sendMail } from '@/lib/mail.server';
import { smRequest as sm } from '@/lib/mavera/sm-api.server';
import { validate, type Post } from '@/lib/mavera/sm-shared';
import { accountById, iso, requireAgency } from '@/lib/mavera/tenant.server';
import {
  PRODUCTION_HOURS, freshStages, managedVideosSchema, productionReadySchema, stageUpdateSchema,
  type ProductionTask, type ProductionView,
} from '@/lib/mavera/production-shared';
import { z } from 'zod';

/** Who hears about new video requests (comma-separated; PRODUCTION_TEAM_EMAIL overrides). */
export const productionTeamEmails = () =>
  (process.env['PRODUCTION_TEAM_EMAIL'] || 'solomon@mavera.ai').split(',').map((e) => e.trim()).filter(Boolean);

const idSchema = z.string().uuid('Video request not found');

export function toView(doc: ProductionDoc): ProductionView {
  return {
    id: doc.id, job_id: doc.job_id, videos: doc.videos, status: doc.status,
    created_at: iso(doc.created_at)!, due_at: iso(doc.due_at)!, ready_at: iso(doc.ready_at),
    stages: doc.stages.map((s) => ({ id: s.id, progress: s.progress, started_at: iso(s.started_at), done_at: iso(s.done_at) })),
  };
}
export function toTask(doc: ProductionDoc): ProductionTask {
  return {
    ...toView(doc), client_id: doc.client_id, business: doc.business, brief: doc.brief, direction: doc.direction,
    platforms: doc.platforms, requested_by: doc.requested_by, video_urls: doc.video_urls,
  };
}

/** The team's email about a new video request: the business, the brief, the AI director's choices and the deadline. */
export function newRequestEmail(doc: Pick<ProductionDoc, 'business' | 'brief' | 'direction' | 'videos' | 'platforms' | 'due_at' | 'requested_by'>, url: string) {
  const plural = doc.videos === 1 ? 'video' : 'videos';
  const due = doc.due_at.toLocaleString('en-GB', { timeZone: 'Europe/London', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const direction = Object.entries(doc.direction ?? {}).map(([q, a]) => `${q.replace(/\?$/, '')}: ${a}`);
  return renderEmail({
    subject: `New video request: ${doc.business} (${doc.videos} ${plural})`,
    preheader: `Due ${due}. The brief and the AI director's choices are inside.`,
    eyebrow: 'New video request',
    title: `${doc.business} needs ${doc.videos} ${plural}`,
    intro: `Ready by **${due}** (UK time, ${PRODUCTION_HOURS} hours from now). The customer sees the production overview, so update each stage as it's done.`,
    card: {
      label: 'The brief', subtitle: doc.brief.slice(0, 1500),
      ...(direction.length ? { footerLabel: "The AI director's choices", footerLines: direction } : {}),
      ticks: [`${doc.videos} ${plural}`, ...(doc.platforms.length ? [`For ${doc.platforms.join(', ')}`] : []), ...(doc.requested_by ? [`Requested by ${doc.requested_by}`] : [])],
    },
    button: { label: 'Open the production page', url },
    smallPrint: 'You get this email for every video request from a business with managed videos.',
  });
}

/** The customer's email when the video is ready. */
export function readyEmail(business: string, videos: number, url: string) {
  const plural = videos === 1 ? 'video is' : 'videos are';
  return renderEmail({
    subject: `Your ${plural} ready`,
    preheader: 'Review it, then approve and schedule it in one click.',
    eyebrow: 'Your content',
    title: `Your ${plural} ready`,
    intro: `Our AI agents have finished your new ${videos === 1 ? 'video' : 'videos'} for **${business}**. Have a look, then approve and schedule ${videos === 1 ? 'it' : 'them'} when you're happy.`,
    button: { label: videos === 1 ? 'Review my video' : 'Review my videos', url },
    smallPrint: 'You get this email when a video made for you is ready.',
  });
}

/**
 * Starts production for a campaign that asked for videos (called after the content service accepted it). Saved even
 * when the email fails, so the request always shows on the production page.
 */
export async function startProduction(db: Collections, input: {
  jobId: string; account: { id: string; client_id: string; name: string }; brief: string;
  direction?: Record<string, string> | undefined; videos: number; platforms?: string[] | undefined; userId: string; now?: Date;
}) {
  const now = input.now ?? new Date();
  const user = await db.users.findOne({ _id: input.userId }).catch(() => null);
  const doc: ProductionDoc = {
    id: crypto.randomUUID(), job_id: input.jobId, sub_account_id: input.account.id, client_id: input.account.client_id,
    business: input.account.name, brief: input.brief, direction: input.direction && Object.keys(input.direction).length ? input.direction : null,
    videos: input.videos, platforms: input.platforms ?? [], requested_by: user?.email ?? null, status: 'in_production',
    stages: freshStages().map((s) => ({ id: s.id, progress: 0, started_at: null, done_at: null })), video_urls: [],
    created_at: now, due_at: new Date(now.getTime() + PRODUCTION_HOURS * 3_600_000), ready_at: null, updated_at: now,
  };
  await db.productions.insertOne(doc);
  const mail = newRequestEmail(doc, `${primaryFrontendUrl()}/production?request=${doc.id}`);
  for (const to of productionTeamEmails()) await sendMail({ to, ...mail }).catch(() => false);
  return doc;
}

/** The production overview for a campaign, if its videos are made by the team. */
export async function productionForJob(db: Collections, jobId: string) {
  try {
    const doc = await db.productions.findOne({ job_id: jobId }, { projection: { _id: 0 } });
    return doc ? toView(doc) : null;
  } catch {
    return null;
  }
}

/** A video request the signed-in agency admin may work on. */
async function taskFor(ctx: AuthContext, id: string) {
  const doc = await ctx.db.productions.findOne({ id: validate(idSchema)(id) }, { projection: { _id: 0 } });
  if (!doc) throw new Error('Video request not found');
  const account = await ctx.db.subAccounts.findOne({ id: doc.sub_account_id });
  if (!account) throw new Error('Video request not found');
  await requireAgency(ctx.db, ctx.userId, account.agency_id);
  return doc;
}

/** The production page: requests still in production (soonest due first), then the last 30 finished. */
export async function listProductions(ctx: AuthContext) {
  await requireAgency(ctx.db, ctx.userId);
  const agencies = (await ctx.db.agencyMemberships.find({ user_id: ctx.userId, role: 'admin' }).toArray()).map((m) => m.agency_id);
  const accounts = (await ctx.db.subAccounts.find({ agency_id: { $in: agencies } }, { projection: { id: 1 } }).toArray()).map((a) => a.id);
  const [open, done] = await Promise.all([
    ctx.db.productions.find({ sub_account_id: { $in: accounts }, status: 'in_production' }, { projection: { _id: 0 } }).sort({ due_at: 1 }).limit(200).toArray(),
    ctx.db.productions.find({ sub_account_id: { $in: accounts }, status: 'ready' }, { projection: { _id: 0 } }).sort({ ready_at: -1 }).limit(30).toArray(),
  ]);
  return { requests: [...open, ...done].map(toTask) };
}

/** Sets how far a stage has got (100 = done). The customer sees it the next time their page refreshes. */
export async function updateStage(ctx: AuthContext, id: string, input: unknown) {
  const data = validate(stageUpdateSchema)(input);
  const doc = await taskFor(ctx, id);
  if (doc.status === 'ready') throw new Error('This video is already ready');
  const now = new Date();
  const stages = doc.stages.map((s) => s.id !== data.stage ? s : {
    ...s, progress: data.progress, started_at: s.started_at ?? now, done_at: data.progress >= 100 ? s.done_at ?? now : null,
  });
  await ctx.db.productions.updateOne({ id: doc.id }, { $set: { stages, updated_at: now } });
  return toTask({ ...doc, stages, updated_at: now });
}

/**
 * Attaches the finished videos to the campaign's video posts (in order) through the content service, marks every
 * stage done and emails the customer. Nothing is marked ready if the content service can't take a video.
 */
export async function markReady(ctx: AuthContext, id: string, input: unknown) {
  const data = validate(productionReadySchema)(input);
  const doc = await taskFor(ctx, id);
  if (doc.status === 'ready') throw new Error('This video is already ready');
  const detail = await sm<{ posts?: Post[] }>(`sm/job?job_id=${encodeURIComponent(doc.job_id)}`);
  const waiting = (detail.posts ?? []).filter((p) => p.type === 'video' && p.status !== 'ready');
  if (!waiting.length) throw new Error('This campaign has no videos waiting');
  if (data.video_urls.length !== waiting.length) {
    throw new Error(`This campaign is waiting for ${waiting.length} ${waiting.length === 1 ? 'video' : 'videos'}. Add one link for each.`);
  }
  for (const [i, post] of waiting.entries()) {
    await sm('sm/post/attach-video', { method: 'POST', body: { post_id: post.post_id, video_url: data.video_urls[i] }, timeoutMs: 120_000 })
      .catch((error: unknown) => { throw new Error(`Video ${i + 1} couldn't be attached: ${error instanceof Error ? error.message : 'content service error'}`); });
  }
  const now = new Date();
  const stages = doc.stages.map((s) => ({ ...s, progress: 100, started_at: s.started_at ?? now, done_at: s.done_at ?? now }));
  await ctx.db.productions.updateOne({ id: doc.id }, { $set: { stages, status: 'ready', ready_at: now, video_urls: data.video_urls, updated_at: now } });
  await emailCustomer(ctx.db, doc).catch((error: unknown) => console.warn('[production] Could not email the customer', error instanceof Error ? error.message : error));
  return toTask({ ...doc, stages, status: 'ready', ready_at: now, video_urls: data.video_urls, updated_at: now });
}

const uploadSchema = z.object({
  index: z.number().int().min(0).max(4),
  mime_type: z.enum(['video/mp4', 'video/quicktime', 'video/webm']).optional(),
});

/**
 * Where to upload a finished video (the content service's storage): the browser PUTs the file straight to
 * upload_url with these headers, then the returned video_url is attached with markReady.
 */
export async function videoUploadUrl(ctx: AuthContext, id: string, input: unknown) {
  const data = validate(uploadSchema)(input);
  const doc = await taskFor(ctx, id);
  if (doc.status === 'ready') throw new Error('This video is already ready');
  const detail = await sm<{ posts?: Post[] }>(`sm/job?job_id=${encodeURIComponent(doc.job_id)}`);
  const post = (detail.posts ?? []).filter((p) => p.type === 'video' && p.status !== 'ready')[data.index];
  if (!post) throw new Error('This campaign has no video waiting there');
  const r = await sm<{ upload_url?: string; method?: string; headers?: Record<string, string>; video_url?: string; expires_in_seconds?: number }>(
    'sm/post/video-upload-url', { method: 'POST', body: { post_id: post.post_id, mime_type: data.mime_type ?? 'video/mp4' } });
  if (!r.upload_url || !r.video_url) throw new Error('Could not get an upload link. Please try again.');
  return { upload_url: r.upload_url, method: r.method ?? 'PUT', headers: r.headers ?? { 'Content-Type': data.mime_type ?? 'video/mp4' }, video_url: r.video_url };
}

/** The person who asked for the video, and the business's admins. */
async function emailCustomer(db: Collections, doc: ProductionDoc) {
  const admins = await db.subAccountMemberships.find({ sub_account_id: doc.sub_account_id, role: 'admin', revoked_at: null }).toArray();
  const users = admins.length ? await db.users.find({ _id: { $in: admins.map((a) => a.user_id) } }).toArray() : [];
  const to = [...new Set([doc.requested_by, ...users.map((u) => u.email)].filter((e): e is string => !!e))];
  const mail = readyEmail(doc.business, doc.videos, `${primaryFrontendUrl()}/workspace?job=${encodeURIComponent(doc.job_id)}`);
  for (const address of to) await sendMail({ to: address, ...mail }).catch(() => false);
}

/** Agency admins switch managed videos on or off for a business. */
export async function setManagedVideos(ctx: AuthContext, accountId: string, input: unknown) {
  const data = validate(managedVideosSchema)(input);
  const account = await accountById(ctx.db, ctx.userId, accountId);
  await requireAgency(ctx.db, ctx.userId, account.agency_id);
  await ctx.db.subAccounts.updateOne({ id: account.id }, { $set: { managed_videos: data.on } });
  return { ok: true as const, managed_videos: data.on };
}

