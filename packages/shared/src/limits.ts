import { Type, type Static } from '@sinclair/typebox';
import { AgentId, Timestamp } from './contract.js';
import { MODEL_ALIASES } from './workflow/schema.js';

/** Finestra dei limiti d'uso dell'abbonamento (es. `five_hour`, `seven_day`, `seven_day_opus`). */
export const UsageWindowSchema = Type.Object({
  id: Type.String({ minLength: 1, maxLength: 100 }),
  /** Quota usata: 0 = niente, 1 = esaurita. */
  utilization: Type.Number({ minimum: 0 }),
  /** Quando la quota si azzera. */
  resetsAt: Type.Optional(Timestamp),
  /** Stato riportato dall'agente (es. `allowed`, `allowed_warning`, `rejected`). */
  status: Type.Optional(Type.String({ maxLength: 100 })),
});
export type UsageWindow = Static<typeof UsageWindowSchema>;

/** Ultimi limiti d'uso riportati da un agente durante un turno. */
export const UsageLimitsSchema = Type.Object({
  agent: AgentId,
  windows: Type.Array(UsageWindowSchema, { maxItems: 50 }),
  /** Stato dell'uso oltre il piano (extra usage), se l'agente lo dice. */
  overage: Type.Optional(Type.String({ maxLength: 100 })),
  /** Quando sono stati letti. */
  at: Timestamp,
});
export type UsageLimits = Static<typeof UsageLimitsSchema>;

/** Famiglia di modelli a cui è riservata la finestra (es. `seven_day_opus` → opus), o null. */
export function windowModel(id: string): string | null {
  const last = id.split('_').at(-1) ?? '';
  return (MODEL_ALIASES as readonly string[]).includes(last) ? last : null;
}

/**
 * Finestra più vicina al limite tra quelle che valgono per il modello: quelle di tutti i
 * modelli e quelle della sua famiglia (senza modello noto, tutte). Null se non ce ne sono.
 */
export function limitPeak(limits: UsageLimits | null, model?: string | null): UsageWindow | null {
  let peak: UsageWindow | null = null;
  for (const w of limits?.windows ?? []) {
    const only = windowModel(w.id);
    if (only && model && !model.toLowerCase().includes(only)) continue;
    if (!peak || w.utilization > peak.utilization) peak = w;
  }
  return peak;
}
