import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { ThemeProvider } from 'styled-components';
import { lightTheme } from '@shared/theme/tokens';
import { ABOUT_YOU_SETTING_KEY, VOICE_SETTING_KEY } from '@chronicles/shared';

/* The sealed settings, in memory: what each card saves, and what a card opened again reads */
const store = vi.hoisted(() => ({ values: new Map<string, unknown>(), saves: [] as [string, unknown][] }));
vi.mock('@/hooks/useEncryptedSetting', async () => {
  const { useCallback, useState } = await import('react');
  return {
    useEncryptedSetting: (key: string, fallback: unknown) => {
      const [value, setValue] = useState(() => (store.values.has(key) ? store.values.get(key) : fallback));
      const save = useCallback(async (next: unknown) => { store.values.set(key, next); store.saves.push([key, next]); setValue(next); }, [key]);
      return [value, save, true];
    },
  };
});
const assistant = vi.hoisted(() => ({ settings: { name: 'Juniper', mode: 'standard' } as Record<string, unknown>, save: vi.fn() }));
vi.mock('@/hooks/useAssistantSettings', async () => {
  const { useState } = await import('react');
  return {
    useAssistantSettings: () => {
      const [settings, setSettings] = useState(assistant.settings);
      const save = async (change: Record<string, unknown>) => { assistant.save(change); setSettings(s => ({ ...s, ...change })); };
      return [settings, save, true];
    },
  };
});

import { AboutYouCard } from '@/components/organisms/assistant/AboutYouCard';
import { VoiceStyleCard } from '@/components/organisms/assistant/VoiceStyleCard';
import { VoiceCard, voiceCaption } from '@/components/organisms/assistant/VoiceCard';
import { clearSpeech, setSpeechDriverForTests } from '@/services/speech';

const view = (ui: React.ReactNode) => render(<ThemeProvider theme={lightTheme}>{ui}</ThemeProvider>);
const lastSaved = (key: string) => [...store.saves].reverse().find(([k]) => k === key)?.[1] as Record<string, any> | undefined;

beforeEach(() => {
  store.values.clear();
  store.saves = [];
  assistant.settings = { name: 'Juniper', mode: 'standard' };
  assistant.save.mockClear();
  setSpeechDriverForTests({ playAudio: async () => {}, stopAudio: () => {}, speakBrowser: async () => {}, stopBrowser: () => {} });
});
afterEach(() => { setSpeechDriverForTests(null); clearSpeech(); vi.unstubAllGlobals(); });

describe('What {name} knows about you', () => {
  it('asks the four questions, with their notes, and says it is used in Extended', () => {
    view(<AboutYouCard name="Juniper" />);
    expect(screen.getByRole('region', { name: 'What Juniper knows about you' })).toBeInTheDocument();
    for (const prompt of ['1. What are you interested in?', '2. What would you rather not talk about?', '3. What do you like?', '4. What do you dislike?']) {
      expect(screen.getByText(prompt)).toBeInTheDocument();
    }
    expect(screen.getByText('Select as many as you like, and add your own.')).toBeInTheDocument();
    expect(screen.getByText(/Juniper uses this in Extended/)).toBeInTheDocument();
    // Subjects for 1 and 2, their own words for each
    expect(screen.getAllByRole('button', { name: 'Science' })).toHaveLength(2);
    expect(screen.getByLabelText('What do you like?')).toBeInTheDocument();
  });

  it('saves as they go (subjects at once, words after a pause), and opens again with what was saved', async () => {
    const first = view(<AboutYouCard name="Juniper" />);
    const [science] = screen.getAllByRole('button', { name: 'Science' });
    fireEvent.click(science);
    expect(science).toHaveAttribute('aria-pressed', 'true');
    fireEvent.change(screen.getByLabelText('What are you interested in? In your own words'), { target: { value: 'Star Trek' } });
    fireEvent.change(screen.getByLabelText('What do you dislike?'), { target: { value: 'Loud restaurants' } });
    await waitFor(() => expect(lastSaved(ABOUT_YOU_SETTING_KEY)?.freeText?.dislikes).toBe('Loud restaurants'), { timeout: 2000 });
    const saved = lastSaved(ABOUT_YOU_SETTING_KEY)!;
    expect(saved.selections).toEqual({ subjects: ['science'] });
    expect(saved.freeText).toEqual({ subjects: 'Star Trek', dislikes: 'Loud restaurants' });
    expect(typeof saved.updatedAt).toBe('string');
    first.unmount();

    view(<AboutYouCard name="Juniper" />);
    expect(screen.getAllByRole('button', { name: 'Science' })[0]).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('What are you interested in? In your own words')).toHaveValue('Star Trek');
    expect(screen.getByLabelText('What do you dislike?')).toHaveValue('Loud restaurants');
  });

  it('a question can be cleared (skipped) on its own', async () => {
    store.values.set(ABOUT_YOU_SETTING_KEY, { selections: { avoidedSubjects: ['politics_society'] }, freeText: { likes: 'Tea' } });
    view(<AboutYouCard name="Juniper" />);
    fireEvent.click(screen.getByRole('button', { name: 'Clear: What would you rather not talk about?' }));
    await waitFor(() => expect(lastSaved(ABOUT_YOU_SETTING_KEY)?.selections).toEqual({}));
    expect(lastSaved(ABOUT_YOU_SETTING_KEY)?.freeText).toEqual({ likes: 'Tea' });
  });
});

describe('How {name} speaks', () => {
  it('No set voice first, then the voices; unset is Familiar Expressive, the owner’s own', () => {
    view(<VoiceStyleCard name="Juniper" />);
    const options = screen.getAllByRole('radio');
    expect(options[0]).toHaveAccessibleName('No set voice');
    expect(options.length).toBe(14);
    expect(screen.getByRole('radio', { name: 'Familiar Expressive, your own' })).toHaveAttribute('aria-checked', 'true');
  });

  it('choosing a voice saves it as the assistant’s voiceStyle', async () => {
    view(<VoiceStyleCard name="Juniper" />);
    await act(async () => { fireEvent.click(screen.getByRole('radio', { name: 'Wry' })); });
    expect(assistant.save).toHaveBeenCalledWith({ voiceStyle: 'wry' });
    expect(screen.getByRole('radio', { name: 'Wry' })).toHaveAttribute('aria-checked', 'true');
    await act(async () => { fireEvent.click(screen.getByRole('radio', { name: 'No set voice' })); });
    expect(assistant.save).toHaveBeenLastCalledWith({ voiceStyle: 'none' });
  });
});

describe('Voice', () => {
  it('Settings points to the chat for Audio first or Text only (no switch here)', () => {
    view(<VoiceCard name="Juniper" />);
    expect(screen.queryByRole('switch', { name: 'Voice' })).not.toBeInTheDocument();
    expect(screen.getByText(/choose Audio first or Text only at the top of the chat/)).toBeInTheDocument();
  });

  it('without a key: the browser’s voices, and nothing is sent anywhere', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    view(<VoiceCard name="Juniper" />);
    expect(screen.getByRole('combobox', { name: 'Juniper’s voice' })).toHaveValue('');
    expect(screen.getByText(/nothing Juniper says is sent anywhere/)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a key is checked with ElevenLabs first, kept sealed, never shown again, and only ever sent to api.elevenlabs.io', async () => {
    const fetchMock = vi.fn(async (url: string) => (url.endsWith('/v1/voices')
      ? new Response(JSON.stringify({ voices: [{ voice_id: 'v1', name: 'Rachel' }, { voice_id: 'v2', name: 'Adam' }] }), { status: 200 })
      : new Response(new Uint8Array([1]), { status: 200 })));
    vi.stubGlobal('fetch', fetchMock);
    view(<VoiceCard name="Juniper" />);
    fireEvent.change(screen.getByLabelText('ElevenLabs API key'), { target: { value: 'sk_live_abcd1234' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    await waitFor(() => expect(lastSaved(VOICE_SETTING_KEY)).toMatchObject({ elevenLabsKey: 'sk_live_abcd1234', assistantVoiceId: 'v2', lettersVoiceId: 'v1' }));
    // The voices come in name order: the first is the assistant's, the next the letters'
    expect(await screen.findByText(/Juniper now speaks as Adam/)).toBeInTheDocument();
    // Never shown again in full: the box is empty and only its ending is named
    expect(screen.getByLabelText('ElevenLabs API key')).toHaveValue('');
    expect(screen.getByText(/ending 1234/)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('sk_live_abcd1234');
    // The pickers for the assistant and letters, the model and the expression
    expect(screen.getByRole('combobox', { name: 'Juniper’s voice' })).toHaveValue('v2');
    expect(screen.getByRole('combobox', { name: 'Letters voice' })).toHaveValue('v1');
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveValue('eleven_v4_turbo');
    expect(screen.getByRole('combobox', { name: 'Expression' })).toHaveValue('expressive');
    for (const [url] of fetchMock.mock.calls as unknown as [string][]) expect(url.startsWith('https://api.elevenlabs.io/')).toBe(true);
  });

  it('the caption says where what is read aloud goes, for the voices as set', () => {
    const noKey = voiceCaption('Juniper', { savedKey: false, assistantVoice: false, lettersVoice: false });
    expect(noKey).toMatch(/nothing Juniper says is sent anywhere/);
    expect(noKey).toMatch(/online voices, which send the text to their maker, aren’t used/);
    const eleven = voiceCaption('Juniper', { savedKey: true, assistantVoice: true, lettersVoice: true });
    expect(eleven).toMatch(/sent to ElevenLabs, with your key/);
    expect(eleven).toMatch(/a voice on this device speaks instead/);
    expect(eleven).not.toMatch(/nothing else, and to no one else/);
    const lettersOnly = voiceCaption('Juniper', { savedKey: true, assistantVoice: false, lettersVoice: true });
    expect(lettersOnly).toMatch(/Juniper’s replies are spoken by a voice on this device and aren’t sent anywhere/);
    expect(lettersOnly).toMatch(/A letter, when you press Hear it, is sent to ElevenLabs/);
  });

  it('a key ElevenLabs refuses is not kept', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })));
    view(<VoiceCard name="Juniper" />);
    fireEvent.change(screen.getByLabelText('ElevenLabs API key'), { target: { value: 'wrong' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    expect(await screen.findByText('ElevenLabs didn’t accept that key.')).toBeInTheDocument();
    expect(lastSaved(VOICE_SETTING_KEY)).toBeUndefined();
  });
});
