import { create } from 'zustand';
import { DEFAULT_ASSISTANT_SETTINGS, type AssistantSettings } from '@chronicles/shared';
import type { OrbExpression, OrbMode } from '../components/atoms/ChatOrb.js';

/*
 * The assistant (Sam) as the whole app sees it, outside React's tree:
 *  - its settings (name, look, voice, mode) as last opened from the sealed `aiAssistant` setting
 *    (useAssistantSettings keeps this copy; the browser host reads it — services/samHost.ts);
 *  - whether its chat is open, so the orb in the header (rail, phone bar) and the chat agree;
 *  - the orb's state (thinking, a face from the last reply, a giggle), drawn by the header orb;
 *  - the last daily summary run of this session (Extended), shown quietly in the assistant's view;
 *  - the minor lock: the writer seemed to be under 18 (in the chat or a letter request), so the chat
 *    and letters stay paused until the owner signs in again (it goes with the session);
 *  - the AI data deleted (all of it, or one conversation), so the open chat lets go of what is gone;
 *  - a reply the chat's urgent pause holds back that is stored (Extended), so turning Extended off
 *    withdraws it first, while Sam still can (AssistantModeSwitch).
 * Memory only: dropped with the session (resetAssistantStore).
 */

export interface DailySummaryRun {
  ok: boolean;
  problem?: string;
  at: string;
}

interface AssistantState {
  settings: AssistantSettings;
  /** The sealed setting was read (until then: Standard, named Sam, and nothing may be saved). */
  loaded: boolean;
  chatOpen: boolean;
  orbMode: OrbMode;
  /** The chat's microphone is listening (inside Smith): the orb shows its rings. */
  micListening: boolean;
  /** Listening is switched on (the microphone is open, or will be again after the reply). */
  micOn: boolean;
  /** The chat can listen (Audio first inside Smith): tapping the orb with the chat open speaks, not closes. */
  micOffered: boolean;
  /** Counts taps on the orb that ask the chat's microphone to start or stop. */
  micToggleAsked: number;
  orbFace: { kind: OrbExpression; at: number } | null;
  giggledAt: number;
  dailySummary: DailySummaryRun | null;
  minorLocked: boolean;
  /** The last deletion of AI data in this session: one conversation (its id), or everything (null) */
  aiDataDeleted: { conversationId: string | null; at: number } | null;
  /** The stored conversation whose last reply the urgent pause holds back (it must be withdrawn unless Keep talking replaces it), or null */
  heldReplyIn: string | null;
  setSettings: (settings: AssistantSettings, loaded: boolean) => void;
  setChatOpen: (open: boolean) => void;
  toggleChat: () => void;
  setOrbMode: (mode: OrbMode) => void;
  setMicListening: (listening: boolean) => void;
  setMicOn: (on: boolean) => void;
  setMicOffered: (offered: boolean) => void;
  askMicToggle: () => void;
  setOrbFace: (face: { kind: OrbExpression; at: number } | null) => void;
  setGiggledAt: (at: number) => void;
  setDailySummary: (run: DailySummaryRun | null) => void;
  lockForMinor: () => void;
  noteAiDataDeleted: (conversationId?: string) => void;
  setHeldReplyIn: (conversationId: string | null) => void;
  /** The held reply's conversation, taken (so only one caller withdraws it) */
  takeHeldReply: () => string | null;
}

const initial = {
  settings: { ...DEFAULT_ASSISTANT_SETTINGS },
  loaded: false,
  chatOpen: false,
  orbMode: 'idle' as OrbMode,
  micListening: false,
  micOn: false,
  micOffered: false,
  micToggleAsked: 0,
  orbFace: null,
  giggledAt: -Infinity,
  dailySummary: null,
  minorLocked: false,
  aiDataDeleted: null,
  heldReplyIn: null,
};

export const useAssistantStore = create<AssistantState>((set, get) => ({
  ...initial,
  setSettings: (settings, loaded) => set({ settings, loaded }),
  setChatOpen: chatOpen => set({ chatOpen }),
  toggleChat: () => set(s => ({ chatOpen: !s.chatOpen })),
  setOrbMode: orbMode => set({ orbMode }),
  setMicListening: micListening => set({ micListening }),
  setMicOn: micOn => set({ micOn }),
  setMicOffered: micOffered => set({ micOffered }),
  askMicToggle: () => set(s => ({ micToggleAsked: s.micToggleAsked + 1 })),
  setOrbFace: orbFace => set({ orbFace }),
  setGiggledAt: giggledAt => set({ giggledAt }),
  setDailySummary: dailySummary => set({ dailySummary }),
  lockForMinor: () => set({ minorLocked: true }),
  noteAiDataDeleted: conversationId => set({ aiDataDeleted: { conversationId: conversationId ?? null, at: Date.now() } }),
  setHeldReplyIn: heldReplyIn => set({ heldReplyIn }),
  takeHeldReply: () => {
    const held = get().heldReplyIn;
    if (held) set({ heldReplyIn: null });
    return held;
  },
}));

/** Sign-out / lock: nothing about the assistant stays in memory. */
export function resetAssistantStore(): void {
  useAssistantStore.setState({ ...initial, settings: { ...DEFAULT_ASSISTANT_SETTINGS } });
}

/** The assistant's name as it should be shown (default "Sam"). */
export const useAssistantName = (): string => useAssistantStore(s => s.settings.name);
