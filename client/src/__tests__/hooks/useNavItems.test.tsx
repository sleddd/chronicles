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
import { resetAssistantStore, useAssistantStore } from '@/stores/assistantStore';

let route = '/';
const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter initialEntries={[route]}>{children}</MemoryRouter>;
const navItems = () => renderHook(() => useNavItems(), { wrapper }).result.current;
const assistantItem = () => navItems().find(i => i.key === 'assistant');
const cfg = (change: Partial<AiConfig> = {}): AiConfig => ({ ...DEFAULT_AI_CONFIG, enabled: true, provider: 'openai', model: 'gpt-5-mini', apiKey: 'sk-test', ...change });

beforeEach(() => {
  localStorage.clear();
  setEgressAccount('tag-nav');
  resetAssistantStore();
  auth.assistantAvailable = false;
  route = '/';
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

describe('the assistant’s one item and its drop-down', () => {
  const on = () => { recordAiChoice(true); setAiConfig(cfg(), null); };
  const mode = (value: 'standard' | 'extended') => useAssistantStore.setState({ loaded: true, settings: { name: 'Juniper', mode: value } as never });

  it('is the first item, marked as the assistant’s, and there is no other item for its page', () => {
    on(); mode('standard');
    const items = navItems();
    expect(items[0]).toMatchObject({ key: 'assistant', label: 'Juniper', assistant: true });
    expect(items.filter(i => i.path.startsWith('/assistant'))).toHaveLength(1);
  });

  it('Standard: its page is the settings', () => {
    on(); mode('standard');
    expect(assistantItem()?.views?.map(v => [v.label, v.path])).toEqual([['Settings', '/assistant?tab=settings']]);
  });

  it('Letters is a Journal view (/letters), only in Extended with In-App AI on here', () => {
    const journal = () => navItems().find(i => i.key === 'journal')!;
    on(); mode('standard');
    expect(journal().views?.map(v => v.label)).not.toContain('Letters');
    mode('extended');
    route = '/letters';
    expect(journal().views?.at(-1)).toMatchObject({ label: 'Letters', path: '/letters', active: true, icon: 'mail' });
    expect(journal().active).toBe(true);
  });

  it('Extended: Overview, Memory, Settings — the one showing marked (a page lights the tab it goes back to)', () => {
    on(); mode('extended');
    route = '/assistant?tab=memory';
    const views = assistantItem()?.views ?? [];
    expect(views.map(v => v.label)).toEqual(['Overview', 'Memory', 'Settings']);
    expect(views.filter(v => v.active).map(v => v.label)).toEqual(['Memory']);
    route = '/assistant';
    expect(assistantItem()?.views?.find(v => v.active)?.label).toBe('Overview');
    route = '/assistant?tab=conversations';
    expect(assistantItem()?.views?.find(v => v.active)?.label).toBe('Memory');
  });
});
