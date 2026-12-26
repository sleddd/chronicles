import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import styled from 'styled-components';
import { MaterialIcon } from '../../atoms/MaterialIcon.js';
import { useEntriesStore } from '../../../stores/entriesStore.js';
import { toDateStr } from '../../../utils/dateUtils.js';
import { MENU_SLOTS, menuDays } from '../../../utils/kitchen.js';
import { HeadTitle, Row, SectionHead } from '../dashboard/cardParts.js';

/* On the menu: a day's meals from the Menu Plan (the dashboard's card, and the Eat tab's foot) */

const MealRow = styled(Row)`
  span:first-child { width: 120px; flex: none; font-size: 14px; color: var(--text-muted); }
`;

/** `day`: the day whose menu shows (today without one) */
export function TodayMenu({ day }: { day?: string } = {}) {
  const navigate = useNavigate();
  const entries = useEntriesStore(s => s.decryptedEntries);
  const allTopics = useEntriesStore(s => s.allTopics);
  const today = day ?? toDateStr(new Date());
  const plan = useMemo(() => menuDays(entries, allTopics.find(topic => topic.name.toLowerCase() === 'menu plan')?.id).get(today), [entries, allTopics, today]);
  return (
    <section aria-label="On the menu">
      <SectionHead><HeadTitle><MaterialIcon $size={24} aria-hidden="true">restaurant</MaterialIcon><h2>On the menu</h2></HeadTitle><button type="button" onClick={() => navigate('/menu')}>Week</button></SectionHead>
      {MENU_SLOTS.filter(s => s.key !== 'snack' || plan?.snack?.mealName || plan?.snack?.recipeName).map(s => {
        const slot = plan?.[s.key];
        const name = (slot?.mealName || slot?.recipeName || '').trim();
        return (
          <MealRow key={s.key}>
            <span>{s.label}</span>
            <span style={name ? undefined : { color: 'var(--text-hint)' }}>{name || 'Nothing planned'}</span>
          </MealRow>
        );
      })}
    </section>
  );
}
