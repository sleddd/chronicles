/*
 * How the chat looks (Settings → In-App AI, under the AI chat switch): the twelve looks of the
 * Chronicles AI app's companion, Round and Shaped, each a still preview with its name. The chosen
 * one moves and is outlined in the accent. Saved as the assistant's look (`look` in the sealed
 * `aiAssistant` setting, hooks/useAssistantSettings.ts — the old `chatAvatar` setting is moved
 * into it once). Only the look changes: the chat behaves the same in every one.
 */
import styled from 'styled-components';
import { ChatOrb } from '../atoms/ChatOrb.js';
import { useAssistantSettings } from '../../hooks/useAssistantSettings.js';
import { useAssistantStore } from '../../stores/assistantStore.js';
import { showFlash } from '../../services/flashNotice.js';
import { ORB_FORMS, ORB_LOOKS, orbLook } from '../../utils/orbAvatars.js';

/** The chosen look's id (the standard one until something else is chosen), from the app-wide copy of the assistant's settings */
export function useChatAvatar(): string {
  return orbLook(useAssistantStore(s => s.settings.look)).id;
}

const Note = styled.p`
  margin: 0 0 14px;
  font-size: 14px;
  color: var(--text-muted);
`;

const GroupName = styled.h4`
  margin: 18px 0 10px;
  font-family: var(--font-sans);
  font-size: 14px;
  font-weight: 500;
  color: var(--text-secondary);
`;

const Grid = styled.div`
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(104px, 1fr));
  gap: 10px;
`;

const Tile = styled.button`
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 10px 6px 12px;
  border: 1px solid var(--border-card);
  border-radius: 10px;
  background: transparent;
  color: var(--text-soft);
  font: 400 14px var(--font-sans);
  cursor: pointer;

  &:hover { border-color: var(--border-control, var(--border-default)); }
  &[aria-pressed='true'] {
    border-color: var(--color-accent-line);
    color: var(--color-accent-soft);
  }
`;

export function ChatAvatarPicker() {
  const [settings, save, loaded] = useAssistantSettings();
  const chosen = orbLook(settings.look).id;

  const choose = (id: string) => {
    if (!loaded || id === chosen) return;
    // The standard orb is saved by its id too, so an old `chatAvatar` look never shows through again
    save({ look: id }).catch(() => showFlash('Couldn’t save the chat’s look. Try again.'));
  };

  return (
    <div>
      <Note>The chat behaves the same in every one of them: only the look changes.</Note>
      {ORB_FORMS.map(({ form, title }) => (
        <div key={form} role="group" aria-label={title}>
          <GroupName>{title}</GroupName>
          <Grid>
            {ORB_LOOKS.filter(l => l.form === form).map(look => {
              const on = look.id === chosen;
              return (
                <Tile key={look.id} type="button" aria-pressed={on} disabled={!loaded}
                  aria-label={`${look.title}, ${title.toLowerCase()}`} onClick={() => choose(look.id)}>
                  <ChatOrb mode="idle" size={34} avatar={look.id} still={!on} />
                  <span aria-hidden="true">{look.title}</span>
                </Tile>
              );
            })}
          </Grid>
        </div>
      ))}
    </div>
  );
}
