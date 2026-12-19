import { describe, it, expect } from 'vitest';
import { resolveAssistantSettings } from '../../hooks/useAssistantSettings.js';
import { proposalParts, topicForProposal } from '../../hooks/useProposalWrite.js';
import { JOURNAL_PLACEHOLDER_ID } from '../../hooks/useSaveCommand.js';

describe('the assistant’s settings', () => {
  it('nothing stored: Standard, named Sam', () => {
    expect(resolveAssistantSettings(null, null)).toEqual({ name: 'Sam', mode: 'standard' });
  });
  it('anything unreadable falls back to Standard — never Extended', () => {
    expect(resolveAssistantSettings({ name: '', mode: 'extended-ish' }, null)).toEqual({ name: 'Sam', mode: 'standard' });
  });
  it('the old chat look shows until aiAssistant has its own', () => {
    expect(resolveAssistantSettings({ name: 'Juniper' }, 'wry_sculpted')).toMatchObject({ name: 'Juniper', look: 'wry_sculpted' });
    expect(resolveAssistantSettings({ look: 'refined_sphere' }, 'wry_sculpted').look).toBe('refined_sphere');
    // The standard orb chosen in aiAssistant is kept: the old look never shows through it
    expect(resolveAssistantSettings({ look: 'familiar_sphere' }, 'wry_sculpted').look).toBe('familiar_sphere');
  });
});

describe('an approved proposal', () => {
  it('saves its text, with its form fields beside it', () => {
    expect(proposalParts({ id: 'p', kind: 'meal', topic: 'Meals', preview: 'Toast', fields: { text: 'Two slices of toast', mealType: 'Breakfast', _secret: 'x', nested: { a: 1 } } }))
      .toEqual({ text: 'Two slices of toast', extraFields: { mealType: 'Breakfast' } });
    expect(proposalParts({ id: 'p', kind: 'win', topic: 'Wins', preview: 'Ran 5k', fields: {} })).toEqual({ text: 'Ran 5k' });
  });
  it('goes to the person’s own topic by name; Journal before the account has one; else a new topic', () => {
    const topics = [{ id: 3, name: 'Meals' }];
    expect(topicForProposal('meals', topics)).toEqual({ id: 3, name: 'Meals' });
    expect(topicForProposal('Journal', topics)).toEqual({ id: JOURNAL_PLACEHOLDER_ID, name: 'Journal' });
    expect(topicForProposal('Wins', topics)).toBeNull();
  });
});
