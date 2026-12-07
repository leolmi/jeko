import type { Note } from '@jeko/shared';

/** Lunghezza massima del testo di una nota (come nel contratto). */
export const NOTE_MAX = 20_000;

/**
 * Si uniscono solo note diverse, entrambe ancora da fare (non in lavorazione). Una nota fissa
 * non si trascina dentro un'altra: unita, sparirebbe.
 */
export function canMerge(from: Note, to: Note): boolean {
  return from.id !== to.id && !from.status && !to.status && !from.pinned;
}

/** Testo della nota d'arrivo con in fondo quello della nota trascinata; null se troppo lungo. */
export function mergedBody(from: Note, to: Note): string | null {
  const body = `${to.body.trimEnd()}\n\n${from.body.trim()}`;
  return body.length > NOTE_MAX ? null : body;
}

/** Gruppi compressi, salvati come elenco di id ('' = senza progetto). */
export function parseCollapsed(raw: string | null): string[] {
  try {
    const v: unknown = JSON.parse(raw ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function toggleId(ids: string[], id: string): string[] {
  return ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
}
