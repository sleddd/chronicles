import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { ChatOrb, expressionFromCue } from '@/components/atoms/ChatOrb';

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
    const { container } = render(<ChatOrb mode="idle" size={44} />);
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
