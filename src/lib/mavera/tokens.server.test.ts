import { describe, expect, it } from 'vitest';
import { summarise } from './tokens.server';

const at = new Date('2026-12-03T10:00:00Z');
describe('token usage', () => {
  it('counts images, AI videos and delivered videos', () => {
    const t = summarise(23960, [
      { charged: 0, images: 7, images_charged: 7, state: 'done', created_at: at },
      { charged: 1, images: 0, video_seconds: 8, state: 'done', created_at: at },
      { charged: 1, images: 0, state: 'done', created_at: at }, // a managed video: charged when delivered
    ], [
      { kind: 'video', tokens: 2560, seconds: 64, label: 'Video delivered (64 s)', created_at: at },
      { kind: 'video', tokens: 3160, seconds: 79, label: 'Video delivered (79 s)', created_at: at },
    ]);
    expect(t).toMatchObject({ images: 7, videos: 3, video_seconds: 151, used: 742 + 320 + 5720, limit: 23960, added: 0 });
  });
  it('takes tokens the Mavera team adds off what was used, and counts tokens removed as used; the total stays', () => {
    const t = summarise(5960, [{ charged: 0, images: 10, state: 'done', created_at: at }], [
      { kind: 'adjustment', tokens: -2000, seconds: null, label: '2,000 tokens added by the Mavera team', created_at: at },
      { kind: 'adjustment', tokens: 500, seconds: null, label: '500 tokens removed by the Mavera team', created_at: at },
    ]);
    expect(t).toMatchObject({ allowance: 5960, added: 1500, limit: 5960, used: 0, remaining: 5960, videos: 0 });
    // Nouha: 10,000 a month, 6,462 used, 2,000 added = 4,462 used and 5,538 left.
    const nouha = summarise(10000, [{ charged: 0, images: 61, state: 'done', created_at: at }], [{ kind: 'adjustment', tokens: -2000, seconds: null, label: 'x', created_at: at }]);
    expect(nouha).toMatchObject({ limit: 10000, used: 6466 - 2000, remaining: 10000 - 4466 });
    expect(summarise(10000, [{ charged: 0, images: 10, state: 'done', created_at: at }], [{ kind: 'adjustment', tokens: 500, seconds: null, label: 'x', created_at: at }])).toMatchObject({ limit: 10000, used: 1560, remaining: 8440 });
    expect(t.history.map((h) => h.tokens)).toEqual(expect.arrayContaining([1060]));
    expect(t.history.some((h) => /Mavera team/.test(h.label))).toBe(false);
    expect(summarise(100, [], [{ kind: 'adjustment', tokens: 500, seconds: null, label: 'x', created_at: at }])).toMatchObject({ limit: 100, used: 500, remaining: 0 });
  });
});
