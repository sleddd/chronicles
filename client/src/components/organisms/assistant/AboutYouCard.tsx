import { useEffect, useRef, useState } from 'react';
import styled from 'styled-components';
import {
  ABOUT_YOU_SETTING_KEY, QUESTIONS, parseAboutYou, type AboutYouAnswers, type Question, type QuestionId,
} from '@chronicles/shared';
import { useEncryptedSetting } from '../../../hooks/useEncryptedSetting.js';
import { TextInput } from '../../atoms/TextInput.js';
import { Textarea } from '../../atoms/Textarea.js';
import { Chip, Chips } from '../../molecules/fields/formKit.js';
import { QuietLink } from '../../molecules/SettingsGroup.js';
import { showFlash } from '../../../services/flashNotice.js';
import { Card, CardLabel, Note } from './parts.js';

/*
 * "What {name} knows about you" (Smith's SettingsCompanionCard / AboutYouEditor, with the getting-
 * set-up questions as Smith asked them): the four questions with their notes — subjects to pick
 * (as many as they like) and their own words for the first two, their own words for the last two.
 * Any of them can be left unanswered, or cleared. Kept in the sealed `aiAboutYou` setting as they
 * go (a short pause after typing, and on leaving the page), with when it was last changed; the
 * browser host hands it to Sam (`aboutYou()`), which uses it in Extended.
 */

const Questions = styled.div`
  display: flex;
  flex-direction: column;
  gap: 28px;
  margin-top: 20px;
`;

const QuestionBlock = styled.fieldset`
  margin: 0;
  padding: 0;
  border: none;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
  & + & { padding-top: 24px; border-top: 1px solid var(--border-subtle); }
`;

const QuestionHead = styled.legend`
  padding: 0;
  margin-bottom: 4px;
  display: flex;
  align-items: baseline;
  gap: 14px;
  width: 100%;
`;

const Prompt = styled.span`
  flex: 1;
  font-family: var(--font-sans);
  font-size: 16px;
  font-weight: 500;
  color: var(--text-primary);
`;

const QuestionNote = styled.p`
  margin: -6px 0 0;
  font-family: var(--font-sans);
  font-size: 14px;
  color: var(--text-muted);
`;

const Foot = styled(Note)`
  margin-top: 24px;
  font-size: 13px;
`;

type Saved = Record<string, unknown> | null;

/** What is kept: no empty lists or blank words, and when it changed */
function forSaving(answers: AboutYouAnswers): AboutYouAnswers {
  const selections: AboutYouAnswers['selections'] = {};
  const freeText: AboutYouAnswers['freeText'] = {};
  for (const question of QUESTIONS) {
    const chosen = answers.selections[question.id];
    if (chosen?.length) selections[question.id] = chosen.slice(0, 40);
    const words = answers.freeText[question.id];
    if (words?.trim()) freeText[question.id] = words.slice(0, 4_000);
  }
  return { selections, freeText, updatedAt: new Date().toISOString() };
}

const answered = (answers: AboutYouAnswers, id: QuestionId) =>
  !!answers.selections[id]?.length || !!answers.freeText[id]?.trim();

export function AboutYouCard({ name }: { name: string }) {
  const [saved, persist, loaded] = useEncryptedSetting<Saved>(ABOUT_YOU_SETTING_KEY, null);
  const stored = parseAboutYou(saved);
  const [draft, setDraft] = useState<AboutYouAnswers>(stored);
  const pending = useRef<AboutYouAnswers | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const persistRef = useRef(persist);
  persistRef.current = persist;

  // Read (or changed in another tab's load): shown here unless something typed is waiting
  const storedKey = loaded ? JSON.stringify(saved) : '';
  useEffect(() => {
    if (loaded && pending.current === null) setDraft(parseAboutYou(saved));
  }, [storedKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const flush = () => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    const next = pending.current;
    if (!next) return;
    pending.current = null;
    persistRef.current(forSaving(next) as unknown as Record<string, unknown>)
      .catch(() => showFlash(`Couldn’t save what ${name} knows about you. Try again.`));
  };
  // Typing then leaving the page still saves
  useEffect(() => () => flush(), []); // eslint-disable-line react-hooks/exhaustive-deps

  const change = (next: AboutYouAnswers, at: 'now' | 'soon') => {
    if (!loaded) return;
    setDraft(next);
    pending.current = next;
    if (timer.current) clearTimeout(timer.current);
    if (at === 'now') flush();
    else timer.current = setTimeout(flush, 600);
  };

  const toggle = (id: QuestionId, optionId: string) => {
    const chosen = draft.selections[id] ?? [];
    const next = chosen.includes(optionId) ? chosen.filter(c => c !== optionId) : [...chosen, optionId];
    change({ ...draft, selections: { ...draft.selections, [id]: next } }, 'now');
  };
  const write = (id: QuestionId, words: string) =>
    change({ ...draft, freeText: { ...draft.freeText, [id]: words.slice(0, 4_000) } }, 'soon');
  const clear = (id: QuestionId) => {
    const selections = { ...draft.selections };
    const freeText = { ...draft.freeText };
    delete selections[id];
    delete freeText[id];
    change({ ...draft, selections, freeText }, 'now');
  };

  return (
    <Card aria-label={`What ${name} knows about you`}>
      <CardLabel><span>What {name} knows about you</span></CardLabel>
      <Note>
        {name} uses this in Extended, along with what it remembers from your conversations. Answer as much or as little as you
        like: any question can be skipped, and changes are kept as you go.
      </Note>
      <Questions aria-busy={!loaded}>
        {QUESTIONS.map(question => (
          <QuestionFields key={question.id} question={question} answers={draft} disabled={!loaded}
            onToggle={optionId => toggle(question.id, optionId)}
            onWrite={words => write(question.id, words)}
            onBlur={flush}
            onClear={answered(draft, question.id) ? () => clear(question.id) : undefined} />
        ))}
      </Questions>
      <Foot>{name}’s own interests, likes and dislikes are {name}’s to form in your conversations.</Foot>
    </Card>
  );
}

function QuestionFields({ question, answers, disabled, onToggle, onWrite, onBlur, onClear }: {
  question: Question;
  answers: AboutYouAnswers;
  disabled: boolean;
  onToggle: (optionId: string) => void;
  onWrite: (words: string) => void;
  onBlur: () => void;
  onClear?: () => void;
}) {
  const chosen = answers.selections[question.id] ?? [];
  const words = answers.freeText[question.id] ?? '';
  const noteId = `about-you-${question.id}-note`;
  return (
    <QuestionBlock aria-describedby={noteId}>
      <QuestionHead>
        <Prompt>{question.number}. {question.prompt}</Prompt>
        {onClear && <QuietLink type="button" onClick={onClear} aria-label={`Clear: ${question.prompt}`}>Clear</QuietLink>}
      </QuestionHead>
      <QuestionNote id={noteId}>{question.note}</QuestionNote>
      {question.kind === 'multipleWithOwnWords' ? (
        <>
          <Chips role="group" aria-label={question.prompt}>
            {question.options.map(option => (
              <Chip key={option.id} type="button" $active={chosen.includes(option.id)} aria-pressed={chosen.includes(option.id)}
                disabled={disabled} onClick={() => onToggle(option.id)}>
                {option.label}
              </Chip>
            ))}
          </Chips>
          <TextInput value={words} disabled={disabled} maxLength={4_000} placeholder={question.placeholder}
            aria-label={`${question.prompt} In your own words`}
            onChange={e => onWrite(e.target.value)} onBlur={onBlur} />
        </>
      ) : (
        <Textarea value={words} disabled={disabled} maxLength={4_000} placeholder={question.placeholder}
          aria-label={question.prompt} style={{ minHeight: 88 }}
          onChange={e => onWrite(e.target.value)} onBlur={onBlur} />
      )}
    </QuestionBlock>
  );
}
