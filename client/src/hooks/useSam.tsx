import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { createSam, type Sam } from '@chronicles/sam';
import { useOptionalEncryption } from '../contexts/EncryptionContext.js';
import { useOptionalAuth } from '../contexts/AuthContext.js';
import { createBrowserHost } from '../services/samHost.js';
import { keepSharedSam, resetSharedSam, sharedSamEntry, sharedSamSession } from '../services/sharedSam.js';

/*
 * The assistant for this tab: `createSam` over the browser host (services/samHost.ts). Sam holds
 * no session of its own — every call reads what it needs through the host — so one instance per
 * signed-in, unlocked tab is enough; it is made again when the key or the account changes.
 * A test (or a story) hands in its own Sam with <SamProvider sam={…}>.
 */

const SamContext = createContext<Sam | null>(null);

/* One Sam per tab for a given key and account: the chat, the page and the daily summary share it
   (and its shield's placeholder table). Dropped with the session (resetSharedSam, services/sharedSam.ts). */
function sharedSam(deps: Parameters<typeof createBrowserHost>[0] & { accountUserIdValue: string | null }): Sam {
  const shared = sharedSamEntry();
  if (shared && shared.encryptBytes === deps.encryptBytes && shared.decryptBytes === deps.decryptBytes && shared.accountUserId === deps.accountUserIdValue) {
    return shared.sam;
  }
  const sam = createSam(createBrowserHost(deps));
  keepSharedSam({ encryptBytes: deps.encryptBytes, decryptBytes: deps.decryptBytes, accountUserId: deps.accountUserIdValue, sam });
  return sam;
}

export { resetSharedSam };

export function SamProvider({ sam, children }: { sam: Sam; children: ReactNode }) {
  return <SamContext.Provider value={sam}>{children}</SamContext.Provider>;
}

export function useSam(): Sam {
  const given = useContext(SamContext);
  const encryption = useOptionalEncryption();
  const accountUserId = useOptionalAuth()?.user?.userId ?? null;
  const encryptBytes = encryption?.encryptBytes;
  const decryptBytes = encryption?.decryptBytes;
  // A session ended since (lock, sign-out) means a new Sam, never the one from before
  const session = sharedSamSession();
  const built = useMemo(() => {
    if (given || !encryptBytes || !decryptBytes) return null;
    return sharedSam({ encryptBytes, decryptBytes, accountUserId: () => accountUserId, accountUserIdValue: accountUserId });
  }, [given, encryptBytes, decryptBytes, accountUserId, session]);
  const sam = given ?? built;
  if (!sam) throw new Error('useSam needs the encryption context (or a SamProvider)');
  return sam;
}
