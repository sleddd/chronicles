import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { Routes, Route, useLocation } from 'react-router-dom';
import React from 'react';
import { renderWithRouter } from '../testUtils';

vi.mock('../../contexts/EncryptionContext.js', () => ({
  useEncryption: () => ({ encryptBytes: vi.fn(async () => ({ ciphertext: new ArrayBuffer(16), iv: 'aXZpdml2aXZpdml2' })) }),
}));
vi.mock('../../services/api.js', () => ({
  settings: { upsert: vi.fn(async () => ({})), remove: vi.fn(async () => ({})) },
}));
vi.mock('../../stores/aiChatStore.js', () => ({
  useAiChatStore: (sel: (s: unknown) => unknown) => sel({ status: null, load: async () => {}, withdraw: async () => {} }),
}));

import { AiSettings } from '../../components/organisms/AiSettings.js';
import { setAiConfig, isAiReady, isAiFeatureEnabled, getAiConfigValue, DEFAULT_AI_CONFIG } from '../../services/aiAssistant.js';
import { setEgressAccount, aiChosenHere, recordAiChoice, aiFeatureChosenHere } from '../../services/deviceConsent.js';
import { AI_SHARING_CHECKS } from '../../utils/chatDisclosure.js';
import { settings as settingsApi } from '../../services/api.js';
import { resetAssistantStore } from '../../stores/assistantStore.js';
import { loadAiPrivacy, clearAiPrivacy, DEFAULT_AI_PRIVACY } from '../../services/aiPrivacy.js';

const cfg = { ...DEFAULT_AI_CONFIG, enabled: true, provider: 'openai' as const, model: 'gpt-5-mini', apiKey: 'sk-test' };

beforeEach(() => {
  localStorage.clear();
  setEgressAccount('tag-settings');
});
afterEach(() => { setAiConfig(null, null); setEgressAccount(null); });

describe('In-App AI settings on a browser that never turned AI on', () => {
  it('says AI is on but not used here, and Turn on here records the choice', async () => {
    setAiConfig(cfg, null);
    expect(isAiReady()).toBe(false);
    renderWithRouter(<AiSettings />);
    expect(screen.getByText(/On, but not used from this browser/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Turn on here' }));
    expect(aiChosenHere()).toBe(true);
    await waitFor(() => expect(screen.queryByText(/On, but not used from this browser/)).toBeNull());
    expect(isAiReady()).toBe(true);
  });
});

describe('AI task planning and AI insights switches', () => {
  beforeEach(() => { vi.mocked(settingsApi.upsert).mockClear(); recordAiChoice(true); setAiConfig(cfg, null); });

  it('switching one on opens its notice and saves nothing until both boxes are ticked and Turn on is pressed', async () => {
    renderWithRouter(<AiSettings />);
    fireEvent.click(screen.getByRole('switch', { name: 'AI task planning' }));
    expect(screen.getByText('Read this before you turn it on')).toBeTruthy();
    expect(settingsApi.upsert).not.toHaveBeenCalled();
    expect(isAiFeatureEnabled('aiPlan')).toBe(false);

    const turnOn = screen.getByRole('button', { name: 'Turn on' }) as HTMLButtonElement;
    expect(turnOn.disabled).toBe(true);
    for (const label of AI_SHARING_CHECKS) fireEvent.click(screen.getByLabelText(label));
    fireEvent.click(turnOn);

    await waitFor(() => expect(settingsApi.upsert).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(isAiFeatureEnabled('aiPlan')).toBe(true));
    expect(aiFeatureChosenHere('aiPlan')).toBe(true);
    // The other feature is untouched
    expect(getAiConfigValue()?.insightsEnabled).toBe(false);
    expect(aiFeatureChosenHere('aiInsights')).toBe(false);
  });

  it('AI kitchen has its own switch and notice, warning that allergens can be wrong', async () => {
    renderWithRouter(<AiSettings />);
    fireEvent.click(screen.getByRole('switch', { name: 'AI kitchen' }));
    expect(screen.getByText(/only on a run where you tick “Include my allergies”/)).toBeTruthy();
    expect(screen.getByText(/The AI can get allergens wrong/)).toBeTruthy();
    for (const label of AI_SHARING_CHECKS) fireEvent.click(screen.getByLabelText(label));
    fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
    await waitFor(() => expect(isAiFeatureEnabled('aiKitchen')).toBe(true));
    expect(getAiConfigValue()?.kitchenEnabled).toBe(true);
    expect(aiFeatureChosenHere('aiPlan')).toBe(false);
  });

  it('Not now leaves it off', () => {
    renderWithRouter(<AiSettings />);
    fireEvent.click(screen.getByRole('switch', { name: 'AI insights' }));
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(screen.queryByText('Read this before you turn it on')).toBeNull();
    expect(settingsApi.upsert).not.toHaveBeenCalled();
    expect(isAiFeatureEnabled('aiInsights')).toBe(false);
  });

  it('on in the saved config is not enough in a browser that never agreed', async () => {
    setAiConfig({ ...cfg, planEnabled: true }, null);
    expect(isAiFeatureEnabled('aiPlan')).toBe(false);
    renderWithRouter(<AiSettings />);
    expect(screen.getByText('On, but not used from this browser. Read the notice here to use it, or turn it off everywhere.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Turn on here' }));
    expect(screen.getByText('Read this before you turn it on')).toBeTruthy();
    expect(isAiFeatureEnabled('aiPlan')).toBe(false);
  });

  it('can be turned off from a browser that never agreed, without agreeing first', async () => {
    setAiConfig({ ...cfg, planEnabled: true }, null);
    renderWithRouter(<AiSettings />);
    fireEvent.click(screen.getByRole('button', { name: 'Turn off' }));
    await waitFor(() => expect(settingsApi.upsert).toHaveBeenCalled());
    expect(screen.getByRole('switch', { name: 'AI task planning' })).not.toBeChecked();
    expect(isAiFeatureEnabled('aiPlan')).toBe(false);
  });

  it('switching it off saves at once and ends this browser’s agreement', async () => {
    renderWithRouter(<AiSettings />);
    fireEvent.click(screen.getByRole('switch', { name: 'AI insights' }));
    for (const label of AI_SHARING_CHECKS) fireEvent.click(screen.getByLabelText(label));
    fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
    await waitFor(() => expect(isAiFeatureEnabled('aiInsights')).toBe(true));
    fireEvent.click(screen.getByRole('switch', { name: 'AI insights' }));
    await waitFor(() => expect(getAiConfigValue()?.insightsEnabled).toBe(false));
    expect(aiFeatureChosenHere('aiInsights')).toBe(false);
  });
});

describe('the chat’s options live on the assistant’s page', () => {
  beforeEach(() => { resetAssistantStore(); recordAiChoice(true); setAiConfig({ ...cfg, chatEnabled: true, chatNotes: 'Keep it short.' }, null); });
  afterEach(() => clearAiPrivacy());

  it('In-App AI keeps the AI features, provider and About you, without the chat’s rows or Hide from AI', () => {
    loadAiPrivacy(undefined, DEFAULT_AI_PRIVACY, false);
    renderWithRouter(<AiSettings />);
    expect(screen.getByRole('switch', { name: 'Use AI in Chronicles' })).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'AI insights' })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Provider' })).toBeTruthy();
    expect(screen.getByLabelText('Body weight')).toBeTruthy();
    expect(screen.getByLabelText('Names to keep from AI')).toBeTruthy();
    for (const gone of ['AI chat', 'Extended Sam']) expect(screen.queryByRole('switch', { name: gone })).toBeNull();
    expect(screen.queryByLabelText('Notes for the AI')).toBeNull();
    expect(screen.queryByLabelText('Assistant’s name')).toBeNull();
    expect(screen.queryByText('How the chat looks')).toBeNull();
    expect(screen.queryByText('Chronicles AI app (Mac and iPad)')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Hide from AI/ })).toBeNull();
    expect(screen.getByText('Chat with Sam, its settings, and Hide from AI are on Sam’s page.')).toBeTruthy();
  });

  it('its Open pill goes to the page’s settings', () => {
    function Where() { const l = useLocation(); return <div data-testid="where">{l.pathname}{l.search}</div>; }
    renderWithRouter(<Routes>
      <Route path="/" element={<AiSettings />} />
      <Route path="/assistant" element={<Where />} />
    </Routes>);
    fireEvent.click(screen.getByRole('button', { name: 'Open Sam’s page' }));
    expect(screen.getByTestId('where').textContent).toBe('/assistant?tab=settings');
  });

  it('says so when the Hide from AI choices can’t be read here', () => {
    loadAiPrivacy(undefined, null, true); // a sealed copy that didn't open
    renderWithRouter(<AiSettings />);
    expect(screen.getByText(/Your Hide from AI choices couldn’t be read in this browser/)).toBeTruthy();
  });
});
