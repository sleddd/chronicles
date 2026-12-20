/*
 * What a link should do inside Smith, the native app. A WKWebView has no tabs or
 * windows: a link to another site (or a target=_blank one) would either do
 * nothing or replace the app with that site. So, inside Smith only:
 * - a link to another origin (a website, mail, a phone number) goes to the system
 *   (`links.open`: Safari, Mail, Phone);
 * - a link to one of the app's own pages that would open a new tab opens in place,
 *   through the router (a full page load would drop the key held in memory).
 * Pure: the caller (components/organisms/NativeAppBridge.tsx) acts on the answer.
 */

export type LinkDecision =
  | { kind: 'outside'; url: string }
  | { kind: 'inside'; path: string }
  | null;

/** The schemes handed to the system; anything else (blob:, data:, javascript:) is left alone. */
const OUTSIDE_PROTOCOLS = new Set(['http:', 'https:', 'mailto:', 'tel:', 'sms:', 'facetime:', 'maps:']);

/**
 * `href`: the link's address as written; `target`: its target attribute;
 * `pageHref`: the current page's address (relative links resolve against it).
 */
export function decideLink(href: string | null | undefined, target: string | null | undefined, pageHref: string): LinkDecision {
  if (!href || href.startsWith('#')) return null;
  let url: URL;
  let page: URL;
  try {
    page = new URL(pageHref);
    url = new URL(href, page);
  } catch {
    return null;
  }
  // Scheme and host, not `origin`: the app's own scheme (smith://app) has an opaque origin ("null")
  if (url.protocol === page.protocol && url.host === page.host) {
    if (target && target !== '_self') return { kind: 'inside', path: `${url.pathname}${url.search}${url.hash}` };
    return null;
  }
  if (!OUTSIDE_PROTOCOLS.has(url.protocol)) return null;
  return { kind: 'outside', url: url.href };
}
