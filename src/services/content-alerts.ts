// Emails when a business has used 80% and 100% of this month's videos or images (once each a month), pointing to
// an upgrade: Compact includes 20 videos and 60 images. Sent after content is created; never fails that request.
import type { Collections, SubAccountDoc } from '@/lib/db/mongo.server';
import { renderEmail } from '@/lib/email-template.server';
import { sendMail } from '@/lib/mail.server';
import { isCompactPlan, monthKey } from '@/lib/mavera/tenant-shared';
import { imagesUsed } from '@/lib/mavera/tenant.server';
import { defaultPlan } from '@/lib/mavera/plans.server';
import { primaryFrontendUrl } from '@/config';

export type ContentUse = { month: string; videos: { used: number; limit: number }; images: { used: number; limit: number }; level: 0 | 80 | 100 };

/** This month's videos and images used against the allowance, and the highest threshold reached. */
export async function contentUse(db: Collections, account: SubAccountDoc, now = new Date()): Promise<ContentUse> {
  const month = monthKey(now, account.timezone);
  const rows = await db.reservations.find({ sub_account_id: account.id, month_key: month }, { projection: { _id: 0, charged: 1, images: 1, images_charged: 1, state: 1 } }).toArray();
  const videos = { used: rows.reduce((n, r) => n + r.charged, 0), limit: account.monthly_video_limit };
  const images = { used: imagesUsed(rows), limit: account.monthly_image_limit ?? defaultPlan().monthly_image_limit };
  const pct = Math.max(...[videos, images].filter((x) => x.limit > 0).map((x) => x.used / x.limit), 0);
  return { month, videos, images, level: pct >= 1 ? 100 : pct >= 0.8 ? 80 : 0 };
}

export function contentAlertEmail(name: string, use: ContentUse, plan: string | undefined, url: string) {
  const compact = isCompactPlan(plan);
  const all = use.level === 100;
  return renderEmail({
    subject: all ? `${name} has used this month's content allowance` : `${name} has used 80% of this month's content`,
    preheader: compact ? 'Talk to us about more videos and images.' : 'Need more? Compact includes 20 videos and 60 images a month.',
    eyebrow: 'Your content this month',
    title: all ? "You've used this month's allowance" : "You've used 80% of this month's content",
    intro: `**${name}** has used **${use.videos.used} of ${use.videos.limit} videos** and **${use.images.used} of ${use.images.limit} images** this month.${all ? ' New content can be created again when your allowance renews next month.' : ''}`,
    card: compact
      ? { label: 'Need more?', title: 'Talk to us', subtitle: "You're on Mavera Compact, our biggest plan. We can set up more videos and images for you." }
      : { label: 'Need more?', title: 'Upgrade to Mavera Compact', ticks: ['20 AI videos and 60 AI images a month', 'AI voice receptionist with 1,000 minutes', 'Social engagement, outreach and Mavera Chat'] },
    button: { label: compact ? 'Talk to us' : 'Upgrade my plan', url },
    smallPrint: 'You get this email once at 80% and once at 100% of your monthly allowance.',
  });
}

/** Sends the 80% or 100% email to the business's admins if this month's hasn't gone yet. */
export async function maybeSendContentAlert(db: Collections, accountId: string, now = new Date()) {
  try {
    const account = await db.subAccounts.findOne({ id: accountId });
    if (!account) return;
    const use = await contentUse(db, account, now);
    if (!use.level) return;
    const sent = account.content_alerts;
    const levels = sent?.month === use.month ? sent.levels : [];
    if (levels.includes(use.level)) return;
    const admins = await db.subAccountMemberships.find({ sub_account_id: accountId, role: 'admin', revoked_at: null }).toArray();
    const users = admins.length ? await db.users.find({ _id: { $in: admins.map((a) => a.user_id) } }).toArray() : [];
    const mail = contentAlertEmail(account.name, use, account.plan, `${primaryFrontendUrl()}/billing`);
    let any = false;
    for (const u of users) any = (await sendMail({ to: u.email, ...mail }).catch(() => false)) || any;
    if (any || !users.length) {
      await db.subAccounts.updateOne({ id: accountId }, { $set: { content_alerts: { month: use.month, levels: [...levels, use.level, ...(use.level === 100 ? [80] : [])] } } });
    }
  } catch (error) {
    console.warn('[content-alerts] Could not send the allowance email', error instanceof Error ? error.message : error);
  }
}
