// The single source of truth for what a new sub-account gets. Every creation
// path (brand form, "Import existing brands", the provisioning API) uses this,
// so all new accounts receive exactly the same plan and allowances.
//
// Configure without code changes:
//   DEFAULT_PLAN_NAME              (default: "default")
//   DEFAULT_MONTHLY_VIDEO_LIMIT    (default: 10)
//   DEFAULT_MONTHLY_IMAGE_LIMIT    (default: 30)
// Agency admins can change each brand's allowances afterwards.
import { DEFAULT_MONTHLY_LIMITS, PLAN_LABELS, type PlatformProduct } from '@/lib/mavera/tenant-shared';

export type Plan = { name: string; monthly_video_limit: number; monthly_image_limit: number };

function limitFrom(env: Record<string, string | undefined>, key: string, fallback: number) {
  const raw = env[key];
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 100_000) {
    console.error(`[plans] ${key} must be a whole number from 0 to 100000; using ${fallback}.`);
    return fallback;
  }
  return parsed;
}

export function defaultPlan(env: Record<string, string | undefined> = process.env): Plan {
  return {
    name: env['DEFAULT_PLAN_NAME']?.trim() || 'default',
    monthly_video_limit: limitFrom(env, 'DEFAULT_MONTHLY_VIDEO_LIMIT', DEFAULT_MONTHLY_LIMITS.videos),
    monthly_image_limit: limitFrom(env, 'DEFAULT_MONTHLY_IMAGE_LIMIT', DEFAULT_MONTHLY_LIMITS.images),
  };
}

// ---------- Paid plans (mavera.ai/pricing) ----------
// What each plan unlocks and its monthly allowances. Stripe purchases send the plan name to the provisioning API
// (and plan changes to /subscriptions/update). Video and image allowances follow DEFAULT_MONTHLY_*_LIMIT.
// Mavera Front Desk has the options Solo, Socials, Solo + Socials and Growth Team; Mavera Compact has Starter and
// Professional. Voice minutes and tokens are the pricing page's. Still to confirm with the business: Compact minutes
// (we were also told 1,000) and whether Solo + Socials is simply both allowances together.

export const PLAN_IDS = ['socials', 'solo', 'solo_socials', 'growth_team', 'compact_starter', 'compact_professional'] as const;
export type PlanId = (typeof PLAN_IDS)[number];
/** The parts of the platform a plan opens: Social, Front Desk (AI call answering) and Mavera Chat. */
export type Product = PlatformProduct;

export type PaidPlan = Plan & {
  id: PlanId;
  label: string;
  products: Product[];
  monthly_voice_minutes: number;
  monthly_automation_tokens: number;
};

const CATALOGUE: Record<PlanId, { label: string; products: Product[]; content: boolean; monthly_voice_minutes: number; monthly_automation_tokens: number }> = {
  socials: { label: 'Mavera Front Desk Socials', products: ['socials'], content: true, monthly_voice_minutes: 0, monthly_automation_tokens: 750 },
  solo: { label: 'Mavera Front Desk Solo', products: ['front_desk'], content: false, monthly_voice_minutes: 30, monthly_automation_tokens: 500 },
  solo_socials: { label: 'Mavera Front Desk Solo + Socials', products: ['socials', 'front_desk'], content: true, monthly_voice_minutes: 30, monthly_automation_tokens: 1250 },
  growth_team: { label: 'Mavera Front Desk Growth Team', products: ['socials', 'front_desk'], content: true, monthly_voice_minutes: 300, monthly_automation_tokens: 4000 },
  compact_starter: { label: 'Mavera Compact Starter', products: ['socials', 'front_desk', 'chat'], content: true, monthly_voice_minutes: 500, monthly_automation_tokens: 10000 },
  compact_professional: { label: 'Mavera Compact Professional', products: ['socials', 'front_desk', 'chat'], content: true, monthly_voice_minutes: 1250, monthly_automation_tokens: 25000 },
};

/** A paid plan with its allowances. Plans without Social content get no videos or images. */
export function planFor(id: PlanId, env: Record<string, string | undefined> = process.env): PaidPlan {
  const p = CATALOGUE[id];
  const content = defaultPlan(env);
  return {
    id, name: id, label: PLAN_LABELS[id] ?? p.label, products: [...p.products],
    monthly_video_limit: p.content ? content.monthly_video_limit : 0,
    monthly_image_limit: p.content ? content.monthly_image_limit : 0,
    monthly_voice_minutes: p.monthly_voice_minutes,
    monthly_automation_tokens: p.monthly_automation_tokens,
  };
}
