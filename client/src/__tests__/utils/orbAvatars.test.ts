import { describe, it, expect } from 'vitest';
import { ORB_LOOKS, STANDARD_ORB, DEFAULT_LOOK, orbLook, orbArtUrl, hasCheeks } from '@/utils/orbAvatars';

describe('orbAvatars', () => {
  it('has the AI app\'s twelve looks, Round first', () => {
    expect(ORB_LOOKS).toHaveLength(12);
    expect(ORB_LOOKS.slice(0, 6).every(l => l.form === 'sphere')).toBe(true);
    expect(ORB_LOOKS[0].id).toBe(STANDARD_ORB);
    expect(new Set(ORB_LOOKS.map(l => l.id)).size).toBe(12);
  });

  it('falls back to the default look, Familiar · Shaped', () => {
    expect(orbLook(null).id).toBe(DEFAULT_LOOK);
    expect(orbLook('made_up').id).toBe(DEFAULT_LOOK);
    expect(DEFAULT_LOOK).toBe('familiar_sculpted');
    expect(orbLook('wry_sculpted').title).toBe('Wry');
  });

  it('has a picture for every look but the drawn one', () => {
    expect(orbArtUrl(orbLook(STANDARD_ORB))).toBeNull();
    for (const l of ORB_LOOKS.filter(x => x.id !== STANDARD_ORB)) expect(orbArtUrl(l)).toBeTruthy();
  });

  it('keeps the AI app\'s sizes and faces', () => {
    const refined = orbLook('refined_sculpted');
    expect(refined.frame!.h).toBeCloseTo(282 / 212 * 0.86, 5);
    expect(refined.faceOffset).toEqual({ x: -0.02, y: 0.2 });
    expect(orbLook('familiar_sculpted').face).toBe('ovalsWithCheeks');
    expect(hasCheeks(orbLook('analytical_sphere').face)).toBe(false);
  });
});
