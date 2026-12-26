import { useLocation, useNavigate } from 'react-router-dom';
import { SectionTabBar, SectionTab } from '../../styles/sectionTabs.js';
import { useEntriesStore } from '../../stores/entriesStore.js';
import { planningViews, isViewActive } from '../../utils/sectionViews.js';

const Bar = SectionTabBar;
const TabBtn = SectionTab;

export function PlanningTabBar() {
  const location = useLocation();
  const navigate = useNavigate();
  const ff = useEntriesStore(s => s.featureFlags) ?? {};

  return (
    <Bar aria-label="Planning sections">
      {planningViews(ff).map((t) => {
        // Todos is a view of the Tasks tab (its Show pill), reached at /goals/todos
        const isActive = isViewActive(t.path, location.pathname);
        return (
          <TabBtn
            key={t.path}
            $active={isActive}
            aria-current={isActive ? 'page' : undefined}
            onClick={() => navigate(t.path)}
          >
            {t.label}
          </TabBtn>
        );
      })}
    </Bar>
  );
}
