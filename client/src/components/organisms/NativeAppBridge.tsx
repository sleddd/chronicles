import { useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { isNativeApp } from '../../services/nativeBridge.js';
import { onNativeNavigate, openExternalLink, reportRoute } from '../../services/nativeFeatures.js';
import { decideLink } from '../../utils/nativeLinks.js';

/*
 * The page's side of Smith's navigation, inside Smith only (in a browser it
 * renders nothing and listens to nothing):
 * - each route change is reported (`nav.setRoute`), so the tab bar marks its tab;
 * - a tapped tab (`nav.go`) opens its route here;
 * - links to other sites, mail and phone numbers go to the system (`links.open`),
 *   and the app's own pages that would open in a new tab open in place
 *   (utils/nativeLinks.ts). `window.open` is routed the same way.
 * Lives inside the router (App.tsx).
 */
export function NativeAppBridge() {
  if (!isNativeApp()) return null;
  return <NativeAppBridgeInside />;
}

function NativeAppBridgeInside() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;

  useEffect(() => { reportRoute(pathname); }, [pathname]);

  useEffect(() => onNativeNavigate(route => navigateRef.current(route)), []);

  useEffect(() => {
    const follow = (href: string | null | undefined, target: string | null | undefined): boolean => {
      const decision = decideLink(href, target, window.location.href);
      if (!decision) return false;
      if (decision.kind === 'outside') void openExternalLink(decision.url).catch(() => { /* Smith couldn't open it: nothing else to try */ });
      else navigateRef.current(decision.path);
      return true;
    };

    // After the page's own handlers (bubbling, on the document): a link the
    // router already handled has its default prevented and is left alone
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) return;
      const anchor = (event.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!anchor || anchor.hasAttribute('download')) return;
      if (follow(anchor.getAttribute('href'), anchor.getAttribute('target'))) event.preventDefault();
    };
    document.addEventListener('click', onClick);

    const pageOpen = window.open;
    window.open = ((url?: string | URL, target?: string, features?: string) => {
      const href = url === undefined ? undefined : String(url);
      if (follow(href, target ?? '_blank')) return null;
      return pageOpen.call(window, url, target, features);
    }) as typeof window.open;

    return () => {
      document.removeEventListener('click', onClick);
      window.open = pageOpen;
    };
  }, []);

  return null;
}
