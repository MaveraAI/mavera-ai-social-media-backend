// The AI director's own questions (used until the content service writes them): it checks what a video idea leaves
// out (the opening, the feel, the ending, who's on screen) and asks only about that, at most 3, with answers made for
// the type of business and wording that varies from idea to idea (the same idea always gets the same questions).
import type { DirectorQuestion } from '@/lib/mavera/sm-shared';

type Aspect = 'hook' | 'look' | 'finish' | 'people';
type Business = 'cafe' | 'restaurant' | 'beauty' | 'fitness' | 'trades' | 'property' | 'retail' | 'health' | 'professional' | 'general';

/** The details a video needs, most important first, and how to tell a brief already covers them. */
const ASPECTS: Array<{ id: Aspect; covered: RegExp }> = [
  { id: 'hook', covered: /\b(open(s|ing)? (with|on)|start(s|ing)? (with|on)|begin(s|ning)? (with|on)|first (shot|scene|second)|hook|opening shot)\b/i },
  { id: 'look', covered: /\b(cosy|cozy|warm|cinematic|moody|bright|energetic|calm|premium|luxur\w*|minimal\w*|vibrant|playful|fun|elegant|rustic|vintage|retro|modern|dramatic|soft|bold|aesthetic|vibe|mood|style|look and feel|colou?rs?|tone)\b/i },
  { id: 'finish', covered: /\b(end(s|ing)? (with|on)|call to action|cta|visit|book(ing)?|order|buy|shop now|sign up|apply|call us|ring us|dm us|message us|link in bio|website|come in|come (and|&) (see|try|visit)|logo)\b/i },
  { id: 'people', covered: /\b(people|person|team|staff|customer(s)?|client(s)?|barista|chef|stylist|owner|presenter|model|me|myself|our (team|staff)|kids|family|hands|product (only|shots?)|no people)\b/i },
];

/** Three ways to ask each question, so different ideas don't all read the same. */
const WORDING: Record<Aspect, string[]> = {
  hook: ['How should we stop the scroll?', 'What should people see in the first 2 seconds?', 'How should the video open?'],
  look: ['What should it feel like?', 'What mood are you going for?', 'Which look fits best?'],
  finish: ['How should it end?', 'What should people do after watching?', 'What should the last shot be?'],
  people: ["Who's on screen?", 'Who should be the star?', 'Who should we see?'],
};

/** How to recognise the type of business from the idea and the business profile. */
const BUSINESSES: Array<{ id: Business; words: RegExp }> = [
  { id: 'cafe', words: /\b(caf[eé]|coffee|latte|espresso|barista|bakery|bakes?|pastr(y|ies)|brunch|tea room|cake)\b/i },
  { id: 'restaurant', words: /\b(restaurant|takeaway|take-away|bistro|pub|bar|grill|pizza|burger|curry|kitchen|menu|dish(es)?|dining|food truck|chef)\b/i },
  { id: 'beauty', words: /\b(salon|hair|barber|beauty|nails?|lashes|brows|spa|facial|makeup|make-up|skin ?care|massage)\b/i },
  { id: 'fitness', words: /\b(gym|fitness|personal trainer|pt|yoga|pilates|crossfit|boxing|workout|training|class(es)?)\b/i },
  { id: 'trades', words: /\b(plumb\w*|electric\w*|builders?|building|roof\w*|joiner\w*|carpent\w*|plaster\w*|decorat\w*|landscap\w*|garden(er|ing)|clean(er|ers|ing)|boiler|heating|handyman|removals?|locksmith)\b/i },
  { id: 'property', words: /\b(estate agents?|lettings?|property|properties|homes? for sale|to let|landlords?|viewing|mortgage|house|flat|apartment)\b/i },
  { id: 'retail', words: /\b(shop|boutique|store|fashion|clothing|clothes|jewell?ery|gifts?|candles?|homeware|products?|collection|online store|retail)\b/i },
  { id: 'health', words: /\b(clinic|dentist|dental|physio\w*|chiropract\w*|osteopath\w*|pharmacy|therap(y|ist)|health|wellbeing|optician|vet|veterinary)\b/i },
  { id: 'professional', words: /\b(accountant\w*|law(yer)?|solicitor\w*|legal|consultan\w*|agency|marketing|recruit\w*|insurance|financ\w*|coach(ing)?|software|saas|tech|training provider)\b/i },
];

/** The answers for each question, made for each type of business. */
const OPTIONS: Record<Business, Record<Aspect, string[]>> = {
  cafe: {
    hook: ['Milk swirling into a fresh coffee, in slow motion', 'Steam rising from a cup on the counter', 'A first sip and a smile', 'The doors opening in the morning'],
    look: ['Warm and cosy', 'Bright morning light', 'Moody and cinematic', 'Fresh and minimal'],
    finish: ['"Come in today" on screen', 'Your logo over the counter', "Today's offer on screen", 'A wave from the team'],
    people: ['Your barista at work', 'Customers enjoying it', 'Just the food and drink', 'Hands only, close up'],
  },
  restaurant: {
    hook: ['A sizzling pan, close up', 'The dish landing on the table', 'Steam rising off a fresh plate', 'The chef plating up'],
    look: ['Warm candlelit evening', 'Bright and lively', 'Rich and cinematic', 'Clean and modern'],
    finish: ['"Book your table"', '"Order now"', 'The menu highlight on screen', 'Your logo'],
    people: ['Your chef in the kitchen', 'Guests enjoying the meal', 'The food on its own', 'Hands serving, close up'],
  },
  beauty: {
    hook: ['A dramatic before-and-after flip', 'A hair flick in slow motion', 'The mirror reveal', 'Close-up of the finished look'],
    look: ['Soft and fresh', 'Glossy and premium', 'Fun and colourful', 'Calm and spa-like'],
    finish: ['"Book your appointment"', 'The offer on screen', 'Your logo', '"Link in bio"'],
    people: ['A happy client', 'Your stylist at work', 'The finished look only', 'Hands at work, close up'],
  },
  fitness: {
    hook: ['A powerful lift in slow motion', 'Music, sweat and a countdown', 'A real transformation', 'The first rep of the day'],
    look: ['High-energy and bold', 'Gritty and cinematic', 'Bright and motivating', 'Calm and focused'],
    finish: ['"Book a free session"', '"Join today"', 'The offer on screen', 'Your logo'],
    people: ['A member training', 'Your coach in action', 'A group class', 'The space on its own'],
  },
  trades: {
    hook: ['The problem, then the fix', 'The van pulling up', 'Tools out, straight to work', 'The finished job reveal'],
    look: ['Clean and professional', 'Friendly and down to earth', 'Bold and confident', 'Calm and reassuring'],
    finish: ['"Call us today"', '"Get a free quote"', 'Your phone number on screen', 'Your logo on the van'],
    people: ['Your team on the job', 'A happy customer', 'Just the work, before and after', 'Hands at work, close up'],
  },
  property: {
    hook: ['The front door opening', 'A drone shot of the street', 'The best room first', 'Keys handed over'],
    look: ['Bright and airy', 'Warm and homely', 'Sleek and premium', 'Calm and modern'],
    finish: ['"Book a viewing"', 'The price on screen', 'Your logo', '"Call our team"'],
    people: ['Your agent showing it round', 'A family settling in', 'The home on its own', 'A walk-through, no people'],
  },
  retail: {
    hook: ['The product reveal', 'An outfit change in one cut', 'Unboxing, close up', 'The shop at its busiest'],
    look: ['Bright and bold', 'Soft and dreamy', 'Clean and premium', 'Fun and colourful'],
    finish: ['"Shop now"', 'The offer on screen', '"Visit the shop"', 'Your logo'],
    people: ['Someone wearing or using it', 'Your team in the shop', 'The product on its own', 'Hands only, close up'],
  },
  health: {
    hook: ['A friendly welcome at reception', 'The calm treatment room', 'A smile after treatment', 'A quick tip, straight to camera'],
    look: ['Calm and reassuring', 'Clean and bright', 'Warm and caring', 'Modern and professional'],
    finish: ['"Book your appointment"', '"Call us today"', 'Your logo', 'The offer on screen'],
    people: ['Your practitioner', 'A happy patient', 'The clinic on its own', 'Your team together'],
  },
  professional: {
    hook: ['A bold question on screen', 'A surprising number', 'The problem your clients face', 'A quick win, shown fast'],
    look: ['Clean and professional', 'Bold and confident', 'Warm and approachable', 'Modern and minimal'],
    finish: ['"Book a free call"', '"Get in touch"', 'Your website on screen', 'Your logo'],
    people: ['You, talking to camera', 'Your team at work', 'A happy client', 'Simple graphics, no people'],
  },
  general: {
    hook: ['A slow-motion close-up', 'Bold words on screen', 'A real reaction', 'Start with the result'],
    look: ['Warm and inviting', 'Bright and energetic', 'Moody and cinematic', 'Clean and premium'],
    finish: ['Your logo', 'A clear call to action', 'The offer on screen', '"Visit us today"'],
    people: ['Your team at work', 'Happy customers', 'The product on its own', 'Hands only, close up'],
  },
};

/** The type of business: from the idea first, then the business profile; general when neither says. */
export function businessType(brief: string, profile = ''): Business {
  for (const text of [brief, profile]) {
    const found = BUSINESSES.find((b) => b.words.test(text));
    if (found) return found.id;
  }
  return 'general';
}

/** A small stable number from the idea, so the same idea always gets the same wording. */
const seed = (text: string) => [...text.trim().toLowerCase()].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

/**
 * The questions for what an idea leaves out: up to 3, most important first, none when it covers everything. Answers
 * fit the business; the wording varies between ideas but stays the same for the same idea.
 */
export function missingQuestions(brief: string, profile = ''): DirectorQuestion[] {
  const kind = businessType(brief, profile);
  const s = seed(brief);
  return ASPECTS.filter((a) => !a.covered.test(brief)).slice(0, 3).map((a, i) => ({
    id: a.id,
    question: WORDING[a.id][(s + i) % WORDING[a.id].length]!,
    options: OPTIONS[kind][a.id],
  }));
}
