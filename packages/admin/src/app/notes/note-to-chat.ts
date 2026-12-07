import { FINAL_STATUSES, type RunSummary } from '@jeko/shared';

/** Dove va una nota aperta in chat. */
export type NoteChatPlan =
  /** Nessuna chat al lavoro: ne parte una nuova. */
  | { kind: 'new' }
  /** Chat al lavoro sullo stesso progetto: la nota va in coda al suo task. */
  | { kind: 'queue'; runId: string }
  /** Chat al lavoro su un altro progetto (o nessuno): la sostituisce, senza chiuderla. */
  | { kind: 'replace'; runId: string };

/**
 * Decide dove va la nota, dato l'ultimo task della chat in corso e il suo progetto (null se
 * la chat non è ancora passata a un progetto).
 */
export function noteChatPlan(
  head: RunSummary | undefined,
  headProjectId: string | null,
  noteProjectId: string | null,
): NoteChatPlan {
  if (!head || FINAL_STATUSES.includes(head.status)) return { kind: 'new' };
  if (headProjectId && headProjectId === noteProjectId) return { kind: 'queue', runId: head.id };
  return { kind: 'replace', runId: head.id };
}
