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

/** Percentuale intera, da 0 a 100. */
export const percent = (used: number) => Math.round(Math.min(1, Math.max(0, used)) * 100);
