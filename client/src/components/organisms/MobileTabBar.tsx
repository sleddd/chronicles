import { useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import styled from 'styled-components';
import { Icon } from '../atoms/core/Icon.jsx';
import type { IconName } from '../atoms/core/Icon.jsx';
import { NAV_COMPACT_QUERY } from '../../styles/breakpoints.js';
import { useMediaQuery } from '../../hooks/useMediaQuery.js';
import { useNavItems } from '../../hooks/useNavItems.js';
import { nativeHas } from '../../services/nativeBridge.js';
import { HeaderOrb, useAssistantMain } from './AssistantHeader.js';

/*
 * Phones and tablets (NAV_COMPACT): the tab bar along the bottom of every signed-in page —
 * Today (the dashboard, with its tab view of the day), Journal, New (an accent circle with a plus: a
 * new journal entry), the assistant by its name (its orb: the chat, as the top bar's orb was) and
 * More (every other part of the app, as a list).
 * The top bar's menu stays as it is; these are the places reached most, one tap away.
 * Mounted by MobileChrome, so it shows wherever the top bar does (never with the editor full
 * width). Inside Smith on iPhone and iPad the app draws its own tab bar: this one isn't drawn.
 * While it shows, `--tab-bar-h` on <html> is its height: the templates pad their foot by it and
 * whatever floats at the bottom of the screen (notices, the chat's panel) sits above it.
 */

export const TAB_BAR_HEIGHT = 62;

const Bar = styled.nav`
  display: flex;
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 49;
  height: calc(${TAB_BAR_HEIGHT}px + env(safe-area-inset-bottom, 0px));
  padding: 0 calc(6px + env(safe-area-inset-right, 0px)) env(safe-area-inset-bottom, 0px) calc(6px + env(safe-area-inset-left, 0px));
  background: var(--bg-app);
  border-top: 1px solid var(--border-subtle);
  @media print { display: none; }
`;

const Tab = styled.button<{ $active: boolean }>`
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 0;
  border: none;
  background: none;
  font-family: var(--font-sans);
  font-size: 11px;
  font-weight: ${({ $active }) => ($active ? 600 : 400)};
  /* The current place is the one thing in the accent */
  color: ${({ $active }) => ($active ? 'var(--color-accent-soft, var(--color-accent))' : 'var(--text-muted)')};
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -4px; border-radius: 12px; }
`;

interface TabItem { key: string; label: string; icon: IconName; path: string; active: boolean }

/* New: an accent circle with a plus, in the middle of the bar */
const NewTab = styled.button`
  flex: 1;
  min-width: 0;
  display: grid;
  place-items: center;
  padding: 0;
  border: none;
  background: none;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  & > span {
    display: grid;
    place-items: center;
    width: 46px;
    height: 46px;
    border-radius: 50%;
    background: var(--color-accent);
    color: var(--on-accent, #15181d);
  }
  html[data-theme='dark'] & > span { color: #10161a; }
  &:focus-visible { outline: none; }
  &:focus-visible > span { outline: 2px solid var(--focus-ring); outline-offset: 3px; }
`;

/** The bar's page tabs, with the one showing: Today and Journal before New, More after the assistant */
export function useTabBarItems(): TabItem[] {
  const { pathname } = useLocation();
  const tabs: TabItem[] = [
    { key: 'today', label: 'Today', icon: 'home', path: '/dashboard', active: pathname === '/dashboard' },
    { key: 'journal', label: 'Journal', icon: 'book', path: '/journal', active: pathname === '/journal' },
  ];
  // More stands for everywhere else, so one tab is always lit
  return [...tabs, { key: 'more', label: 'More', icon: 'more-horizontal', path: '/more', active: !tabs.some(tab => tab.active) }];
}

/** The assistant's tab: its orb and name. It opens and closes the chat (its settings while the chat is off) */
function AssistantTab() {
  const { name, open, label, activate } = useAssistantMain();
  return (
    <Tab type="button" $active={open} aria-label={label} aria-pressed={open} onClick={activate}>
      <span style={{ display: 'grid', placeItems: 'center', height: 22 }}><HeaderOrb size={24} /></span>
      <span>{name}</span>
    </Tab>
  );
}

export function MobileTabBar() {
  const navigate = useNavigate();
  const tabs = useTabBarItems();
  const hasAssistant = useNavItems().some(item => (item as { assistant?: boolean }).assistant);
  const compact = useMediaQuery(NAV_COMPACT_QUERY);
  const shown = compact && !nativeHas('tabs');

  // The pages make room for it only while it is there
  useEffect(() => {
    if (!shown) return;
    const root = document.documentElement;
    root.style.setProperty('--tab-bar-h', `calc(${TAB_BAR_HEIGHT}px + env(safe-area-inset-bottom, 0px))`);
    return () => { root.style.removeProperty('--tab-bar-h'); };
  }, [shown]);

  if (!shown) return null;
  const tab = (item: TabItem) => (
    <Tab key={item.key} type="button" $active={item.active} aria-current={item.active ? 'page' : undefined} onClick={() => navigate(item.path)}>
      <Icon name={item.icon} size={22} strokeWidth={1.7} />
      <span>{item.label}</span>
    </Tab>
  );
  return (
    <Bar aria-label="Tabs">
      {tabs.filter(item => item.key !== 'more').map(tab)}
      {/* New: a blank entry in the journal (as the sidebar's New) */}
      <NewTab type="button" aria-label="New entry" title="New entry" onClick={() => navigate('/journal', { state: { newEntry: Date.now() } })}>
        <span><Icon name="plus" size={24} strokeWidth={2.2} /></span>
      </NewTab>
      {/* The assistant, while the account has one (it left the top bar and the menu for here) */}
      {hasAssistant && <AssistantTab />}
      {tabs.filter(item => item.key === 'more').map(tab)}
    </Bar>
  );
}
