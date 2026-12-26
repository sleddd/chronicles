import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import styled from 'styled-components';
import { ContentTemplate } from '../components/templates/ContentTemplate.js';
import { PillButton } from '../components/atoms/PillButton.js';
import { LettersTab } from '../components/organisms/assistant/LettersTab.js';
import { ASSISTANT_SETTINGS_PATH } from '../components/organisms/AssistantHeader.js';
import { Note } from '../components/organisms/assistant/parts.js';
import { useAssistantStore } from '../stores/assistantStore.js';
import { useAiOnHere } from '../hooks/useAiReady.js';

/* Letters (/letters): a page of its own under Journal, no longer a tab of the assistant's page.
   Its three panes (Write, where it opens, Inbox, Correspondents) are LettersTab, unchanged. It is there while the
   assistant is in Extended and In-App AI is on in this browser; otherwise the page says where to
   turn that on. */

const Page = styled.div`
  flex: 1;
  display: flex;
  flex-direction: column;
`;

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

const Title = styled.h1.attrs({ className: 'view-title' })`
  font-family: var(--font-display);
  font-size: 44px;
  font-weight: 200;
  line-height: 1;
  color: var(--text-primary);
  margin: 0;
  @media (max-width: 480px) { font-size: 34px; }
`;

export function LettersView() {
  const navigate = useNavigate();
  const name = useAssistantStore(s => s.settings.name);
  const loaded = useAssistantStore(s => s.loaded);
  const extended = useAssistantStore(s => s.loaded && s.settings.mode === 'extended');
  const aiOn = useAiOnHere();
  useEffect(() => { document.title = 'Letters · Chronicles'; }, []);

  return (
    <ContentTemplate surface="canvas">
      <Page>
        <Inner>
          <Head><Title>Letters</Title></Head>
          {!loaded && <Note role="status">Loading…</Note>}
          {loaded && extended && aiOn && <LettersTab />}
          {loaded && !(extended && aiOn) && (
            <>
              <Note>Letters are written by {name} in Extended, with In-App AI on in this browser.</Note>
              <div style={{ marginTop: 16 }}>
                <PillButton type="button" $variant="neutral" onClick={() => navigate(ASSISTANT_SETTINGS_PATH)}>Open {name}’s settings</PillButton>
              </div>
            </>
          )}
        </Inner>
      </Page>
    </ContentTemplate>
  );
}
