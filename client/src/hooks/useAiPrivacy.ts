import { useEffect, useState } from 'react';
import { useOptionalAuth } from '../contexts/AuthContext.js';
import { getAiPrivacy, subscribeAiPrivacy, type AiPrivacy } from '../services/aiPrivacy.js';
import { getAiConfigValue, subscribeAi } from '../services/aiAssistant.js';

/** What AI may not see (Hide from AI, on the assistant's page), kept current. */
export function useAiPrivacy(): AiPrivacy {
  const [value, setValue] = useState(getAiPrivacy);
  useEffect(() => subscribeAiPrivacy(() => setValue(getAiPrivacy())), []);
  return value;
}

/** Is any AI on for this account — In-App AI or the Chronicles AI app? "Hide from AI" shows only then. */
export function useAiIsOn(): boolean {
  const privacy = useAiPrivacy();
  const [inApp, setInApp] = useState(() => getAiConfigValue()?.enabled === true);
  useEffect(() => subscribeAi(() => setInApp(getAiConfigValue()?.enabled === true)), []);
  return inApp || privacy.appEnabled;
}

/** Does this account use the Chronicles AI app — on its list and switched on? The copies made
    only for that app (media photos, the background) are made only then. */
export function useAiAppInUse(): boolean {
  const privacy = useAiPrivacy();
  const user = useOptionalAuth()?.user;
  return user?.assistantAvailable === true && privacy.appEnabled;
}
