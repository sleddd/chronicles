import type { ReactNode } from 'react';
import styled from 'styled-components';
import { HeaderOrb, useAssistantMain, useOrbButton } from './AssistantHeader.js';
import { useMediaQuery } from '../../hooks/useMediaQuery.js';

/*
 * The dashboard's greeting while the assistant's chat is on (2026-12-26, the user's mockup): its
 * orb beside the greeting. A tap on the orb opens and closes the chat. (A line saying what today
 * holds and a message bar under it were tried and removed at the user's request.)
 */

const Top = styled.div`
  display: flex;
  align-items: center;
  gap: 18px;
  min-width: 0;
  /* Phones: a smaller orb and greeting, so the two sit side by side with the greeting on two lines at most */
  @media (max-width: 640px) {
    gap: 12px;
    & h1 { font-size: 30px; line-height: 1.2; text-wrap: pretty; }
    & p { font-size: 14px; }
  }
  @media (max-width: 400px) { & h1 { font-size: 27px; } }
`;

const OrbBtn = styled.button`
  flex: none;
  display: grid;
  place-items: center;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: none;
  cursor: pointer;
  touch-action: none;
  -webkit-tap-highlight-color: transparent;
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 4px; }
`;

/** `children`: the date and the greeting, as the dashboard draws them */
export function SamGreeting({ children }: { children: ReactNode }) {
  const sam = useAssistantMain();
  const orb = useOrbButton(sam.activate);
  const phone = useMediaQuery('(max-width: 640px)');
  return (
    <Top data-assistant-item="">
      <OrbBtn type="button" aria-label={sam.label} title={sam.label} aria-expanded={sam.open} {...orb}>
        <HeaderOrb size={phone ? 46 : 64} />
      </OrbBtn>
      <div style={{ minWidth: 0 }}>{children}</div>
    </Top>
  );
}
