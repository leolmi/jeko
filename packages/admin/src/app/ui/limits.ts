import { limitPeak, type UsageLimits, type UsageWindow } from '@jeko/shared';

/** Quota usata adesso: dopo l'azzeramento è 0 anche se il dato è vecchio. */
export function usedNow(w: UsageWindow, now: number): number {
  return w.resetsAt && Date.parse(w.resetsAt) <= now ? 0 : Math.min(1, w.utilization);
}

/** Finestra più piena adesso per il modello (vedi `limitPeak`), con la quota attuale. */
export function peakNow(
  limits: UsageLimits | null,
  model: string | null | undefined,
  now: number,
): UsageWindow | null {
  if (!limits) return null;
  const windows = limits.windows.map((w) => ({ ...w, utilization: usedNow(w, now) }));
  return limitPeak({ ...limits, windows }, model);
}

/** Colore della quota: verde a 0, giallo a metà, rosso a 1, con passaggio graduale. */
export function limitColor(used: number): string {
  const p = Math.min(1, Math.max(0, used));
  return `hsl(${Math.round(120 * (1 - p))} 75% 45%)`;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Durata della finestra dall'id (`five_hour`, `seven_day`, `seven_day_opus`…); null se ignota. */
export function windowSpan(id: string): number | null {
  if (id.startsWith('five_hour')) return 5 * HOUR;
  if (id.startsWith('seven_day')) return 7 * DAY;
  return null;
}

/** Parte della finestra già trascorsa, da 0 a 1; null senza azzeramento o durata nota. */
export function elapsed(w: UsageWindow, now: number): number | null {
  const span = windowSpan(w.id);
  if (!w.resetsAt || !span) return null;
  const left = Date.parse(w.resetsAt) - now;
  return Math.min(1, Math.max(0, 1 - left / span));
}

/** A che punto si è della sessione di 5 ore (0..1); null se non è in corso o non si sa. */
export function sessionElapsed(windows: UsageWindow[], now: number): number | null {
  const w = windows.find((x) => x.id === 'five_hour');
  if (!w?.resetsAt || Date.parse(w.resetsAt) <= now) return null;
  return elapsed(w, now);
}

/** Tempo che manca, compatto: `45 min`, `2 h 14 min`, `3 g 4 h` (unità per lingua). */
export function remaining(ms: number, units: { d: string; h: string; m: string }): string {
  const mins = Math.max(0, Math.ceil(ms / 60_000));
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  const m = mins % 60;
  if (d) return h ? `${d} ${units.d} ${h} ${units.h}` : `${d} ${units.d}`;
  if (h) return m ? `${h} ${units.h} ${m} ${units.m}` : `${h} ${units.h}`;
  return `${m} ${units.m}`;
}

/** Percentuale intera, da 0 a 100. */
export const percent = (used: number) => Math.round(Math.min(1, Math.max(0, used)) * 100);
