import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@/http';
import type { Collections } from '@/lib/db/mongo.server';

// Fake content API and transactions: no network or database.
const { sm } = vi.hoisted(() => ({ sm: vi.fn() }));
vi.mock('@/lib/mavera/sm-api.server', () => ({ smRequest: sm }));
vi.mock('@/lib/db/mongo.server', () => ({ withTransaction: <T>(fn: (s: never) => Promise<T>) => fn(undefined as never) }));
const { revisePost, setPostVersion, uploadReference, createJob, referenceBelongsTo, getJob, planContent, syncPublishStatus, reschedulePost, cancelScheduledPost, insights, readWebsite } = await import('./content');

type Doc = Record<string, any>;
const matches = (doc: Doc, filter: Doc): boolean => Object.entries(filter).every(([k, v]) =>
  k === '$or' ? (v as Doc[]).some((f) => matches(doc, f))
  : v === null ? doc[k] === null || doc[k] === undefined
  : v && typeof v === 'object' && '$in' in v ? (v['$in'] as unknown[]).includes(doc[k])
  : v && typeof v === 'object' && '$exists' in v ? (doc[k] !== undefined) === v['$exists']
  : doc[k] === v);
function collection(rows: Doc[] = []) {
  const apply = (d: Doc, u: Doc) => { Object.assign(d, u['$set'] ?? {}); for (const [k, v] of Object.entries(u['$inc'] ?? {})) d[k] = (d[k] ?? 0) + (v as number); };
  return {
    rows,
    findOne: async (f: Doc) => rows.find((r) => matches(r, f)) ?? null,
    find: (f: Doc) => ({ toArray: async () => rows.filter((r) => matches(r, f)) }),
    findOneAndUpdate: async (f: Doc, u: Doc) => { const d = rows.find((r) => matches(r, f)); if (d) apply(d, u); return d ?? null; },
    insertOne: async (d: Doc) => { rows.push(d); },
    updateOne: async (f: Doc, u: Doc) => { const d = rows.find((r) => matches(r, f)); if (d) apply(d, u); },
  };
}
const account = { id: 'acc-1', agency_id: 'agency', client_id: 'acme', name: 'Acme', timezone: 'Europe/London', monthly_video_limit: 2, created_at: new Date() };
function ctx(memberOf = 'acc-1') {
  const db = {
    subAccounts: collection([{ ...account }]), agencyMemberships: collection(), reservations: collection(), jobs: collection(), tokenCharges: collection(),
    subAccountMemberships: collection([{ sub_account_id: memberOf, user_id: 'me', role: 'member', revoked_at: null }]),
  } as unknown as Collections & { [K in keyof Collections]: Collections[K] & { rows: Doc[] } };
  return { db, userId: 'me', user: { id: 'me', email: 'me@example.com', emailVerified: true } } as AuthContext & { db: typeof db };
}
const job = (posts: Doc[]) => ({ job: { job_id: 'job_1_abc', client_id: 'acme' }, done: true, posts });
/** The content service when creating content: the business profile (filled in unless given), then the new job. */
const contentService = (brand: Doc = { client_id: 'acme', name: 'Acme', description: 'An independent cafe', audience: 'Local families' }) =>
  async (path: string) => (path.startsWith('sm/brands?') ? { brands: [brand] } : { status: 'planning', job_id: 'job_9_new' });
const video = { post_id: 'job_1_abc_p01', type: 'video', status: 'ready' };
const image = { post_id: 'job_1_abc_p02', type: 'image', status: 'ready' };

beforeEach(() => { sm.mockReset(); });

describe('finished campaigns', () => {
  const reservation = (over: Doc = {}) => ({ id: 'r1', sub_account_id: 'acc-1', job_id: 'job_1_abc', requested: 1, charged: 1, images: 2, state: 'accepted', ...over });
  it('counts only the images and videos that were created', async () => {
    const c = ctx();
    c.db.jobs.rows.push({ job_id: 'job_1_abc', sub_account_id: 'acc-1' });
    c.db.reservations.rows.push(reservation());
    sm.mockResolvedValue(job([{ ...video, status: 'failed' }, image, { ...image, post_id: 'job_1_abc_p03', status: 'failed' }]));
    await getJob(c, { job_id: 'job_1_abc' });
    expect(c.db.reservations.rows[0]).toMatchObject({ state: 'done', charged: 0, images_charged: 1 });
  });
  it('gives back the images of a campaign that failed before creating anything, even if it finished earlier', async () => {
    const c = ctx();
    c.db.jobs.rows.push({ job_id: 'job_1_abc', sub_account_id: 'acc-1' });
    c.db.reservations.rows.push(reservation({ state: 'done', charged: 0, images: 1 }));
    sm.mockResolvedValue(job([]));
    await getJob(c, { job_id: 'job_1_abc' });
    expect(c.db.reservations.rows[0]).toMatchObject({ state: 'done', charged: 0, images_charged: 0 });
  });
});

describe('editing and regenerating posts', () => {
  it('sends the change and uses 8 seconds of video tokens for a video', async () => {
    const c = ctx();
    sm.mockImplementation(async (path: string) => (path.startsWith('sm/job?') ? job([video]) : { ok: true, status: 'editing' }));
    await expect(revisePost(c, { post_id: video.post_id, mode: 'edit', instruction: 'Make her jacket red' })).resolves.toMatchObject({ status: 'editing' });
    expect(sm).toHaveBeenLastCalledWith('sm/post/revise', { method: 'POST', body: { post_id: video.post_id, mode: 'edit', instruction: 'Make her jacket red' } });
    expect(c.db.reservations.rows).toEqual([expect.objectContaining({ charged: 1, video_seconds: 8, state: 'done', kind: 'revise', post_id: video.post_id })]);
  });
  it('keeps image changes free', async () => {
    const c = ctx();
    sm.mockImplementation(async (path: string) => (path.startsWith('sm/job?') ? job([image]) : { ok: true }));
    await revisePost(c, { post_id: image.post_id, mode: 'regenerate' });
    expect(c.db.reservations.rows).toEqual([]);
  });
  it('gives the video back when the content service rejects the change', async () => {
    const c = ctx();
    sm.mockImplementation(async (path: string) => { if (path.startsWith('sm/job?')) return job([video]); throw new Error('This post is already being edited'); });
    await expect(revisePost(c, { post_id: video.post_id, mode: 'edit', instruction: 'Brighter' })).rejects.toThrow('already being edited');
    expect(c.db.reservations.rows[0]).toMatchObject({ state: 'released', charged: 0 });
  });
  it('stops when there are not enough tokens left', async () => {
    const c = ctx();
    const month = new Intl.DateTimeFormat('en', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit' }).formatToParts(new Date());
    const key = `${month.find((p) => p.type === 'year')?.value}-${month.find((p) => p.type === 'month')?.value}`;
    c.db.reservations.rows.push({ id: 'r', sub_account_id: 'acc-1', month_key: key, charged: 0, images: 145, state: 'done' });
    sm.mockImplementation(async () => job([video]));
    await expect(revisePost(c, { post_id: video.post_id, mode: 'regenerate' })).rejects.toThrow('Not enough tokens: this needs 320 tokens and 160 are left this month.');
  });
  it('refuses to edit a post that is not ready, and needs a description for edits', async () => {
    const c = ctx();
    sm.mockImplementation(async () => job([{ ...video, status: 'failed' }]));
    await expect(revisePost(c, { post_id: video.post_id, mode: 'edit', instruction: 'x' })).rejects.toThrow('Only ready posts can be edited');
    await expect(revisePost(c, { post_id: video.post_id, mode: 'edit' })).rejects.toThrow('Describe the change you want');
  });
  it('blocks users without access to the brand', async () => {
    const c = ctx('another-account');
    sm.mockImplementation(async () => job([video]));
    await expect(revisePost(c, { post_id: video.post_id, mode: 'regenerate' })).rejects.toThrow('access denied');
    expect(sm).toHaveBeenCalledTimes(1);
  });
});

describe('switching versions', () => {
  it('switches to an existing version and rejects unknown ones', async () => {
    const c = ctx();
    const withVersions = { ...video, versions: [{ version_id: 101, version: 1, source: 'original', instruction: null }] };
    sm.mockImplementation(async (path: string) => (path.startsWith('sm/job?') ? job([withVersions]) : { ok: true }));
    await expect(setPostVersion(c, { post_id: video.post_id, version_id: 101 })).resolves.toEqual({ ok: true });
    await expect(setPostVersion(c, { post_id: video.post_id, version_id: 999 })).rejects.toThrow('no longer available');
  });
});

describe('reference uploads', () => {
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  it('uploads a file for a brand the user can access and returns the stored reference', async () => {
    sm.mockResolvedValue({ ok: true, reference: { url: 'https://x.supabase.co/storage/v1/object/public/sm-media/refs/acme/1_a.png', mime_type: 'image/png', name: 'a.png', size: 72 } });
    await expect(uploadReference(ctx(), 'acme', { file_name: 'a.png', mime_type: 'image/png', data: png })).resolves.toMatchObject({ name: 'a.png' });
    expect(sm).toHaveBeenCalledWith('sm/reference', { method: 'POST', body: { client_id: 'acme', file_name: 'a.png', mime_type: 'image/png', data: png } });
  });
  it('refuses other file types, files over 10 MB and brands the user cannot access', async () => {
    await expect(uploadReference(ctx(), 'acme', { file_name: 'a.gif', mime_type: 'image/gif', data: png })).rejects.toThrow(/PNG, JPEG, WEBP or PDF/);
    const big = 'A'.repeat(Math.ceil((10 * 1024 * 1024 + 10) / 3) * 4);
    await expect(uploadReference(ctx(), 'acme', { file_name: 'big.png', mime_type: 'image/png', data: big })).rejects.toThrow('File is larger than 10 MB');
    await expect(uploadReference(ctx('another-account'), 'acme', { file_name: 'a.png', mime_type: 'image/png', data: png })).rejects.toThrow(/access denied/i);
    expect(sm).not.toHaveBeenCalled();
  });
  it('only accepts references uploaded for the same brand', async () => {
    expect(referenceBelongsTo('https://x.supabase.co/storage/v1/object/public/sm-media/refs/acme/1_a.png', 'acme')).toBe(true);
    expect(referenceBelongsTo('https://x.supabase.co/storage/v1/object/public/sm-media/refs/other-brand/1_a.png', 'acme')).toBe(false);
    expect(referenceBelongsTo('http://x.example/refs/acme/a.png', 'acme')).toBe(false);
    const input = { client_id: 'acme', prompt: 'Coffee in our shop', image_posts: 1, video_posts: 0, references: [{ url: 'https://evil.example/refs/other/a.png', mime_type: 'image/png', name: 'a.png' }] };
    await expect(createJob(ctx(), input)).rejects.toThrow('Attach files uploaded for this business only');
    expect(sm).not.toHaveBeenCalled();
  });
  it('refuses to create content while the business profile is empty, and reserves nothing', async () => {
    const c = ctx();
    sm.mockImplementation(contentService({ client_id: 'acme', name: 'Acme', description: null, audience: null }));
    await expect(createJob(c, { client_id: 'acme', prompt: 'sidsi', image_posts: 1, video_posts: 1 })).rejects.toThrow('Fill in your business profile first');
    expect(sm).not.toHaveBeenCalledWith('sm/create-content', expect.anything());
    expect(c.db.reservations.rows).toEqual([]);
  });
  it('sends references with the content request', async () => {
    sm.mockImplementation(contentService());
    const ref = { url: 'https://x.supabase.co/storage/v1/object/public/sm-media/refs/acme/1_menu.pdf', mime_type: 'application/pdf', name: 'menu.pdf', note: 'our menu' };
    await createJob(ctx(), { client_id: 'acme', prompt: 'Coffee in our shop', image_posts: 1, video_posts: 0, references: [ref] });
    expect(sm).toHaveBeenCalledWith('sm/create-content', { method: 'POST', body: expect.objectContaining({ references: [ref] }) });
  });
});

describe('onboarding plans and publish status', () => {
  const planInput = { client_id: 'acme', goal: 'enquiries', plan_days: 14, start_date: '2026-12-01', image_posts: 10, video_posts: 2, platforms: ['facebook'] };
  it('asks the content service for a plan for a business the user can access, and creates nothing', async () => {
    sm.mockResolvedValue({ focus: 'Enquiries', mix: [], calendar: [] });
    await expect(planContent(ctx(), planInput)).resolves.toMatchObject({ focus: 'Enquiries' });
    expect(sm).toHaveBeenCalledWith('sm/plan', { method: 'POST', body: expect.objectContaining({ goal: 'enquiries', plan_days: 14 }) });
    expect(sm).toHaveBeenCalledTimes(1);
    await expect(planContent(ctx('someone-else'), planInput)).rejects.toThrow();
    await expect(planContent(ctx(), { ...planInput, goal: 'fame' })).rejects.toThrow();
  });
  it('reserves exactly the posts in an approved plan and sends the plan on', async () => {
    sm.mockImplementation(contentService());
    const c = ctx();
    const calendar = [
      { date: '2026-12-01', post_type: 'educational', media: 'image', topic: 'Brunch' },
      { date: '2026-12-03', post_type: 'offer', media: 'video', topic: 'Weekend offer' },
      { date: '2026-12-05', post_type: 'authority', media: 'image', topic: 'Our roasters' },
    ];
    // The counts in the request are ignored: the calendar decides (2 images, 1 video).
    await createJob(c, { client_id: 'acme', prompt: 'Plan', image_posts: 9, video_posts: 0, plan_days: 7, approved_plan: { focus: 'Enquiries', calendar } });
    expect(sm).toHaveBeenCalledWith('sm/create-content', { method: 'POST', body: expect.objectContaining({ image_posts: 2, video_posts: 1, plan_days: 7, approved_plan: { focus: 'Enquiries', calendar } }) });
    expect(c.db.reservations.rows[0]).toMatchObject({ requested: 1, images: 2 });
  });
  it('refreshes publish status only for campaigns the user can access', async () => {
    sm.mockImplementation(async (path: string) => path.startsWith('sm/job?') ? job([image]) : { ok: true });
    await syncPublishStatus(ctx(), { job_id: 'job_1_abc' });
    expect(sm).toHaveBeenCalledWith('sm/publish/sync', { method: 'POST', body: { job_id: 'job_1_abc' } });
    sm.mockClear();
    await expect(syncPublishStatus(ctx('someone-else'), { job_id: 'job_1_abc' })).rejects.toThrow();
    expect(sm).not.toHaveBeenCalledWith('sm/publish/sync', expect.anything());
  });
  it('moves and cancels scheduled posts only in campaigns the user can access', async () => {
    sm.mockImplementation(async (path: string) => path.startsWith('sm/job?') ? job([image]) : { ok: true, posts: [] });
    const at = new Date(Date.now() + 86_400_000).toISOString();
    await reschedulePost(ctx(), { job_id: 'job_1_abc', post_id: image.post_id, schedule_at: at, platform: 'instagram' });
    expect(sm).toHaveBeenCalledWith('sm/publish/reschedule', { method: 'POST', body: { post_id: image.post_id, schedule_at: at, platform: 'instagram' } });
    await cancelScheduledPost(ctx(), { job_id: 'job_1_abc', post_id: image.post_id });
    expect(sm).toHaveBeenCalledWith('sm/publish/cancel', { method: 'POST', body: { post_id: image.post_id } });
    sm.mockClear();
    await expect(reschedulePost(ctx('someone-else'), { job_id: 'job_1_abc', post_id: image.post_id, schedule_at: at })).rejects.toThrow();
    await expect(cancelScheduledPost(ctx(), { job_id: 'job_1_abc', post_id: 'job_9_xyz_p01' })).rejects.toThrow('does not belong');
    await expect(reschedulePost(ctx(), { job_id: 'job_1_abc', post_id: image.post_id, schedule_at: new Date().toISOString() })).rejects.toThrow('5 minutes');
    expect(sm).not.toHaveBeenCalledWith('sm/publish/reschedule', expect.anything());
    expect(sm).not.toHaveBeenCalledWith('sm/publish/cancel', expect.anything());
  });
  it('reads insights for businesses the user can access, in the business timezone', async () => {
    sm.mockResolvedValue({ ok: true, accounts: [] });
    await insights(ctx(), { client_id: 'acme' });
    expect(sm).toHaveBeenCalledWith('sm/insights', { method: 'POST', body: { client_id: 'acme', days: 90, timezone: 'Europe/London' } });
    sm.mockClear();
    await expect(insights(ctx('someone-else'), { client_id: 'acme' })).rejects.toThrow();
    expect(sm).not.toHaveBeenCalled();
  });
});

describe('reading a business website', () => {
  beforeEach(() => sm.mockReset());
  const admin = () => { const c = ctx(); c.db.subAccountMemberships.rows[0]!['role'] = 'admin'; return c; };

  it('asks the content service to read the website and keeps only profile fields', async () => {
    sm.mockResolvedValue({ profile: {
      description: '  An independent cafe in Leeds. ', audience: 'Local families', tone: 'Warm', colours: 'Green, cream',
      logo_url: 'https://acme.example/logo.png', name: 'Something else', client_id: 'other', ghl_token: 'secret', rules: '',
    } });
    const r = await readWebsite(admin(), { client_id: 'acme', website: 'https://acme.example' });
    expect(sm).toHaveBeenCalledWith('sm/brand-from-website', { method: 'POST', body: { client_id: 'acme', website: 'https://acme.example' } });
    expect(r.profile).toEqual({ description: 'An independent cafe in Leeds.', audience: 'Local families', tone: 'Warm', colours: 'Green, cream', logo_url: 'https://acme.example/logo.png' });
  });

  it('drops a logo that is not a public https link and cuts long text to the profile limits', async () => {
    sm.mockResolvedValue({ profile: { description: 'x'.repeat(5000), logo_url: 'javascript:alert(1)' } });
    const r = await readWebsite(admin(), { client_id: 'acme', website: 'https://acme.example' });
    expect(r.profile).toEqual({ description: 'x'.repeat(1000) });
  });

  it('needs a web address and a business admin', async () => {
    await expect(readWebsite(admin(), { client_id: 'acme', website: 'acme' })).rejects.toThrow('Enter a website address');
    await expect(readWebsite(ctx(), { client_id: 'acme', website: 'https://acme.example' })).rejects.toThrow();
    expect(sm).not.toHaveBeenCalled();
  });
});

describe('plans without Socials', () => {
  beforeEach(() => sm.mockReset());
  it('refuses to create or plan content for a business on Solo only, and sends nothing to the content service', async () => {
    const c = ctx();
    c.db.subAccounts.rows[0]!['products'] = ['front_desk'];
    await expect(createJob(c, { client_id: 'acme', prompt: 'Weekend brunch', image_posts: 1, video_posts: 0 })).rejects.toThrow('does not include Socials');
    await expect(planContent(c, { client_id: 'acme', goal: 'sales', plan_days: 7, start_date: '2026-12-02', image_posts: 1, video_posts: 0, prompt: 'Brunch' })).rejects.toThrow('does not include Socials');
    expect(sm).not.toHaveBeenCalled();
    expect(c.db.reservations.rows).toEqual([]);
  });
});
