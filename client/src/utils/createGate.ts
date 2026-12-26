/**
 * For lists kept as one entry that is made on first use (Priorities, Wins, a shopping list): two
 * quick adds while there is no entry yet must not make two. The first makes the entry, and any
 * change that comes in meanwhile waits for it, then goes into it.
 */
export function createGate() {
  let running: Promise<unknown> | null = null;

  // A loop: when the first try fails, only one of those waiting makes the entry and the rest wait again
  const idle = async () => { while (running) await running.catch(() => { /* the one that made it says so */ }); };

  const create = async <R>(make: () => Promise<R>): Promise<R> => {
    if (running) await idle();
    const making = make();
    running = making;
    try { return await making; }
    finally { running = null; }
  };

  return {
    /** Whether an entry is being made right now */
    isBusy: () => running !== null,
    create,
    /** `find` reads the entry as it is now (from the store, never from a render): saved into, or made when there is none */
    change: async <E, R>(find: () => E | undefined, save: (entry: E) => Promise<R>, make: () => Promise<R>): Promise<R> => {
      if (running) await idle();
      const entry = find();
      return entry !== undefined ? save(entry) : create(make);
    },
  };
}
