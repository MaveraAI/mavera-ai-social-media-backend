// The single source of truth for what a new sub-account gets. Every creation
// path (brand form, "Import existing brands", the provisioning API) uses this,
// so all new accounts receive exactly the same plan and allowances.
//
// Configure without code changes:
//   DEFAULT_PLAN_NAME              (default: "default")
//   DEFAULT_MONTHLY_VIDEO_LIMIT    (default: 10)
//   DEFAULT_MONTHLY_IMAGE_LIMIT    (default: 30)
// Agency admins can change each brand's allowances afterwards.
import { DEFAULT_MONTHLY_LIMITS, PLAN_LABELS, PLAN_MONTHLY_TOKENS, type PlatformProduct } from '@/lib/mavera/tenant-shared';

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

// ---------- Paid plans (Mavera subscription structure) ----------
// Front Desk (Solo), Social, Growth Team and Compact, as in the subscription table; the Solo + Socials bundle is
// Front Desk and Social together. Stripe purchases send the plan name to the provisioning API (and plan changes to
// /subscriptions/update). Extra Front Desk minutes: 25p each on Front Desk; still to be decided for Growth Team and
// Compact.

export const PLAN_IDS = ['socials', 'solo', 'solo_socials', 'growth_team', 'compact', 'compact_starter', 'compact_professional'] as const;
export type PlanId = (typeof PLAN_IDS)[number];
/** The parts of the platform a plan opens: Social, Front Desk (AI voice receptionist) and Mavera Chat. */
export type Product = PlatformProduct;

export type PaidPlan = Plan & {
  id: PlanId;
  label: string;
  products: Product[];
  monthly_voice_minutes: number;
  /** UK phone numbers included. */
  phone_numbers: number;
  /** People the AI can reach out to each month (lead discovery and outreach). */
  monthly_outreach_people: number;
  /** Price of each extra Front Desk minute in pence; null while it is still to be decided. */
  extra_minute_pence: number | null;
  /** Tokens a month for AI images (106 each) and videos (40 a second). */
  monthly_tokens: number;
};

type Allowances = Omit<PaidPlan, 'id' | 'name' | 'label' | 'monthly_tokens'>;
const CATALOGUE: Record<PlanId, Allowances> = {
  socials: { products: ['socials'], monthly_video_limit: 10, monthly_image_limit: 30, monthly_voice_minutes: 0, phone_numbers: 0, monthly_outreach_people: 0, extra_minute_pence: null },
  solo: { products: ['front_desk'], monthly_video_limit: 0, monthly_image_limit: 0, monthly_voice_minutes: 30, phone_numbers: 1, monthly_outreach_people: 0, extra_minute_pence: 25 },
  solo_socials: { products: ['socials', 'front_desk'], monthly_video_limit: 10, monthly_image_limit: 30, monthly_voice_minutes: 30, phone_numbers: 1, monthly_outreach_people: 0, extra_minute_pence: 25 },
  growth_team: { products: ['socials', 'front_desk', 'chat'], monthly_video_limit: 10, monthly_image_limit: 30, monthly_voice_minutes: 300, phone_numbers: 1, monthly_outreach_people: 4000, extra_minute_pence: null },
  compact: { products: ['socials', 'front_desk', 'chat'], monthly_video_limit: 20, monthly_image_limit: 60, monthly_voice_minutes: 1000, phone_numbers: 1, monthly_outreach_people: 4000, extra_minute_pence: null },
  // Compact's two options on mavera.ai/pricing: Professional has 2.5x Starter's allowances (confirmed with Usman).
  compact_starter: { products: ['socials', 'front_desk', 'chat'], monthly_video_limit: 20, monthly_image_limit: 60, monthly_voice_minutes: 500, phone_numbers: 1, monthly_outreach_people: 4000, extra_minute_pence: null },
  compact_professional: { products: ['socials', 'front_desk', 'chat'], monthly_video_limit: 50, monthly_image_limit: 150, monthly_voice_minutes: 1250, phone_numbers: 1, monthly_outreach_people: 10000, extra_minute_pence: null },
};

/** A paid plan with its allowances. */
export function planFor(id: PlanId): PaidPlan {
  const p = CATALOGUE[id];
  return { id, name: id, label: PLAN_LABELS[id] ?? id, ...p, monthly_tokens: PLAN_MONTHLY_TOKENS[id] ?? 0, products: [...p.products] };
}
