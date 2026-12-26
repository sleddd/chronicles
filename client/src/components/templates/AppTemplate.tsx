import { SkipLink } from '../atoms/SkipLink.js';
import styled from 'styled-components';
import { NAV_COMPACT } from '../../styles/breakpoints.js';
import type { ReactNode } from 'react';
import { Header } from '../organisms/Header.js';
import { Sidebar } from '../organisms/Sidebar.js';
import { Background } from '../organisms/Background.js';
import { MobileChrome } from '../organisms/MobileChrome.js';
import { useUIStore } from '../../stores/uiStore.js';
import { onBackdrop } from '../../styles/darkBackdrop.js';


/* 3px accent stripe pinned to the very top of the app chrome (DS signature). */
const AccentStripe = styled.div<{ $hidden?: boolean }>`
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  height: 3px;
  background: var(--color-accent, ${({ theme }) => theme.colors.accent});
  z-index: 1000;
  pointer-events: none;
  display: ${({ $hidden }) => $hidden ? 'none' : 'block'};
`;

const Layout = styled.div<{ $hideAccentStripe?: boolean; $focusMode?: boolean }>`
  display: flex;
  flex-direction: row;
  height: 100vh;
  height: 100dvh; /* iOS Safari: 100vh extends behind the bottom toolbar */
  overflow: hidden;
  padding-top: ${({ $hideAccentStripe }) => $hideAccentStripe ? '0' : '3px'};

  ${NAV_COMPACT} {
    padding-top: ${({ $focusMode }) => $focusMode ? 'env(safe-area-inset-top, 0px)' : 'calc(76px + env(safe-area-inset-top, 0px))'};
    /* Room for the tab bar along the bottom, while it shows (MobileTabBar) */
    padding-bottom: var(--tab-bar-h, 0px);
  }
  ${onBackdrop}
`;

/* Main column: header bar + content, to the right of the sidebar (desktop).
   On phones/tablets it fills the width; the menu drops down over it. */
const MainColumn = styled.div`
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;

  ${NAV_COMPACT} {
    position: relative;
    background: var(--bg-app);
  }
`;

const MainContent = styled.main<{ $transparent?: boolean }>`
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow-y: ${({ $transparent }) => $transparent ? 'hidden' : 'auto'};
  background: ${({ $transparent }) => $transparent ? 'transparent' : 'var(--paper)'};
  ${onBackdrop}
  padding-bottom: 0;
`;

interface AppTemplateProps {
  children: ReactNode;
  hideSidebar?: boolean;
  transparentContent?: boolean;
  hideAccentStripe?: boolean;
}

export function AppTemplate({ children, hideSidebar, transparentContent, hideAccentStripe }: AppTemplateProps) {
  /* Mobile: while the full-view editor overlay is open, hide the mobile
     chrome and let the overlay fill the whole viewport. */
  const focusMode = useUIStore(s => s.editorFocusMode);

  return (
    <>
      <AccentStripe $hidden={hideAccentStripe} />
      <Background />
      {!hideSidebar && !focusMode && <MobileChrome />}
      <Layout $hideAccentStripe={hideAccentStripe} $focusMode={focusMode}>
        <SkipLink />
        {!hideSidebar && <Sidebar />}
        <MainColumn>
          <Header />
          <MainContent id="main-content" $transparent={transparentContent}>{children}</MainContent>
        </MainColumn>
      </Layout>
    </>
  );
}
