import { useState } from 'react';
import styled from 'styled-components';
import type { AiMemoryChange, TurnStep } from '@chronicles/sam';
import { Icon } from '../atoms/core/Icon.jsx';

/*
 * The developer panel under a reply (development builds only — never in production, and no switch
 * to turn it on there): each step of the turn with its time and outcome, the tools Sam called, the
 * memory changes the turn made, the model, and exactly what was sent (the shield applied). For
 * refining the harness in the app (docs/SAM_HARNESS_PLAN.md, "Testing and refining"). Folded until
 * opened. Nothing here is logged or sent anywhere.
 */

export interface TurnDev {
  steps: { step: TurnStep; ok: boolean; ms: number; detail?: string }[];
  tools: { name: string; status: 'started' | 'done' | 'failed'; detail?: string; at: number }[];
  memoryChanges: AiMemoryChange[];
  model?: string;
  sent?: string;
  error?: string;
  /** When the turn began (performance.now), for the tools' offsets */
  startedAt: number;
}

/** Shown only in development builds */
export const DEV_PANEL = import.meta.env.DEV;

const Wrap = styled.div`
  margin-top: 10px;
  border-top: 1px dashed var(--border-subtle);
  padding-top: 6px;
  font-family: var(--mono, monospace);
  font-size: 11px;
  line-height: 1.5;
  color: var(--text-muted);
`;

const Toggle = styled.button`
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 0;
  border: none;
  background: none;
  font: inherit;
  color: var(--text-muted);
  cursor: pointer;
  &:hover { color: var(--text-primary); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  & > svg { transition: transform 150ms ease; }
  &[aria-expanded='true'] > svg { transform: rotate(180deg); }
  @media (prefers-reduced-motion: reduce) { & > svg { transition: none; } }
`;

const Section = styled.div`
  margin-top: 6px;
  h5 { margin: 0 0 2px; font-size: 11px; font-weight: 700; color: var(--text-secondary); }
  ul { margin: 0; padding-left: 14px; }
  li[data-failed] { color: var(--color-danger); }
`;

const Sent = styled.pre`
  margin: 0;
  max-height: 260px;
  overflow: auto;
  padding: 8px;
  border-radius: 6px;
  background: var(--bg-sunken);
  color: var(--text-secondary);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
`;

export function TurnDevPanel({ dev }: { dev: TurnDev }) {
  const [open, setOpen] = useState(false);
  const total = dev.steps.reduce((sum, s) => sum + s.ms, 0);
  const failed = dev.steps.filter(s => !s.ok).length + dev.tools.filter(t => t.status === 'failed').length;
  return (
    <Wrap>
      <Toggle type="button" aria-expanded={open} onClick={() => setOpen(o => !o)}>
        Developer · {dev.steps.length} steps · {Math.round(total)} ms{failed ? ` · ${failed} failed` : ''}
        <Icon name="chevron-down" size={12} strokeWidth={2} aria-hidden="true" />
      </Toggle>
      {open && (
        <>
          <Section>
            <h5>Steps</h5>
            <ul>
              {dev.steps.map((s, i) => (
                <li key={i} data-failed={s.ok ? undefined : ''}>{s.step} · {Math.round(s.ms)} ms · {s.ok ? 'ok' : 'failed'}{s.detail ? ` · ${s.detail}` : ''}</li>
              ))}
              {dev.steps.length === 0 && <li>none reported</li>}
            </ul>
          </Section>
          <Section>
            <h5>Tools</h5>
            <ul>
              {dev.tools.map((t, i) => (
                <li key={i} data-failed={t.status === 'failed' ? '' : undefined}>
                  +{Math.round(t.at - dev.startedAt)} ms · {t.name} · {t.status}{t.detail ? ` · ${t.detail}` : ''}
                </li>
              ))}
              {dev.tools.length === 0 && <li>none</li>}
            </ul>
          </Section>
          <Section>
            <h5>Memory changes</h5>
            <ul>
              {dev.memoryChanges.map((c, i) => (
                <li key={i}>{c.op} · {c.memoryId.slice(0, 8)} · {c.after?.text ?? c.before?.text ?? ''}</li>
              ))}
              {dev.memoryChanges.length === 0 && <li>none</li>}
            </ul>
          </Section>
          {dev.model && <Section><h5>Model</h5>{dev.model}</Section>}
          {dev.error && <Section><h5>Error</h5>{dev.error}</Section>}
          <Section>
            <h5>Sent</h5>
            {dev.sent ? <Sent data-testid="dev-sent">{dev.sent}</Sent> : 'not reported'}
          </Section>
        </>
      )}
    </Wrap>
  );
}
