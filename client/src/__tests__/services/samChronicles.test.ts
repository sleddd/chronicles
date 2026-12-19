import { describe, it, expect, vi, afterEach } from 'vitest';
import { createChroniclesReader, visionText } from '@/services/samChronicles';
import { loadAiPrivacy, clearAiPrivacy, DEFAULT_AI_PRIVACY } from '@/services/aiPrivacy';

const config = {
  added: ['Creativity'],
  hidden: ['Home'],
  vision: 'A calm,  creative life near the sea.',
  areas: {
    health: { vision: 'Strong enough to hike every weekend.' },
    creativity: { vision: 'Finish the novel.' },
    home: { vision: 'Hidden area — never sent.' },
    career: { photo: 'mountains' },
  },
  areaOrder: ['creativity', 'health'],
};

afterEach(() => clearAiPrivacy());

describe('their vision, for Sam', () => {
  it('the overall vision, then each area’s in the Planning dashboard’s order; hidden areas and empty ones left out', () => {
    expect(visionText(config)).toBe([
      'Their vision: A calm, creative life near the sea.',
      'Areas of life:\n- Creativity: Finish the novel.\n- Health: Strong enough to hike every weekend.',
    ].join('\n\n'));
  });

  it('nothing written: ""', () => {
    expect(visionText({ added: [], hidden: [] })).toBe('');
    expect(visionText(undefined)).toBe('');
  });

  it('reads the goalCategories setting when “Your vision and goal categories” is shared', async () => {
    loadAiPrivacy(undefined, DEFAULT_AI_PRIVACY, false);
    const readSetting = vi.fn(async () => config);
    const reader = createChroniclesReader({ readSetting });
    expect(await reader.vision!()).toContain('Their vision: A calm, creative life near the sea.');
    expect(readSetting).toHaveBeenCalledWith('goalCategories');
  });

  it('hidden from AI: "" and the setting is never read', async () => {
    loadAiPrivacy(undefined, { ...DEFAULT_AI_PRIVACY, hiddenFeatures: ['vision'] }, false);
    const readSetting = vi.fn(async () => config);
    expect(await createChroniclesReader({ readSetting }).vision!()).toBe('');
    expect(readSetting).not.toHaveBeenCalled();
  });

  it('before the Don’t share with AI choices are read: "" (everything counts as hidden)', async () => {
    const readSetting = vi.fn(async () => config);
    expect(await createChroniclesReader({ readSetting }).vision!()).toBe('');
    expect(readSetting).not.toHaveBeenCalled();
  });
});
