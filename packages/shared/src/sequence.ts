import { Type, type Static } from '@sinclair/typebox';
import { Id, Timestamp } from './contract.js';
import { RunModeSchema } from './workflow/schema.js';

/**
 * Coda di un progetto: note da fare trasformate in task diretti una dopo l'altra, senza
 * qualcuno davanti. Ogni nota parte quando la precedente ha finito il turno: riuscito, il task
 * si chiude e la nota è lavorata. Un limite d'uso o un problema di rete fermano la coda fino
 * al reset (o a un nuovo tentativo); un errore diverso la mette in pausa.
 *
 * - `running`: lavora (o aspetta che il task della nota in corso finisca, o una risposta);
 * - `waiting`: ferma fino a `until` (ora d'inizio scelta, reset del limite, nuovo tentativo);
 * - `paused`: ferma finché l'utente non la riprende.
 */
export const SequenceStatusSchema = Type.Union([
  Type.Literal('running'),
  Type.Literal('waiting'),
  Type.Literal('paused'),
]);
export type SequenceStatus = Static<typeof SequenceStatusSchema>;

/**
 * Perché è ferma: `start` ora d'inizio, `limit` limite d'uso, `network` rete o servizio non
 * raggiungibile, `failed` turno o task fallito, `interrupted` turno interrotto o task annullato,
 * `user` pausa chiesta dall'utente.
 */
export const SequenceReasonSchema = Type.Union([
  Type.Literal('start'),
  Type.Literal('limit'),
  Type.Literal('network'),
  Type.Literal('failed'),
  Type.Literal('interrupted'),
  Type.Literal('user'),
]);
export type SequenceReason = Static<typeof SequenceReasonSchema>;

export const SequenceSchema = Type.Object({
  projectId: Id,
  /** Note ancora da avviare, nell'ordine (le fisse anche più volte). */
  noteIds: Type.Array(Id),
  /** Nota al lavoro e il suo task. */
  current: Type.Optional(
    Type.Object({
      noteId: Id,
      runId: Id,
      /** Richiesta del messaggio seguente già vista (turno fallito): si riprova da lì. */
      handled: Type.Optional(Type.String()),
      /** Nuovi tentativi fatti dopo problemi di rete. */
      retries: Type.Integer({ minimum: 0 }),
    }),
  ),
  mode: RunModeSchema,
  status: SequenceStatusSchema,
  reason: Type.Optional(SequenceReasonSchema),
  /** In attesa: quando riparte. */
  until: Type.Optional(Timestamp),
  /** Errore dell'ultimo turno fallito (accorciato). */
  error: Type.Optional(Type.String()),
  /** Note lavorate finora. */
  done: Type.Integer({ minimum: 0 }),
  updatedAt: Timestamp,
});
export type Sequence = Static<typeof SequenceSchema>;

/** Crea o cambia la coda del progetto: le note (da fare) in ordine, modalità, ora d'inizio. */
export const SetSequenceSchema = Type.Object(
  {
    /** Le note fisse possono esserci più volte. */
    noteIds: Type.Array(Id, { maxItems: 500 }),
    mode: Type.Optional(RunModeSchema),
    /** Non prima di quest'ora; null = subito. Assente = invariata. */
    startAt: Type.Optional(Type.Union([Timestamp, Type.Null()])),
  },
  { additionalProperties: false },
);
export type SetSequence = Static<typeof SetSequenceSchema>;
