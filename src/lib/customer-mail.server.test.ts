import { afterEach, describe, expect, it, vi } from 'vitest';
import { sendCustomerEmail } from './customer-mail.server';

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
const mail = { to: 'customer@example.com', subject: 'Your video is ready', html: '<p>Hi</p>' };

describe('customer emails through the Mavera Socials email flow', () => {
  it('posts to, subject and html with the shared secret, and trusts only {"sent": true}', async () => {
    vi.stubEnv('SM_API_SECRET', 'secret');
    const fetchMock = vi.fn(async () => Response.json({ sent: true, to: mail.to }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(sendCustomerEmail(mail)).resolves.toBe(true);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://mavera.app.n8n.cloud/webhook/mavera-socials-email');
    expect((init.headers as Record<string, string>)['x-sm-secret']).toBe('secret');
    expect(JSON.parse(init.body as string)).toEqual(mail);
  });
  it('reports a failure when n8n refuses, says not sent, or cannot be reached', async () => {
    vi.stubEnv('SM_API_SECRET', 'secret');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })));
    await expect(sendCustomerEmail(mail)).resolves.toBe(false);
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ sent: false })));
    await expect(sendCustomerEmail(mail)).resolves.toBe(false);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
    await expect(sendCustomerEmail(mail)).resolves.toBe(false);
  });
});
