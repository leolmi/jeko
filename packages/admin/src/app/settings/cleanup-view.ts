import type { CleanupItem, Project } from '@jeko/shared';

/** Voci della pulizia di un progetto (o fuori dai progetti: `id` null). */
export interface CleanupGroup {
  id: string | null;
  name: string | null;
  bytes: number;
  items: CleanupItem[];
}

/** Perché eliminare una voce farebbe perdere qualcosa; null = sicura. */
export type CleanupRisk = 'dirty' | 'unmerged' | null;

export function cleanupRisk(item: CleanupItem): CleanupRisk {
  if (item.dirty) return 'dirty';
  if ((item.kind === 'worktree' || item.kind === 'branch') && item.merged === false)
    return 'unmerged';
  return null;
}

/**
 * Voci per progetto, nell'ordine dei progetti più ingombranti; quelle fuori dai progetti (o di
 * progetti tolti da Jeko) per ultime. Dentro ogni gruppo, le più ingombranti prima.
 */
export function cleanupGroups(items: CleanupItem[], projects: Project[]): CleanupGroup[] {
  const names = new Map(projects.map((p) => [p.id, p.name]));
  const groups = new Map<string | null, CleanupGroup>();
  for (const item of items) {
    const id = item.project && names.has(item.project) ? item.project : null;
    const g = groups.get(id) ?? { id, name: id ? names.get(id)! : null, bytes: 0, items: [] };
    g.bytes += item.bytes;
    g.items.push(item);
    groups.set(id, g);
  }
  for (const g of groups.values()) g.items.sort((a, b) => b.bytes - a.bytes);
  return [...groups.values()].sort((a, b) =>
    a.id === null ? 1 : b.id === null ? -1 : b.bytes - a.bytes,
  );
}

/** Spazio liberabile senza rischi (le voci in uso escluse). */
export function safeBytes(items: CleanupItem[]): number {
  return items.filter((i) => !i.locked && !cleanupRisk(i)).reduce((sum, i) => sum + i.bytes, 0);
}
