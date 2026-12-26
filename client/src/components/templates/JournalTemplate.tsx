import styled from 'styled-components';
import { onBackdrop } from "../../styles/darkBackdrop.js";
import { NAV_COMPACT } from '../../styles/breakpoints.js';
import { MaterialIcon } from '../atoms/MaterialIcon.js';
import { useState, type ReactNode } from 'react';
import { Icon } from '../atoms/core/Icon.jsx';
import { cardLabel } from '../../styles/cardLabel.js';
import { useUIStore } from '../../stores/uiStore.js';
import { Wallpaper } from '../organisms/Wallpaper.js';
import { onPhoto } from '../../styles/wallpaper.js';

/* Page title on top, the two panels below it — edge to edge */
/* The background photo: only on wide screens — the journal on phones and tablets is just the page colour */
const PhotoSlot = styled.div`
  display: contents;
  ${NAV_COMPACT} { display: none; }
`;

const Page = styled.div`
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  /* The wallpaper (when one's chosen) under the title row and the panels' tops */
  position: relative;
  isolation: isolate;
  background: var(--bg-app);
  ${onBackdrop}
  /* Phones / tablets: a little room under the top bar, inside the page so the photo still runs up to the bar */
  ${NAV_COMPACT} { padding-top: 26px; }
  /* The editor is the Canvas surface in both themes (the open row in the list matches it,
     styles/entryRow); the list beside it is Workspace */
  html[data-theme] & { --bg-editor: var(--surface-canvas); }
`;

/* Title inset a little further than the list rows' 20px gutter */
const Head = styled.header`
  flex-shrink: 0;
  display: flex;
  flex-wrap: wrap;
  /* The breadcrumb sits level with the middle of the title */
  align-items: center;
  justify-content: space-between;
  gap: 12px 24px;
  /* The title sits where the other pages' do (Topics, Health, Planning…: 53px) */
  padding: 53px 36px 30px;
  @media (max-width: 768px) { padding: 34px 24px 32px; align-items: center; row-gap: 10px; }
  /* With no wallpaper, a hairline closes the title row (the photo marks it otherwise) */
  html:not([data-wallpaper]) & { border-bottom: 1px solid var(--border-subtle); }
  /* Phones/tablets: the top bar names the page and holds New entry — this row
     is only the back caret, while an entry is open */
  ${NAV_COMPACT} {
    /* Snug under the top bar: just a few px of the page's 26px of room above it */
    padding: 0 16px;
    margin-top: -24px;
    margin-bottom: 12px;
    &:not([data-back]) { display: none; }
    /* Just the back caret here, under the top bar's own hairline */
    html:not([data-wallpaper]) & { border-bottom: none; }
  }
`;

const TitleBlock = styled.div`
  display: flex;
  align-items: center;
  min-width: 0;
`;

/* Phones/tablets, while an entry is open: a back caret before the title takes
   the editor back to the entry list (same caret as a topic page's title) */
const BackBtn = styled.button`
  display: none;
  align-items: center;
  gap: 2px;
  height: 40px;
  margin-left: -8px;
  padding: 0 8px 0 0;
  background: transparent;
  border: none;
  color: var(--text-muted);
  font-family: var(--font-sans);
  font-size: 15px;
  cursor: pointer;
  &:hover { color: var(--color-accent); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; border-radius: 6px; }
  ${NAV_COMPACT} { display: flex; }
  /* The icon at the app's usual weight (300) */
  & > span { font-weight: 300; font-variation-settings: 'FILL' 0, 'wght' 300, 'GRAD' 0, 'opsz' 24; }
`;

const TitleAside = styled.div`
  display: flex;
  margin-left: 24px;
`;

/* The page's name — hidden on phones and tablets, where the top bar shows it (GlobalStyle) */
const Title = styled.h1.attrs({ className: 'view-title' })`
  font-family: var(--font-display);
  font-size: 44px;
  font-weight: 200;
  line-height: 1;
  color: var(--text-primary);
  margin: 0;
  @media (max-width: 480px) { font-size: 34px; }
  ${onPhoto}
`;

const ContentArea = styled.div`
  display: flex;
  flex: 1;
  min-height: 0;
`;

const StyledSidePanel = styled.div<{ $hiddenMobile?: boolean; $isDark?: boolean; $open: boolean }>`
  /* Open: wide enough for the Date | Topic | Entry columns. Folded (wide screens): a narrow strip */
  width: ${({ $open }) => ($open ? 380 : 48)}px;
  min-width: ${({ $open }) => ($open ? 380 : 48)}px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  overflow-y: auto;
  /* The list is a drawer beside the editor: a shade darker than the page (no
     divider). Its head, rows and month headings read --list-bg too */
  --list-bg: color-mix(in srgb, var(--bg-app) 80%, #000);
  /* In both themes a secondary pane: the Workspace surface, a step under the editor */
  html[data-theme] & { --list-bg: var(--surface-workspace); }
  background: var(--list-bg);
  html[data-wallpaper] & { background: transparent; }

  @media (max-width: 1024px) {
    width: 100%;
    min-width: 100%;
    max-width: 100%;
    display: ${({ $hiddenMobile }) => $hiddenMobile ? 'none' : 'flex'};
  }
`;

/* The list's fold (wide screens only: phones and tablets show the list or the editor, one at a time).
   Folded, the strip is one button with the panel icon over "Entries" read sideways */
const FoldedStrip = styled.button`
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16px;
  flex: 1;
  width: 100%;
  padding: 18px 0;
  border: none;
  background: var(--list-bg);
  color: var(--text-muted);
  cursor: pointer;
  & > span { ${cardLabel} color: inherit; writing-mode: vertical-rl; }
  &:hover { color: var(--text-primary); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -3px; }
  @media (max-width: 1024px) { display: none; }
`;

const FoldHead = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-shrink: 0;
  min-height: 44px;
  padding: 0 10px 0 20px;
  background: var(--list-bg);
  border-bottom: 1px solid color-mix(in srgb, var(--border-subtle) 50%, transparent);
  & > span { ${cardLabel} }
  & > button { display: grid; place-items: center; width: 34px; height: 34px; padding: 0; border: none; border-radius: 6px; background: none; color: var(--text-muted); cursor: pointer; }
  & > button:hover { color: var(--text-primary); }
  & > button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
  @media (max-width: 1024px) { display: none; }
`;

/* The list itself: kept mounted while folded, so its search, view and place are as they were left */
const ListBody = styled.div<{ $open: boolean }>`
  display: ${({ $open }) => ($open ? 'contents' : 'none')};
  @media (max-width: 1024px) { display: contents; }
`;

const LIST_OPEN_KEY = 'journal-list-open-v1';
const readListOpen = () => { try { return localStorage.getItem(LIST_OPEN_KEY) === '1'; } catch { return false; } };
const saveListOpen = (open: boolean) => { try { localStorage.setItem(LIST_OPEN_KEY, open ? '1' : '0'); } catch { /* not remembered */ } };

const StyledEditorPanel = styled.div<{ $visibleMobile?: boolean; $isDark?: boolean }>`
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  /* Everything in the editor pane (body, bars, foot) reads the page colour, so the
     lighter editor surface is set here once */
  html[data-theme] & { --bg-app: var(--bg-editor); }
  background: var(--bg-app);
  html[data-wallpaper] & { background: transparent; }

  @media (max-width: 1024px) {
    display: ${({ $visibleMobile }) => $visibleMobile ? 'flex' : 'none'};
    width: 100%;
  }
`;


/* ── Exported sub-components ── */

interface SidePanelProps {
  hiddenMobile?: boolean;
  children: ReactNode;
}

export function SidePanel({ hiddenMobile, children }: SidePanelProps) {
  const isDark = useUIStore(s => s.themeMode) === 'dark';
  // Folded until opened; the choice is remembered per browser
  const [open, setOpen] = useState(readListOpen);
  const toggle = () => { saveListOpen(!open); setOpen(!open); };
  return (
    <StyledSidePanel $hiddenMobile={hiddenMobile} $isDark={isDark} $open={open}>
      {open ? (
        <FoldHead>
          <span>Entries</span>
          <button type="button" aria-label="Hide the entry list" title="Hide the entry list" aria-expanded="true" onClick={toggle}>
            <Icon name="panel-left" size={18} strokeWidth={1.7} />
          </button>
        </FoldHead>
      ) : (
        <FoldedStrip type="button" aria-label="Show the entry list" title="Show the entry list" aria-expanded="false" onClick={toggle}>
          <Icon name="panel-left" size={18} strokeWidth={1.7} />
          <span aria-hidden="true">Entries</span>
        </FoldedStrip>
      )}
      <ListBody $open={open}>{children}</ListBody>
    </StyledSidePanel>
  );
}

interface EditorPanelProps {
  visibleMobile?: boolean;
  children: ReactNode;
}

export function EditorPanel({ visibleMobile, children }: EditorPanelProps) {
  const isDark = useUIStore(s => s.themeMode) === 'dark';
  return <StyledEditorPanel $visibleMobile={visibleMobile} $isDark={isDark}>{children}</StyledEditorPanel>;
}


/* ── Main template ── */

interface JournalTemplateProps {
  sidePanel: ReactNode;
  editorPanel: ReactNode;
  /** Page title above both panels */
  title?: string;
  /** Right beside the title (the New entry pill) */
  titleAside?: ReactNode;
  /** At the right end of the title row (the open entry's breadcrumb) */
  headerAside?: ReactNode;
  /** Phones/tablets with an entry open: the back caret before the title */
  onBack?: () => void;
}

/** Journal layout: the page title, then side panel (list) + editor panel. */
export function JournalTemplate({ sidePanel, editorPanel, title = 'Journal', titleAside, headerAside, onBack }: JournalTemplateProps) {
  return (
    <Page>
      {/* Just the title row and the panels' top bars — the rows and the editor stay solid */}
      <PhotoSlot><Wallpaper height="min(200px, 25vh)" follow={false} /></PhotoSlot>
      <Head data-back={onBack ? '' : undefined}>
        <TitleBlock>
          {onBack && (
            <BackBtn type="button" onClick={onBack}>
              <MaterialIcon $size={28} aria-hidden="true">chevron_left</MaterialIcon>
              Entry list
            </BackBtn>
          )}
          <Title>{title}</Title>
          {titleAside && <TitleAside>{titleAside}</TitleAside>}
        </TitleBlock>
        {headerAside}
      </Head>
      <ContentArea>
        {sidePanel}
        {editorPanel}
      </ContentArea>
    </Page>
  );
}
