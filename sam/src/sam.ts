import type { AiStoreApi, Sam, SamHost } from './contract.js';

/** Built in phase 2 (the Sam library). Until then, every call says so. */
export function createSam(_host: SamHost): Sam {
  const notYet = (): never => { throw new Error('Sam is not built yet'); };
  const store = new Proxy({}, { get: () => notYet }) as AiStoreApi;
  return {
    store,
    writeLetter: notYet,
    turn: notYet,
    conversations: notYet,
    conversation: notYet,
    dailySummary: notYet,
    endConversation: notYet,
  };
}
