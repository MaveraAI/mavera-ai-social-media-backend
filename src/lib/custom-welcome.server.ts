// Special welcome emails for particular new accounts, used instead of the standard welcome email (everyone else
// keeps the standard one). Built for email apps: tables, inline styles and hosted images (social.mavera.ai/email/…),
// with the "Access your account" button and the prompts as real text so they can be copied.
import type { WelcomeInfo } from '@/lib/email-template.server';

type Mail = { subject: string; html: string; text: string };

/** Where the email images are served (the Social app's public folder). */
const assets = () => `${(process.env['EMAIL_ASSETS_URL'] || 'https://social.mavera.ai').replace(/\/$/, '')}/email`;

/** The Social app (where the Copy page is). */
const appUrl = () => (process.env['EMAIL_ASSETS_URL'] || 'https://social.mavera.ai').replace(/\/$/, '');

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const FONT = "'Montserrat','Segoe UI',Helvetica,Arial,sans-serif";
const INK = '#14101f';
const GREY = '#5c5670';
const VIOLET = '#7b2de8';

/** The Mavera AI welcome experience (two ready-made video prompts), designed for Cronin. */
function croninWelcome(url: string, info: WelcomeInfo, email: string): Mail {
  const img = `${assets()}/welcome-cronin`;
  const name = (info.brandName || 'Cronin').trim();
  const href = esc(url);
  // The access link works for 1 hour; this opens "Forgot your password?" with their email filled in.
  const forgotLink = `${appUrl()}/auth?forgot=1&email=${encodeURIComponent(email)}`;
  const videos = [
    { n: 'Video 01', title: 'Invest with Nuha', thumb: 'thumb1.png', prompt: "Create a premium animated video introducing Nuha as a trusted property investment adviser in Abu Dhabi. Showcase Modon's Hudayriyat Island, luxury properties and exceptional lifestyles through cinematic storytelling, elegant animation and a warm, engaging female voice." },
    { n: 'Video 02', title: 'Cronin Real Estate', thumb: 'thumb2.png', prompt: 'Create a premium cinematic animated brand video showcasing Cronin Real Estate, its property expertise since 2008 and its services across buying, selling, investing, leasing, management and relocation in Abu Dhabi. Use elegant visuals, emotional storytelling and a warm male voice.' },
  ];
  // Email apps can't copy, so Copy opens a page that copies the prompt in one tap (social.mavera.ai/copy).
  const copyLink = (v: { n: string; title: string; prompt: string }) =>
    `${appUrl()}/copy?${new URLSearchParams({ title: `${v.n} | ${v.title}`, text: v.prompt }).toString()}`;
  const cards = videos.map((v) => `
  <tr><td style="padding:0 24px 16px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;border:1px solid #ece6fb;border-radius:16px;">
      <tr>
        <td width="130" valign="top" style="padding:16px 0 16px 16px;"><img src="${img}/${v.thumb}" width="130" alt="" style="display:block;width:130px;height:auto;border:0;border-radius:10px;"></td>
        <td valign="top" style="padding:14px 12px 16px 16px;font-family:${FONT};">
          <p style="margin:0 0 6px;font-size:16px;font-weight:bold;color:${INK};"><span style="color:${VIOLET};">${v.n}</span> <span style="color:#c9b8f5;">|</span> ${esc(v.title)}</p>
          <p style="margin:0;font-size:12.5px;line-height:1.55;color:${GREY};">${esc(v.prompt)}</p>
        </td>
        <td width="92" valign="middle" style="padding:0 16px 0 0;">
          <a href="${esc(copyLink(v))}" style="text-decoration:none;"><img src="${img}/copy.png" width="80" alt="Copy" style="display:block;width:80px;height:auto;border:0;"></a>
        </td>
      </tr>
    </table>
  </td></tr>`).join('');

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Welcome to Mavera AI</title></head>
<body style="margin:0;padding:0;background:#f4f1fb;">
<div style="display:none;max-height:0;overflow:hidden;">Thank you for choosing us. Your AI creative team is ready to bring your ideas to life.</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f1fb;"><tr><td align="center" style="padding:24px 10px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#ffffff;font-family:${FONT};color:${INK};">
  <tr><td><img src="${img}/header.png" width="600" alt="mavera.ai · activate the supercharged version of you" style="display:block;width:100%;max-width:600px;height:auto;border:0;"></td></tr>
  <tr><td style="padding:12px 24px 8px 40px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
      <td valign="middle" style="font-family:${FONT};">
        <p style="margin:0 0 8px;font-size:15px;font-weight:bold;color:${INK};">Hi ${esc(name)},</p>
        <h1 style="margin:0;font-size:34px;line-height:1.05;font-weight:800;letter-spacing:-0.5px;color:${INK};">Welcome to<br><span style="color:${VIOLET};">Mavera AI.</span></h1>
        <p style="margin:14px 0 22px;font-size:15px;line-height:1.55;color:${GREY};">Thank you for choosing us. Your AI creative team is ready to bring your ideas to life.</p>
        <table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="border-radius:999px;background:${VIOLET};background-image:linear-gradient(180deg,#8b3ff2,#6a1fd6);">
          <a href="${href}" style="display:inline-block;padding:14px 28px;font-family:${FONT};font-size:15px;font-weight:bold;color:#ffffff;text-decoration:none;border-radius:999px;">Access your account &rarr;</a>
        </td></tr></table>
        <p style="margin:10px 0 0;font-family:${FONT};font-size:12px;color:#8a849c;">Link expired? <a href="${esc(forgotLink)}" style="color:${VIOLET};font-weight:bold;text-decoration:none;">Reset your password</a></p>
      </td>
      <td width="230" valign="middle" align="right"><img src="${img}/laptop.png" width="230" alt="" style="display:block;width:230px;height:auto;border:0;"></td>
    </tr></table>
  </td></tr>
  <tr><td style="padding:24px 40px 14px;font-family:${FONT};font-size:15px;line-height:1.5;color:#2c2836;">
    <span style="display:inline-block;padding-left:12px;border-left:3px solid ${VIOLET};">Let's create your first two videos. Simply copy either prompt below into your AI Producer.</span>
  </td></tr>
  ${cards}
  <tr><td align="center" style="padding:14px 24px 6px;"><img src="${img}/tagline.png" width="420" alt="Let's get your business supercharged!" style="display:block;width:420px;max-width:100%;height:auto;border:0;"></td></tr>
  <tr><td><img src="${img}/footer.png" width="600" alt="Create faster · Produce more · Grow your brand" style="display:block;width:100%;max-width:600px;height:auto;border:0;"></td></tr>
  <tr><td style="padding:22px 40px 28px;background:#ffffff;font-family:${FONT};font-size:13px;line-height:1.6;color:#5c5670;">
    <b style="color:#14101f;">Need a hand?</b> Contact <a href="mailto:support@mavera.ai" style="color:${VIOLET};text-decoration:none;font-weight:bold;">support@mavera.ai</a><br><br>
    <span style="font-size:12px;color:#8a849c;">Mavera AI &middot; <a href="https://mavera.ai" style="color:${VIOLET};text-decoration:none;">mavera.ai</a></span>
  </td></tr>
</table>
</td></tr></table>
</body></html>`;

  const text = [
    `Hi ${name},`, '', 'Welcome to Mavera AI.', 'Thank you for choosing us. Your AI creative team is ready to bring your ideas to life.', '',
    `Access your account: ${url}`, `Link expired? Reset your password: ${appUrl()}/auth?forgot=1&email=${encodeURIComponent(email)}`, '',
    "Let's create your first two videos. Simply copy either prompt below into your AI Producer.", '',
    ...videos.flatMap((v) => [`${v.n} | ${v.title}`, v.prompt, '']),
    "Let's get your business supercharged!", '', 'Need a hand? Contact support@mavera.ai', 'Mavera AI · https://mavera.ai',
  ].join('\n');
  return { subject: 'Welcome to Mavera AI', html, text };
}

/** Accounts that get a special welcome email instead of the standard one (by login email). */
const CUSTOM_WELCOMES: Record<string, (url: string, info: WelcomeInfo, email: string) => Mail> = {
  'kehisa2741@aluminico.com': croninWelcome,
  'a.nouha@hotmail.fr': croninWelcome,
  'supermav@mavera.ai': croninWelcome,
};

/** The special welcome email for this new account, or null for the standard one. */
export function customWelcome(email: string, url: string, info: WelcomeInfo): Mail | null {
  const make = CUSTOM_WELCOMES[email.trim().toLowerCase()];
  return make ? make(url, info, email.trim().toLowerCase()) : null;
}
