import { Fragment, memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import styled from 'styled-components';
import { NAV_COMPACT } from '../../styles/breakpoints.js';
import { useNavItems, type NavItem } from '../../hooks/useNavItems.js';
import { useRailGroups, type RailItem } from '../../hooks/useRailGroups.js';
import { useSignOut } from '../../hooks/useSignOut.js';
import { useUIStore } from '../../stores/uiStore.js';
import { BrandMark } from '../atoms/BrandMark.js';
import { Icon } from '../atoms/core/Icon.jsx';
import { usePopover } from '../../hooks/usePopover.js';
import { useAssistantMain } from './AssistantHeader.js';

/* The rail (2026-12-26, the user's mockup). Expanded: the logo, a New button
   for a new entry, then the destinations in groups (Journal, Plan, Life) that
   fold, and Settings and the account at the foot. Collapsed: the same things as icons. */
const RAIL = 64;
const RAIL_OPEN = 264;

const SidebarRoot = styled.aside<{ $open: boolean }>`
  width: ${({ $open }) => ($open ? RAIL_OPEN : RAIL)}px;
  min-width: ${({ $open }) => ($open ? RAIL_OPEN : RAIL)}px;
  transition: width 160ms ease, min-width 160ms ease;
  @media (prefers-reduced-motion: reduce) { transition: none; }
  height: 100%;
  background: var(--bg-rail);
  border-right: 1px solid var(--border-subtle);
  html[data-theme='dark'] & { border-right-color: transparent; }
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  overflow: hidden;
  padding: 0 ${({ $open }) => ($open ? 12 : 10)}px;
  font-family: var(--font-sans);
  /* What isn't the current page recedes a little */
  --nav-idle: color-mix(in srgb, var(--text-primary) 78%, transparent);

  /* Phones/tablets use the top bar and tab bar instead */
  ${NAV_COMPACT} { display: none; }
`;

const focusRing = '&:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }';

/* The logo and wordmark: the dashboard */
const Brand = styled.button`
  flex: none;
  display: flex;
  align-items: center;
  gap: 14px;
  height: 60px;
  margin-top: 4px;
  padding: 0 10px;
  border: none;
  background: none;
  color: var(--text-primary);
  cursor: pointer;
  [data-collapsed] & { justify-content: center; padding: 0; }
  ${focusRing}
`;

const Wordmark = styled.span`
  font-family: var(--font-display);
  font-size: 21px;
  font-weight: 300;
  letter-spacing: 0.01em;
  white-space: nowrap;
`;

const HeadRow = styled.div`
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 48px;
  padding: 0 4px 0 2px;
  [data-collapsed] & { justify-content: center; padding: 0; }
`;

/* A shortcut's keys, as a small outlined chip */
const Keys = styled.kbd`
  flex: none;
  padding: 2px 6px;
  border: 1px solid var(--border-control, var(--border-default));
  border-radius: 6px;
  font: 500 11px var(--font-sans);
  letter-spacing: 0.02em;
  color: var(--text-muted);
  white-space: nowrap;
`;

/* Small square icon buttons: collapse / expand */
const SquareBtn = styled.button`
  flex: none;
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  padding: 0;
  border: none;
  border-radius: 10px;
  background: none;
  color: var(--text-muted);
  cursor: pointer;
  &:hover { color: var(--text-primary); }
  [data-collapsed] & { width: 44px; height: 44px; }
  ${focusRing}
`;

const NewRow = styled.div`
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 6px 0 12px;
  [data-collapsed] & { align-items: center; }
`;

/* New: the one accent thing on the rail, the row's full width (a square while collapsed) */
const NewBtn = styled.button`
  flex: none;
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  height: 44px;
  padding: 0 10px 0 14px;
  border: 1px solid color-mix(in srgb, var(--color-accent) 40%, transparent);
  border-radius: 12px;
  background: color-mix(in srgb, var(--color-accent) 16%, transparent);
  color: var(--color-accent-soft, var(--color-accent));
  font: 500 15px var(--font-sans);
  text-align: left;
  cursor: pointer;
  &:hover { border-color: var(--color-accent-line); }
  & > span { flex: 1; }
  & > kbd { border-color: color-mix(in srgb, var(--color-accent) 40%, transparent); color: inherit; }
  [data-collapsed] & { width: 44px; justify-content: center; padding: 0; }
  ${focusRing}
`;

const NavScroll = styled.nav`
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-bottom: 12px;
  scrollbar-width: none;
  &::-webkit-scrollbar { width: 0; }
  [data-collapsed] & { align-items: center; }
`;

/* One destination */
const Item = styled.button<{ $active: boolean }>`
  flex: none;
  display: flex;
  align-items: center;
  gap: 14px;
  width: 100%;
  height: 40px;
  padding: 0 12px;
  border: none;
  border-radius: 10px;
  position: relative;
  background: transparent;
  /* The page showing: a short accent bar at the row's right edge, as tall as its name, never a fill */
  ${({ $active }) => ($active ? `&::after { content: ''; position: absolute; top: 50%; right: 0; height: 18px; transform: translateY(-50%); width: 3px; border-radius: 2px; background: var(--color-accent-nav, var(--color-accent)); }` : '')}
  color: ${({ $active }) => ($active ? 'var(--text-primary)' : 'var(--nav-idle)')};
  font: ${({ $active }) => ($active ? 500 : 400)} 15px var(--font-sans);
  text-align: left;
  cursor: pointer;
  transition: color 120ms ease;
  &:hover { color: var(--text-primary); }
  /* The icon: muted, the current page's in the accent */
  & > span:first-child { color: ${({ $active }) => ($active ? 'var(--color-accent-nav, var(--color-accent))' : 'var(--text-muted)')}; }
  &:hover > span:first-child { color: ${({ $active }) => ($active ? 'var(--color-accent-nav, var(--color-accent))' : 'var(--text-primary)')}; }
  [data-collapsed] & { width: 44px; height: 44px; justify-content: center; padding: 0; border-radius: 12px; }
  ${focusRing}
`;

const ItemName = styled.span`
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
`;

const Count = styled.span`
  flex: none;
  font-size: 13px;
  font-weight: 400;
  color: var(--text-muted);
`;

/* A section with views (Health, Kitchen, Finance): its row, and an arrow at the end that opens them.
   The arrow is a sibling, never inside the row's button */
const SectionRow = styled.div`
  flex: none;
  position: relative;
  width: 100%;
  & > button:first-child { padding-right: 40px; }
  [data-collapsed] & { width: auto; }
  [data-collapsed] & > button:first-child { padding: 0; }
`;

const SectionArrow = styled.button`
  position: absolute;
  top: 6px;
  right: 6px;
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: 8px;
  background: none;
  color: var(--text-muted);
  cursor: pointer;
  &:hover { color: var(--text-primary); }
  & > svg { transition: transform 160ms ease; }
  &[aria-expanded='false'] > svg { transform: rotate(-90deg); }
  @media (prefers-reduced-motion: reduce) { & > svg { transition: none; } }
  ${focusRing}
`;

/* Its views, stepped in under it, their icons under its name */
const SubList = styled.div`
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 100%;
  & > button { height: 36px; padding-left: 28px; font-size: 14px; }
  [data-collapsed] & { width: auto; align-items: center; }
  [data-collapsed] & > button { height: 38px; padding: 0; }
`;

/* A group's name: small tracked capitals; the row folds the group */
const GroupHead = styled.button`
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  height: 32px;
  margin-top: 8px;
  padding: 0 12px;
  border: none;
  border-radius: 8px;
  background: none;
  font: 600 11px var(--font-sans);
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--text-muted);
  cursor: pointer;
  /* Folded with the current page inside it: its name reads brighter, so the place isn't lost */
  &[data-current] { color: var(--text-primary); }
  &:hover { color: var(--text-primary); }
  & > svg { transition: transform 160ms ease; }
  &[aria-expanded='false'] > svg { transform: rotate(-90deg); }
  @media (prefers-reduced-motion: reduce) { & > svg { transition: none; } }
  ${focusRing}
`;

/* The line between groups: the rail's width, or a short one while collapsed */
const Divider = styled.div`
  flex: none;
  width: 100%;
  height: 1px;
  margin: 12px 0 0;
  background: var(--border-default);
  [data-collapsed] & { width: 36px; margin: 8px 0; }
`;

const Foot = styled.div`
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 10px 0 12px;
  border-top: 1px solid var(--border-subtle);
  [data-collapsed] & { align-items: center; border-top: none; }
`;

const AccountBtn = styled.button`
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  height: 48px;
  padding: 0 8px;
  border: none;
  border-radius: 10px;
  background: none;
  color: var(--text-primary);
  font: 500 15px var(--font-sans);
  text-align: left;
  cursor: pointer;
  & > span:last-of-type { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  & > svg { flex: none; color: var(--text-muted); }
  [data-collapsed] & { width: 44px; justify-content: center; padding: 0; }
  ${focusRing}
`;

const Avatar = styled.span`
  flex: none;
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: 50%;
  background: color-mix(in srgb, var(--color-accent) 22%, transparent);
  color: var(--text-primary);
  font: 500 14px var(--font-sans);
`;

const STORAGE_KEY = 'nav-expanded-v1';
// Expanded unless collapsed by hand in this browser
const readOpen = () => { try { return localStorage.getItem(STORAGE_KEY) !== '0'; } catch { return true; } };
const saveOpen = (v: boolean) => { try { localStorage.setItem(STORAGE_KEY, v ? '1' : '0'); } catch { /* remembered for this visit only */ } };

// The groups folded, per browser: all of them until opened (v2: folded became the default, so what was
// remembered before it is dropped once)
const FOLD_KEY = 'nav-groups-folded-v2';
const ALL_GROUPS = ['journal', 'plan', 'life', 'settings'];
const readFolded = (): string[] => { try { if (localStorage.getItem(FOLD_KEY) === null) return ALL_GROUPS; } catch { return ALL_GROUPS; } return readKeys(FOLD_KEY); };
// How far the menu is scrolled, for this tab: every page mounts its own rail, which would start at the top
const SCROLL_KEY = 'nav-rail-scroll-v1';
const readScroll = (): number => { try { return Number(sessionStorage.getItem(SCROLL_KEY)) || 0; } catch { return 0; } };
const saveScroll = (y: number) => { try { sessionStorage.setItem(SCROLL_KEY, String(Math.round(y))); } catch { /* starts at the top */ } };

// The sections opened to show their views, per browser (every page mounts its own rail)
const SECTIONS_KEY = 'nav-rail-sections-open-v2';
const readKeys = (key: string): string[] => {
  try { const v: unknown = JSON.parse(localStorage.getItem(key) ?? '[]'); return Array.isArray(v) ? v.filter((k): k is string => typeof k === 'string') : []; } catch { return []; }
};
const saveSections = (keys: string[]) => { try { localStorage.setItem(SECTIONS_KEY, JSON.stringify(keys)); } catch { /* this visit only */ } };
const saveFolded = (keys: string[]) => { try { localStorage.setItem(FOLD_KEY, JSON.stringify(keys)); } catch { /* this visit only */ } };

const SrOnly = styled.span`
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
`;

/* Google Material Symbols (outlined), bundled with the app */
const MaterialIcon = styled.span<{ $size?: number }>`
  flex: none;
  font-family: 'Material Symbols Outlined';
  font-weight: 300; /* = the wght below (Safari draws the variable font at the CSS weight) */
  font-style: normal;
  font-size: ${({ $size }) => $size ?? 21}px;
  line-height: 1;
  letter-spacing: normal;
  text-transform: none;
  white-space: nowrap;
  direction: ltr;
  -webkit-font-feature-settings: 'liga';
  -webkit-font-smoothing: antialiased;
  font-variation-settings: 'FILL' 0, 'wght' 300, 'GRAD' 0, 'opsz' 24;
`;

/* The account's small menu, beside the rail */
const RailMenu = styled.nav`
  position: fixed;
  z-index: 1000;
  min-width: 200px;
  padding: 6px;
  background: var(--bg-menu, var(--bg-tile));
  border: 1px solid var(--border-pop);
  border-radius: 10px;
  box-shadow: var(--shadow-lg);
`;

const RailMenuItem = styled.button`
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  height: 40px;
  padding: 0 10px;
  border: none;
  border-radius: 6px;
  background: transparent;
  font: 400 14px var(--font-sans);
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
  &:hover { background: var(--bg-hover); }
  ${focusRing}
`;


const isMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform ?? '');
const withCommand = (e: KeyboardEvent) => (isMac() ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) && !e.altKey && !e.shiftKey;

/* Memoized: it reads its state from the stores, so parents re-rendering
   (e.g. the journal on every keystroke) shouldn't re-render the nav. */
export const Sidebar = memo(function Sidebar() {
  const navigate = useNavigate();
  const items = useNavItems();
  const signOut = useSignOut();
  const displayName = (useUIStore(s => s.displayName) as string | undefined)?.trim() ?? '';

  // Remembered per browser (a convenience, not a setting)
  const [open, setOpen] = useState(readOpen);
  const toggle = () => setOpen(v => { saveOpen(!v); return !v; });
  const [folded, setFolded] = useState(readFolded);
  const fold = (key: string) => setFolded(now => {
    const next = now.includes(key) ? now.filter(k => k !== key) : [...now, key];
    saveFolded(next);
    return next;
  });

  const [openSections, setOpenSections] = useState(() => readKeys(SECTIONS_KEY));
  const showSection = (key: string, show: boolean) => setOpenSections(now => {
    const next = show ? [...now.filter(k => k !== key), key] : now.filter(k => k !== key);
    saveSections(next);
    return next;
  });

  // Put the menu back where it was, before it's painted
  const scrollRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => { if (scrollRef.current) scrollRef.current.scrollTop = readScroll(); }, []);

  const assistant = items.find(i => i.assistant);

  // The destinations, grouped (shared with the phone's menu and the More page)
  const { top, groups } = useRailGroups();

  const item = (it: RailItem) => (
    <Item key={it.key} type="button" $active={it.active} data-active={it.active ? '' : undefined} aria-current={it.active ? 'page' : undefined}
      title={open ? undefined : (it.count ? `${it.label} · ${it.count}` : it.label)} onClick={() => navigate(it.path)}>
      <MaterialIcon $size={open ? 21 : 23} aria-hidden="true">{it.icon}</MaterialIcon>
      {open ? <ItemName>{it.label}</ItemName> : <SrOnly>{it.label}</SrOnly>}
      {open && it.count && <Count aria-label={`${it.count} ${it.key === 'habits' ? 'done today' : 'open'}`}>{it.count}</Count>}
    </Item>
  );
  // A section with views: its row opens its page and shows them (a second click there hides them), the
  // arrow only shows or hides them. One item is lit: the view showing, or the section while it's shut
  const section = (it: RailItem) => {
    if (!it.views?.length) return item(it);
    const shown = openSections.includes(it.key);
    const onView = it.views.some(v => v.active);
    const lit = it.active && !(shown && onView);
    const listId = `rail-views-${it.key}`;
    return (
      <Fragment key={it.key}>
        <SectionRow>
          <Item type="button" $active={lit} data-active={lit ? '' : undefined} aria-current={lit ? 'page' : undefined}
            aria-expanded={open ? undefined : shown} title={open ? undefined : it.label}
            onClick={() => {
              const own = it.own ?? it.active;
              if (own && shown) { showSection(it.key, false); return; }
              showSection(it.key, true);
              if (!own) navigate(it.path);
            }}>
            <MaterialIcon $size={open ? 21 : 23} aria-hidden="true">{it.icon}</MaterialIcon>
            {open ? <ItemName>{it.label}</ItemName> : <SrOnly>{it.label}</SrOnly>}
          </Item>
          {open && (
            <SectionArrow type="button" aria-expanded={shown} aria-controls={shown ? listId : undefined}
              aria-label={`${shown ? 'Hide' : 'Show'} ${it.label} pages`} onClick={() => showSection(it.key, !shown)}>
              <Icon name="chevron-down" size={14} strokeWidth={2} aria-hidden="true" />
            </SectionArrow>
          )}
        </SectionRow>
        {shown && (
          <SubList id={listId} role="group" aria-label={`${it.label} pages`}>
            {it.views.map(v => (
              <Item key={v.path} type="button" $active={v.active} data-active={v.active ? '' : undefined} aria-current={v.active ? 'page' : undefined}
                title={open ? undefined : `${it.label} · ${v.label}`} onClick={() => navigate(v.path)}>
                <MaterialIcon $size={open ? 18 : 19} aria-hidden="true">{v.icon}</MaterialIcon>
                {open ? <ItemName>{v.label}</ItemName> : <SrOnly>{v.label}</SrOnly>}
              </Item>
            ))}
          </SubList>
        )}
      </Fragment>
    );
  };
  const group = (key: string, label: string, body: ReactNode, current: boolean) => {
    if (!open) return <div key={key} role="group" aria-label={label} style={{ display: 'contents' }}><Divider aria-hidden="true" />{body}</div>;
    const shut = folded.includes(key);
    return (
      <div key={key} role="group" aria-label={label} style={{ display: 'contents' }}>
        <Divider aria-hidden="true" />
        <GroupHead type="button" aria-expanded={!shut} data-current={shut && current ? '' : undefined} onClick={() => fold(key)}>
          {label}
          <Icon name="chevron-down" size={14} strokeWidth={2} aria-hidden="true" />
        </GroupHead>
        {!shut && body}
      </div>
    );
  };

  const newEntry = () => navigate('/journal', { state: { newEntry: Date.now() } });

  // ⌘,: Settings. ⌥N: a new entry. (Never while the rail is hidden: phones and tablets.)
  const rootRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!rootRef.current || rootRef.current.offsetParent === null) return;
      // ⌥N (Alt N): a new entry. Browsers keep ⌘N / Ctrl N for a new window, so it can't be that.
      // Never while typing: there, ⌥N starts an ñ on a Mac
      if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.code === 'KeyN') {
        const el = e.target as HTMLElement | null;
        if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
        e.preventDefault();
        newEntry();
        return;
      }
      if (!withCommand(e)) return;
      if (e.key === ',') { e.preventDefault(); navigate('/settings'); }

    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navigate]);

  // The account: a small menu beside the rail, holding Sign out
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuAt, setMenuAt] = useState<{ left: number; bottom: number } | null>(null);
  const accountRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLElement>(null);
  usePopover({ open: menuOpen, onClose: () => setMenuOpen(false), triggerRef: accountRef, panelRef: menuRef });
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!menuRef.current?.contains(target) && !accountRef.current?.contains(target)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [menuOpen]);
  const toggleMenu = () => {
    const box = accountRef.current?.getBoundingClientRect();
    setMenuAt(box ? { left: box.left, bottom: window.innerHeight - box.top + 6 } : { left: 12, bottom: 72 });
    setMenuOpen(v => !v);
  };
  const accountName = displayName || 'Account';

  const collapseBtn = (
    <SquareBtn type="button" onClick={toggle} aria-expanded={open} aria-label={open ? 'Collapse' : 'Show names'} title={open ? 'Collapse' : 'Show names'}>
      <Icon name="panel-left" size={20} strokeWidth={1.6} aria-hidden="true" />
    </SquareBtn>
  );

  return (
    <SidebarRoot ref={rootRef} $open={open} data-collapsed={open ? undefined : ''}>
      {/* The logo opens the dashboard, the app's home */}
      <HeadRow style={{ minHeight: 64 }}>
        <Brand type="button" onClick={() => navigate('/dashboard')} title={open ? undefined : 'Chronicles'} aria-label="Chronicles — open the dashboard" style={{ flex: open ? 1 : undefined }}>
          <BrandMark size={28} gradientId="logo-rail" />
          {open && <Wordmark aria-hidden="true">Chronicles</Wordmark>}
        </Brand>
        {open && collapseBtn}
      </HeadRow>
      {/* The assistant has no row here: it is in the dashboard's header. Its shortcut works on every page */}
      {assistant && <AssistantShortcut />}

      <NewRow>
        {/* New: a new entry in the journal */}
        <NewBtn type="button" aria-label="New entry" title={open ? undefined : 'New entry'} onClick={newEntry}>
          <Icon name="plus" size={20} strokeWidth={2} aria-hidden="true" />
          {open && <span>New</span>}
          {open && <Keys aria-hidden="true">{isMac() ? '⌥N' : 'Alt N'}</Keys>}
        </NewBtn>
      </NewRow>

      <NavScroll ref={scrollRef} aria-label="Main" onScroll={e => saveScroll(e.currentTarget.scrollTop)}>
        {!open && <Divider aria-hidden="true" />}
        {top.map(item)}
        {groups.map(g => group(g.key, g.label, g.items.map(section), g.items.some(it => it.active)))}
      </NavScroll>

      <Foot>
        {!open && collapseBtn}
        <AccountBtn ref={accountRef} type="button" aria-haspopup="true" aria-expanded={menuOpen} title={open ? undefined : accountName}
          aria-label={`${accountName}: account menu`} onClick={toggleMenu}>
          <Avatar aria-hidden="true">{displayName ? displayName[0].toUpperCase() : <Icon name="user" size={16} aria-hidden="true" />}</Avatar>
          {open && <span>{accountName}</span>}
          {open && <Icon name="more-horizontal" size={18} aria-hidden="true" />}
        </AccountBtn>
      </Foot>
      {menuOpen && menuAt && createPortal(
        <RailMenu ref={menuRef} aria-label="Account" style={{ left: menuAt.left, bottom: menuAt.bottom }}>
          <RailMenuItem type="button" onClick={() => { setMenuOpen(false); void signOut(); }}>
            <MaterialIcon $size={20} aria-hidden="true">logout</MaterialIcon><span>Sign out</span>
          </RailMenuItem>
        </RailMenu>,
        document.body,
      )}
    </SidebarRoot>
  );
});

/** ⌘J (Ctrl J elsewhere) opens and closes the chat from any page; with the chat off, the assistant's settings */
function AssistantShortcut() {
  const { activate } = useAssistantMain();
  const activateRef = useRef(activate);
  activateRef.current = activate;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!withCommand(e) || e.key.toLowerCase() !== 'j') return;
      e.preventDefault();
      activateRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return null;
}

export type { NavItem };
