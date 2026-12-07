import type { Note } from '@jeko/shared';
import { canMerge, mergedBody, NOTE_MAX, parseCollapsed, toggleId } from './note-merge';

const note = (id: string, body: string, extra: Partial<Note> = {}): Note => ({
  id,
  kind: 'idea',
  body,
  createdAt: '2026-12-07T10:00:00Z',
  updatedAt: '2026-12-07T10:00:00Z',
  ...extra,
});

describe('unione delle note', () => {
  it('solo note diverse e da fare', () => {
    const a = note('a', 'uno');
    expect(canMerge(a, note('b', 'due'))).toBe(true);
    expect(canMerge(a, a)).toBe(false);
    expect(canMerge(a, note('b', 'due', { status: 'working' }))).toBe(false);
    expect(canMerge(note('a', 'uno', { status: 'working' }), note('b', 'due'))).toBe(false);
    // Una nota fissa riceve testo, ma non sparisce dentro un'altra.
    expect(canMerge(note('p', 'fissa', { pinned: true }), a)).toBe(false);
    expect(canMerge(a, note('p', 'fissa', { pinned: true }))).toBe(true);
  });

  it('il testo trascinato va in fondo a quello d’arrivo', () => {
    expect(mergedBody(note('a', '  uno\n'), note('b', 'due\n\n'))).toBe('due\n\nuno');
    expect(mergedBody(note('a', 'x'.repeat(NOTE_MAX)), note('b', 'y'))).toBeNull();
  });

  it('gruppi compressi', () => {
    expect(parseCollapsed('["p1",""]')).toEqual(['p1', '']);
    expect(parseCollapsed('rotto')).toEqual([]);
    expect(parseCollapsed(null)).toEqual([]);
    expect(toggleId(['p1'], '')).toEqual(['p1', '']);
    expect(toggleId(['p1', ''], 'p1')).toEqual(['']);
  });
});
