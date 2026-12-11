import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import {
  AnswerSchema,
  chatWorkflow,
  DIRECT_FOLLOW_UP,
  DIRECT_WORKFLOW,
  directWorkflow,
  EnqueueMessageSchema,
  FINAL_STATUSES,
  folderKey,
  Id,
  OpenProjectSchema,
  OpenTargetSchema,
  RemoveRunsSchema,
  RunSummarySchema,
  StartRunSchema,
  TaskProcessSchema,
  type Attachment,
} from '@jeko/shared';
import { Type } from '@sinclair/typebox';
import type { AttachmentStore } from '../attachments/store.js';
import type { PhraseStore } from '../phrases/store.js';
import type { ProjectStore } from '../projects/store.js';
import type { RunnerHub } from '../runs/hub.js';
import type { RunStore } from '../runs/store.js';
import type { UserSettingsStore } from '../settings/store.js';
import type { WorkflowStore } from '../workflows/store.js';
import { sendAttachment } from './attachments.js';

const RunParams = Type.Object({ id: Id });
const Message = Type.Object({ message: Type.String() });
/** Risposte di errore delle richieste che passano dal runner. */
const errors = { 409: Message, 502: Message, 504: Message };

export const runRoutes: FastifyPluginAsyncTypebox<{
  runs: RunStore;
  workflows: WorkflowStore;
  projects: ProjectStore;
  hub: RunnerHub;
  attachments: AttachmentStore;
  settings: UserSettingsStore;
  phrases: PhraseStore;
}> = async (app, { runs, workflows, projects, hub, attachments, settings, phrases }) => {
  /** Le copie passano nella cartella del task, che le tiene (e le cancella) con sé. */
  const adopt = (runId: string, list: Attachment[]) =>
    attachments.move(list, runs.attachmentsDir(runId));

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
      const { version, direct, agent: choice, from, attachments: sent, chat, ...body } = req.body;
      const files = attachments.resolve(sent ?? []);
      if (!files) return reply.code(400).send({ message: 'Allegato non trovato' });
      // Messaggio frequente? Conta un uso (anche se il task poi non parte: l'ha scritto).
      phrases.use(body.request);
      // Chat essenziale: task diretto nella cartella dei progetti, con la guida e l'elenco.
      if (chat) {
        const dir = (await settings.get()).projectsDir;
        if (!dir)
          return reply
            .code(400)
            .send({ message: 'Imposta nelle Opzioni la cartella dei progetti' });
        const flows = [];
        for (const w of await workflows.list())
          if (w.kind === 'develop') {
            const def = await workflows.definition(w.name);
            if (def) flows.push(def.workflow);
          }
        const definition = chatWorkflow(await projects.list(), flows);
        const run = await runs.create({
          request: body.request,
          mode: body.mode,
          cwd: dir,
          ...(choice && { agent: choice }),
          workflow: definition.name,
          version: definition.version,
          definition,
          chat: true,
        });
        await runs.setAttachments(run.id, adopt(run.id, files));
        await hub.start();
        return reply.code(201).send((await runs.get(run.id))!);
      }
      const project = await projects.byPath(req.body.cwd);
      // Ragionamento e modello: quelli del task, campo per campo, su quelli del progetto.
      const rest = { ...body, agent: { ...project?.agent, ...choice } };
      // Si continua solo da un task diretto chiuso della stessa cartella, con un task diretto.
      const source = from ? await runs.forkSource(from) : null;
      // Senza workflow: quello del progetto della cartella, o il predefinito di sviluppo.
      // Il task diretto si chiede col suo nome o con `direct`, e può essere il predefinito.
      const workflow = direct
        ? DIRECT_WORKFLOW
        : (req.body.workflow ?? project?.workflow ?? (await workflows.defaultOf('develop')));
      const isDirect = workflow === DIRECT_WORKFLOW;
      if (from && (!isDirect || !source || folderKey(source.cwd) !== folderKey(req.body.cwd)))
        return reply.code(400).send({ message: 'Task di origine non valido' });
      if (isDirect) {
        const definition = directWorkflow();
        const run = await runs.create({
          ...rest,
          workflow: definition.name,
          version: definition.version,
          definition,
          ...(source && { from, forkSession: source.sessionId, agentId: source.agentId }),
        });
        await runs.setAttachments(run.id, adopt(run.id, files));
        await hub.start();
        return reply.code(201).send((await runs.get(run.id))!);
      }
      const def = workflow ? await workflows.definition(workflow, version) : null;
      if (!workflow || def?.workflow.kind !== 'develop')
        return reply.code(404).send({ message: `Workflow '${workflow ?? ''}' non trovato` });
      const run = await runs.create({
        ...rest,
        workflow,
        version: def.version,
        definition: def.workflow,
      });
      await runs.setAttachments(run.id, adopt(run.id, files));
      await hub.start();
      return reply.code(201).send((await runs.get(run.id))!);
    },
  );

  app.post(
    '/api/runs/:id/prompts/:promptId',
    { schema: { params: Type.Object({ id: Id, promptId: Id }), body: AnswerSchema } },
    async (req, reply) => {
      let answer = req.body;
      if (answer.kind === 'ask' && answer.attachments?.length) {
        const files = attachments.resolve(answer.attachments);
        if (!files) return reply.code(400).send({ message: 'Allegato non trovato' });
        if (!(await runs.get(req.params.id))) return reply.callNotFound();
        answer = { ...answer, attachments: adopt(req.params.id, files) };
      }
      const outcome = await hub.answer(req.params.id, req.params.promptId, answer);
      switch (outcome) {
        case 'ok':
          if (answer.kind === 'ask') phrases.use(answer.value);
          return reply.code(204).send();
        case 'not-found':
          return reply.callNotFound();
        case 'already-answered':
          return reply.code(409).send({ message: 'Richiesta già chiusa' });
        case 'wrong-kind':
          return reply.code(400).send({ message: 'Tipo di risposta non adatto alla richiesta' });
        case 'external':
          return reply
            .code(409)
            .send({ message: 'Sessione aperta fuori da Jeko: riprendila prima di continuare' });
      }
    },
  );

  // Messaggio in coda di un task diretto al lavoro: parte quando il task torna in attesa.
  app.post(
    '/api/runs/:id/queue',
    {
      schema: {
        params: RunParams,
        body: EnqueueMessageSchema,
        response: {
          200: Type.Object({ sent: Type.Boolean() }),
          400: Message,
          409: Message,
        },
      },
    },
    async (req, reply) => {
      const run = await runs.get(req.params.id);
      if (!run) return reply.callNotFound();
      if (run.workflow !== DIRECT_WORKFLOW || FINAL_STATUSES.includes(run.status) || run.next)
        return reply.code(409).send({ message: 'Il task non accetta altri messaggi' });
      const files = attachments.resolve(req.body.attachments ?? []);
      if (!files) return reply.code(400).send({ message: 'Allegato non trovato' });
      const outcome = await hub.enqueue(
        run.id,
        req.body.value.trim(),
        files.length ? adopt(run.id, files) : [],
      );
      switch (outcome) {
        case 'queued':
        case 'sent':
          phrases.use(req.body.value);
          return { sent: outcome === 'sent' };
        case 'not-found':
          return reply.callNotFound();
        case 'closed':
          return reply.code(409).send({ message: 'Il task non accetta altri messaggi' });
        case 'external':
          return reply
            .code(409)
            .send({ message: 'Sessione aperta fuori da Jeko: riprendila prima di continuare' });
      }
    },
  );

  app.delete(
    '/api/runs/:id/queue',
    { schema: { params: RunParams, response: { 204: Type.Null() } } },
    async (req, reply) => {
      if (!(await runs.get(req.params.id))) return reply.callNotFound();
      await hub.unqueue(req.params.id);
      return reply.code(204).send(null);
    },
  );

  // Copia allegata al task, per vederla dopo l'invio.
  app.get(
    '/api/runs/:id/attachments/:attachment',
    { schema: { params: Type.Object({ id: Id, attachment: Id }) } },
    async (req, reply) => {
      const a = runs.attachment(req.params.id, req.params.attachment);
      return a ? sendAttachment(reply, a) : reply.callNotFound();
    },
  );

  // Nuova sessione in un task diretto in attesa: il task (e le sue note) resta lo stesso.
  app.post(
    '/api/runs/:id/renew',
    {
      schema: {
        params: RunParams,
        response: { 204: Type.Null(), 409: Type.Object({ message: Type.String() }) },
      },
    },
    async (req, reply) => {
      const run = await runs.detail(req.params.id);
      if (!run) return reply.callNotFound();
      const follow = run.prompts.find(
        (p) => p.status === 'pending' && p.prompt.stepId === DIRECT_FOLLOW_UP,
      );
      const renewed =
        run.workflow === DIRECT_WORKFLOW &&
        !!follow &&
        (await hub.answer(run.id, follow.id, { kind: 'ask', value: null, newSession: true })) ===
          'ok';
      if (!renewed)
        return reply.code(409).send({ message: 'Il task non è in attesa di un messaggio' });
      return reply.code(204).send(null);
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

  // ---------- sessione aperta fuori da Jeko ----------

  /** Errore di una richiesta al runner, in codice HTTP e messaggio. */
  const runnerError = (e: unknown) => {
    const r = e instanceof Error ? e.message : String(e);
    if (r === 'offline') return { code: 409 as const, message: 'Runner non collegato' };
    if (r === 'timeout') return { code: 504 as const, message: 'Nessuna risposta dal runner' };
    return { code: 502 as const, message: r };
  };

  /**
   * Sessione di un task diretto che si può aprire fuori da Jeko: in attesa del messaggio
   * seguente (Jeko non la sta usando) o chiuso. Null se non lo è.
   */
  /** Riaprire le sessioni fuori da Jeko è acceso nelle opzioni (di serie è spento). */
  const externalAllowed = async () => !!(await settings.get()).externalSessions;

  const externalSession = async (id: string) => {
    const s = await runs.session(id);
    if (!s?.direct || !s.sessionId || !s.agentId || !s.cwd) return null;
    const detail = await runs.detail(id);
    const followUp =
      detail?.prompts.find((p) => p.status === 'pending' && p.prompt.stepId === DIRECT_FOLLOW_UP) ??
      null;
    if (!followUp && !FINAL_STATUSES.includes(s.status)) return null;
    return { ...s, sessionId: s.sessionId, agentId: s.agentId, cwd: s.cwd, followUp };
  };

  /** La sessione è stata eliminata nell'agente: il task in attesa si chiude, non può più continuare. */
  const closeMissing = async (id: string, followUp: { id: string } | null) => {
    if (followUp) await hub.answer(id, followUp.id, { kind: 'ask', value: null });
  };

  const Missing = Type.Object({ message: Type.String(), closed: Type.Boolean() });

  app.get(
    '/api/runs/:id/session/targets',
    { schema: { params: RunParams, response: { 200: Type.Array(OpenTargetSchema), ...errors } } },
    async (req, reply) => {
      if (!(await runs.get(req.params.id))) return reply.callNotFound();
      if (!(await externalAllowed())) return [];
      const s = await externalSession(req.params.id);
      if (!s) return [];
      try {
        return await hub.sessionTargets(s.agentId);
      } catch (e) {
        const err = runnerError(e);
        return reply.code(err.code).send({ message: err.message });
      }
    },
  );

  app.post(
    '/api/runs/:id/session/open',
    {
      schema: {
        params: RunParams,
        body: OpenProjectSchema,
        response: { 204: Type.Null(), 410: Missing, ...errors },
      },
    },
    async (req, reply) => {
      if (!(await runs.get(req.params.id))) return reply.callNotFound();
      if (!(await externalAllowed()))
        return reply
          .code(409)
          .send({ message: 'Aprire le sessioni fuori da Jeko è spento nelle opzioni' });
      const s = await externalSession(req.params.id);
      if (!s)
        return reply.code(409).send({ message: 'La sessione è in uso da Jeko o non c’è ancora' });
      try {
        const state = await hub.checkSession(s.agentId, s.sessionId);
        if (state.exists === false) {
          await closeMissing(req.params.id, s.followUp);
          return reply.code(410).send({
            message: 'La sessione non esiste più nell’agente',
            closed: !!s.followUp,
          });
        }
        if (state.busy)
          return reply
            .code(409)
            .send({ message: 'La sessione è già aperta in un altro programma' });
        const target = (await hub.sessionTargets(s.agentId)).find((t) => t.id === req.body.target);
        if (!target) return reply.code(409).send({ message: 'Programma non disponibile' });
        await hub.openSession(s.agentId, target.id, s.sessionId, s.cwd);
        // Solo un task aperto va in pausa: uno chiuso Jeko non lo riprende più.
        if (s.followUp)
          await hub.setExternal(req.params.id, {
            target: target.id,
            label: target.label,
            at: new Date().toISOString(),
          });
        return reply.code(204).send(null);
      } catch (e) {
        const err = runnerError(e);
        return reply.code(err.code).send({ message: err.message });
      }
    },
  );

  // Riprende in Jeko la sessione aperta fuori: solo se l'altro programma l'ha lasciata.
  app.post(
    '/api/runs/:id/session/resume',
    {
      schema: {
        params: RunParams,
        response: { 200: Type.Object({ closed: Type.Boolean() }), ...errors },
      },
    },
    async (req, reply) => {
      const s = await runs.session(req.params.id);
      if (!s) return reply.callNotFound();
      if (!s.external || !s.agentId || !s.sessionId) {
        await hub.setExternal(req.params.id, null);
        return { closed: false };
      }
      try {
        const state = await hub.checkSession(s.agentId, s.sessionId);
        if (state.busy)
          return reply.code(409).send({
            message: `La sessione è ancora aperta in ${s.external.label}: chiudila e riprova`,
          });
        await hub.setExternal(req.params.id, null);
        if (state.exists !== false) return { closed: false };
        await closeMissing(req.params.id, (await externalSession(req.params.id))?.followUp ?? null);
        return { closed: true };
      } catch (e) {
        const err = runnerError(e);
        return reply.code(err.code).send({ message: err.message });
      }
    },
  );

  app.post('/api/runs/:id/cancel', { schema: { params: RunParams } }, async (req, reply) => {
    if (!(await runs.get(req.params.id))) return reply.callNotFound();
    if (!(await hub.cancel(req.params.id))) {
      return reply.code(409).send({ message: 'La run è già conclusa' });
    }
    return reply.code(202).send();
  });

  // Task diretto al lavoro: ferma il turno di claude, il task resta aperto.
  app.post('/api/runs/:id/interrupt', { schema: { params: RunParams } }, async (req, reply) => {
    if (!(await runs.get(req.params.id))) return reply.callNotFound();
    if (!(await hub.interrupt(req.params.id)))
      return reply.code(409).send({ message: 'Il task non sta lavorando' });
    return reply.code(202).send();
  });
};
