// Managed videos: for businesses an agency admin has switched on, campaign videos are made by our production team
// instead of the content service. The content service only keeps a place for each video (managed_videos: true, no
// generation and no cost); we keep the production record here, email the team the brief, and the team updates each
// stage on the production page. When the finished video is attached (sm/post/attach-video) the post becomes ready
// and the customer is emailed.
import type { AuthContext } from '@/http';
import { primaryFrontendUrl } from '@/config';
import type { Collections, ProductionDoc } from '@/lib/db/mongo.server';
import { renderEmail } from '@/lib/email-template.server';
import { sendMail, type Mail } from '@/lib/mail.server';
import { onboardingViaN8n, sendOnboardingEmail } from '@/lib/onboarding-mail.server';
import { CUSTOMER_EMAIL_SENDER, sendCustomerEmail } from '@/lib/customer-mail.server';
import { smRequest as sm } from '@/lib/mavera/sm-api.server';
import { label, validate, type Post } from '@/lib/mavera/sm-shared';
import { accountById, iso, requireAgency } from '@/lib/mavera/tenant.server';
import { DEFAULT_AGENTS, DEFAULT_VIDEO_SECONDS, monthKey, videoRate, videoTokens } from '@/lib/mavera/tenant-shared';
import { videoDuration } from '@/lib/video-duration.server';
import {
  PRODUCTION_HOURS, freshStages, uploadProgressSchema, managedVideosSchema, productionReadySchema, stageUpdateSchema,
  type ProductionRequest, type ProductionTask, type ProductionView, type ReadyEmailDraft,
} from '@/lib/mavera/production-shared';
import { z } from 'zod';

/**
 * Sends through the same n8n email flow as the onboarding email (from maverick@mavera.ai as "Mavera AI") when it is
 * set up (ONBOARDING_EMAIL_WEBHOOK_URL), otherwise through Resend. Never throws.
 */
export async function deliver(mail: Mail & { html: string }): Promise<boolean> {
  if (onboardingViaN8n()) {
    if (await sendOnboardingEmail({ to: mail.to, subject: mail.subject, html: mail.html }).catch(() => false)) return true;
  }
  return sendMail(mail).catch(() => false);
}


const emailList = (value: string) => value.split(',').map((e) => e.trim()).filter(Boolean);
/**
 * Who hears about new video requests: the production team (PRODUCTION_TEAM_EMAIL overrides aiproducer@mavera.ai) and
 * the people copied in (PRODUCTION_TEAM_COPY_TO overrides janelle@mavera.ai; empty = nobody). Each gets one email.
 */
export const productionTeamEmails = () => [...new Set([
  ...emailList(process.env['PRODUCTION_TEAM_EMAIL'] || 'aiproducer@mavera.ai'),
  ...emailList(process.env['PRODUCTION_TEAM_COPY_TO'] ?? 'janelle@mavera.ai'),
].map((e) => e.toLowerCase()))];

const idSchema = z.string().uuid('Video request not found');

export function toView(doc: ProductionDoc): ProductionView {
  return {
    id: doc.id, job_id: doc.job_id, videos: doc.videos, status: doc.status,
    created_at: iso(doc.created_at)!, due_at: iso(doc.due_at)!, ready_at: iso(doc.ready_at),
    stages: doc.stages.map((s) => ({ id: s.id, progress: s.progress, started_at: iso(s.started_at), done_at: iso(s.done_at) })),
    upload: doc.status === 'in_production' && doc.upload ? { percent: doc.upload.percent, updated_at: iso(doc.upload.updated_at)! } : null,
  };
}
export function toTask(doc: ProductionDoc): ProductionTask {
  return {
    ...toView(doc), client_id: doc.client_id, business: doc.business, brief: doc.brief, direction: doc.direction,
    platforms: doc.platforms, requested_by: doc.requested_by, video_urls: doc.video_urls, request: doc.request ?? null,
    notification: doc.notification ? { sent_at: iso(doc.notification.sent_at)!, to: doc.notification.to, failed: doc.notification.failed, subject: doc.notification.subject } : null,
    video_durations: Array.from({ length: doc.videos }, (_, i) => doc.video_durations?.[i] ?? null),
    token_charges: doc.token_charges ?? null,
  };
}

const PROFILE_LABELS: Record<string, string> = {
  description: 'What they do', audience: 'Who it is for', tone: 'Tone of voice', colours: 'Brand colours', website: 'Website',
  language: 'Language', rules: 'Rules', logo_url: 'Logo', timezone: 'Time zone', video_finish: 'Video finish', music_url: 'Music', subtitles: 'Subtitles',
};
const platformList = (list: string[]) => list.map(label).join(', ');
type Value = string | number | null | undefined | false;
const rows = (pairs: [string, Value][]) =>
  pairs.filter((x): x is [string, string | number] => x[1] !== null && x[1] !== undefined && x[1] !== false && x[1] !== '').map(([k, v]) => [k, String(v)] as [string, string]);

/**
 * The team's email about a new video request: everything the customer asked for (the whole brief, how many videos
 * and images, platforms, dates, settings, reference files, the approved plan, the AI director's choices), who asked,
 * the business profile and the deadline.
 */
export function newRequestEmail(doc: Pick<ProductionDoc, 'business' | 'client_id' | 'job_id' | 'brief' | 'direction' | 'videos' | 'platforms' | 'due_at' | 'requested_by' | 'request'>, url: string) {
  const r = doc.request;
  const plural = doc.videos === 1 ? 'video' : 'videos';
  const due = doc.due_at.toLocaleString('en-GB', { timeZone: 'Europe/London', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const images = r?.images ?? 0;
  const imageWord = images === 1 ? 'image' : 'images';
  return renderEmail({
    subject: `New video request: ${doc.business} (${doc.videos} ${plural}${images ? `, ${images} ${imageWord}` : ''})`,
    preheader: `Due ${due}. The whole brief and everything they chose are inside.`,
    eyebrow: 'New video request',
    title: `${doc.business} needs ${doc.videos} ${plural}`,
    intro: `Ready by **${due}** (UK time, ${PRODUCTION_HOURS} hours from now). The customer sees the production overview, so update each stage as it's done.${images ? ` The ${images} ${imageWord} in this campaign are made by the AI as usual.` : ''}`,
    card: { label: 'The whole brief', subtitle: doc.brief },
    sections: [
      { heading: 'What they asked for', rows: rows([
        ['Videos', doc.videos], ['Images', images],
        ['Platforms', platformList(doc.platforms) || "Not chosen (the business profile's platforms)"],
        ['Posts start', r?.start_date], ['Spread over', r?.plan_days ? `${r.plan_days} days` : null],
        ['Video length', r?.video_seconds === 30 ? 'About 30 seconds' : 'About 8 seconds (standard)'],
        ['Video style', r?.video_provider === 'claude' ? 'Animated explainer (Claude)' : r?.video_provider ? 'Standard (Gemini)' : null],
        ['Image shape', images ? r?.image_aspect_ratio : null],
        ['Agents', `${r?.agents ?? DEFAULT_AGENTS} (${videoRate(r?.agents)} tokens a second of video)`],
      ]) },
      { heading: "The AI director's choices", rows: Object.entries(doc.direction ?? {}).map(([q, a]) => [q, a] as [string, string]) },
      { heading: 'Reference files', rows: (r?.references ?? []).map((f) => [f.name, f.note ? `${f.url}\n${f.note}` : f.url] as [string, string]) },
      { heading: r?.plan ? `Approved plan: ${r.plan.focus}`.slice(0, 200) : 'Approved plan', rows: (r?.plan?.calendar ?? []).map((row) => [
        `${row.date} · ${row.media}`, [row.post_type, row.topic, row.platforms?.length ? platformList(row.platforms) : null].filter(Boolean).join(' · '),
      ] as [string, string]) },
      { heading: 'Who asked', rows: rows([['Name', r?.requester_name], ['Email', doc.requested_by], ['Business', doc.business], ['Business ID', doc.client_id], ['Campaign ID', doc.job_id]]) },
      { heading: 'Business profile', rows: rows(Object.entries(r?.profile ?? {}).map(([k, v]) => [PROFILE_LABELS[k] ?? k, v] as [string, Value])) },
    ],
    button: { label: 'Open the production page', url },
    smallPrint: 'You get this email for every video request from a business with managed videos.',
  });
}

/** The customer's email when their video goes into production: how long it takes and when it'll be ready. */
export function inProductionEmail(business: string, videos: number, due: Date, timezone: string, url: string) {
  const plural = videos === 1 ? 'video' : 'videos';
  const when = due.toLocaleString('en-GB', { timeZone: timezone, weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit', hour12: true });
  return renderEmail({
    subject: `Your ${plural} ${videos === 1 ? 'is' : 'are'} in production`,
    preheader: `Estimated delivery: up to ${PRODUCTION_HOURS} hours. Good things take time.`,
    eyebrow: 'Final production underway',
    title: `Your ${plural} ${videos === 1 ? 'is' : 'are'} in production`,
    intro: `Your first previews for **${business}** have landed, and our AI creative team is now taking ${videos === 1 ? 'your video' : 'your videos'} from generated to genuinely worth watching. Good things take time.`,
    card: {
      label: 'Estimated delivery', title: `Up to ${PRODUCTION_HOURS} hours`, subtitle: `Ready by ${when}`,
      ticks: ['Creative Director: campaign planning (1 hour)', 'Scriptwriter: scripts and storytelling (2 hours)', 'Visual Artist: images and scene previews (2 hours)', 'Video Artist: video generation (5 hours)', 'Video Editor & QA: editing and final checks (2 hours)'],
    },
    button: { label: 'See what the AI team is creating', url },
    smallPrint: "You can leave at any time: your progress is saved, and we'll email you again as soon as it's ready.",
  });
}

/** The suggested "video is ready" email the team checks and can edit before it goes. */
export function readyDraft(business: string, videos: number, firstName?: string | null) {
  const plural = videos === 1 ? 'video is' : 'videos are';
  return {
    subject: `Your ${plural} ready`,
    message: `Hi${firstName ? ` ${firstName}` : ''},\n\nGood news: your new ${videos === 1 ? 'video' : 'videos'} for ${business} ${videos === 1 ? 'is' : 'are'} ready. Have a look, then approve and schedule ${videos === 1 ? 'it' : 'them'} when you're happy.\n\nIf you'd like any changes, just reply to this email.\n\nBest regards,\nThe Mavera AI team`,
  };
}

/** The customer's email when the video is ready (the team's edited subject and message, or the suggested ones). */
export function readyEmail(business: string, videos: number, url: string, edited?: { subject: string; message: string }) {
  const plural = videos === 1 ? 'video is' : 'videos are';
  const draft = edited ?? readyDraft(business, videos);
  return renderEmail({
    subject: draft.subject,
    preheader: 'Review it, then approve and schedule it in one click.',
    eyebrow: 'Your content',
    title: `Your ${plural} ready`,
    intro: draft.message,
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
  /** Everything else the customer asked for (images, dates, settings, references, plan) and the business profile. */
  request?: Omit<ProductionRequest, 'requester_name' | 'requester_email'> | undefined;
}) {
  const now = input.now ?? new Date();
  const user = await db.users.findOne({ _id: input.userId }).catch(() => null);
  const doc: ProductionDoc = {
    id: crypto.randomUUID(), job_id: input.jobId, sub_account_id: input.account.id, client_id: input.account.client_id,
    business: input.account.name, brief: input.brief, direction: input.direction && Object.keys(input.direction).length ? input.direction : null,
    videos: input.videos, platforms: input.platforms ?? [], requested_by: user?.email ?? null, status: 'in_production',
    stages: freshStages().map((s) => ({ id: s.id, progress: 0, started_at: null, done_at: null })), video_urls: [],
    created_at: now, due_at: new Date(now.getTime() + PRODUCTION_HOURS * 3_600_000), ready_at: null, updated_at: now,
    request: input.request ? { ...input.request, requester_name: user?.name?.trim() || null, requester_email: user?.email ?? null } : null,
  };
  await db.productions.insertOne(doc);
  const mail = newRequestEmail(doc, `${primaryFrontendUrl()}/production?request=${doc.id}`);
  for (const to of productionTeamEmails()) await deliver({ to, ...mail });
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

/**
 * The customer's quick check (every few seconds while their video is made): only our saved production record, so it
 * never calls the content service. Anyone who can see the business may read it.
 */
export async function productionStatus(ctx: AuthContext, jobId: string) {
  const id = validate(z.string().regex(/^[A-Za-z0-9_-]{3,100}$/))(jobId);
  const doc = await ctx.db.productions.findOne({ job_id: id }, { projection: { _id: 0 } });
  if (!doc) return { production: null };
  await accountById(ctx.db, ctx.userId, doc.sub_account_id);
  return { production: toView(doc) };
}

const savedVideoSchema = z.object({
  index: z.number().int().min(0).max(4),
  video_url: z.string().trim().max(2000).regex(/^https:\/\/\S+$/i, 'Use an https link to the finished video'),
  /** The video's length in seconds as the team's browser read it. */
  duration: z.number().min(0).max(6 * 3600).nullable().optional(),
});
const videoIndexSchema = z.coerce.number().int().min(0).max(4);

/**
 * Keeps a finished video on the request as soon as it's uploaded (or its link added), so it survives a refresh, a
 * closed tab or another team member picking it up. Nothing reaches the customer until Mark Ready.
 */
export async function saveVideo(ctx: AuthContext, id: string, input: unknown) {
  const data = validate(savedVideoSchema)(input);
  const doc = await taskFor(ctx, id);
  if (doc.status === 'ready') throw new Error('This video is already ready');
  if (data.index >= doc.videos) throw new Error('This request has fewer videos');
  const video_urls = Array.from({ length: doc.videos }, (_, i) => (i === data.index ? data.video_url : doc.video_urls[i] ?? ''));
  const video_durations = Array.from({ length: doc.videos }, (_, i) => (i === data.index ? data.duration ?? null : doc.video_durations?.[i] ?? null));
  await ctx.db.productions.updateOne({ id: doc.id }, { $set: { video_urls, video_durations, updated_at: new Date() } });
  return toTask({ ...doc, video_urls, video_durations });
}

/** Removes a saved video before it's marked ready, so another one can be uploaded in its place. */
export async function removeVideo(ctx: AuthContext, id: string, index: unknown) {
  const i = validate(videoIndexSchema)(index);
  const doc = await taskFor(ctx, id);
  if (doc.status === 'ready') throw new Error('This video is already with the customer, so it can no longer be removed here');
  const video_urls = Array.from({ length: doc.videos }, (_, j) => (j === i ? '' : doc.video_urls[j] ?? ''));
  const video_durations = Array.from({ length: doc.videos }, (_, j) => (j === i ? null : doc.video_durations?.[j] ?? null));
  await ctx.db.productions.updateOne({ id: doc.id }, { $set: { video_urls, video_durations, upload: null, updated_at: new Date() } });
  return toTask({ ...doc, video_urls, video_durations, upload: null });
}

/** The team's browser reports how far the finished video's upload has got, so the customer sees it live. */
export async function reportUploadProgress(ctx: AuthContext, id: string, input: unknown) {
  const data = validate(uploadProgressSchema)(input);
  const doc = await taskFor(ctx, id);
  if (doc.status === 'ready') return { ok: true as const };
  await ctx.db.productions.updateOne({ id: doc.id }, { $set: { upload: { percent: data.percent, updated_at: new Date() } } });
  return { ok: true as const };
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
  await ctx.db.productions.updateOne({ id: doc.id }, { $set: { stages, status: 'ready', ready_at: now, video_urls: data.video_urls, updated_at: now, upload: null } });
  // Tokens: the agents' rate (20, 40 or 60) for each second of each video, taken once (marking ready again never charges twice).
  const token_charges = await chargeVideos(ctx.db, doc, data.video_urls, data.durations ?? doc.video_durations ?? [], now).catch((error: unknown) => {
    console.error('[production] Could not charge tokens for', doc.id, error instanceof Error ? error.message : error);
    return null;
  });
  // Email the customer and save who got it, so the page can show it was delivered.
  const notification = await emailCustomer(ctx.db, doc, data.email).catch((error: unknown) => {
    console.warn('[production] Could not email the customer', error instanceof Error ? error.message : error);
    return { sent_at: new Date(), to: [] as string[], failed: ['(no recipients reached)'], subject: data.email?.subject ?? '' };
  });
  await ctx.db.productions.updateOne({ id: doc.id }, { $set: { notification } });
  return toTask({ ...doc, stages, status: 'ready', ready_at: now, video_urls: data.video_urls, updated_at: now, notification, token_charges });
}

/**
 * Takes the tokens for a managed video's delivery: the agents' rate a second (20, 40 or 60) of each video, its length read from the file itself,
 * else from the team's browser, else the length the customer asked for. One row per video (id video:<id>:<index>),
 * so it's never charged twice. Delivered even if it takes the balance below zero.
 */
export async function chargeVideos(db: Collections, doc: ProductionDoc, urls: string[], reported: (number | null | undefined)[], now = new Date(), measure = videoDuration) {
  const account = await db.subAccounts.findOne({ id: doc.sub_account_id });
  const month = monthKey(now, account?.timezone ?? 'Europe/London');
  const charges: { index: number; seconds: number; tokens: number }[] = [];
  for (const [index, url] of urls.entries()) {
    const id = `video:${doc.id}:${index}`;
    const existing = await db.tokenCharges.findOne({ id });
    if (existing) { charges.push({ index, seconds: existing.seconds ?? 0, tokens: existing.tokens }); continue; }
    const fromFile = await measure(url);
    const fromBrowser = reported[index];
    const asked = doc.request?.video_seconds;
    const [raw, source] = fromFile ? [fromFile, 'file' as const]
      : fromBrowser ? [fromBrowser, 'browser' as const]
        : asked ? [asked, 'request' as const] : [DEFAULT_VIDEO_SECONDS, 'default' as const];
    const seconds = Math.max(1, Math.floor(raw));
    const tokens = videoTokens(seconds, videoRate(doc.request?.agents));
    const name = urls.length > 1 ? `Video ${index + 1}` : 'Video';
    await db.tokenCharges.updateOne({ id }, {
      $setOnInsert: {
        id, sub_account_id: doc.sub_account_id, month_key: month, kind: 'video', tokens, seconds, source,
        label: `${name} delivered (${seconds} s)`, production_id: doc.id, job_id: doc.job_id, video_index: index, created_at: now,
      },
    }, { upsert: true });
    charges.push({ index, seconds, tokens });
  }
  await db.productions.updateOne({ id: doc.id }, { $set: { token_charges: charges } });
  return charges;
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

/** Who gets a copy of every video-ready email (like CC). */
export const copyTo = () => (process.env['CUSTOMER_EMAIL_COPY_TO'] ?? 'maverick@mavera.ai').split(',').map((e) => e.trim()).filter(Boolean);

/** The person who asked for the video, and the business's admins. */
async function customerRecipients(db: Collections, doc: ProductionDoc) {
  // The customer: the business's own admins (or, if it has none, its members). Mavera team logins (agency admins)
  // are left out, so a video requested by the team on a customer's behalf still goes to the customer.
  const account = await db.subAccounts.findOne({ id: doc.sub_account_id });
  const team = new Set(account ? (await db.agencyMemberships.find({ agency_id: account.agency_id, role: 'admin' }).toArray()).map((m) => m.user_id) : []);
  const people = (await db.subAccountMemberships.find({ sub_account_id: doc.sub_account_id, revoked_at: null }).toArray()).filter((m) => !team.has(m.user_id));
  const chosen = people.some((m) => m.role === 'admin') ? people.filter((m) => m.role === 'admin') : people;
  const users = chosen.length ? await db.users.find({ _id: { $in: chosen.map((m) => m.user_id) } }).toArray() : [];
  const emails = users.map((u) => u.email).filter((e): e is string => !!e);
  // The person who asked, if they are one of the business's own people (not the Mavera team).
  const requesterIsCustomer = !!doc.requested_by && people.length > 0 && (await db.users.find({ _id: { $in: people.map((m) => m.user_id) } }).toArray()).some((u) => u.email === doc.requested_by);
  const to = [...new Set([...(requesterIsCustomer ? [doc.requested_by!] : []), ...emails])];
  const firstOf = (u?: { name?: string | null }) => u?.name?.trim().split(/\s+/)[0] || null;
  const first = firstOf(users.find((u) => u.email === to[0])) ?? firstOf(users[0]);
  return { to, first };
}

/** Sends the ready email (edited or suggested) to everyone it should reach, and says who got it. */
async function emailCustomer(db: Collections, doc: ProductionDoc, edited?: { subject: string; message: string }) {
  const { to } = await customerRecipients(db, doc);
  const mail = readyEmail(doc.business, doc.videos, `${primaryFrontendUrl()}/workspace?job=${encodeURIComponent(doc.job_id)}`, edited);

  const sent: string[] = [], failed: string[] = [];
  // From aiproducer@mavera.ai ("Mavera Studio") through n8n's Mavera Socials email flow; the usual flow if that fails.
  const send = async (address: string) => (await sendCustomerEmail({ to: address, subject: mail.subject, html: mail.html })) || deliver({ to: address, ...mail });
  for (const address of to) ((await send(address)) ? sent : failed).push(address);
  // A copy for the team's inbox (like CC): maverick@mavera.ai, or CUSTOMER_EMAIL_COPY_TO (comma-separated, empty = none).
  if (to.length) for (const copy of copyTo().filter((c) => !to.includes(c))) await send(copy);
  return { sent_at: new Date(), to: sent, failed: to.length ? failed : ['(no customer email on file)'], subject: mail.subject };
}

/** The suggested ready email for the team to check and edit: who it goes to, who it's from, subject and message. */
export async function readyEmailDraft(ctx: AuthContext, id: string): Promise<ReadyEmailDraft> {
  const doc = await taskFor(ctx, id);
  const { to, first } = await customerRecipients(ctx.db, doc);
  const draft = readyDraft(doc.business, doc.videos, first);
  const from = CUSTOMER_EMAIL_SENDER;
  return { to, from, cc: to.length ? copyTo().filter((c) => !to.includes(c)) : [], ...draft };
}

/** Agency admins switch managed videos on or off for a business. */
export async function setManagedVideos(ctx: AuthContext, accountId: string, input: unknown) {
  const data = validate(managedVideosSchema)(input);
  const account = await accountById(ctx.db, ctx.userId, accountId);
  await requireAgency(ctx.db, ctx.userId, account.agency_id);
  await ctx.db.subAccounts.updateOne({ id: account.id }, { $set: { managed_videos: data.on } });
  return { ok: true as const, managed_videos: data.on };
}

