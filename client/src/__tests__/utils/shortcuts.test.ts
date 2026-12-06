import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { shortcutCatalog, VIEW_ICONS } from '../../utils/shortcuts.js';
import { healthViews, PLANNING_VIEWS, KITCHEN_VIEWS, FINANCE_VIEWS } from '../../utils/sectionViews.js';

const SUBSET = new Set(
  fs.readFileSync(path.join(__dirname, '../../assets/fonts/material-symbols-icons.txt'), 'utf8')
    .split('\n').map(l => l.trim()).filter(Boolean),
);

describe('shortcut icons', () => {
  it('gives every view and sub view its own icon, from the bundled icon font', () => {
    const nav = [
      { label: 'Health', icon: 'health_and_safety', path: '/health', views: healthViews({}) },
      { label: 'Planning', icon: 'flag', path: '/goals/overview', views: PLANNING_VIEWS },
      { label: 'Kitchen', icon: 'restaurant', path: '/kitchen', views: KITCHEN_VIEWS },
      { label: 'Finance', icon: 'attach_money', path: '/finance', views: FINANCE_VIEWS },
    ];
    const catalog = shortcutCatalog(nav, []);
    for (const s of catalog.filter(c => c.group !== 'Pages')) {
      expect(VIEW_ICONS[s.path] ?? (s.group === 'Inspiration' ? s.icon : undefined), s.path).toBeTruthy();
      expect(SUBSET.has(s.icon), `${s.path}: ${s.icon} is not in the icon subset`).toBe(true);
    }
  });

  it("shows a topic's own icon on its shortcut", () => {
    const catalog = shortcutCatalog([], [{ id: 7, name: 'Books', icon: 'book' }], icon => (icon === 'book' ? 'menu_book' : 'book_2'));
    expect(catalog.find(s => s.path === '/topics/7')?.icon).toBe('menu_book');
  });
});
