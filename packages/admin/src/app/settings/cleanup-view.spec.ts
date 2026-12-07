import type { CleanupItem, Project } from '@jeko/shared';
import { describe, expect, it } from 'vitest';
import { cleanupGroups, cleanupRisk, safeBytes } from './cleanup-view';

const project = (id: string, name: string): Project => ({
  id,
  name,
  path: `C:\\${name}`,
  workflow: null,
  createdAt: '2026-01-01T00:00:00.000Z',
});

const item = (id: string, over: Partial<CleanupItem> = {}): CleanupItem => ({
  id,
  kind: 'sessions',
  project: null,
  bytes: 0,
  ...over,
});

describe('pulizia', () => {
  it('raggruppa per progetto, i più ingombranti prima e gli altri in fondo', () => {
    const p = [project('a', 'Alfa'), project('b', 'Beta')];
    const groups = cleanupGroups(
      [
        item('1', { project: null, bytes: 900 }),
        item('2', { project: 'a', bytes: 10 }),
        item('3', { project: 'b', bytes: 50 }),
        item('4', { project: 'a', bytes: 30 }),
        item('5', { project: 'tolto', bytes: 5 }),
      ],
      p,
    );
    expect(groups.map((g) => [g.name, g.bytes])).toEqual([
      ['Beta', 50],
      ['Alfa', 40],
      [null, 905],
    ]);
    expect(groups[1]!.items.map((i) => i.id)).toEqual(['4', '2']);
  });

  it('segnala le voci rischiose e conta solo lo spazio sicuro', () => {
    const dirty = item('w', { kind: 'worktree', dirty: true, merged: true, bytes: 100 });
    const unmerged = item('b', { kind: 'branch', merged: false });
    const locked = item('l', { kind: 'worktree', merged: true, locked: true, bytes: 7 });
    const ok = item('s', { bytes: 3 });
    expect(cleanupRisk(dirty)).toBe('dirty');
    expect(cleanupRisk(unmerged)).toBe('unmerged');
    expect(cleanupRisk(ok)).toBeNull();
    expect(safeBytes([dirty, unmerged, locked, ok])).toBe(3);
  });
});
