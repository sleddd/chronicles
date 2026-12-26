import { describe, it, expect, vi } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { JournalTemplate, SidePanel, EditorPanel } from '@/components/templates/JournalTemplate';
import { renderWithTheme } from '../testUtils';

vi.mock('@/stores/uiStore', () => ({
  useUIStore: vi.fn((selector: (s: any) => any) =>
    selector({ backgroundImage: '' })
  ),
}));

describe('JournalTemplate', () => {
  it('renders sidePanel and editorPanel slots', () => {
    renderWithTheme(
      <JournalTemplate
        sidePanel={<div data-testid="side">Side panel</div>}
        editorPanel={<div data-testid="editor">Editor panel</div>}
      />
    );
    expect(screen.getByTestId('side')).toBeInTheDocument();
    expect(screen.getByTestId('editor')).toBeInTheDocument();
  });

  it('renders both panels side by side in a flex container', () => {
    const { container } = renderWithTheme(
      <JournalTemplate
        sidePanel={<div>Side</div>}
        editorPanel={<div>Editor</div>}
      />
    );
    const contentArea = container.firstChild as HTMLElement;
    const styles = window.getComputedStyle(contentArea);
    expect(styles.display).toBe('flex');
  });
});

describe('SidePanel', () => {
  it('renders children', () => {
    renderWithTheme(
      <SidePanel>
        <div data-testid="side-child">List items</div>
      </SidePanel>
    );
    expect(screen.getByTestId('side-child')).toBeInTheDocument();
  });

  it('starts folded, opens and folds from its button, and is remembered', () => {
    localStorage.removeItem('journal-list-open-v1');
    const list = () => window.getComputedStyle(screen.getByTestId('list').parentElement!).display;
    const { unmount } = renderWithTheme(<SidePanel><div data-testid="list">List items</div></SidePanel>);
    expect(list()).toBe('none');
    fireEvent.click(screen.getByRole('button', { name: 'Show the entry list' }));
    expect(list()).toBe('contents');
    unmount();
    renderWithTheme(<SidePanel><div data-testid="list">List items</div></SidePanel>);
    expect(list()).toBe('contents');
    fireEvent.click(screen.getByRole('button', { name: 'Hide the entry list' }));
    expect(list()).toBe('none');
  });

  it('accepts hiddenMobile prop without crashing', () => {
    renderWithTheme(
      <SidePanel hiddenMobile>
        <div data-testid="hidden-side">Content</div>
      </SidePanel>
    );
    expect(screen.getByTestId('hidden-side')).toBeInTheDocument();
  });
});

describe('EditorPanel', () => {
  it('renders children', () => {
    renderWithTheme(
      <EditorPanel>
        <div data-testid="editor-child">Editor content</div>
      </EditorPanel>
    );
    expect(screen.getByTestId('editor-child')).toBeInTheDocument();
  });

  it('accepts visibleMobile prop without crashing', () => {
    renderWithTheme(
      <EditorPanel visibleMobile>
        <div data-testid="visible-editor">Content</div>
      </EditorPanel>
    );
    expect(screen.getByTestId('visible-editor')).toBeInTheDocument();
  });
});

describe('JournalTemplate back caret (phones/tablets, entry open)', () => {
  it('shows a back caret before the title when onBack is given, and calls it', () => {
    const onBack = vi.fn();
    renderWithTheme(<JournalTemplate sidePanel={<div />} editorPanel={<div />} onBack={onBack} />);
    // display:none on desktop widths (jsdom), so include hidden elements
    fireEvent.click(screen.getByText('Entry list'));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('has no back caret (and no "Entries" bar) without onBack', () => {
    renderWithTheme(<JournalTemplate sidePanel={<div />} editorPanel={<div />} />);
    expect(screen.queryByText('Entry list')).not.toBeInTheDocument();
    expect(screen.queryByText('Entries')).not.toBeInTheDocument();
  });
});
