// Videos made by our production team for businesses with "managed videos" switched on. The customer sees five AI
// agents working through the video, each with its allocated time, its status and how far it has got. Progress only
// moves when the team updates a stage, never with the clock, and it's saved, so customers can leave and come back.
// Shared by the app and the backend (keep both copies the same).
import { z } from 'zod';

export const PRODUCTION_STAGES = [
  { id: 'creative_director', agent: 'Creative Director', task: 'Campaign planning', hours: 1 },
  { id: 'scriptwriter', agent: 'Scriptwriter', task: 'Scripts and storytelling', hours: 2 },
  { id: 'visual_artist', agent: 'Visual Artist', task: 'Images and scene previews', hours: 2 },
  { id: 'video_artist', agent: 'Video Artist', task: 'Video generation', hours: 5 },
  { id: 'editor_qa', agent: 'Video Editor & QA', task: 'Editing and final checks', hours: 2 },
] as const;

export type StageId = (typeof PRODUCTION_STAGES)[number]['id'];
export const STAGE_IDS = PRODUCTION_STAGES.map((s) => s.id) as [StageId, ...StageId[]];
/** How long a video takes from request to ready. */
export const PRODUCTION_HOURS = PRODUCTION_STAGES.reduce((n, s) => n + s.hours, 0);

export type StageState = { id: StageId; progress: number; started_at: string | null; done_at: string | null };
export type ProductionStatus = 'in_production' | 'ready';

/** What the customer sees on their campaign. */
export type ProductionView = {
  id: string; job_id: string; videos: number; status: ProductionStatus;
  created_at: string; due_at: string; ready_at: string | null; stages: StageState[];
  /** The team is uploading the finished video(s): how far it has got (0-100) and when it last moved. */
  upload?: { percent: number; updated_at: string } | null;
};
export const uploadProgressSchema = z.object({ percent: z.number().int().min(0).max(100) });
/** An upload counts as live if it moved in the last 2 minutes (a stalled or abandoned one stops showing). */
export const uploadIsLive = (u: ProductionView['upload'], now = Date.now()) => !!u && now - Date.parse(u.updated_at) < 120_000;
/** What the team sees on the production page: the brief too, and the finished videos' links. */
export type ProductionTask = ProductionView & {
  client_id: string; business: string; brief: string; direction: Record<string, string> | null;
  platforms: string[]; requested_by: string | null; video_urls: string[];
  /** Missing on requests made before it was saved. */
  request: ProductionRequest | null;
  /** The customer's ready email: who got it and who didn't (null until marked ready). */
  notification: ProductionNotification | null;
  /** Each finished video's length in seconds (null where it isn't known yet). */
  video_durations: (number | null)[];
  /** Tokens taken for each video when it was marked ready (the agents' rate a second); null until then. */
  token_charges: { index: number; seconds: number; tokens: number }[] | null;
};

/** Everything the customer asked for, saved with the request (and emailed to the team). */
export type ProductionRequest = {
  images: number; videos: number; platforms: string[];
  start_date: string | null; plan_days: number | null; image_aspect_ratio: string | null;
  video_seconds: number | null; video_provider: string | null;
  /** AI agents chosen (12, 24 or 36): sets the video's tokens a second. Missing on older requests (24). */
  agents?: number | null;
  references: { name: string; url: string; note?: string | undefined }[];
  plan: { focus: string; calendar: { date: string; post_type: string; media: string; topic?: string | undefined; platforms?: string[] | undefined }[] } | null;
  requester_name: string | null; requester_email: string | null;
  /** The business profile when the request was made. */
  profile: Record<string, string>;
};

export const freshStages = (): StageState[] => PRODUCTION_STAGES.map((s) => ({ id: s.id, progress: 0, started_at: null, done_at: null }));

export type StageStatus = 'done' | 'in_progress' | 'queued';
export const stageStatus = (s: Pick<StageState, 'progress' | 'started_at'>): StageStatus =>
  s.progress >= 100 ? 'done' : s.started_at || s.progress > 0 ? 'in_progress' : 'queued';

/**
 * Overall progress (each stage weighted by its allocated hours), hours since the request, and the hours of work
 * left (allocated hours of what isn't done yet). Only stage updates move these, never the clock.
 */
export function productionSummary(p: Pick<ProductionView, 'created_at' | 'stages' | 'status' | 'ready_at'>, now = new Date()) {
  const hours = (id: StageId) => PRODUCTION_STAGES.find((s) => s.id === id)?.hours ?? 0;
  const ready = p.status === 'ready';
  const done = p.stages.reduce((n, s) => n + hours(s.id) * (ready ? 1 : Math.min(100, Math.max(0, s.progress)) / 100), 0);
  const end = ready && p.ready_at ? new Date(p.ready_at) : now;
  return {
    percent: Math.round((done / PRODUCTION_HOURS) * 100),
    elapsedHours: Math.max(0, Math.round(((end.getTime() - new Date(p.created_at).getTime()) / 3_600_000) * 2) / 2),
    remainingHours: Math.round((PRODUCTION_HOURS - done) * 2) / 2,
  };
}

/** "1 hour", "2.5 hours", "30 minutes". */
export function hoursLabel(h: number) {
  if (h > 0 && h < 1) return `${Math.round(h * 60)} minutes`;
  return `${h} ${h === 1 ? 'hour' : 'hours'}`;
}

// ---------- Requests from the team's production page ----------

export const stageUpdateSchema = z.object({
  stage: z.enum(STAGE_IDS),
  progress: z.number().int().min(0, 'Progress is 0 to 100').max(100, 'Progress is 0 to 100'),
});
export const productionReadySchema = z.object({
  video_urls: z.array(z.string().trim().max(2000).regex(/^https:\/\/\S+$/i, 'Use https links to the finished videos')).min(1, 'Add the finished video').max(5),
  /** Each video's length in seconds as the team's browser read it (the file itself is read first). */
  durations: z.array(z.number().min(0).max(6 * 3600).nullable()).max(5).optional(),
  /** The customer's email as the team edited it (the suggested one when left out). */
  email: z.object({
    subject: z.string().trim().min(1, 'Add a subject').max(200, 'Keep the subject under 200 characters'),
    message: z.string().trim().min(1, 'Write a message').max(5000, 'Keep the message under 5,000 characters'),
  }).optional(),
});
/** The customer's "video is ready" email, suggested for the team to check and edit before sending. */
export type ReadyEmailDraft = { to: string[]; from: string; subject: string; message: string; /** Who also gets a copy (like CC). */ cc?: string[] };
/** Whether the customer was emailed when the video was marked ready. */
export type ProductionNotification = { sent_at: string; to: string[]; failed: string[]; subject: string };
export const managedVideosSchema = z.object({ on: z.boolean() });
