import { describe, expect, it } from 'vitest';
import { directWorkflow, DIRECT_FOLLOW_UP } from './direct.js';
import { runPath, sessionBreaks, turnTexts } from './path.js';
import type { RunState } from './run.js';
import type { Workflow } from './schema.js';

const wf = {
  name: 'demo',
  kind: 'develop',
  version: 1,
  steps: [
    { id: 'a', type: 'agent', instructions: 'x' },
    { id: 'b', type: 'agent', instructions: 'x' },
    { id: 'c', type: 'agent', instructions: 'x' },
    { id: 'd', type: 'agent', instructions: 'x' },
  ],
} as Workflow;

const state = (stepIndex: number, steps: RunState['steps']): RunState => ({
  stepIndex,
  values: {},
  retries: {},
  steps,
});
const ok = { ok: true, output: '' };
const ko = { ok: false, output: '' };

describe('percorso delle run', () => {
  it('workflow: fatti, saltati, in corso e da fare', () => {
    const s = state(2, { a: ok });
    expect(runPath({ workflow: 'demo', status: 'running', definition: wf, state: s })).toEqual([
      'done',
      'skipped',
      'current',
      'pending',
    ]);
  });

  it('workflow fallito: il passo attuale è rosso', () => {
    const s = state(1, { a: ok });
    expect(runPath({ workflow: 'demo', status: 'failed', definition: wf, state: s })).toEqual([
      'done',
      'failed',
      'pending',
      'pending',
    ]);
  });

  it('workflow appena in coda: tutto da fare tranne il primo', () => {
    expect(runPath({ workflow: 'demo', status: 'queued', definition: wf, state: null })).toEqual([
      'current',
      'pending',
      'pending',
      'pending',
    ]);
  });

  it('task diretto: un pallino per turno, più quello in corso', () => {
    const definition = directWorkflow();
    const s = state(1, { diretto: ok, 'diretto-3': ko, 'diretto-2': ok });
    expect(runPath({ workflow: 'diretto', status: 'running', definition, state: s })).toEqual([
      'done',
      'done',
      'failed',
      'current',
    ]);
    // In attesa del messaggio seguente non c'è un turno in corso.
    const prompts = [{ status: 'pending', prompt: { stepId: DIRECT_FOLLOW_UP } }];
    expect(
      runPath({ workflow: 'diretto', status: 'waiting', definition, state: s, prompts }),
    ).toEqual(['done', 'done', 'failed']);
  });

  it('task diretto: il messaggio di ogni turno, nell’ordine', () => {
    const ask = (value: string) => ({
      prompt: { stepId: DIRECT_FOLLOW_UP },
      answer: { kind: 'ask', value },
    });
    const prompts = [ask('secondo'), { prompt: { stepId: 'altro' } }, ask('  '), ask('terzo')];
    expect(turnTexts({ workflow: 'diretto', request: 'primo', prompts })).toEqual([
      'primo',
      'secondo',
      'terzo',
    ]);
    // Nuova sessione: il primo messaggio arriva coi seguiti...
    expect(turnTexts({ workflow: 'diretto', request: '', blank: true, prompts })).toEqual([
      'secondo',
      'terzo',
    ]);
    // ...o è il messaggio di continuazione, da cui parte.
    expect(turnTexts({ workflow: 'diretto', request: 'stato', blank: true, prompts })).toEqual([
      'stato',
      'secondo',
      'terzo',
    ]);
    expect(turnTexts({ workflow: 'demo', request: 'x' })).toEqual([]);
    expect(turnTexts({ workflow: 'diretto', request: 'a'.repeat(300) })[0]).toHaveLength(200);
    // Tanti turni: i testi di mezzo, che l'elenco non mostra, restano vuoti.
    const many = Array.from({ length: 19 }, (_, i) => ask(`t${i + 2}`));
    const texts = turnTexts({ workflow: 'diretto', request: 't1', prompts: many });
    expect(texts).toHaveLength(20);
    expect(texts.slice(0, 5)).toEqual(['t1', 't2', 't3', 't4', 't5']);
    expect(texts.slice(5, 14).every((t) => t === '')).toBe(true);
    expect(texts.slice(14)).toEqual(['t15', 't16', 't17', 't18', 't19', 't20']);
  });

  it('task diretto: i turni che aprono una nuova sessione', () => {
    const ask = (value: string) => ({
      prompt: { stepId: DIRECT_FOLLOW_UP },
      answer: { kind: 'ask', value },
    });
    const renew = {
      prompt: { stepId: DIRECT_FOLLOW_UP },
      answer: { kind: 'ask', value: null, newSession: true },
    };
    const prompts = [ask('2'), renew, renew, ask('3'), ask('4'), renew, ask('5')];
    expect(sessionBreaks({ workflow: 'diretto', prompts })).toEqual([2, 4]);
    // Senza turni prima, la nuova sessione non è una ripresa.
    expect(sessionBreaks({ workflow: 'diretto', blank: true, prompts: [renew, ask('1')] })).toEqual(
      [],
    );
    // Partita dal messaggio di continuazione: quello è il primo turno.
    const handoff = { workflow: 'diretto', request: 'stato', blank: true };
    expect(sessionBreaks({ ...handoff, prompts: [renew, ask('1')] })).toEqual([1]);
    expect(sessionBreaks({ workflow: 'demo', prompts })).toEqual([]);
  });
});
