// REST API used by the frontend. All routes need a signed-in user; changes must come from the frontend's origin.
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { readJson, requireAuth, requireTrustedOrigin, type AppEnv } from '@/http';
import * as connections from '@/services/connections';
import * as content from '@/services/content';
import * as ownContent from '@/services/own-content';
import * as platform from '@/services/platform';
import * as production from '@/services/production';
import * as tenant from '@/services/tenant';

export const v1 = new Hono<AppEnv>();
v1.use('*', requireTrustedOrigin, requireAuth);

const obj = (value: unknown) => (value && typeof value === 'object' ? value as Record<string, unknown> : {});

// ---------- Sub-accounts, usage, members, invitations ----------
v1.get('/accounts', async (c) => c.json(await tenant.listAccounts(c.var.auth)));
// The signed-in user finished or skipped the welcome tour.
v1.post('/me/tour-completed', async (c) => c.json(await tenant.completeTour(c.var.auth)));
v1.get('/accounts/:accountId/usage', async (c) => c.json(await tenant.accountUsage(c.var.auth, { account_id: c.req.param('accountId') })));
// { tokens, note? } -> agency admins add (positive) or remove (negative) tokens for this month
v1.post('/accounts/:accountId/tokens/adjust', async (c) =>
  c.json(await tenant.adjustTokens(c.var.auth, { ...obj(await readJson(c)), account_id: c.req.param('accountId') })));
v1.put('/accounts/:accountId/video-limit', async (c) =>
  c.json(await tenant.setVideoLimit(c.var.auth, { ...obj(await readJson(c)), account_id: c.req.param('accountId') })));
// { name } -> the business's name for its AI Social Media Growth Manager ("" = default)
v1.put('/accounts/:accountId/onboarding', async (c) =>
  c.json(await tenant.saveOnboarding(c.var.auth, { ...obj(await readJson(c)), account_id: c.req.param('accountId') })));
v1.put('/accounts/:accountId/assistant-name', async (c) =>
  c.json(await tenant.setAssistantName(c.var.auth, { ...obj(await readJson(c)), account_id: c.req.param('accountId') })));
// The platform switcher: a short-lived sign-in link into Front Desk for this business.
v1.post('/accounts/:accountId/front-desk-link', async (c) => c.json(await platform.frontDeskLink(c.var.auth, { ...obj(await readJson(c)), account_id: c.req.param('accountId') })));
// Upgrading: Stripe's customer portal (or the pricing page) for "Manage plan & billing" and the Upgrade buttons.
v1.get('/billing', async (c) => c.json(await platform.billingLinks(c.var.auth)));
// { plan? } -> { url, mode }: Stripe's portal to change plan (or manage billing), or the plan's payment link with no subscription yet
v1.post('/accounts/:accountId/billing-session', async (c) => c.json(await platform.billingSession(c.var.auth, { ...obj(await readJson(c)), account_id: c.req.param('accountId') })));
v1.get('/accounts/:accountId/front-desk-usage', async (c) => c.json(await platform.frontDeskUsage(c.var.auth, { account_id: c.req.param('accountId') })));
// { on } -> agency admins: videos for this business are made by our production team
v1.put('/accounts/:accountId/managed-videos', async (c) => c.json(await production.setManagedVideos(c.var.auth, c.req.param('accountId'), await readJson(c))));
v1.get('/accounts/:accountId/people', async (c) => c.json(await tenant.accountPeople(c.var.auth, { account_id: c.req.param('accountId') })));
v1.post('/accounts/:accountId/members/:userId', async (c) =>
  c.json(await tenant.changeMember(c.var.auth, { ...obj(await readJson(c)), account_id: c.req.param('accountId'), user_id: c.req.param('userId') })));
v1.post('/accounts/:accountId/invitations', async (c) =>
  c.json(await tenant.inviteMember(c.var.auth, { ...obj(await readJson(c)), account_id: c.req.param('accountId') })));
v1.delete('/accounts/:accountId/invitations/:invitationId', async (c) =>
  c.json(await tenant.revokeInvitation(c.var.auth, { account_id: c.req.param('accountId'), invitation_id: c.req.param('invitationId') })));
// Tokens travel in the body, never in URLs (which end up in logs).
v1.post('/invitations/inspect', async (c) => c.json(await tenant.inspectInvitation(c.var.auth, await readJson(c))));
v1.post('/invitations/accept', async (c) => c.json(await tenant.acceptInvitation(c.var.auth, await readJson(c))));

// ---------- Brands ----------
v1.get('/brands', async (c) => {
  const clientId = c.req.query('client_id');
  return c.json(await content.listBrands(c.var.auth, clientId ? { client_id: clientId } : {}));
});
v1.post('/brands', async (c) => c.json(await content.saveBrand(c.var.auth, await readJson(c))));
v1.post('/brands/website', async (c) => c.json(await content.readWebsite(c.var.auth, await readJson(c))));
// The AI director's questions about how a campaign's videos should look (built-in ones when the content service can't).
v1.post('/content/director-questions', async (c) => c.json(await content.directorQuestions(c.var.auth, await readJson(c))));
v1.post('/brands/import', async (c) => c.json(await content.importExistingBrands(c.var.auth)));
v1.get('/brands/:clientId/ghl-accounts', async (c) => c.json(await content.loadGhlAccounts(c.var.auth, { client_id: c.req.param('clientId') })));

// ---------- Social connections (n8n runs GHL behind the scenes) ----------
// ?platform= -> { url } for the platform's login popup
v1.get('/brands/:clientId/connect/start', async (c) => c.json(await connections.connectStart(c.var.auth, c.req.param('clientId'), { platform: c.req.query('platform') })));
// ?platform=&account_id= (from the popup's message) -> pages/profiles to pick
v1.get('/brands/:clientId/connect/accounts', async (c) =>
  c.json(await connections.connectAccounts(c.var.auth, c.req.param('clientId'), { platform: c.req.query('platform'), account_id: c.req.query('account_id') })));
// { platform, account_id, accounts: [picked pages, unchanged] } -> { results, accounts }
v1.post('/brands/:clientId/connect/attach', async (c) => c.json(await connections.connectAttach(c.var.auth, c.req.param('clientId'), await readJson(c))));
// { accounts: [{ id, enabled }] } -> the brand's accounts
v1.post('/brands/:clientId/connect/enabled', async (c) => c.json(await connections.setAccountsEnabled(c.var.auth, c.req.param('clientId'), await readJson(c))));
// Re-run n8n's setup after ghl_status "failed"
v1.post('/brands/:clientId/connect/retry', async (c) => c.json(await connections.retrySetup(c.var.auth, c.req.param('clientId'))));

// ---------- Campaigns and publishing ----------
v1.get('/jobs', async (c) => c.json(await content.listJobs(c.var.auth, { client_id: c.req.query('client_id') })));
v1.get('/jobs/:jobId', async (c) => c.json(await content.getJob(c.var.auth, { job_id: c.req.param('jobId') })));
// -> { production }: only our saved production record (cheap), for the customer's page to check every few seconds
v1.get('/jobs/:jobId/production', async (c) => c.json(await production.productionStatus(c.var.auth, c.req.param('jobId'))));
v1.post('/jobs', async (c) => c.json(await content.createJob(c.var.auth, await readJson(c))));
// { client_id, goal, plan_days, start_date, image_posts?, video_posts?, posts_per_week?, platforms?, prompt? } -> { focus, mix, calendar }
v1.post('/plan', async (c) => c.json(await content.planContent(c.var.auth, await readJson(c))));
// { file_name, mime_type, data (base64 or data: URL) } -> { url, mime_type, name, size }. Files up to 10 MB (about 14 MB as base64).
v1.post('/brands/:clientId/references',
  bodyLimit({ maxSize: 15 * 1024 * 1024, onError: (c) => c.json({ message: 'File is larger than 10 MB' }, 413) }),
  async (c) => c.json(await content.uploadReference(c.var.auth, c.req.param('clientId'), await readJson(c))));
v1.post('/publish', async (c) => c.json(await content.publishPosts(c.var.auth, await readJson(c))));
// { job_id } -> refresh the campaign's posts from Social Planner now
// { job_id, post_id, schedule_at, platform? } -> move a scheduled post; { job_id, post_id, platform? } -> cancel it
v1.post('/publish/reschedule', async (c) => c.json(await content.reschedulePost(c.var.auth, await readJson(c))));
v1.post('/publish/cancel', async (c) => c.json(await content.cancelScheduledPost(c.var.auth, await readJson(c))));
// { client_id, days? } -> how each connected account's posts performed, for the best times to post
v1.post('/insights', async (c) => c.json(await content.insights(c.var.auth, await readJson(c))));
v1.post('/publish/sync', async (c) => c.json(await content.syncPublishStatus(c.var.auth, await readJson(c))));

// ---------- Editing posts ----------
// { mode: "edit" | "regenerate", instruction? }
// ---------- Your own content, and captions per platform ----------
// { file_name, mime_type, size_bytes } -> { upload_url, method, headers, media_url, upload_token }: the browser uploads the file straight to storage
v1.post('/brands/:clientId/own/upload-url', async (c) => c.json(await ownContent.ownUploadUrl(c.var.auth, c.req.param('clientId'), obj(await readJson(c)))));
// { type, media_url, upload_token, title?, caption, hashtags, platforms, platform_text? } -> { job_id, post_id }
v1.post('/brands/:clientId/own/posts', async (c) => c.json(await ownContent.createOwnPost(c.var.auth, c.req.param('clientId'), obj(await readJson(c)))));
// { platform_text } -> { ok, post?, warnings }
v1.post('/posts/:postId/captions', async (c) => c.json(await ownContent.savePostCaptions(c.var.auth, c.req.param('postId'), obj(await readJson(c)))));
v1.post('/posts/:postId/revise', async (c) =>
  c.json(await content.revisePost(c.var.auth, { ...obj(await readJson(c)), post_id: c.req.param('postId') }), 202));
// { version_id }
v1.post('/posts/:postId/version', async (c) =>
  c.json(await content.setPostVersion(c.var.auth, { ...obj(await readJson(c)), post_id: c.req.param('postId') })));

// ---------- Managed videos: the production team's page (agency admins only) ----------
v1.get('/productions', async (c) => c.json(await production.listProductions(c.var.auth)));
// { stage, progress (0-100) }
v1.post('/productions/:id/stage', async (c) => c.json(await production.updateStage(c.var.auth, c.req.param('id'), await readJson(c))));
// { percent } -> the team's upload progress, shown live to the customer
// { index, video_url } -> keeps a finished video on the request (survives a refresh); DELETE removes it
v1.post('/productions/:id/video', async (c) => c.json(await production.saveVideo(c.var.auth, c.req.param('id'), await readJson(c))));
v1.delete('/productions/:id/video/:index', async (c) => c.json(await production.removeVideo(c.var.auth, c.req.param('id'), c.req.param('index'))));
v1.post('/productions/:id/upload-progress', async (c) => c.json(await production.reportUploadProgress(c.var.auth, c.req.param('id'), await readJson(c))));
// { index, mime_type? } -> { upload_url, method, headers, video_url }: the browser uploads the finished video straight to storage
v1.post('/productions/:id/upload-url', async (c) => c.json(await production.videoUploadUrl(c.var.auth, c.req.param('id'), await readJson(c))));
// -> { to, from, subject, message }: the customer's ready email, for the team to check and edit
v1.get('/productions/:id/ready-email', async (c) => c.json(await production.readyEmailDraft(c.var.auth, c.req.param('id'))));
// { video_urls: [one https link per video], email?: { subject, message } } -> attaches them to the campaign's video posts and emails the customer
v1.post('/productions/:id/ready', async (c) => c.json(await production.markReady(c.var.auth, c.req.param('id'), await readJson(c))));
