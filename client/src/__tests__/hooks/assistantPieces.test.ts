import { describe, it, expect } from 'vitest';
import { resolveAssistantSettings } from '../../hooks/useAssistantSettings.js';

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
