import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { UsageLimits } from '@jeko/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp, type JekoApp } from '../app.js';
import { classifyFailure, limitReset, retryMessage } from './classify.js';

const NOW = new Date('2026-12-07T10:00:00Z');

describe('errori dei turni', () => {
  const limits: UsageLimits = {
    agent: 'claude',
    at: NOW.toISOString(),
    windows: [
      { id: 'five_hour', utilization: 1, resetsAt: '2026-12-07T13:00:00.000Z' },
      { id: 'seven_day', utilization: 0.4, resetsAt: '2026-12-10T00:00:00.000Z' },
    ],
  };

  it('riconosce il limite d’uso e prende l’ora del reset', () => {
    expect(classifyFailure("You've hit your limit · resets 3pm", limits, NOW)).toEqual({
      reason: 'limit',
      until: '2026-12-07T13:00:00.000Z',
    });
    // Senza limiti noti: l'ora nel testo, o fra un po'.
    expect(classifyFailure('Claude AI usage limit reached|1796648400', null, NOW)).toEqual({
      reason: 'limit',
      until: new Date(1796648400 * 1000).toISOString(),
    });
    expect(classifyFailure('usage limit reached', null, NOW)).toEqual({
      reason: 'limit',
      until: '2026-12-07T10:30:00.000Z',
    });
  });

  it('riconosce rete, interruzione ed errori qualsiasi', () => {
    expect(classifyFailure('API Error: Connection error.', null, NOW).reason).toBe('network');
    expect(classifyFailure('Turno di Claude interrotto:\nfetch failed', null, NOW).reason).toBe(
      'network',
    );
    expect(classifyFailure('API Error: 529 Overloaded', null, NOW).reason).toBe('network');
    expect(classifyFailure('Turno interrotto', null, NOW).reason).toBe('interrupted');
    expect(classifyFailure('Errore di sintassi nel file', null, NOW).reason).toBe('failed');
  });

  it('il reset vale solo per le finestre esaurite e future', () => {
    expect(limitReset(limits, NOW)).toBe('2026-12-07T13:00:00.000Z');
    expect(limitReset(limits, new Date('2026-12-07T14:00:00Z'))).toBeNull();
    expect(limitReset(null, NOW)).toBeNull();
  });

  it('la ripresa ripete la richiesta', () => {
    expect(retryMessage('Fai X')).toMatch(/Fai X$/);
  });
});

describe('code dei progetti', () => {
  let app: JekoApp;
  const sent: { type: string; [k: string]: unknown }[] = [];
  let say: (msg: object) => void;
  let seq = 0;

  beforeEach(async () => {
    app = await buildApp({ dataDir: mkdtempSync(join(tmpdir(), 'jeko-coda-')) });
    await app.ready();
    sent.length = 0;
    const handlers: Record<string, (d?: unknown) => void> = {};
    app.jeko.hub.attachRunner({
      OPEN: 1,
      readyState: 1,
      send: (d) => void sent.push(JSON.parse(d) as (typeof sent)[number]),
      close: () => undefined,
      on: (event: string, fn: (d?: unknown) => void) => void (handlers[event] = fn),
    });
    say = (msg) => handlers['message']!(JSON.stringify(msg));
    say({ type: 'hello', runnerId: 'pc', version: '0', activeRuns: [] });
  });

  afterEach(() => app.close());

  const started = () => sent.filter((m) => m.type === 'run.start');
  /** Il runner finto chiude il turno del task (riuscito o no) e chiede il messaggio seguente. */
  const turn = (runId: string, ok: boolean, output = 'fatto') => {
    say({
      type: 'run.event',
      seq: ++seq,
      event: { runId, type: 'step.finished', stepId: 'diretto', ok, output },
    });
    say({
      type: 'run.prompt',
      runId,
      promptId: crypto.randomUUID(),
      prompt: { kind: 'ask', stepId: 'seguito', question: 'Altro?', required: false },
    });
  };
  const finish = (runId: string) =>
    say({ type: 'run.event', seq: ++seq, event: { runId, type: 'run.finished', status: 'done' } });
  const sequences = async () =>
    (await app.inject('/api/sequences')).json() as {
      status: string;
      reason?: string;
      noteIds: string[];
      done: number;
      current?: { noteId: string; runId: string };
    }[];
  const notes = async () =>
    (await app.inject('/api/notes')).json() as { id: string; status?: string; runId?: string }[];

  it('lavora le note una dopo l’altra e si ferma per il limite d’uso', async () => {
    const project = (
      await app.inject({
        method: 'POST',
        url: '/api/projects',
        payload: { name: 'Coda', path: 'C:\\dev\\coda' },
      })
    ).json() as { id: string };
    const add = async (body: string) =>
      (
        await app.inject({
          method: 'POST',
          url: '/api/notes',
          payload: { body, projectId: project.id },
        })
      ).json() as { id: string };
    const [a, b] = [await add('Nota A'), await add('Nota B')];

    const put = await app.inject({
      method: 'PUT',
      url: `/api/sequences/${project.id}`,
      payload: { noteIds: [a.id, b.id], mode: 'headless' },
    });
    expect(put.statusCode).toBe(200);
    // Parte la prima nota, come task diretto nella cartella del progetto.
    await vi.waitFor(() => expect(started()).toHaveLength(1));
    expect(started()[0]).toMatchObject({
      request: 'Nota A',
      cwd: 'C:\\dev\\coda',
      mode: 'headless',
    });
    const runA = started()[0]!['runId'] as string;
    expect((await notes()).find((n) => n.id === a.id)).toMatchObject({
      status: 'working',
      runId: runA,
    });

    // Turno riuscito: il task si chiude (nessun messaggio)…
    turn(runA, true);
    await vi.waitFor(() =>
      expect(
        sent.some(
          (m) =>
            m.type === 'run.answer' &&
            m['runId'] === runA &&
            (m['answer'] as { value: unknown }).value === null,
        ),
      ).toBe(true),
    );
    // …e chiuso il task, la nota è lavorata e parte la seguente.
    finish(runA);
    await vi.waitFor(() => expect(started()).toHaveLength(2));
    expect((await notes()).find((n) => n.id === a.id)?.status).toBe('done');
    const runB = started()[1]!['runId'] as string;
    expect((await sequences())[0]).toMatchObject({ done: 1, current: { noteId: b.id } });

    // Limite d'uso: la coda aspetta il reset, il task resta aperto.
    turn(runB, false, "You've hit your limit · resets 3pm");
    await vi.waitFor(async () =>
      expect((await sequences())[0]).toMatchObject({ status: 'waiting', reason: 'limit' }),
    );
    // Ripresa a mano: si riprova nello stesso task.
    sent.length = 0;
    await app.inject({ method: 'POST', url: `/api/sequences/${project.id}/resume` });
    await vi.waitFor(() =>
      expect(
        sent.find((m) => m.type === 'run.answer' && m['runId'] === runB)?.['answer'],
      ).toMatchObject({ value: retryMessage('Nota B') }),
    );

    // Errore qualsiasi: pausa, finché l'utente non decide.
    turn(runB, false, 'Errore strano');
    await vi.waitFor(async () =>
      expect((await sequences())[0]).toMatchObject({ status: 'paused', reason: 'failed' }),
    );

    // Riuscito dopo la ripresa: finite le note, la coda sparisce.
    await app.inject({ method: 'POST', url: `/api/sequences/${project.id}/resume` });
    turn(runB, true);
    await vi.waitFor(() =>
      expect(
        sent.some(
          (m) =>
            m.type === 'run.answer' &&
            m['runId'] === runB &&
            (m['answer'] as { value: unknown }).value === null,
        ),
      ).toBe(true),
    );
    finish(runB);
    await vi.waitFor(async () => expect(await sequences()).toEqual([]));
    expect((await notes()).find((n) => n.id === b.id)?.status).toBe('done');
  });

  it('una nota fissa si ripete in coda e resta da fare', async () => {
    const project = (
      await app.inject({
        method: 'POST',
        url: '/api/projects',
        payload: { name: 'Fissa', path: 'C:\\dev\\fissa' },
      })
    ).json() as { id: string };
    const add = async (body: string) =>
      (
        await app.inject({
          method: 'POST',
          url: '/api/notes',
          payload: { body, projectId: project.id },
        })
      ).json() as { id: string };
    const [a, pin] = [await add('Nota A'), await add('Commit e push')];
    await app.inject({ method: 'PATCH', url: `/api/notes/${pin.id}`, payload: { pinned: true } });

    // Le note normali ripetute contano una volta, le fisse no.
    await app.inject({
      method: 'PUT',
      url: `/api/sequences/${project.id}`,
      payload: { noteIds: [pin.id, a.id, a.id, pin.id], mode: 'headless' },
    });
    for (const [i, body] of ['Commit e push', 'Nota A', 'Commit e push'].entries()) {
      await vi.waitFor(() => expect(started()).toHaveLength(i + 1));
      expect(started()[i]).toMatchObject({ request: body });
      const runId = started()[i]!['runId'] as string;
      turn(runId, true);
      await vi.waitFor(() =>
        expect(sent.some((m) => m.type === 'run.answer' && m['runId'] === runId)).toBe(true),
      );
      finish(runId);
    }
    await vi.waitFor(async () => expect(await sequences()).toEqual([]));
    const list = await notes();
    expect(list.find((n) => n.id === pin.id)?.status).toBeUndefined();
    expect(list.find((n) => n.id === a.id)?.status).toBe('done');
  });

  it('togliendo l’ultima nota la coda in attesa dell’inizio sparisce', async () => {
    const project = (
      await app.inject({
        method: 'POST',
        url: '/api/projects',
        payload: { name: 'Vuota', path: 'C:\\dev\\vuota' },
      })
    ).json() as { id: string };
    const a = (
      await app.inject({
        method: 'POST',
        url: '/api/notes',
        payload: { body: 'Nota A', projectId: project.id },
      })
    ).json() as { id: string };
    const url = `/api/sequences/${project.id}`;
    const startAt = new Date(Date.now() + 3600_000).toISOString();
    await app.inject({ method: 'PUT', url, payload: { noteIds: [a.id], startAt } });
    expect(await sequences()).toMatchObject([{ status: 'waiting', reason: 'start' }]);

    const res = await app.inject({ method: 'PUT', url, payload: { noteIds: [] } });
    expect(res.json()).toEqual({ sequence: null });
    expect(await sequences()).toEqual([]);
    expect(started()).toHaveLength(0);
  });

  it('non accetta progetti sconosciuti', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/sequences/00000000-0000-4000-8000-000000000000',
      payload: { noteIds: [] },
    });
    expect(res.statusCode).toBe(404);
  });
});
