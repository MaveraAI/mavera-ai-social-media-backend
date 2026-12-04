// A business's own content (an image or video uploaded from the customer's computer, scheduled like any AI post), and
// each post's caption and hashtags per platform. The content service keeps the posts and sends them to Social Planner
// (one Social Planner post per platform, each with that platform's own text where it has some).
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { AuthContext } from '@/http';
import { smRequest as sm } from '@/lib/mavera/sm-api.server';
import { accountForClient } from '@/lib/mavera/tenant.server';
import { captionsSchema, jobIdFromPostId, ownMediaKind, ownPostSchema, ownUploadSchema, validate, type Post } from '@/lib/mavera/sm-shared';
import { jobForAccount, requireSocials, saveCampaignName } from '@/services/content';

/** The content service answers 404 for an endpoint it doesn't have yet: say so plainly instead of "error 404". */
async function call<T>(path: string, body: unknown, what: string): Promise<T> {
  try {
    return await sm<T>(path, { method: 'POST', body });
  } catch (error) {
    if (error instanceof Error && /\b404\b/.test(error.message)) throw new Error(`${what} isn't switched on yet. Please try again later.`);
    if (error instanceof Error && /\b413\b/.test(error.message)) throw new Error('The file is too big: images up to 10 MB, videos up to 500 MB.');
    throw error;
  }
}

// ---------- Upload token: proves a file was uploaded for this business (whatever its address looks like) ----------
/** Upload links last 2 hours; the post can be made up to an hour after that. */
const TOKEN_LIFETIME_MS = 3 * 60 * 60 * 1000;
function tokenKey() {
  const key = process.env['BETTER_AUTH_SECRET'] || process.env['SM_API_SECRET'];
  if (!key) throw new Error('Uploads are not configured');
  return key;
}
const sign = (clientId: string, mediaUrl: string, expires: number) =>
  createHmac('sha256', tokenKey()).update(`own-upload\n${clientId}\n${mediaUrl}\n${expires}`).digest('base64url');
export function uploadToken(clientId: string, mediaUrl: string, now = Date.now()) {
  const expires = now + TOKEN_LIFETIME_MS;
  return `${expires}.${sign(clientId, mediaUrl, expires)}`;
}
export function uploadTokenValid(token: string, clientId: string, mediaUrl: string, now = Date.now()) {
  const [exp, mac] = token.split('.');
  const expires = Number(exp);
  if (!mac || !Number.isFinite(expires) || expires < now) return false;
  const want = Buffer.from(sign(clientId, mediaUrl, expires));
  const got = Buffer.from(mac);
  return want.length === got.length && timingSafeEqual(want, got);
}

/** A link to upload one file straight to storage, the address the file will have, and its upload token. */
export async function ownUploadUrl(ctx: AuthContext, clientId: string, input: unknown) {
  const data = validate(ownUploadSchema)({ ...(input as object), client_id: clientId });
  requireSocials(await accountForClient(ctx.db, ctx.userId, data.client_id));
  const r = await call<{ upload_url?: string; method?: string; headers?: Record<string, string>; media_url?: string; kind?: string }>(
    'sm/media/upload-url', { client_id: data.client_id, mime_type: data.mime_type, size_bytes: data.size_bytes }, 'Uploading your own content');
  if (!r.upload_url || !r.media_url || !/^https:\/\//.test(r.media_url) || (r.kind && r.kind !== ownMediaKind(data.mime_type))) {
    throw new Error('Could not get an upload link. Please try again.');
  }
  return {
    upload_url: r.upload_url, method: r.method ?? 'PUT', headers: r.headers ?? { 'Content-Type': data.mime_type },
    media_url: r.media_url, upload_token: uploadToken(data.client_id, r.media_url),
  };
}

/** Makes a ready post from an uploaded file, with its caption and hashtags (and each platform's own). */
export async function createOwnPost(ctx: AuthContext, clientId: string, input: unknown) {
  const data = validate(ownPostSchema)({ ...(input as object), client_id: clientId });
  const account = await accountForClient(ctx.db, ctx.userId, data.client_id);
  requireSocials(account);
  if (!uploadTokenValid(data.upload_token, data.client_id, data.media_url)) throw new Error('Upload the file for this business first (or again, if it was over 2 hours ago).');
  const r = await call<{ ok?: boolean; job_id?: string; post_id?: string }>('sm/post/create-from-upload', {
    client_id: data.client_id, media_url: data.media_url, caption: data.caption, hashtags: data.hashtags, platforms: data.platforms,
    ...(data.title ? { title: data.title } : {}),
    ...(data.platform_text && Object.keys(data.platform_text).length ? { platform_text: data.platform_text } : {}),
  }, 'Uploading your own content');
  if (!r.job_id || !r.post_id || jobIdFromPostId(r.post_id) !== r.job_id) throw new Error('Your post could not be saved. Please try again.');
  // The content service keeps the name on the post only; campaign lists show it from here.
  await saveCampaignName(ctx.db, r.job_id, account.id, data.title?.trim() ?? '').catch((e: unknown) => console.error('saveCampaignName failed', e));
  return { job_id: r.job_id, post_id: r.post_id };
}

/** Saves each platform's own caption and hashtags on a post (null takes a platform back to the main ones). */
export async function savePostCaptions(ctx: AuthContext, postId: string, input: unknown) {
  const data = validate(captionsSchema)({ ...(input as object), post_id: postId });
  const { result, account } = await jobForAccount(ctx.db, ctx.userId, jobIdFromPostId(data.post_id));
  requireSocials(account);
  const post = result.posts.find((p) => p.post_id === data.post_id);
  if (!post) throw new Error('Post not found in this campaign');
  if (post.edit_status === 'editing') throw new Error('This post is being changed. Please wait until it finishes.');
  const r = await call<{ ok?: boolean; post?: Post; warnings?: unknown }>('sm/post/platform-text', { post_id: data.post_id, platform_text: data.platform_text }, 'Editing captions per platform');
  return { ok: r.ok !== false, ...(r.post ? { post: r.post } : {}), warnings: warningTexts(r.warnings) };
}

/** The content service's "over the limit" notes as plain sentences (it shortens the text when publishing). */
function warningTexts(warnings: unknown): string[] {
  if (!Array.isArray(warnings)) return [];
  return warnings.flatMap((w) => {
    if (typeof w === 'string') return [w];
    if (w && typeof w === 'object') {
      const o = w as Record<string, unknown>;
      const text = o['message'] ?? o['warning'] ?? (o['platform'] ? `${String(o['platform'])}: text is over its limit` : null);
      return typeof text === 'string' ? [text] : [];
    }
    return [];
  }).slice(0, 10);
}
