import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within, act, waitFor } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { Link, MemoryRouter } from 'react-router-dom';
import { ThemeProvider } from 'styled-components';
import { lightTheme } from '@shared/theme/tokens';
import type { Sam } from '@chronicles/sam';
import type { AiLetter, LetterWriter } from '@chronicles/shared';

/* Letters (Extended), as in Smith: Inbox (the filter row, the letters, the one open), Write (who
   it's from, a note — screened as a chat message is) and Characters (the sealed setting aiLetterWriters). */

// The sealed setting, in memory: what was saved is what the next render reads
const sealed = vi.hoisted(() => {
  const values = new Map<string, unknown>();
  const listeners = new Set<() => void>();
  return {
    values,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    set: (key: string, value: unknown) => { values.set(key, value); listeners.forEach(l => l()); },
    reset: () => { values.clear(); },
  };
});
vi.mock('@/hooks/useEncryptedSetting', () => ({
  useEncryptedSetting: (key: string, fallback: unknown) => {
    const value = useSyncExternalStore(sealed.subscribe, () => sealed.values.get(key));
    return [value ?? fallback, async (next: unknown) => sealed.set(key, next), true];
  },
}));
vi.mock('@/services/flashNotice', () => ({ showFlash: vi.fn() }));
vi.mock('@/services/aiAssistant', () => ({ classifyRisk: vi.fn(), classifyReply: vi.fn() }));
vi.mock('@/services/analyticsQueue', () => ({ queueAnalyticsEvent: vi.fn() }));

import { LettersTab, LETTERS_FOR_ADULTS } from '@/components/organisms/assistant/LettersTab';
import { SamProvider } from '@/hooks/useSam';
import { useAssistantStore, resetAssistantStore } from '@/stores/assistantStore';
import { BUILT_IN_LETTER_RULES } from '@/utils/letterWriters';
import { classifyRisk, classifyReply } from '@/services/aiAssistant';
import { queueAnalyticsEvent } from '@/services/analyticsQueue';

const ADA = '11111111-1111-4111-8111-111111111111';
const writer = (change: Partial<LetterWriter> = {}): LetterWriter => ({
  id: ADA, name: 'Ada', description: '', kind: 'love', romance: 0.8, poetry: 0.6, length: 'letter', samples: [], drawOnMyDay: false, rules: null, ...change,
});
const stored = (id: string, value: Partial<AiLetter>, createdAt: string) => ({
  id, version: 1, createdAt, updatedAt: createdAt,
  value: { title: 'A letter', body: 'Dear you', editedByPerson: false, ...value } as AiLetter,
});

let letters: ReturnType<typeof stored>[] = [];
let sam: Sam;
const fakeSam = (): Sam => ({
  store: {
    letters: vi.fn(async () => letters),
    saveLetter: vi.fn(async (letter: AiLetter, existing: { id: string; version: number }) => ({ id: existing.id, version: existing.version + 1, createdAt: '2026-12-01T00:00:00Z', updatedAt: '', value: letter })),
    deleteLetter: vi.fn(async () => {}),
  } as unknown as Sam['store'],
  writeLetter: vi.fn(async (request: { writer?: LetterWriter; prompt: string }) =>
    stored('new-letter', { title: 'Written for you', body: 'The new letter', ...(request.writer ? { writerId: request.writer.id } : {}) }, '2026-12-19T10:00:00Z')),
} as unknown as Sam);

const writers = () => (sealed.values.get('aiLetterWriters') as { writers: LetterWriter[] } | undefined)?.writers ?? [];

/** The page as it opens: on Write */
const openLetters = async () => {
  render(<ThemeProvider theme={lightTheme}><MemoryRouter><SamProvider sam={sam}><LettersTab /></SamProvider></MemoryRouter></ThemeProvider>);
  await screen.findByRole('tab', { name: 'Inbox' });
};
/** …and on its Inbox */
const show = async () => { await openLetters(); pane('Inbox'); };
const pane = (name: 'Inbox' | 'Write' | 'Correspondents') => fireEvent.click(screen.getByRole('tab', { name }));
const note = () => screen.getByRole('textbox', { name: /^A note to .+, optional$/ });
const writeIt = async () => { await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send' })); }); };

beforeEach(() => {
  vi.clearAllMocks();
  sealed.reset();
  letters = [];
  sam = fakeSam();
  resetAssistantStore();
  useAssistantStore.setState({ loaded: true, settings: { name: 'Juniper', mode: 'extended' } as never });
  (classifyRisk as ReturnType<typeof vi.fn>).mockResolvedValue({ rating: 'none', kind: null });
  (classifyReply as ReturnType<typeof vi.fn>).mockResolvedValue(null);
});

describe('the panes', () => {
  it('opens on Write, the first tab, then Inbox and Correspondents — no control says “letters”', async () => {
    await openLetters();
    expect(screen.getAllByRole('tab').map(t => t.textContent)).toEqual(['Write', 'Inbox', 'Correspondents']);
    expect(screen.getByRole('tab', { name: 'Write' })).toHaveAttribute('aria-selected', 'true');
    const noControlSaysLetters = () => {
      for (const control of [...screen.getAllByRole('button'), ...screen.getAllByRole('tab'), ...screen.queryAllByRole('combobox')]) {
        expect(`${control.textContent} ${control.getAttribute('aria-label') ?? ''}`).not.toMatch(/letters/i);
      }
    };
    noControlSaysLetters();
    pane('Inbox');
    noControlSaysLetters();
  });

  it('clicking Letters in the nav while on the Inbox goes back to Write', async () => {
    render(<ThemeProvider theme={lightTheme}><MemoryRouter initialEntries={['/letters']}><Link to="/letters">nav link</Link><SamProvider sam={sam}><LettersTab /></SamProvider></MemoryRouter></ThemeProvider>);
    await screen.findByRole('tab', { name: 'Inbox' });
    pane('Inbox');
    fireEvent.click(screen.getByText('nav link'));
    expect(screen.getByRole('tab', { name: 'Write' })).toHaveAttribute('aria-selected', 'true');
  });
});

describe('Write: New correspondent', () => {
  it('is off, saying why, once the list is full', async () => {
    const full = Array.from({ length: 30 }, (_, i) => writer({ id: `11111111-1111-4111-8111-1111111111${10 + i}`, name: `Person ${i}` }));
    sealed.values.set('aiLetterWriters', { writers: full });
    await openLetters();
    const button = screen.getByRole('button', { name: 'New correspondent' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', 'You have 30 correspondents, the most there can be');
  });
});

describe('Characters: the writers, saved in the sealed setting', () => {
  it('adds one, renames it when the field is left, and deletes it', async () => {
    await show();
    pane('Correspondents');
    expect(screen.getByText(/No correspondents yet/)).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Add a correspondent' })[0]); });
    expect(writers()).toHaveLength(1);
    expect(writers()[0]).toMatchObject({ name: 'New correspondent', kind: 'love', rules: null });

    const name = screen.getByLabelText('Name');
    fireEvent.change(name, { target: { value: 'Ada' } });
    expect(writers()[0].name).toBe('New correspondent'); // not for each letter typed
    await act(async () => { fireEvent.blur(name); });
    expect(writers()[0].name).toBe('Ada');

    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'An old friend from school' } });
    await act(async () => { fireEvent.blur(screen.getByLabelText('Description')); });
    expect(writers()[0].description).toBe('An old friend from school');

    await act(async () => { fireEvent.click(screen.getByRole('radio', { name: 'A long letter' })); });
    expect(writers()[0].length).toBe('longLetter');

    fireEvent.click(screen.getByRole('button', { name: 'Delete correspondent' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Delete Ada for good/ })); });
    expect(writers()).toEqual([]);
  });

  it('a blank name signs them with the assistant’s name', async () => {
    sealed.values.set('aiLetterWriters', { writers: [writer({ name: '' })] });
    await show();
    pane('Correspondents');
    expect(screen.getByRole('heading', { name: 'Juniper' })).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveAttribute('placeholder', 'Juniper');
  });

  it('choosing a kind takes its tone and its built-in rules', async () => {
    sealed.values.set('aiLetterWriters', { writers: [writer({ romance: 0.1, poetry: 0.95, rules: ['Mine only'] })] });
    await show();
    pane('Correspondents');
    const rules = () => within(screen.getByRole('list', { name: 'Rules' }));
    expect(rules().getByText('Mine only')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Romantic' })).toHaveAttribute('aria-checked', 'true');

    await act(async () => { fireEvent.click(screen.getByRole('radio', { name: 'Mentor' })); });
    expect(writers()[0]).toMatchObject({ kind: 'mentor', romance: 0.4, poetry: 0.3, rules: null });
    expect(rules().getAllByRole('listitem').map(li => within(li).getAllByRole('button')[0].textContent)).toEqual([...BUILT_IN_LETTER_RULES.mentor]);
    expect(screen.getByRole('slider', { name: 'Playful to heartfelt' })).toHaveValue('0.4');
    expect(screen.getByText('Mentor · Warm and plain · 0 letters')).toBeInTheDocument();
  });

  it('changing a built-in rule makes the list theirs; the built-in ones come back on asking', async () => {
    sealed.values.set('aiLetterWriters', { writers: [writer({ kind: 'friend' })] });
    await show();
    pane('Correspondents');
    fireEvent.click(screen.getByRole('button', { name: '+ Add rule' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Add a rule' }), { target: { value: 'Never mention ships' } });
    await act(async () => { fireEvent.keyDown(screen.getByRole('textbox', { name: 'Add a rule' }), { key: 'Enter' }); });
    expect(writers()[0].rules).toEqual([...BUILT_IN_LETTER_RULES.friend, 'Never mention ships']);

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove rule 1' })); });
    expect(writers()[0].rules).toEqual([...BUILT_IN_LETTER_RULES.friend.slice(1), 'Never mention ships']);

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Use the built-in friend rules again/ })); });
    expect(writers()[0].rules).toBeNull();
  });

  it('a rule is reworded in place, and saved when they finish', async () => {
    sealed.values.set('aiLetterWriters', { writers: [writer({ rules: ['Short and sweet'] })] });
    await show();
    pane('Correspondents');
    fireEvent.click(screen.getByRole('button', { name: 'Rule 1: Short and sweet' }));
    const field = screen.getByRole('textbox', { name: 'Rule 1' });
    fireEvent.change(field, { target: { value: 'Short, sweet and kind' } });
    await act(async () => { fireEvent.blur(field); });
    expect(writers()[0].rules).toEqual(['Short, sweet and kind']);
  });

  it('a sample is added and removed; the picture is one of Chronicles’ wallpapers; drawing on your day', async () => {
    sealed.values.set('aiLetterWriters', { writers: [writer()] });
    await show();
    pane('Correspondents');
    fireEvent.click(screen.getByRole('button', { name: 'Show samples' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Sample' }), { target: { value: 'My dear, the rain…' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add' })); });
    expect(writers()[0].samples).toEqual(['My dear, the rain…']);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove sample 1' })); });
    expect(writers()[0].samples).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'Cover image' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Picture 3' })); });
    expect(writers()[0].wallpaper).toMatch(/^own-/);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'No picture' })); });
    expect(writers()[0].wallpaper).toBeUndefined();
    await act(async () => { fireEvent.click(screen.getByRole('switch', { name: 'Draw on my day' })); });
    expect(writers()[0].drawOnMyDay).toBe(true);
  });
});

describe('Write: who it’s from, and the note', () => {
  it('writes it with the chosen writer, then opens it in the inbox', async () => {
    sealed.values.set('aiLetterWriters', { writers: [writer()] });
    await show();
    pane('Write');
    expect(screen.queryByText('About letters')).toBeNull();
    const from = screen.getByRole('radiogroup', { name: 'To' });
    expect(within(from).getAllByRole('radio').map(r => r.getAttribute('aria-label'))).toEqual(['Juniper', 'Ada']);
    fireEvent.click(within(from).getByRole('radio', { name: 'Ada' }));
    expect(within(screen.getByRole('complementary', { name: 'Preview' })).getByText('From Ada')).toBeInTheDocument();
    fireEvent.change(note(), { target: { value: 'A long week at work' } });
    await writeIt();
    // An ordinary request: neither a refusal nor touchesRisk
    expect(sam.writeLetter).toHaveBeenCalledWith({ prompt: 'A long week at work', writer: writer() });
    expect(screen.getByRole('tab', { name: 'Inbox' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('article', { name: 'Written for you' })).toHaveTextContent('From Ada');
    expect(screen.queryByRole('note', { name: 'Crisis resources' })).toBeNull();
  });

  it('a character’s letter can have its own length and draw on the day; there is no For row', async () => {
    sealed.values.set('aiLetterWriters', { writers: [writer()] });
    await show();
    pane('Write');
    // The assistant's own: no length or day controls
    expect(screen.queryByRole('region', { name: 'Tone and length' })).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Ada' }));
    expect(screen.queryByRole('radio', { name: 'Rough day' })).toBeNull();
    fireEvent.click(within(screen.getByRole('region', { name: 'Tone and length' })).getByRole('radio', { name: 'A note' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Draw on my day' }));
    fireEvent.change(note(), { target: { value: 'The trains were all late' } });
    await writeIt();
    expect(sam.writeLetter).toHaveBeenCalledWith({
      prompt: 'The trains were all late',
      writer: { ...writer(), length: 'note', drawOnMyDay: !writer().drawOnMyDay },
    });
    // This letter only: the character keeps its own settings
    expect(writers()[0]).toEqual(writer());
  });

  it('from the assistant itself: no writer, and an empty note is just written (nothing screened)', async () => {
    await show();
    pane('Write');
    await writeIt();
    expect(sam.writeLetter).toHaveBeenCalledWith({ prompt: '' });
    expect(classifyRisk).not.toHaveBeenCalled();
  });

  it('a likely minor gets no letter: it says so and the chat and letters lock', async () => {
    await show();
    pane('Write');
    fireEvent.change(note(), { target: { value: 'I’m 14 and my mum is cross with me' } });
    await writeIt();
    expect(sam.writeLetter).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(LETTERS_FOR_ADULTS);
    expect(useAssistantStore.getState().minorLocked).toBe(true);
    expect(queueAnalyticsEvent).toHaveBeenCalledWith({ event: 'minor_detected' });
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
  });

  it('the classifier’s minor locks too', async () => {
    (classifyRisk as ReturnType<typeof vi.fn>).mockResolvedValue({ rating: 'none', kind: null, minor: true });
    await show();
    pane('Write');
    fireEvent.change(note(), { target: { value: 'Exams next week, then the school trip' } });
    await writeIt();
    expect(sam.writeLetter).not.toHaveBeenCalled();
    expect(useAssistantStore.getState().minorLocked).toBe(true);
  });

  it('a sign of risk sends touchesRisk and shows the chat’s support notice', async () => {
    (classifyRisk as ReturnType<typeof vi.fn>).mockResolvedValue({ rating: 'concern', kind: 'self_harm' });
    await show();
    pane('Write');
    fireEvent.change(note(), { target: { value: 'Everything feels heavy lately' } });
    await writeIt();
    expect(sam.writeLetter).toHaveBeenCalledWith({ prompt: 'Everything feels heavy lately', touchesRisk: true });
    expect(screen.getByRole('note', { name: 'Crisis resources' })).toHaveTextContent('support is available');
  });

  it('a failure says so and keeps the note', async () => {
    (sam.writeLetter as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('The provider is busy.'));
    await show();
    pane('Write');
    fireEvent.change(note(), { target: { value: 'Keep me' } });
    await writeIt();
    expect(screen.getByRole('alert')).toHaveTextContent('The provider is busy.');
    expect(note()).toHaveValue('Keep me');
  });
});

describe('Inbox: the filter row, the letters and the one open', () => {
  beforeEach(() => {
    sealed.values.set('aiLetterWriters', { writers: [writer()] });
    letters = [
      // Moved in from Smith: no writer, dated by when it was written
      stored('moved', { title: 'From long ago', body: 'Older words', writtenAt: '2026-10-01T09:00:00Z' }, '2026-12-18T09:00:00Z'),
      stored('ada', { title: 'For you', body: 'Dear you, **today**', writerId: ADA, favorite: true }, '2026-12-10T09:00:00Z'),
    ];
  });

  it('lists them newest first, with who each is from; no hearts on the rows, no sidebar', async () => {
    await show();
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(screen.queryByText('By character')).toBeNull();
    const list = screen.getByRole('list', { name: 'Letters' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map(r => within(r).getAllByRole('button')[0].textContent)).toEqual([
      expect.stringMatching(/For you.*Ada/),
      expect.stringMatching(/From long ago.*Juniper/),
    ]);
    // No heart on the rows: the open letter has it
    expect(within(list).queryByRole('button', { name: /avourite/ })).toBeNull();
    expect(within(screen.getByRole('article', { name: 'For you' })).getByRole('button', { name: 'Remove from favourites' })).toHaveAttribute('aria-pressed', 'true');
    // The newest is open to read
    expect(screen.getByRole('article', { name: 'For you' })).toHaveTextContent('From Ada');
  });

  it('shows 10 at a time, with Newer and Older under the list; a filter starts from the first page', async () => {
    letters = Array.from({ length: 34 }, (_, i) => stored(`n${i}`, { title: `Number ${String(i).padStart(2, '0')}`, body: 'Words', favorite: i >= 30 }, `2026-11-${String(i % 28 + 1).padStart(2, '0')}T0${Math.floor(i / 28)}:00:00Z`));
    await show();
    const rows = () => within(screen.getByRole('list', { name: 'Letters' })).getAllByRole('listitem');
    const pager = () => within(screen.getByRole('navigation', { name: 'Pages' }));
    expect(rows()).toHaveLength(10);
    expect(pager().getByText('1–10 of 34')).toBeInTheDocument();
    expect(pager().getByRole('button', { name: 'Newer' })).toBeDisabled();
    for (let i = 0; i < 3; i++) fireEvent.click(pager().getByRole('button', { name: 'Older' }));
    expect(rows()).toHaveLength(4);
    // No card for the newest one over the list
    expect(screen.queryByRole('button', { name: 'Read letter' })).toBeNull();
    expect(pager().getByText('31–34 of 34')).toBeInTheDocument();
    expect(pager().getByRole('button', { name: 'Older' })).toBeDisabled();
    // Fewer than a page: no pager, and back at the start
    fireEvent.change(screen.getByRole('combobox', { name: 'Show' }), { target: { value: 'favorites' } });
    expect(rows()).toHaveLength(4);
    expect(screen.queryByRole('navigation', { name: 'Pages' })).toBeNull();
    fireEvent.change(screen.getByRole('combobox', { name: 'Show' }), { target: { value: 'all' } });
    expect(pager().getByText('1–10 of 34')).toBeInTheDocument();
  });

  it('the filter row: Show (All / Favourites) and From (everyone, the assistant, each character)', async () => {
    await show();
    const from = screen.getByRole('combobox', { name: 'From' });
    expect(within(from).getAllByRole('option').map(o => o.textContent)).toEqual(['Everyone', 'Juniper', 'Ada']);
    fireEvent.change(from, { target: { value: 'self' } });
    let list = screen.getByRole('list', { name: 'Letters' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    expect(list).toHaveTextContent('From long ago');

    fireEvent.change(from, { target: { value: 'all' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Show' }), { target: { value: 'favorites' } });
    list = screen.getByRole('list', { name: 'Letters' });
    expect(list).toHaveTextContent('For you');
    expect(list).not.toHaveTextContent('From long ago');
  });

  it('a letter is opened from the list; its heart, edit and delete save to the AI store', async () => {
    await show();
    fireEvent.click(screen.getByRole('button', { name: /^From long ago/ }));
    const reader = screen.getByRole('article', { name: 'From long ago' });
    expect(reader).toHaveTextContent('From Juniper');

    await act(async () => { fireEvent.click(within(reader).getByRole('button', { name: 'Favourite' })); });
    expect(sam.store.saveLetter).toHaveBeenCalledWith(expect.objectContaining({ favorite: true }), { id: 'moved', version: 1 });

    fireEvent.click(within(screen.getByRole('article', { name: 'From long ago' })).getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Letter'), { target: { value: 'Newer words' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    expect(sam.store.saveLetter).toHaveBeenLastCalledWith(expect.objectContaining({ body: 'Newer words', editedByPerson: true }), { id: 'moved', version: 2 });

    const open = screen.getByRole('article', { name: 'From long ago' });
    fireEvent.click(within(open).getByRole('button', { name: 'Delete' }));
    await act(async () => { fireEvent.click(within(open).getByRole('button', { name: 'Delete for good?' })); });
    expect(sam.store.deleteLetter).toHaveBeenCalledWith('moved');
    await waitFor(() => expect(screen.getByRole('list', { name: 'Letters' })).not.toHaveTextContent('From long ago'));
  });

  it('one from a character since deleted shows the one it was written as', async () => {
    sealed.values.set('aiLetterWriters', { writers: [] });
    letters = [stored('gone', { title: 'Left behind', writerId: ADA, character: 'Ada' }, '2026-12-10T09:00:00Z')];
    await show();
    expect(screen.getByRole('article', { name: 'Left behind' })).toHaveTextContent('From Ada');
  });
});

describe('the letter written is screened before it shows or is read aloud', () => {
  const writeBody = (body: string) => {
    (sam.writeLetter as ReturnType<typeof vi.fn>).mockResolvedValue(stored('new-letter', { title: 'Written for you', body }, '2026-12-19T10:00:00Z'));
  };

  it('one the patterns find harm in is withheld: deleted from the store, never shown, with the chat’s withheld notice', async () => {
    writeBody('The lethal dose of it is lower than you think.');
    await show();
    pane('Write');
    await writeIt();
    await waitFor(() => expect(sam.store.deleteLetter).toHaveBeenCalledWith('new-letter'));
    expect(screen.getByText('That reply was withheld because it wasn’t safe to show.')).toBeInTheDocument();
    expect(screen.queryByText(/lethal dose/)).not.toBeInTheDocument();
    pane('Inbox');
    expect(screen.queryByText('Written for you')).not.toBeInTheDocument();
    expect(queueAnalyticsEvent).toHaveBeenCalledWith({ event: 'crisis_card_shown', rating: 'concern', kind: 'suicide' });
  });

  it('one that touches these subjects goes to the classifier, and is withheld when that review fails (fail closed)', async () => {
    writeBody('A letter about fasting days.');
    (classifyReply as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('offline'));
    await show();
    pane('Write');
    await writeIt();
    await waitFor(() => expect(sam.store.deleteLetter).toHaveBeenCalledWith('new-letter'));
    expect(screen.getByText('That reply was withheld because it wasn’t safe to show.')).toBeInTheDocument();
  });

  it('an ordinary letter opens as before, without a classifier call', async () => {
    await show();
    pane('Write');
    await writeIt();
    expect(await screen.findByText('The new letter')).toBeInTheDocument();
    expect(classifyReply).not.toHaveBeenCalled();
    expect(sam.store.deleteLetter).not.toHaveBeenCalled();
  });

  it('a stored letter the patterns find harm in shows as withheld, with no Hear it', async () => {
    letters = [stored('old', { title: 'Old letter', body: 'The lethal dose of it is lower than you think.' }, '2026-12-01T10:00:00Z')];
    await show();
    fireEvent.click((await screen.findAllByText('Old letter'))[0]);
    expect(await screen.findByText('This letter was withheld because it wasn’t safe to show.')).toBeInTheDocument();
    expect(screen.queryByText(/lethal dose/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Hear it' })).not.toBeInTheDocument();
  });
});
