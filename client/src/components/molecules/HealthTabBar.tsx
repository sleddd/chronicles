import { useLocation, useNavigate } from 'react-router-dom';
import { SectionTabBar, SectionTab } from '../../styles/sectionTabs.js';
import { useEntriesStore } from '../../stores/entriesStore.js';
import { healthViews, isViewActive } from '../../utils/sectionViews.js';
import { useHasAppleHealth } from '../../hooks/useHasAppleHealth.js';

const Bar = SectionTabBar;
const TabBtn = SectionTab;

export function HealthTabBar() {
  const location = useLocation();
  const navigate = useNavigate();
  const ff = useEntriesStore(s => s.featureFlags);

  // Apple Health's tab only inside Smith with Apple Health, or once the account has its days
  const appleHealth = useHasAppleHealth();
  const tabs = healthViews(ff, { appleHealth });

  return (
    <Bar aria-label="Health sections">
      {tabs.map((t) => {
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
