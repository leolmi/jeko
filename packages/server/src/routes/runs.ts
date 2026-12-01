import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import {
  AnswerSchema,
  DIRECT_FOLLOW_UP,
  DIRECT_WORKFLOW,
  directWorkflow,
  folderKey,
  Id,
  RemoveRunsSchema,
  RunSummarySchema,
  StartRunSchema,
  TaskProcessSchema,
} from '@jeko/shared';
import { Type } from '@sinclair/typebox';
import type { ProjectStore } from '../projects/store.js';
import type { RunnerHub } from '../runs/hub.js';
import type { RunStore } from '../runs/store.js';
import type { WorkflowStore } from '../workflows/store.js';

const RunParams = Type.Object({ id: Id });

export const runRoutes: FastifyPluginAsyncTypebox<{
  runs: RunStore;
  workflows: WorkflowStore;
  projects: ProjectStore;
  hub: RunnerHub;
}> = async (app, { runs, workflows, projects, hub }) => {
  app.get('/api/runs', { schema: { response: { 200: Type.Array(RunSummarySchema) } } }, () =>
    runs.list(),
  );

  // Il dettaglio contiene eventi e richieste: già validati in ingresso, nessuno schema di risposta.
  app.get('/api/runs/:id', { schema: { params: RunParams } }, async (req, reply) => {
    const run = await runs.detail(req.params.id);
    return run ?? reply.callNotFound();
  });

  app.post(
    '/api/runs',
    {
      schema: {
        body: StartRunSchema,
        response: {
          201: RunSummarySchema,
          400: Type.Object({ message: Type.String() }),
          404: Type.Object({ message: Type.String() }),
        },
      },
    },
    async (req, reply) => {
      const { version, direct, agent: choice, from, ...body } = req.body;
      const project = await projects.byPath(req.body.cwd);
      // Ragionamento e modello: quelli del task, campo per campo, su quelli del progetto.
      const rest = { ...body, agent: { ...project?.agent, ...choice } };
      // Si continua solo da un task diretto chiuso della stessa cartella, con un task diretto.
      const source = from ? await runs.forkSource(from) : null;
      if (from && (!direct || !source || folderKey(source.cwd) !== folderKey(req.body.cwd)))
        return reply.code(400).send({ message: 'Task di origine non valido' });
      if (direct) {
        const definition = directWorkflow();
        const run = await runs.create({
          ...rest,
          workflow: definition.name,
          version: definition.version,
          definition,
          ...(source && { from, forkSession: source.sessionId, agentId: source.agentId }),
        });
        await hub.start();
        return reply.code(201).send((await runs.get(run.id))!);
      }
      // Senza workflow: quello del progetto della cartella, o il predefinito di sviluppo.
      const workflow =
        req.body.workflow ?? project?.workflow ?? (await workflows.defaultOf('develop'));
      const def = workflow ? await workflows.definition(workflow, version) : null;
      if (!workflow || def?.workflow.kind !== 'develop')
        return reply.code(404).send({ message: `Workflow '${workflow ?? ''}' non trovato` });
      const run = await runs.create({
        ...rest,
        workflow,
        version: def.version,
        definition: def.workflow,
      });
      await hub.start();
      return reply.code(201).send((await runs.get(run.id))!);
    },
  );

  app.post(
    '/api/runs/:id/prompts/:promptId',
    { schema: { params: Type.Object({ id: Id, promptId: Id }), body: AnswerSchema } },
    async (req, reply) => {
      const outcome = await hub.answer(req.params.id, req.params.promptId, req.body);
      switch (outcome) {
        case 'ok':
          return reply.code(204).send();
        case 'not-found':
          return reply.callNotFound();
        case 'already-answered':
          return reply.code(409).send({ message: 'Richiesta già chiusa' });
        case 'wrong-kind':
          return reply.code(400).send({ message: 'Tipo di risposta non adatto alla richiesta' });
      }
    },
  );

  // Chiude un task diretto in attesa e ne apre uno nuovo, vuoto, con le stesse caratteristiche.
  app.post(
    '/api/runs/:id/renew',
    {
      schema: {
        params: RunParams,
        response: { 201: RunSummarySchema, 409: Type.Object({ message: Type.String() }) },
      },
    },
    async (req, reply) => {
      const run = await runs.detail(req.params.id);
      if (!run) return reply.callNotFound();
      const follow = run.prompts.find(
        (p) => p.status === 'pending' && p.prompt.stepId === DIRECT_FOLLOW_UP,
      );
      const closed =
        run.workflow === DIRECT_WORKFLOW &&
        !!follow &&
        (await hub.answer(run.id, follow.id, { kind: 'ask', value: null })) === 'ok';
      const next = closed ? await runs.createLike(run.id) : null;
      if (!next)
        return reply.code(409).send({ message: 'Il task non è in attesa di un messaggio' });
      await hub.start();
      return reply.code(201).send((await runs.get(next.id))!);
    },
  );

  // Elimina i task conclusi (con eventi e richieste); quelli ancora aperti non si toccano.
  app.post(
    '/api/runs/remove',
    {
      schema: {
        body: RemoveRunsSchema,
        response: { 200: Type.Object({ removed: Type.Array(Type.String()) }) },
      },
    },
    async (req) => {
      const removed = await runs.remove(req.body.ids);
      hub.runsRemoved(removed);
      return { removed };
    },
  );

  // Processi lasciati attivi dal task (start_process): elenco e chiusura di quelli vivi.
  const Message = Type.Object({ message: Type.String() });
  const processesRoute = {
    params: RunParams,
    response: {
      200: Type.Array(TaskProcessSchema),
      409: Message,
      502: Message,
      504: Message,
    },
  };
  const processes = async (id: string, stop: boolean) => {
    try {
      return { ok: true as const, list: await hub.taskProcesses(id, stop) };
    } catch (e) {
      const r = e instanceof Error ? e.message : String(e);
      if (r === 'offline')
        return { ok: false as const, code: 409 as const, message: 'Runner non collegato' };
      if (r === 'timeout')
        return { ok: false as const, code: 504 as const, message: 'Nessuna risposta dal runner' };
      return { ok: false as const, code: 502 as const, message: r };
    }
  };
  app.get('/api/runs/:id/processes', { schema: processesRoute }, async (req, reply) => {
    if (!(await runs.get(req.params.id))) return reply.callNotFound();
    const res = await processes(req.params.id, false);
    return res.ok ? res.list : reply.code(res.code).send({ message: res.message });
  });
  app.post('/api/runs/:id/processes/stop', { schema: processesRoute }, async (req, reply) => {
    if (!(await runs.get(req.params.id))) return reply.callNotFound();
    const res = await processes(req.params.id, true);
    return res.ok ? res.list : reply.code(res.code).send({ message: res.message });
  });

  app.post('/api/runs/:id/cancel', { schema: { params: RunParams } }, async (req, reply) => {
    if (!(await runs.get(req.params.id))) return reply.callNotFound();
    if (!(await hub.cancel(req.params.id))) {
      return reply.code(409).send({ message: 'La run è già conclusa' });
    }
    return reply.code(202).send();
  });
};
