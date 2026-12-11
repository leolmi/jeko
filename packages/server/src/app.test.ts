import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp, type JekoApp } from './app.js';

describe('server', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    app = await buildApp({ dataDir: mkdtempSync(join(tmpdir(), 'jeko-app-')) });
  });

  afterEach(() => app.close());

  it('risponde a /api/health', async () => {
    const res = await app.inject('/api/health');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: 'ok' });
  });

  it('aggiunge, legge e toglie un progetto', async () => {
    const add = (payload: object) => app.inject({ method: 'POST', url: '/api/projects', payload });
    const created = await add({ name: 'Jeko', path: 'C:\\dev\\jeko' });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ name: 'Jeko', path: 'C:\\dev\\jeko' });
    const list = await app.inject('/api/projects');
    expect(list.json()).toEqual([created.json()]);
    // La stessa cartella scritta in un altro modo è già usata.
    expect((await add({ name: 'Altro', path: 'c:/Dev/Jeko/' })).statusCode).toBe(409);

    const id = (created.json() as { id: string }).id;
    const del = () => app.inject({ method: 'DELETE', url: `/api/projects/${id}` });
    expect((await del()).statusCode).toBe(204);
    expect((await del()).statusCode).toBe(404);
    expect((await app.inject('/api/projects')).json()).toEqual([]);
  });

  it('gestisce le note, con o senza progetto', async () => {
    const project = (
      await app.inject({
        method: 'POST',
        url: '/api/projects',
        payload: { name: 'Jeko', path: 'C:\\dev\\jeko' },
      })
    ).json() as { id: string };
    const add = (payload: object) => app.inject({ method: 'POST', url: '/api/notes', payload });

    // Senza tipo è un'idea; senza progetto resta senza.
    const loose = await add({ body: '  Un progetto nuovo  ' });
    expect(loose.statusCode).toBe(201);
    expect(loose.json()).toMatchObject({ body: 'Un progetto nuovo', kind: 'idea' });
    expect(loose.json()).not.toHaveProperty('projectId');
    const note = (await add({ body: 'Bug', kind: 'issue', projectId: project.id })).json() as {
      id: string;
    };
    expect(note).toMatchObject({ projectId: project.id, kind: 'issue' });
    expect((await add({ body: '   ' })).statusCode).toBe(400);
    expect((await add({ body: 'x', kind: 'altro' })).statusCode).toBe(400);
    const ghost = '00000000-0000-4000-8000-000000000000';
    expect((await add({ body: 'x', projectId: ghost })).statusCode).toBe(422);

    const patch = (payload: object) =>
      app.inject({ method: 'PATCH', url: `/api/notes/${note.id}`, payload });
    const runId = '11111111-1111-4111-8111-111111111111';
    expect((await patch({ kind: 'idea', runId, status: 'working' })).json()).toMatchObject({
      kind: 'idea',
      runId,
      status: 'working',
    });
    expect((await patch({ status: 'done' })).json()).toMatchObject({ status: 'done' });
    expect((await patch({ status: 'altro' })).statusCode).toBe(400);
    const reopened = (await patch({ runId: null, status: null, projectId: null })).json() as object;
    expect(reopened).not.toHaveProperty('runId');
    expect(reopened).not.toHaveProperty('status');
    expect(reopened).not.toHaveProperty('projectId');
    expect((await patch({ projectId: ghost })).statusCode).toBe(422);
    await patch({ projectId: project.id });
    expect((await app.inject('/api/notes')).json()).toHaveLength(2);

    // Togliendo il progetto le sue note se ne vanno, le altre restano.
    await app.inject({ method: 'DELETE', url: `/api/projects/${project.id}` });
    expect((await patch({ body: 'y' })).statusCode).toBe(404);
    expect((await app.inject('/api/notes')).json()).toHaveLength(1);
  });

  it('conta i messaggi brevi inviati e li fa fissare o togliere', async () => {
    const start = (request: string) =>
      app.inject({
        method: 'POST',
        url: '/api/runs',
        payload: { request, mode: 'headless', cwd: 'C:/dev/x', direct: true },
      });
    await start('Fai i test.');
    await start('fai  i test');
    await start('una richiesta\nsu più righe');
    const list = async () =>
      (await app.inject('/api/phrases')).json() as {
        id: string;
        text: string;
        uses: number;
        pinned?: boolean;
      }[];
    // Le varianti sono la stessa voce, con l'ultima forma; le righe multiple non contano.
    expect(await list()).toMatchObject([{ text: 'fai  i test', uses: 2 }]);

    const pinned = await app.inject({
      method: 'POST',
      url: '/api/phrases',
      payload: { text: 'rilascia' },
    });
    expect(pinned.statusCode).toBe(201);
    expect(pinned.json()).toMatchObject({ text: 'rilascia', uses: 0, pinned: true });
    expect((await list())[0]?.text).toBe('rilascia');

    const { id } = pinned.json() as { id: string };
    const patched = await app.inject({
      method: 'PATCH',
      url: `/api/phrases/${id}`,
      payload: { pinned: false },
    });
    expect(patched.json()).not.toHaveProperty('pinned');
    expect((await app.inject({ method: 'DELETE', url: `/api/phrases/${id}` })).statusCode).toBe(
      204,
    );
    expect((await list()).map((p) => p.text)).toEqual(['fai  i test']);
  });

  it('salva i preferiti nel loro ordine', async () => {
    const add = async (name: string) =>
      (
        await app.inject({
          method: 'POST',
          url: '/api/projects',
          payload: { name, path: `C:\\dev\\${name}` },
        })
      ).json() as { id: string };
    const [a, b, c] = [await add('a'), await add('b'), await add('c')];
    const put = (payload: object) =>
      app.inject({ method: 'PUT', url: '/api/projects/favorites', payload });
    const favorites = async () =>
      Object.fromEntries(
        ((await app.inject('/api/projects')).json() as { id: string; favorite?: number }[]).map(
          (p) => [p.id, p.favorite],
        ),
      );

    // Un id che non c'è si scarta, i doppioni contano una volta.
    const ghost = '00000000-0000-4000-8000-000000000000';
    expect((await put({ ids: [c.id, ghost, a.id, c.id] })).statusCode).toBe(200);
    expect(await favorites()).toEqual({ [a.id]: 1, [b.id]: undefined, [c.id]: 0 });

    // La nuova lista sostituisce la vecchia: chi non c'è più smette di essere preferito.
    await put({ ids: [b.id, a.id] });
    expect(await favorites()).toEqual({ [a.id]: 1, [b.id]: 0, [c.id]: undefined });
    // Le altre modifiche al progetto non lo tolgono dai preferiti.
    const patched = await app.inject({
      method: 'PATCH',
      url: `/api/projects/${a.id}`,
      payload: { agent: { effort: 'low' } },
    });
    expect(patched.json()).toMatchObject({ favorite: 1 });
    await put({ ids: [] });
    expect(await favorites()).toEqual({ [a.id]: undefined, [b.id]: undefined, [c.id]: undefined });

    expect((await put({ ids: ['x'] })).statusCode).toBe(400);
    expect((await put({})).statusCode).toBe(400);
  });

  it("salva e rilegge le opzioni dell'utente", async () => {
    expect((await app.inject('/api/settings')).json()).toEqual({});
    const put = (payload: object) => app.inject({ method: 'PUT', url: '/api/settings', payload });
    expect((await put({ projectsDir: 'progetti' })).json()).toEqual({ projectsDir: 'progetti' });
    expect((await app.inject('/api/settings')).json()).toEqual({ projectsDir: 'progetti' });
    expect((await put({ projectsDir: '' })).statusCode).toBe(400);
    // I campi sconosciuti si scartano (Fastify, removeAdditional).
    expect((await put({ projectsDir: 'p', altro: 1 })).json()).toEqual({ projectsDir: 'p' });
    const formats = { date: 'ymd', time: 'h24', currency: 'EUR', rates: { EUR: 0.91 } };
    expect((await put({ projectsDir: 'p', formats })).json()).toEqual({
      projectsDir: 'p',
      formats,
    });
    expect((await put({ formats: { currency: 'XYZ' } })).statusCode).toBe(400);
    expect((await put({ formats: { rates: { EUR: 0 } } })).statusCode).toBe(400);
  });

  it('gestisce il primo avvio', async () => {
    const first = (await app.inject('/api/setup')).json();
    expect(first).toMatchObject({
      completed: false,
      server: { workflows: 0 },
      runner: { connected: false, checks: null },
    });
    expect((await app.inject({ method: 'POST', url: '/api/setup/checks' })).statusCode).toBe(409);
    expect((await app.inject({ method: 'POST', url: '/api/setup/complete' })).statusCode).toBe(204);
    expect((await app.inject('/api/setup')).json()).toMatchObject({ completed: true });
    await app.inject({ method: 'DELETE', url: '/api/setup/complete' });
    expect((await app.inject('/api/setup')).json()).toMatchObject({ completed: false });
  });

  it('senza runner non aggiorna i limiti d’uso', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/limits/refresh' });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ message: 'Runner non collegato' });
  });

  it('i task di un progetto seguono il suo workflow', async () => {
    const save = (name: string, kind = 'develop') =>
      app.inject({
        method: 'POST',
        url: '/api/workflows',
        payload: {
          yaml: `name: ${name}\nkind: ${kind}\nversion: 1\nsteps:\n  - id: a\n    type: check\n    expect: 'true'\n`,
        },
      });
    for (const n of ['b-dev', 'a-dev']) expect((await save(n)).statusCode).toBe(201);
    // I progetti nascono dai template: niente workflow di creazione.
    expect((await save('crea', 'create')).statusCode).toBe(422);

    const project = (
      await app.inject({
        method: 'POST',
        url: '/api/projects',
        payload: { name: 'P', path: 'C:\\dev\\p' },
      })
    ).json() as { id: string; workflow: string | null };
    expect(project.workflow).toBeNull();

    const patch = (workflow: string | null) =>
      app.inject({ method: 'PATCH', url: `/api/projects/${project.id}`, payload: { workflow } });
    const start = async (cwd: string) =>
      (
        await app.inject({
          method: 'POST',
          url: '/api/runs',
          payload: { request: 'x', mode: 'headless', cwd },
        })
      ).json() as { workflow: string };

    // Senza scelta: il predefinito (il primo per nome).
    expect((await start('c:/dev/p')).workflow).toBe('a-dev');
    expect((await patch('crea')).statusCode).toBe(422);
    expect((await patch('nessuno')).statusCode).toBe(422);
    expect((await patch('b-dev')).json()).toMatchObject({ workflow: 'b-dev' });
    expect((await start('c:/dev/p')).workflow).toBe('b-dev');
    expect((await start('C:\\altro')).workflow).toBe('a-dev');
    // Il predefinito può essere il task diretto; un altro workflow si sceglie per il singolo task.
    expect((await patch('diretto')).json()).toMatchObject({ workflow: 'diretto' });
    expect((await start('c:/dev/p')).workflow).toBe('diretto');
    const chosen = await app.inject({
      method: 'POST',
      url: '/api/runs',
      payload: { request: 'x', mode: 'headless', cwd: 'c:/dev/p', workflow: 'b-dev' },
    });
    expect(chosen.json()).toMatchObject({ workflow: 'b-dev' });
    expect((await patch(null)).json()).toMatchObject({ workflow: null });
    const named = await app.inject({
      method: 'POST',
      url: '/api/runs',
      payload: { request: 'x', mode: 'headless', cwd: 'c:/dev/p', workflow: 'diretto' },
    });
    expect(named.json()).toMatchObject({ workflow: 'diretto', version: 1 });
    // Il nome dei task diretti è riservato.
    expect((await save('diretto')).statusCode).toBe(422);

    // Task diretto: niente workflow di sviluppo, nemmeno quello del progetto.
    const direct = await app.inject({
      method: 'POST',
      url: '/api/runs',
      payload: { request: 'fai il push', mode: 'checkpoint', cwd: 'c:/dev/p', direct: true },
    });
    expect(direct.statusCode).toBe(201);
    expect(direct.json()).toMatchObject({ workflow: 'diretto', version: 1 });
    // Si continua solo da un task diretto chiuso, con una sessione di claude.
    const from = (direct.json() as { id: string }).id;
    const forked = (payload: object) =>
      app.inject({
        method: 'POST',
        url: '/api/runs',
        payload: { request: 'ancora', mode: 'checkpoint', cwd: 'c:/dev/p', from, ...payload },
      });
    expect((await forked({ direct: true })).statusCode).toBe(400);
    expect((await forked({})).statusCode).toBe(400);

    // Eliminato: sparisce con le sue versioni e il progetto torna al predefinito.
    expect((await patch('b-dev')).statusCode).toBe(200);
    const del = () => app.inject({ method: 'DELETE', url: '/api/workflows/b-dev' });
    expect((await del()).statusCode).toBe(204);
    expect((await del()).statusCode).toBe(404);
    expect((await app.inject('/api/workflows/b-dev')).statusCode).toBe(404);
    const [p] = (await app.inject('/api/projects')).json() as { workflow: string | null }[];
    expect(p!.workflow).toBeNull();
    expect((await start('c:/dev/p')).workflow).toBe('a-dev');
  });

  it('ragionamento e modello: quelli del task sopra quelli del progetto', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'jeko-agent-'));
    const a = await buildApp({ dataDir });
    try {
      const { id } = (
        await a.inject({
          method: 'POST',
          url: '/api/projects',
          payload: { name: 'P', path: 'C:\\dev\\p' },
        })
      ).json() as { id: string };
      const patch = (agent: object) =>
        a.inject({ method: 'PATCH', url: `/api/projects/${id}`, payload: { agent } });
      expect((await patch({ effort: 'nessuno' })).statusCode).toBe(400);
      expect((await patch({ effort: 'high', model: 'opus' })).json()).toMatchObject({
        agent: { effort: 'high', model: 'opus' },
      });
      const start = async (payload: object) => {
        const res = await a.inject({
          method: 'POST',
          url: '/api/runs',
          payload: { request: 'x', mode: 'headless', direct: true, ...payload },
        });
        const run = (res.json() as { id: string }).id;
        const file = join(dataDir, 'runs', run, 'run.json');
        return (JSON.parse(readFileSync(file, 'utf8')) as { agent: unknown }).agent;
      };
      expect(await start({ cwd: 'c:/dev/p', agent: { model: 'haiku' } })).toEqual({
        effort: 'high',
        model: 'haiku',
      });
      expect(await start({ cwd: 'C:\\altro' })).toBeNull();
      // `{}` torna a quelli di claude.
      expect((await patch({})).json()).not.toHaveProperty('agent');
    } finally {
      await a.close();
    }
  });

  it('rinnova la sessione di un task diretto in attesa senza aprirne un altro', async () => {
    const { runs } = (app as JekoApp).jeko;
    const old = await app.inject({
      method: 'POST',
      url: '/api/runs',
      payload: { request: 'ciao', mode: 'interactive', cwd: 'C:/dev/x', direct: true },
    });
    const { id } = old.json() as { id: string };
    const renew = () => app.inject({ method: 'POST', url: `/api/runs/${id}/renew`, payload: {} });
    // Non è ancora in attesa di un messaggio.
    expect((await renew()).statusCode).toBe(409);

    const p1 = '00000000-0000-4000-8000-0000000000a1';
    await runs.addPrompt(id, p1, {
      kind: 'ask',
      stepId: 'seguito',
      question: 'Altro?',
      required: false,
    });
    const before = (await runs.list()).length;
    expect((await renew()).statusCode).toBe(204);
    expect((await runs.getPrompt(p1))?.answer).toEqual({
      kind: 'ask',
      value: null,
      newSession: true,
    });
    expect((await runs.list()).length).toBe(before);
    expect((await runs.get(id))?.status).not.toBe('done');
  });

  it('mette in coda i messaggi di un task diretto al lavoro e li manda a fine turno', async () => {
    const { runs, hub } = (app as JekoApp).jeko;
    const start = (payload: object) => app.inject({ method: 'POST', url: '/api/runs', payload });
    const { id } = (
      await start({ request: 'ciao', mode: 'headless', cwd: 'C:/dev/coda', direct: true })
    ).json() as { id: string };
    const enqueue = (value: string) =>
      app.inject({ method: 'POST', url: `/api/runs/${id}/queue`, payload: { value } });
    const before = (await runs.list()).length;

    // Al lavoro: i messaggi aspettano, uniti in uno solo, e nessun task nuovo.
    expect((await enqueue('primo')).json()).toEqual({ sent: false });
    expect((await enqueue('secondo')).json()).toEqual({ sent: false });
    expect((await runs.get(id))?.queued).toMatchObject({ text: 'primo\n\nsecondo', count: 2 });
    expect((await runs.list()).length).toBe(before);

    // Si può togliere, e rimettere.
    expect((await app.inject({ method: 'DELETE', url: `/api/runs/${id}/queue` })).statusCode).toBe(
      204,
    );
    expect((await runs.get(id))?.queued).toBeUndefined();
    await enqueue('terzo');

    // A fine turno parte da solo come messaggio seguente.
    const sent: { type: string; [k: string]: unknown }[] = [];
    const handlers: Record<string, (d?: unknown) => void> = {};
    hub.attachRunner({
      OPEN: 1,
      readyState: 1,
      send: (d) => void sent.push(JSON.parse(d) as (typeof sent)[number]),
      close: () => undefined,
      on: (event: string, fn: (d?: unknown) => void) => void (handlers[event] = fn),
    });
    handlers['message']!(
      JSON.stringify({ type: 'hello', runnerId: 'pc', version: '0', activeRuns: [id] }),
    );
    const p1 = '00000000-0000-4000-8000-0000000000d1';
    const follow = { kind: 'ask', stepId: 'seguito', question: 'Altro?', required: false };
    handlers['message']!(
      JSON.stringify({ type: 'run.prompt', runId: id, promptId: p1, prompt: follow }),
    );
    await vi.waitFor(async () =>
      expect((await runs.getPrompt(p1))?.answer).toEqual({ kind: 'ask', value: 'terzo' }),
    );
    expect((await runs.get(id))?.queued).toBeUndefined();
    expect(sent.some((m) => m.type === 'run.answer' && m['promptId'] === p1)).toBe(true);

    // Già in attesa: il messaggio parte subito.
    const p2 = '00000000-0000-4000-8000-0000000000d2';
    await runs.addPrompt(id, p2, follow as never);
    expect((await enqueue('subito')).json()).toEqual({ sent: true });
    expect((await runs.getPrompt(p2))?.answer).toEqual({ kind: 'ask', value: 'subito' });

    // Un task con un workflow non ha coda di messaggi.
    await app.inject({
      method: 'POST',
      url: '/api/workflows',
      payload: {
        yaml: `name: coda-dev\nkind: develop\nversion: 1\nsteps:\n  - id: a\n    type: check\n    expect: 'true'\n`,
      },
    });
    const flow = (
      await start({ request: 'x', mode: 'headless', cwd: 'C:/dev/coda2', workflow: 'coda-dev' })
    ).json() as { id: string };
    const res = await app.inject({
      method: 'POST',
      url: `/api/runs/${flow.id}/queue`,
      payload: { value: 'no' },
    });
    expect(res.statusCode).toBe(409);
  });

  it('task diretto fermo per il limite d’uso: il messaggio resta in coda fino all’azzeramento', async () => {
    const { runs, hub } = (app as JekoApp).jeko;
    const { id } = (
      await app.inject({
        method: 'POST',
        url: '/api/runs',
        payload: { request: 'ciao', mode: 'headless', cwd: 'C:/dev/limite', direct: true },
      })
    ).json() as { id: string };
    const handlers: Record<string, (d?: unknown) => void> = {};
    hub.attachRunner({
      OPEN: 1,
      readyState: 1,
      send: () => undefined,
      close: () => undefined,
      on: (event: string, fn: (d?: unknown) => void) => void (handlers[event] = fn),
    });
    const send = (m: object) => handlers['message']!(JSON.stringify(m));
    send({ type: 'hello', runnerId: 'pc', version: '0', activeRuns: [id] });

    // Turno fallito per il limite, con l'ora dell'azzeramento nel testo.
    const reset = Math.floor(Date.now() / 1000) + 3600;
    send({
      type: 'run.event',
      seq: 1,
      event: {
        runId: id,
        type: 'step.finished',
        stepId: 'seguito',
        ok: false,
        output: `Claude AI usage limit reached|${reset}`,
      },
    });
    await vi.waitFor(async () =>
      expect((await runs.get(id))?.limited).toBe(new Date(reset * 1000).toISOString()),
    );
    const p1 = '00000000-0000-4000-8000-0000000000e1';
    const follow = { kind: 'ask', stepId: 'seguito', question: 'Altro?', required: false };
    send({ type: 'run.prompt', runId: id, promptId: p1, prompt: follow });
    await vi.waitFor(async () => expect((await runs.getPrompt(p1))?.status).toBe('pending'));

    // In attesa ma fermo: il messaggio non parte.
    const res = await app.inject({
      method: 'POST',
      url: `/api/runs/${id}/queue`,
      payload: { value: 'dopo' },
    });
    expect(res.json()).toEqual({ sent: false });
    expect((await runs.getPrompt(p1))?.answer).toBeNull();

    // All'azzeramento torna operativo e il messaggio parte.
    await (hub as unknown as { releaseLimit(id: string): Promise<void> }).releaseLimit(id);
    expect((await runs.get(id))?.limited).toBeUndefined();
    expect((await runs.getPrompt(p1))?.answer).toEqual({ kind: 'ask', value: 'dopo' });
  });

  it('chat essenziale: parte nella cartella dei progetti e passa il lavoro al progetto', async () => {
    const { runs, hub } = (app as JekoApp).jeko;
    const start = () =>
      app.inject({
        method: 'POST',
        url: '/api/runs',
        payload: { request: 'jeko', mode: 'checkpoint', direct: true, chat: true },
      });
    // Senza cartella dei progetti non si sa dove lavorare.
    expect((await start()).statusCode).toBe(400);
    const projectsDir = mkdtempSync(join(tmpdir(), 'jeko-progetti-'));
    const nuovo = join(projectsDir, 'nuovo');
    mkdirSync(nuovo);
    await app.inject({ method: 'PUT', url: '/api/settings', payload: { projectsDir } });
    const res = await start();
    expect(res.statusCode).toBe(201);
    const chat = res.json() as { id: string; cwd: string; chat: boolean; workflow: string };
    expect(chat).toMatchObject({ cwd: projectsDir, chat: true, workflow: 'diretto' });

    // Runner finto: riceve le risposte del server.
    const sent: { type: string; [k: string]: unknown }[] = [];
    const handlers: Record<string, (d?: unknown) => void> = {};
    hub.attachRunner({
      OPEN: 1,
      readyState: 1,
      send: (d) => void sent.push(JSON.parse(d) as (typeof sent)[number]),
      close: () => undefined,
      on: (event: string, fn: (d?: unknown) => void) => void (handlers[event] = fn),
    });
    const say = async (msg: object) => {
      handlers['message']!(JSON.stringify(msg));
      await vi.waitFor(() => expect(sent.length).toBeGreaterThan(0));
    };
    await say({ type: 'hello', runnerId: 'pc', version: '0', activeRuns: [] });
    const open = async (path: string) => {
      sent.length = 0;
      handlers['message']!(
        JSON.stringify({
          type: 'chat.open',
          requestId: randomUUID(),
          runId: chat.id,
          path,
          request: 'Aggiungi il login',
        }),
      );
      return vi.waitFor(() => {
        const r = sent.find((m) => m.type === 'chat.opened');
        expect(r).toBeDefined();
        return r!;
      });
    };
    expect(await open('relativa')).toHaveProperty('error');
    const ok = await open(nuovo);
    expect(ok).toMatchObject({ project: 'nuovo' });
    // Progetto nuovo registrato, task nel progetto legato alla chat.
    const projects = (await app.inject('/api/projects')).json() as { path: string }[];
    expect(projects.map((p) => p.path)).toEqual([nuovo]);
    const next = await runs.get(ok['runId'] as string);
    expect(next).toMatchObject({
      cwd: nuovo,
      chat: true,
      parent: chat.id,
      request: 'Aggiungi il login',
    });
    expect((await runs.get(chat.id))?.next).toBe(next!.id);
    // Un secondo passaggio dalla stessa chat no.
    expect(await open(nuovo)).toHaveProperty('error');

    // Nuova sessione: dalla chat iniziale no (nessun progetto), dal task nel progetto sì.
    const renew = async (runId: string, message?: string) => {
      sent.length = 0;
      handlers['message']!(
        JSON.stringify({ type: 'chat.renew', requestId: randomUUID(), runId, message }),
      );
      return vi.waitFor(() => {
        const r = sent.find((m) => m.type === 'chat.opened');
        expect(r).toBeDefined();
        return r!;
      });
    };
    const chat3 = (await start()).json() as { id: string };
    expect(await renew(chat3.id)).toHaveProperty('error');
    const fresh = await renew(next!.id);
    expect(fresh).toMatchObject({ project: 'nuovo' });
    expect(await runs.get(fresh['runId'] as string)).toMatchObject({
      cwd: nuovo,
      chat: true,
      blank: true,
      parent: next!.id,
      request: '',
    });
    expect((await runs.get(next!.id))?.next).toBe(fresh['runId']);
    // Col messaggio di continuazione la nuova sessione parte da quello.
    const handoff = await renew(fresh['runId'] as string, 'Stato: login fatto. Resta: test.');
    expect(await runs.get(handoff['runId'] as string)).toMatchObject({
      blank: true,
      parent: fresh['runId'],
      request: 'Stato: login fatto. Resta: test.',
    });

    // A fine turno la chat si chiude da sola.
    const followUp = '00000000-0000-4000-8000-0000000000c1';
    handlers['message']!(
      JSON.stringify({
        type: 'run.prompt',
        runId: chat.id,
        promptId: followUp,
        prompt: { kind: 'ask', stepId: 'seguito', question: 'Altro?', required: false },
      }),
    );
    await vi.waitFor(async () =>
      expect((await runs.getPrompt(followUp))?.answer).toEqual({ kind: 'ask', value: null }),
    );

    // Con un workflow chiesto dall'utente: task con quel workflow, che non è più una chat.
    const chat2 = (await start()).json() as { id: string };
    const altro = join(projectsDir, 'altro');
    mkdirSync(altro);
    const openWith = async (workflow: string) => {
      sent.length = 0;
      handlers['message']!(
        JSON.stringify({
          type: 'chat.open',
          requestId: randomUUID(),
          runId: chat2.id,
          path: altro,
          request: 'Aggiungi il logout',
          workflow,
        }),
      );
      return vi.waitFor(() => {
        const r = sent.find((m) => m.type === 'chat.opened');
        expect(r).toBeDefined();
        return r!;
      });
    };
    expect(await openWith('inesistente')).toHaveProperty('error');
    const flow = 'chat-dev';
    const yaml = `name: ${flow}\nkind: develop\nversion: 1\nsteps:\n  - id: a\n    type: check\n    expect: 'true'\n`;
    await app.inject({ method: 'POST', url: '/api/workflows', payload: { yaml } });
    const viaFlow = await openWith('Chat-Dev');
    expect(viaFlow).toMatchObject({ project: 'altro' });
    const flowRun = await runs.get(viaFlow['runId'] as string);
    expect(flowRun).toMatchObject({ workflow: flow, parent: chat2.id });
    expect(flowRun?.chat).toBeFalsy();
  });

  it('chat essenziale: controlla e installa gli aggiornamenti, riavvio a fine turno', async () => {
    const { hub } = (app as JekoApp).jeko;
    const projectsDir = mkdtempSync(join(tmpdir(), 'jeko-progetti-'));
    await app.inject({ method: 'PUT', url: '/api/settings', payload: { projectsDir } });
    const chat = (
      await app.inject({
        method: 'POST',
        url: '/api/runs',
        payload: { request: 'aggiornati', mode: 'checkpoint', direct: true, chat: true },
      })
    ).json() as { id: string };

    const sent: { type: string; [k: string]: unknown }[] = [];
    const handlers: Record<string, (d?: unknown) => void> = {};
    hub.attachRunner({
      OPEN: 1,
      readyState: 1,
      send: (d) => void sent.push(JSON.parse(d) as (typeof sent)[number]),
      close: () => undefined,
      on: (event: string, fn: (d?: unknown) => void) => void (handlers[event] = fn),
    });
    handlers['message']!(
      JSON.stringify({ type: 'hello', runnerId: 'pc', version: '0', activeRuns: [] }),
    );
    const update = async (install: boolean) => {
      sent.length = 0;
      handlers['message']!(
        JSON.stringify({ type: 'app.update', requestId: randomUUID(), runId: chat.id, install }),
      );
      return vi.waitFor(() => {
        const r = sent.find((m) => m.type === 'app.updated');
        expect(r).toBeDefined();
        return r!;
      });
    };

    // Senza app desktop (sorgenti, test) non si aggiorna.
    expect(await update(false)).toHaveProperty('error');

    const info = {
      current: '1.0.0',
      latest: '1.1.0',
      available: true,
      blocked: null,
      checkedAt: new Date().toISOString(),
    };
    const appUpdates = {
      check: vi.fn(async () => info),
      install: vi.fn(async () => undefined),
      restart: vi.fn(),
    };
    hub.useApp(appUpdates);
    expect(await update(false)).toMatchObject({
      current: '1.0.0',
      latest: '1.1.0',
      available: true,
      installed: false,
    });
    expect(appUpdates.install).not.toHaveBeenCalled();

    expect(await update(true)).toMatchObject({ installed: true });
    expect(appUpdates.install).toHaveBeenCalledOnce();
    expect(appUpdates.restart).not.toHaveBeenCalled();

    // Fine del turno: la chat aspetta il messaggio seguente e l'app si riavvia.
    handlers['message']!(
      JSON.stringify({
        type: 'run.prompt',
        runId: chat.id,
        promptId: '00000000-0000-4000-8000-0000000000d1',
        prompt: { kind: 'ask', stepId: 'seguito', question: 'Altro?', required: false },
      }),
    );
    await vi.waitFor(() => expect(appUpdates.restart).toHaveBeenCalledOnce(), { timeout: 4000 });
  });

  it('con la sessione aperta fuori da Jeko il task è in pausa: si chiude ma non si continua', async () => {
    const { runs, hub } = (app as JekoApp).jeko;
    const res = await app.inject({
      method: 'POST',
      url: '/api/runs',
      payload: { request: 'ciao', mode: 'headless', cwd: 'C:/dev/ext', direct: true },
    });
    const { id } = res.json() as { id: string };
    const follow = { kind: 'ask' as const, stepId: 'seguito', question: 'Altro?', required: false };
    const p = '00000000-0000-4000-8000-0000000000b1';
    await runs.addPrompt(id, p, follow);
    // Senza sessione né runner non c'è niente da aprire.
    expect((await app.inject(`/api/runs/${id}/session/targets`)).json()).toEqual([]);
    // Spento nelle opzioni, come è di serie: la sessione non si apre fuori.
    const opened = await app.inject({
      method: 'POST',
      url: `/api/runs/${id}/session/open`,
      payload: { target: 'session-terminal' },
    });
    expect(opened.statusCode).toBe(409);
    expect((opened.json() as { message: string }).message).toMatch(/opzioni/);

    const at = new Date().toISOString();
    await hub.setExternal(id, { target: 'session-terminal', label: 'Terminale', at });
    expect((await runs.get(id))?.external).toMatchObject({ label: 'Terminale' });
    const answer = (value: string | null) =>
      app.inject({
        method: 'POST',
        url: `/api/runs/${id}/prompts/${p}`,
        payload: { kind: 'ask', value },
      });
    expect((await answer('continua')).statusCode).toBe(409);
    // Chiudere si può, e toglie la pausa.
    expect((await answer(null)).statusCode).toBe(204);
    await hub.setExternal(id, null);
    expect((await runs.get(id))?.external).toBeUndefined();
  });

  it('salva i template e crea un progetto che li segue', async () => {
    const put = (name: string, prompt: string) =>
      app.inject({
        method: 'PUT',
        url: `/api/templates/${encodeURIComponent(name)}`,
        payload: { prompt },
      });
    expect((await put('Angular', 'Usa Angular in {{ dir }}')).json()).toMatchObject({
      name: 'Angular',
      prompt: 'Usa Angular in {{ dir }}',
    });
    expect((await put('Angular', 'Usa Angular {{ name }}')).statusCode).toBe(200);
    // Segnaposto sconosciuto: si dice subito, non a metà della run.
    const bad = await put('Rotto', 'Usa {{ boh }}');
    expect(bad.statusCode).toBe(422);
    expect(bad.json()).toMatchObject({ issues: [{ message: expect.stringContaining('boh') }] });
    expect((await app.inject('/api/templates')).json()).toMatchObject([
      { name: 'Angular', prompt: 'Usa Angular {{ name }}' },
    ]);

    const create = (payload: object) =>
      app.inject({ method: 'POST', url: '/api/projects/create', payload });
    const missing = await create({
      name: 'P',
      request: 'x',
      template: 'Nessuno',
      mode: 'headless',
    });
    expect(missing.statusCode).toBe(404);
    const run = await create({ name: 'P', request: 'x', template: 'Angular', mode: 'headless' });
    expect(run.statusCode).toBe(201);
    expect(run.json()).toMatchObject({ workflow: 'nuovo-progetto', status: 'queued', cwd: null });
    expect((await create({ name: 'Q', request: 'y', mode: 'headless' })).statusCode).toBe(201);

    const del = () => app.inject({ method: 'DELETE', url: '/api/templates/Angular' });
    expect((await del()).statusCode).toBe(204);
    expect((await del()).statusCode).toBe(404);
  });

  it('rifiuta un body non valido', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/projects', payload: { name: '' } });
    expect(res.statusCode).toBe(400);
  });
});

describe('dati su file', () => {
  it('progetti, opzioni, workflow e run restano dopo un riavvio', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'jeko-files-'));
    const first = await buildApp({ dataDir });
    await first.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'P', path: 'C:\\p' },
    });
    await first.inject({
      method: 'PUT',
      url: '/api/settings',
      payload: { projectsDir: 'C:\\dev' },
    });
    const yaml =
      "name: w\nkind: develop\nversion: 1\nsteps:\n  - id: a\n    type: check\n    expect: 'true'\n";
    await first.inject({ method: 'POST', url: '/api/workflows', payload: { yaml } });
    await first.inject({ method: 'POST', url: '/api/workflows', payload: { yaml } });
    const run = (
      await first.inject({
        method: 'POST',
        url: '/api/runs',
        payload: { workflow: 'w', request: 'x', mode: 'headless' },
      })
    ).json() as { id: string };
    await first.close();

    const again = await buildApp({ dataDir });
    expect((await again.inject('/api/projects')).json()).toMatchObject([
      { name: 'P', path: 'C:\\p' },
    ]);
    expect((await again.inject('/api/settings')).json()).toEqual({ projectsDir: 'C:\\dev' });
    expect((await again.inject('/api/workflows/w')).json()).toMatchObject([
      { version: 2, yaml },
      { version: 1 },
    ]);
    expect((await again.inject(`/api/runs/${run.id}`)).json()).toMatchObject({
      status: 'queued',
      events: [],
      prompts: [],
    });
    await again.close();
  });

  it('rifiuta le richieste da pagine di altri siti', async () => {
    const app = await buildApp({ dataDir: mkdtempSync(join(tmpdir(), 'jeko-origin-')) });
    const get = (origin: string) => app.inject({ url: '/api/projects', headers: { origin } });
    expect((await get('https://evil.example')).statusCode).toBe(403);
    expect((await get('http://localhost:4200')).statusCode).toBe(200);
    expect((await get('http://127.0.0.1:4310')).statusCode).toBe(200);
    await app.close();
  });

  it('serve la web-app, con index.html per le sue rotte', async () => {
    const adminDir = mkdtempSync(join(tmpdir(), 'jeko-admin-'));
    writeFileSync(join(adminDir, 'index.html'), '<html>jeko</html>');
    writeFileSync(join(adminDir, 'main.js'), 'x');
    const app = await buildApp({ dataDir: mkdtempSync(join(tmpdir(), 'jeko-static-')), adminDir });
    expect((await app.inject('/')).body).toBe('<html>jeko</html>');
    expect((await app.inject('/workflows/qualcosa')).body).toBe('<html>jeko</html>');
    expect((await app.inject('/main.js')).headers['content-type']).toContain('javascript');
    expect((await app.inject('/manca.js')).statusCode).toBe(404);
    expect((await app.inject('/api/manca')).statusCode).toBe(404);
    expect((await app.inject('/..%2f..%2fsegreto.txt')).statusCode).toBe(404);
    await app.close();
  });
});

describe('finestre dell’app desktop', () => {
  const info = { nlPort: '5000', nlToken: 't', nlConnectToken: 'c', nlExtensionId: 'e' };

  it('collega al servizio acceso una finestra aperta dopo', async () => {
    const attachWindow = vi.fn();
    const control = { updater: {} as never, restart: vi.fn(), attachWindow, autostart: null };
    const app = await buildApp({ dataDir: mkdtempSync(join(tmpdir(), 'jeko-app-')), control });
    const res = await app.inject({ method: 'POST', url: '/api/app/window', payload: info });
    expect(res.statusCode).toBe(204);
    expect(attachWindow).toHaveBeenCalledWith(info);
    await app.close();
  });

  it('fuori dall’app desktop non collega niente', async () => {
    const app = await buildApp({ dataDir: mkdtempSync(join(tmpdir(), 'jeko-app-')) });
    const res = await app.inject({ method: 'POST', url: '/api/app/window', payload: info });
    expect(res.statusCode).toBe(409);
    await app.close();
  });

  it('attiva e disattiva l’avvio con Windows', async () => {
    let on = false;
    const autostart = { enabled: () => on, set: vi.fn(async (v: boolean) => void (on = v)) };
    const control = { updater: {} as never, restart: vi.fn(), attachWindow: vi.fn(), autostart };
    const app = await buildApp({ dataDir: mkdtempSync(join(tmpdir(), 'jeko-app-')), control });
    expect((await app.inject('/api/app')).json().autostart).toBe(false);
    const res = await app.inject({
      method: 'PUT',
      url: '/api/app/autostart',
      payload: { on: true },
    });
    expect(res.json()).toEqual({ on: true });
    expect((await app.inject('/api/app')).json().autostart).toBe(true);
    await app.close();
  });

  it('senza l’app installata l’avvio con Windows non c’è', async () => {
    const app = await buildApp({ dataDir: mkdtempSync(join(tmpdir(), 'jeko-app-')) });
    expect((await app.inject('/api/app')).json().autostart).toBeNull();
    const res = await app.inject({
      method: 'PUT',
      url: '/api/app/autostart',
      payload: { on: true },
    });
    expect(res.statusCode).toBe(409);
    await app.close();
  });
});

describe('allegati', () => {
  it('salva una copia, la mostra e la toglie', async () => {
    const app = await buildApp({ dataDir: mkdtempSync(join(tmpdir(), 'jeko-att-')) });
    const json = '{"a":1}';
    const up = await app.inject({
      method: 'POST',
      url: `/api/attachments?name=${encodeURIComponent('dati.json')}`,
      headers: { 'content-type': 'application/json' },
      payload: json,
    });
    expect(up.statusCode).toBe(201);
    const a = up.json() as { id: string; path: string; name: string; mime: string; size: number };
    expect(a).toMatchObject({ kind: 'copy', name: 'dati.json', mime: 'application/json', size: 7 });
    // Il file è lì col suo nome, com'era: l'agente lo legge dal percorso.
    expect(readFileSync(a.path, 'utf8')).toBe(json);

    const view = await app.inject(`/api/attachments/${a.id}`);
    expect(view.statusCode).toBe(200);
    expect(view.headers['content-type']).toContain('application/json');
    expect(view.headers['content-security-policy']).toContain('sandbox');
    expect(view.body).toBe(json);
    expect((await app.inject(`/api/attachments/${a.id}/meta`)).json()).toEqual(a);

    const del = () => app.inject({ method: 'DELETE', url: `/api/attachments/${a.id}` });
    expect((await del()).statusCode).toBe(204);
    expect((await del()).statusCode).toBe(404);
    expect((await app.inject(`/api/attachments/${a.id}`)).statusCode).toBe(404);
    await app.close();
  });

  it('rende sicuro il nome e rifiuta un file vuoto', async () => {
    const app = await buildApp({ dataDir: mkdtempSync(join(tmpdir(), 'jeko-att-')) });
    const up = (name: string, payload: string) =>
      app.inject({
        method: 'POST',
        url: `/api/attachments?name=${encodeURIComponent(name)}`,
        headers: { 'content-type': 'application/octet-stream' },
        payload,
      });
    const res = await up('..\\..\\con:fig?.txt', 'x');
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ name: 'con_fig_.txt' });
    expect(res.json()).not.toHaveProperty('mime');
    expect((await up('vuoto.txt', '')).statusCode).toBe(400);
    await app.close();
  });
});

describe('allegati dei task', () => {
  it('passano al task: copie nella sua cartella, percorsi e cartelle per l’agente', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'jeko-att-run-'));
    const app = (await buildApp({ dataDir })) as JekoApp;
    try {
      const up = await app.inject({
        method: 'POST',
        url: '/api/attachments?name=foto.png',
        headers: { 'content-type': 'image/png' },
        payload: 'png',
      });
      const copy = up.json() as { id: string; path: string };
      const linked = join(mkdtempSync(join(tmpdir(), 'jeko-link-')), 'doc.txt');
      writeFileSync(linked, 'doc');
      const link = { id: randomUUID(), kind: 'link', name: 'doc.txt', path: linked };

      const start = (attachments: object[]) =>
        app.inject({
          method: 'POST',
          url: '/api/runs',
          payload: { request: 'Guarda', mode: 'headless', direct: true, attachments },
        });
      // Una copia che non c'è, o un collegamento a un file che non esiste, non vanno.
      expect((await start([{ ...copy, id: randomUUID() }])).statusCode).toBe(400);
      expect((await start([{ ...link, path: join(tmpdir(), 'manca.txt') }])).statusCode).toBe(400);

      const res = await start([{ ...copy, path: 'C:/altrove.png' }, link]);
      expect(res.statusCode).toBe(201);
      const run = res.json() as { id: string; attachments: { path: string }[] };
      const runDir = join(dataDir, 'runs', run.id, 'attachments');
      expect(run.attachments[0]!.path).toBe(join(runDir, copy.id, 'foto.png'));
      expect(run.attachments[1]!.path).toBe(linked);
      expect(readFileSync(run.attachments[0]!.path, 'utf8')).toBe('png');
      // La copia è passata al task: si vede da lì, non più fra quelle in attesa.
      expect((await app.inject(`/api/attachments/${copy.id}`)).statusCode).toBe(404);
      const view = await app.inject(`/api/runs/${run.id}/attachments/${copy.id}`);
      expect(view.statusCode).toBe(200);
      expect(view.body).toBe('png');

      const [launch] = await app.jeko.runs.launchable();
      expect(launch!.dirs).toEqual([runDir, join(linked, '..')]);
      expect(launch!.attachments).toHaveLength(2);
    } finally {
      await app.close();
    }
  });
});

describe('collegamenti', () => {
  it('dei percorsi incollati tiene quelli che esistono', async () => {
    const app = await buildApp({ dataDir: mkdtempSync(join(tmpdir(), 'jeko-links-')) });
    try {
      const dir = mkdtempSync(join(tmpdir(), 'jeko-linked-'));
      const file = join(dir, 'nota.md');
      writeFileSync(file, 'ciao');
      const res = await app.inject({
        method: 'POST',
        url: '/api/attachments/links',
        payload: { paths: [file, file, dir, join(dir, 'manca.txt'), 'relativo.txt'] },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject([
        { kind: 'link', name: 'nota.md', path: file, size: 4 },
        { kind: 'link', path: dir },
      ]);
      expect(res.json()).toHaveLength(2);
      // Il dialogo dei file passa dal runner: senza runner non si apre.
      const pick = await app.inject({ method: 'POST', url: '/api/attachments/pick', payload: {} });
      expect(pick.statusCode).toBe(409);
    } finally {
      await app.close();
    }
  });
});
