import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@/http';
import type { Collections } from '@/lib/db/mongo.server';
import { productionSummary, freshStages, type ProductionView } from '@/lib/mavera/production-shared';

const { sm, sent } = vi.hoisted(() => ({ sm: vi.fn(), sent: [] as { to: string; subject: string; text: string }[] }));
vi.mock('@/lib/mavera/sm-api.server', () => ({ smRequest: sm }));
vi.mock('@/lib/db/mongo.server', () => ({ withTransaction: <T>(fn: (s: never) => Promise<T>) => fn(undefined as never) }));
vi.mock('@/lib/mail.server', () => ({ sendMail: async (m: { to: string; subject: string; text: string }) => { sent.push(m); return true; } }));
// The n8n email flow (the onboarding webhook): off unless a test switches it on.
const { n8n } = vi.hoisted(() => ({ n8n: { on: false, sent: [] as { to: string; subject: string; html: string }[] } }));
// The customer email flow (Mavera Studio): off unless a test switches it on.
const { studio } = vi.hoisted(() => ({ studio: { on: false, sent: [] as { to: string; subject: string; html: string }[] } }));
vi.mock('@/lib/customer-mail.server', () => ({
  CUSTOMER_EMAIL_SENDER: 'Mavera Studio <aiproducer@mavera.ai>',
  sendCustomerEmail: async (m: { to: string; subject: string; html: string }) => { if (!studio.on) return false; studio.sent.push(m); return true; },
}));
vi.mock('@/lib/onboarding-mail.server', () => ({
  onboardingViaN8n: () => n8n.on,
  sendOnboardingEmail: async (m: { to: string; subject: string; html: string }) => { n8n.sent.push(m); return true; },
}));
// The finished video's length as read from the file (null = couldn't read it).
const { fileSeconds } = vi.hoisted(() => ({ fileSeconds: { value: null as number | null } }));
vi.mock('@/lib/video-duration.server', () => ({ videoDuration: async () => fileSeconds.value }));
const { createJob, getJob, revisePost } = await import('./content');
const { chargeVideos, listProductions, markReady, productionStatus, readyEmailDraft, removeVideo, reportUploadProgress, saveVideo, setManagedVideos, updateStage, videoUploadUrl } = await import('./production');

type Doc = Record<string, any>;
const matches = (doc: Doc, f: Doc): boolean => Object.entries(f).every(([k, v]) =>
  k === '$or' ? (v as Doc[]).some((x) => matches(doc, x))
  : v && typeof v === 'object' && '$exists' in v ? (doc[k] !== undefined) === v['$exists']
  : v === null ? doc[k] == null : v && typeof v === 'object' && '$in' in v ? (v['$in'] as unknown[]).includes(doc[k]) : doc[k] === v);
function collection(rows: Doc[] = []) {
  const cursor = (list: Doc[]) => ({ sort: () => cursor(list), limit: () => cursor(list), toArray: async () => list });
  return {
    rows,
    findOne: async (f: Doc) => rows.find((r) => matches(r, f)) ?? null,
    find: (f: Doc) => cursor(rows.filter((r) => matches(r, f))),
    findOneAndUpdate: async (f: Doc, u: Doc) => { const d = rows.find((r) => matches(r, f)); if (d) Object.assign(d, u['$set'] ?? {}); return d ?? null; },
    insertOne: async (d: Doc) => { rows.push(d); },
    updateOne: async (f: Doc, u: Doc, o?: { upsert?: boolean }) => {
      const d = rows.find((r) => matches(r, f));
      if (d) Object.assign(d, u['$set'] ?? {});
      else if (o?.upsert) rows.push({ ...f, ...(u['$setOnInsert'] ?? {}), ...(u['$set'] ?? {}) });
    },
  };
}
const account = { id: 'acc-1', agency_id: 'mavera', client_id: 'bloom', name: 'Bloom Café', timezone: 'Europe/London', monthly_video_limit: 5, monthly_image_limit: 10, managed_videos: true, created_at: new Date() };
function ctx(user = 'owner', agencyAdmin = false) {
  const db = {
    subAccounts: collection([{ ...account }]), reservations: collection(), jobs: collection(), productions: collection(), tokenCharges: collection(),
    agencyMemberships: collection(agencyAdmin ? [{ agency_id: 'mavera', user_id: user, role: 'admin' }] : []),
    subAccountMemberships: collection([{ sub_account_id: 'acc-1', user_id: 'owner', role: 'admin', revoked_at: null }]),
    users: collection([{ _id: 'owner', email: 'owner@bloom.example' }]),
  } as unknown as Collections & { [K in keyof Collections]: Collections[K] & { rows: Doc[] } };
  return { db, userId: user, user: { id: user, email: `${user}@example.com`, emailVerified: true } } as AuthContext & { db: typeof db };
}
const brand = { client_id: 'bloom', name: 'Bloom Café', description: 'Specialty coffee', audience: 'Local commuters' };
const request = { client_id: 'bloom', prompt: 'New pumpkin spice latte', image_posts: 2, video_posts: 1, platforms: ['instagram'], direction: { 'How should the video open?': 'Milk swirling' } };
const production = (over: Doc = {}) => ({
  id: '0b6f1f8e-2b3c-4d5e-8f90-1a2b3c4d5e6f', job_id: 'job_7_new', sub_account_id: 'acc-1', client_id: 'bloom', business: 'Bloom Café',
  brief: 'New pumpkin spice latte', direction: null, videos: 1, platforms: ['instagram'], requested_by: 'owner@bloom.example', status: 'in_production',
  stages: freshStages().map((s) => ({ ...s, started_at: null, done_at: null })), video_urls: [],
  created_at: new Date('2026-12-01T09:00:00Z'), due_at: new Date('2026-12-01T21:00:00Z'), ready_at: null, updated_at: new Date(), ...over,
});

beforeEach(() => { fileSeconds.value = null; sm.mockReset(); sent.length = 0; n8n.on = false; n8n.sent.length = 0; studio.on = false; studio.sent.length = 0; });

describe('managed videos', () => {
  it('asks the content service only to keep a place for the videos, starts production and emails the team the brief', async () => {
    const c = ctx();
    sm.mockImplementation(async (path: string) => (path.startsWith('sm/brands?') ? { brands: [brand] } : { status: 'planning', job_id: 'job_7_new' }));
    await createJob(c, request);
    expect(sm).toHaveBeenCalledWith('sm/create-content', expect.objectContaining({ body: expect.objectContaining({ managed_videos: true, video_posts: 1 }) }));
    const p = c.db.productions.rows[0]!;
    expect(p).toMatchObject({ job_id: 'job_7_new', business: 'Bloom Café', brief: 'New pumpkin spice latte', videos: 1, status: 'in_production', requested_by: 'owner@bloom.example' });
    expect(p['due_at'].getTime() - p['created_at'].getTime()).toBe(12 * 3_600_000);
    // Only the team (and Janelle, copied in) is emailed; the customer sees the production screen on their campaign instead.
    expect(sent.map((m) => m.to)).toEqual(["aiproducer@mavera.ai", "janelle@mavera.ai"]);
    expect(sent[0]!.subject).toBe('New video request: Bloom Café (1 video, 2 images)');
    // Everything the customer asked for, who asked, and the business profile.
    for (const part of ['New pumpkin spice latte', 'How should the video open?: Milk swirling', 'Videos: 1', 'Images: 2', 'Platforms: Instagram',
      'Email: owner@bloom.example', 'Business ID: bloom', 'Campaign ID: job_7_new', 'What they do: Specialty coffee', 'Who it is for: Local commuters']) {
      expect(sent[0]!.text).toContain(part);
    }
    expect(p['request']).toMatchObject({ images: 2, videos: 1, platforms: ['instagram'], requester_email: 'owner@bloom.example', profile: { description: 'Specialty coffee' } });
  });

  it('emails aiproducer@mavera.ai and janelle@mavera.ai through the n8n email flow when it is set up', async () => {
    const c = ctx();
    n8n.on = true;
    sm.mockImplementation(async (path: string) => (path.startsWith('sm/brands?') ? { brands: [brand] } : { status: 'planning', job_id: 'job_7_new' }));
    await createJob(c, request);
    expect(n8n.sent.map((m) => m.to)).toEqual(["aiproducer@mavera.ai", "janelle@mavera.ai"]);
    expect(n8n.sent[0]!.subject).toBe('New video request: Bloom Café (1 video, 2 images)');
    expect(n8n.sent[0]!.html).toContain('New pumpkin spice latte');
    expect(sent).toHaveLength(0);
  });

  it('makes every video by our team unless an agency admin switched it off', async () => {
    const c = ctx();
    delete c.db.subAccounts.rows[0]!['managed_videos'];
    sm.mockImplementation(async (path: string) => (path.startsWith('sm/brands?') ? { brands: [brand] } : { status: 'planning', job_id: 'job_9_new' }));
    await createJob(c, request);
    expect(sm).toHaveBeenCalledWith('sm/create-content', expect.objectContaining({ body: expect.objectContaining({ managed_videos: true }) }));
    expect(c.db.productions.rows).toHaveLength(1);
  });

  it('leaves businesses with managed videos switched off, and image-only campaigns, as they were', async () => {
    const c = ctx();
    c.db.subAccounts.rows[0]!['managed_videos'] = false;
    sm.mockImplementation(async (path: string) => (path.startsWith('sm/brands?') ? { brands: [brand] } : { status: 'planning', job_id: 'job_8_new' }));
    await createJob(c, request);
    c.db.subAccounts.rows[0]!['managed_videos'] = true;
    await createJob(c, { ...request, video_posts: 0 });
    for (const call of sm.mock.calls.filter(([path]) => path === 'sm/create-content')) expect(call[1].body.managed_videos).toBeUndefined();
    expect(c.db.productions.rows).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it('shows the customer the saved production overview with their campaign', async () => {
    const c = ctx();
    c.db.jobs.rows.push({ job_id: 'job_7_new', sub_account_id: 'acc-1' });
    c.db.productions.rows.push(production());
    sm.mockResolvedValue({ job: { job_id: 'job_7_new', client_id: 'bloom' }, done: false, posts: [{ post_id: 'job_7_new_p01', type: 'video', status: 'generating' }] });
    const r = await getJob(c, { job_id: 'job_7_new' }) as { production?: ProductionView };
    expect(r.production).toMatchObject({ status: 'in_production', videos: 1 });
    expect(r.production!.stages.map((s) => s.id)).toEqual(['creative_director', 'scriptwriter', 'visual_artist', 'video_artist', 'editor_qa']);
  });

  it("keeps a video the team is still making counted when the rest of the campaign has finished", async () => {
    const c = ctx();
    c.db.jobs.rows.push({ job_id: 'job_7_new', sub_account_id: 'acc-1' });
    c.db.reservations.rows.push({ id: 'r1', sub_account_id: 'acc-1', job_id: 'job_7_new', requested: 1, charged: 1, images: 1, state: 'accepted' });
    c.db.productions.rows.push(production());
    sm.mockResolvedValue({ job: { job_id: 'job_7_new', client_id: 'bloom' }, done: true, posts: [
      { post_id: 'job_7_new_p01', type: 'video', status: 'in_production' }, { post_id: 'job_7_new_p02', type: 'image', status: 'ready' }] });
    const r = await getJob(c, { job_id: 'job_7_new' }) as { posts: { status: string }[] };
    expect(c.db.reservations.rows[0]).toMatchObject({ state: 'done', charged: 1, images_charged: 1 });
    expect(r.posts[0]!.status).toBe('generating');
  });

  it("doesn't let the customer regenerate a video the team is making", async () => {
    const c = ctx();
    c.db.productions.rows.push(production());
    sm.mockResolvedValue({ job: { job_id: 'job_7_new', client_id: 'bloom' }, done: false, posts: [{ post_id: 'job_7_new_p01', type: 'video', status: 'generating' }] });
    await expect(revisePost(c, { post_id: 'job_7_new_p01', mode: 'regenerate' })).rejects.toThrow(/production team/);
    expect(sm).not.toHaveBeenCalledWith('sm/post/revise', expect.anything());
  });
});

describe("the production team's page", () => {
  it('is only for agency admins', async () => {
    const c = ctx();
    c.db.productions.rows.push(production());
    await expect(listProductions(c)).rejects.toThrow(/Agency administrator/);
    await expect(updateStage(c, production().id, { stage: 'scriptwriter', progress: 50 })).rejects.toThrow(/Agency administrator/);
    await expect(setManagedVideos(c, 'acc-1', { on: false })).rejects.toThrow(/Agency administrator/);
  });

  it('saves how far each stage has got, which is what the customer sees', async () => {
    const c = ctx('team', true);
    c.db.productions.rows.push(production());
    await updateStage(c, production().id, { stage: 'creative_director', progress: 100 });
    const t = await updateStage(c, production().id, { stage: 'scriptwriter', progress: 40 });
    expect(t.stages[0]).toMatchObject({ progress: 100 });
    expect(t.stages[0]!.done_at).not.toBeNull();
    expect(t.stages[1]).toMatchObject({ progress: 40, done_at: null });
    expect(t.stages[1]!.started_at).not.toBeNull();
    expect((await listProductions(c)).requests).toHaveLength(1);
  });

  it('attaches the finished video, marks it ready and emails the customer', async () => {
    const c = ctx('team', true);
    c.db.productions.rows.push(production());
    sm.mockImplementation(async (path: string) => path.startsWith('sm/job?')
      ? { posts: [{ post_id: 'job_7_new_p01', type: 'video', status: 'generating' }, { post_id: 'job_7_new_p02', type: 'image', status: 'ready' }] }
      : { ok: true });
    const t = await markReady(c, production().id, { video_urls: ['https://files.example/latte.mp4'] });
    expect(sm).toHaveBeenCalledWith('sm/post/attach-video', expect.objectContaining({ body: { post_id: 'job_7_new_p01', video_url: 'https://files.example/latte.mp4' } }));
    expect(t).toMatchObject({ status: 'ready', video_urls: ['https://files.example/latte.mp4'] });
    expect(t.stages.every((s) => s.progress === 100)).toBe(true);
    expect(sent.map((m) => m.to)).toEqual(['owner@bloom.example', 'maverick@mavera.ai']);
    expect(sent[0]!.subject).toBe('Your video is ready');
  });

  it('takes 40 tokens a second of the delivered video, once', async () => {
    const c = ctx('team', true);
    c.db.productions.rows.push(production({ video_durations: [22.4] }));
    fileSeconds.value = 23.2;
    sm.mockImplementation(async (path: string) => path.startsWith('sm/job?') ? { posts: [{ post_id: 'job_7_new_p01', type: 'video', status: 'in_production' }] } : { ok: true });
    const t = await markReady(c, production().id, { video_urls: ['https://files.example/latte.mp4'] });
    // The file says 23.2 s: 23 whole seconds x 40 = 920 tokens.
    expect(t.token_charges).toEqual([{ index: 0, seconds: 23, tokens: 920 }]);
    expect(c.db.tokenCharges.rows).toEqual([expect.objectContaining({ id: `video:${production().id}:0`, sub_account_id: 'acc-1', tokens: 920, seconds: 23, source: 'file', label: 'Video delivered (23 s)' })]);
    // Charging again (a retry) never takes the tokens twice.
    await chargeVideos(c.db, production() as never, ['https://files.example/latte.mp4'], []);
    expect(c.db.tokenCharges.rows).toHaveLength(1);
  });

  it("charges the agents' rate a second: 20 for 12 agents, 60 for 36", async () => {
    const c = ctx('team', true);
    const cheap = await chargeVideos(c.db, production({ id: 'p12', request: { agents: 12 } }) as never, ['https://files.example/a.mp4'], [10]);
    const best = await chargeVideos(c.db, production({ id: 'p36', request: { agents: 36 } }) as never, ['https://files.example/b.mp4'], [10]);
    expect([cheap[0]!.tokens, best[0]!.tokens]).toEqual([200, 600]);
  });

  it("uses the team's browser reading, then the length asked for, when the file can't be read", async () => {
    const c = ctx('team', true);
    const urls = ['https://files.example/a.webm', 'https://files.example/b.webm'];
    const p = production({ id: 'p2', videos: 2, request: { video_seconds: 30 } });
    const charges = await chargeVideos(c.db, p as never, urls, [15.5, null]);
    expect(charges).toEqual([{ index: 0, seconds: 15, tokens: 600 }, { index: 1, seconds: 30, tokens: 1200 }]);
    expect(c.db.tokenCharges.rows.map((r) => r['source'])).toEqual(['browser', 'request']);
  });

  it('sends the video-ready email from Mavera Studio (aiproducer@mavera.ai) through the customer email flow', async () => {
    const c = ctx('team', true);
    studio.on = true;
    c.db.productions.rows.push(production());
    expect((await readyEmailDraft(c, production().id)).from).toBe('Mavera Studio <aiproducer@mavera.ai>');
    expect((await readyEmailDraft(c, production().id)).cc).toEqual(['maverick@mavera.ai']);
    sm.mockImplementation(async (path: string) => path.startsWith('sm/job?') ? { posts: [{ post_id: 'job_7_new_p01', type: 'video', status: 'in_production' }] } : { ok: true });
    const t = await markReady(c, production().id, { video_urls: ['https://files.example/latte.mp4'] });
    // The customer, then a copy for maverick@mavera.ai (like CC).
    expect(studio.sent.map((m) => m.to)).toEqual(['owner@bloom.example', 'maverick@mavera.ai']);
    expect(studio.sent[0]!.subject).toBe('Your video is ready');
    expect(studio.sent[1]!.html).toBe(studio.sent[0]!.html);
    expect(sent).toHaveLength(0);
    expect(t.notification).toMatchObject({ to: ['owner@bloom.example'], failed: [] });
  });

  it('sends the ready email to the customer even when the Mavera team asked for the video', async () => {
    const c = ctx('team', true);
    c.db.users.rows.push({ _id: 'team', email: 'team@mavera.example', name: 'Team Member' });
    c.db.productions.rows.push(production({ requested_by: 'team@mavera.example' }));
    const draft = await readyEmailDraft(c, production().id);
    expect(draft.to).toEqual(['owner@bloom.example']);
  });

  it('suggests the ready email, sends it as the team edited it, and records who got it', async () => {
    const c = ctx('team', true);
    c.db.productions.rows.push(production());
    const draft = await readyEmailDraft(c, production().id);
    expect(draft).toMatchObject({ to: ['owner@bloom.example'], subject: 'Your video is ready' });
    expect(draft.message).toContain('Bloom Café');
    expect(draft.message).toContain('Best regards,\nThe Mavera AI team');
    sm.mockImplementation(async (path: string) => path.startsWith('sm/job?') ? { posts: [{ post_id: 'job_7_new_p01', type: 'video', status: 'in_production' }] } : { ok: true });
    const t = await markReady(c, production().id, { video_urls: ['https://files.example/latte.mp4'], email: { subject: 'Your latte video is here', message: 'Hi Sarah,\n\nHere it is!\n\nThe Mavera AI team' } });
    expect(sent[0]).toMatchObject({ to: 'owner@bloom.example', subject: 'Your latte video is here' });
    expect(sent[0]!.text).toContain('Here it is!');
    expect(t.notification).toMatchObject({ to: ['owner@bloom.example'], failed: [], subject: 'Your latte video is here' });
    expect(c.db.productions.rows[0]!['notification']).toMatchObject({ to: ['owner@bloom.example'] });
  });

  it('needs one link per video, and marks nothing ready when a video cannot be attached', async () => {
    const c = ctx('team', true);
    c.db.productions.rows.push(production({ videos: 2 }));
    const posts = [{ post_id: 'job_7_new_p01', type: 'video', status: 'generating' }, { post_id: 'job_7_new_p03', type: 'video', status: 'generating' }];
    sm.mockImplementation(async (path: string) => { if (path.startsWith('sm/job?')) return { posts }; throw new Error('Could not download the video'); });
    await expect(markReady(c, production().id, { video_urls: ['https://files.example/a.mp4'] })).rejects.toThrow('waiting for 2 videos');
    await expect(markReady(c, production().id, { video_urls: ['https://files.example/a.mp4', 'https://files.example/b.mp4'] })).rejects.toThrow(/Video 1 couldn't be attached/);
    expect(c.db.productions.rows[0]).toMatchObject({ status: 'in_production' });
    expect(sent).toHaveLength(0);
  });

  it("gives the team an upload link in the content service's storage for each waiting video", async () => {
    const c = ctx('team', true);
    c.db.productions.rows.push(production());
    sm.mockImplementation(async (path: string) => path.startsWith('sm/job?')
      ? { posts: [{ post_id: 'job_7_new_p01', type: 'video', status: 'in_production' }] }
      : { upload_url: 'https://storage.example/put?sig=1', method: 'PUT', headers: { 'Content-Type': 'video/mp4' }, video_url: 'https://storage.example/v.mp4', expires_in_seconds: 7200 });
    const r = await videoUploadUrl(c, production().id, { index: 0 });
    expect(sm).toHaveBeenCalledWith('sm/post/video-upload-url', expect.objectContaining({ body: { post_id: 'job_7_new_p01', mime_type: 'video/mp4' } }));
    expect(r).toEqual({ upload_url: 'https://storage.example/put?sig=1', method: 'PUT', headers: { 'Content-Type': 'video/mp4' }, video_url: 'https://storage.example/v.mp4' });
    await expect(videoUploadUrl(c, production().id, { index: 1 })).rejects.toThrow(/no video waiting/);
  });

  it("shows the customer the team's upload progress live, from our record only", async () => {
    const team = ctx('team', true);
    team.db.productions.rows.push(production());
    await reportUploadProgress(team, production().id, { percent: 50 });
    const customer = ctx();
    customer.db.productions.rows.push(team.db.productions.rows[0]!);
    const r = await productionStatus(customer, 'job_7_new');
    expect(r.production?.upload).toMatchObject({ percent: 50 });
    expect(sm).not.toHaveBeenCalled();
    await expect(reportUploadProgress(customer, production().id, { percent: 60 })).rejects.toThrow(/Agency administrator/);
  });

  it('keeps an uploaded video on the request until it is removed or marked ready', async () => {
    const c = ctx('team', true);
    c.db.productions.rows.push(production({ videos: 2 }));
    const t = await saveVideo(c, production().id, { index: 1, video_url: 'https://files.example/b.mp4' });
    expect(t.video_urls).toEqual(['', 'https://files.example/b.mp4']);
    expect(c.db.productions.rows[0]!['video_urls']).toEqual(['', 'https://files.example/b.mp4']);
    expect((await removeVideo(c, production().id, '1')).video_urls).toEqual(['', '']);
    await expect(saveVideo(c, production().id, { index: 2, video_url: 'https://files.example/c.mp4' })).rejects.toThrow(/fewer videos/);
    const customer = ctx();
    customer.db.productions.rows.push(production({ videos: 2 }));
    await expect(saveVideo(customer, production().id, { index: 0, video_url: 'https://files.example/a.mp4' })).rejects.toThrow(/Agency administrator/);
  });

  it('lets agency admins switch managed videos on and off', async () => {
    const c = ctx('team', true);
    await setManagedVideos(c, 'acc-1', { on: false });
    expect(c.db.subAccounts.rows[0]).toMatchObject({ managed_videos: false });
  });
});

describe('the production overview', () => {
  const view = (progress: number[], over: Partial<ProductionView> = {}) => ({
    created_at: '2026-12-01T09:00:00Z', status: 'in_production' as const, ready_at: null,
    stages: freshStages().map((s, i) => ({ ...s, progress: progress[i] ?? 0 })), ...over,
  });
  const at = (h: number) => new Date(Date.parse('2026-12-01T09:00:00Z') + h * 3_600_000);

  it("moves only with finished work, weighted by each stage's hours, not with the clock", () => {
    expect(productionSummary(view([100, 100, 100, 20, 0]), at(6.5))).toEqual({ percent: 50, elapsedHours: 6.5, remainingHours: 6 });
    expect(productionSummary(view([100, 100, 100, 20, 0]), at(11)).percent).toBe(50);
    expect(productionSummary(view([0, 0, 0, 0, 0]), at(1))).toEqual({ percent: 0, elapsedHours: 1, remainingHours: 12 });
  });

  it('counts a ready video as complete, with the time it took', () => {
    expect(productionSummary(view([0], { status: 'ready', ready_at: '2026-12-01T19:00:00Z' }), at(30))).toEqual({ percent: 100, elapsedHours: 10, remainingHours: 0 });
  });
});
