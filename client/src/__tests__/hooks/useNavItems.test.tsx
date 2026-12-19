import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';

// The account: whether the Chronicles AI app is offered to it
const auth = vi.hoisted(() => ({ assistantAvailable: false }));
vi.mock('@/contexts/AuthContext', () => ({ useOptionalAuth: () => ({ user: { assistantAvailable: auth.assistantAvailable } }) }));

import { useNavItems } from '@/hooks/useNavItems';
import { setAiConfig, DEFAULT_AI_CONFIG, type AiConfig } from '@/services/aiAssistant';
import { setEgressAccount, recordAiChoice } from '@/services/deviceConsent';
import { loadAiPrivacy, clearAiPrivacy, DEFAULT_AI_PRIVACY } from '@/services/aiPrivacy';
import { resetAssistantStore } from '@/stores/assistantStore';

const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter>{children}</MemoryRouter>;
const assistantItem = () => renderHook(() => useNavItems(), { wrapper }).result.current.find(i => i.key === 'assistant');
const cfg = (change: Partial<AiConfig> = {}): AiConfig => ({ ...DEFAULT_AI_CONFIG, enabled: true, provider: 'openai', model: 'gpt-5-mini', apiKey: 'sk-test', ...change });

beforeEach(() => {
  localStorage.clear();
  setEgressAccount('tag-nav');
  resetAssistantStore();
  auth.assistantAvailable = false;
  loadAiPrivacy(undefined, DEFAULT_AI_PRIVACY, false);
});
afterEach(() => { setAiConfig(null, null); setEgressAccount(null); clearAiPrivacy(); });

describe('the assistant’s nav item', () => {
  it('is there whenever In-App AI is on in this browser, with the chat off too (its switch is on that page)', () => {
    recordAiChoice(true);
    setAiConfig(cfg({ chatEnabled: false }), null);
    expect(assistantItem()).toMatchObject({ label: 'Sam', path: '/assistant' });
    setAiConfig(cfg({ chatEnabled: true }), null);
    expect(assistantItem()).toBeTruthy();
  });

  it('isn’t there with In-App AI off, or on but not in this browser', () => {
    setAiConfig(cfg({ enabled: false }), null);
    expect(assistantItem()).toBeUndefined();
    setAiConfig(cfg(), null); // never chosen here
    expect(assistantItem()).toBeUndefined();
  });

  it('is there while the Chronicles AI app may sign in, since Hide from AI governs it', () => {
    auth.assistantAvailable = true;
    loadAiPrivacy(undefined, { ...DEFAULT_AI_PRIVACY, appEnabled: true }, false);
    expect(assistantItem()).toBeTruthy();
  });
});
