import { useEffect, useState } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import styled from 'styled-components';
import { ContentTemplate } from '../components/templates/ContentTemplate.js';
import { PillButton } from '../components/atoms/PillButton.js';
import { SectionTabBar, SectionTab } from '../styles/sectionTabs.js';
import { SummaryTab } from '../components/organisms/assistant/SummaryTab.js';
import { MemoriesTab } from '../components/organisms/assistant/MemoriesTab.js';
import { ConversationsTab } from '../components/organisms/assistant/ConversationsTab.js';
import { AssistantSettingsArea } from '../components/organisms/assistant/SettingsTab.js';
import { MemoryHub, PrivacyPage, ProvidersPage, SamTab, SettingsHub, VoiceDisplayPage } from '../components/organisms/assistant/SamHub.js';
import { BackLink, SubTitle } from '../components/organisms/assistant/hubParts.js';
import { Icon } from '../components/atoms/core/Icon.jsx';
import { Note } from '../components/organisms/assistant/parts.js';
import { useAssistantStore } from '../stores/assistantStore.js';
import { useAiChatEnabled } from '../hooks/useAiReady.js';

/*
 * The assistant's page, titled with its name ("Sam" unless the person renamed it). In the nav
 * whenever In-App AI is on in this browser, chat or not, since the chat's own switch is here.
 *  - Extended: three tabs — the assistant itself (who it is, Talk and Message, and the way to its
 *    memory), Memory (the summary, then rows to its memories and conversations) and
 *    Settings (a row a group, each opening its page). Everything in its AI store stays editable
 *    except the turns themselves: Summary, Memories, Conversations and Letters are pages those
 *    rows open, each with its way back, as are Voice & Display, AI & Providers, Data & Privacy and
 *    All settings (organisms/assistant/SamHub.tsx). The old `?tab=` links still open them.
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

/* The whole width of the page, with Planning's gutters */
const Inner = styled.div`
  width: 100%;
  margin: 0 auto;
  padding: 0 32px 64px;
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

/* A tab of the page, or a page one of its rows opens (which then names the tab it goes back to) */
type Key = 'sam' | 'memory' | 'settings' | 'summary' | 'memories' | 'conversations' | 'voice' | 'providers' | 'privacy' | 'all';
const TABS: { key: Key; label: (name: string) => string }[] = [
  { key: 'sam', label: name => name },
  { key: 'memory', label: () => 'Memory' },
  { key: 'settings', label: () => 'Settings' },
];
const PAGES: Partial<Record<Key, { title: string; back: Key }>> = {
  summary: { title: 'Summary', back: 'memory' },
  memories: { title: 'Memories', back: 'memory' },
  conversations: { title: 'Conversations', back: 'memory' },
  voice: { title: 'Voice & Display', back: 'settings' },
  providers: { title: 'AI & Providers', back: 'settings' },
  privacy: { title: 'Data & Privacy', back: 'settings' },
  all: { title: 'All settings', back: 'settings' },
};
const isKey = (value: string | null): value is Key => value === 'sam' || value === 'memory' || value === 'settings' || (!!value && Object.hasOwn(PAGES, value));

export function AssistantView() {
  const name = useAssistantStore(s => s.settings.name);
  const mode = useAssistantStore(s => s.settings.mode);
  const loaded = useAssistantStore(s => s.loaded);
  const setChatOpen = useAssistantStore(s => s.setChatOpen);
  const chatOn = useAiChatEnabled();
  const [params, setParams] = useSearchParams();
  const asked = params.get('tab');
  const [tab, setTab] = useState<Key>(isKey(asked) ? asked : 'sam');
  // The address leads (a link from the nav's drop-down to another tab while the page is open); in
  // Extended the tab showing is written back to it (below), so the nav marks the one showing
  const [lastAsked, setLastAsked] = useState(asked);
  if (asked !== lastAsked) {
    setLastAsked(asked);
    if (isKey(asked)) setTab(asked);
  }
  const extended = loaded && mode === 'extended';
  // Extended switched on here (from Standard, not the first load): stay on the settings, where the
  // switch is — set while rendering, so the settings never leave the page for a moment
  const shown = loaded ? mode : null;
  const [lastShown, setLastShown] = useState(shown);
  if (shown !== lastShown) {
    setLastShown(shown);
    if (lastShown === 'standard' && shown === 'extended') setTab('all');
  }
  useEffect(() => {
    // (An old ?tab=letters link is on its way to /letters: writing the address here would bring it back)
    if (extended && asked !== 'letters' && asked !== tab) {
      setParams(prev => { const out = new URLSearchParams(prev); out.set('tab', tab); return out; }, { replace: true });
    }
  }, [extended, tab, asked, setParams]);

  // The browser tab names the page by the assistant's name too
  useEffect(() => { document.title = `${name} · Chronicles`; }, [name]);

  const page = extended ? PAGES[tab] : undefined;
  // (Letters is a page of its own under Journal: not listed here, but an old ?tab=letters link still goes there)
  const go = (key: string) => { if (isKey(key)) { setTab(key); document.getElementById('main-content')?.scrollTo?.({ top: 0 }); } };
  const backName = page ? TABS.find(t => t.key === page.back)!.label(name) : '';

  if (asked === 'letters') return <Navigate to="/letters" replace />;

  return (
    <ContentTemplate surface="canvas">
      <Page>
        <Inner>
          <Head>
            <Title>{name}</Title>
            {chatOn && <PillButton type="button" $variant="neutral" onClick={() => setChatOpen(true)}>Chat</PillButton>}
          </Head>

          {!loaded && <Note role="status">Loading…</Note>}
          {/* Standard has just its one tab, Settings, with the content under it. Extended: its three tabs —
              or, on a page one of their rows opened, the way back and the page's name */}
          {loaded && !page && (
            <Tabs>
              <SectionTabBar aria-label={`${name}’s sections`} role="tablist">
                {(extended ? TABS : TABS.filter(t => t.key === 'settings')).map(t => (
                  <SectionTab key={t.key} type="button" role="tab" $active={extended ? tab === t.key : true} aria-selected={extended ? tab === t.key : true}
                    onClick={() => setTab(t.key)}>{t.label(name)}</SectionTab>
                ))}
              </SectionTabBar>
            </Tabs>
          )}
          {page && (
            <>
              <BackLink type="button" onClick={() => go(page.back)}><Icon name="chevron-left" size={18} strokeWidth={2} />{backName}</BackLink>
              <SubTitle>{page.title}</SubTitle>
            </>
          )}
          {extended && tab !== 'all' && (
            <div role="tabpanel" aria-label={page?.title ?? TABS.find(t => t.key === tab)?.label(name)}>
              {tab === 'sam' && <SamTab go={go} />}
              {tab === 'memory' && <MemoryHub go={go} />}
              {tab === 'settings' && <SettingsHub go={go} />}
              {tab === 'summary' && <SummaryTab />}
              {tab === 'memories' && <MemoriesTab />}
              {tab === 'conversations' && <ConversationsTab />}
              {tab === 'voice' && <VoiceDisplayPage />}
              {tab === 'providers' && <ProvidersPage />}
              {tab === 'privacy' && <PrivacyPage extended={extended} />}
            </div>
          )}
          {/* The full settings keep one place in the tree, Standard or Extended's All settings, so the
              switch flipping the mode never remounts them part way through (or loses what it says) */}
          {loaded && (!extended || tab === 'all') && (
            <div role="tabpanel" aria-label="Settings">
              <AssistantSettingsArea extended={extended} />
            </div>
          )}
        </Inner>
      </Page>
    </ContentTemplate>
  );
}
