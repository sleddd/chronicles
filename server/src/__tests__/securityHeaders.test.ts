import { describe, it, expect, vi } from 'vitest';
import { securityHeaders } from '../middleware/security.js';

function createMockRes() {
  const headers: Record<string, string> = {};
  return {
    headers,
    setHeader: vi.fn((name: string, value: string) => {
      headers[name] = value;
    }),
  };
}

describe('securityHeaders middleware', () => {
  it('lets search engines index the landing and public pages only — the app, sign-in, shares and shelves get noindex', () => {
    for (const path of ['/share/abc', '/public-shelf/abc123', '/media', '/dashboard', '/journal', '/login', '/sign-up', '/goals/overview']) {
      const res = createMockRes() as any;
      securityHeaders({ path } as any, res, vi.fn());
      expect(res.headers['X-Robots-Tag']).toBe('noindex, nofollow');
    }
    for (const path of ['/', '/terms', '/health-privacy/', '/license', '/report-a-bug', '/robots.txt', '/sitemap.xml', '/assets/index-abc.js', '/api/auth/me']) {
      const res = createMockRes() as any;
      securityHeaders({ path } as any, res, vi.fn());
      expect(res.headers['X-Robots-Tag']).toBeUndefined();
    }
  });

  it('sets Content-Security-Policy header', () => {
    const req = {} as any;
    const res = createMockRes() as any;
    const next = vi.fn();

    securityHeaders(req, res, next);

    expect(res.setHeader).toHaveBeenCalledWith(
      'Content-Security-Policy',
      expect.stringContaining("default-src 'self'")
    );
    expect(res.headers['Content-Security-Policy']).toContain("script-src 'self'");
    expect(res.headers['Content-Security-Policy']).toContain("style-src 'self' 'unsafe-inline'");
    expect(res.headers['Content-Security-Policy']).toContain("img-src 'self' data: blob:");
    expect(res.headers['Content-Security-Policy']).toContain("connect-src 'self'");
    // Media cover catalogues — fixed hosts, no wildcard beyond their own CDNs
    const connect = res.headers['Content-Security-Policy'].match(/connect-src ([^;]+)/)![1];
    for (const host of ['https://openlibrary.org', 'https://covers.openlibrary.org', 'https://*.archive.org', 'https://itunes.apple.com', 'https://*.mzstatic.com', 'https://api.tvmaze.com', 'https://static.tvmaze.com', 'https://en.wikipedia.org', 'https://upload.wikimedia.org']) {
      expect(connect.split(' ')).toContain(host);
    }
    // The assistant's ElevenLabs voice (the person's own key)
    expect(connect.split(' ')).toContain('https://api.elevenlabs.io');
    expect(connect).not.toContain('*.amazonaws.com');
    // Google Calendar's API path only — never all of www.googleapis.com (Cloud Storage uploads)
    expect(connect.split(' ')).toContain('https://www.googleapis.com/calendar/v3/');
    expect(connect.split(' ')).not.toContain('https://www.googleapis.com');
    expect(res.headers['Content-Security-Policy']).toContain("frame-ancestors 'none'");
    expect(res.headers['Content-Security-Policy']).toContain("base-uri 'self'");
    expect(res.headers['Content-Security-Policy']).toContain("form-action 'self'");
    expect(res.headers['Content-Security-Policy']).toContain("object-src 'none'");
  });

  it('requires Trusted Types everywhere but the service worker (it loads Workbox with importScripts)', () => {
    for (const path of ['/journal', '/x.js', '/assets/index-abc.js', '/anything.mjs']) {
      const page = createMockRes() as any;
      securityHeaders({ path } as any, page, vi.fn());
      expect(page.headers['Content-Security-Policy']).toContain("require-trusted-types-for 'script'");
      expect(page.headers['Content-Security-Policy']).toContain('trusted-types default dompurify');
    }
    const sw = createMockRes() as any;
    securityHeaders({ path: '/sw.js' } as any, sw, vi.fn());
    expect(sw.headers['Content-Security-Policy']).not.toContain('trusted-types');
  });

  it('keeps API responses out of the browser cache, but not the app shell', () => {
    const api = createMockRes() as any;
    securityHeaders({ path: '/api/auth/me' } as any, api, vi.fn());
    expect(api.headers['Cache-Control']).toBe('no-store');

    const page = createMockRes() as any;
    securityHeaders({ path: '/journal' } as any, page, vi.fn());
    expect(page.headers['Cache-Control']).toBeUndefined();
  });

  it('allows Bedrock per region host, never every amazonaws.com host (e.g. S3 buckets)', () => {
    const res = createMockRes() as any;
    securityHeaders({} as any, res, vi.fn());
    const csp: string = res.headers['Content-Security-Policy'];

    expect(csp).not.toContain('*.amazonaws.com');
    expect(csp).toContain('https://bedrock-runtime.us-east-1.amazonaws.com');
    expect(csp).toContain('https://bedrock.eu-west-1.amazonaws.com');
  });

  it('sets X-Content-Type-Options to nosniff', () => {
    const req = {} as any;
    const res = createMockRes() as any;
    const next = vi.fn();

    securityHeaders(req, res, next);

    expect(res.setHeader).toHaveBeenCalledWith('X-Content-Type-Options', 'nosniff');
  });

  it('sets Strict-Transport-Security with preload', () => {
    const req = {} as any;
    const res = createMockRes() as any;
    const next = vi.fn();

    securityHeaders(req, res, next);

    const hsts = res.headers['Strict-Transport-Security'];
    expect(hsts).toContain('max-age=31536000');
    expect(hsts).toContain('includeSubDomains');
    expect(hsts).toContain('preload');
  });

  it('sets X-Frame-Options to DENY', () => {
    const req = {} as any;
    const res = createMockRes() as any;
    const next = vi.fn();

    securityHeaders(req, res, next);

    expect(res.setHeader).toHaveBeenCalledWith('X-Frame-Options', 'DENY');
  });

  it('sets Referrer-Policy to no-referrer', () => {
    const req = {} as any;
    const res = createMockRes() as any;
    const next = vi.fn();

    securityHeaders(req, res, next);

    expect(res.setHeader).toHaveBeenCalledWith('Referrer-Policy', 'no-referrer');
  });

  it('sets Permissions-Policy disabling unnecessary features', () => {
    const req = {} as any;
    const res = createMockRes() as any;
    const next = vi.fn();

    securityHeaders(req, res, next);

    const policy = res.headers['Permissions-Policy'];
    expect(policy).toContain('camera=()');
    // Microphone is limited to our own origin (voice dictation), never third parties
    expect(policy).toContain('microphone=(self)');
    expect(policy).toContain('geolocation=()');
    expect(policy).toContain('payment=()');
    expect(policy).toContain('usb=()');
    expect(policy).toContain('accelerometer=()');
    expect(policy).toContain('gyroscope=()');
    expect(policy).toContain('magnetometer=()');
  });

  it('calls next() after setting headers', () => {
    const req = {} as any;
    const res = createMockRes() as any;
    const next = vi.fn();

    securityHeaders(req, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledWith();
  });

  it('keeps other sites from holding this page\'s window', () => {
    const res = createMockRes() as any;
    securityHeaders({} as any, res, vi.fn());
    expect(res.setHeader).toHaveBeenCalledWith('Cross-Origin-Opener-Policy', 'same-origin');
  });

  it('sets all expected headers (7 total)', () => {
    const req = {} as any;
    const res = createMockRes() as any;
    const next = vi.fn();

    securityHeaders(req, res, next);

    expect(res.setHeader).toHaveBeenCalledTimes(7);
  });
});

describe('server config helpers', () => {
  it('CORS: CLIENT_URL when set, the Vite origin only in development, else none (fail closed)', async () => {
    const { corsOriginFor } = await import('../middleware/security.js');
    expect(corsOriginFor({ CLIENT_URL: 'https://app.example.com', NODE_ENV: 'production' })).toBe('https://app.example.com');
    expect(corsOriginFor({ NODE_ENV: 'development' })).toBe('http://localhost:5173');
    expect(corsOriginFor({ NODE_ENV: 'production' })).toBe(false);
    expect(corsOriginFor({})).toBe(false);
  });

  it('trust proxy: one hop everywhere but development unless TRUST_PROXY says otherwise', async () => {
    const { trustProxySetting } = await import('../middleware/security.js');
    expect(trustProxySetting({ NODE_ENV: 'production' })).toBe(1);
    expect(trustProxySetting({ NODE_ENV: 'staging' })).toBe(1);
    expect(trustProxySetting({})).toBe(1);
    expect(trustProxySetting({ NODE_ENV: 'development' })).toBeUndefined();
    expect(trustProxySetting({ NODE_ENV: 'production', TRUST_PROXY: '0' })).toBeUndefined();
    expect(trustProxySetting({ NODE_ENV: 'production', TRUST_PROXY: 'false' })).toBeUndefined();
    expect(trustProxySetting({ NODE_ENV: 'development', TRUST_PROXY: '2' })).toBe(2);
    expect(trustProxySetting({ TRUST_PROXY: 'loopback' })).toBe('loopback');
  });
});
