import { SkipLink } from '../atoms/SkipLink.js';
import styled from 'styled-components';
import { NAV_COMPACT } from '../../styles/breakpoints.js';
import type { ReactNode } from 'react';
import { Header } from '../organisms/Header.js';
import { Sidebar } from '../organisms/Sidebar.js';
import { Background } from '../organisms/Background.js';
import { MobileChrome } from '../organisms/MobileChrome.js';
import { useUIStore } from '../../stores/uiStore.js';
import { Wallpaper } from '../organisms/Wallpaper.js';
import { onBackdrop } from '../../styles/darkBackdrop.js';

const Layout = styled.div<{ $focusMode?: boolean }>`
  display: flex;
  flex-direction: row;
  height: 100vh;
  height: 100dvh; /* iOS Safari: 100vh extends behind the bottom toolbar */
  overflow: hidden;

  ${NAV_COMPACT} {
    padding-top: ${({ $focusMode }) => $focusMode ? 'env(safe-area-inset-top, 0px)' : 'calc(76px + env(safe-area-inset-top, 0px))'};
  }
  ${onBackdrop}
`;

/* Main column sits to the right of the sidebar (desktop): its own header bar
   + content. On phones/tablets it fills the width; the menu drops down over it. */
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

const Main = styled.main`
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  min-height: 0;
  /* The wallpaper (when one's chosen) sits under the content, over this background */
  position: relative;
  isolation: isolate;
  /* The page colour token (was the old theme's near-white overlay, which hid
     the light page grey) */
  background: var(--bg-app, ${({ theme }) => theme.colors.background});
  ${onBackdrop}
  /* A Canvas page (topics, tables, the roadmap, media): the Canvas surface in both themes, and
     everything inside that reads the page colour (list rows, bars) reads it too */
  html[data-theme='light'] &[data-surface='canvas'], html[data-theme='dark'] &[data-surface='canvas'] { --bg-app: var(--surface-canvas); background: var(--surface-canvas); }
  /* Phones: a little more room at the sides on top of each page's own 16px
     gutter, so content never runs close to the screen edge */
  @media (max-width: 768px) { padding-inline: 8px; }
  /* Phones / tablets: a little room under the top bar, inside the page so the photo still runs up to the bar */
  ${NAV_COMPACT} { padding-top: 26px; }
`;

interface ContentTemplateProps {
  children: ReactNode;
  hideSidebar?: boolean;
  /** How far down the wallpaper reaches (default: the dashboard's, down behind the top of the content) */
  wallpaperHeight?: string;
  /** The wallpaper stays solid down to this many px, then fades (the dashboard: its Quick entry's foot) */
  wallpaperSolid?: number;
  /** The page's ground in light theme: 'workspace' (the default — dashboards, widget-based views)
   *  or 'canvas' (white — topics, tables, the roadmap, media) */
  surface?: 'canvas' | 'workspace';
}

/** Full-height template: left sidebar (full height) + main column (header bar + scrollable content). */
export function ContentTemplate({ children, hideSidebar, wallpaperHeight, wallpaperSolid, surface }: ContentTemplateProps) {
  /* Same as AppTemplate: hide the mobile chrome while a full-view overlay
     (e.g. dashboard Quick Entry) is open so it can fill the whole viewport. */
  const focusMode = useUIStore(s => s.editorFocusMode);
  return (
    <>
      <SkipLink />
      <div data-print-hide><Background /></div>
      {!hideSidebar && !focusMode && <div data-print-hide><MobileChrome /></div>}
      <Layout $focusMode={focusMode}>
        {!hideSidebar && <div data-print-hide><Sidebar /></div>}
        <MainColumn>
          <div data-print-hide><Header /></div>
          <Main id="main-content" tabIndex={-1} data-surface={surface === 'canvas' ? 'canvas' : undefined}><Wallpaper height={wallpaperHeight} solid={wallpaperSolid} />{children}</Main>
        </MainColumn>
      </Layout>
    </>
  );
}
