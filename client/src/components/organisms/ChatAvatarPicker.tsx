/*
 * How the chat looks (Settings → In-App AI, under the AI chat switch): the twelve looks of the
 * Chronicles AI app's companion, Round and Shaped, each a still preview with its name. The chosen
 * one moves and is outlined in the accent. Saved as the sealed setting `chatAvatar` (the look's
 * id, null for the standard orb). Only the look changes: the chat behaves the same in every one.
 */
import styled from 'styled-components';
import { ChatOrb } from '../atoms/ChatOrb.js';
import { useEncryptedSetting } from '../../hooks/useEncryptedSetting.js';
import { showFlash } from '../../services/flashNotice.js';
import { ORB_FORMS, ORB_LOOKS, STANDARD_ORB, orbLook } from '../../utils/orbAvatars.js';

/** The chosen look's id (the standard one until something else is chosen) */
export function useChatAvatar(): string {
  const [saved] = useEncryptedSetting<string | null>('chatAvatar', null);
  return orbLook(saved).id;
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
  const [saved, save, loaded] = useEncryptedSetting<string | null>('chatAvatar', null);
  const chosen = orbLook(saved).id;

  const choose = (id: string) => {
    if (!loaded || id === chosen) return;
    save(id === STANDARD_ORB ? null : id).catch(() => showFlash('Couldn’t save the chat’s look. Try again.'));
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
