import { SkipLink } from '../atoms/SkipLink.js';
import styled from 'styled-components';
import { Wallpaper } from '../organisms/Wallpaper.js';
import { NAV_COMPACT } from '../../styles/breakpoints.js';
import type { ReactNode } from 'react';
import { Header } from '../organisms/Header.js';
import { Sidebar } from '../organisms/Sidebar.js';
import { Background } from '../organisms/Background.js';
import { MobileChrome } from '../organisms/MobileChrome.js';
import { SidebarToggle } from '../atoms/SidebarToggle.js';
import { useUIStore } from '../../stores/uiStore.js';
import { onBackdrop } from '../../styles/darkBackdrop.js';

const Layout = styled.div`
  display: flex;
  flex-direction: row;
  height: 100vh;
  height: 100dvh; /* iOS Safari: 100vh extends behind the bottom toolbar */
  overflow: hidden;

  ${NAV_COMPACT} {
    padding-top: calc(76px + env(safe-area-inset-top, 0px));
    /* Room for the tab bar along the bottom, while it shows (MobileTabBar) */
    padding-bottom: var(--tab-bar-h, 0px);
  }
  ${onBackdrop}
`;

/* Main column: fills the width on phones/tablets; the menu drops down over it. */
const MainColumn = styled.div`
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;

  ${NAV_COMPACT} {
    position: relative;
    z-index: 2;
    background: var(--bg-app);
  }
`;

const Body = styled.main`
  flex: 1;
  overflow-y: auto;
  background: var(--paper);
  ${onBackdrop}
  /* The wallpaper (when one's chosen) sits under the content, over this background */
  position: relative;
  isolation: isolate;
  /* Phones / tablets: a little room under the top bar, inside the page so the photo still runs up to the bar */
  ${NAV_COMPACT} { padding-top: 26px; }
`;

const Content = styled.div`
  max-width: 640px;
  margin: 0 auto;
  padding: ${({ theme }) => theme.spacing.xl}px;
`;

const PageTitleRow = styled.div`
  display: flex;
  align-items: center;
  gap: 14px;
  margin-bottom: ${({ theme }) => theme.spacing.xl}px;
`;

const PageTitle = styled.h1`
  font-family: ${({ theme }) => theme.typography.h1.fontFamily};
  font-size: ${({ theme }) => theme.typography.h1.fontSize};
  font-weight: 300;
  font-style: normal;
  margin: 0;
`;

interface SettingsTemplateProps {
  title: string;
  children: ReactNode;
}

export function SettingsTemplate({ title, children }: SettingsTemplateProps) {
  return (
    <>
      <SkipLink />
      <Background />
      <div data-print-hide><MobileChrome /></div>
      <Layout>
        <div data-print-hide><Sidebar /></div>
        <MainColumn>
          <Header />
          <Body id="main-content" tabIndex={-1}>
            <Wallpaper />
            <Content>
              {title && (
                <PageTitleRow>
                  <SidebarToggle />
                  <PageTitle>{title}</PageTitle>
                </PageTitleRow>
              )}
              {children}
            </Content>
          </Body>
        </MainColumn>
      </Layout>
    </>
  );
}
