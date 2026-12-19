import { useCallback, useMemo, useRef } from 'react';
import { LETTER_WRITERS_SETTING_KEY, parseLetterWriters, type LetterWriter, type LetterWritersSetting } from '@chronicles/shared';
import { useEncryptedSetting } from './useEncryptedSetting.js';
import { MAX_WRITERS, newWriter, replaceWriter } from '../utils/letterWriters.js';

/*
 * The letter writers ("characters") the person made, from the sealed setting `aiLetterWriters`
 * (shared/src/ai/letters.ts). Each change starts from the latest value — not the one this render
 * saw — so two changes in a row (a kind chosen, then a slider moved) never drop the first.
 * Nothing is saved until the stored value has been read (`loaded`).
 */

const EMPTY: LetterWritersSetting = { writers: [] };

export interface LetterWritersApi {
  writers: LetterWriter[];
  loaded: boolean;
  /** Adds a new character and returns it (null when the list is full or not loaded yet). */
  add: () => Promise<LetterWriter | null>;
  update: (id: string, change: (writer: LetterWriter) => LetterWriter) => Promise<void>;
  remove: (id: string) => Promise<void>;
}

export function useLetterWriters(): LetterWritersApi {
  const [raw, save, loaded] = useEncryptedSetting<unknown>(LETTER_WRITERS_SETTING_KEY, EMPTY);
  const setting = useMemo(() => parseLetterWriters(raw), [raw]);
  const latest = useRef(setting);
  latest.current = setting;

  const commit = useCallback(async (next: LetterWritersSetting) => {
    latest.current = next;
    await save(next);
  }, [save]);

  const add = useCallback(async () => {
    if (!loaded || latest.current.writers.length >= MAX_WRITERS) return null;
    const writer = newWriter();
    await commit({ ...latest.current, writers: [...latest.current.writers, writer] });
    return writer;
  }, [commit, loaded]);

  const update = useCallback(async (id: string, change: (writer: LetterWriter) => LetterWriter) => {
    await commit(replaceWriter(latest.current, id, change));
  }, [commit]);

  const remove = useCallback(async (id: string) => {
    await commit({ ...latest.current, writers: latest.current.writers.filter(writer => writer.id !== id) });
  }, [commit]);

  return { writers: setting.writers, loaded, add, update, remove };
}
