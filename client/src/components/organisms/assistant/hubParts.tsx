import type { ReactNode } from 'react';
import styled from 'styled-components';
import { Icon } from '../../atoms/core/Icon.jsx';
import type { IconName } from '../../atoms/core/Icon.jsx';
import { cardLabel } from '../../../styles/cardLabel.js';

/* The assistant's page as a hub (views/AssistantView.tsx, ./SamHub.tsx): groups of rows that each
   open a page of their own — an icon on a tinted tile, a name over a line about it, what is
   chosen now, and a chevron. One column, the page's whole width. */

export const HubColumn = styled.div`
  width: 100%;
`;

export const HubLabel = styled.h3`
  ${cardLabel}
  margin: 26px 4px 10px;
  &:first-child { margin-top: 0; }
`;

export const HubGroup = styled.div`
  border: 1px solid var(--border-subtle);
  border-radius: 14px;
  background: var(--bg-panel);
  overflow: hidden;
  & > * + * { border-top: 1px solid var(--border-subtle); }
`;

const RowButton = styled.button`
  display: flex;
  align-items: center;
  gap: 14px;
  width: 100%;
  min-height: 62px;
  padding: 10px 14px;
  border: none;
  background: transparent;
  font-family: var(--font-sans);
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  @media (hover: hover) { &:hover .hub-name { color: var(--color-accent-soft, var(--color-accent)); } }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
  .hub-text { flex: 1; min-width: 0; }
  .hub-name { display: block; font-size: 16px; font-weight: 600; }
  .hub-note { display: block; margin-top: 1px; font-size: 13px; line-height: 1.4; color: var(--text-muted); }
  .hub-value { flex: none; max-width: 40%; font-size: 14px; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .hub-chevron { flex: none; display: inline-flex; color: var(--text-muted); }
`;

export const HubTile = styled.span`
  flex: none;
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--color-accent) 14%, transparent);
  color: var(--color-accent-soft, var(--color-accent));
`;

/* A count or a word at a row's end, on a quiet pill */
export const HubBadge = styled.span`
  flex: none;
  min-width: 40px;
  padding: 4px 12px;
  border-radius: 999px;
  background: var(--bg-tile);
  font-family: var(--font-sans);
  font-size: 14px;
  font-weight: 600;
  text-align: center;
  color: var(--text-primary);
`;

export function HubRow({ icon, name, note, value, badge, onClick }: {
  icon?: IconName; name: string; note?: string; value?: ReactNode; badge?: ReactNode; onClick: () => void;
}) {
  return (
    <RowButton type="button" onClick={onClick}>
      {icon && <HubTile aria-hidden="true"><Icon name={icon} size={19} strokeWidth={1.8} /></HubTile>}
      <span className="hub-text">
        <span className="hub-name">{name}</span>
        {note && <span className="hub-note">{note}</span>}
      </span>
      {value && <span className="hub-value">{value}</span>}
      {badge !== undefined && badge !== null && <HubBadge>{badge}</HubBadge>}
      <span className="hub-chevron" aria-hidden="true"><Icon name="chevron-right" size={16} strokeWidth={1.8} /></span>
    </RowButton>
  );
}

/* A sub-page's way back ("‹ Sam", "‹ Settings") over its title */
export const BackLink = styled.button`
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin: 0 0 10px -4px;
  padding: 4px 6px 4px 0;
  border: none;
  background: none;
  font-family: var(--font-sans);
  font-size: 15px;
  font-weight: 500;
  color: var(--color-accent-soft, var(--color-accent));
  cursor: pointer;
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; border-radius: 6px; }
  /* On the background photo: white, like the page's title */
  html[data-wallpaper] & { color: #fff; text-shadow: 0 1px 2px rgba(0, 0, 0, 0.3); }
`;

export const SubTitle = styled.h2`
  margin: 0 0 22px;
  font-family: var(--font-display);
  font-size: 32px;
  font-weight: 300;
  line-height: 1.15;
  color: var(--text-primary);
  html[data-wallpaper] & { color: #fff; text-shadow: 0 1px 2px rgba(0, 0, 0, 0.3); }
`;

export const HubLink = styled.button`
  display: block;
  margin: 18px auto 0;
  padding: 6px 8px;
  border: none;
  background: none;
  font-family: var(--font-sans);
  font-size: 15px;
  font-weight: 500;
  color: var(--color-accent-soft, var(--color-accent));
  cursor: pointer;
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; border-radius: 6px; }
`;
