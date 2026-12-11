import {
  DIRECT_FOLLOW_UP,
  type Attachment,
  FINAL_STATUSES,
  type PromptRecord,
  type RunDetail,
  type RunSummary,
} from '@jeko/shared';
import { buildTimeline } from './timeline';

/** Cosa si vede della chat essenziale: messaggi, risposte, domande e cambi di progetto. */
export type EssentialItem =
  | { kind: 'user'; key: string; runId: string; text: string; attachments?: Attachment[] }
  | { kind: 'agent'; key: string; text: string }
  /** Da qui il lavoro continua nel progetto (task a cui la chat l'ha passato). */
  | { kind: 'switch'; key: string; runId: string; project: string }
  | { kind: 'prompt'; key: string; runId: string; record: PromptRecord }
  | { kind: 'error'; key: string; text: string };

/**
 * Task della chat in ordine: dalla radice, seguendo i passaggi di lavoro (`next`). Si ferma
 * a un task che manca (eliminato) o già visto. Una nuova sessione (task vuoto nato da un
 * passaggio) azzera la chat: si vede da lì in poi.
 */
export function chatChain(rootId: string | null, runs: RunSummary[]): RunSummary[] {
  const chain = fullChain(rootId, runs);
  for (let i = chain.length - 1; i > 0; i--) if (chain[i]!.blank) return chain.slice(i);
  return chain;
}

function fullChain(rootId: string | null, runs: RunSummary[]): RunSummary[] {
  const byId = new Map(runs.map((r) => [r.id, r]));
  const chain: RunSummary[] = [];
  const seen = new Set<string>();
  for (let id = rootId; id && !seen.has(id);) {
    const run = byId.get(id);
    if (!run) break;
    chain.push(run);
    seen.add(id);
    id = run.next ?? null;
  }
  return chain;
}

/**
 * Solo l'essenziale di un task: i messaggi dell'utente, le risposte di claude, le domande e gli
 * errori. La richiesta di un task nato da un passaggio l'ha scritta claude: diventa il cambio
 * di progetto (in una nuova sessione è il messaggio di continuazione: si vede come messaggio).
 */
export function essentialItems(run: RunDetail, project: string): EssentialItem[] {
  const out: EssentialItem[] = [];
  const k = (key: string) => `${run.id}:${key}`;
  for (const item of buildTimeline(run)) {
    switch (item.kind) {
      case 'request':
        if (item.key === 'request' && run.parent && !run.blank)
          out.push({ kind: 'switch', key: k(item.key), runId: run.id, project });
        else
          out.push({
            kind: 'user',
            key: k(item.key),
            runId: run.id,
            text: item.text,
            ...(item.attachments?.length && { attachments: item.attachments }),
          });
        break;
      case 'step':
        if (item.output && (item.state === 'ok' || item.state === 'failed'))
          out.push({ kind: 'agent', key: k(item.key), text: item.output });
        break;
      case 'prompt':
        out.push({ kind: 'prompt', key: k(item.key), runId: run.id, record: item.record });
        break;
      case 'finished':
        if (item.status === 'failed' && item.error)
          out.push({ kind: 'error', key: k(item.key), text: item.error });
        break;
      default:
        break;
    }
  }
  return out;
}

/** Da qui in su si propone di rinnovare la sessione. */
export const SESSION_FULL = 0.7;

/**
 * Quanto è piena la sessione di claude del task (0–1), dall'ultimo turno che lo riporta; null
 * se non si sa o se dopo l'utente ha rinnovato la sessione nello stesso task.
 */
export function sessionFill(run: RunDetail | undefined): number | null {
  if (!run) return null;
  for (let i = run.events.length - 1; i >= 0; i--) {
    const e = run.events[i]!.event;
    if (e.type === 'state' && e.state.renewed && !e.state.sessionId) return null;
    if (e.type === 'step.finished' && e.context)
      return Math.min(1, e.context.used / e.context.window);
  }
  return null;
}

/**
 * L'ultima risposta di claude propone di passare a una nuova sessione con un messaggio da
 * incollare (in un blocco di codice): si può rinnovare anche se la sessione non è piena.
 */
export function proposesNewSession(items: EssentialItem[]): boolean {
  const last = items.at(-1);
  if (last?.kind !== 'agent') return false;
  return /```/.test(last.text) && /nuova sessione|new session/i.test(last.text);
}

/** Richiesta aperta del task: il messaggio seguente o una domanda di claude; null se nessuna. */
export function pendingPrompt(run: RunDetail | undefined): PromptRecord | null {
  if (!run || FINAL_STATUSES.includes(run.status)) return null;
  const open = run.prompts.filter((p) => p.status === 'pending');
  // Una domanda di claude viene prima del messaggio seguente (che arriva a fine turno).
  return open.find((p) => p.prompt.stepId !== DIRECT_FOLLOW_UP) ?? open[0] ?? null;
}
