/**
 * Letters from the assistant: the separate letters feature of the Smith app, carried into
 * Chronicles. Letters are written by "writers" (characters) the person makes: each has a name,
 * a kind (romantic, friend or mentor), a description and its own tone, length, samples, rules and
 * picture (Smith's HenryPersona / LetterWriter, Persona/Henry.swift). The writers are one sealed
 * setting; the letters are AI-store records (Extended). Plan: docs/SAM_HARNESS_PLAN.md.
 */
import { z } from 'zod';

/** The sealed setting key for the writers. */
export const LETTER_WRITERS_SETTING_KEY = 'aiLetterWriters';

/** The three kinds of letter (Smith's LetterKind; "love" is shown as Romantic). */
export const LETTER_KINDS = ['love', 'friend', 'mentor'] as const;
export type LetterKind = typeof LETTER_KINDS[number];
export const LETTER_KIND_LABELS: Record<LetterKind, string> = { love: 'Romantic', friend: 'Friend', mentor: 'Mentor' };

/** Smith's presets: choosing a kind takes its tone (and its built-in rules). */
export const LETTER_KIND_PRESETS: Record<LetterKind, { romance: number; poetry: number }> = {
  love: { romance: 0.8, poetry: 0.6 },
  friend: { romance: 0.3, poetry: 0.4 },
  mentor: { romance: 0.4, poetry: 0.3 },
};

export const LETTER_LENGTHS = ['note', 'letter', 'longLetter'] as const;
export type LetterLength = typeof LETTER_LENGTHS[number];

export const letterWriterSchema = z.object({
  id: z.string().uuid(),
  /** Blank: the letters are signed with the assistant's own name. */
  name: z.string().max(60).default(''),
  /** Who they are, in the person's words. */
  description: z.string().max(4_000).default(''),
  kind: z.enum(LETTER_KINDS).default('love'),
  /** 0 = playful … 1 = romantic (heartfelt, for a friend or mentor). */
  romance: z.number().min(0).max(1).default(0.8),
  /** 0 = plain … 1 = poetic. */
  poetry: z.number().min(0).max(1).default(0.6),
  length: z.enum(LETTER_LENGTHS).default('letter'),
  /** Letters in the voice they want, as examples. */
  samples: z.array(z.string().max(8_000)).max(10).default([]),
  /** Draw on their day in Chronicles (Extended with access only). */
  drawOnMyDay: z.boolean().default(false),
  /** Their own rules; null = the built-in ones for the kind; [] = none. */
  rules: z.array(z.string().max(1_000)).max(30).nullable().default(null),
  /** One of Chronicles' wallpapers (by id), the writer's picture. */
  wallpaper: z.string().max(200).optional(),
});
export type LetterWriter = z.infer<typeof letterWriterSchema>;

export const letterWritersSettingSchema = z.object({ writers: z.array(letterWriterSchema).max(30).default([]) });
export type LetterWritersSetting = z.infer<typeof letterWritersSettingSchema>;

export function parseLetterWriters(value: unknown): LetterWritersSetting {
  const parsed = letterWritersSettingSchema.safeParse(value ?? {});
  return parsed.success ? parsed.data : { writers: [] };
}
