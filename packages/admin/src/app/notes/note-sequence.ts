import type { Note, Sequence } from '@jeko/shared';
import type { I18nKey } from '../core/i18n';

/** Note normali da fare del gruppo da mettere in coda: dalla più vecchia, come sono state scritte. */
export function queueable(notes: Note[]): string[] {
  return notes
    .filter((n) => !n.status && !n.pinned)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map((n) => n.id);
}

/**
 * Divide le note del gruppo: quelle della coda (nell'ordine, le fisse anche più volte) e quelle
 * dell'elenco. Le fisse restano anche nell'elenco, da cui si trascinano di nuovo; le normali in
 * coda o al lavoro nella coda si vedono solo lì. Le fisse vengono prima.
 */
export function splitGroup(
  notes: Note[],
  seq: Sequence | undefined,
): { current: Note | undefined; queue: Note[]; rest: Note[] } {
  const byId = new Map(notes.map((n) => [n.id, n]));
  const current = seq?.current ? byId.get(seq.current.noteId) : undefined;
  const queue = (seq?.noteIds ?? []).map((id) => byId.get(id)).filter((n): n is Note => !!n);
  const taken = new Set([...queue, ...(current ? [current] : [])].map((n) => n.id));
  const rest = notes
    .filter((n) => n.pinned || !taken.has(n.id))
    .map((n, i) => ({ n, i }))
    .sort((a, b) => Number(!!b.n.pinned) - Number(!!a.n.pinned) || a.i - b.i)
    .map((x) => x.n);
  return { current, queue, rest };
}

/** Testo dello stato della coda ferma o in attesa; null se lavora. */
export function seqStateKey(s: Sequence): I18nKey | null {
  if (s.status === 'waiting')
    return s.reason === 'start'
      ? 'notes.seq.waiting.start'
      : s.reason === 'network'
        ? 'notes.seq.waiting.network'
        : 'notes.seq.waiting.limit';
  if (s.status === 'paused')
    return s.reason === 'failed'
      ? 'notes.seq.paused.failed'
      : s.reason === 'network'
        ? 'notes.seq.paused.network'
        : s.reason === 'interrupted'
          ? 'notes.seq.paused.interrupted'
          : 'notes.seq.paused.user';
  return null;
}

/** Inserisce la nota prima della posizione indicata (null = in fondo). */
export function insertAt(ids: string[], id: string, before: number | null): string[] {
  const at = before === null ? ids.length : Math.min(before, ids.length);
  return [...ids.slice(0, at), id, ...ids.slice(at)];
}

/** Sposta l'elemento `from` prima della posizione `before` (null = in fondo). */
export function moveAt(ids: string[], from: number, before: number | null): string[] {
  const id = ids[from];
  if (id === undefined) return ids;
  const without = ids.filter((_, i) => i !== from);
  const at = before === null ? without.length : before > from ? before - 1 : before;
  return insertAt(without, id, at);
}

export function removeAt(ids: string[], index: number): string[] {
  return ids.filter((_, i) => i !== index);
}

/** Prima riga del testo, per la coda. */
export function firstLine(body: string): string {
  return body
    .trim()
    .split('\n')[0]!
    .replace(/^#+\s*/, '');
}

/** Valore per `<input type="datetime-local">`, nell'ora locale. */
export function toLocalInput(iso: string | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  const p = (x: number) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Dal campo `datetime-local` (ora locale) a ISO; null se vuoto o non valido. */
export function fromLocalInput(value: string): string | null {
  if (!value) return null;
  const t = new Date(value).getTime();
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}
