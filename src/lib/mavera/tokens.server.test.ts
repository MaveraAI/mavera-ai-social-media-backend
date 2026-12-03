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
  it('keeps used and the total as they are, and shows tokens the Mavera team adds as a bonus', () => {
    const t = summarise(5960, [{ charged: 0, images: 10, state: 'done', created_at: at }], [
      { kind: 'adjustment', tokens: -2000, seconds: null, label: '2,000 tokens added by the Mavera team', created_at: at },
      { kind: 'adjustment', tokens: 500, seconds: null, label: '500 tokens removed by the Mavera team', created_at: at },
    ]);
    expect(t).toMatchObject({ allowance: 5960, added: 1500, limit: 5960, used: 1060, remaining: 4900 + 1500, bonus: 1500, videos: 0 });
    // 4,548 of 5,960 used, 2 added: still 4,548 / 5,960, with 1,412 left + 2 bonus.
    const two = summarise(5960, [{ charged: 1, images: 0, video_seconds: 113.7, state: 'done', created_at: at }, { charged: 0, images: 0, state: 'done', created_at: at }], [{ kind: 'adjustment', tokens: -2, seconds: null, label: 'x', created_at: at }]);
    expect(two).toMatchObject({ used: 4520, limit: 5960, remaining: 1440 + 2, bonus: 2 });
    // The bonus is spent once the plan's tokens run out.
    expect(summarise(1000, [{ charged: 0, images: 10, state: 'done', created_at: at }], [{ kind: 'adjustment', tokens: -500, seconds: null, label: 'x', created_at: at }])).toMatchObject({ used: 1060, limit: 1000, remaining: 440, bonus: 440 });
    // Tokens removed come off what's left.
    expect(summarise(10000, [{ charged: 0, images: 10, state: 'done', created_at: at }], [{ kind: 'adjustment', tokens: 500, seconds: null, label: 'x', created_at: at }])).toMatchObject({ limit: 10000, used: 1060, remaining: 8440, bonus: 0 });
    expect(t.history.map((h) => h.tokens)).toEqual(expect.arrayContaining([1060]));
    expect(t.history.some((h) => /Mavera team/.test(h.label))).toBe(false);
    expect(summarise(100, [], [{ kind: 'adjustment', tokens: 500, seconds: null, label: 'x', created_at: at }])).toMatchObject({ limit: 100, used: 0, remaining: 0, bonus: 0 });
  });
});
