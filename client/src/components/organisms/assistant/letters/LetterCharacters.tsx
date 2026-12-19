import { useState } from 'react';
import styled from 'styled-components';
import { LETTER_KINDS, LETTER_LENGTHS, type LetterWriter } from '@chronicles/shared';
import { entryRowPlain } from '../../../../styles/entryRow.js';
import { PillButton } from '../../../atoms/PillButton.js';
import { TextInput } from '../../../atoms/TextInput.js';
import { Textarea } from '../../../atoms/Textarea.js';
import { Toggle } from '../../../atoms/Toggle.js';
import { RangeInput } from '../../../atoms/RangeInput.js';
import { MaterialIcon } from '../../../atoms/MaterialIcon.js';
import { FormField } from '../../../molecules/FormField.js';
import { JoinedGroup, JoinedBtn } from '../../../molecules/fields/formKit.js';
import { QuietLink } from '../../../molecules/SettingsGroup.js';
import { Actions, Card, CardLabel, DeleteLink, Note } from '../parts.js';
import { WALLPAPERS, wallpaperThumb } from '../../../../utils/wallpapers.js';
import {
  LENGTH_LABELS, MAX_RULES, MAX_RULE_LENGTH, MAX_SAMPLES, MAX_SAMPLE_LENGTH, MAX_WRITERS,
  chooseKind, editRules, kindLabel, rulesOf, toneWords, warmestTone, writerName,
} from '../../../../utils/letterWriters.js';
import { WriterPicture } from './letterParts.js';

/*
 * Characters (Smith's Characters tab): who writes the letters. The list (+ adds one), the chosen
 * one at a glance (their picture with their name, kind and tone over it), and their settings —
 * name (blank = signed with the assistant's name), who they are, the kind of letters (Romantic,
 * Friend or Mentor: choosing one takes its tone and its built-in rules), tone and style, length,
 * picture, drawing on your day, sample letters and the letter rules. Each saved as it's changed
 * (text when you leave the field), to the sealed setting `aiLetterWriters`.
 */

const Layout = styled.div`
  container-type: inline-size;
  & > div {
    display: grid;
    grid-template-columns: 260px minmax(0, 1fr);
    gap: 24px;
    align-items: start;
  }
  @container (max-width: 700px) { & > div { grid-template-columns: minmax(0, 1fr); gap: 20px; } }
`;

const ListHead = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
  h3 { margin: 0; font-family: var(--font-display); font-size: 22px; font-weight: 300; color: var(--text-primary); }
`;

const AddButton = styled.button`
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: none;
  color: var(--color-accent-soft);
  cursor: pointer;
  &:disabled { color: var(--text-disabled); cursor: default; }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

const Characters = styled.ul`
  list-style: none;
  margin: 0;
  padding: 0;
  & > li + li { border-top: 1px solid var(--border-subtle); }
`;

const CharacterRow = styled.button<{ $active?: boolean }>`
  ${entryRowPlain}
  --row-plain-bg: transparent;
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  padding: 10px 0;
  border: none;
  text-align: left;
  font-family: var(--font-sans);
  cursor: pointer;
  & > span:last-child { min-width: 0; display: grid; gap: 2px; }
  .name { font-size: 15px; color: var(--text-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .kind { font-size: 13px; color: var(--text-muted); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

/* The chosen one at a glance: their picture, a shade over its foot, their name on it */
const Profile = styled.div`
  position: relative;
  height: 200px;
  margin-bottom: 20px;
  border-radius: var(--r-lg, 6px);
  overflow: hidden;
  background: var(--bg-tile);
  &::after { content: ''; position: absolute; inset: 0; background: linear-gradient(to bottom, transparent 40%, rgba(0, 0, 0, 0.65)); }
  & > div:last-child {
    position: absolute;
    left: 20px;
    right: 20px;
    bottom: 18px;
    z-index: 1;
    color: #fff;
  }
  h3 { margin: 0; font-family: var(--font-display); font-size: 40px; font-weight: 200; line-height: 1.1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  p { margin: 4px 0 0; font-family: var(--font-sans); font-size: 15px; opacity: 0.88; }
`;

const Fields = styled.div`
  display: grid;
  gap: 4px;
`;

const Hint = styled.p`
  margin: 8px 0 0;
  font-family: var(--font-sans);
  font-size: 13px;
  line-height: 1.5;
  color: var(--text-muted);
`;

const Range = styled.div`
  display: grid;
  grid-template-columns: 76px minmax(0, 1fr) 76px;
  align-items: center;
  gap: 12px;
  font-family: var(--font-sans);
  font-size: 13px;
  color: var(--text-secondary);
  & > span:last-child { text-align: right; }
  & + & { margin-top: 14px; }
`;

const Pictures = styled.div`
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(72px, 1fr));
  gap: 8px;
`;

const PictureTile = styled.button<{ $src?: string }>`
  height: 48px;
  padding: 0;
  border: 1px solid ${({ $src }) => ($src ? 'transparent' : 'var(--border-card)')};
  border-radius: var(--r-lg, 6px);
  background: ${({ $src }) => ($src ? `center / cover no-repeat url(${$src})` : 'transparent')};
  color: var(--text-muted);
  cursor: pointer;
  &[aria-pressed='true'] { outline: 2px solid var(--color-accent-line); outline-offset: 1px; }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

const SwitchRow = styled.div`
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin: 8px 0 18px;
  font-family: var(--font-sans);
  & > div:first-child { font-size: 15px; color: var(--text-primary); }
`;

const Stack = styled.ol`
  list-style: none;
  margin: 0 0 10px;
  padding: 0;
  display: grid;
  gap: 8px;
`;

const StackItem = styled.li`
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px;
  border-radius: var(--r-lg, 6px);
  background: var(--bg-sunken);
  font-family: var(--font-sans);
  font-size: 14px;
  line-height: 1.5;
  color: var(--text-secondary);
  & > .number { flex: none; width: 22px; text-align: right; color: var(--text-muted); }
  & > .text { flex: 1; min-width: 0; overflow-wrap: anywhere; white-space: pre-wrap; }
  /* A rule reworded in place: the field takes the row */
  & > input { flex: 1; min-width: 0; }
`;

const Remove = styled.button`
  flex: none;
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: none;
  color: var(--text-muted);
  cursor: pointer;
  &:hover { color: var(--text-primary); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

const AddRow = styled.div`
  display: flex;
  align-items: flex-start;
  gap: 10px;
  & > :first-child { flex: 1; min-width: 0; }
`;

const RuleField = styled.input.attrs({ 'data-underline': '' } as Record<string, string>)`
  border: none;
  border-bottom: 1px solid var(--color-accent-line);
  background: transparent;
  font: inherit;
  color: var(--text-primary);
  padding: 0 0 2px;
  outline: none;
`;

/* A rule as text; a click turns it into a field to reword it, saved when they finish */
const RuleText = styled.button`
  padding: 0;
  border: none;
  background: none;
  font: inherit;
  color: inherit;
  text-align: left;
  cursor: text;
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; border-radius: 2px; }
`;

const SectionLabel = styled.h4`
  margin: 22px 0 10px;
  font-family: var(--font-sans);
  font-size: 15px;
  font-weight: 600;
  color: var(--text-primary);
`;

interface CharactersProps {
  assistantName: string;
  writers: LetterWriter[];
  loaded: boolean;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onAdd: () => void;
  onUpdate: (id: string, change: (writer: LetterWriter) => LetterWriter) => void;
  onRemove: (id: string) => void;
}

export function LetterCharacters({ assistantName, writers, loaded, selectedId, onSelect, onAdd, onUpdate, onRemove }: CharactersProps) {
  const selected = writers.find(w => w.id === selectedId) ?? writers[0];
  const full = writers.length >= MAX_WRITERS;

  return (
    <Layout>
      <div>
        <Card aria-label="Characters">
          <ListHead>
            <h3>Characters</h3>
            <AddButton type="button" aria-label="Add a character" title="Add a character" disabled={!loaded || full} onClick={onAdd}>
              <MaterialIcon $size={22} aria-hidden="true">add</MaterialIcon>
            </AddButton>
          </ListHead>
          {!loaded && <Note role="status">Loading…</Note>}
          {loaded && writers.length === 0 && (
            <Note>No characters yet. Letters come from {assistantName} until you add one: someone with their own name, kind of letter, voice and picture.</Note>
          )}
          <Characters aria-label="Characters">
            {writers.map(writer => (
              <li key={writer.id}>
                <CharacterRow type="button" $active={writer.id === selected?.id} aria-current={writer.id === selected?.id ? 'true' : undefined}
                  onClick={() => onSelect(writer.id)}>
                  <WriterPicture wallpaper={writer.wallpaper} name={writerName(writer, assistantName)} size={44} />
                  <span>
                    <span className="name">{writerName(writer, assistantName)}</span>
                    <span className="kind">{kindLabel(writer.kind)}</span>
                  </span>
                </CharacterRow>
              </li>
            ))}
          </Characters>
          {loaded && writers.length === 0 && (
            <Actions><PillButton type="button" onClick={onAdd}>Add a character</PillButton></Actions>
          )}
        </Card>

        {selected && (
          <CharacterSettings key={selected.id} writer={selected} assistantName={assistantName}
            onChange={change => onUpdate(selected.id, change)} onRemove={() => onRemove(selected.id)} />
        )}
      </div>
    </Layout>
  );
}

function CharacterSettings({ writer, assistantName, onChange, onRemove }: {
  writer: LetterWriter;
  assistantName: string;
  onChange: (change: (writer: LetterWriter) => LetterWriter) => void;
  onRemove: () => void;
}) {
  const name = writerName(writer, assistantName);
  // Text and sliders change here as they're typed or dragged, and are saved when they finish
  const [draftName, setDraftName] = useState(writer.name);
  const [draftDescription, setDraftDescription] = useState(writer.description);
  const [tone, setTone] = useState({ romance: writer.romance, poetry: writer.poetry });
  // Choosing a kind resets the sliders to its presets: follow them
  const [toneFrom, setToneFrom] = useState({ romance: writer.romance, poetry: writer.poetry });
  if (toneFrom.romance !== writer.romance || toneFrom.poetry !== writer.poetry) {
    setToneFrom({ romance: writer.romance, poetry: writer.poetry });
    setTone({ romance: writer.romance, poetry: writer.poetry });
  }
  const [newSample, setNewSample] = useState('');
  const [newRule, setNewRule] = useState('');
  const [rewording, setRewording] = useState<{ index: number; text: string } | null>(null);
  const rules = rulesOf(writer);
  const shown = { ...writer, ...tone };

  const commitTone = () => {
    if (tone.romance !== writer.romance || tone.poetry !== writer.poetry) onChange(w => ({ ...w, ...tone }));
  };
  const commitName = () => { const next = draftName.trim().slice(0, 60); if (next !== writer.name) onChange(w => ({ ...w, name: next })); };
  const commitDescription = () => {
    const next = draftDescription.slice(0, 4_000);
    if (next !== writer.description) onChange(w => ({ ...w, description: next }));
  };
  const addSample = () => {
    const sample = newSample.trim().slice(0, MAX_SAMPLE_LENGTH);
    if (!sample) return;
    onChange(w => (w.samples.length < MAX_SAMPLES ? { ...w, samples: [...w.samples, sample] } : w));
    setNewSample('');
  };
  const removeSample = (index: number, sample: string) => {
    // Only if this sample is still the one at this place in the list
    onChange(w => (w.samples[index] === sample ? { ...w, samples: w.samples.filter((_, at) => at !== index) } : w));
  };
  const addRule = () => {
    const rule = newRule.replace(/\s*\n\s*/g, ' ').trim();
    if (!rule) return;
    onChange(w => editRules(w, list => (list.some(r => r.toLowerCase() === rule.toLowerCase()) ? list : [...list, rule])));
    setNewRule('');
  };
  /** A rule reworded in place; emptied, it's removed — only if it's still the one at that place */
  const reword = (index: number, original: string, text: string) => {
    onChange(w => editRules(w, list => (list[index] !== original ? list
      : text.trim() ? list.map((r, at) => (at === index ? text : r)) : list.filter((_, at) => at !== index))));
  };
  const toneSlider = (key: 'romance' | 'poetry', low: string, high: string, label: string) => (
    <Range>
      <span aria-hidden="true">{low}</span>
      <RangeInput min={0} max={1} step={0.01} value={tone[key]} aria-label={label}
        onChange={e => setTone(t => ({ ...t, [key]: Number(e.target.value) }))}
        onPointerUp={commitTone} onKeyUp={commitTone} onBlur={commitTone} />
      <span aria-hidden="true">{high}</span>
    </Range>
  );

  return (
    <section aria-label={`${name}’s settings`}>
      <Profile>
        <WriterPicture wallpaper={writer.wallpaper} name={name} large />
        <div>
          <h3>{name}</h3>
          <p>{kindLabel(writer.kind)} · {toneWords(shown)}</p>
        </div>
      </Profile>

      <Card aria-label="Character settings">
        <CardLabel><span>Character settings</span></CardLabel>
        <Fields>
          <FormField label="Name" htmlFor="writer-name">
            <TextInput id="writer-name" value={draftName} maxLength={60} placeholder={assistantName}
              onChange={e => setDraftName(e.target.value)} onBlur={commitName}
              onKeyDown={e => { if (e.key === 'Enter') commitName(); }} />
            <Hint>Leave it blank to have {assistantName} sign them, or give any name you like.</Hint>
          </FormField>
          <FormField label="Description" htmlFor="writer-description">
            <Textarea id="writer-description" value={draftDescription} style={{ minHeight: 110 }}
              placeholder="Their voice, how they speak to you, your history together, what they would never say…"
              onChange={e => setDraftDescription(e.target.value.slice(0, 4_000))} onBlur={commitDescription} />
          </FormField>
          <FormField label="Kind">
            <div>
              <JoinedGroup role="radiogroup" aria-label="Kind">
                {LETTER_KINDS.map(kind => (
                  <JoinedBtn key={kind} type="button" role="radio" aria-checked={writer.kind === kind} $active={writer.kind === kind} $fill
                    onClick={() => { if (writer.kind !== kind) onChange(w => chooseKind(w, kind)); }}>{kindLabel(kind)}</JoinedBtn>
                ))}
              </JoinedGroup>
              <Hint>Each kind starts with its own tone, style and letter rules; change any of them below.</Hint>
            </div>
          </FormField>
          <FormField label="Tone and style">
            <div>
              {toneSlider('romance', 'Playful', warmestTone(writer.kind), `Playful to ${warmestTone(writer.kind).toLowerCase()}`)}
              {toneSlider('poetry', 'Plain', 'Poetic', 'Plain to poetic')}
            </div>
          </FormField>
          <FormField label="Length">
            <JoinedGroup role="radiogroup" aria-label="Length">
              {LETTER_LENGTHS.map(length => (
                <JoinedBtn key={length} type="button" role="radio" aria-checked={writer.length === length} $active={writer.length === length} $fill
                  onClick={() => onChange(w => ({ ...w, length }))}>{LENGTH_LABELS[length]}</JoinedBtn>
              ))}
            </JoinedGroup>
          </FormField>
          <FormField label="Picture">
            <Pictures role="group" aria-label="Picture">
              <PictureTile type="button" aria-pressed={!writer.wallpaper} aria-label="No picture" title="No picture"
                onClick={() => onChange(w => ({ ...w, wallpaper: undefined }))}>
                <MaterialIcon $size={18} aria-hidden="true">visibility_off</MaterialIcon>
              </PictureTile>
              {WALLPAPERS.map((wallpaper, index) => (
                <PictureTile key={wallpaper.id} type="button" $src={wallpaperThumb(wallpaper.id)} aria-pressed={writer.wallpaper === wallpaper.id}
                  aria-label={`Picture ${index + 1}`} onClick={() => onChange(w => ({ ...w, wallpaper: wallpaper.id }))} />
              ))}
            </Pictures>
          </FormField>
        </Fields>

        <SwitchRow>
          <div>
            Draw on your day
            <Hint>Goals you’re working toward and your journal, in a word or two.</Hint>
          </div>
          <Toggle checked={writer.drawOnMyDay} aria-label="Draw on your day" onChange={on => onChange(w => ({ ...w, drawOnMyDay: on }))} />
        </SwitchRow>

        <SectionLabel>Samples (optional)</SectionLabel>
        {writer.samples.length > 0 && (
          <Stack aria-label="Samples">
            {writer.samples.map((sample, index) => (
              <StackItem key={`${index}-${sample.slice(0, 20)}`}>
                <span className="text">{sample.length > 280 ? `${sample.slice(0, 280)}…` : sample}</span>
                <Remove type="button" aria-label={`Remove sample ${index + 1}`} title="Remove this sample" onClick={() => removeSample(index, sample)}>
                  <MaterialIcon $size={18} aria-hidden="true">remove</MaterialIcon>
                </Remove>
              </StackItem>
            ))}
          </Stack>
        )}
        {writer.samples.length < MAX_SAMPLES ? (
          <AddRow>
            <Textarea value={newSample} aria-label="Sample" placeholder="Paste a sample…" style={{ minHeight: 48 }}
              onChange={e => setNewSample(e.target.value.slice(0, MAX_SAMPLE_LENGTH))} />
            <PillButton type="button" $variant="neutral" disabled={!newSample.trim()} onClick={addSample}>Add</PillButton>
          </AddRow>
        ) : <Hint>That’s as many samples as a letter request can carry. Remove one to add another.</Hint>}

        <SectionLabel>Rules</SectionLabel>
        <Hint style={{ marginTop: 0, marginBottom: 12 }}>
          Every letter follows these. Write them in your own words, like “Never mention ships” or “Always end with how much you miss me.”
          {writer.rules === null && ` These are the built-in ones for the kind (${kindLabel(writer.kind)}); changing one makes the list yours.`}
        </Hint>
        {rules.length === 0 && <Hint style={{ marginBottom: 12 }}>No rules: letters follow only the tone and style above.</Hint>}
        {rules.length > 0 && (
          <Stack aria-label="Rules">
            {rules.map((rule, index) => (
              <StackItem key={`${index}-${rule.slice(0, 20)}`}>
                <span className="number" aria-hidden="true">{index + 1}.</span>
                {rewording?.index === index ? (
                  <RuleField autoFocus aria-label={`Rule ${index + 1}`} value={rewording.text} maxLength={MAX_RULE_LENGTH}
                    onChange={e => setRewording({ index, text: e.target.value })}
                    onBlur={() => { if (rewording.text !== rule) reword(index, rule, rewording.text); setRewording(null); }}
                    onKeyDown={e => {
                      if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                      if (e.key === 'Escape') setRewording(null);
                    }} />
                ) : (
                  <RuleText type="button" className="text" title="Reword this rule" aria-label={`Rule ${index + 1}: ${rule}`}
                    onClick={() => setRewording({ index, text: rule })}>
                    {rule}
                  </RuleText>
                )}
                <Remove type="button" aria-label={`Remove rule ${index + 1}`} title="Remove this rule"
                  onClick={() => onChange(w => editRules(w, list => (list[index] === rule ? list.filter((_, at) => at !== index) : list)))}>
                  <MaterialIcon $size={18} aria-hidden="true">remove</MaterialIcon>
                </Remove>
              </StackItem>
            ))}
          </Stack>
        )}
        {rules.length < MAX_RULES && (
          <AddRow>
            <TextInput value={newRule} aria-label="Add a rule" placeholder="Add a rule" maxLength={MAX_RULE_LENGTH}
              onChange={e => setNewRule(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addRule(); } }} />
            <PillButton type="button" $variant="neutral" disabled={!newRule.trim()} onClick={addRule}>Add</PillButton>
          </AddRow>
        )}
        {writer.rules !== null && (
          <Actions>
            <QuietLink type="button" onClick={() => onChange(w => ({ ...w, rules: null }))}>Use the built-in {kindLabel(writer.kind).toLowerCase()} rules again</QuietLink>
          </Actions>
        )}

        <Actions style={{ marginTop: 28, paddingTop: 16, borderTop: '1px solid var(--border-subtle)' }}>
          <DeleteLink label="Delete this character" confirm={`Delete ${name} for good? Their letters stay.`} onDelete={onRemove} />
        </Actions>
      </Card>
    </section>
  );
}
