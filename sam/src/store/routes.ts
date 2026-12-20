/**
 * The AI store's routes on the Chronicles server (server/src/routes/ai.ts). Bodies and rows are
 * the shared wire schemas (shared/src/ai/wire.ts).
 *
 *   GET    /api/ai/enable                        → { enabled, exists }
 *   POST   /api/ai/enable                        → { enabled: true } (creates the account's AI tables)
 *   DELETE /api/ai/enable            { keep }    → { enabled }
 *   GET    /api/ai/memories?since=ISO            → { rows, more } oldest first by updatedAt, tombstones included
 *   PUT    /api/ai/memories/:id      PutAiMemory → { row } (version exactly stored + 1, 1 creates; else 409 AI_VERSION_CONFLICT)
 *   DELETE /api/ai/memories/:id                  → { row } (the tombstone)
 *   GET/PUT/DELETE /api/ai/letters[/:id]         (as memories)
 *   GET    /api/ai/conversations?since=ISO       → { rows, more }
 *   PUT    /api/ai/conversations/:id PutAiConversation → { row }
 *   DELETE /api/ai/conversations/:id             → { deleted: true } (its turns go with it)
 *   GET    /api/ai/conversations/:id/turns?afterSeq=N&limit=M → { rows, more } by seq
 *   POST   /api/ai/conversations/:id/turns PostAiTurn → 201 { row } (seq exactly last + 1, else 409 AI_TURN_OUT_OF_ORDER); sets lastTurnAt
 *   POST   /api/ai/conversations/:id/exchange PostAiExchange → { turns, conversation: { row } } or { turns, conversationError }
 *          (a chat turn in one request: its turns appended in order, then the conversation; a turn refused answers as POST …/turns)
 *   PUT    /api/ai/conversations/:id/turns/:turnId ResealAiTurn → { row } (an existing turn at that id and seq sealed again, for
 *          the move to the AI data key; 404 for any other; never the Chronicles AI app's session)
 *   GET    /api/ai/user-summary                  → { row } or { row: null } (id AI_USER_SUMMARY_ID)
 *   PUT    /api/ai/user-summary  PutAiUserSummary → { row }
 * Every route but /enable answers 404 { error: AI_STORE_NOT_ENABLED } for an account without
 * tables, and 413 { error: AI_STORE_FULL, message } when the account's store is full.
 */
export const AI_ROUTES = {
  enable: '/api/ai/enable',
  memories: '/api/ai/memories',
  memory: (id: string) => `/api/ai/memories/${encodeURIComponent(id)}`,
  letters: '/api/ai/letters',
  letter: (id: string) => `/api/ai/letters/${encodeURIComponent(id)}`,
  conversations: '/api/ai/conversations',
  conversation: (id: string) => `/api/ai/conversations/${encodeURIComponent(id)}`,
  turns: (conversationId: string, afterSeq?: number, limit?: number) => {
    const query = [afterSeq !== undefined && afterSeq > 0 ? `afterSeq=${afterSeq}` : '', limit ? `limit=${limit}` : ''].filter(Boolean).join('&');
    return `/api/ai/conversations/${encodeURIComponent(conversationId)}/turns${query ? `?${query}` : ''}`;
  },
  exchange: (conversationId: string) => `/api/ai/conversations/${encodeURIComponent(conversationId)}/exchange`,
  turn: (conversationId: string, turnId: string) =>
    `/api/ai/conversations/${encodeURIComponent(conversationId)}/turns/${encodeURIComponent(turnId)}`,
  userSummary: '/api/ai/user-summary',
} as const;
