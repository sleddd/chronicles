import styled from 'styled-components';
import { NAV_COMPACT } from '../../styles/breakpoints.js';
import { useLocation, useNavigate } from 'react-router-dom';
import { useUIStore } from '../../stores/uiStore.js';
import { NotificationBell } from './NotificationBell.js';
import { BrandMark } from '../atoms/BrandMark.js';
import { TOP_BAR_SLOT_ID } from './TopBarAction.js';
import { registerTopBarSlot } from '../../stores/topBarSlotStore.js';
import { MaterialIcon } from '../atoms/MaterialIcon.js';
import { useMenuItems, useNavItems, type NavItem } from '../../hooks/useNavItems.js';
import { useSignOut } from '../../hooks/useSignOut.js';
import { useNavSections } from '../../hooks/useNavSections.js';
import { Icon } from '../atoms/core/Icon.jsx';
import { nativeHas } from '../../services/nativeBridge.js';
import { AssistantHeader, HeaderOrb, useAssistantMain, useOrbButton } from './AssistantHeader.js';
import { useEffect } from 'react';

/* Top bar shown only on phones/tablets: the logo and the current page's name
   on the left, the menu button on the right; on the page colour with a
   hairline under it (dropped while the menu is open, so bar and menu read as
   one sheet). */
const MobileNavBar = styled.div<{ $open: boolean }>`
  display: none;
  align-items: center;
  justify-content: space-between;
  /* On an iPad / iPhone the clock and battery sit over the top of the page: the bar starts under them */
  /* Room above the row (12px) and under it (8px) */
  padding: calc(12px + env(safe-area-inset-top, 0px)) calc(10px + env(safe-area-inset-right, 0px)) 8px calc(16px + env(safe-area-inset-left, 0px));
  background: var(--bg-app);
  border-bottom: 1px solid ${({ $open }) => ($open ? 'transparent' : 'var(--border-subtle)')};
  height: calc(76px + env(safe-area-inset-top, 0px));
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  z-index: 52;

  ${NAV_COMPACT} {
    display: flex;
  }
`;

/* The page's main action (New entry, New topic…), across from the logo */
const BarActions = styled.div`
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  /* Nothing in it: no actions at all, or only the boxes of actions with nothing to show.
     Two rules: a browser without :has drops a whole selector list that uses it */
  &:empty { display: none; }
  &:not(:has(> * > *)) { display: none; }
`;

/* The logo and page name — the button that opens and closes the menu (there's no ☰) */
const LogoContainer = styled.button`
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  padding: 0;
  border: none;
  background: none;
  text-align: left;
  cursor: pointer;
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 4px; border-radius: 6px; }
`;

const PageName = styled.span`
  font-family: var(--font-sans);
  font-size: 20px;
  font-weight: 200;
  letter-spacing: 0.02rem;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
`;

/* The menu: a sheet dropping from under the bar, full width, rounded at the
   bottom — one row per destination (icon + name, no accent); the current page
   with no fill, its name a step heavier in the standard colour; a hairline, then Settings and Sign out, quieter. Escape, a
   destination or a tap outside closes it. */
const Panel = styled.nav`
  display: none;

  ${NAV_COMPACT} {
    display: block;
    position: fixed;
    top: calc(76px + env(safe-area-inset-top, 0px));
    left: 0;
    right: 0;
    z-index: 51;
    max-height: calc(100dvh - 76px - env(safe-area-inset-top, 0px));
    overflow-y: auto;
    padding: 8px 10px calc(14px + env(safe-area-inset-bottom, 0px));
    /* The desktop nav rail's colour for the theme */
    background: var(--bg-rail);
    border-radius: 0 0 20px 20px;
    box-shadow: var(--shadow-xl);
    /* Dark: every grey in the menu a cool one (the blue cast of the page) — the chosen row on a cool
       grey, not the neutral white veil */
    animation: navDrop 180ms ease-out;
    @keyframes navDrop { from { opacity: 0; transform: translateY(-8px); } to { opacity: 1; transform: none; } }
    @media (prefers-reduced-motion: reduce) { animation: none; }
  }
`;

const NavRow = styled.button<{ $active: boolean; $quiet?: boolean }>`
  display: flex;
  align-items: center;
  gap: 18px;
  width: 100%;
  min-height: 48px;
  padding: 0 14px;
  border: none;
  border-radius: 10px;
  /* The current page's row on the same shade as an open section's row: a light step in
     light, a little darker than the menu in dark */
  background: ${({ $active }) => ($active ? 'var(--bg-rail-logo)' : 'transparent')};
  font-family: var(--font-sans);
  font-size: 16px;
  /* Light names (Open Sans's lightest bundled weight is 300), the current page a step heavier */
  font-weight: ${({ $active }) => ($active ? 400 : 300)};
  color: ${({ $active, $quiet }) => ($active ? 'var(--text-primary)' : $quiet ? 'var(--text-muted)' : 'var(--text-primary)')};
  text-align: left;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  & > span:first-child { color: var(--text-primary); }
  @media (hover: hover) { &:hover { background: var(--bg-row-hover); } }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
`;

/* A section and its views: it reaches past the sheet's 10px gutter so its row and views
   run edge to edge */
const SectionBox = styled.div`
  margin: 0 -10px; /* always, so nothing shifts as it opens and shuts */
`;

/* A section with views: its row, and a chevron at the right that shows them (a sibling) */
const SectionWrap = styled.div`
  position: relative;
  /* Open: the section's row a shade darker than the menu — in light its views a step darker again,
     in dark the other way round (the row darker, the views lifted lighter) */
  transition: background 240ms ease;
  padding: 0 10px;
  [data-open] > & { background: var(--bg-rail-logo); }
  /* Open, the row and its views run edge to edge across the sheet: square, no rounding */
  [data-open] > & > button:first-child { border-radius: 0; }
  & > button:last-child { right: 16px; }
  & > button:first-child { padding-right: 60px; }
`;

const SectionChevron = styled.button<{ $open: boolean }>`
  position: absolute;
  top: 4px;
  right: 6px;
  display: grid;
  place-items: center;
  /* Just the chevron (no fill behind it), in a 40px target */
  width: 40px;
  height: 40px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: none;
  /* The same colour as the row's name */
  color: var(--text-primary);
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  & > svg { transition: transform 160ms ease; transform: rotate(${({ $open }) => ($open ? 180 : 0)}deg); }
  @media (prefers-reduced-motion: reduce) { & > svg { transition: none; } }
  @media (hover: hover) { &:hover { color: var(--text-primary); } }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
`;

/* The section's views, lined up with the section names; the one showing on the grey fill */
const ViewList = styled.ul`
  list-style: none;
  margin: 0;
  padding: 0;
  /* A step darker than the open section's row; between rows a dark line over a faint light one */
  background: color-mix(in srgb, var(--bg-rail) 82%, #fff);
  html[data-theme='dark'] & { background: color-mix(in srgb, var(--bg-rail) 98%, #c8d4ff); } /* a hair lighter than the menu, with a cool tint — never bright, never plain white */
  /* Light: the views sit a little lighter than the current page's row, both shades of the
     tile colour (#eaf0f6) worked out from the menu's own colour */
  html[data-theme='light'] & { background: color-mix(in srgb, var(--bg-rail) 75%, var(--bg-tile)); }
  overflow: hidden;
  /* Lines only between rows: none above the first or below the last, so it sits right against
     the section's row and the next item */
  & > li + li { border-top: 1px solid rgba(4, 6, 14, 0.45); box-shadow: inset 0 1px 0 rgba(190, 205, 255, 0.04); }
  html[data-theme='light'] & > li + li { border-top-color: color-mix(in srgb, var(--text-primary) 6%, transparent); box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.45); }
`;

const ViewRow = styled.button<{ $active: boolean }>`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  width: 100%;
  min-height: 48px;
  /* The sheet's 10px gutter added back, since the views run edge to edge */
  padding: 0 25px 0 64px;
  border: none;
  border-radius: 0;
  background: transparent; /* the current page gets no fill — just its name a step heavier */
  font-family: var(--font-sans);
  font-size: 15px;
  font-weight: ${({ $active }) => ($active ? 400 : 300)};
  color: ${({ $active }) => ($active ? 'var(--text-primary)' : 'var(--text-secondary)')};
  text-align: left;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  @media (hover: hover) { &:hover { background: var(--bg-row-hover); } }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
`;

/* The views slide open and shut (rows 0fr → 1fr); hidden from the keyboard and screen
   readers while shut, instant for reduced motion */
const ViewSlide = styled.div<{ $open: boolean }>`
  display: grid;
  grid-template-rows: ${({ $open }) => ($open ? '1fr' : '0fr')};
  visibility: ${({ $open }) => ($open ? 'visible' : 'hidden')};
  transition: grid-template-rows 240ms ease, visibility 0s linear ${({ $open }) => ($open ? '0s' : '240ms')};
  & > * { min-height: 0; overflow: hidden; }
  @media (prefers-reduced-motion: reduce) { transition: none; }
`;

const MenuRule = styled.hr`
  margin: 8px 14px;
  border: none;
  border-top: 1px solid var(--border-subtle);
`;

const Overlay = styled.div<{ $open: boolean }>`
  display: none;

  ${NAV_COMPACT} {
    display: ${({ $open }) => ($open ? 'block' : 'none')};
    position: fixed;
    inset: calc(76px + env(safe-area-inset-top, 0px)) 0 0 0;
    background: rgba(0, 0, 0, 0.3);
    z-index: 50;
  }
`;

/**
 * Phones/tablets (NAV_COMPACT): the top bar (logo + the current page's name +
 * menu button) and the drop-down menu sheet it opens — the same destinations
 * as the desktop rail (`useNavItems`), Settings and Sign out last under a hairline. Open
 * state lives in uiStore (`mobileNavOpen`). Hidden on desktop.
 */
const BarEnd = styled.div`
  display: flex;
  align-items: center;
  gap: 4px;
  margin-left: auto;
`;

export function MobileChrome() {
  const open = useUIStore(s => s.mobileNavOpen);
  const setOpen = useUIStore(s => s.setMobileNavOpen);
  const navigate = useNavigate();
  const items = useNavItems();
  const { pathname } = useLocation();
  const current = items.find(i => i.active);
  // The menu's list, shared with the More page: Home, the destinations, then Settings apart
  const { main, settings } = useMenuItems();
  // The page's name in the bar: its nav item's, else the dashboard's and the More page's own
  const pageName = current?.label ?? (pathname === '/dashboard' ? 'Today' : pathname === '/more' ? 'More' : 'Chronicles');
  const signOut = useSignOut();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, setOpen]);

  const sections = useNavSections();
  const go = (path: string) => { setOpen(false); navigate(path); };
  const row = (item: NavItem, quiet = false) => {
    // The assistant: its orb and name open the chat (closing the menu); its arrow shows its pages
    if (item.assistant) {
      return <AssistantMenuItem key={item.key} item={item} shown={sections.isOpen(item.key)} onToggle={() => sections.toggle(item.key)} onClose={() => setOpen(false)} go={go} />;
    }
    // A section's own row reads as current only when none of its views is the one showing; a section with
    // views never takes the grey fill (like the rail) — open, it's on the rail's parent colour (--bg-rail-logo)
    const viewShowing = !!item.views?.some(v => v.active);
    const hasViews = !!item.views?.length;
    const shown = hasViews && sections.isOpen(item.key);
    const btn = (
      <NavRow key={item.key} type="button" $active={item.active && !viewShowing && !hasViews} $quiet={quiet} aria-current={item.active && !viewShowing ? 'page' : undefined}
        // The sheet closes on the way there; the section is open the next time it's shown (until another page)
        // Opens its page with the views dropped open; tapped again on that page while they're open,
        // it closes them (from another page it still goes there)
        onClick={() => {
          if (shown && (item.active || viewShowing)) { sections.toggle(item.key); return; }
          if (hasViews) sections.openWith(item.key, item.path);
          go(item.path);
        }}>
        <MaterialIcon $size={22} aria-hidden="true">{item.icon}</MaterialIcon>
        <span>{item.label}</span>
      </NavRow>
    );
    if (!item.views?.length) return btn;
    const listId = `mobile-views-${item.key}`;
    return (
      <SectionBox key={item.key} data-open={shown ? '' : undefined}>
        <SectionWrap>
          {btn}
          <SectionChevron type="button" $open={shown} aria-expanded={shown} aria-controls={listId}
            aria-label={`${shown ? 'Hide' : 'Show'} ${item.label} views`} onClick={() => sections.toggle(item.key)}>
            <Icon name="chevron-down" size={20} strokeWidth={1.8} aria-hidden="true" />
          </SectionChevron>
        </SectionWrap>
        <ViewSlide $open={shown}>
          <ViewList id={listId} aria-label={`${item.label} views`}>
            {item.views.map(v => (
              <li key={v.path}>
                <ViewRow type="button" $active={v.active} aria-current={v.active ? 'page' : undefined} onClick={() => go(v.path)}>
                  <span>{v.label}</span>
                </ViewRow>
              </li>
            ))}
          </ViewList>
        </ViewSlide>
      </SectionBox>
    );
  };

  return (
    <>
      <MobileNavBar $open={open}>
        <LogoContainer type="button" onClick={() => setOpen(!open)} aria-label={`${pageName}, ${open ? 'close menu' : 'open menu'}`} aria-expanded={open} aria-controls="mobile-nav">
          <BrandMark size={26} gradientId="logo-mobile" />
          <PageName>{pageName}</PageName>
        </LogoContainer>
        {/* The page's main action (TopBarAction), the reminders bell, then — last, on the right — the
            assistant (its orb and name, which open the chat; just the orb on the narrowest phones) */}
        <BarEnd>
          <BarActions id={TOP_BAR_SLOT_ID} ref={registerTopBarSlot} />
          <NotificationBell variant="bar" />
          <AssistantHeader />
        </BarEnd>
      </MobileNavBar>
      <Overlay $open={open} onClick={() => setOpen(false)} />
      {open && (
        <Panel id="mobile-nav" aria-label="Main">
          {main.map(i => row(i))}
          <MenuRule />
          {settings && row(settings, true)}
          <NavRow type="button" $active={false} $quiet onClick={() => { setOpen(false); void signOut(); }}>
            <MaterialIcon $size={22} aria-hidden="true">logout</MaterialIcon>
            <span>Sign out</span>
          </NavRow>
        </Panel>
      )}
    </>
  );
}

/* The assistant's row: the orb (the chat) where the other rows have their icon, then the name (its
   page) — two buttons side by side, in a div so the section row rules leave them be */
const AssistantPair = styled.div`
  display: flex;
  align-items: stretch;
  padding-right: 50px; /* the arrow's room */
`;

const OrbButton = styled.button`
  flex: none;
  display: grid;
  place-items: center;
  width: 54px;
  min-height: 48px;
  padding: 0 0 0 4px;
  border: none;
  border-radius: 10px;
  background: none;
  cursor: pointer;
  touch-action: none;
  -webkit-tap-highlight-color: transparent;
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
`;

const NameRow = styled(NavRow)`
  flex: 1;
  min-width: 0;
  padding-left: 0;
`;

/**
 * The assistant's one item in the phone / tablet menu, as on the rail: the orb opens and closes the
 * chat (with the chat off, the Settings tab, where its switch is) and the name opens its page, each
 * closing the menu on the way; the arrow shows its pages under it (Standard: Settings; Extended:
 * Summary, Memories, Conversations, Letters, Settings).
 */
function AssistantMenuItem({ item, shown, onToggle, onClose, go }: {
  item: NavItem;
  shown: boolean;
  onToggle: () => void;
  onClose: () => void;
  go: (path: string) => void;
}) {
  const { chatOn, name, open, label, activate } = useAssistantMain(onClose);
  const orbButton = useOrbButton(activate);
  const listId = 'mobile-views-assistant';
  // Inside Smith on iPhone and iPad the assistant is on the tab bar (and under More), not in this menu
  if (nativeHas('tabs')) return null;
  return (
    <SectionBox data-open={shown ? '' : undefined} data-assistant-item="">
      <SectionWrap>
        <AssistantPair>
          <OrbButton type="button" aria-label={label} aria-expanded={chatOn ? open : undefined} {...orbButton}>
            <HeaderOrb size={26} />
          </OrbButton>
          <NameRow type="button" $active={item.active && !item.views?.some(v => v.active)} aria-current={item.active ? 'page' : undefined}
            onClick={() => go('/assistant')}>
            <span>{name}</span>
          </NameRow>
        </AssistantPair>
        <SectionChevron type="button" $open={shown} aria-expanded={shown} aria-controls={listId}
          aria-label={`${shown ? 'Hide' : 'Show'} ${name}’s pages`} onClick={onToggle}>
          <Icon name="chevron-down" size={20} strokeWidth={1.8} aria-hidden="true" />
        </SectionChevron>
      </SectionWrap>
      <ViewSlide $open={shown}>
        <ViewList id={listId} aria-label={`${name}’s pages`}>
          {(item.views ?? []).map(v => (
            <li key={v.path}>
              <ViewRow type="button" $active={v.active} aria-current={v.active ? 'page' : undefined} onClick={() => go(v.path)}>
                <span>{v.label}</span>
              </ViewRow>
            </li>
          ))}
        </ViewList>
      </ViewSlide>
    </SectionBox>
  );
}
