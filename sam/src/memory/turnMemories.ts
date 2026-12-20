/**
 * The memories for one turn, listed and opened once: the subjects turned down (the prompt),
 * memory_search, the memory note and undoing an earlier reply's changes all use the same map.
 *
 * Writing a reply again: the reply it replaces stands until the new one is saved, so its memory
 * changes are undone only then. Until then the turn sees the memories as they will be once they
 * are undone (`view`), and the note is applied to that view. `stored` is the store as it is,
 * kept current as changes are written.
 */
import type { AiMemory, AiMemoryChange } from '@chronicles/shared';
import type { Stored } from '../contract.js';
import type { AiStore } from '../store/aiStore.js';
import { memoriesAfterUndo, memoriesById, revertMemoryChanges } from './applyMemory.js';

export class TurnMemories {
  private storedLoad: Promise<Map<string, Stored<AiMemory>>> | null = null;
  private viewLoad: Promise<Map<string, Stored<AiMemory>>> | null = null;

  /** `replacing`: the memory changes of the reply this turn writes again (none otherwise). */
  constructor(private readonly store: AiStore, private readonly replacing: AiMemoryChange[] = []) {}

  /** The memories as stored, by id (read once, or kept from an earlier turn while fresh; a read that fails is tried again next time). */
  stored(): Promise<Map<string, Stored<AiMemory>>> {
    if (!this.storedLoad) {
      this.storedLoad = memoriesById(this.store, { cached: true });
      this.storedLoad.catch(() => { this.storedLoad = null; this.viewLoad = null; });
    }
    return this.storedLoad;
  }

  /** The memories as this turn sees them: with the replaced reply's changes undone. */
  view(): Promise<Map<string, Stored<AiMemory>>> {
    if (!this.viewLoad) {
      this.viewLoad = this.stored().then(stored => (this.replacing.length ? memoriesAfterUndo(stored, this.replacing) : new Map(stored)));
    }
    return this.viewLoad;
  }

  async list(): Promise<Stored<AiMemory>[]> {
    return [...(await this.view()).values()];
  }

  /** After changes were written through the view: the stored map takes the records they wrote. */
  async recordWritten(changes: AiMemoryChange[]): Promise<void> {
    if (!changes.length) return;
    const [stored, view] = await Promise.all([this.stored(), this.view()]);
    for (const change of changes) {
      const written = view.get(change.memoryId);
      if (written) stored.set(change.memoryId, written);
      else stored.delete(change.memoryId);
    }
  }

  /** The new reply was saved: the reply it replaced has its memory changes undone now. Returns how many were. */
  async undoReplaced(written: AiMemoryChange[]): Promise<number> {
    await this.recordWritten(written);
    return revertMemoryChanges(this.store, this.replacing, await this.stored());
  }

  /**
   * The new reply couldn't be saved: the changes it wrote go back to the memories as stored
   * before it (not as the view showed them: the reply it would have replaced still stands, with
   * its changes). Returns how many were undone.
   */
  async undoWritten(written: AiMemoryChange[]): Promise<number> {
    if (!written.length) return 0;
    const stored = await this.stored();
    const asStoredBefore = written.map(change => ({ ...change, before: stored.get(change.memoryId)?.value ?? null }));
    await this.recordWritten(written);
    return revertMemoryChanges(this.store, asStoredBefore, stored);
  }
}
