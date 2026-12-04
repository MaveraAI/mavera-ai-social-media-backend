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
const { createOwnPost, ownUploadUrl, savePostCaptions } = await import('./own-content');

const ctx = { db: {}, userId: 'u1', user: {} } as unknown as AuthContext;
const media = 'https://storage.example/uploads/bloom/launch.mp4';
beforeEach(() => { sm.mockReset(); account.value = { id: 'acc-1', client_id: 'bloom', products: ['socials'] }; });

describe('uploading your own content', () => {
  it('gets an upload link for the business, and checks type and size', async () => {
    sm.mockResolvedValue({ upload_url: 'https://storage.example/put?sig=1', media_url: media });
    const r = await ownUploadUrl(ctx, 'bloom', { file_name: 'launch.mp4', mime_type: 'video/mp4', size_bytes: 1000 });
    expect(r).toEqual({ upload_url: 'https://storage.example/put?sig=1', method: 'PUT', headers: { 'Content-Type': 'video/mp4' }, media_url: media });
    expect(sm).toHaveBeenCalledWith('sm/post/upload-url', { method: 'POST', body: { client_id: 'bloom', file_name: 'launch.mp4', mime_type: 'video/mp4', size_bytes: 1000 } });
    await expect(ownUploadUrl(ctx, 'bloom', { file_name: 'a.gif', mime_type: 'image/gif', size_bytes: 10 })).rejects.toThrow(/JPG, PNG or WebP/);
    await expect(ownUploadUrl(ctx, 'bloom', { file_name: 'a.jpg', mime_type: 'image/jpeg', size_bytes: 21 * 1024 * 1024 })).rejects.toThrow(/too big/);
  });
  it("refuses a link that isn't for this business, and says plainly when the content service can't do it yet", async () => {
    sm.mockResolvedValue({ upload_url: 'https://x', media_url: 'https://storage.example/uploads/other/a.mp4' });
    await expect(ownUploadUrl(ctx, 'bloom', { file_name: 'a.mp4', mime_type: 'video/mp4', size_bytes: 10 })).rejects.toThrow(/upload link/);
    sm.mockRejectedValue(new Error('Content API error 404'));
    await expect(ownUploadUrl(ctx, 'bloom', { file_name: 'a.mp4', mime_type: 'video/mp4', size_bytes: 10 })).rejects.toThrow(/isn't switched on yet/);
  });
  it('makes a post from the uploaded file with captions per platform', async () => {
    sm.mockResolvedValue({ ok: true, job_id: 'job_9', post_id: 'job_9_p01' });
    const r = await createOwnPost(ctx, 'bloom', {
      type: 'video', media_url: media, title: 'Brunch', caption: 'Brunch is back', hashtags: ['brunch', '#bloom'], platforms: ['instagram', 'tiktok'],
      platform_captions: { tiktok: { caption: 'POV: brunch', hashtags: ['brunchtok'] } },
    });
    expect(r).toEqual({ job_id: 'job_9', post_id: 'job_9_p01' });
    expect(sm.mock.calls[0]![1].body).toMatchObject({ client_id: 'bloom', source: 'upload', hashtags: ['#brunch', '#bloom'], platform_captions: { tiktok: { hashtags: ['#brunchtok'] } } });
  });
  it("won't use a file from another business, or Socials without the plan", async () => {
    await expect(createOwnPost(ctx, 'bloom', { type: 'image', media_url: 'https://storage.example/uploads/other/a.jpg', caption: '', hashtags: [], platforms: ['instagram'] })).rejects.toThrow(/Upload the file/);
    account.value = { ...account.value, products: ['front_desk'] };
    await expect(createOwnPost(ctx, 'bloom', { type: 'image', media_url: media, caption: '', hashtags: [], platforms: ['instagram'] })).rejects.toThrow(/does not include Socials/);
    expect(sm).not.toHaveBeenCalled();
  });
});

describe('captions per platform', () => {
  it('saves the main caption and each platform’s own, for a post of this business', async () => {
    sm.mockResolvedValue({ ok: true });
    await savePostCaptions(ctx, 'job_1_p01', { caption: 'Main', hashtags: ['#a'], platform_captions: { x: { caption: 'Short one' }, linkedin: null } });
    expect(sm).toHaveBeenCalledWith('sm/post/captions', { method: 'POST', body: { post_id: 'job_1_p01', caption: 'Main', hashtags: ['#a'], platform_captions: { x: { caption: 'Short one' }, linkedin: null } } });
  });
  it('checks the post, the hashtags and that something changed', async () => {
    await expect(savePostCaptions(ctx, 'job_1_p02', { caption: 'x' })).rejects.toThrow(/Post not found/);
    await expect(savePostCaptions(ctx, 'job_1_p01', { hashtags: ['no spaces allowed'] })).rejects.toThrow(/letters, numbers and _/);
    await expect(savePostCaptions(ctx, 'job_1_p01', {})).rejects.toThrow(/Nothing to save/);
  });
});
