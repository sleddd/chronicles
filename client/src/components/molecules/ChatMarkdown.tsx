import { Fragment, type ReactNode } from 'react';
import styled from 'styled-components';
import { parseChatMarkdown, type Inline } from '../../utils/chatMarkdown.js';

/*
 * Model output as the app shows it — the chat's replies, a stored conversation's turns, the
 * assistant's letters and summary: paragraphs, headings, lists, bold, italic and code, built as
 * React elements from `parseChatMarkdown`. Never raw HTML, never a link or an image (there is no
 * such node), so a reply can't load anything from anywhere or run anything.
 * The Standard chat passes `onSave`: a `/save …` code span then becomes a one-tap button that puts
 * the command in the message box (it is never sent by itself), as the chat always did.
 */

const Suggestion = styled.button`
  display: inline;
  font-family: var(--mono, monospace);
  font-size: 12px;
  color: var(--color-accent);
  background: var(--color-accent-subtle);
  border: none;
  border-radius: 8px;
  padding: 2px 8px;
  cursor: pointer;
  text-align: left;
  &:hover { text-decoration: underline; }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

function inline(nodes: Inline[], onSave?: (command: string) => void): ReactNode[] {
  return nodes.map((n, i) => {
    if (n.kind === 'text') return <Fragment key={i}>{n.text}</Fragment>;
    if (n.kind === 'bold') return <strong key={i}>{inline(n.children, onSave)}</strong>;
    if (n.kind === 'italic') return <em key={i}>{inline(n.children, onSave)}</em>;
    if (onSave && /^\/save\s/.test(n.text)) {
      return (
        <Suggestion key={i} type="button" onClick={() => onSave(n.text)} title="Put this in the message box to save it">
          {n.text}
        </Suggestion>
      );
    }
    return <code key={i}>{n.text}</code>;
  });
}

export function ChatMarkdown({ text, onSave }: { text: string; onSave?: (command: string) => void }) {
  return (
    <>
      {parseChatMarkdown(text).map((b, i) => {
        if (b.kind === 'heading') return <h4 key={i}>{inline(b.children, onSave)}</h4>;
        if (b.kind === 'ul') return <ul key={i}>{b.items.map((it, j) => <li key={j}>{inline(it, onSave)}</li>)}</ul>;
        if (b.kind === 'ol') return <ol key={i} start={b.start}>{b.items.map((it, j) => <li key={j}>{inline(it, onSave)}</li>)}</ol>;
        return <p key={i}>{b.lines.map((line, j) => <Fragment key={j}>{j > 0 && <br />}{inline(line, onSave)}</Fragment>)}</p>;
      })}
    </>
  );
}
