import { useEffect, useState } from 'react';
import styled from 'styled-components';
import { ContentTemplate } from '../components/templates/ContentTemplate.js';
import { PillButton } from '../components/atoms/PillButton.js';
import { SectionTabBar, SectionTab } from '../styles/sectionTabs.js';
import { SettingsGroup } from '../components/molecules/SettingsGroup.js';
import { AssistantModeSwitch } from '../components/organisms/AssistantModeSwitch.js';
import { SummaryTab } from '../components/organisms/assistant/SummaryTab.js';
import { MemoriesTab } from '../components/organisms/assistant/MemoriesTab.js';
import { ConversationsTab } from '../components/organisms/assistant/ConversationsTab.js';
import { LettersTab } from '../components/organisms/assistant/LettersTab.js';
import { Card, CardLabel, Note } from '../components/organisms/assistant/parts.js';
import { useAssistantStore } from '../stores/assistantStore.js';
import { useAiChatEnabled } from '../hooks/useAiReady.js';
import { UsageSection } from '../components/organisms/UsageSection.js';

/*
 * The assistant's page, titled with its name ("Sam" unless the person renamed it): everything in
 * its AI store, every part editable except the turns themselves — Summary, Memories, Conversations,
 * Letters. In Standard (the default) none of that exists: the page says what Extended adds, with
 * the switch. Plan: docs/SAM_HARNESS_PLAN.md.
 */

const Page = styled.div`
  flex: 1;
  display: flex;
  flex-direction: column;
`;

const Inner = styled.div`
  width: 100%;
  max-width: 900px;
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

const Adds = styled.ul`
  margin: 14px 0 0;
  padding-left: 20px;
  font-family: var(--font-sans);
  font-size: 15px;
  line-height: 1.6;
  color: var(--text-secondary);
  li + li { margin-top: 6px; }
`;

const SwitchWrap = styled.div`
  margin-top: 28px;
`;

type Tab = 'summary' | 'memories' | 'conversations' | 'letters';
const TABS: { key: Tab; label: string }[] = [
  { key: 'summary', label: 'Summary' },
  { key: 'memories', label: 'Memories' },
  { key: 'conversations', label: 'Conversations' },
  { key: 'letters', label: 'Letters' },
];

export function AssistantView() {
  const name = useAssistantStore(s => s.settings.name);
  const mode = useAssistantStore(s => s.settings.mode);
  const loaded = useAssistantStore(s => s.loaded);
  const setChatOpen = useAssistantStore(s => s.setChatOpen);
  const chatOn = useAiChatEnabled();
  const [tab, setTab] = useState<Tab>('summary');
  const extended = loaded && mode === 'extended';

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

          {!loaded ? (
            <Note role="status">Loading…</Note>
          ) : !extended ? (
            <>
              <Card aria-label={`What Extended ${name} adds`}>
                <CardLabel><span>What Extended {name} adds</span></CardLabel>
                <Note>{name} is in Standard mode: it has no memory, can’t see your Chronicles, and nothing from your chats is kept.</Note>
                <Adds>
                  <li>A memory: what you tell {name} — facts, events, what matters to you — noted as you talk, for you to read, edit or delete here.</li>
                  <li>Conversations kept, encrypted, to pick up later, each with a recap you can edit.</li>
                  <li>A daily summary of where things stand, written from its memories and recent conversations.</li>
                  <li>Reading your Chronicles when it helps: entries, your day, goals and health. Topics you mark Don’t share with AI stay hidden.</li>
                  <li>Letters from {name}, to read and keep here.</li>
                </Adds>
              </Card>
              <SwitchWrap>
                <SettingsGroup><AssistantModeSwitch /></SettingsGroup>
              </SwitchWrap>
              {/* Usage is kept in Standard too */}
              <SwitchWrap><UsageSection id="assistant-usage" /></SwitchWrap>
            </>
          ) : (
            <>
              <Tabs>
                <SectionTabBar aria-label={`${name}’s sections`} role="tablist">
                  {TABS.map(t => (
                    <SectionTab key={t.key} type="button" role="tab" $active={tab === t.key} aria-selected={tab === t.key}
                      onClick={() => setTab(t.key)}>{t.label}</SectionTab>
                  ))}
                </SectionTabBar>
              </Tabs>
              <div role="tabpanel" aria-label={TABS.find(t => t.key === tab)?.label}>
                {tab === 'summary' && <SummaryTab />}
                {tab === 'memories' && <MemoriesTab />}
                {tab === 'conversations' && <ConversationsTab />}
                {tab === 'letters' && <LettersTab />}
              </div>
              <SwitchWrap>
                <SettingsGroup><AssistantModeSwitch /></SettingsGroup>
              </SwitchWrap>
              <SwitchWrap><UsageSection id="assistant-usage" /></SwitchWrap>
            </>
          )}
        </Inner>
      </Page>
    </ContentTemplate>
  );
}
