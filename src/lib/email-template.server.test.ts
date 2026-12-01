import { describe, expect, it, vi } from 'vitest';
import { accountDeletedEmail, confirmEmail, invitationEmail, renderEmail, resetPasswordEmail, welcomeEmail } from './email-template.server';

vi.stubEnv('FRONTEND_URL', 'https://social.mavera.ai');

describe('branded emails', () => {
  it('welcome email shows what they get, the allowances and the set-password button, but no brand', () => {
    const m = welcomeEmail('https://api.example/reset/abc?callbackURL=x', { name: 'Test User', brandName: 'API Test Brand', videos: 10, images: 30 });
    expect(m.subject).toBe('Set up your Mavera Front Desk Socials account');
    expect(m.html).toContain('Welcome to Mavera Front Desk Socials, Test');
    expect(m.html).not.toContain('API Test Brand');
    expect(m.html).not.toContain('Your brand');
    expect(m.html).toContain('What you get');
    expect(m.html).toContain('10 videos per month');
    expect(m.html).toContain('30 images per month');
    expect(m.html).toContain('href="https://api.example/reset/abc?callbackURL=x"');
    expect(m.html).toContain('src="https://mavera.ai/logo.png"');
    expect(m.html).toContain('activate the supercharged version of you.');
    expect(m.text).toContain('Set my password: https://api.example/reset/abc?callbackURL=x');
  });

  it('confirm, reset and invitation emails have their own heading and button', () => {
    expect(confirmEmail('https://x/verify', 'Shahid Satti').html).toMatch(/Welcome to Mavera AI, Shahid[\s\S]*Confirm my email/);
    expect(resetPasswordEmail('https://x/reset', null).html).toMatch(/Reset your password<[\s\S]*Choose a new password/);
    const invite = invitationEmail('https://social.mavera.ai/invite?token=t', 'Mavera Internal', 'member', new Date('2026-11-26T12:00:00Z'));
    expect(invite.subject).toBe("You're invited to Mavera Internal on Mavera AI");
    expect(invite.html).toContain('as a <strong>member</strong>');
    expect(invite.html).toContain('Approve and schedule posts');
    expect(invite.html).toContain('works until 26 November 2026');
    expect(invitationEmail('https://x', 'Acme', 'admin', new Date()).html).toContain('Invite and manage the team');
  });

  it('account deleted email confirms it and says what stays with the team', () => {
    const m = accountDeletedEmail('Shahid Satti');
    expect(m.subject).toBe('Your Mavera AI account has been deleted');
    expect(m.html).toContain('Your account has been deleted, Shahid');
    expect(m.html).toContain('stay with the rest of the team');
  });

  it('escapes names and brand names so nobody can inject HTML into an email', () => {
    const m = welcomeEmail('https://x/"><script>', { name: '<img src=x onerror=alert(1)>', videos: 1, images: 1 });
    expect(m.html).not.toContain('<img src=x');
    const invite = invitationEmail('https://x', 'Evil <b>Brand</b>', 'member', new Date());
    expect(invite.html).not.toContain('<b>Brand</b>');
    expect(invite.html).toContain('Evil &lt;b&gt;Brand&lt;/b&gt;');
    expect(m.html).toContain('href="https://x/&quot;&gt;&lt;script&gt;"');
  });

  it('works without a name or allowances', () => {
    const m = welcomeEmail('https://x');
    expect(m.html).not.toContain('Your allowances');
    expect(m.html).toContain('Welcome to Mavera Front Desk Socials</h1>');
    expect(renderEmail({ subject: 's', preheader: 'p', eyebrow: 'e', title: 't', intro: 'i', button: { label: 'b', url: 'https://x' }, smallPrint: 'sp' }).html).not.toContain('What happens next');
  });
});

describe('welcome email per plan', () => {
  it('names the plan as on the pricing page and lists what it includes, with its allowances', () => {
    const solo = welcomeEmail('https://x/reset', { name: 'Sara Khan', plan: 'solo', videos: 0, images: 0, voiceMinutes: 30, tokens: 500 });
    expect(solo.subject).toBe('Set up your Mavera Front Desk Solo account');
    expect(solo.html).toContain('Welcome to Mavera Front Desk Solo, Sara');
    expect(solo.html).toContain('AI call answering and enquiry capture, 24/7');
    expect(solo.html).toContain('30 voice minutes per month');
    expect(solo.html).toContain('500 automation tokens per month');
    expect(solo.html).not.toContain('videos per month');

    const both = welcomeEmail('https://x/reset', { plan: 'solo_socials', videos: 10, images: 30, voiceMinutes: 30, tokens: 1250 });
    expect(both.subject).toBe('Set up your Mavera Front Desk Solo + Socials account');
    expect(both.html).toContain('<strong>Solo</strong> and <strong>Socials</strong>');
    expect(both.html).toContain('10 videos per month');
    expect(both.html).toContain('1,250 automation tokens per month');

    const growth = welcomeEmail('https://x/reset', { plan: 'growth_team', videos: 10, images: 30, voiceMinutes: 300 });
    expect(growth.subject).toBe('Set up your Mavera Front Desk Growth Team account');
    expect(growth.html).toContain('WhatsApp, website and social response flows');

    const starter = welcomeEmail('https://x/reset', { name: 'Sara', plan: 'compact_starter', videos: 10, images: 30, voiceMinutes: 500, tokens: 10000 });
    expect(starter.subject).toBe('Set up your Mavera Compact Starter account');
    expect(starter.html).toContain('Welcome to Mavera Compact Starter, Sara');
    expect(starter.html).toContain('500 voice minutes per month');
    expect(starter.text).toContain('10,000 automation tokens per month');

    const pro = welcomeEmail('https://x/reset', { plan: 'compact_professional', videos: 10, images: 30, voiceMinutes: 1250, tokens: 25000 });
    expect(pro.subject).toBe('Set up your Mavera Compact Professional account');
    expect(pro.html).toContain('priority customer support');
    expect(pro.html).toContain('1,250 voice minutes per month');
  });
});
