import { useState } from 'react';
import { SettingsGroup, SettingsActionRow, RowPill, RowNote, StatusOk } from '../molecules/SettingsGroup.js';
import { useOptionalAuth } from '../../contexts/AuthContext.js';
import { useAiPrivacy } from '../../hooks/useAiPrivacy.js';
import { aiPrivacyLoaded, updateAiPrivacy } from '../../services/aiPrivacy.js';
import { showFlash } from '../../services/flashNotice.js';
import { AssistantChanges } from './AssistantChanges.js';

/** What the Chronicles AI app may do, said where Extended is (it comes with Extended) */
export const AI_APP_DESCRIPTION =
  'With Extended on, the Chronicles AI app (Mac and iPad) can sign in with your password, holds your saved In-App AI key while open, and respects items hidden from AI. It can add entries, bills and spending, log bill payments, check off doses, habits, or tasks, and delete entries—with undo available below. An entry it deletes is kept below until you restore or remove it. It shows your background too, your own photo included, even when that photo comes from an entry hidden from AI. Manage active sign-ins under Security → Sessions; turning Extended off signs all out.';

/**
 * The Chronicles AI app (Mac and iPad), on the assistant's page — offered only to accounts on its
 * list (`assistantAvailable`). It has no switch of its own: it comes with Extended
 * (AssistantModeSwitch lets it sign in when Extended goes on, and signs it out when Extended goes
 * off). The server still enforces the readable `aiPrivacy.appEnabled`, so this row says what that
 * is, honestly, and offers the one step that brings it in line when the two differ:
 *  - Extended, and it can sign in: says so.
 *  - Extended, and it can't (an account from before, or a sign-in that didn't save): "Let it sign in".
 *  - Standard, and it still can (switched on before it came with Extended — left as it was, never
 *    changed behind the person's back): "Sign it out".
 * "Changes the app made" (what it overwrote or deleted, to put back) shows in either mode: an entry
 * it deleted is kept there until the person restores or removes it.
 */
export function AiAppSettings({ extended }: { extended: boolean }) {
  const user = useOptionalAuth()?.user;
  const privacy = useAiPrivacy();
  const [saving, setSaving] = useState(false);
  if (user?.assistantAvailable !== true) return null;
  const known = aiPrivacyLoaded(privacy);
  const appOn = known && privacy.appEnabled;

  const setApp = async (on: boolean) => {
    setSaving(true);
    try {
      await updateAiPrivacy(now => ({ ...now, appEnabled: on }));
    } catch (err) {
      showFlash(err instanceof Error && /still loading/.test(err.message)
        ? 'Your journal is still loading. Try again in a moment.'
        : 'That didn’t save. Try again.');
    } finally {
      setSaving(false);
    }
  };

  const row = !known ? null : extended ? (
    <SettingsActionRow
      title="Chronicles AI app (Mac and iPad)"
      description={AI_APP_DESCRIPTION}
      action={appOn
        ? <StatusOk>Can sign in</StatusOk>
        : <RowPill type="button" $tone="accent" disabled={saving} onClick={() => { void setApp(true); }}>Let it sign in</RowPill>}
    >
      {!appOn && <RowNote>It can’t sign in right now.</RowNote>}
    </SettingsActionRow>
  ) : appOn ? (
    <SettingsActionRow
      title="Chronicles AI app (Mac and iPad)"
      description="It can still sign in with your password: it was switched on before it came with Extended. Turn Extended on to keep using it, or sign it out. Manage active sign-ins under Security → Sessions."
      action={<RowPill type="button" disabled={saving} onClick={() => { void setApp(false); }}>Sign it out</RowPill>}
    />
  ) : null;

  return (
    <SettingsGroup label="Chronicles AI app">
      {row}
      <AssistantChanges />
    </SettingsGroup>
  );
}
