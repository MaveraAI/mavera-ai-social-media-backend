// A business's own content (an image or video uploaded from the customer's computer, scheduled like any AI post), and
// each post's caption and hashtags per platform. The content service keeps the posts and sends them to Social Planner.
import type { AuthContext } from '@/http';
import { smRequest as sm } from '@/lib/mavera/sm-api.server';
import { accountForClient } from '@/lib/mavera/tenant.server';
import { captionsSchema, jobIdFromPostId, ownMediaBelongsTo, ownPostSchema, ownUploadSchema, validate, type Post } from '@/lib/mavera/sm-shared';
import { jobForAccount, requireSocials } from '@/services/content';

/** The content service answers 404 for an endpoint it doesn't have yet: say so plainly instead of "error 404". */
async function call<T>(path: string, body: unknown, what: string): Promise<T> {
  try {
    return await sm<T>(path, { method: 'POST', body });
  } catch (error) {
    if (error instanceof Error && /\b404\b/.test(error.message)) throw new Error(`${what} isn't switched on yet. Please try again later.`);
    throw error;
  }
}

/** A link to upload one file straight to storage, and the address the file will have. */
export async function ownUploadUrl(ctx: AuthContext, clientId: string, input: unknown) {
  const data = validate(ownUploadSchema)({ ...(input as object), client_id: clientId });
  requireSocials(await accountForClient(ctx.db, ctx.userId, data.client_id));
  const r = await call<{ upload_url?: string; method?: string; headers?: Record<string, string>; media_url?: string }>('sm/post/upload-url', data, 'Uploading your own content');
  if (!r.upload_url || !r.media_url || !ownMediaBelongsTo(r.media_url, data.client_id)) throw new Error('Could not get an upload link. Please try again.');
  return { upload_url: r.upload_url, method: r.method ?? 'PUT', headers: r.headers ?? { 'Content-Type': data.mime_type }, media_url: r.media_url };
}

/** Makes a ready post from an uploaded file, with its caption and hashtags (and each platform's own). */
export async function createOwnPost(ctx: AuthContext, clientId: string, input: unknown) {
  const data = validate(ownPostSchema)({ ...(input as object), client_id: clientId });
  requireSocials(await accountForClient(ctx.db, ctx.userId, data.client_id));
  if (!ownMediaBelongsTo(data.media_url, data.client_id)) throw new Error('Upload the file for this business first.');
  const r = await call<{ ok?: boolean; job_id?: string; post_id?: string }>('sm/post/create-own', { ...data, source: 'upload' }, 'Uploading your own content');
  if (!r.job_id || !r.post_id || jobIdFromPostId(r.post_id) !== r.job_id) throw new Error('Your post could not be saved. Please try again.');
  return { job_id: r.job_id, post_id: r.post_id };
}

/** Saves a post's main caption and hashtags and each platform's own (null takes a platform back to the main ones). */
export async function savePostCaptions(ctx: AuthContext, postId: string, input: unknown) {
  const data = validate(captionsSchema)({ ...(input as object), post_id: postId });
  const { result, account } = await jobForAccount(ctx.db, ctx.userId, jobIdFromPostId(data.post_id));
  requireSocials(account);
  const post = result.posts.find((p) => p.post_id === data.post_id);
  if (!post) throw new Error('Post not found in this campaign');
  if (post.edit_status === 'editing') throw new Error('This post is being changed. Please wait until it finishes.');
  if (data.caption === undefined && data.hashtags === undefined && data.platform_captions === undefined) throw new Error('Nothing to save');
  return call<{ ok: boolean; post?: Post }>('sm/post/captions', data, 'Editing captions per platform');
}
