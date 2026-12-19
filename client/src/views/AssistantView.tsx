import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import styled from 'styled-components';
import { ContentTemplate } from '../components/templates/ContentTemplate.js';
import { PillButton } from '../components/atoms/PillButton.js';
import { SectionTabBar, SectionTab } from '../styles/sectionTabs.js';
import { SummaryTab } from '../components/organisms/assistant/SummaryTab.js';
import { MemoriesTab } from '../components/organisms/assistant/MemoriesTab.js';
import { ConversationsTab } from '../components/organisms/assistant/ConversationsTab.js';
import { LettersTab } from '../components/organisms/assistant/LettersTab.js';
import { AssistantSettingsArea } from '../components/organisms/assistant/SettingsTab.js';
import { Note } from '../components/organisms/assistant/parts.js';
import { useAssistantStore } from '../stores/assistantStore.js';
import { useAiChatEnabled } from '../hooks/useAiReady.js';

/*
 * The assistant's page, titled with its name ("Sam" unless the person renamed it). In the nav
 * whenever In-App AI is on in this browser, chat or not, since the chat's own switch is here.
 *  - Extended: everything in its AI store, every part editable except the turns themselves —
 *    Summary, Memories, Conversations, Letters — and a Settings tab (below).
 *  - Standard (the default): none of that exists, so the settings are the page.
 * The settings (organisms/assistant/SettingsTab.tsx): the chat's switch, name, look and "Notes for
 * the AI"; Standard or Extended, with what Extended adds; the Chronicles AI app, which comes with
 * Extended; Hide from AI; usage. A tab rather than a block under the tabs, so a long list of
 * memories never pushes them out of reach. The tab showing is the address's `?tab=` (the nav's
 * drop-down under the assistant links to each, and Settings → In-App AI's link to `?tab=settings`).
 * Plan: docs/SAM_HARNESS_PLAN.md.
 */

const Page = styled.div`
  flex: 1;
  display: flex;
  flex-direction: column;
`;

/* The width and side padding of the app's other pages (Health, Kitchen, Shopping lists…) */
const Inner = styled.div`
  width: 100%;
  max-width: 1150px;
  margin: 0 auto;
  padding: 0 24px 64px;
  @media (max-width: 768px) { padding: 0 16px 48px; }
`;

const Head = styled.div`
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  padding: 53px 0 20px;
`;

/* The page's name — hidden on phones and tablets, where the top bar shows it (GlobalStyle) */
const Title = styled.h1.attrs({ className: 'view-title' })`
  font-family: var(--font-display);
  font-size: 44px;
  font-weight: 200;
  line-height: 1;
  color: var(--text-primary);
  padding-bottom: 0.2em;
  margin: 0 0 -0.2em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  @media (max-width: 480px) { font-size: 34px; }
`;

const Tabs = styled.div`
  margin-bottom: 24px;
`;

type Tab = 'summary' | 'memories' | 'conversations' | 'letters' | 'settings';
const TABS: { key: Tab; label: string }[] = [
  { key: 'summary', label: 'Summary' },
  { key: 'memories', label: 'Memories' },
  { key: 'conversations', label: 'Conversations' },
  { key: 'letters', label: 'Letters' },
  { key: 'settings', label: 'Settings' },
];
const isTab = (value: string | null): value is Tab => TABS.some(t => t.key === value);

export function AssistantView() {
  const name = useAssistantStore(s => s.settings.name);
  const mode = useAssistantStore(s => s.settings.mode);
  const loaded = useAssistantStore(s => s.loaded);
  const setChatOpen = useAssistantStore(s => s.setChatOpen);
  const chatOn = useAiChatEnabled();
  const [params, setParams] = useSearchParams();
  const asked = params.get('tab');
  const [tab, setTab] = useState<Tab>(isTab(asked) ? asked : 'summary');
  // The address leads (a link from the nav's drop-down to another tab while the page is open); in
  // Extended the tab showing is written back to it (below), so the nav marks the one showing
  const [lastAsked, setLastAsked] = useState(asked);
  if (asked !== lastAsked) {
    setLastAsked(asked);
    if (isTab(asked)) setTab(asked);
  }
  const extended = loaded && mode === 'extended';
  // Extended switched on here (from Standard, not the first load): stay on the settings, where the
  // switch is — set while rendering, so the settings never leave the page for a moment
  const shown = loaded ? mode : null;
  const [lastShown, setLastShown] = useState(shown);
  if (shown !== lastShown) {
    setLastShown(shown);
    if (lastShown === 'standard' && shown === 'extended') setTab('settings');
  }
  useEffect(() => {
    if (extended && params.get('tab') !== tab) {
      setParams(prev => { const out = new URLSearchParams(prev); out.set('tab', tab); return out; }, { replace: true });
    }
  }, [extended, tab, params, setParams]);

  // The browser tab names the page by the assistant's name too
  useEffect(() => { document.title = `${name} · Chronicles`; }, [name]);

  return (
    <ContentTemplate surface="canvas">
      <Page>
        <Inner>
          <Head>
            <Title>{name}</Title>
            {chatOn && <PillButton type="button" $variant="neutral" onClick={() => setChatOpen(true)}>Chat</PillButton>}
          </Head>

          {!loaded && <Note role="status">Loading…</Note>}
          {/* The same tab bar in both modes: Standard has just its one tab, Settings, with the content under it */}
          {loaded && (
            <Tabs>
              <SectionTabBar aria-label={`${name}’s sections`} role="tablist">
                {(extended ? TABS : TABS.filter(t => t.key === 'settings')).map(t => (
                  <SectionTab key={t.key} type="button" role="tab" $active={extended ? tab === t.key : true} aria-selected={extended ? tab === t.key : true}
                    onClick={() => setTab(t.key)}>{t.label}</SectionTab>
                ))}
              </SectionTabBar>
            </Tabs>
          )}
          {extended && tab !== 'settings' && (
            <div role="tabpanel" aria-label={TABS.find(t => t.key === tab)?.label}>
              {tab === 'summary' && <SummaryTab />}
              {tab === 'memories' && <MemoriesTab />}
              {tab === 'conversations' && <ConversationsTab />}
              {tab === 'letters' && <LettersTab />}
            </div>
          )}
          {/* The settings keep one place in the tree, Standard or Extended's Settings tab, so the
              switch flipping the mode never remounts them part way through (or loses what it says) */}
          {loaded && (!extended || tab === 'settings') && (
            <div role="tabpanel" aria-label="Settings">
              <AssistantSettingsArea extended={extended} />
            </div>
          )}
        </Inner>
      </Page>
    </ContentTemplate>
  );
}
