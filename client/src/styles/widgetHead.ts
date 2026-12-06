import styled from 'styled-components';

/**
 * A home-dashboard card's title row in the mockup's look (Today's Focus, Wellness Check-in, Habits):
 * a grey icon, the name in 18px sentence-case Work Sans Light (300), an optional muted aside across
 * from it (`.aside`), and an optional muted italic line close under both (`p`), starting at the card's left
 * edge, over a hairline that closes the header. It is the section's first child, so the widget card keeps room at its
 * right for the grip and fold arrow; its `h2` rule outranks the card's small-capitals title.
 */
export const WidgetHead = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0 12px;
  /* A hairline under the header, before the card's content (edge to edge: the room kept for the grip
     and arrow is padding, inside it) */
  padding-bottom: 18px;
  border-bottom: 1px solid var(--border-subtle);
  .title { flex: 1; display: flex; align-items: center; gap: 12px; min-width: 0; }
  /* The icon: grey, not the accent */
  .title > span, .title > svg { flex: none; color: var(--text-muted); }
  &&&& h2 { margin: 0; font-family: var(--font-display); font-size: 18px; font-weight: 300; letter-spacing: 0; text-transform: none; line-height: 30px; color: var(--text-primary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .aside { flex: none; font-family: var(--font-sans); font-size: 14px; color: var(--text-muted); white-space: nowrap; }
  /* The line under the title starts level with the title's text (past the 24px icon and its 12px gap,
     not under the icon) and runs to the card's right edge — under the grip and arrow too, past the
     room the title row keeps for them */
  & > p { flex-basis: calc(100% + 54px); min-width: 0; margin: -3px -54px 0 0; padding-left: 36px; font-family: var(--font-sans); font-size: 12px; font-style: italic; color: var(--text-muted); }
  @media (max-width: 480px) { & > p { flex-basis: calc(100% + 56px); margin-right: -56px; } }
`;
