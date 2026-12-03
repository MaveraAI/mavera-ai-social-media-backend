// Emails when a business has used 80% and 100% of this month's tokens (once each a month), pointing to an upgrade:
// Compact Starter includes 10,000 tokens a month. Sent after content is created; never fails that request.
import type { Collections, SubAccountDoc } from '@/lib/db/mongo.server';
import { renderEmail } from '@/lib/email-template.server';
import { sendMail } from '@/lib/mail.server';
import { PLAN_MONTHLY_TOKENS, TOKENS_PER_IMAGE, TOKENS_PER_VIDEO_SECOND, formatTokens, isCompactPlan, monthKey } from '@/lib/mavera/tenant-shared';
import { tokenUsage } from '@/lib/mavera/tokens.server';
import { primaryFrontendUrl } from '@/config';

export type ContentUse = { month: string; tokens: { used: number; limit: number }; level: 0 | 80 | 100 };

/** This month's tokens used against the allowance, and the highest threshold reached. */
export async function contentUse(db: Collections, account: SubAccountDoc, now = new Date()): Promise<ContentUse> {
  const month = monthKey(now, account.timezone);
  const { used, limit, remaining, added = 0 } = await tokenUsage(db, account, month);
  // Bonus tokens the Mavera team added count too: 80% and 100% of everything this business has this month.
  const total = Math.max(0, limit + added);
  const pct = total > 0 ? (total - remaining) / total : 0;
  return { month, tokens: { used, limit }, level: pct >= 1 ? 100 : pct >= 0.8 ? 80 : 0 };
}

export function contentAlertEmail(name: string, use: ContentUse, plan: string | undefined, url: string) {
  const compact = isCompactPlan(plan);
  const all = use.level === 100;
  const starter = formatTokens(PLAN_MONTHLY_TOKENS['compact_starter']!);
  return renderEmail({
    subject: all ? `${name} has used this month's tokens` : `${name} has used 80% of this month's tokens`,
    preheader: compact ? 'Talk to us about more tokens.' : `Need more? Compact Starter includes ${starter} tokens a month.`,
    eyebrow: 'Your tokens this month',
    title: all ? "You've used this month's tokens" : "You've used 80% of this month's tokens",
    intro: `**${name}** has used **${formatTokens(use.tokens.used)} of ${formatTokens(use.tokens.limit)} tokens** this month (an AI image is ${TOKENS_PER_IMAGE} tokens, a video ${TOKENS_PER_VIDEO_SECOND} tokens a second).${all ? ' New content can be created again when your tokens renew next month.' : ''}`,
    card: compact
      ? { label: 'Need more?', title: 'Talk to us', subtitle: "You're on Mavera Compact, our biggest plan. We can set up more tokens for you." }
      : { label: 'Need more?', title: 'Upgrade to Mavera Compact', ticks: [`${starter} tokens a month for AI videos and images`, 'AI voice receptionist with 500 minutes', 'Social engagement, outreach and Mavera Chat'] },
    button: { label: compact ? 'Talk to us' : 'Upgrade my plan', url },
    smallPrint: 'You get this email once at 80% and once at 100% of your monthly tokens.',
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
