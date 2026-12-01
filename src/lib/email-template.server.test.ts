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
    const solo = welcomeEmail('https://x/reset', { name: 'Sara Khan', plan: 'solo', videos: 0, images: 0, voiceMinutes: 30, phoneNumbers: 1, outreach: 0 });
    expect(solo.subject).toBe('Set up your Mavera Front Desk Solo account');
    expect(solo.html).toContain('Welcome to Mavera Front Desk Solo, Sara');
    expect(solo.html).toContain('An AI voice receptionist that answers every call');
    expect(solo.html).toContain('30 voice minutes per month');
    expect(solo.html).toContain('1 UK phone number');
    expect(solo.html).not.toContain('videos per month');
    expect(solo.html).not.toContain('tokens');

    const social = welcomeEmail('https://x/reset', { plan: 'socials', videos: 10, images: 30 });
    expect(social.html).toContain('Social scheduling across Instagram, Facebook, TikTok, LinkedIn, X, YouTube, Threads and Pinterest');
    expect(social.html).not.toContain('phone number');

    const both = welcomeEmail('https://x/reset', { plan: 'solo_socials', videos: 10, images: 30, voiceMinutes: 30, phoneNumbers: 1 });
    expect(both.subject).toBe('Set up your Mavera Front Desk Solo + Socials account');
    expect(both.html).toContain('<strong>Solo</strong> and <strong>Socials</strong>');

    const growth = welcomeEmail('https://x/reset', { plan: 'growth_team', videos: 10, images: 30, voiceMinutes: 300, phoneNumbers: 1, outreach: 4000 });
    expect(growth.subject).toBe('Set up your Mavera Front Desk Growth Team account');
    expect(growth.html).toContain('Automated social engagement: comments and DM responses');
    expect(growth.html).toContain('AI outreach and lead discovery');
    expect(growth.html).toContain('Advanced automation and Mavera Chat');
    expect(growth.html).toContain('Outreach to 4,000 people per month');

    const compact = welcomeEmail('https://x/reset', { name: 'Sara', plan: 'compact', videos: 20, images: 60, voiceMinutes: 1000, phoneNumbers: 1, outreach: 4000 });
    expect(compact.subject).toBe('Set up your Mavera Compact account');
    expect(compact.html).toContain('Welcome to Mavera Compact, Sara');
    expect(compact.html).toContain('API integrations with the tools you already use');
    expect(compact.html).toContain('20 videos per month');
    expect(compact.html).toContain('60 images per month');
    expect(compact.html).toContain('1,000 voice minutes per month');
  });
});
