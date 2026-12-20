import { describe, it, expect } from 'vitest';
import { decideLink } from '../../utils/nativeLinks.js';

const page = 'smith://app/settings';

describe('decideLink (inside Smith)', () => {
  it('sends other sites, mail and phone numbers to the system', () => {
    expect(decideLink('https://988lifeline.org', '_blank', page)).toEqual({ kind: 'outside', url: 'https://988lifeline.org/' });
    expect(decideLink('https://example.com/a?b=1', null, page)).toEqual({ kind: 'outside', url: 'https://example.com/a?b=1' });
    expect(decideLink('mailto:support@mydailychronicles.com', null, page)).toEqual({ kind: 'outside', url: 'mailto:support@mydailychronicles.com' });
    expect(decideLink('tel:988', null, page)).toEqual({ kind: 'outside', url: 'tel:988' });
  });

  it('opens the app’s own pages in place when they would open a new tab', () => {
    expect(decideLink('/health-privacy', '_blank', page)).toEqual({ kind: 'inside', path: '/health-privacy' });
    expect(decideLink('smith://app/terms#ai', '_blank', page)).toEqual({ kind: 'inside', path: '/terms#ai' });
  });

  it('leaves ordinary in-app links, anchors, files and scripts alone', () => {
    expect(decideLink('/journal', null, page)).toBeNull();
    expect(decideLink('/journal', '_self', page)).toBeNull();
    expect(decideLink('#section', '_blank', page)).toBeNull();
    expect(decideLink('blob:smith://app/1234', '_blank', page)).toBeNull();
    expect(decideLink('data:text/plain,hi', '_blank', page)).toBeNull();
    expect(decideLink('javascript:alert(1)', '_blank', page)).toBeNull();
    expect(decideLink(null, '_blank', page)).toBeNull();
  });

  it('treats another host on the app scheme as not the app', () => {
    expect(decideLink('smith://other/x', '_blank', page)).toBeNull();
  });
});
