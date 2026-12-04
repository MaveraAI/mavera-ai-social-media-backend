import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@/http';

const { sm, account, job } = vi.hoisted(() => ({
  sm: vi.fn(),
  account: { value: { id: 'acc-1', client_id: 'bloom', products: ['socials'] } as Record<string, unknown> },
  job: { posts: [{ post_id: 'job_1_p01', type: 'image', status: 'ready' }] as Record<string, unknown>[] },
}));
vi.mock('@/lib/mavera/sm-api.server', () => ({ smRequest: sm }));
vi.mock('@/lib/mavera/tenant.server', async (orig) => ({ ...(await orig<object>()), accountForClient: vi.fn(async () => account.value) }));
vi.mock('@/services/content', async (orig) => ({
  ...(await orig<object>()),
  jobForAccount: vi.fn(async () => ({ result: { job: { job_id: 'job_1', client_id: 'bloom' }, posts: job.posts, done: true }, account: account.value })),
}));
process.env['BETTER_AUTH_SECRET'] ??= 'test-secret';
const { createOwnPost, ownUploadUrl, savePostCaptions, uploadToken, uploadTokenValid } = await import('./own-content');

const jobsUpdate = vi.fn(async () => ({}));
const ctx = { db: { jobs: { updateOne: jobsUpdate } }, userId: 'u1', user: {} } as unknown as AuthContext;
const media = 'https://storage.example/media/abc123.mp4';
beforeEach(() => { sm.mockReset(); account.value = { id: 'acc-1', client_id: 'bloom', products: ['socials'] }; });

describe('uploading your own content', () => {
  it('gets an upload link for the business, with a token for that file, and checks type and size', async () => {
    sm.mockResolvedValue({ upload_url: 'https://storage.example/put?sig=1', method: 'PUT', headers: { 'Content-Type': 'video/mp4' }, media_url: media, kind: 'video', expires_in_seconds: 7200 });
    const r = await ownUploadUrl(ctx, 'bloom', { file_name: 'launch.mp4', mime_type: 'video/mp4', size_bytes: 1000 });
    expect(r).toMatchObject({ upload_url: 'https://storage.example/put?sig=1', method: 'PUT', headers: { 'Content-Type': 'video/mp4' }, media_url: media });
    expect(uploadTokenValid(r.upload_token, 'bloom', media)).toBe(true);
    expect(sm).toHaveBeenCalledWith('sm/media/upload-url', { method: 'POST', body: { client_id: 'bloom', mime_type: 'video/mp4', size_bytes: 1000 } });
    await expect(ownUploadUrl(ctx, 'bloom', { file_name: 'a.gif', mime_type: 'image/gif', size_bytes: 10 })).rejects.toThrow(/JPG, PNG or WebP/);
    await expect(ownUploadUrl(ctx, 'bloom', { file_name: 'a.jpg', mime_type: 'image/jpeg', size_bytes: 11 * 1024 * 1024 })).rejects.toThrow(/too big/);
  });
  it("refuses a link of the wrong kind, and says plainly when the content service can't do it", async () => {
    sm.mockResolvedValue({ upload_url: 'https://x', media_url: media, kind: 'image' });
    await expect(ownUploadUrl(ctx, 'bloom', { file_name: 'a.mp4', mime_type: 'video/mp4', size_bytes: 10 })).rejects.toThrow(/upload link/);
    sm.mockRejectedValue(new Error('Content API error 404'));
    await expect(ownUploadUrl(ctx, 'bloom', { file_name: 'a.mp4', mime_type: 'video/mp4', size_bytes: 10 })).rejects.toThrow(/isn't switched on yet/);
    sm.mockRejectedValue(new Error('Content API error 413'));
    await expect(ownUploadUrl(ctx, 'bloom', { file_name: 'a.mp4', mime_type: 'video/mp4', size_bytes: 10 })).rejects.toThrow(/too big/);
  });
  it('makes a post from the uploaded file with captions per platform', async () => {
    sm.mockResolvedValue({ ok: true, job_id: 'job_9', post_id: 'job_9_p01', post: {} });
    const r = await createOwnPost(ctx, 'bloom', {
      type: 'video', media_url: media, upload_token: uploadToken('bloom', media), title: 'Brunch', caption: 'Brunch is back', hashtags: ['brunch', '#bloom'], platforms: ['instagram', 'tiktok'],
      platform_text: { tiktok: { caption: 'POV: brunch', hashtags: ['brunchtok'] } },
    });
    expect(r).toEqual({ job_id: 'job_9', post_id: 'job_9_p01' });
    // The content service keeps the name on the post only, so it's saved with the campaign for the lists.
    expect(jobsUpdate).toHaveBeenCalledWith({ job_id: 'job_9' }, expect.objectContaining({ $set: { name: 'Brunch' } }), { upsert: true });
    expect(sm).toHaveBeenCalledWith('sm/post/create-from-upload', { method: 'POST', body: {
      client_id: 'bloom', media_url: media, caption: 'Brunch is back', hashtags: ['#brunch', '#bloom'], platforms: ['instagram', 'tiktok'], title: 'Brunch',
      platform_text: { tiktok: { caption: 'POV: brunch', hashtags: ['#brunchtok'] } },
    } });
  });
  it("won't use a file uploaded for another business, an old upload, or Socials without the plan", async () => {
    const base = { type: 'image', media_url: media, caption: '', hashtags: [], platforms: ['instagram'] };
    await expect(createOwnPost(ctx, 'bloom', { ...base, upload_token: uploadToken('other', media) })).rejects.toThrow(/Upload the file/);
    await expect(createOwnPost(ctx, 'bloom', { ...base, upload_token: uploadToken('bloom', media, Date.now() - 4 * 3600_000) })).rejects.toThrow(/Upload the file/);
    await expect(createOwnPost(ctx, 'bloom', { ...base, upload_token: 'nonsense' })).rejects.toThrow(/Upload the file/);
    account.value = { ...account.value, products: ['front_desk'] };
    await expect(createOwnPost(ctx, 'bloom', { ...base, upload_token: uploadToken('bloom', media) })).rejects.toThrow(/does not include Socials/);
    expect(sm).not.toHaveBeenCalled();
  });
});

describe('captions per platform', () => {
  it('saves each platform’s own text for a post of this business, with the over-the-limit notes', async () => {
    sm.mockResolvedValue({ ok: true, warnings: [{ platform: 'x', message: 'X text is over 280 characters' }] });
    const r = await savePostCaptions(ctx, 'job_1_p01', { platform_text: { x: { caption: 'Short one' }, linkedin: null } });
    expect(sm).toHaveBeenCalledWith('sm/post/platform-text', { method: 'POST', body: { post_id: 'job_1_p01', platform_text: { x: { caption: 'Short one' }, linkedin: null } } });
    expect(r).toEqual({ ok: true, warnings: ['X text is over 280 characters'] });
  });
  it('checks the post, the hashtags and that something changed', async () => {
    await expect(savePostCaptions(ctx, 'job_1_p02', { platform_text: { x: { caption: 'x' } } })).rejects.toThrow(/Post not found/);
    await expect(savePostCaptions(ctx, 'job_1_p01', { platform_text: { x: { hashtags: ['no spaces allowed'] } } })).rejects.toThrow(/letters, numbers and _/);
    await expect(savePostCaptions(ctx, 'job_1_p01', { platform_text: {} })).rejects.toThrow(/Nothing to save/);
  });
});
