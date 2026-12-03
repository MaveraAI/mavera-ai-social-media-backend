// A business's token balance this month: AI images and videos from its requests (video_reservations) plus the videos
// our production team delivered (token_charges, written once per video at Mark Ready).
import type { ClientSession } from 'mongodb';
import type { Collections, TokenChargeDoc, VideoReservationDoc } from '@/lib/db/mongo.server';
import { TOKENS_PER_IMAGE, TOKENS_PER_VIDEO_SECOND, formatTokens, tokenAllowance, videoTokens, type TokenCharge, type TokenUsage } from '@/lib/mavera/tenant-shared';

type ReservationRow = Pick<VideoReservationDoc, 'charged' | 'state'> & Partial<Pick<VideoReservationDoc, 'images' | 'images_charged' | 'video_seconds' | 'video_rate' | 'kind' | 'created_at'>>;

/** Images a request still counts: released ones give everything back, finished ones keep only the images created. */
export const reservationImages = (r: ReservationRow) => (r.state === 'released' ? 0 : r.images_charged ?? r.images ?? 0);
/** AI video seconds a request counts (managed videos have no video_seconds here: they're charged at delivery). */
export const reservationVideoSeconds = (r: ReservationRow) => (r.state === 'released' || !r.video_seconds ? 0 : r.charged * r.video_seconds);
export const reservationTokens = (r: ReservationRow) =>
  reservationImages(r) * TOKENS_PER_IMAGE + (r.state === 'released' || !r.video_seconds ? 0 : r.charged * videoTokens(r.video_seconds, r.video_rate ?? TOKENS_PER_VIDEO_SECOND));

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

function reservationLabel(r: ReservationRow) {
  if (r.kind === 'revise') return 'Video change';
  const images = reservationImages(r);
  const videos = r.video_seconds && r.state !== 'released' ? r.charged : 0;
  return ['Campaign:', [images ? plural(images, 'image') : '', videos ? `${plural(videos, 'AI video')} (${r.video_seconds} s each)` : ''].filter(Boolean).join(', ')].join(' ');
}

/** This month's tokens for a business (inside a transaction when `session` is given). */
export async function tokenUsage(db: Collections, account: Parameters<typeof tokenAllowance>[0] & { id: string }, month: string, session?: ClientSession): Promise<TokenUsage> {
  const opts = session ? { session } : {};
  // One after the other: operations in one transaction must not run in parallel.
  const rows = await db.reservations.find({ sub_account_id: account.id, month_key: month }, { ...opts, projection: { _id: 0, charged: 1, images: 1, images_charged: 1, video_seconds: 1, video_rate: 1, state: 1, kind: 1, created_at: 1 } }).toArray();
  const charges = await db.tokenCharges.find({ sub_account_id: account.id, month_key: month }, { ...opts, projection: { _id: 0 } }).toArray();
  return summarise(tokenAllowance(account), rows, charges);
}

export function summarise(allowance: number, rows: ReservationRow[], charges: (Pick<TokenChargeDoc, 'tokens' | 'seconds' | 'label' | 'created_at'> & { kind?: TokenChargeDoc['kind'] })[]): TokenUsage {
  const adjustments = charges.filter((c) => c.kind === 'adjustment');
  const videos = charges.filter((c) => c.kind !== 'adjustment');
  // Adjustments store tokens taken, like every charge: adding 1,000 tokens is -1,000.
  const added = adjustments.reduce((n, c) => n - c.tokens, 0);
  // Used and the monthly total stay as they are (4,548 / 5,960); tokens the Mavera team adds are a bonus on top of
  // what's left (1,412 left + 2 bonus), spent once the plan's tokens run out. Tokens removed come off what's left.
  const limit = allowance;
  const used = rows.reduce((n, r) => n + reservationTokens(r), 0) + videos.reduce((n, c) => n + c.tokens, 0);
  const available = Math.max(0, allowance + added - used);
  const planLeft = Math.min(Math.max(0, allowance - used), available);
  const history: (TokenCharge & { t: number })[] = [
    ...rows.filter((r) => reservationTokens(r) > 0).map((r) => {
      const at = r.created_at ?? new Date(0);
      return { at: at.toISOString(), t: at.getTime(), label: reservationLabel(r), tokens: reservationTokens(r) };
    }),
    // Tokens the Mavera team added or removed change the balance but aren't listed in the history.
    ...videos.map((c) => ({ at: c.created_at.toISOString(), t: c.created_at.getTime(), label: c.label, tokens: c.tokens })),
  ];
  return {
    limit, used, remaining: available, bonus: available - planLeft, allowance, added,
    images: rows.reduce((n, r) => n + reservationImages(r), 0),
    videos: rows.reduce((n, r) => n + (r.state === 'released' || !r.video_seconds ? 0 : r.charged), 0) + videos.length,
    video_seconds: rows.reduce((n, r) => n + reservationVideoSeconds(r), 0) + videos.reduce((n, c) => n + (c.seconds ?? 0), 0),
    history: history.sort((a, b) => b.t - a.t).slice(0, 100).map(({ t: _t, ...h }) => h),
  };
}

/** "This needs 960 tokens and 400 are left this month." */
export function notEnoughTokens(needed: number, left: number) {
  return `Not enough tokens: this needs ${formatTokens(needed)} tokens and ${formatTokens(left)} ${left === 1 ? 'is' : 'are'} left this month. Choose fewer images or videos, or upgrade your plan in Manage plan & billing.`;
}
