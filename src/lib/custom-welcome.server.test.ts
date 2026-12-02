import { describe, expect, it } from 'vitest';
import { customWelcome } from './custom-welcome.server';

describe('special welcome emails', () => {
  it('sends the Mavera AI welcome experience to its account, with the password link and both prompts', () => {
    const m = customWelcome('Kehisa2741@aluminico.com', 'https://social.mavera.ai/reset-password?token=abc', { brandName: 'Cronin' })!;
    expect(m.subject).toBe('Welcome to Mavera AI');
    expect(m.html).toContain('href="https://social.mavera.ai/reset-password?token=abc"');
    expect(m.html).toContain('Hi Cronin,');
    expect(m.html).toContain('https://social.mavera.ai/email/welcome-cronin/header.png');
    expect(m.text).toContain('Invest with Nuha');
    expect(m.html).toContain('https://social.mavera.ai/auth?forgot=1&amp;email=kehisa2741%40aluminico.com');
    expect(m.html).toContain('mailto:support@mavera.ai');
    expect(m.html).toContain('https://social.mavera.ai/copy?title=Video+01');
    expect(m.html).toContain('/email/welcome-cronin/copy.png');
    expect(m.text).toContain('Cronin Real Estate');
    expect(m.html.length).toBeLessThan(100_000);
  });
  it('keeps the standard welcome for everyone else', () => {
    expect(customWelcome('A.Nouha@hotmail.fr', 'https://x', {})?.subject).toBe('Welcome to Mavera AI');
    expect(customWelcome('supermav@mavera.ai', 'https://x', {})?.subject).toBe('Welcome to Mavera AI');
    expect(customWelcome('someone@example.com', 'https://x', {})).toBeNull();
  });
});
