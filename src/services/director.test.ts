import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@/http';

const sm = vi.hoisted(() => ({ reply: null as unknown, fail: false, calls: [] as Array<{ path: string; body: unknown }> }));
vi.mock('@/lib/mavera/sm-api.server', () => ({
  smRequest: async (path: string, init?: { body?: unknown }) => {
    sm.calls.push({ path, body: init?.body });
    if (sm.fail) throw new Error('Content API error 404');
    return sm.reply;
  },
}));
vi.mock('@/lib/mavera/tenant.server', async (orig) => ({
  ...(await orig<typeof import('@/lib/mavera/tenant.server')>()),
  accountForClient: async () => ({ id: 'a1', client_id: 'bloom', products: ['socials'] }),
}));
const { DIRECTOR_FALLBACK, cleanDirectorQuestions, directorQuestions } = await import('./content');
const ctx = { db: {}, userId: 'u1', user: { id: 'u1', email: 'sara@bloom.example', emailVerified: true } } as unknown as AuthContext;

describe('the AI director', () => {
  it("uses the content service's questions for the idea, cleaned", async () => {
    sm.fail = false;
    sm.reply = { ok: true, questions: [
      { id: 'Hook!', question: 'How should we stop the scroll?', options: ['Milk swirling in slow motion', 'Steam on a cold morning', ''] },
      { id: 'look', question: 'What should it feel like?', options: ['Warm golden light', 'Moody and cinematic'] },
      { id: 'bad', question: 'Only one option', options: ['x'] },
    ] };
    const r = await directorQuestions(ctx, { client_id: 'bloom', brief: 'New pumpkin spice latte at our café' });
    expect(r.source).toBe('ai');
    expect(r.questions).toEqual([
      { id: 'hook', question: 'How should we stop the scroll?', options: ['Milk swirling in slow motion', 'Steam on a cold morning'] },
      { id: 'look', question: 'What should it feel like?', options: ['Warm golden light', 'Moody and cinematic'] },
    ]);
    expect(sm.calls.at(-1)).toEqual({ path: 'sm/video/director-questions', body: { client_id: 'bloom', brief: 'New pumpkin spice latte at our café' } });
  });

  it('falls back to the built-in questions when the content service has none or fails', async () => {
    sm.fail = true;
    expect(await directorQuestions(ctx, { client_id: 'bloom', brief: 'Spring offer at our salon' })).toEqual({ questions: DIRECTOR_FALLBACK, source: 'built_in' });
    sm.fail = false;
    sm.reply = { ok: true, questions: [] };
    expect((await directorQuestions(ctx, { client_id: 'bloom', brief: 'Spring offer at our salon' })).source).toBe('built_in');
  });

  it('needs at least two usable questions', () => {
    expect(cleanDirectorQuestions({ questions: [{ question: 'One', options: ['a', 'b'] }] })).toBeNull();
    expect(cleanDirectorQuestions(null)).toBeNull();
  });
});
