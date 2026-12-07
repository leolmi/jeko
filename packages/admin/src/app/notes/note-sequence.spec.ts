import type { Note, Sequence } from '@jeko/shared';
import {
  firstLine,
  fromLocalInput,
  insertAt,
  moveAt,
  queueable,
  removeAt,
  splitGroup,
  toLocalInput,
} from './note-sequence';

const note = (
  id: string,
  createdAt: string,
  extra: Partial<Pick<Note, 'status' | 'pinned'>> = {},
): Note => ({ id, kind: 'idea', body: id, createdAt, updatedAt: createdAt, ...extra });

describe('coda delle note', () => {
  const a = note('a', '2026-12-01T10:00:00Z');
  const b = note('b', '2026-12-02T10:00:00Z', { status: 'working' });
  const c = note('c', '2026-12-03T10:00:00Z');
  const p = note('p', '2026-12-04T10:00:00Z', { pinned: true });

  it('mette in coda solo le note normali da fare, dalla più vecchia', () => {
    expect(queueable([p, c, b, a])).toEqual(['a', 'c']);
  });

  it('divide coda ed elenco: le fisse restano anche nell’elenco, per prime', () => {
    const seq = {
      noteIds: ['p', 'a', 'p'],
      current: { noteId: 'b', runId: 'r', retries: 0 },
    } as unknown as Sequence;
    const g = splitGroup([c, b, a, p], seq);
    expect(g.current?.id).toBe('b');
    expect(g.queue.map((n) => n.id)).toEqual(['p', 'a', 'p']);
    expect(g.rest.map((n) => n.id)).toEqual(['p', 'c']);
    expect(splitGroup([c, a], undefined).rest.map((n) => n.id)).toEqual(['c', 'a']);
  });

  it('inserisce, sposta e toglie per posizione', () => {
    expect(insertAt(['a', 'b'], 'x', 1)).toEqual(['a', 'x', 'b']);
    expect(insertAt(['a', 'b'], 'x', null)).toEqual(['a', 'b', 'x']);
    expect(moveAt(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'a', 'c']);
    expect(moveAt(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
    expect(moveAt(['a', 'b', 'c'], 0, null)).toEqual(['b', 'c', 'a']);
    expect(removeAt(['p', 'a', 'p'], 2)).toEqual(['p', 'a']);
  });

  it('prende la prima riga senza titolo markdown', () => {
    expect(firstLine('## Commit\n\naltro')).toBe('Commit');
  });

  it('converte l’ora del campo locale avanti e indietro', () => {
    const iso = fromLocalInput('2026-12-07T21:30')!;
    expect(toLocalInput(iso)).toBe('2026-12-07T21:30');
    expect(fromLocalInput('')).toBeNull();
    expect(toLocalInput(undefined)).toBe('');
  });
});
