import { describe, it, expect } from 'vitest';
import { vivid } from '../../styles/accent.js';

const rgb = (s: string) => s.match(/\d+/g)!.map(Number);

describe('vivid (the logo ring’s bright end)', () => {
  it('keeps a pink accent pink: red and blue above green', () => {
    for (const pink of ['#c482ad', '#d9849a', '#d99ab2']) {
      const [r, g, b] = rgb(vivid(pink));
      expect(r).toBeGreaterThan(g);
      expect(b).toBeGreaterThan(g);
    }
  });
  it('keeps Classic teal aqua', () => {
    const [r, g, b] = rgb(vivid('#34a5a2'));
    expect(g).toBeGreaterThan(r);
    expect(b).toBeGreaterThan(r);
  });
});
