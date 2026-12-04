export type SubAccount = {
  id: string; agency_id: string; client_id: string; name: string; timezone: string; monthly_video_limit: number; monthly_image_limit: number;
  /** What the business calls its AI Social Media Growth Manager (chosen in onboarding); null = the default name. */
  assistant_name?: string | null;
  /** The plan bought on mavera.ai/pricing (see PLAN_LABELS) and what it opens. Missing on older data: Socials. */
  plan?: string | null;
  products?: PlatformProduct[];
  /** From Stripe: active, past_due (still open while payment is retried) or cancelled. */
  subscription_status?: SubscriptionStatus | null;
  monthly_voice_minutes?: number;
  /** Videos are made by our production team (customers see the production overview while they are made). On unless false. */
  managed_videos?: boolean;
  /** Tokens a month for AI images and videos (missing on older accounts: the plan's tokens apply, see tokenAllowance). */
  monthly_tokens?: number;
};
/** The parts of the Mavera platform a plan opens: Social, Front Desk (AI call answering) and Mavera Chat. */
export type PlatformProduct = 'socials' | 'front_desk' | 'chat';
export type SubscriptionStatus = 'active' | 'past_due' | 'cancelled';
/** Plan names exactly as on mavera.ai/pricing. */
export const PLAN_LABELS: Record<string, string> = {
  socials: 'Mavera Socials',
  solo: 'Mavera Front Desk Solo',
  solo_socials: 'Mavera Front Desk Solo + Socials',
  growth_team: 'Mavera Front Desk Growth Team',
  compact: 'Mavera Compact',
  compact_starter: 'Mavera Compact Starter',
  compact_professional: 'Mavera Compact Professional',
};
/** Mavera Compact, either option (compact on its own is from before Starter and Professional). */
export const isCompactPlan = (plan: string | null | undefined) => plan === 'compact' || plan === 'compact_starter' || plan === 'compact_professional';
/** What a business's plan opens. Businesses from before plans have Socials. */
export const productsOf = (account: { products?: PlatformProduct[] | null | undefined }): PlatformProduct[] => account.products ?? ['socials'];
export const hasProduct = (account: { products?: PlatformProduct[] | null | undefined }, product: PlatformProduct) => productsOf(account).includes(product);
/** Longest name for the AI Social Media Growth Manager. */
export const ASSISTANT_NAME_MAX = 40;
/** Allowances every brand gets unless the agency changes them. */
export const DEFAULT_MONTHLY_LIMITS = { videos: 10, images: 30 } as const;

// ---------- Tokens ----------
// One monthly balance for everything a business creates: an AI image costs 106 tokens, a video 20, 40 or 60 tokens a
// second depending on how many AI agents make it (12, 24 or 36).
// AI images and videos are taken when they are requested (failed ones are given back); a video our production team
// makes is taken when it's marked ready, from its actual length.
export const TOKENS_PER_IMAGE = 106;
/** A video's tokens a second when nothing says how many agents made it (24 agents). */
export const TOKENS_PER_VIDEO_SECOND = 40;
/** Video tokens a second by the number of AI agents: 12 takes longer, 24 is quicker, 36 makes the best video. */
export const VIDEO_TOKENS_BY_AGENTS: Record<number, number> = { 12: 20, 24: 40, 36: 60 };
/** The agents a campaign uses when none are chosen (40 tokens a second, the price before agents could be chosen). */
export const DEFAULT_AGENTS = 24;
/** Video tokens a second for this many agents. */
export const videoRate = (agents?: number | null) => VIDEO_TOKENS_BY_AGENTS[agents ?? DEFAULT_AGENTS] ?? TOKENS_PER_VIDEO_SECOND;
/** The length a video is counted at when nothing says otherwise (also the estimate for a managed video's request). */
export const DEFAULT_VIDEO_SECONDS = 8;
/** Tokens a month for each plan on mavera.ai/pricing (Socials £149 = 5,960; Compact Starter 10,000; Compact Professional 25,000). */
export const PLAN_MONTHLY_TOKENS: Record<string, number> = {
  socials: 5960, solo: 0, solo_socials: 5960, growth_team: 5960, compact: 10000, compact_starter: 10000, compact_professional: 25000,
};
/** A business's tokens a month: what the agency set, else its plan's (a cancelled plan has none). */
export function tokenAllowance(account: { monthly_tokens?: number | null | undefined; plan?: string | null | undefined; subscription_status?: string | null | undefined }) {
  if (typeof account.monthly_tokens === 'number') return account.monthly_tokens;
  if (account.subscription_status === 'cancelled') return 0;
  return PLAN_MONTHLY_TOKENS[account.plan ?? 'socials'] ?? PLAN_MONTHLY_TOKENS['socials']!;
}
/** Tokens for a video of this length, in whole seconds (part of a second is not counted: 79.2 s is 79 s). */
export const videoTokens = (seconds: number, perSecond = TOKENS_PER_VIDEO_SECOND) => Math.floor(Math.max(0, seconds)) * perSecond;
/** Tokens a request needs: images now, videos at their length and the agents' rate a second. */
export const requestTokens = (images: number, videos: number, seconds: number | null | undefined, perSecond = TOKENS_PER_VIDEO_SECOND) =>
  images * TOKENS_PER_IMAGE + videos * videoTokens(seconds ?? DEFAULT_VIDEO_SECONDS, perSecond);
/** "5,960" */
export const formatTokens = (n: number) => Math.round(n).toLocaleString('en-GB');
/** One line of a business's token history this month: tokens taken (negative = tokens added by the Mavera team). */
export type TokenCharge = { at: string; label: string; tokens: number };
/**
 * This month's tokens. `limit` is what the business has this month: its monthly `allowance` plus the tokens the Mavera
 * team `added` (negative when taken away). `used` is images and videos; `videos` counts the videos charged.
 */
export type TokenUsage = {
  limit: number; used: number; remaining: number; images: number; videos?: number; video_seconds: number; history: TokenCharge[];
  allowance?: number; added?: number;
  /** Part of `remaining` that is bonus: tokens the Mavera team added, still unspent. `remaining - bonus` is left of the plan. */
  bonus?: number;
};
/** Shortest password an agency admin can set for a new agency admin. */
export const AGENCY_ADMIN_PASSWORD_MIN = 8;
/** Largest single change an agency admin can make to a business's tokens this month. */
export const MAX_TOKEN_ADJUSTMENT = 1_000_000;
export type AccessRole = 'admin' | 'member';
export function canManage(role: AccessRole) { return role === 'admin'; }
export function monthKey(date: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat('en', { timeZone: timezone, year: 'numeric', month: '2-digit' }).formatToParts(date);
  return `${parts.find(p => p.type === 'year')?.value}-${parts.find(p => p.type === 'month')?.value}`;
}
export function remainingVideos(limit: number, charged: number) { return Math.max(0, limit - charged); }
export const remaining = (limit: number, used: number) => Math.max(0, limit - used);
/** Usage for one month. `tokens` is the balance customers see; the video and image counts are kept for older screens. */
export type MonthlyUsage = { month: string; limit: number; used: number; remaining: number; images: { limit: number; used: number; remaining: number }; tokens?: TokenUsage };
export function belongsToClient(expected: string, actual: string) { return expected === actual; }