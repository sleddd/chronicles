import { useRef, type PointerEvent } from 'react';
import styled from 'styled-components';
import { ChatOrb } from '../atoms/ChatOrb.js';
import { useAiChatSwitch } from '../../hooks/useAiReady.js';
import { useAssistantStore } from '../../stores/assistantStore.js';
import { orbLook } from '../../utils/orbAvatars.js';

/*
 * The assistant at the top of the app, as in the iOS app: its orb and its name (the one the person
 * gave it, "Sam" by default). It opens and closes the chat. Shown only while the chat is switched
 * on (Settings → In-App AI → AI chat).
 *  - `rail` (desktop): the first row of the nav rail, right under the logo — desktop has no top bar
 *    of its own (Header.tsx draws nothing, and the top-right corner holds the reminders bell over
 *    every page's own title row), so the rail's head is the app's top on wide screens. Collapsed,
 *    just the orb, its name the tooltip and screen-reader name.
 *  - `bar` (phones and tablets): in the mobile top bar, before the page's action and the bell.
 * The orb is the chat's: it thinks while a reply is on its way, makes the face a reply's cue asks
 * for, and giggles when it's rubbed (a rub that lifts off is not a click).
 */

const RAIL = 92;

const RailRow = styled.button<{ $open: boolean }>`
  position: relative;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  width: 100%;
  height: 60px;
  padding: 0;
  border: none;
  background: transparent;
  /* The same line as under the logo: a dark line over a faint light one (light: 6% of the ink) */
  border-bottom: 1px solid rgba(0, 0, 0, 0.3);
  box-shadow: 0 1px 0 rgba(255, 255, 255, 0.035);
  html[data-theme='light'] & { border-bottom-color: color-mix(in srgb, var(--text-primary) 6%, transparent); box-shadow: 0 1px 0 rgba(255, 255, 255, 0.45); }
  color: ${({ $open }) => ($open ? 'var(--text-primary)' : 'var(--nav-idle, var(--text-secondary))')};
  font-family: var(--font-sans);
  font-size: 15px;
  font-weight: 400;
  text-align: left;
  cursor: pointer;
  touch-action: none;
  -webkit-tap-highlight-color: transparent;
  &:hover { color: var(--text-primary); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
`;

const OrbCell = styled.span`
  flex: 0 0 ${RAIL}px;
  display: flex;
  align-items: center;
  justify-content: center;
`;

const Name = styled.span`
  min-width: 0;
  padding-right: 16px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
`;

const SrOnly = styled.span`
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
`;

/* Phones / tablets: the orb and the name in the top bar, plain like the bell beside it */
const BarButton = styled.button`
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 40px;
  max-width: 40vw;
  padding: 0 6px 0 2px;
  border: none;
  border-radius: 20px;
  background: transparent;
  color: var(--text-primary);
  font-family: var(--font-sans);
  font-size: 16px;
  font-weight: 300;
  cursor: pointer;
  touch-action: none;
  -webkit-tap-highlight-color: transparent;
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  & > span:last-child { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  /* The smallest phones: just the orb (its name stays for screen readers) */
  @media (max-width: 400px) {
    & > span:last-child { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0, 0, 0, 0); }
  }
`;

/** The rub-to-giggle and the click that isn't a rub, shared by both variants */
function useOrbButton() {
  const toggleChat = useAssistantStore(s => s.toggleChat);
  const giggledAt = useAssistantStore(s => s.giggledAt);
  const setGiggledAt = useAssistantStore(s => s.setGiggledAt);
  const rubRef = useRef<{ x: number; y: number; travel: number } | null>(null);
  const rubbedAtRef = useRef(-Infinity);
  return {
    onClick: () => { if (performance.now() - rubbedAtRef.current > 350) toggleChat(); },
    onPointerDown: (e: PointerEvent<HTMLButtonElement>) => {
      rubRef.current = { x: e.clientX, y: e.clientY, travel: 0 };
      e.currentTarget.setPointerCapture?.(e.pointerId);
    },
    onPointerMove: (e: PointerEvent<HTMLButtonElement>) => {
      const rub = rubRef.current;
      if (!rub) return;
      rub.travel += Math.hypot(e.clientX - rub.x, e.clientY - rub.y);
      rub.x = e.clientX; rub.y = e.clientY;
      const now = performance.now();
      if (rub.travel > 10) rubbedAtRef.current = now;
      if (rub.travel > 18 && now - giggledAt > 1050) { setGiggledAt(now); rub.travel = 0; }
    },
    onPointerUp: () => { rubRef.current = null; },
    onPointerCancel: () => { rubRef.current = null; },
  };
}

function HeaderOrb({ size }: { size: number }) {
  const mode = useAssistantStore(s => s.orbMode);
  const face = useAssistantStore(s => s.orbFace);
  const giggledAt = useAssistantStore(s => s.giggledAt);
  const open = useAssistantStore(s => s.chatOpen);
  const look = useAssistantStore(s => orbLook(s.settings.look).id);
  return <ChatOrb mode={mode === 'idle' && open ? 'listening' : mode} size={size} expression={face} giggledAt={giggledAt} avatar={look} />;
}

export function AssistantHeader({ variant, expanded = true }: { variant: 'rail' | 'bar'; expanded?: boolean }) {
  const chatOn = useAiChatSwitch();
  const name = useAssistantStore(s => s.settings.name);
  const open = useAssistantStore(s => s.chatOpen);
  const orbButton = useOrbButton();
  if (!chatOn) return null;
  const label = open ? `Close the chat with ${name}` : `Chat with ${name}`;
  if (variant === 'bar') {
    return (
      <BarButton type="button" aria-label={label} aria-expanded={open} data-assistant-header="" {...orbButton}>
        <HeaderOrb size={28} />
        <span aria-hidden="true">{name}</span>
      </BarButton>
    );
  }
  return (
    <RailRow type="button" $open={open} aria-label={label} aria-expanded={open} title={expanded ? undefined : name}
      data-assistant-header="" {...orbButton}>
      <OrbCell><HeaderOrb size={expanded ? 30 : 34} /></OrbCell>
      {expanded ? <Name aria-hidden="true">{name}</Name> : <SrOnly>{name}</SrOnly>}
    </RailRow>
  );
}
