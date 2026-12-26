import { useState } from 'react';
import styled from 'styled-components';
import { LETTER_KINDS, LETTER_LENGTHS, type LetterWriter } from '@chronicles/shared';
import { PillButton } from '../../../atoms/PillButton.js';
import { TextInput } from '../../../atoms/TextInput.js';
import { Textarea } from '../../../atoms/Textarea.js';
import { Toggle } from '../../../atoms/Toggle.js';
import { RangeInput } from '../../../atoms/RangeInput.js';
import { MaterialIcon } from '../../../atoms/MaterialIcon.js';
import { JoinedGroup, JoinedBtn } from '../../../molecules/fields/formKit.js';
import { QuietLink } from '../../../molecules/SettingsGroup.js';
import { Icon } from '../../../atoms/core/Icon.jsx';
import { Actions, Note } from '../parts.js';
import { WALLPAPERS, wallpaperThumb } from '../../../../utils/wallpapers.js';
import {
  LENGTH_LABELS, MAX_RULES, MAX_RULE_LENGTH, MAX_SAMPLES, MAX_SAMPLE_LENGTH, MAX_WRITERS,
  chooseKind, editRules, kindLabel, rulesOf, toneWords, warmestTone, writerName,
} from '../../../../utils/letterWriters.js';
import { WriterPicture, type StoredLetter } from './letterParts.js';

/*
 * Characters (2026-12-26, the user's mockup): who writes the letters. Left, the list (each with
 * its kind and how many it has written; + adds one). Right, the one picked: a header over its cover
 * picture (name, kind, tone, count, Write to them, Cover image), then cards — Who they are (name,
 * relationship, description), Voice & style (the two tone sliders, default length), Shaping their
 * letters (samples, the letter rules as chips, Draw on my day) — and Delete. Each change is saved as
 * it's made (text when you leave the field), to the sealed setting `aiLetterWriters`.
 */

const Layout = styled.div`
  container-type: inline-size;
  & > div {
    display: grid;
    grid-template-columns: 280px minmax(0, 1fr);
    gap: 36px;
    align-items: start;
  }
  @container (max-width: 760px) { & > div { grid-template-columns: minmax(0, 1fr); gap: 24px; } }
`;

const ListHead = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 14px;
  h3 { margin: 0; font: 500 18px var(--font-sans); color: var(--text-primary); }
`;

const AddButton = styled.button`
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  padding: 0;
  border: 1px solid color-mix(in srgb, var(--color-accent) 40%, transparent);
  border-radius: 10px;
  background: color-mix(in srgb, var(--color-accent) 14%, transparent);
  color: var(--color-accent-soft);
  cursor: pointer;
  &:disabled { opacity: 0.5; cursor: default; }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

const Characters = styled.ul`
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 6px;
`;

/* A character in the list: the one showing on a tint of the accent with an accent outline */
const CharacterRow = styled.button<{ $active?: boolean }>`
  display: flex;
  align-items: center;
  gap: 14px;
  width: 100%;
  padding: 12px 14px;
  border: 1px solid ${({ $active }) => ($active ? 'color-mix(in srgb, var(--color-accent) 36%, transparent)' : 'transparent')};
  border-radius: 14px;
  background: ${({ $active }) => ($active ? 'color-mix(in srgb, var(--color-accent) 12%, transparent)' : 'transparent')};
  text-align: left;
  font-family: var(--font-sans);
  cursor: pointer;
  &:hover { border-color: ${({ $active }) => ($active ? 'color-mix(in srgb, var(--color-accent) 36%, transparent)' : 'var(--color-accent-line)')}; }
  & > .who { flex: 1; min-width: 0; display: grid; gap: 2px; }
  .name { font-size: 15px; color: var(--text-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .kind { font-size: 13px; color: var(--text-muted); }
  .count { flex: none; font-size: 13px; color: var(--text-muted); }
  & > span:first-child > span { border-radius: 10px; }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

const Aside = styled.p`
  margin: 16px 6px 0;
  font: 400 13px/1.5 var(--font-sans);
  color: var(--text-muted);
`;

const Stack = styled.div`
  display: grid;
  gap: 20px;
  min-width: 0;
`;

/* The one picked, over its cover picture: a shade at its foot, the name on it */
const Profile = styled.div`
  position: relative;
  min-height: 200px;
  border-radius: 18px;
  overflow: hidden;
  background: var(--bg-tile);
  & > span:first-child { position: absolute; inset: 0; border-radius: 0; }
  &::after { content: ''; position: absolute; inset: 0; background: linear-gradient(to bottom, rgba(0, 0, 0, 0.12) 30%, rgba(0, 0, 0, 0.66)); }
  & > .cover { position: absolute; top: 14px; right: 16px; z-index: 1; }
  & > .foot {
    position: absolute; left: 26px; right: 22px; bottom: 20px; z-index: 1;
    display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 14px;
    color: #fff;
  }
  h3 { margin: 0; font-family: var(--font-display); font-size: 40px; font-weight: 300; line-height: 1.1; overflow-wrap: anywhere; }
  p { margin: 6px 0 0; font-family: var(--font-sans); font-size: 15px; opacity: 0.9; }
  .foot > button { display: inline-flex; align-items: center; gap: 10px; }
`;

/* Write to them: a plain outlined pill, white on the cover (no accent, regular weight) */
const WriteTo = styled.button`
  height: 38px;
  padding: 0 18px;
  border: 1px solid rgba(255, 255, 255, 0.6);
  border-radius: 999px;
  background: none;
  font: 400 14px var(--font-sans);
  color: #fff;
  cursor: pointer;
  &:hover { border-color: #fff; }
  &:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
`;

const CoverBtn = styled.button`
  padding: 4px 6px;
  border: none;
  border-radius: 6px;
  background: none;
  font: 400 14px var(--font-sans);
  color: rgba(255, 255, 255, 0.86);
  cursor: pointer;
  &:hover { color: #fff; text-decoration: underline; }
  &:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
`;

const Box = styled.section`
  padding: 22px 24px 24px;
  border: 1px solid var(--border-subtle);
  border-radius: 18px;
  background: var(--bg-panel);
  min-width: 0;
  & > h4 { margin: 0 0 16px; font: 500 17px var(--font-sans); color: var(--text-primary); }
`;

const Two = styled.div`
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
  gap: 20px;
  align-items: start;
`;

const FieldLabel = styled.label`
  display: flex;
  justify-content: space-between;
  gap: 12px;
  margin: 0 0 8px;
  font: 400 14px var(--font-sans);
  color: var(--text-muted);
`;

const Pair = styled.div`
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: 18px 24px;
  margin-bottom: 18px;
`;

const Hint = styled.p`
  margin: 8px 0 0;
  font-family: var(--font-sans);
  font-size: 13px;
  line-height: 1.5;
  color: var(--text-muted);
`;

/* A tone slider: its two ends named over it */
const Range = styled.div`
  margin-bottom: 20px;
  & > div { display: flex; justify-content: space-between; margin-bottom: 8px; font: 400 14px var(--font-sans); color: var(--text-muted); }
  & > input { width: 100%; }
`;

const Rule = styled.hr`
  margin: 18px 0;
  border: none;
  border-top: 1px solid var(--border-subtle);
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
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  font-family: var(--font-sans);
  & b { display: block; font-weight: 500; font-size: 15px; color: var(--text-primary); }
  & small { display: block; margin-top: 2px; font-size: 13px; color: var(--text-muted); }
`;

/* Samples: a row that opens the list and the box to paste one into */
const SampleRow = styled.div`
  display: flex;
  align-items: center;
  gap: 14px;
  font-family: var(--font-sans);
  & > span:first-child { color: var(--color-accent-soft); }
  & > span:nth-child(2) { flex: 1; min-width: 0; }
  & b { display: block; font-weight: 500; font-size: 15px; color: var(--text-primary); }
  & small { display: block; margin-top: 2px; font-size: 13px; color: var(--text-muted); }
`;

const Samples = styled.ol`
  list-style: none;
  margin: 14px 0 10px;
  padding: 0;
  display: grid;
  gap: 8px;
  & > li {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 10px 12px;
    border-radius: 10px;
    background: var(--bg-tile);
    font: 400 14px/1.5 var(--font-sans);
    color: var(--text-secondary);
  }
  & .text { flex: 1; min-width: 0; overflow-wrap: anywhere; white-space: pre-wrap; }
`;

/* The letter rules as chips: the words reword it, the × removes it */
const ruleChip = `
  display: inline-flex;
  align-items: center;
  gap: 2px;
  max-width: 100%;
  min-height: 34px;
  padding: 4px 6px 4px 14px;
  border-radius: 17px;
  background: var(--bg-tile);
  font: 400 14px/1.4 var(--font-sans);
  color: var(--text-secondary);
  & > input { min-width: 180px; }
`;
const RuleWrap = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
`;
const Rules = styled.ul`
  list-style: none;
  margin: 0;
  padding: 0;
  display: contents;
  & > li { ${ruleChip} }
`;
/* The chip a new rule is typed in (outside the list of rules) */
const RuleChip = styled.span`
  ${ruleChip}
  padding-right: 14px;
`;

const AddRule = styled.button`
  height: 34px;
  padding: 0 14px;
  border: 1px dashed var(--color-accent-line);
  border-radius: 999px;
  background: none;
  font: 400 14px var(--font-sans);
  color: var(--color-accent-soft);
  cursor: pointer;
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

const Remove = styled.button`
  flex: none;
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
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
  overflow-wrap: anywhere;
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; border-radius: 2px; }
`;

const SmallLabel = styled.h5`
  margin: 0 0 10px;
  font: 400 14px var(--font-sans);
  color: var(--text-muted);
`;

/* Delete: its own card, the button outlined in the danger colour (a second click confirms) */
const DangerBox = styled(Box)`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding: 20px 24px;
  border-color: color-mix(in srgb, var(--color-danger) 30%, var(--border-subtle));
  font-family: var(--font-sans);
  & b { display: block; font-weight: 500; font-size: 15px; color: var(--text-primary); }
  & small { display: block; margin-top: 2px; font-size: 13px; color: var(--text-muted); }
`;

const DangerBtn = styled.button`
  height: 40px;
  padding: 0 20px;
  border: 1px solid color-mix(in srgb, var(--color-danger) 60%, transparent);
  border-radius: 999px;
  background: none;
  font: 500 14px var(--font-sans);
  color: var(--color-danger);
  cursor: pointer;
  &:hover { border-color: var(--color-danger); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

interface CharactersProps {
  assistantName: string;
  writers: LetterWriter[];
  letters: StoredLetter[];
  loaded: boolean;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onAdd: () => void;
  onUpdate: (id: string, change: (writer: LetterWriter) => LetterWriter) => void;
  onRemove: (id: string) => void;
  /** Write, with this one picked */
  onWriteFrom: (id: string) => void;
}

const countFor = (letters: StoredLetter[], id: string) => letters.filter(letter => letter.value.writerId === id).length;

export function LetterCharacters({ assistantName, writers, letters, loaded, selectedId, onSelect, onAdd, onUpdate, onRemove, onWriteFrom }: CharactersProps) {
  const selected = writers.find(w => w.id === selectedId) ?? writers[0];
  const full = writers.length >= MAX_WRITERS;

  return (
    <Layout>
      <div>
        <section aria-label="Correspondents">
          <ListHead>
            <h3>Correspondents</h3>
            <AddButton type="button" aria-label="Add a correspondent" title="Add a correspondent" disabled={!loaded || full} onClick={onAdd}>
              <MaterialIcon $size={22} aria-hidden="true">add</MaterialIcon>
            </AddButton>
          </ListHead>
          {!loaded && <Note role="status">Loading…</Note>}
          {loaded && writers.length === 0 && (
            <Note>No correspondents yet. Add one: someone with their own name, kind of letter, voice and picture.</Note>
          )}
          <Characters aria-label="Correspondents">
            {writers.map(writer => (
              <li key={writer.id}>
                <CharacterRow type="button" $active={writer.id === selected?.id} aria-current={writer.id === selected?.id ? 'true' : undefined}
                  onClick={() => onSelect(writer.id)}>
                  <WriterPicture wallpaper={writer.wallpaper} name={writerName(writer, assistantName)} size={44} />
                  <span className="who">
                    <span className="name">{writerName(writer, assistantName)}</span>
                    <span className="kind">{kindLabel(writer.kind)}</span>
                  </span>
                  <span className="count" aria-label={`${countFor(letters, writer.id)} written`}>{countFor(letters, writer.id)}</span>
                </CharacterRow>
              </li>
            ))}
          </Characters>
          {loaded && writers.length === 0 && (
            <Actions><PillButton type="button" onClick={onAdd}>Add a correspondent</PillButton></Actions>
          )}
          <Aside>When no correspondent is picked, {assistantName} signs the letter.</Aside>
        </section>

        {selected && (
          <CharacterSettings key={selected.id} writer={selected} assistantName={assistantName} written={countFor(letters, selected.id)}
            onChange={change => onUpdate(selected.id, change)} onRemove={() => onRemove(selected.id)} onWriteFrom={() => onWriteFrom(selected.id)} />
        )}
      </div>
    </Layout>
  );
}

function CharacterSettings({ writer, assistantName, written, onChange, onRemove, onWriteFrom }: {
  writer: LetterWriter;
  assistantName: string;
  /** How many this one has written */
  written: number;
  onChange: (change: (writer: LetterWriter) => LetterWriter) => void;
  onRemove: () => void;
  onWriteFrom: () => void;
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
  const [coverOpen, setCoverOpen] = useState(false);
  const [samplesOpen, setSamplesOpen] = useState(false);
  const [addingRule, setAddingRule] = useState(false);
  const [confirming, setConfirming] = useState(false);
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
      <div aria-hidden="true"><span>{low}</span><span>{high}</span></div>
      <RangeInput min={0} max={1} step={0.01} value={tone[key]} aria-label={label}
        onChange={e => setTone(t => ({ ...t, [key]: Number(e.target.value) }))}
        onPointerUp={commitTone} onKeyUp={commitTone} onBlur={commitTone} />
    </Range>
  );

  return (
    <Stack as="section" aria-label={`${name}’s settings`}>
      <Profile>
        <WriterPicture wallpaper={writer.wallpaper} name={name} large />
        <div className="cover">
          <CoverBtn type="button" aria-expanded={coverOpen} onClick={() => setCoverOpen(open => !open)}>Cover image</CoverBtn>
        </div>
        <div className="foot">
          <div>
            <h3>{name}</h3>
            <p>{kindLabel(writer.kind)} · {toneWords(shown)} · {written} {written === 1 ? 'letter' : 'letters'}</p>
          </div>
          <WriteTo type="button" onClick={onWriteFrom}>
            <Icon name="mail" size={16} aria-hidden="true" />Write to {name}
          </WriteTo>
        </div>
      </Profile>

      {coverOpen && (
        <Box aria-label="Cover image">
          <h4>Cover image</h4>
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
        </Box>
      )}

      <Box aria-label="Who they are">
        <h4>Who they are</h4>
        <Pair>
          <div>
            <FieldLabel htmlFor="writer-name">Name</FieldLabel>
            <TextInput id="writer-name" value={draftName} maxLength={60} placeholder={assistantName}
              onChange={e => setDraftName(e.target.value)} onBlur={commitName}
              onKeyDown={e => { if (e.key === 'Enter') commitName(); }} />
            <Hint>Leave blank and {assistantName} signs instead.</Hint>
          </div>
          <div>
            <FieldLabel as="span">Relationship</FieldLabel>
            <JoinedGroup role="radiogroup" aria-label="Relationship">
              {LETTER_KINDS.map(kind => (
                <JoinedBtn key={kind} type="button" role="radio" aria-checked={writer.kind === kind} $active={writer.kind === kind} $fill
                  onClick={() => { if (writer.kind !== kind) onChange(w => chooseKind(w, kind)); }}>{kindLabel(kind)}</JoinedBtn>
              ))}
            </JoinedGroup>
            <Hint>Each starts with its own tone and letter rules.</Hint>
          </div>
        </Pair>
        <FieldLabel as="div"><label htmlFor="writer-description">Description</label><span aria-hidden="true">{draftDescription.length.toLocaleString()} / 4,000</span></FieldLabel>
        <Textarea id="writer-description" value={draftDescription} style={{ minHeight: 120 }}
          placeholder="Their voice, how they speak to you, your history together, what they would never say…"
          onChange={e => setDraftDescription(e.target.value.slice(0, 4_000))} onBlur={commitDescription} />
        <Hint>The writer reads this to stay in character. Notes in brackets guide them without being quoted.</Hint>
      </Box>

      <Two>
        <Box aria-label="Voice and style">
          <h4>Voice &amp; style</h4>
          {toneSlider('poetry', 'Plain', 'Poetic', 'Plain to poetic')}
          {toneSlider('romance', 'Playful', warmestTone(writer.kind), `Playful to ${warmestTone(writer.kind).toLowerCase()}`)}
          <SmallLabel>Default length</SmallLabel>
          <JoinedGroup role="radiogroup" aria-label="Length">
            {LETTER_LENGTHS.map(length => (
              <JoinedBtn key={length} type="button" role="radio" aria-checked={writer.length === length} $active={writer.length === length} $fill
                onClick={() => onChange(w => ({ ...w, length }))}>{LENGTH_LABELS[length]}</JoinedBtn>
            ))}
          </JoinedGroup>
        </Box>

        <Box aria-label="Shaping their letters">
          <h4>Shaping their letters</h4>
          <SampleRow>
            <span><Icon name="align-left" size={20} aria-hidden="true" /></span>
            <span>
              <b>Sample letters</b>
              <small>{writer.samples.length ? `${writer.samples.length} of ${MAX_SAMPLES}` : 'Give them a feel for the style'}</small>
            </span>
            <QuietLink type="button" aria-expanded={samplesOpen} aria-label={samplesOpen ? 'Hide samples' : 'Show samples'} onClick={() => setSamplesOpen(open => !open)}>
              {samplesOpen ? 'Hide' : writer.samples.length ? 'Edit' : 'Add'}
            </QuietLink>
          </SampleRow>
          {samplesOpen && (<>
            {writer.samples.length > 0 && (
              <Samples aria-label="Samples">
                {writer.samples.map((sample, index) => (
                  <li key={`${index}-${sample.slice(0, 20)}`}>
                    <span className="text">{sample.length > 280 ? `${sample.slice(0, 280)}…` : sample}</span>
                    <Remove type="button" aria-label={`Remove sample ${index + 1}`} title="Remove this sample" onClick={() => removeSample(index, sample)}>
                      <Icon name="x" size={14} aria-hidden="true" />
                    </Remove>
                  </li>
                ))}
              </Samples>
            )}
            {writer.samples.length < MAX_SAMPLES ? (
              <AddRow style={{ marginTop: 12 }}>
                <Textarea value={newSample} aria-label="Sample" placeholder="Paste a sample…" style={{ minHeight: 48 }}
                  onChange={e => setNewSample(e.target.value.slice(0, MAX_SAMPLE_LENGTH))} />
                <PillButton type="button" $variant="neutral" disabled={!newSample.trim()} onClick={addSample}>Add</PillButton>
              </AddRow>
            ) : <Hint>That’s as many samples as a request can carry. Remove one to add another.</Hint>}
          </>)}

          <Rule />
          <SmallLabel>Letter rules</SmallLabel>
          <RuleWrap>
          <Rules aria-label="Rules">
            {rules.map((rule, index) => (
              <li key={`${index}-${rule.slice(0, 20)}`}>
                {rewording?.index === index ? (
                  <RuleField autoFocus aria-label={`Rule ${index + 1}`} value={rewording.text} maxLength={MAX_RULE_LENGTH}
                    onChange={e => setRewording({ index, text: e.target.value })}
                    onBlur={() => { if (rewording.text !== rule) reword(index, rule, rewording.text); setRewording(null); }}
                    onKeyDown={e => {
                      if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                      if (e.key === 'Escape') setRewording(null);
                    }} />
                ) : (
                  <RuleText type="button" title="Reword this rule" aria-label={`Rule ${index + 1}: ${rule}`}
                    onClick={() => setRewording({ index, text: rule })}>
                    {rule}
                  </RuleText>
                )}
                <Remove type="button" aria-label={`Remove rule ${index + 1}`} title="Remove this rule"
                  onClick={() => onChange(w => editRules(w, list => (list[index] === rule ? list.filter((_, at) => at !== index) : list)))}>
                  <Icon name="x" size={13} aria-hidden="true" />
                </Remove>
              </li>
            ))}
          </Rules>
            {rules.length < MAX_RULES && (
              <RuleChip style={addingRule ? undefined : { padding: 0, background: 'none' }}>
                {addingRule ? (
                  <RuleField autoFocus aria-label="Add a rule" placeholder="A rule, then Return" value={newRule} maxLength={MAX_RULE_LENGTH}
                    onChange={e => setNewRule(e.target.value)}
                    onBlur={() => { addRule(); setAddingRule(false); }}
                    onKeyDown={e => {
                      if (e.key === 'Enter') { e.preventDefault(); addRule(); }
                      if (e.key === 'Escape') { setNewRule(''); setAddingRule(false); }
                    }} />
                ) : <AddRule type="button" onClick={() => setAddingRule(true)}>+ Add rule</AddRule>}
              </RuleChip>
            )}
          </RuleWrap>
          {rules.length === 0 && <Hint>No rules: they follow only the tone and style.</Hint>}
          {writer.rules === null
            ? <Hint>These are the built-in ones for {kindLabel(writer.kind)}. Changing one makes the list yours.</Hint>
            : <Hint><QuietLink type="button" onClick={() => onChange(w => ({ ...w, rules: null }))}>Use the built-in {kindLabel(writer.kind).toLowerCase()} rules again</QuietLink></Hint>}

          <Rule />
          <SwitchRow>
            <span>
              <b>Draw on my day</b>
              <small>Recent activity and journal summary</small>
            </span>
            <Toggle checked={writer.drawOnMyDay} aria-label="Draw on my day" onChange={on => onChange(w => ({ ...w, drawOnMyDay: on }))} />
          </SwitchRow>
        </Box>
      </Two>

      <DangerBox aria-label="Delete">
        <span>
          <b>Delete {name}</b>
          <small>Their past letters stay in your Inbox.</small>
        </span>
        <DangerBtn type="button" onBlur={() => setConfirming(false)}
          onClick={() => { if (confirming) onRemove(); else setConfirming(true); }}>
          {confirming ? `Delete ${name} for good?` : 'Delete correspondent'}
        </DangerBtn>
      </DangerBox>
    </Stack>
  );
}
