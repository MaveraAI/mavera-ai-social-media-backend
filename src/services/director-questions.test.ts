import { describe, expect, it } from 'vitest';
import { businessType, missingQuestions } from './director-questions';

const ids = (qs: { id: string }[]) => qs.map((q) => q.id);

describe("the AI director's own questions", () => {
  it('asks only about what the idea leaves out, at most 3, most important first', () => {
    expect(ids(missingQuestions('Christmas offer'))).toEqual(['hook', 'look', 'finish']);
    expect(ids(missingQuestions('Cosy autumn video of our new pumpkin latte, ending with "come in today"'))).toEqual(['hook', 'people']);
    expect(missingQuestions('Open with a slow-motion pour, warm cinematic mood, our barista at work, end with our logo')).toEqual([]);
  });

  it('offers answers made for the type of business', () => {
    const cafe = missingQuestions('New pumpkin spice latte');
    expect(cafe[0]!.options).toContain('Milk swirling into a fresh coffee, in slow motion');
    const trades = missingQuestions("We're hiring a plumber");
    expect(trades[0]!.options).toContain('The problem, then the fix');
    expect(trades.find((q) => q.id === 'finish')!.options).toContain('"Get a free quote"');
    const salon = missingQuestions('Spring offer at our salon');
    expect(salon[0]!.options).toContain('The mirror reveal');
  });

  it("uses the business profile when the idea doesn't say what kind of business it is", () => {
    expect(businessType('Christmas offer', 'Bloom Cafe: specialty coffee and cakes')).toBe('cafe');
    expect(businessType('Christmas offer', '')).toBe('general');
    expect(missingQuestions('Christmas offer', 'Smith & Sons Plumbing and heating')[0]!.options).toContain('The problem, then the fix');
  });

  it('words questions differently for different ideas, but the same way for the same idea', () => {
    expect(missingQuestions('Christmas offer')).toEqual(missingQuestions('Christmas offer'));
    const wordings = new Set(['Christmas offer', 'Summer sale', 'New menu', 'Black Friday', 'Grand opening', 'Spring deals']
      .map((idea) => missingQuestions(idea)[0]!.question));
    expect(wordings.size).toBeGreaterThan(1);
    for (const w of wordings) expect(['How should we stop the scroll?', 'What should people see in the first 2 seconds?', 'How should the video open?']).toContain(w);
  });
});
