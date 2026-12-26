import { describe, it, expect } from 'vitest';
// What Sam's letter writer follows (sam/src/prompts/letterTexts.ts): the rules shown here must be those
import { BUILT_IN_RULES as SAMS_BUILT_IN_RULES } from '../../../../sam/src/prompts/letterTexts';
import { BUILT_IN_LETTER_RULES, LETTER_PROMPTS, chooseKind, editRules, newWriter, nextPrompt, rulesOf, toneWords, writerName } from '@/utils/letterWriters';

describe('letter writers', () => {
  it('shows the same built-in rules Sam’s letter writer follows', () => {
    expect(BUILT_IN_LETTER_RULES).toEqual(SAMS_BUILT_IN_RULES);
  });

  it('a new character is a romantic one named “New correspondent”, with the built-in rules', () => {
    const writer = newWriter('11111111-1111-4111-8111-111111111111');
    expect(writer).toMatchObject({ name: 'New correspondent', kind: 'love', romance: 0.8, poetry: 0.6, length: 'letter', rules: null });
    expect(rulesOf(writer)).toEqual([...BUILT_IN_LETTER_RULES.love]);
  });

  it('choosing a kind takes its presets and its built-in rules (Smith’s choose)', () => {
    const own = { ...newWriter(), romance: 0.05, poetry: 0.99, rules: ['Mine'] };
    expect(chooseKind(own, 'friend')).toMatchObject({ kind: 'friend', romance: 0.3, poetry: 0.4, rules: null });
  });

  it('the first change to the rules makes the list theirs; blank ones go', () => {
    const writer = newWriter();
    expect(editRules(writer, rules => [...rules, '  Be brief \n always ', '   ']).rules).toEqual([...BUILT_IN_LETTER_RULES.love, 'Be brief always']);
    expect(editRules(writer, () => []).rules).toEqual([]);
  });

  it('the tone in words, and a blank name signs with the assistant’s', () => {
    expect(toneWords({ kind: 'love', romance: 0.8, poetry: 0.9 })).toBe('Romantic and poetic');
    expect(toneWords({ kind: 'mentor', romance: 0.8, poetry: 0.1 })).toBe('Heartfelt and plain');
    expect(toneWords({ kind: 'friend', romance: 0.5, poetry: 0.5 })).toBe('Warm and lyrical');
    expect(writerName({ name: '  ' }, 'Sam')).toBe('Sam');
    expect(writerName(undefined, 'Sam')).toBe('Sam');
  });

  it('a prompt: an empty note becomes one, a prompt the next, written words are kept', () => {
    expect(nextPrompt('', () => 0)).toBe(LETTER_PROMPTS[0]);
    expect(nextPrompt(LETTER_PROMPTS[0])).toBe(LETTER_PROMPTS[1]);
    expect(nextPrompt('Hello', () => 0)).toBe(`Hello\n\n${LETTER_PROMPTS[0]}`);
  });
});
