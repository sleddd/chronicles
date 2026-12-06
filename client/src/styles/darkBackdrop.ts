import { css } from 'styled-components';

/* Both themes: the page is a lit sheet (dark: the blue-black backdrop with soft diagonal light that
   body paints (GlobalStyle), full bleed, with no panel over it. The app layouts
   and their page areas take this so the backdrop shows through. Bars, cards and
   the journal's panes keep their own solid fills. */
export const onBackdrop = css`
  html[data-theme='dark'] &, html[data-theme='light'] & { background: transparent; }
`;

/* The dark theme's page: one solid colour, a touch lighter than the nav rail (#111317) —
   no lighting or grain (the lit sheet before it, a soft light from the bottom-right corner
   over a paper grain, is in git history). Painted by body and by the fixed canvas layer
   behind every app layout (organisms/Background). */
export const litSheet = css`
  background-color: #131519;
  background-image: none;
`;

/* The light theme's page: the Workspace surface, one flat colour (the lit sheet with its paper
   grain before it is in git history). A Canvas page paints white over it (ContentTemplate). */
export const litSheetLight = css`
  background-color: #f5f7fa;
  background-image: none;
`;
