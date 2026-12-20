import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { ChatOrb, expressionFromCue } from '@/components/atoms/ChatOrb';
import { ORB_LOOKS, STANDARD_ORB, DEFAULT_LOOK } from '@/utils/orbAvatars';

describe('ChatOrb', () => {
  it('reads a cue in asterisks as a face', () => {
    expect(expressionFromCue('*laughs* That is wonderful.')).toBe('laugh');
    expect(expressionFromCue('Oh! *smiles warmly*')).toBe('smile');
    expect(expressionFromCue('*winks*')).toBe('wink');
    expect(expressionFromCue('*gasps*')).toBe('surprised');
    expect(expressionFromCue('No cue here.')).toBeNull();
    expect(expressionFromCue('*nods*')).toBeNull();
  });

  it('draws a body and two eyes, hidden from screen readers', () => {
    const { container } = render(<ChatOrb mode="idle" size={44} avatar={STANDARD_ORB} />);
    const svg = container.querySelector('svg')!;
    expect(svg.getAttribute('aria-hidden')).toBe('true');
    expect(svg.querySelectorAll('circle[r="50"]').length).toBe(2);
    expect(svg.querySelectorAll('path').length).toBe(0);
    expect(svg.querySelectorAll('rect').length).toBe(2);
  });

  // Half a second in: the laugh has eased in
  it('laughs while it giggles: happy arcs and an open mouth', () => {
    const { container } = render(<ChatOrb mode="idle" size={44} giggledAt={performance.now() - 500} />);
    expect(container.querySelectorAll('rect').length).toBe(0);
    expect(container.querySelectorAll('path[stroke]').length).toBe(2);
  });
});

describe('ChatOrb looks', () => {
  it('draws the default look, Familiar · Shaped, when no look (or an unknown one) is chosen', () => {
    for (const avatar of [null, 'nope']) {
      const { container, unmount } = render(<ChatOrb mode="idle" avatar={avatar} still />);
      expect(container.querySelector('image')?.getAttribute('href')).toContain(`orb_${DEFAULT_LOOK}`);
      unmount();
    }
  });

  it('draws a picture with its own face for every other look', () => {
    for (const look of ORB_LOOKS.filter(l => l.id !== STANDARD_ORB)) {
      const { container, unmount } = render(<ChatOrb mode="idle" avatar={look.id} still />);
      expect(container.querySelector('image')?.getAttribute('href')).toContain(`orb_${look.id}`);
      expect(container.querySelector('circle[r="50"]')).toBeNull();
      unmount();
    }
  });

  it('gives wry one raised brow, and expressive two', () => {
    const wry = render(<ChatOrb mode="idle" avatar="wry_sphere" still />);
    expect(wry.container.querySelectorAll('path[stroke="rgb(255, 204, 158)"]').length).toBe(1);
    wry.unmount();
    const big = render(<ChatOrb mode="idle" avatar="expressive_sphere" still />);
    // Two arched brows (the eyes are filled ellipses, not strokes)
    expect(big.container.querySelectorAll('path[stroke-linecap="round"]').length).toBe(2);
  });
});
