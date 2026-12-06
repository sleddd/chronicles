import { useMemo, useState } from 'react';
import { PillButton } from '../components/atoms/PillButton.js';
import styled from 'styled-components';
import { ContentTemplate } from '../components/templates/ContentTemplate.js';
import { Spinner } from '../components/atoms/Spinner.js';
import { KITCHEN_TITLE, MealsTabBar } from '../components/molecules/MealsTabBar.js';
import { FilterTabs } from '../components/molecules/FilterTabs.js';
import { EntryTableList } from '../components/organisms/EntryTableList.js';
import { SHOPPING_COLUMNS } from '../components/organisms/kitchenTables.js';
import { useNewEntryInJournal } from '../hooks/useOpenInJournal.js';
import { useEntriesStore } from '../stores/entriesStore.js';
import { useInitializeData } from '../hooks/useInitializeData.js';
import type { ShoppingItem } from '../types/fields.js';
import { TopBarAction } from '../components/organisms/TopBarAction.js';
import { topicEntries } from '../utils/topicIndex.js';

/* ── Layout (mirrors HealthView) ── */

const Page = styled.div`
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow-y: auto;
`;

const Inner = styled.div`
  width: 100%;
  max-width: 1150px;
  margin: 0 auto;
  padding: 0 24px 64px;
  @media (max-width: 768px) { padding: 0 16px 48px; }
`;

const Head = styled.div`
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  padding: 53px 0 28px; /* room under the title before the tabs */
`;

/* The page's name — hidden on phones and tablets, where the top bar shows it (GlobalStyle) */
const Title = styled.h1.attrs({ className: 'view-title' })`
  font-family: var(--font-display);
  font-size: 44px;
  font-weight: 200;
  line-height: 1;
  color: var(--text-primary);
  margin: 0;
  @media (max-width: 480px) { font-size: 34px; }
`;

const TabsRow = styled.div`
  margin: 0;
`;

const SubTabs = styled.div`
  padding: 24px 0 4px; /* room between the section tabs and the sub-sub tabs */
`;


/** A shopping list has no line under its name (its items are the Items count) */
const noNote = () => undefined;

/* ── Tabs ── */

const TABS = [
  { value: 'current' as const, label: 'Current' },
  { value: 'completed' as const, label: 'Completed' },
];
type Tab = 'current' | 'completed';

/* ── ShoppingListsView ── */

export function ShoppingListsView() {
  const { isReady, isLoading } = useInitializeData();
  const entries   = useEntriesStore(s => s.decryptedEntries);
  const allTopics = useEntriesStore(s => s.allTopics);

  const [tab, setTab] = useState<Tab>('current');
  const newEntry = useNewEntryInJournal();


  const shoppingListTopic = useMemo(
    () => allTopics.find(t => t.name.toLowerCase() === 'shopping list'),
    [allTopics]
  );

  const lists = useMemo(() => {
    if (!shoppingListTopic) return [];
    return topicEntries(entries, shoppingListTopic.id)
      .map(e => {
        const meta = e.metadata as Record<string, unknown>;
        const cf   = meta?._customFields as Record<string, unknown> | undefined;
        const items = (cf?.items as ShoppingItem[]) || [];
        const completed = items.length > 0 && items.every(i => i.checked);
        return { entry: e, completed };
      })
      .sort((a, b) => new Date(b.entry.createdAt).getTime() - new Date(a.entry.createdAt).getTime());
  }, [entries, shoppingListTopic]);

  const visibleEntries = useMemo(
    () => lists.filter(l => tab === 'completed' ? l.completed : !l.completed).map(l => l.entry),
    [lists, tab]
  );


  if (isLoading || !isReady) return (
    <ContentTemplate surface="canvas">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 1 }}>
        <Spinner size={40} />
      </div>
    </ContentTemplate>
  );

  return (
    <ContentTemplate surface="canvas">
      <Page>
        <Inner>
          <Head>
            <Title>{KITCHEN_TITLE}</Title>
            {shoppingListTopic && (
              <TopBarAction>
                <PillButton type="button" $variant="solid" onClick={() => shoppingListTopic && newEntry(shoppingListTopic.id)}>
                  New list
                </PillButton>
              </TopBarAction>
            )}
          </Head>

          <TabsRow><MealsTabBar /></TabsRow>

          <SubTabs>
            <FilterTabs options={TABS} active={tab} onChange={v => setTab(v as Tab)} flush bordered={false} />
          </SubTabs>


          {/* The topic page's table: the list's name, its item count and the date */}
          <EntryTableList label="Shopping lists" firstColumn="List" entries={visibleEntries} columns={SHOPPING_COLUMNS}
            noteOf={noNote} prefsKey="shopping-list-v1"
            emptyMessage={tab === 'completed' ? 'No completed lists yet.' : 'No current shopping lists. Use “New list” above to start one.'} />
        </Inner>
      </Page>
    </ContentTemplate>
  );
}
