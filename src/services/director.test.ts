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
const { cleanDirectorQuestions, directorQuestions, missingQuestions } = await import('./content');
const ctx = { db: {}, userId: 'u1', user: { id: 'u1', email: 'sara@bloom.example', emailVerified: true } } as unknown as AuthContext;
const ids = (qs: { id: string }[]) => qs.map((q) => q.id);

describe('the AI director asks only about what the idea is missing', () => {
  it('asks up to 3 questions, most important first, for a very short idea', () => {
    expect(ids(missingQuestions('Christmas offer'))).toEqual(['hook', 'look', 'finish']);
  });

  it("doesn't ask about what the idea already says", () => {
    expect(ids(missingQuestions('Cosy autumn video of our new pumpkin latte, ending with "come in today"'))).toEqual(['hook', 'people']);
    expect(ids(missingQuestions('Open with a slow-motion pour, warm cinematic mood, our barista at work, end with our logo'))).toEqual([]);
  });

  it("uses the content service's questions for the idea, cleaned, and at most 3", async () => {
    sm.fail = false;
    sm.reply = { ok: true, questions: [
      { id: 'Hook!', question: 'How should we stop the scroll?', options: ['Milk swirling in slow motion', 'Steam on a cold morning', ''] },
      { id: 'look', question: 'What should it feel like?', options: ['Warm golden light', 'Moody and cinematic'] },
      { id: 'end', question: 'How should it end?', options: ['Your logo', 'Come in today'] },
      { id: 'extra', question: 'One too many', options: ['a', 'b'] },
    ] };
    const r = await directorQuestions(ctx, { client_id: 'bloom', brief: 'New pumpkin spice latte at our café' });
    expect(r.source).toBe('ai');
    expect(ids(r.questions)).toEqual(['hook', 'look', 'end']);
    expect(r.questions[0]!.options).toEqual(['Milk swirling in slow motion', 'Steam on a cold morning']);
    expect(sm.calls.at(-1)).toEqual({ path: 'sm/video/director-questions', body: { client_id: 'bloom', brief: 'New pumpkin spice latte at our café' } });
  });

  it('asks nothing when the content service says the idea is complete', async () => {
    sm.fail = false;
    sm.reply = { ok: true, questions: [] };
    expect(await directorQuestions(ctx, { client_id: 'bloom', brief: 'A full brief' })).toEqual({ questions: [], source: 'ai' });
  });

  it('checks the brief itself when the content service is missing, broken or fails', async () => {
    sm.fail = true;
    expect(ids((await directorQuestions(ctx, { client_id: 'bloom', brief: 'Spring offer at our salon' })).questions)).toEqual(['hook', 'look', 'finish']);
    sm.fail = false;
    sm.reply = { ok: true, questions: [{ question: 'Broken', options: ['only one'] }] };
    expect((await directorQuestions(ctx, { client_id: 'bloom', brief: 'Spring offer at our salon' })).source).toBe('built_in');
    expect(cleanDirectorQuestions(null)).toBeNull();
  });
});
