import { useRef, type PointerEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import styled, { keyframes } from 'styled-components';
import { ChatOrb } from '../atoms/ChatOrb.js';
import { useAiChatSwitch } from '../../hooks/useAiReady.js';
import { useAssistantStore } from '../../stores/assistantStore.js';
import { orbLook } from '../../utils/orbAvatars.js';
import { nativeHas } from '../../services/nativeBridge.js';

/*
 * The assistant's orb and name (the one the person gave it, "Sam" by default), as in the iOS app.
 *  - `AssistantHeader` (phones and tablets): in the mobile top bar, its last item on the right
 *    (after the page's action and the bell); it opens and closes the chat, and shows only while the
 *    chat is switched on (the assistant's page → AI chat). On the narrowest phones, just the orb.
 *  - `useAssistantMain`, `useOrbButton`, `HeaderOrb`: the orb of the assistant's one nav item (the
 *    rail's and the phone menu's — Sidebar, MobileChrome; its name there opens its page): with the
 *    chat on it opens and closes the chat; with the chat off it goes to the Settings tab, where its switch is.
 * The orb is the chat's: it thinks while a reply is on its way, makes the face a reply's cue asks
 * for, and giggles when it's rubbed (a rub that lifts off is not a click).
 */

/* Phones / tablets: the orb and the name in the top bar, plain like the bell beside it */
const BarButton = styled.button`
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 40px;
  padding: 0 2px;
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
`;

/** The rub-to-giggle and the click that isn't a rub (the top bar's orb and the nav item's orb) */
export function useOrbButton(activate: () => void) {
  const giggledAt = useAssistantStore(s => s.giggledAt);
  const setGiggledAt = useAssistantStore(s => s.setGiggledAt);
  const rubRef = useRef<{ x: number; y: number; travel: number } | null>(null);
  const rubbedAtRef = useRef(-Infinity);
  return {
    onClick: () => { if (performance.now() - rubbedAtRef.current > 350) activate(); },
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

const ringSpread = keyframes`
  from { transform: scale(0.85); opacity: 0.7; }
  to { transform: scale(1.75); opacity: 0; }
`;

const Listening = styled.span`
  position: relative;
  display: inline-flex;
`;

/* One ring: a circle in the accent that grows out of the orb and fades; the second starts half a beat later */
const ListeningRing = styled.span<{ $late?: boolean }>`
  position: absolute;
  inset: 0;
  border: 1.5px solid var(--color-accent);
  border-radius: 50%;
  pointer-events: none;
  animation: ${ringSpread} 1.8s ease-out infinite;
  animation-delay: ${({ $late }) => ($late ? '0.9s' : '0s')};
  opacity: 0;
  /* Reduced motion: one still ring just outside the orb */
  @media (prefers-reduced-motion: reduce) {
    animation: none;
    opacity: ${({ $late }) => ($late ? 0 : 0.7)};
    transform: scale(1.25);
  }
`;

const HeaderPair = styled.span`
  display: inline-flex;
  align-items: center;
  max-width: 40vw;
`;

/* The assistant's name in the top bar: its settings. Hidden on the narrowest phones, as the name always was */
const NameButton = styled.button`
  min-width: 0;
  height: 40px;
  padding: 0 6px 0 4px;
  border: none;
  border-radius: 20px;
  background: transparent;
  color: var(--text-primary);
  font-family: var(--font-sans);
  font-size: 16px;
  font-weight: 300;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
  @media (max-width: 400px) { display: none; }
`;

export function HeaderOrb({ size }: { size: number }) {
  const mode = useAssistantStore(s => s.orbMode);
  const face = useAssistantStore(s => s.orbFace);
  const giggledAt = useAssistantStore(s => s.giggledAt);
  const open = useAssistantStore(s => s.chatOpen);
  const look = useAssistantStore(s => orbLook(s.settings.look).id);
  const micListening = useAssistantStore(s => s.micListening);
  const orb = <ChatOrb mode={micListening || (mode === 'idle' && open) ? 'listening' : mode} size={size} expression={face} giggledAt={giggledAt} avatar={look} />;
  // The microphone is listening: rings spread out from the orb, and go when listening ends
  if (!micListening) return orb;
  return (
    <Listening data-listening="">
      <ListeningRing aria-hidden="true" />
      <ListeningRing aria-hidden="true" $late />
      {orb}
    </Listening>
  );
}

/** The path of the assistant's full settings (All settings: the page itself in Standard), where the chat's switch is */
export const ASSISTANT_SETTINGS_PATH = '/assistant?tab=all';

/**
 * What the assistant's orb does: with the chat on, opens and closes it; with the chat
 * off, goes to the assistant's Settings tab (where it's switched on). `after` runs first (the
 * phone menu closes itself).
 */
export function useAssistantMain(after?: () => void) {
  const chatOn = useAiChatSwitch();
  const name = useAssistantStore(s => s.settings.name);
  const open = useAssistantStore(s => s.chatOpen);
  const toggleChat = useAssistantStore(s => s.toggleChat);
  const navigate = useNavigate();
  // Audio first inside Smith: with the chat open, the orb is the listening switch (tap for on, tap for off);
  // the chat closes with its own close button
  const micOffered = useAssistantStore(s => s.micOffered);
  const micOn = useAssistantStore(s => s.micOn);
  const askMicToggle = useAssistantStore(s => s.askMicToggle);
  const speaks = chatOn && open && micOffered;
  const label = !chatOn ? `${name}’s settings`
    : speaks ? (micOn ? 'Turn listening off' : `Speak to ${name}`)
    : open ? `Close the chat with ${name}` : `Chat with ${name}`;
  const activate = () => {
    after?.();
    if (speaks) askMicToggle();
    else if (chatOn) toggleChat();
    else navigate(ASSISTANT_SETTINGS_PATH);
  };
  return { chatOn, name, open, label, activate };
}

/** Phones and tablets: the orb and the name in the top bar, while the chat is on */
export function AssistantHeader() {
  const { chatOn, name, open, label, activate } = useAssistantMain();
  const orbButton = useOrbButton(activate);
  const navigate = useNavigate();
  // Inside Smith on iPhone and iPad the assistant is on the tab bar at the bottom, not up here
  if (!chatOn || nativeHas('tabs')) return null;
  // Two buttons: the orb is the chat (and its listening); the name goes to the assistant's settings
  return (
    <HeaderPair data-assistant-header="">
      <BarButton type="button" aria-label={label} aria-expanded={open} {...orbButton}>
        <HeaderOrb size={28} />
      </BarButton>
      <NameButton type="button" aria-label={`${name}’s settings`} onClick={() => navigate(ASSISTANT_SETTINGS_PATH)}>
        {name}
      </NameButton>
    </HeaderPair>
  );
}
