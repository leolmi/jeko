import { Type, type Static } from '@sinclair/typebox';
import { DIRECT_FOLLOW_UP, DIRECT_WORKFLOW } from './direct.js';
import type { RunState } from './run.js';
import type { Workflow } from './schema.js';

/** Un pallino del percorso di una run: un passo del workflow o un turno di un task diretto. */
export const StepMarkSchema = Type.Union([
  Type.Literal('done'),
  Type.Literal('failed'),
  Type.Literal('skipped'),
  Type.Literal('current'),
  Type.Literal('pending'),
]);
export type StepMark = Static<typeof StepMarkSchema>;

const ACTIVE = ['queued', 'running', 'waiting'];
const FAILED = ['failed', 'rejected'];

interface PathInput {
  workflow: string;
  status: string;
  definition: Workflow | null;
  state: RunState | null;
  /** Richieste all'utente: una domanda di seguito in attesa vuol dire nessun turno in corso. */
  prompts?: { status: string; prompt: { stepId?: string } }[];
}

/**
 * Percorso della run per l'elenco dei task. Workflow: un pallino per passo, fatto, fallito o
 * saltato fino al passo attuale e da fare dopo. Task diretto: un pallino per turno eseguito,
 * più quello in corso.
 */
export function runPath({ workflow, status, definition, state, prompts }: PathInput): StepMark[] {
  const results = state?.steps ?? {};
  const active = ACTIVE.includes(status);
  if (workflow === DIRECT_WORKFLOW) {
    const marks = Object.entries(results)
      .map(([id, r]) => ({ n: Number(id.split('-')[1] ?? 1), r }))
      .sort((a, b) => a.n - b.n)
      .map(({ r }): StepMark => (r.ok ? 'done' : 'failed'));
    const waiting = prompts?.some(
      (p) => p.status === 'pending' && p.prompt.stepId === DIRECT_FOLLOW_UP,
    );
    if (active && !waiting) marks.push('current');
    else if (FAILED.includes(status) && !marks.includes('failed')) marks.push('failed');
    return marks;
  }
  const steps = definition?.steps ?? [];
  const index = state?.stepIndex ?? 0;
  return steps.map((step, i): StepMark => {
    const r = results[step.id];
    if (i === index && active) return 'current';
    if (i === index && FAILED.includes(status) && !r?.ok) return 'failed';
    if (r) return r.ok ? 'done' : 'failed';
    return i < index ? 'skipped' : 'pending';
  });
}

/** Lunghezza massima del testo di un turno nell'elenco dei task. */
const TURN_TEXT = 200;
/** Come `collapsePath` nell'admin: oltre TURN_MAX pallini si vedono solo i bordi. */
const TURN_MAX = 12;
const TURN_EDGE = 5;

interface TurnsInput {
  workflow: string;
  request: string;
  blank?: boolean;
  prompts?: {
    prompt: { stepId?: string };
    answer?: { kind: string; value?: unknown; newSession?: boolean } | null;
  }[];
}

/**
 * Task diretto: gli indici dei pallini (turni) che aprono una nuova sessione di claude nello
 * stesso task. Il primo turno non conta: è l'inizio, non una ripresa.
 */
export function sessionBreaks({
  workflow,
  request,
  blank,
  prompts,
}: Omit<TurnsInput, 'request'> & { request?: string }): number[] {
  if (workflow !== DIRECT_WORKFLOW) return [];
  const breaks: number[] = [];
  // Nuova sessione con il messaggio di continuazione: quello è il primo turno.
  let turn = blank && !request?.trim() ? 0 : 1;
  let renewed = false;
  for (const { prompt, answer } of prompts ?? []) {
    if (prompt.stepId !== DIRECT_FOLLOW_UP || answer?.kind !== 'ask') continue;
    if (answer.newSession) {
      renewed = true;
      continue;
    }
    const text = typeof answer.value === 'string' ? answer.value.trim() : '';
    if (!text) continue;
    if (renewed && turn > 0) breaks.push(turn);
    renewed = false;
    turn++;
  }
  return breaks;
}

/**
 * Task diretto: il messaggio che ha avviato ciascun turno, nell'ordine dei pallini (la
 * richiesta, poi i messaggi seguenti). Accorciato; vuoto per i workflow.
 */
export function turnTexts({ workflow, request, blank, prompts }: TurnsInput): string[] {
  if (workflow !== DIRECT_WORKFLOW) return [];
  const texts = blank && !request.trim() ? [] : [request];
  for (const { prompt, answer } of prompts ?? []) {
    if (prompt.stepId !== DIRECT_FOLLOW_UP || answer?.kind !== 'ask') continue;
    const text = typeof answer.value === 'string' ? answer.value.trim() : '';
    if (text) texts.push(text);
  }
  // Oltre i 12 pallini l'elenco mostra i primi 5 e gli ultimi 5 (più quello in corso):
  // i testi di mezzo non si vedono, restano vuoti per non appesantire i messaggi.
  return texts.map((t, i) => {
    if (texts.length > TURN_MAX && i >= TURN_EDGE && i < texts.length - TURN_EDGE - 1) return '';
    return t.length > TURN_TEXT ? `${t.slice(0, TURN_TEXT - 1)}…` : t;
  });
}
