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
export type AccessRole = 'admin' | 'member';
export function canManage(role: AccessRole) { return role === 'admin'; }
export function monthKey(date: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat('en', { timeZone: timezone, year: 'numeric', month: '2-digit' }).formatToParts(date);
  return `${parts.find(p => p.type === 'year')?.value}-${parts.find(p => p.type === 'month')?.value}`;
}
export function remainingVideos(limit: number, charged: number) { return Math.max(0, limit - charged); }
export const remaining = (limit: number, used: number) => Math.max(0, limit - used);
/** Usage for one month: videos and images each have their own allowance. */
export type MonthlyUsage = { month: string; limit: number; used: number; remaining: number; images: { limit: number; used: number; remaining: number } };
export function belongsToClient(expected: string, actual: string) { return expected === actual; }