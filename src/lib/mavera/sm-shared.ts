import { z } from "zod";

export const SM_PLATFORMS = [
  "instagram", "facebook", "tiktok", "linkedin", "x", "youtube", "google_business", "threads", "pinterest",
] as const;
export const SM_RATIOS = ["1:1", "4:5", "9:16", "16:9"] as const;

/** Settings every new brand starts with, whether created in the brand form or through the provisioning API. */
export const NEW_BRAND_DEFAULTS = {
  platforms: ["instagram", "facebook"] as (typeof SM_PLATFORMS)[number][],
  language: "British English",
  timezone: "Europe/London",
  image_aspect_ratio: "4:5" as (typeof SM_RATIOS)[number],
  video_finish: true, subtitles: true, music_volume: "15%",
};

/** Content languages offered in the brand form (sent to the AI as written). */
export const BRAND_LANGUAGES = [
  "British English", "American English", "Australian English", "Canadian English", "Irish English",
  "Arabic", "Bengali", "Chinese (Simplified)", "Chinese (Traditional)", "Danish", "Dutch", "Finnish",
  "French", "German", "Greek", "Hebrew", "Hindi", "Indonesian", "Italian", "Japanese", "Korean", "Malay",
  "Norwegian", "Polish", "Portuguese (Brazil)", "Portuguese (Portugal)", "Punjabi", "Romanian", "Russian",
  "Spanish (Latin America)", "Spanish (Spain)", "Swedish", "Tagalog", "Thai", "Turkish", "Ukrainian", "Urdu",
  "Vietnamese", "Welsh",
] as const;

const FALLBACK_TIMEZONES = [
  "Europe/London", "Europe/Dublin", "Europe/Paris", "Europe/Berlin", "Europe/Madrid", "Europe/Rome", "Europe/Amsterdam",
  "America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "America/Toronto",
  "Asia/Dubai", "Asia/Karachi", "Asia/Kolkata", "Asia/Singapore", "Asia/Tokyo", "Australia/Sydney", "Pacific/Auckland", "UTC",
];

/** Every timezone the browser knows, as { value, label } with the current UTC offset, e.g. "Europe/London (GMT+0)". */
export function timezoneOptions(now = new Date()): { value: string; label: string }[] {
  let zones: string[];
  try {
    zones = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? FALLBACK_TIMEZONES;
  } catch { zones = FALLBACK_TIMEZONES; }
  if (!zones.includes("UTC")) zones = [...zones, "UTC"];
  return zones.map((zone) => {
    let offset = "";
    try {
      offset = new Intl.DateTimeFormat("en-GB", { timeZone: zone, timeZoneName: "shortOffset" }).formatToParts(now).find((p) => p.type === "timeZoneName")?.value ?? "";
    } catch { /* unknown zone */ }
    return { value: zone, label: `${zone.replace(/_/g, " ")}${offset ? ` (${offset === "GMT" ? "GMT+0" : offset})` : ""}` };
  });
}

export function slugify(name: string) {
  return name.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50);
}

export const clientIdSchema = z.string().regex(/^[a-z0-9-]{2,50}$/, "Business ID must be 2–50 lowercase letters, numbers or dashes");

/** Brand field limits, shared by the form (counters, maxLength) and server validation. */
export const BRAND_LIMITS = {
  name: 120, description: 1000, audience: 500, tone: 300, colours: 300, website: 300, rules: 1000,
  language: 60, timezone: 60,
  logo_url: 500, music_url: 500,
} as const;
/** Field names as users see them in the forms. */
export const FIELD_LABELS: Record<string, string> = {
  client_id: "Business ID", name: "Business name", description: "Description", audience: "Audience", tone: "Tone of voice",
  colours: "Brand colours", website: "Website", rules: "Rules (things to avoid)", platforms: "Platforms", language: "Language",
  timezone: "Timezone", image_aspect_ratio: "Image shape", ghl_accounts: "Connected social accounts", prompt: "Campaign brief", image_posts: "Images",
  video_posts: "Videos", start_date: "Plan posts from", video_seconds: "Video length", schedule_at: "Post at",
  post_ids: "Posts", job_id: "Campaign", email: "Email", limit: "Monthly video allowance", role: "Role",
  token: "Invitation link", logo_url: "Logo URL", music_url: "Music URL", music_volume: "Music volume",
  subtitles: "Subtitles", video_finish: "Video finishing", agents: "Agents",
  caption: "Caption", hashtags: "Hashtags", platform_text: "Captions per platform", media_url: "File", title: "Title",
  file_name: "File", mime_type: "File type", size_bytes: "File size", type: "Post type",
};
const n = (value: number) => value.toLocaleString("en-GB");
const limited = (field: keyof typeof BRAND_LIMITS) =>
  z.string({ error: `${FIELD_LABELS[field]} must be text` }).max(BRAND_LIMITS[field], `${FIELD_LABELS[field]} must be ${n(BRAND_LIMITS[field])} characters or fewer`);

/** One readable sentence per problem, naming the field, instead of zod's raw JSON. */
export function readableIssues(error: z.ZodError): string {
  return error.issues.map((issue) => {
    const key = issue.path.find((p): p is string => typeof p === "string") ?? "";
    const field = FIELD_LABELS[key];
    // Custom messages already name the field; generic ones get the field name in front.
    return field && !issue.message.startsWith(field) ? `${field}: ${issue.message}` : issue.message;
  }).join(" ");
}
/** Server function input validator that throws a readable error. */
export function validate<S extends z.ZodType>(schema: S) {
  return (data: unknown): z.infer<S> => {
    const result = schema.safeParse(data);
    if (!result.success) throw new Error(readableIssues(result.error));
    return result.data;
  };
}

/** A public http(s) link the content service can download, or "" to remove it. */
const publicUrl = (field: "logo_url" | "music_url") =>
  z.union([
    z.literal(""),
    z.string({ error: `${FIELD_LABELS[field]} must be text` }).trim().max(BRAND_LIMITS[field], `${FIELD_LABELS[field]} must be ${n(BRAND_LIMITS[field])} characters or fewer`)
      .regex(/^https?:\/\/\S+$/i, `${FIELD_LABELS[field]} must be a public link starting with https://`),
  ]);

/** Defaults the content service uses when a brand has no finishing settings. */
export const VIDEO_FINISH_DEFAULTS = { music_volume: "15%", subtitles: true, video_finish: true } as const;

/** What the customer mainly wants from social media; the content service shapes every campaign around it. */
export const GOALS = ["awareness", "enquiries", "leads", "sales", "engagement"] as const;
export type Goal = (typeof GOALS)[number];
export const brandSchema = z.object({
  client_id: clientIdSchema,
  name: limited("name").trim().min(1, "Business name is required"),
  description: limited("description").optional(),
  audience: limited("audience").optional(),
  tone: limited("tone").optional(),
  colours: limited("colours").optional(),
  website: limited("website").optional(),
  rules: limited("rules").optional(),
  platforms: z.array(z.enum(SM_PLATFORMS)).max(9).optional(),
  language: limited("language").optional(),
  timezone: limited("timezone").optional(),
  image_aspect_ratio: z.enum(SM_RATIOS, { error: "Choose a valid image shape" }).optional(),
  // The main goal from social media (chosen in onboarding); every campaign and plan is shaped around it.
  goal: z.enum(GOALS, { error: "Choose a goal" }).nullish(),
  // GHL sub-account, user and token are assigned by n8n when the brand is saved; the app never sends them.
  ghl_accounts: z.array(z.object({ id: z.string().max(300), platform: z.string().max(50), name: z.string().max(200).optional(), isExpired: z.boolean().optional(), enabled: z.boolean().optional() }).passthrough()).max(50).optional(),
  // Video finishing (applied by the content service before a video is ready). Empty URLs mean "none".
  logo_url: publicUrl("logo_url").nullish(),
  music_url: publicUrl("music_url").nullish(),
  music_volume: z.string({ error: "Music volume must be text" }).regex(/^(100|[1-9]?\d)%$/, "Music volume must be a percentage from 0% to 100%, e.g. 15%").nullish(),
  subtitles: z.boolean({ error: "Subtitles must be on or off" }).nullish(),
  video_finish: z.boolean({ error: "Video finishing must be on or off" }).nullish(),
});
/** A social account connected to a brand (only `enabled` ones receive posts). */
export type GhlAccount = { id: string; platform: string; name?: string; avatar?: string | null; type?: string | null; isExpired?: boolean; enabled?: boolean };

/** GHL uses its own names for two platforms. */
const GHL_PLATFORM_ALIASES: Record<string, string> = { twitter: "x", google: "google_business" };
export const toAppPlatform = (platform: string) => GHL_PLATFORM_ALIASES[platform] ?? platform;

// ---------- Connecting social accounts (n8n runs GHL behind the scenes) ----------
/** Platforms a brand can connect (the n8n connect API's names). */
export const CONNECT_PLATFORMS = ["facebook", "instagram", "linkedin", "tiktok", "youtube", "google_business", "threads", "pinterest"] as const;
export type ConnectPlatform = (typeof CONNECT_PLATFORMS)[number];
export const connectPlatformSchema = z.enum(CONNECT_PLATFORMS, { error: "Choose a supported platform" });
/** The account ID GHL's login popup sends back (only safe characters are allowed). */
export const ghlIdSchema = z.string().regex(/^[A-Za-z0-9_.:-]{1,300}$/, "Invalid account");
/** "ready" = Connect can be used; "failed" = see ghl_error; empty = n8n is still setting the brand up. */
export type GhlStatus = "ready" | "failed" | null;
/** A page or profile offered after the platform login (send it back unchanged, including `raw`, to attach it). */
export type ConnectPage = { origin_id: string; name: string; avatar?: string | null; type?: string | null; is_connected?: boolean; raw?: unknown };
/** The attach result: one entry per picked page, plus the brand's connected accounts afterwards. */
export type AttachResult = { results: { name: string; ok: boolean; error?: string | null }[]; accounts: GhlAccount[] };
export const attachSchema = z.object({
  platform: connectPlatformSchema,
  account_id: ghlIdSchema,
  accounts: z.array(z.object({ origin_id: z.string().max(300), name: z.string().max(300) }).passthrough()).min(1, "Pick at least one page or profile").max(25),
});

/** Which accounts will actually be posted to: ticked and not expired. */
export function connectionStatus(accounts?: GhlAccount[] | null) {
  // The content API sends null for brands without connected accounts.
  accounts = accounts ?? [];
  const active = accounts.filter((a) => a.enabled && !a.isExpired);
  const expired = accounts.filter((a) => a.enabled && a.isExpired);
  return { active, expired, platforms: [...new Set(active.map((a) => toAppPlatform(a.platform)))] };
}

/** Where a post will go when scheduled, and why any of its platforms will be skipped (rules from the content API guide). */
export function postTargets(post: { type: "image" | "video"; platforms?: string[] | undefined }, connected: string[], only: string[] = []) {
  const go: string[] = [];
  const skip: { platform: string; reason: string }[] = [];
  for (const raw of post.platforms ?? []) {
    const p = toAppPlatform(raw);
    if (only.length && !only.includes(p)) continue; // left out on purpose by the platform filter
    if (p === "pinterest") skip.push({ platform: p, reason: "not supported for posting yet" });
    else if (p === "youtube" && post.type === "image") skip.push({ platform: p, reason: "YouTube only takes videos" });
    else if (p === "google_business" && post.type === "video") skip.push({ platform: p, reason: "Google Business only takes images" });
    else if (!connected.includes(p)) skip.push({ platform: p, reason: "not connected" });
    else go.push(p);
  }
  return { go, skip };
}
export type Brand = Omit<z.infer<typeof brandSchema>, "ghl_accounts"> & {
  created_at?: string; updated_at?: string; ghl_accounts?: GhlAccount[];
  /** Set by n8n after the brand is saved (read-only). */
  ghl_status?: GhlStatus | string; ghl_error?: string | null;
};

/** Platforms the publish endpoint can be limited to (Pinterest isn't supported for publishing yet). */
export const PUBLISH_PLATFORMS = ["instagram", "facebook", "tiktok", "linkedin", "youtube", "x", "google_business", "threads"] as const;

export const publishSchema = z.object({
  post_ids: z.array(z.string().regex(/^[A-Za-z0-9_-]{3,120}$/)).min(1).max(50).optional(),
  job_id: z.string().regex(/^[A-Za-z0-9_-]{3,100}$/).optional(),
  mode: z.enum(["schedule", "draft"]).optional(),
  // ISO 8601 with a time zone, e.g. 2026-11-20T09:00:00+00:00 or ...Z
  schedule_at: z.string().max(40).regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/, "Choose a valid date and time").optional(),
  platforms: z.array(z.enum(PUBLISH_PLATFORMS)).min(1).max(8).optional(),
}).refine((d) => !!d.post_ids || !!d.job_id, "Choose posts or a job to publish");
/** Move a post that is already scheduled in Social Planner (one platform, or all when none is given). */
export const rescheduleSchema = z.object({
  job_id: z.string().regex(/^[A-Za-z0-9_-]{3,100}$/),
  post_id: z.string().regex(/^[A-Za-z0-9_-]{3,120}$/),
  schedule_at: z.string().max(40).regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/, "Choose a valid date and time"),
  platform: z.enum(PUBLISH_PLATFORMS).optional(),
});
/** Take a scheduled post off Social Planner (one platform, or all when none is given). It can be scheduled again later. */
export const cancelScheduleSchema = z.object({
  job_id: z.string().regex(/^[A-Za-z0-9_-]{3,100}$/),
  post_id: z.string().regex(/^[A-Za-z0-9_-]{3,120}$/),
  platform: z.enum(PUBLISH_PLATFORMS).optional(),
});
/** Post ids look like "<job_id>_p<NN>", so the campaign a post belongs to can be found from its id. */
export const postIdSchema = z.string().regex(/^[A-Za-z0-9_-]{3,120}$/, "Invalid post");
export const jobIdFromPostId = (postId: string) => postId.replace(/_p\d+$/, "");

// ---------- Your own content, and captions per platform ----------
/** Files a business can upload as its own post (shared with the content service's upload link). */
export const OWN_MEDIA_TYPES = ["image/jpeg", "image/png", "image/webp", "video/mp4", "video/quicktime", "video/webm"] as const;
export type OwnMediaType = (typeof OWN_MEDIA_TYPES)[number];
export const OWN_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const OWN_VIDEO_MAX_BYTES = 500 * 1024 * 1024;
export const ownMediaKind = (mime: string): "image" | "video" => (mime.startsWith("video/") ? "video" : "image");
/** Longest caption we keep, and how many hashtags a post can have. */
export const CAPTION_MAX = 5000;
export const HASHTAGS_MAX = 30;
/**
 * The largest file each platform takes, in MB (from the content service's publishing). A platform left out takes
 * anything we allow; 0 means it doesn't take that kind at all.
 */
export const PLATFORM_MEDIA_MB: Record<"image" | "video", Partial<Record<(typeof PUBLISH_PLATFORMS)[number], number>>> = {
  image: { instagram: 8, linkedin: 8, threads: 8, facebook: 10, google_business: 5, tiktok: 0, youtube: 0 },
  video: { instagram: 100, linkedin: 200, google_business: 0 },
};
/** Platforms that can't take a file of this kind and size, with their limit in MB (0: not this kind at all). */
export function platformsTooSmallFor(kind: "image" | "video", bytes: number, platforms: readonly string[]) {
  const limits = PLATFORM_MEDIA_MB[kind] as Record<string, number | undefined>;
  return platforms.flatMap((p) => {
    const mb = limits[p];
    return mb !== undefined && bytes > mb * 1024 * 1024 ? [{ platform: p, mb }] : [];
  });
}
/** How long a caption (with its hashtags) each platform takes. */
export const PLATFORM_CAPTION_LIMITS: Record<(typeof PUBLISH_PLATFORMS)[number], number> = {
  instagram: 2200, facebook: 5000, tiktok: 2200, linkedin: 3000, youtube: 5000, x: 280, google_business: 1500, threads: 500,
};
/** A platform's own caption and hashtags (either can be left out to use the post's main ones). */
export type PlatformCaption = { caption?: string; hashtags?: string[] };
const captionText = z.string({ error: "Caption must be text" }).max(CAPTION_MAX, `Keep the caption under ${CAPTION_MAX.toLocaleString("en-GB")} characters`);
const hashtagSchema = z.string().trim().regex(/^#?[\p{L}\p{N}_]{1,100}$/u, "Hashtags can use letters, numbers and _ only")
  .transform((h) => (h.startsWith("#") ? h : `#${h}`));
const hashtagsSchema = z.array(hashtagSchema).max(HASHTAGS_MAX, `Use up to ${HASHTAGS_MAX} hashtags`);
/** Per platform: its own caption and hashtags, or null to go back to the main ones. */
export const platformTextSchema = z.partialRecord(z.enum(PUBLISH_PLATFORMS), z.object({ caption: captionText.optional(), hashtags: hashtagsSchema.optional() }).nullable());
/** Ask for a link to upload a file of the business's own (the browser uploads it straight to storage). */
export const ownUploadSchema = z.object({
  client_id: clientIdSchema,
  file_name: z.string().trim().min(1, "Choose a file").max(200, "Shorten the file name"),
  mime_type: z.enum(OWN_MEDIA_TYPES, { error: "Upload a JPG, PNG or WebP image, or an MP4, MOV or WebM video" }),
  size_bytes: z.number().int().min(1, "The file is empty"),
}).refine((d) => d.size_bytes <= (ownMediaKind(d.mime_type) === "video" ? OWN_VIDEO_MAX_BYTES : OWN_IMAGE_MAX_BYTES),
  { message: "The file is too big: images up to 10 MB, videos up to 500 MB" });
/** A post made from the business's own uploaded file. */
export const ownPostSchema = z.object({
  client_id: clientIdSchema,
  type: z.enum(["image", "video"]),
  media_url: z.string().max(2000).regex(/^https:\/\/\S+$/, "Upload the file first"),
  title: z.string().trim().max(120, "Keep the title under 120 characters").optional(),
  caption: captionText,
  hashtags: hashtagsSchema,
  platforms: z.array(z.enum(PUBLISH_PLATFORMS)).min(1, "Choose at least one platform").max(8),
  platform_text: platformTextSchema.optional(),
  // Given with the upload link: proves this file was uploaded for this business.
  upload_token: z.string().min(1, "Upload the file first").max(300),
});
/** Change each platform's own caption and hashtags on a post (null takes a platform back to the main ones). */
export const captionsSchema = z.object({
  post_id: postIdSchema,
  platform_text: platformTextSchema.refine((t) => Object.keys(t).length > 0, "Nothing to save"),
});

/** Edit (same image or video with one change) or regenerate (fresh version from the original idea). */
export const reviseSchema = z.object({
  post_id: postIdSchema,
  mode: z.enum(["edit", "regenerate"], { error: "Choose edit or regenerate" }),
  instruction: z.string().trim().max(1000, "Change description must be 1,000 characters or fewer").optional(),
}).refine((d) => d.mode !== "edit" || !!d.instruction, { message: "Describe the change you want", path: ["instruction"] });

/** Switch a post back to an earlier version (the one publishing will use). */
export const versionSchema = z.object({ post_id: postIdSchema, version_id: z.number({ error: "Choose a version" }).int().positive() });

/** One send of a post to one social account in Social Planner (earlier sends of the same account are in `previous`). */
export type GhlPostRef = {
  platform: string; account_id: string; ghl_post_id: string;
  account_name?: string | null; status?: string | null; scheduled_at?: string | null; published_at?: string | null;
  post_url?: string | null; error?: string | null;
  previous?: Omit<GhlPostRef, "previous">[] | null;
};
export type PublishResult = {
  ok: boolean; mode?: string; errors?: string[];
  posts?: { post_id: string; publish_status: string; publish_error: string | null; ghl_post_ids?: GhlPostRef[] }[];
};

export const PLATFORM_LABELS: Record<string, string> = {
  instagram: "Instagram", facebook: "Facebook", tiktok: "TikTok", linkedin: "LinkedIn", x: "X",
  youtube: "YouTube", google_business: "Google Business", threads: "Threads", pinterest: "Pinterest",
  // GHL's own names for the same platforms
  twitter: "X", google: "Google Business",
};
export const label = (p: string) => PLATFORM_LABELS[p] ?? p;

// ---------- Reference uploads (images or PDFs the AI should match) ----------
export const REFERENCE_TYPES = ["image/png", "image/jpeg", "image/webp", "application/pdf"] as const;
export type ReferenceType = (typeof REFERENCE_TYPES)[number];
export const REFERENCE_MAX_FILES = 5;
export const REFERENCE_MAX_BYTES = 10 * 1024 * 1024;
export const REFERENCE_NOTE_MAX = 300;
const referenceType = z.enum(REFERENCE_TYPES, { error: "Only PNG, JPEG, WEBP or PDF files can be used as references" });
/** One uploaded file sent with a content request (the URL comes from the upload call). */
export const referenceSchema = z.object({
  url: z.string().max(2000).regex(/^https:\/\/\S+$/i, "Reference link must start with https://"),
  mime_type: referenceType,
  name: z.string().trim().min(1, "Reference name is required").max(200),
  note: z.string().trim().max(REFERENCE_NOTE_MAX, `Reference note must be ${REFERENCE_NOTE_MAX} characters or fewer`).optional(),
});
export type ReferenceFile = z.infer<typeof referenceSchema> & { size?: number };
/** Upload body: the file as base64 or a data: URL (at most 10 MB once decoded). */
export const referenceUploadSchema = z.object({
  file_name: z.string().trim().min(1, "File name is required").max(200),
  mime_type: referenceType,
  data: z.string().min(1, "The file is empty").max(15_000_000, "File is larger than 10 MB"),
});
/** Bytes in a base64 (or data: URL) string once decoded. */
export function decodedSize(data: string) {
  const b64 = data.includes(",") ? data.slice(data.indexOf(",") + 1) : data;
  const clean = b64.replace(/\s/g, "");
  const padding = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  return Math.floor((clean.length * 3) / 4) - padding;
}

/** Most images and videos one campaign can hold (enough for 30 days of daily posts). */
export const MAX_CAMPAIGN_IMAGES = 31;
export const MAX_CAMPAIGN_VIDEOS = 10;
/** Days a campaign's posting times can be spread over. */
export const PLAN_DAYS = [7, 14, 30] as const;
/** The kind of post (from the content service's plan and on every post). */
export const POST_TYPES = ["educational", "authority", "lead_generation", "customer_focused", "behind_the_scenes", "social_proof", "offer", "conversation"] as const;
export type PostType = (typeof POST_TYPES)[number];
export const POST_TYPE_LABELS: Record<PostType, string> = {
  educational: "Educational", authority: "Authority", lead_generation: "Lead generation", customer_focused: "Customer-focused",
  behind_the_scenes: "Behind the scenes", social_proof: "Social proof", offer: "Offer", conversation: "Conversation starter",
};
/** Readable name for a post type, including ones added later by the content service. */
export const postTypeLabel = (t?: string | null) =>
  !t ? "" : (POST_TYPE_LABELS as Record<string, string>)[t] ?? t.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

/** One row of a plan's calendar: what goes out on which day. */
export const planRowSchema = z.object({
  date: z.string().min(8).max(40),
  post_type: z.string().min(1).max(40),
  media: z.enum(["image", "video"]),
  topic: z.string().max(1000).optional(),
  platforms: z.array(z.string().max(40)).max(20).optional(),
});
export type PlanRow = z.infer<typeof planRowSchema>;
export const approvedPlanSchema = z.object({
  focus: z.string().max(1000),
  calendar: z.array(planRowSchema).min(1).max(MAX_CAMPAIGN_IMAGES + MAX_CAMPAIGN_VIDEOS),
});
export type ApprovedPlan = z.infer<typeof approvedPlanSchema>;
/** Ask the content service to recommend a plan (nothing is created). */
export const planRequestSchema = z
  .object({
    client_id: clientIdSchema,
    goal: z.enum(GOALS),
    plan_days: z.union([z.literal(7), z.literal(14), z.literal(30)]),
    start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    image_posts: z.number().int().min(0).max(MAX_CAMPAIGN_IMAGES).optional(),
    video_posts: z.number().int().min(0).max(MAX_CAMPAIGN_VIDEOS).optional(),
    posts_per_week: z.number().int().min(1).max(14).optional(),
    platforms: z.array(z.enum(SM_PLATFORMS)).optional(),
    prompt: z.string().trim().max(10000).optional(),
  })
  .refine((p) => p.posts_per_week || (p.image_posts ?? 0) + (p.video_posts ?? 0) >= 1, "Ask for at least one post");
export type PlanResult = {
  focus: string;
  mix: { post_type: string; count: number; why?: string | null }[];
  calendar: PlanRow[];
};
/** How many images and videos an approved calendar holds. */
export const planCounts = (calendar: PlanRow[]) => ({
  images: calendar.filter((r) => r.media === "image").length,
  videos: calendar.filter((r) => r.media === "video").length,
});

/** Video engines for new campaigns. Revisions always use Gemini for now. */
export const VIDEO_PROVIDERS = ["gemini", "claude"] as const;
export type VideoProvider = (typeof VIDEO_PROVIDERS)[number];
/** How many AI agents work on a campaign, chosen on the generation page (12 when left out). */
export const AGENT_COUNTS = [12, 24, 36] as const;
export type AgentCount = (typeof AGENT_COUNTS)[number];

/** The AI director: questions about how a campaign's videos should look, written for the customer's idea. */
export type DirectorQuestion = { id: string; question: string; options: string[] };
export const directorRequestSchema = z.object({
  client_id: clientIdSchema,
  brief: z.string().trim().min(3, "Describe your idea first").max(10000, "Campaign brief must be 10,000 characters or fewer"),
});

export const jobSchema = z
  .object({
    client_id: clientIdSchema,
    prompt: z.string().trim().min(3, "Campaign brief must be at least 3 characters").max(10000, "Campaign brief must be 10,000 characters or fewer"),
    image_posts: z.number().int().min(0).max(MAX_CAMPAIGN_IMAGES, `Images must be ${MAX_CAMPAIGN_IMAGES} or fewer`),
    video_posts: z.number().int().min(0).max(MAX_CAMPAIGN_VIDEOS, `Videos must be ${MAX_CAMPAIGN_VIDEOS} or fewer`),
    platforms: z.array(z.enum(SM_PLATFORMS)).optional(),
    start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    image_aspect_ratio: z.enum(SM_RATIOS).optional(),
    // 8 (default) or 30: 30 makes ~30–40 second videos (8–12 minutes, about $3.80 each).
    video_seconds: z.union([z.literal(8), z.literal(30)]).optional(),
    // Which engine makes the videos: "gemini" (default when left out) or "claude" (animated explainer videos).
    video_provider: z.enum(VIDEO_PROVIDERS).optional(),
    // How many days the posting times are spread over from start_date (the content service's default is 14).
    plan_days: z.union([z.literal(7), z.literal(14), z.literal(30)]).optional(),
    // How many AI agents work on the campaign: 12, 24 or 36.
    agents: z.union([z.literal(12), z.literal(24), z.literal(36)], { error: "Choose 12, 24 or 36 agents" }).optional(),
    // The plan the customer approved (from sm/plan); each post follows its calendar row.
    approved_plan: approvedPlanSchema.optional(),
    // Optional files (images, PDFs) the AI should match: up to 5, uploaded first with POST /sm/reference.
    references: z.array(referenceSchema).max(REFERENCE_MAX_FILES, `Attach ${REFERENCE_MAX_FILES} references or fewer`).optional(),
    // The AI director's choices for the videos (question → chosen answer), e.g. { "Opening shot": "Close-up of the latte art" }.
    // Also written into the brief, so the video follows them either way.
    direction: z.record(z.string().trim().min(1).max(120), z.string().trim().min(1).max(120)).refine((d) => Object.keys(d).length <= 6, "Choose up to 6 directions").optional(),
  })
  .refine((j) => j.image_posts + j.video_posts >= 1, "Request at least one image or video");

/** Maximum length of a campaign brief. */
export const PROMPT_MAX = 10000;

export type Progress = { total: number; ready: number; failed: number; generating: number; editing?: number };
export type Job = {
  job_id: string; client_id: string; status: "planning" | "generating" | "done" | "failed";
  prompt: string; image_posts?: number; video_posts?: number; created_at: string; progress?: Progress;
  error?: string | null;
};

/**
 * Plain-English reason behind a raw upstream error (Google, OpenAI, n8n…), or null when it isn't recognised.
 * Customers never see status codes or JSON.
 */
export function errorReason(error?: string | null): string | null {
  if (!error) return null;
  if (/allowance (reached|exceeded)|monthly (video|image) (limit|allowance)/i.test(error)) {
    return "you've reached this month's allowance. It resets at the start of next month, or your administrator can raise it.";
  }
  if (/\b402\b|RESOURCE_EXHAUSTED|credits? (are |is )?(depleted|exhausted)|insufficient (credit|balance|funds)|billing|quota/i.test(error)) {
    return "our AI service is temporarily out of credit. Please try again later, or contact Mavera support if it keeps happening.";
  }
  if (/\b429\b|rate.?limit|too many requests/i.test(error)) return "our AI service is busy right now. Please try again in a few minutes.";
  if (/safety|blocked|policy|moderation|inappropriate/i.test(error)) {
    return "the AI declined this request because of its content rules. Try rewording the brief and generate again.";
  }
  if (/time(d)?[ -]?out|deadline exceeded|\b504\b/i.test(error)) return "our AI service took too long to answer. Please try again.";
  if (/\b50[0-3]\b|internal error|unavailable|overloaded/i.test(error)) return "our AI service had a temporary problem. Please try again shortly.";
  return null;
}

/** True when a raw error looks like machine output (status codes, JSON, stack traces) rather than a sentence for people. */
function looksTechnical(text: string): boolean {
  return /[{}[\]\\]|^\s*\d{3}\b|https?:\/\/|Error:|\bat \w+ \(/.test(text);
}

function sentence(reason: string): string {
  return reason.charAt(0).toUpperCase() + reason.slice(1);
}

/** Plain-English reason for a failed campaign, from the raw upstream error. */
export function friendlyJobError(error?: string | null): string {
  const reason = errorReason(error);
  if (reason) return `Nothing could be created: ${reason}`;
  const text = (error ?? "").replace(/\s+/g, " ").trim();
  if (!text || looksTechnical(text)) return "Something went wrong while creating this campaign. Please try again.";
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}

/** Plain-English message for a single image or video that failed, e.g. "Video generation failed: …". */
export function friendlyPostError(type: "image" | "video", error?: string | null): string {
  const what = type === "video" ? "Video" : "Image";
  const reason = errorReason(error);
  if (reason) return `${what} generation failed: ${reason}`;
  const text = (error ?? "").replace(/\s+/g, " ").trim();
  if (!text || looksTechnical(text)) return `${what} generation failed. Please try creating it again.`;
  return `${what} generation failed: ${text.length > 160 ? `${text.slice(0, 160)}…` : text}`;
}

/** Plain-English reason a change (edit or regenerate) didn't work, or null to use the default wording. */
export function friendlyEditError(error?: string | null): string | null {
  const reason = errorReason(error);
  if (reason) return sentence(reason);
  const text = (error ?? "").replace(/\s+/g, " ").trim();
  return !text || looksTechnical(text) ? null : text;
}
/** Where one post stands on one social account in Social Planner. */
export type PublishPlatform = {
  platform: string; account_name?: string | null;
  status: "draft" | "scheduled" | "published" | "partial" | "failed" | "deleted" | "cancelled" | string;
  ghl_status?: string | null; scheduled_at?: string | null; published_at?: string | null;
  error?: string | null; post_url?: string | null; checked_at?: string | null;
};
export type Post = {
  post_id: string; type: "image" | "video"; status: "generating" | "ready" | "failed";
  title?: string; caption?: string; hashtags?: string[]; platforms?: string[]; scheduled_for?: string;
  media?: { kind: "image" | "video" | "thumbnail"; url: string; mime_type?: string; seconds?: number }[]; error?: string | null;
  stage?: string | null;
  /** Kept up to date from Social Planner every 15 minutes (or straight away with sm/publish/sync). */
  publish_status?: "scheduled" | "draft" | "partial" | "failed" | "published" | "deleted" | "cancelled" | null; publish_error?: string | null;
  /** One entry per social account the post was sent to. */
  publish_platforms?: PublishPlatform[] | null;
  /** The kind of post, e.g. educational or offer (see POST_TYPES). */
  post_type?: string | null;
  /** Which engine makes a video post, set when the campaign is created (null for images). */
  video_provider?: VideoProvider | null;
  /** Claude Director videos: the story and the independent quality check. */
  director?: {
    logline?: string | null; pattern?: string | null; style?: string | null; voice?: string | null;
    qa?: { status?: "QA_PASSED" | "NEEDS_REVIEW" | "QA_UNVERIFIED" | string | null; scores?: Record<string, number> | null; summary?: string | null } | null;
  } | null;
  ghl_post_ids?: GhlPostRef[] | null; publish_requested_at?: string | null;
  /** "editing" while a change runs, "failed" when it didn't work (edit_error says why), null when idle. */
  edit_status?: "editing" | "failed" | null; edit_error?: string | null;
  /** Every result is kept; publishing uses current_version. */
  versions?: PostVersion[] | null; current_version?: number | null;
  /** Each platform's own caption and hashtags (the main ones are used where a platform has none). */
  platform_text?: Partial<Record<string, PlatformCaption | null>> | null;
  /** "upload" for a post made from the business's own file. */
  source?: string | null;
};
export type PostVersion = {
  version_id: number; version: number; source: string; instruction: string | null;
  media?: Post["media"]; created_at?: string;
};
