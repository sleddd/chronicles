import { memo, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import styled from 'styled-components';
import { NAV_COMPACT } from '../../styles/breakpoints.js';
import { useNavItems, type NavItem } from '../../hooks/useNavItems.js';
import { useNavSections } from '../../hooks/useNavSections.js';
import { useSignOut } from '../../hooks/useSignOut.js';
import { BrandMark } from '../atoms/BrandMark.js';
import { Icon } from '../atoms/core/Icon.jsx';
import { usePopover } from '../../hooks/usePopover.js';
import { HeaderOrb, useAssistantMain, useOrbButton } from './AssistantHeader.js';

/* Collapsed: icons only (92px). Expanded: each item's name beside its icon.
   The icons keep a 92px column either way, so they never move. */
const RAIL = 92;
const RAIL_OPEN = 220;

const SidebarRoot = styled.aside<{ $open: boolean }>`
  width: ${({ $open }) => ($open ? RAIL_OPEN : RAIL)}px;
  min-width: ${({ $open }) => ($open ? RAIL_OPEN : RAIL)}px;
  transition: width 160ms ease, min-width 160ms ease;
  @media (prefers-reduced-motion: reduce) { transition: none; }
  height: 100%;
  /* A toned rail with a hairline down its right edge, the full height */
  background: var(--bg-rail);
  border-right: 1px solid var(--border-subtle);
  /* Dark: one quiet blue-black strip — no edge line */
  /* Dark: the items that aren't the current page are #d3d3d3 (--nav-idle); the current one stays white */
  html[data-theme='dark'] & { border-right-color: transparent; --nav-idle: #d3d3d3; }
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  overflow: hidden;

  /* Collapsed: the icons a little faded — a row's icon, or a view's — the current page's and a
     hovered one at full strength */
  &[data-collapsed] button > span:first-child > span,
  &[data-collapsed] ul button > span:first-child { opacity: 0.78; transition: opacity 120ms ease; }
  &[data-collapsed] button[data-active] > span:first-child > span,
  &[data-collapsed] ul button[aria-current='page'] > span:first-child,
  &[data-collapsed] button:hover > span:first-child > span,
  &[data-collapsed] ul button:hover > span:first-child { opacity: 1; }

  /* Phones/tablets use the drop-down menu in MobileChrome instead */
  ${NAV_COMPACT} { display: none; }
`;

/* Active rail item: an accent tab on the rail's right edge (beside the page), about
   as tall as the icon. Shared by the logo (Dashboard) and the icon rows. */
const activeTab = `
  &::before {
    content: '';
    position: absolute;
    right: 0;
    /* About the icon's height, centred on it */
    top: 50%;
    height: 30px;
    transform: translateY(-50%);
    border-radius: 2px;
    width: 5px;
    background: var(--color-accent-nav);
  }
  /* Dark: a thin bar on the rail's right edge, about the icon's height */
  html[data-theme='dark'] &::before { width: 2px; }
`;

/* Brand logo block — the Chronicles mark (accent gradient) in a darker cell pinned
   to the top. Doubles as the Dashboard (home) nav item: accent tab when active. */
const LogoBtn = styled.button<{ $active?: boolean }>`
  position: relative;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: flex-start;
  width: 100%;
  height: 64px;
  padding: 0;
  border: none;
  cursor: pointer;
  background: transparent; /* no cell of its own: the rail's colour, a hairline under it */
  /* The same line as between the rows: a dark line over a faint light one (light theme: 6% of the ink) */
  border-bottom: 1px solid rgba(0, 0, 0, 0.3);
  box-shadow: 0 1px 0 rgba(255, 255, 255, 0.035);
  html[data-theme='light'] & { border-bottom-color: color-mix(in srgb, var(--text-primary) 6%, transparent); box-shadow: 0 1px 0 rgba(255, 255, 255, 0.45); }
  /* Above the scrolling rows, so its light line shows over the first one */
  z-index: 1;
  color: ${({ $active }) => ($active ? 'var(--text-primary)' : 'var(--text-secondary)')};
  transition: color 120ms ease;

  &:hover { color: ${({ $active }) => ($active ? 'var(--text-primary)' : 'var(--text-primary)')}; }
  ${({ $active }) => ($active ? activeTab : '')}
`;

const NavScroll = styled.nav`
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  display: flex;
  flex-direction: column;
  /* No top padding — the first item butts against the logo cell, so an active
     Journal row has no gap above it */
  padding: 0 0 12px;

  /* Firefox: hide the scrollbar until the sidebar is hovered. */
  scrollbar-width: none;

  &::-webkit-scrollbar {
    width: 6px;
  }
  &::-webkit-scrollbar-track {
    background: transparent;
  }
  /* Hidden by default; reveal the thumb only on hover. */
  &::-webkit-scrollbar-thumb {
    background: transparent;
    border-radius: 3px;
    transition: background 200ms ease;
  }
  &:hover {
    scrollbar-width: thin;
  }
  &:hover::-webkit-scrollbar-thumb {
    background: var(--border-subtle);
  }
  &:hover::-webkit-scrollbar-thumb:hover {
    background: var(--border-default);
  }
`;

/* Rail row — the active row is its accent icon and the accent tab, with no background
   change. Under the last item: Settings, Sign out, then expand / collapse. */
const NavIconBtn = styled.button<{ $active?: boolean; $tab?: boolean }>`
  position: relative;
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: flex-start;
  width: 100%;
  height: 60px; /* compact enough that ⋯ More shows without scrolling */
  padding: 0;
  border: none;
  cursor: pointer;
  background: ${({ $active }) => $active ? 'var(--bg-rail-active)' : 'transparent'};
  /* Idle rows recede (about 55%) so only the active one reads bright */
  color: ${({ $active }) => $active ? 'var(--text-primary)' : 'var(--nav-idle, color-mix(in srgb, var(--text-secondary) 55%, transparent))'};
  transition: background 120ms ease, color 120ms ease;


  &:hover {
    /* Only the current page's row is shaded (light): hovering never adds a fill */
    background: ${({ $active }) => $active ? 'var(--bg-rail-active)' : 'transparent'};
    color: ${({ $active }) => $active ? 'var(--text-primary)' : 'var(--text-primary)'};
  }
  /* Dark: hovering brightens the icon only (no block behind it) */
  html[data-theme='dark'] &:hover { background: ${({ $active }) => ($active ? 'var(--bg-rail-active)' : 'transparent')}; }
  /* No lines between items, in either theme */
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }

  /* The accent tab: on a section with views, while it's open (clicked or its arrow); else the page you're on */
  ${({ $active, $tab }) => (($tab ?? $active) ? activeTab : '')}
  /* The tab runs the row's full height, collapsed or expanded */
  &::before { top: 0; height: 100%; transform: none; border-radius: 0; }
`;

/* The icon's fixed column, so it sits in the same place collapsed or expanded */
const IconCell = styled.span`
  flex: 0 0 ${RAIL}px;
  display: flex;
  align-items: center;
  justify-content: center;
`;


/* The item's name, shown when the rail is expanded */
const Label = styled.span`
  min-width: 0;
  padding-right: 16px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--font-sans);
  font-size: 15px;
  font-weight: 400;
  color: inherit;
`;

/* "Chronicles" beside the logo when expanded, in the logo's thin Work Sans —
   pulled in close to the mark (so it sits off the rail's edge), not on the names' line */
const Wordmark = styled.span`
  margin-left: -20px;
  padding-right: 16px;
  font-family: var(--font-display);
  font-size: 20px;
  font-weight: 200;
  letter-spacing: 0.01em;
  color: var(--text-primary);
  white-space: nowrap;
`;

/* A section's row with views: the row, and its chevron at the right edge (a sibling, never
   inside the row's button) */
const RowWrap = styled.div`
  position: relative;
  flex: 0 0 auto;
  /* Open: the section's row a shade darker than the rail — in light its views a step darker again,
     in dark the other way round (the row darker, the views lifted lighter) */
  transition: background 240ms ease;
  /* Open: the section's row in the logo cell's colour (the logo cell at the top) */
  [data-open] > & { background: var(--bg-rail-logo); }
  /* Room for the chevron at the end of the name */
  & > button:first-child > span:last-child { padding-right: 44px; }
  /* Collapsed: the icon lifts a little, so it and the ⌄ under it sit centred in the row together */
  [data-collapsed] & > button:first-child > span:first-child { transform: translateY(-5px); }
`;

const SectionChevron = styled.button<{ $open: boolean; $active?: boolean; $compact?: boolean }>`
  position: absolute;
  top: 50%;
  right: 8px;
  display: grid;
  place-items: center;
  /* Just the chevron, no fill behind it */
  width: 26px;
  height: 26px;
  margin-top: -13px;
  /* Collapsed: narrower, close to the rail's edge, clear of the centred icon (and of the accent tab) */
  /* Collapsed: a short faint grey line centred under the icon (no arrow) — the button still opens
     and shuts the views */
  ${({ $compact }) => ($compact ? `right: auto; left: ${RAIL / 2 - 10}px; top: calc(50% + 7px); margin-top: 0; width: 20px; height: 16px; border-radius: 4px; color: var(--text-muted); opacity: 0.2; &:hover { opacity: 0.6; } & > i { display: block; width: 16px; height: 1px; background: currentColor; }` : '')}
  padding: 0;
  border: none;
  border-radius: 50%;
  background: none;
  /* The same colour as its row's name: bright on the current section, receding with the others */
  color: ${({ $active }) => ($active ? 'var(--text-primary)' : 'var(--nav-idle, color-mix(in srgb, var(--text-secondary) 55%, transparent))')};
  cursor: pointer;
  & > svg { transition: transform 160ms ease; transform: rotate(${({ $open }) => ($open ? 180 : 0)}deg); }
  @media (prefers-reduced-motion: reduce) { & > svg { transition: none; } }
  &:hover { color: var(--text-primary); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
`;

/* A section's views, under its row: on a band a shade darker than the rail, with barely-there
   hairlines above, below and between them; the names lined up with the section names, the
   one showing in the accent. The list takes its full height — what's under it moves down */
const ViewList = styled.ul`
  list-style: none;
  margin: 0;
  padding: 0;
  /* A step darker than the open section's row; between rows a dark line over a faint light one */
  background: color-mix(in srgb, var(--bg-rail) 82%, #fff);
  html[data-theme='dark'] & { background: color-mix(in srgb, var(--bg-rail) 98%, #c8d4ff); } /* a hair lighter than the rail, with its cool cast — never bright */
  /* Light: the views sit a little lighter than the current page's row, both shades of the
     tile colour (#eaf0f6) worked out from the menu's own colour */
  html[data-theme='light'] & { background: color-mix(in srgb, var(--bg-rail) 75%, var(--bg-tile)); }
  /* Lines only between rows: none above the first or below the last, so it sits right against
     the section's row and the next item */
  & > li + li { border-top: 1px solid rgba(0, 0, 0, 0.3); box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.035); }
  html[data-theme='light'] & > li + li { border-top-color: color-mix(in srgb, var(--text-primary) 6%, transparent); box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.45); }
`;

const ViewBtn = styled.button<{ $active: boolean; $iconOnly?: boolean }>`
  position: relative;
  display: flex;
  align-items: center;
  justify-content: ${({ $iconOnly }) => ($iconOnly ? 'center' : 'flex-start')};
  width: 100%;
  height: var(--row-h, 44px);
  /* Expanded: the view's icon centred in the icon column, under its section's, and its name lined
     up with the section names. Collapsed: just the icon, its name the tooltip */
  padding: ${({ $iconOnly }) => ($iconOnly ? '0' : '0 11px 0 0')};
  border: none;
  background: transparent;
  text-align: left;
  font-family: var(--font-sans);
  font-size: 14px;
  font-weight: ${({ $active }) => ($active ? 500 : 400)};
  color: ${({ $active }) => ($active ? 'var(--text-primary)' : 'var(--nav-idle, color-mix(in srgb, var(--text-secondary) 72%, transparent))')};
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
  &:hover { color: var(--text-primary); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
  & > span:last-child { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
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

/* The line between two rows, the same as between a section's views: a dark line over a faint
   light one (light theme: 6% of the ink over a white one) */
const hairline = `
  border-top: 1px solid rgba(0, 0, 0, 0.3);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.035);
  html[data-theme='light'] & { border-top-color: color-mix(in srgb, var(--text-primary) 6%, transparent); box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.45); }
`;

/* The main items: each row stretches so together they run the rail's full height, the icon
   centred in its row, with a hairline between rows (an open section's views take room first;
   past the rail's height it scrolls) */
const MainItems = styled.div`
  flex: none;
  /* A little room between the line under the logo and the first item */
  padding-top: 12px;
  display: flex;
  flex-direction: column;
  /* Every row the same height (--row-h, worked out from the rail's height): a page of its
     own, a section's row and — in ViewBtn — each of its views. An open section pushes what's under
     it down; past the rail's height it scrolls */
  & > button { flex: none; height: var(--row-h, 60px); }
  & > div { flex: none; display: flex; flex-direction: column; }
  & > div > div:first-child { flex: none; height: var(--row-h, 60px); display: flex; }
  & > div > div:first-child > button:first-child { flex: 1; height: auto; }
  & > * + * { ${hairline} }
`;

/* A section and its views: never squeezed by the scrolling column — it takes its full height */
const Section = styled.div`
  flex: none;
`;

/* Settings, Sign out and Collapse: right under the last item, in the flow — an open section's views
   push them down (the rail scrolls when it runs long), never slide under them */
const Foot = styled.div`
  flex: none;
  display: flex;
  flex-direction: column;
  /* A hairline over each: between the last item and Settings, and between Settings, Sign out and Collapse */
  & > * { ${hairline} }
  /* The same height as every other row */
  & > button { height: var(--row-h, 60px); }
`;

/* Collapse / show names: the last row, a little shorter than the items */
const ToggleBtn = styled(NavIconBtn)`
  height: 44px;
  color: var(--nav-idle, var(--text-muted));
`;

/** On the rail, Journal's own view reads "All Entries" (the section above it is already Journal) */
const viewLabel = (v: { label: string; path: string }) => (v.path === '/journal' ? 'All Entries' : v.label);

const STORAGE_KEY = 'nav-expanded-v1';
// Expanded (names and the sections' views) unless collapsed by hand in this browser
const readOpen = () => { try { return localStorage.getItem(STORAGE_KEY) !== '0'; } catch { return true; } };
const saveOpen = (v: boolean) => { try { localStorage.setItem(STORAGE_KEY, v ? '1' : '0'); } catch { /* remembered for this visit only */ } };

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

/* Google Material Symbols (outlined). Loaded via the font in index.html. */
const MaterialIcon = styled.span<{ $size?: number }>`
  font-family: 'Material Symbols Outlined';
  font-weight: 100; /* = the wght below (Safari draws the variable font at the CSS weight) — thin, never bold */
  font-style: normal;
  font-size: ${({ $size }) => $size ?? 26}px;
  line-height: 1;
  letter-spacing: normal;
  text-transform: none;
  white-space: nowrap;
  direction: ltr;
  -webkit-font-feature-settings: 'liga';
  -webkit-font-smoothing: antialiased;
  font-variation-settings: 'FILL' 0, 'wght' 100, 'GRAD' 0, 'opsz' 24;
`;


/* Memoized: it reads its state from the stores, so parents re-rendering
   (e.g. the journal on every keystroke) shouldn't re-render the nav. */
export const Sidebar = memo(function Sidebar() {
  const navigate = useNavigate();
  const items = useNavItems();
  const signOut = useSignOut();

  // Remembered per browser (a convenience, not a setting)
  const [open, setOpen] = useState(readOpen);
  const mainItems = items.filter(i => i.key !== 'settings');
  const settingsItem = items.find(i => i.key === 'settings');

  const toggle = () => setOpen(v => { saveOpen(!v); return !v; });
  // Collapsed, the icons are all there is: a size up, so each reads clearly
  const iconSize = open ? 22 : 28;
  /* Collapsed, the name is a tooltip and screen-reader text; expanded, it's shown */
  const name = (label: string) => (open ? <Label>{label}</Label> : <SrOnly>{label}</SrOnly>);
  const sections = useNavSections();
  // One height for every row — the main items, a section's views and the foot (Settings, Sign out,
  // Collapse) alike: the rail's room shared by all the rows with every section closed, taken down a
  // little (FILL) so they don't sprawl, 56–80px. Opening a section keeps it, so its views push the rest down
  const scrollRef = useRef<HTMLElement>(null);
  const [rowH, setRowH] = useState(60);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const FOOT_ROWS = 3;
    const FILL = 0.93;
    const fit = () => {
      const room = el.clientHeight - 12; // the scroll's bottom padding
      setRowH(Math.round(Math.min(80, Math.max(56, (room / Math.max(1, mainItems.length + FOOT_ROWS)) * FILL))));
    };
    fit();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [mainItems.length]);
  // One accent at a time: on the section opened last (its row or its arrow) while it stays open,
  // else on the page you're on — opening another section moves it, never leaves it behind
  const [lastOpened, setLastOpened] = useState<string | null>(null);
  const accentKey = (() => {
    const last = lastOpened ? items.find(i => i.key === lastOpened) : undefined;
    if (last && sections.isOpen(last.key)) return last.key;
    return items.find(i => i.active)?.key ?? null;
  })();
  const toggleSection = (item: NavItem, shown: boolean) => {
    sections.toggle(item.key);
    setLastOpened(shown ? (lastOpened === item.key ? null : lastOpened) : item.key);
  };
  const row = (item: NavItem) => {
    // The assistant: its orb and name open the chat; its drop-down lists its pages
    if (item.assistant) {
      const shown = sections.isOpen(item.key);
      return (
        <AssistantRailItem key={item.key} item={item} expanded={open} shown={shown} accent={item.key === accentKey} iconSize={iconSize}
          onToggle={() => toggleSection(item, shown)}
          onView={path => { sections.close(); setLastOpened(null); navigate(path); }} />
      );
    }
    // Collapsed or expanded, a section with views opens them under its row (as icons when collapsed)
    const hasViews = !!item.views?.length;
    const shown = hasViews && sections.isOpen(item.key);
    const btn = (
      <NavIconBtn key={item.key} $active={item.active} $tab={item.key === accentKey} data-active={item.active ? '' : undefined}
        // A section's row (its name, icon or anywhere on it) opens its page and drops its views open;
        // while they're open, a click on it closes them — and from another page (the arrow opened
        // them) still goes to the section
        onClick={() => {
          if (shown) {
            toggleSection(item, shown);
            if (!(item.active || item.views?.some(v => v.active))) navigate(item.path);
            return;
          }
          if (hasViews) sections.openWith(item.key, item.path);
          setLastOpened(hasViews ? item.key : null);
          navigate(item.path);
        }}
        title={open ? undefined : item.label}
        aria-current={item.active && !item.views?.some(v => v.active) ? 'page' : undefined}>
        <IconCell><MaterialIcon $size={iconSize} aria-hidden="true">{item.icon}</MaterialIcon></IconCell>
        {name(item.label)}
      </NavIconBtn>
    );
    // A page with no views: just the row
    if (!hasViews) return btn;
    const listId = `nav-views-${item.key}`;
    return (
      <Section key={item.key} data-open={shown ? '' : undefined}>
        <RowWrap>
          {btn}
          {/* The arrow, expanded or collapsed (then small, at the rail's edge beside the icon) */}
          <SectionChevron $compact={!open} type="button" $open={shown} $active={item.active} aria-expanded={shown} aria-controls={listId}
            aria-label={`${shown ? 'Hide' : 'Show'} ${item.label} views`} title={shown ? 'Hide views' : 'Show views'}
            onClick={() => toggleSection(item, shown)}>
            {open
              ? <Icon name="chevron-down" size={15} strokeWidth={2} aria-hidden="true" />
              // Collapsed: a short line under the icon instead of an arrow
              : <i aria-hidden="true" />}
          </SectionChevron>
        </RowWrap>
        <ViewSlide $open={shown}>
          <ViewList id={listId} aria-label={`${item.label} views`}>
            {(item.views ?? []).map(v => (
              <li key={v.path}>
                <ViewBtn type="button" $active={v.active} $iconOnly={!open} aria-current={v.active ? 'page' : undefined}
                  title={open ? undefined : viewLabel(v)} onClick={() => { sections.close(); setLastOpened(null); navigate(v.path); }}>
                  {open
                    ? <><IconCell><MaterialIcon $size={20} aria-hidden="true">{v.icon}</MaterialIcon></IconCell><span>{viewLabel(v)}</span></>
                    : <><MaterialIcon $size={24} aria-hidden="true">{v.icon}</MaterialIcon><SrOnly>{viewLabel(v)}</SrOnly></>}
                </ViewBtn>
              </li>
            ))}
          </ViewList>
        </ViewSlide>
      </Section>
    );
  };

  return (
    <SidebarRoot $open={open} data-collapsed={open ? undefined : ''}>
      {/* The logo opens the dashboard, the app's home */}
      <LogoBtn $active={false} onClick={() => navigate('/dashboard')} title={open ? undefined : 'Chronicles'} aria-label="Chronicles — open the dashboard">
        <IconCell><BrandMark size={28} gradientId="logo-rail" /></IconCell>
        {open && <Wordmark aria-hidden="true">Chronicles</Wordmark>}
      </LogoBtn>

      <NavScroll ref={scrollRef} style={{ '--row-h': `${rowH}px` } as CSSProperties}>
        <MainItems>{mainItems.map(row)}</MainItems>
        <Foot>
        {/* Settings: its own row, last before Collapse */}
        {settingsItem && (
          <NavIconBtn $active={settingsItem.active} data-active={settingsItem.active ? '' : undefined} onClick={() => navigate(settingsItem.path)} title={open ? undefined : settingsItem.label}>
            <IconCell><MaterialIcon $size={iconSize} aria-hidden="true">{settingsItem.icon}</MaterialIcon></IconCell>
            {name(settingsItem.label)}
          </NavIconBtn>
        )}
        {/* Sign out: an item of its own */}
        <NavIconBtn $active={false} onClick={() => { void signOut(); }} title={open ? undefined : 'Sign out'}>
          <IconCell><MaterialIcon $size={iconSize} aria-hidden="true">logout</MaterialIcon></IconCell>
          {name('Sign out')}
        </NavIconBtn>
        <ToggleBtn onClick={toggle} aria-expanded={open} title={open ? undefined : 'Show names'}>
          <IconCell><MaterialIcon $size={22} aria-hidden="true">{open ? 'chevron_left' : 'chevron_right'}</MaterialIcon></IconCell>
          {open ? <Label>Collapse</Label> : <SrOnly>Show names</SrOnly>}
        </ToggleBtn>
        </Foot>
      </NavScroll>
    </SidebarRoot>
  );
});

/* The assistant's main button: a rail row with the orb in the icon column (rubbing it makes it giggle) */
const AssistantBtn = styled(NavIconBtn)`
  touch-action: none;
  -webkit-tap-highlight-color: transparent;
`;

/** The assistant's page (its first tab), which its name opens */
const ASSISTANT_PAGE = '/assistant';

/* Expanded: the orb and the name side by side, filling the row (a div, so the rail's rules for a
   section's own row button leave the pair alone) */
const AssistantPair = styled.div`
  flex: 1;
  display: flex;
  min-width: 0;
  align-self: stretch;
`;

/* The orb in the icon column: it opens and closes the chat */
const OrbBtn = styled.button<{ $active?: boolean }>`
  flex: 0 0 ${RAIL}px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: none;
  background: ${({ $active }) => ($active ? 'var(--bg-rail-active)' : 'transparent')};
  cursor: pointer;
  touch-action: none;
  -webkit-tap-highlight-color: transparent;
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
`;

/* The name: the assistant's page. It carries the row's accent tab at the rail's edge */
const NameBtn = styled(NavIconBtn)`
  && { flex: 1; width: auto; height: auto; min-width: 0; }
  & > span { padding-right: 44px; }
`;

/* Collapsed: the assistant's pages in a small floating menu beside the rail */
const RailMenu = styled.nav`
  position: fixed;
  z-index: 1000;
  min-width: 200px;
  padding: 6px;
  background: var(--bg-menu, var(--bg-tile));
  border: 1px solid var(--border-pop);
  border-radius: 10px;
  box-shadow: var(--shadow-lg);
  & > p {
    margin: 4px 10px 6px;
    font-family: var(--font-sans);
    font-size: 13px;
    color: var(--text-muted);
  }
  & ul { list-style: none; margin: 0; padding: 0; }
`;

const RailMenuItem = styled.button<{ $active: boolean }>`
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  height: 40px;
  padding: 0 10px;
  border: none;
  border-radius: 6px;
  background: ${({ $active }) => ($active ? 'var(--bg-active)' : 'transparent')};
  font-family: var(--font-sans);
  font-size: 14px;
  font-weight: ${({ $active }) => ($active ? 500 : 400)};
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
  &:hover { background: var(--bg-hover); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
`;

/**
 * The assistant's one item on the rail (it replaces the row that used to sit under the logo and
 * the separate item for its page): its orb opens and closes the chat (with the chat off, it goes to
 * the Settings tab, where the chat's switch is); its name opens its page; the chevron drops its
 * pages open under it like any section's views (Standard: Settings; Extended: Summary, Memories,
 * Conversations, Letters, Settings). Collapsed: the orb alone (the chat), and the short line under
 * it opens a small menu beside the rail — the page itself first, then its tabs.
 */
function AssistantRailItem({ item, expanded, shown, accent, iconSize, onToggle, onView }: {
  item: NavItem;
  expanded: boolean;
  shown: boolean;
  accent: boolean;
  iconSize: number;
  onToggle: () => void;
  onView: (path: string) => void;
}) {
  const { chatOn, name, open: chatOpen, label, activate } = useAssistantMain();
  const orbButton = useOrbButton(activate);
  const views = item.views ?? [];
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuAt, setMenuAt] = useState<{ left: number; top: number } | null>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const lineRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLElement>(null);
  usePopover({ open: menuOpen, onClose: () => setMenuOpen(false), triggerRef: lineRef, panelRef: menuRef });
  // A click anywhere else closes the menu; so does the rail opening out
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!menuRef.current?.contains(target) && !lineRef.current?.contains(target)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [menuOpen]);
  useEffect(() => { if (expanded) setMenuOpen(false); }, [expanded]);
  const toggleMenu = () => {
    const box = rowRef.current?.getBoundingClientRect();
    setMenuAt(box ? { left: box.right + 8, top: box.top } : { left: RAIL + 8, top: 80 });
    setMenuOpen(v => !v);
  };
  const listId = 'nav-views-assistant';
  const pageCount = views.length;

  return (
    <Section data-open={expanded && shown ? '' : undefined} data-assistant-item="">
      <RowWrap ref={rowRef}>
        {expanded ? (
          // Two buttons on one row: the orb (the chat) and the name (the assistant's page)
          <AssistantPair>
            <OrbBtn type="button" $active={item.active} aria-label={label} aria-expanded={chatOn ? chatOpen : undefined} title={label} {...orbButton}>
              <HeaderOrb size={Math.max(28, iconSize + 6)} />
            </OrbBtn>
            <NameBtn type="button" $active={item.active} $tab={accent} data-active={item.active ? '' : undefined}
              aria-current={item.active ? 'page' : undefined} title={`Open ${name}’s page`} onClick={() => onView(ASSISTANT_PAGE)}>
              <Label>{name}</Label>
            </NameBtn>
          </AssistantPair>
        ) : (
          // Collapsed: the orb alone (the chat); the page and its tabs are in the small menu
          <AssistantBtn type="button" $active={item.active} $tab={accent} data-active={item.active ? '' : undefined}
            aria-label={label} aria-expanded={chatOn ? chatOpen : undefined} title={name} {...orbButton}>
            <IconCell><HeaderOrb size={34} /></IconCell>
            <SrOnly>{name}</SrOnly>
          </AssistantBtn>
        )}
        {pageCount > 0 && (expanded ? (
          <SectionChevron type="button" $open={shown} $active={item.active} aria-expanded={shown} aria-controls={listId}
            aria-label={`${shown ? 'Hide' : 'Show'} ${name}’s pages`} title={shown ? 'Hide pages' : 'Show pages'} onClick={onToggle}>
            <Icon name="chevron-down" size={15} strokeWidth={2} aria-hidden="true" />
          </SectionChevron>
        ) : (
          <SectionChevron ref={lineRef} $compact type="button" $open={menuOpen} $active={item.active} aria-expanded={menuOpen} aria-haspopup="true"
            aria-label={`${menuOpen ? 'Hide' : 'Show'} ${name}’s pages`} title={`${name}’s pages`} onClick={toggleMenu}>
            <i aria-hidden="true" />
          </SectionChevron>
        ))}
      </RowWrap>
      {expanded && (
        <ViewSlide $open={shown}>
          <ViewList id={listId} aria-label={`${name}’s pages`}>
            {views.map(v => (
              <li key={v.path}>
                <ViewBtn type="button" $active={v.active} aria-current={v.active ? 'page' : undefined} onClick={() => onView(v.path)}>
                  <IconCell><MaterialIcon $size={20} aria-hidden="true">{v.icon}</MaterialIcon></IconCell><span>{v.label}</span>
                </ViewBtn>
              </li>
            ))}
          </ViewList>
        </ViewSlide>
      )}
      {!expanded && menuOpen && menuAt && createPortal(
        <RailMenu ref={menuRef} aria-label={`${name}’s pages`} style={{ left: menuAt.left, top: menuAt.top }}>
          <p aria-hidden="true">{name}</p>
          <ul>
            {[{ label: `${name}’s page`, path: ASSISTANT_PAGE, icon: 'auto_awesome', active: false }, ...views].map(v => (
              <li key={v.path}>
                <RailMenuItem type="button" $active={v.active} aria-current={v.active ? 'page' : undefined}
                  onClick={() => { setMenuOpen(false); onView(v.path); }}>
                  <MaterialIcon $size={20} aria-hidden="true">{v.icon}</MaterialIcon><span>{v.label}</span>
                </RailMenuItem>
              </li>
            ))}
          </ul>
        </RailMenu>,
        document.body,
      )}
    </Section>
  );
}
