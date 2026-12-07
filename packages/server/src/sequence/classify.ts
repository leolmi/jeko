import type { UsageLimits } from '@jeko/shared';

/** Attesa prima di riprovare dopo un problema di rete. */
export const NETWORK_RETRY_MS = 5 * 60_000;
/** Nuovi tentativi dopo problemi di rete, poi la coda va in pausa. */
export const NETWORK_RETRIES = 5;
/** Limite d'uso senza ora di reset nota: si riprova dopo un po'. */
export const LIMIT_RETRY_MS = 30 * 60_000;

const LIMIT =
  /usage limit|hit your (?:usage )?limit|limit reached|rate.?limit|quota|resets? (?:at )?\d|credit balance/i;
const NETWORK =
  /ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|socket hang up|fetch failed|network|connection (?:error|refused|reset)|timed? ?out|overloaded|API Error:? 5\d\d|\b(?:502|503|504|529)\b|service unavailable|bad gateway/i;

export type Failure =
  | { reason: 'limit'; until: string }
  | { reason: 'network' }
  | { reason: 'interrupted' }
  | { reason: 'failed' };

/** Reset più lontano tra le finestre esaurite, se è nel futuro. */
export function limitReset(limits: UsageLimits | null, now: Date): string | null {
  let until: string | null = null;
  for (const w of limits?.windows ?? []) {
    const spent = w.utilization >= 1 || w.status === 'rejected';
    if (!spent || !w.resetsAt || Date.parse(w.resetsAt) <= now.getTime()) continue;
    if (!until || w.resetsAt > until) until = w.resetsAt;
  }
  return until;
}

/** Perché il turno è fallito, dal testo dell'errore e dagli ultimi limiti d'uso. */
export function classifyFailure(output: string, limits: UsageLimits | null, now: Date): Failure {
  const text = output.trim();
  if (text === 'Turno interrotto') return { reason: 'interrupted' };
  if (LIMIT.test(text)) {
    // `Claude AI usage limit reached|1765123200`: l'ora del reset in secondi.
    const epoch = /\|(\d{10})\b/.exec(text)?.[1];
    const fromText = epoch ? new Date(Number(epoch) * 1000) : null;
    const until =
      limitReset(limits, now) ??
      (fromText && fromText > now ? fromText.toISOString() : null) ??
      new Date(now.getTime() + LIMIT_RETRY_MS).toISOString();
    return { reason: 'limit', until };
  }
  if (NETWORK.test(text)) return { reason: 'network' };
  return { reason: 'failed' };
}

/** Messaggio per riprendere la nota dopo un turno fallito (con o senza sessione). */
export function retryMessage(request: string): string {
  return `Il turno precedente si è interrotto prima di finire. Riprendi e completa il lavoro richiesto:\n\n${request}`;
}
