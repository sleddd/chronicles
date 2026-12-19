import { useEffect, useState } from 'react';
import { DEFAULT_ASSISTANT_NAME } from '@chronicles/shared';
import { SettingsActionRow } from '../molecules/SettingsGroup.js';
import { TextInput } from '../atoms/TextInput.js';
import { useAssistantSettings } from '../../hooks/useAssistantSettings.js';
import { showFlash } from '../../services/flashNotice.js';

/* The assistant's name (the assistant's page → Settings): shown in the header, the chat and its page, in every
   app. Saved when the box is left or Enter is pressed; cleared, it goes back to "Sam". */

const MAX_NAME = 40;

export function AssistantNameField() {
  const [settings, save, loaded] = useAssistantSettings();
  const [draft, setDraft] = useState(settings.name);
  const [editing, setEditing] = useState(false);
  useEffect(() => { if (!editing) setDraft(settings.name); }, [settings.name, editing]);

  const commit = () => {
    setEditing(false);
    const name = draft.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME) || DEFAULT_ASSISTANT_NAME;
    setDraft(name);
    if (!loaded || name === settings.name) return;
    save({ name }).catch(() => showFlash('Couldn’t save the name. Try again.'));
  };

  return (
    <SettingsActionRow
      title="Name"
      description={`What the assistant is called here and in the other apps. ${DEFAULT_ASSISTANT_NAME} unless you change it.`}
      action={(
        <div style={{ width: 180 }}>
          <TextInput
            value={draft}
            maxLength={MAX_NAME}
            disabled={!loaded}
            onFocus={() => setEditing(true)}
            onChange={e => { setEditing(true); setDraft(e.target.value); }}
            onBlur={commit}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); (e.target as HTMLInputElement).blur(); } }}
            aria-label="Assistant’s name"
            autoComplete="off"
          />
        </div>
      )}
    />
  );
}
