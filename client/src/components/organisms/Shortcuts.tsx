import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import styled from 'styled-components';
import { useNavItems } from '../../hooks/useNavItems.js';
import { useEntriesStore } from '../../stores/entriesStore.js';
import { WidgetHead } from '../../styles/widgetHead.js';
import { ICON_MAP } from '../molecules/IconPicker.js';
import { MAX_SHORTCUTS, addableShortcuts, chipLabels, cleanShortcuts, shortcutCatalog, shownShortcuts } from '../../utils/shortcuts.js';

/* The home dashboard's Shortcuts card: tiles to the pages you use most. A tile opens its page;
   Edit shows a × on each and a "+ Add a shortcut" picker (every nav page, its views and each
   topic). Saved as paths in dashboardConfig.shortcuts by the dashboard. */

/* Icon-only tiles, as many across as fit: each a filled square with the page's icon in the accent;
   the name is the tile's tooltip and accessible name */
const Chips = styled.div`
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(64px, 1fr));
  gap: 12px;
`;

const Pill = styled.span`
  position: relative;
  display: flex;
  min-width: 0;
  border-radius: 12px;
  background: var(--bg-tile);
  /* Dark: the tiles' colour, stated outright (--bg-tile) */
  html[data-theme='dark'] & { background: var(--bg-tile); }
  transition: box-shadow 120ms;
  &:hover, &:focus-within { box-shadow: 0 0 0 1px var(--color-accent-line); }
`;

const Go = styled.button`
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  min-height: 64px;
  padding: 10px;
  border: none;
  border-radius: 12px;
  background: transparent;
  font-family: var(--font-sans);
  font-size: 15px;
  line-height: 1.25;
  text-align: center;
  color: var(--text-primary);
  cursor: pointer;
  & > span { font-size: 26px; color: var(--color-accent-soft); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
`;

const Glyph = styled.span`
  font-family: 'Material Symbols Outlined';
  font-weight: 300; /* = the wght below (Safari draws the variable font at the CSS weight) */
  font-style: normal;
  font-size: 18px;
  line-height: 1;
  letter-spacing: normal;
  text-transform: none;
  white-space: nowrap;
  -webkit-font-feature-settings: 'liga';
  -webkit-font-smoothing: antialiased;
  font-variation-settings: 'FILL' 0, 'wght' 300, 'GRAD' 0, 'opsz' 24;
`;

/* Edit: a × in the tile's top-right corner */
const Remove = styled.button`
  position: absolute;
  top: 2px;
  right: 2px;
  display: inline-grid;
  place-items: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: var(--text-muted);
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
  &:hover { color: var(--color-danger, var(--text-primary)); }
  &:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
`;

/* "+ Add a shortcut": a dashed tile with the real <select> invisible over it */
const Add = styled.label`
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 64px;
  padding: 0;
  border-radius: 12px;
  border: 1px dashed var(--border-dashed, var(--border-card));
  font-family: var(--font-sans);
  font-size: 14px;
  color: var(--text-muted);
  cursor: pointer;
  &:hover, &:focus-within { border-color: var(--color-accent-line); color: var(--color-accent-soft); }
  select { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; font-size: 16px; }
`;

const EditBtn = styled.button`
  padding: 0;
  border: none;
  background: none;
  cursor: pointer;
  transition: color 120ms;
  &:hover { color: var(--color-accent-link); }
`;

const Note = styled.p`
  margin: 0 0 14px;
  font-family: var(--font-sans);
  font-size: 14px;
  color: var(--text-muted);
`;

export function Shortcuts({ links, onChange }: { links: string[] | undefined; onChange: (next: string[]) => void }) {
  const navigate = useNavigate();
  const nav = useNavItems();
  const topics = useEntriesStore(s => s.allTopics);
  // The assistant is offered as its page, as before (its nav drop-down lists the page's tabs)
  const catalog = useMemo(() => shortcutCatalog(nav.map(item => (item.assistant ? { ...item, views: undefined } : item)), topics,
    icon => (icon && ICON_MAP[icon]) || 'book_2'), [nav, topics]);
  const saved = useMemo(() => cleanShortcuts(links), [links]);
  const shown = useMemo(() => shownShortcuts(saved, catalog), [saved, catalog]);
  const names = useMemo(() => chipLabels(shown), [shown]);
  const addable = useMemo(() => addableShortcuts(saved, catalog), [saved, catalog]);
  const [editing, setEditing] = useState(false);
  // With nothing pinned yet, the picker shows straight away
  const picking = editing || shown.length === 0;

  const add = (path: string) => { if (path && saved.length < MAX_SHORTCUTS) onChange([...saved, path]); };
  const remove = (path: string) => onChange(saved.filter(p => p !== path));

  return (
    <section aria-label="Shortcuts" style={{ containerType: 'inline-size' }}>
      <WidgetHead>
        <div className="title">
          <Glyph aria-hidden="true" style={{ fontSize: 24 }}>stacks</Glyph>
          <h2>Shortcuts</h2>
        </div>
        {shown.length > 0 && (
          <EditBtn type="button" className="aside" aria-pressed={editing} onClick={() => setEditing(e => !e)}>{editing ? 'Done' : 'Edit'}</EditBtn>
        )}
      </WidgetHead>
      {shown.length === 0 && <Note>Pin the pages you use most for one tap.</Note>}
      <Chips data-editing={editing || undefined}>
        {shown.map(s => (
          <Pill key={s.path}>
            <Go type="button" aria-label={names.get(s.path) ?? s.label} title={names.get(s.path) ?? s.label} onClick={() => navigate(s.path)}>
              <Glyph aria-hidden="true">{s.icon}</Glyph>
            </Go>
            {editing && <Remove type="button" aria-label={`Remove ${names.get(s.path) ?? s.label}`} onClick={() => remove(s.path)}>×</Remove>}
          </Pill>
        ))}
        {picking && saved.length < MAX_SHORTCUTS && addable.length > 0 && (
          <Add>
            <span aria-hidden="true" title="Add a shortcut" style={{ fontSize: 22 }}>+</span>
            <select aria-label="Add a shortcut" value="" onChange={e => add(e.target.value)}>
              <option value="" disabled>Add a shortcut…</option>
              {addable.map(g => (
                <optgroup key={g.group} label={g.group}>
                  {g.items.map(s => <option key={s.path} value={s.path}>{s.label}</option>)}
                </optgroup>
              ))}
            </select>
          </Add>
        )}
      </Chips>
    </section>
  );
}
