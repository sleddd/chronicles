/*
 * The Quick entry's "Open in the journal": what was typed there, handed to the journal's editor.
 * Kept in memory only and taken once — never in router state, which a browser may write to disk
 * with its history (nothing decrypted is ever stored).
 */
export interface QuickDraft {
  topicId: number | null;
  fields: Record<string, unknown>;
  content: string;
}

let waiting: QuickDraft | null = null;

/** Leave a draft for the journal to pick up */
export function handOverQuickDraft(draft: QuickDraft): void {
  waiting = draft;
}

/** The draft left for the journal, once (null when there is none) */
export function takeQuickDraft(): QuickDraft | null {
  const draft = waiting;
  waiting = null;
  return draft;
}

/** The session ended: a draft nobody picked up goes with everything else decrypted */
export function clearQuickDraft(): void {
  waiting = null;
}
