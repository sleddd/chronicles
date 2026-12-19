import { describe, expect, it } from 'vitest';
import { aboutThemFrom, freeTextItems } from '../ai/aboutYou.js';

describe('the questionnaire (Smith port)', () => {
  it('splits their own words into items, keeping a subject name with "and" whole', () => {
    expect(freeTextItems('Neuroscience. Star Trek, and building software.')).toEqual(['Neuroscience', 'Star Trek', 'building software']);
    expect(freeTextItems('Art and design; tea & biscuits')).toEqual(['Art and design', 'tea', 'biscuits']);
  });
  it('names picked subjects, adds their own words, and leaves rather-not subjects out of interests', () => {
    const about = aboutThemFrom({
      selections: { subjects: ['science', 'politics_society'], avoidedSubjects: ['politics_society'] },
      freeText: { subjects: 'poetry', likes: 'rainy mornings, jasmine tea', dislikes: 'loud bars' },
    });
    expect(about).toEqual({
      interests: ['science', 'poetry'], ratherNotTalkAbout: ['politics and society'],
      likes: ['rainy mornings', 'jasmine tea'], dislikes: ['loud bars'],
    });
  });
});
