// Customer emails about their content (e.g. "Your video is ready") go out through n8n's Mavera Socials email
// flow, from aiproducer@mavera.ai as "Mavera Studio". Same body as the onboarding email flow, plus the shared
// x-sm-secret header. Override the address with CUSTOMER_EMAIL_WEBHOOK_URL.
const mask = (email: string) => email.replace(/^(.).*@/, '$1***@');

export const CUSTOMER_EMAIL_SENDER = 'Mavera Studio <aiproducer@mavera.ai>';
const url = () => process.env['CUSTOMER_EMAIL_WEBHOOK_URL'] || 'https://mavera.app.n8n.cloud/webhook/mavera-socials-email';

/** Sends one customer email through n8n. Returns whether n8n confirmed it was sent ({ "sent": true }). */
export async function sendCustomerEmail(mail: { to: string; subject: string; html: string }): Promise<boolean> {
  const secret = process.env['SM_API_SECRET'];
  if (!secret) return false;
  try {
    const res = await fetch(url(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-sm-secret': secret },
      body: JSON.stringify({ to: mail.to, subject: mail.subject, html: mail.html }),
      signal: AbortSignal.timeout(20_000),
    });
    const body = await res.json().catch(() => ({})) as { sent?: boolean };
    if (!res.ok || body.sent !== true) {
      console.error(`[mail] Customer email via n8n failed for ${mask(mail.to)} (status ${res.status})`);
      return false;
    }
    console.info(`[mail] Customer email sent via n8n to ${mask(mail.to)}`);
    return true;
  } catch (error) {
    console.error(`[mail] Customer email via n8n failed for ${mask(mail.to)}`, error instanceof Error ? error.name : error);
    return false;
  }
}
