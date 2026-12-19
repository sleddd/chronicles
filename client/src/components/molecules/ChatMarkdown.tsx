import { Fragment, type ReactNode } from 'react';
import { parseChatMarkdown, type Inline } from '../../utils/chatMarkdown.js';

/*
 * Model output as the app shows it — the chat's replies, a stored conversation's turns, the
 * assistant's letters and summary: paragraphs, headings, lists, bold, italic and code, built as
 * React elements from `parseChatMarkdown`. Never raw HTML, never a link or an image (there is no
 * such node), so a reply can't load anything from anywhere or run anything.
 */

function inline(nodes: Inline[]): ReactNode[] {
  return nodes.map((n, i) => {
    if (n.kind === 'text') return <Fragment key={i}>{n.text}</Fragment>;
    if (n.kind === 'bold') return <strong key={i}>{inline(n.children)}</strong>;
    if (n.kind === 'italic') return <em key={i}>{inline(n.children)}</em>;
    return <code key={i}>{n.text}</code>;
  });
}

export function ChatMarkdown({ text }: { text: string }) {
  return (
    <>
      {parseChatMarkdown(text).map((b, i) => {
        if (b.kind === 'heading') return <h4 key={i}>{inline(b.children)}</h4>;
        if (b.kind === 'ul') return <ul key={i}>{b.items.map((it, j) => <li key={j}>{inline(it)}</li>)}</ul>;
        if (b.kind === 'ol') return <ol key={i} start={b.start}>{b.items.map((it, j) => <li key={j}>{inline(it)}</li>)}</ol>;
        return <p key={i}>{b.lines.map((line, j) => <Fragment key={j}>{j > 0 && <br />}{inline(line)}</Fragment>)}</p>;
      })}
    </>
  );
}
