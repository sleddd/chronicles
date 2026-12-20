import { useNavigate } from 'react-router-dom';
import styled from 'styled-components';
import { ContentTemplate } from '../components/templates/ContentTemplate.js';
import { SettingsGroup } from '../components/molecules/SettingsGroup.js';
import { Page, Inner, Head, Title } from '../components/molecules/HistoryKit.js';
import { MaterialIcon } from '../components/atoms/MaterialIcon.js';
import { Icon } from '../components/atoms/core/Icon.jsx';
import { ASSISTANT_SETTINGS_PATH } from '../components/organisms/AssistantHeader.js';
import { useAssistantName } from '../stores/assistantStore.js';
import { useMenuItems, type NavItem } from '../hooks/useNavItems.js';
import { useSignOut } from '../hooks/useSignOut.js';

/* More: every part of the app as a list, for Smith's iPhone tab bar (Home, Journal, the
   assistant, More). The same destinations as the phone menu and the desktop rail, in the same
   order with the same icons and the same rules for what shows (useMenuItems): a section with
   views is a group of its views under its name; the pages of their own sit together; Settings
   and Sign out last. It works in a browser too. */

const List = styled.div`
  max-width: 720px;
  padding-top: 8px;
`;

const Row = styled.button<{ $active?: boolean; $quiet?: boolean }>`
  display: flex;
  align-items: center;
  gap: 18px;
  width: 100%;
  min-height: 52px;
  padding: 0 16px 0 18px;
  border: none;
  background: transparent;
  font-family: var(--font-sans);
  font-size: 16px;
  font-weight: ${({ $active }) => ($active ? 400 : 300)};
  color: ${({ $quiet }) => ($quiet ? 'var(--text-muted)' : 'var(--text-primary)')};
  text-align: left;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  & > span:nth-child(2) { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  & > svg { flex: none; color: var(--text-muted); }
  @media (hover: hover) { &:hover { background: var(--bg-row-hover); } }
  &:active { background: var(--bg-row-hover); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
`;

interface Destination { key: string; label: string; icon: string; path: string; active: boolean }

/** The list's groups: a section with views is its own group, under its name; the items without
 *  views next to each other make an untitled group, in nav order */
export function moreGroups(items: NavItem[]): { key: string; label?: string; rows: Destination[] }[] {
  const groups: { key: string; label?: string; rows: Destination[] }[] = [];
  for (const item of items) {
    if (item.views?.length) {
      groups.push({
        key: item.key,
        label: item.label,
        rows: item.views.map(view => ({ key: view.path, label: view.label, icon: view.icon, path: view.path, active: view.active })),
      });
      continue;
    }
    const row = { key: item.key, label: item.label, icon: item.icon, path: item.path, active: item.active };
    const last = groups[groups.length - 1];
    if (last && last.label === undefined) last.rows.push(row);
    else groups.push({ key: item.key, rows: [row] });
  }
  return groups;
}

export function MoreView() {
  const navigate = useNavigate();
  const signOut = useSignOut();
  const { main, settings } = useMenuItems();
  const assistantName = useAssistantName();

  const row = (destination: Destination) => (
    <Row key={destination.key} type="button" $active={destination.active} aria-current={destination.active ? 'page' : undefined}
      onClick={() => navigate(destination.path)}>
      <MaterialIcon $size={22} aria-hidden="true">{destination.icon}</MaterialIcon>
      <span>{destination.label}</span>
      <Icon name="chevron-right" size={18} aria-hidden="true" />
    </Row>
  );

  return (
    <ContentTemplate>
      <Page>
        <Inner>
          <Head>
            <Title>More</Title>
          </Head>
          <List>
            {/* The assistant: its page, and its settings */}
            <SettingsGroup label={assistantName}>
              {row({ key: 'assistant', label: assistantName, icon: 'auto_awesome', path: '/assistant', active: false })}
              {row({ key: 'assistant-settings', label: `${assistantName} settings`, icon: 'tune', path: ASSISTANT_SETTINGS_PATH, active: false })}
            </SettingsGroup>
            {moreGroups(main).map(group => (
              <SettingsGroup key={group.key} label={group.label}>
                {group.rows.map(row)}
              </SettingsGroup>
            ))}
            <SettingsGroup>
              {settings && row(settings)}
              <Row type="button" $quiet onClick={() => void signOut()}>
                <MaterialIcon $size={22} aria-hidden="true">logout</MaterialIcon>
                <span>Sign out</span>
              </Row>
            </SettingsGroup>
          </List>
        </Inner>
      </Page>
    </ContentTemplate>
  );
}
