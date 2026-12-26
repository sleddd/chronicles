import { Fragment } from 'react';
import { useNavigate } from 'react-router-dom';
import styled from 'styled-components';
import { ContentTemplate } from '../components/templates/ContentTemplate.js';
import { SettingsGroup } from '../components/molecules/SettingsGroup.js';
import { Page, Inner, Head, Title } from '../components/molecules/HistoryKit.js';
import { MaterialIcon } from '../components/atoms/MaterialIcon.js';
import { Icon } from '../components/atoms/core/Icon.jsx';
import { useAssistantName } from '../stores/assistantStore.js';
import { useRailGroups, type RailItem } from '../hooks/useRailGroups.js';
import { useSignOut } from '../hooks/useSignOut.js';

/* More: every part of the app as a list (the phone tab bar's last tab), laid out as the desktop
   sidebar is — Today and Calendar, then the groups Journal, Plan, Life and Settings, from the same
   hook (useRailGroups) — so it lists the same things in the same order. A section's pages sit under
   its row. Sign out last. */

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

/* A section's own pages under its row (Health's tabs, the assistant's other pages): a step in, a step smaller */
const SubRow = styled(Row)`
  min-height: 46px;
  padding-left: 58px;
  font-size: 15px;
  color: var(--text-secondary);
`;

export function MoreView() {
  const navigate = useNavigate();
  const signOut = useSignOut();
  // The desktop sidebar's own layout: Today and Calendar, then Journal, Plan, Life and Settings
  const { top, groups } = useRailGroups();
  const assistantName = useAssistantName();

  const row = (destination: Destination) => (
    <Row key={destination.key} type="button" $active={destination.active} aria-current={destination.active ? 'page' : undefined}
      onClick={() => navigate(destination.path)}>
      <MaterialIcon $size={22} aria-hidden="true">{destination.icon}</MaterialIcon>
      <span>{destination.label}</span>
      <Icon name="chevron-right" size={18} aria-hidden="true" />
    </Row>
  );
  // A section (Health, Kitchen, Finance, the assistant's settings): its row, then its pages under it
  const item = (it: RailItem) => (
    <Fragment key={it.key}>
      {row(it)}
      {it.views?.map(view => (
        <SubRow key={view.path} type="button" $active={view.active} aria-current={view.active ? 'page' : undefined} onClick={() => navigate(view.path)}>
          <span style={{ flex: 'none', width: 0 }} />
          <span>{view.label}</span>
          <Icon name="chevron-right" size={16} aria-hidden="true" />
        </SubRow>
      ))}
    </Fragment>
  );

  return (
    <ContentTemplate>
      <Page>
        <Inner>
          <Head>
            <Title>More</Title>
          </Head>
          <List>
            <SettingsGroup>{top.map(item)}</SettingsGroup>
            {groups.map(group => (
              <SettingsGroup key={group.key} label={group.label}>
                {group.items.map(item)}
                {/* The assistant's own page sits with its settings */}
                {group.key === 'settings' && group.items.some(it => it.key === 'sam-settings')
                  && row({ key: 'assistant', label: assistantName, icon: 'auto_awesome', path: '/assistant', active: false })}
              </SettingsGroup>
            ))}
            <SettingsGroup>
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
