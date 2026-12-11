/* The Chronicles logo mark (2026-12-10, the user's new logo): an open ring like
   a single brush stroke — thickest at the lower left, thinning to almost nothing
   at the upper right. Drawn as one crescent (an outer circle with a smaller
   circle cut out of it, set toward the upper right), so it scales cleanly from
   the favicon up. Its gradient runs into the user's accent colour (the --logo-*
   tokens from App.tsx) and follows Settings → Theme, bright at the thick end
   and fading where the stroke thins.

   gradientId must be unique on the page: a gradient defined inside a hidden SVG
   (e.g. the mobile bar on desktop) won't paint for another SVG that points at it. */

/** The ring, viewBox 0 0 100 100 — draw with fill-rule evenodd: an outer circle (r44 at 50,50)
    with an inner one cut out (r39.75 at 53,47). The inner circle stays just inside the outer
    (4.24 + 39.75 < 44), so the stroke thins to almost nothing at the upper right without the
    cut-out poking through (at r40 a sliver showed outside the ring) */
export const RING_PATH =
  'M6 50a44 44 0 1 0 88 0a44 44 0 1 0-88 0Z M13.25 47a39.75 39.75 0 1 0 79.5 0a39.75 39.75 0 1 0-79.5 0Z';

interface BrandMarkProps {
  size?: number;
  gradientId: string;
  /** Accessible name; omit when a visible "Chronicles" label sits beside it */
  title?: string;
}

export function BrandMark({ size = 32, gradientId, title }: BrandMarkProps) {
  return (
    <svg
      viewBox="0 0 100 100"
      width={size}
      height={size}
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      style={{ display: 'block', flexShrink: 0 }}
    >
      <defs>
        <linearGradient id={gradientId} gradientUnits="userSpaceOnUse" x1="12" y1="88" x2="88" y2="12">
          <stop offset="0" style={{ stopColor: 'var(--logo-top)' }} />
          <stop offset="0.65" style={{ stopColor: 'var(--logo-mid)' }} />
          <stop offset="1" style={{ stopColor: 'var(--logo-end)', stopOpacity: 0.45 }} />
        </linearGradient>
      </defs>
      <path d={RING_PATH} fill={`url(#${gradientId})`} fillRule="evenodd" />
    </svg>
  );
}
