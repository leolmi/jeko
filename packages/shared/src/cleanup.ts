import { type Static, Type } from '@sinclair/typebox';
import { Id, Timestamp } from './contract.js';

/**
 * Cosa si può eliminare: worktree git, branch locali, task chiusi da tempo, sessioni di claude
 * (di cartelle sparite o vecchie) e registri vecchi di Jeko.
 */
export const CleanupKindSchema = Type.Union([
  Type.Literal('worktree'),
  Type.Literal('branch'),
  Type.Literal('runs'),
  Type.Literal('sessions'),
  Type.Literal('log'),
]);
export type CleanupKind = Static<typeof CleanupKindSchema>;

export const CleanupItemSchema = Type.Object({
  /** Chiave opaca: si elimina solo ciò che l'analisi seguente ritrova con la stessa chiave. */
  id: Type.String(),
  kind: CleanupKindSchema,
  /** Progetto a cui appartiene; null = fuori dai progetti di Jeko. */
  project: Type.Union([Id, Type.Null()]),
  /** Cartella (worktree, sessioni) o file (registro); assente se sconosciuta. */
  path: Type.Optional(Type.String()),
  /** Branch del worktree o branch da eliminare. */
  branch: Type.Optional(Type.String()),
  /** Spazio occupato (0 se non si misura, es. una branch). */
  bytes: Type.Integer({ minimum: 0 }),
  /** Task o sessioni compresi. */
  count: Type.Optional(Type.Integer({ minimum: 0 })),
  /** Worktree con modifiche non salvate in un commit. */
  dirty: Type.Optional(Type.Boolean()),
  /** Branch (o worktree) già unita alla principale: eliminarla non perde lavoro. */
  merged: Type.Optional(Type.Boolean()),
  /** Worktree bloccato (in uso): non si elimina. */
  locked: Type.Optional(Type.Boolean()),
  /** La cartella non c'è più (worktree rimasto registrato, sessioni di una cartella sparita). */
  missing: Type.Optional(Type.Boolean()),
  /** Ultimo uso: modifica più recente o ultimo commit. */
  lastUsed: Type.Optional(Timestamp),
});
export type CleanupItem = Static<typeof CleanupItemSchema>;

export const CleanupReportSchema = Type.Object({
  /** Soglia usata: task e sessioni più vecchi di tanti giorni. */
  days: Type.Integer({ minimum: 1 }),
  items: Type.Array(CleanupItemSchema),
});
export type CleanupReport = Static<typeof CleanupReportSchema>;

export const CleanupDays = Type.Integer({ minimum: 1, maximum: 3650 });

export const CleanupRemoveSchema = Type.Object(
  {
    ids: Type.Array(Type.String({ minLength: 1, maxLength: 2000 }), {
      minItems: 1,
      maxItems: 500,
      uniqueItems: true,
    }),
    days: CleanupDays,
  },
  { additionalProperties: false },
);
export type CleanupRemove = Static<typeof CleanupRemoveSchema>;

export const CleanupResultSchema = Type.Object({
  removed: Type.Array(Type.String()),
  failed: Type.Array(Type.Object({ id: Type.String(), message: Type.String() })),
});
export type CleanupResult = Static<typeof CleanupResultSchema>;
