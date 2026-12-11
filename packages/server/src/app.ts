import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import websocket from '@fastify/websocket';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { folderKey, HealthSchema } from '@jeko/shared';
import { AttachmentStore } from './attachments/store.js';
import { SettingsFile } from './data/files.js';
import { NoteStore } from './notes/store.js';
import { PhraseStore } from './phrases/store.js';
import { ProjectStore } from './projects/store.js';
import { TemplateStore, type TemplateFile } from './projects/templates.js';
import { Cleanup } from './cleanup/cleanup.js';
import { appRoutes, type AppControl } from './routes/app.js';
import { cleanupRoutes } from './routes/cleanup.js';
import { attachmentRoutes } from './routes/attachments.js';
import { noteRoutes } from './routes/notes.js';
import { phraseRoutes } from './routes/phrases.js';
import { projectRoutes } from './routes/projects.js';
import { remoteRoutes } from './routes/remote.js';
import { runRoutes } from './routes/runs.js';
import { sequenceRoutes } from './routes/sequences.js';
import { settingsRoutes } from './routes/settings.js';
import { setupRoutes } from './routes/setup.js';
import { staticRoutes } from './routes/static.js';
import { statsRoutes } from './routes/stats.js';
import { templateRoutes } from './routes/templates.js';
import { workflowRoutes } from './routes/workflows.js';
import { LocalRelay } from './remote/local-relay.js';
import { RemoteLink } from './remote/link.js';
import { RemoteStore } from './remote/store.js';
import { RunnerHub } from './runs/hub.js';
import { RunStore } from './runs/store.js';
import { Sequencer } from './sequence/sequencer.js';
import { ClaudeModelStore } from './settings/claude-models.js';
import { UsageLimitsStore } from './settings/usage-limits.js';
import { UserSettingsStore } from './settings/store.js';
import { VERSION } from './version.js';
import { WorkflowStore } from './workflows/store.js';

export interface AppOptions {
  /** Cartella dei dati (`settings.json`, `projects.json`, `notes.json`, `runs/`…). */
  dataDir: string;
  logger?: boolean | { level?: string; stream?: NodeJS.WritableStream };
  /** Build della web-app da servire su `/` (assente in sviluppo: c'è `ng serve`). */
  adminDir?: string | undefined;
  /** App desktop: aggiornamenti e uscita (assente nei test e in sviluppo). */
  control?: AppControl | undefined;
  /** Workflow e template di serie da caricare la prima volta. */
  seed?: { workflows: string[]; templates: TemplateFile[] } | undefined;
  /** Relay su questo PC: pagina remota da servire (nel bundle) e porta (0 nei test). */
  relay?: { publicDir?: string | undefined; port?: number } | undefined;
  /** Pulizia: sessioni di claude e registri (di serie `~/.claude/projects` e `<dati>/../logs`). */
  claudeDir?: string | undefined;
  logsDir?: string | undefined;
}

/** Origini ammesse: solo pagine servite dal PC stesso (l'app, `ng serve`). */
const LOCAL_ORIGIN = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/;

export type JekoApp = FastifyInstance & {
  jeko: {
    hub: RunnerHub;
    runs: RunStore;
    remote: RemoteLink;
    relay: LocalRelay;
    settings: UserSettingsStore;
  };
};

export async function buildApp({
  dataDir,
  logger = false,
  adminDir,
  control,
  seed,
  relay: relayOptions,
  claudeDir,
  logsDir,
}: AppOptions): Promise<JekoApp> {
  const app = Fastify({ logger }).withTypeProvider<TypeBoxTypeProvider>();

  await app.register(rateLimit, { max: 300, timeWindow: '1 minute' });
  await app.register(websocket);

  // Il servizio ascolta solo su 127.0.0.1, ma una pagina web qualsiasi aperta nel browser
  // potrebbe chiamarlo: le richieste con un'origine che non è del PC si rifiutano.
  app.addHook('onRequest', async (req, reply) => {
    const origin = req.headers.origin;
    if (origin !== undefined && !LOCAL_ORIGIN.test(origin))
      return reply.code(403).send({ message: 'Origine non ammessa' });
  });

  const settingsFile = new SettingsFile(dataDir);
  const workflows = new WorkflowStore(dataDir, settingsFile);
  const runs = new RunStore(dataDir);
  const settings = new UserSettingsStore(settingsFile);
  const projects = new ProjectStore(dataDir);
  const notes = new NoteStore(dataDir);
  const phrases = new PhraseStore(dataDir);
  const templates = new TemplateStore(dataDir, settingsFile);
  if (seed) {
    await workflows.seed(seed.workflows);
    await templates.seed(seed.templates);
  }
  const claudeModels = new ClaudeModelStore(settingsFile);
  const usageLimits = new UsageLimitsStore(settingsFile);
  const hub = new RunnerHub(
    runs,
    workflows,
    settings,
    projects,
    app.log,
    claudeModels,
    usageLimits,
  );
  if (control)
    hub.useApp({
      check: () => control.updater.check(),
      install: () => control.updater.install(),
      restart: () => control.restart(),
    });

  // La pagina d'avvio dell'app (servita da Neutralino) aspetta il servizio leggendo qui.
  app.get('/api/health', { schema: { response: { 200: HealthSchema } } }, async (_req, reply) => {
    reply.header('access-control-allow-origin', '*');
    return { status: 'ok' as const, app: 'jeko' as const, version: VERSION, runner: hub.connected };
  });

  await app.register(projectRoutes, { projects, workflows, hub, notes });
  await app.register(noteRoutes, { notes, projects });
  await app.register(phraseRoutes, { phrases });
  await app.register(templateRoutes, { templates, runs, hub });
  await app.register(workflowRoutes, { workflows, projects, hub });
  const attachments = new AttachmentStore(dataDir);
  // Copie di bozze mai inviate, abbandonate da tempo: via all'avvio.
  const pruned = attachments.prune();
  if (pruned) app.log.info(`allegati abbandonati tolti: ${pruned}`);
  await app.register(runRoutes, {
    runs,
    workflows,
    projects,
    hub,
    attachments,
    settings,
    phrases,
  });
  await app.register(statsRoutes, { runs, projects });
  const sequencer = new Sequencer({
    dataDir,
    runs,
    notes,
    projects,
    hub,
    limits: usageLimits,
    log: app.log,
  });
  await app.register(sequenceRoutes, { sequencer, projects });
  app.addHook('onReady', async () => sequencer.start());
  app.addHook('onClose', async () => sequencer.stop());
  const cleanup = new Cleanup({
    dataDir,
    projects,
    runs,
    claudeDir,
    logsDir,
    runsRemoved: (ids) => hub.runsRemoved(ids),
  });
  await app.register(cleanupRoutes, { cleanup });
  await app.register(setupRoutes, { settings: settingsFile, workflows, hub, version: VERSION });
  await app.register(settingsRoutes, { settings, hub });
  await app.register(appRoutes, { control, runs, version: VERSION });
  await app.register(attachmentRoutes, { attachments, hub });

  // Accesso remoto: le richieste dei dispositivi passano di qui (`inject`), solo quelle ammesse.
  const remoteStore = new RemoteStore(dataDir);
  const relay = new LocalRelay({
    store: remoteStore,
    dataDir: join(dataDir, 'relay'),
    publicDir: relayOptions?.publicDir,
    ...(relayOptions?.port !== undefined && { port: relayOptions.port }),
    log: { info: (m) => app.log.info(m), warn: (m) => app.log.warn(m) },
  });
  const remote = new RemoteLink({
    store: remoteStore,
    hostUrl: () => (remoteStore.localRelay ? relay.url : remoteStore.relayUrl),
    inject: async (req) => {
      const res = await app.inject({
        method: req.method as 'GET',
        url: req.url,
        ...(req.payload !== undefined && { payload: req.payload as object }),
      });
      return { status: res.statusCode, body: res.body };
    },
    subscribe: (fn) => hub.onBroadcast(fn),
    changed: () => hub.remoteChanged(),
    log: { info: (m) => app.log.info(m), warn: (m) => app.log.warn(m) },
    defaultModel: (cwd) => {
      const m = claudeModels.get();
      const key = folderKey(cwd);
      return (key && m.byFolder[key]) || m.last;
    },
    lang: async () => (await settings.get()).lang,
    limits: () => usageLimits.get(),
  });
  await app.register(remoteRoutes, { store: remoteStore, link: remote, relay, hub });
  app.addHook('onClose', async () => {
    remote.stop();
    await relay.stop();
  });
  // Progetti cambiati (preferiti, nomi, eliminazioni) o opzioni (lingua): i dispositivi remoti
  // li rivedono.
  app.addHook('onResponse', async (req, reply) => {
    if (
      req.method !== 'GET' &&
      (req.url.startsWith('/api/projects') || req.url === '/api/settings') &&
      reply.statusCode < 400
    )
      remote.refresh();
  });

  app.get('/ws/admin', { websocket: true }, (socket) => hub.attachAdmin(socket));

  if (adminDir) await app.register(staticRoutes, { root: adminDir });

  return Object.assign(app, { jeko: { hub, runs, remote, relay, settings } }) as unknown as JekoApp;
}
