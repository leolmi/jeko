import { Type, type Static } from '@sinclair/typebox';
import {
  AgentId,
  AgentsSettingsSchema,
  AttachmentSchema,
  ContextExclusionsSchema,
  ContextInventorySchema,
  Id,
  ProjectPromptSchema,
  PromptName,
  Timestamp,
  UserSettingsSchema,
  type Project,
} from './contract.js';
import { UsageLimitsSchema, type UsageLimits } from './limits.js';
import type { Sequence } from './sequence.js';
import { StepMarkSchema, type StepMark } from './workflow/path.js';
import { AgentChoiceSchema } from './workflow/schema.js';
import { AgentUsageSchema, RunEventSchema, RunStateSchema } from './workflow/run.js';
import {
  PolicyActionSchema,
  RunModeSchema,
  WorkflowKindSchema,
  WorkflowSchema,
} from './workflow/schema.js';

// ---------- richieste all'utente durante una run ----------

/** Scelta proposta da claude (AskUserQuestion): l'utente può sempre scrivere altro. */
export const AskOptionSchema = Type.Object({
  label: Type.String(),
  description: Type.Optional(Type.String()),
});
export type AskOption = Static<typeof AskOptionSchema>;

export const PromptSchema = Type.Union([
  Type.Object({
    kind: Type.Literal('ask'),
    stepId: Type.String(),
    question: Type.String(),
    required: Type.Boolean(),
    enum: Type.Optional(Type.Array(Type.String())),
    default: Type.Optional(Type.String()),
    /** Domanda di claude: titolo breve, scelte e se se ne possono prendere più d'una. */
    header: Type.Optional(Type.String()),
    options: Type.Optional(Type.Array(AskOptionSchema)),
    multiSelect: Type.Optional(Type.Boolean()),
  }),
  Type.Object({
    kind: Type.Literal('approve'),
    stepId: Type.String(),
    message: Type.String(),
    reason: Type.Union([Type.Literal('gate'), Type.Literal('policy')]),
    actions: Type.Optional(Type.Array(PolicyActionSchema)),
    /** Gate: uscita dell'ultimo passo agent (es. il piano da approvare). */
    output: Type.Optional(Type.String()),
  }),
  Type.Object({
    kind: Type.Literal('review'),
    stepId: Type.String(),
    output: Type.String(),
  }),
]);
export type Prompt = Static<typeof PromptSchema>;
export type PromptKind = Prompt['kind'];

/** Allegati di una richiesta o di un messaggio. */
const Attachments = Type.Array(AttachmentSchema, { maxItems: 30 });

export const AnswerSchema = Type.Union([
  Type.Object(
    {
      kind: Type.Literal('ask'),
      value: Type.Union([Type.String(), Type.Null()]),
      /** Allegati del messaggio (task diretto che continua): l'agente riceve i percorsi. */
      attachments: Type.Optional(Attachments),
      /** Task diretto in attesa: la sessione dell'agente riparte vuota, il task continua. */
      newSession: Type.Optional(Type.Boolean()),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      kind: Type.Literal('approve'),
      approved: Type.Boolean(),
      note: Type.Optional(Type.String()),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      kind: Type.Literal('review'),
      ok: Type.Boolean(),
      feedback: Type.Optional(Type.String({ minLength: 1 })),
    },
    { additionalProperties: false },
  ),
]);
export type Answer = Static<typeof AnswerSchema>;

// ---------- verifiche dell'ambiente (primo avvio) ----------

/** Esito di una verifica: `error` blocca il primo avvio, `warn` è solo un avviso. */
export const CheckSchema = Type.Object({
  id: Type.String({ minLength: 1 }),
  ok: Type.Boolean(),
  severity: Type.Union([Type.Literal('error'), Type.Literal('warn')]),
  detail: Type.Optional(Type.String()),
});
export type Check = Static<typeof CheckSchema>;

/** Agente che il runner sa usare: le verifiche con id `<id>` o `<id>.…` sono sue. */
export const AgentInfoSchema = Type.Object({
  id: AgentId,
  label: Type.String({ minLength: 1 }),
  /** Comando usato senza un comando nelle impostazioni. */
  command: Type.String(),
  /** Driver in anteprima, non ancora provato con la CLI vera. */
  preview: Type.Optional(Type.Boolean()),
});
export type AgentInfo = Static<typeof AgentInfoSchema>;

// ---------- processi lasciati attivi da un task ----------

/** Processo avviato da claude con `start_process`: resta attivo fino alla chiusura del task. */
export const TaskProcessSchema = Type.Object({
  pid: Type.Integer(),
  command: Type.String(),
  cwd: Type.String(),
  log: Type.String(),
  startedAt: Timestamp,
  alive: Type.Boolean(),
});
export type TaskProcess = Static<typeof TaskProcessSchema>;

// ---------- WebSocket runner ↔ server ----------

/** Programma del PC con cui aprire la cartella di un progetto (`files`: Esplora risorse, Finder…). */
export const OpenTargetSchema = Type.Object({
  id: Type.String({ minLength: 1, maxLength: 200 }),
  label: Type.String(),
  kind: Type.Union([Type.Literal('files'), Type.Literal('terminal'), Type.Literal('ide')]),
});
export type OpenTarget = Static<typeof OpenTargetSchema>;

/** Stato della sessione di un agente: aperta da un altro programma, ancora esistente (null: non si sa). */
export const SessionStateSchema = Type.Object({
  busy: Type.Boolean(),
  exists: Type.Union([Type.Boolean(), Type.Null()]),
});
export type SessionState = Static<typeof SessionStateSchema>;

/** Sessione di un task aperta fuori da Jeko: finché non la si riprende, Jeko non la tocca. */
export const ExternalSessionSchema = Type.Object({
  target: Type.String(),
  label: Type.String(),
  at: Timestamp,
});
export type ExternalSession = Static<typeof ExternalSessionSchema>;

/**
 * Messaggio in coda di un task diretto al lavoro: parte da solo quando il task torna in attesa.
 * Uno solo per task: i messaggi messi in coda dopo si aggiungono a questo.
 */
export const QueuedMessageSchema = Type.Object({
  text: Type.String(),
  attachments: Type.Optional(Attachments),
  /** Messaggi uniti in questo (assente = 1). */
  count: Type.Optional(Type.Integer({ minimum: 1 })),
  at: Timestamp,
});
export type QueuedMessage = Static<typeof QueuedMessageSchema>;

/** Messaggio da mettere in coda in un task diretto. */
export const EnqueueMessageSchema = Type.Object(
  { value: Type.String({ minLength: 1, pattern: '\\S' }), attachments: Type.Optional(Attachments) },
  { additionalProperties: false },
);
export type EnqueueMessage = Static<typeof EnqueueMessageSchema>;

export const RunnerToServerSchema = Type.Union([
  Type.Object({
    type: Type.Literal('hello'),
    runnerId: Type.String({ minLength: 1 }),
    version: Type.String(),
    /** Run ancora vive nel runner (dopo una riconnessione). */
    activeRuns: Type.Array(Type.String()),
    /** Verifiche dell'ambiente del runner (claude, git, permessi…). */
    checks: Type.Optional(Type.Array(CheckSchema)),
    /** Agenti disponibili, il predefinito per primo. */
    agents: Type.Optional(Type.Array(AgentInfoSchema)),
  }),
  /** Verifiche rifatte su richiesta del server. */
  Type.Object({ type: Type.Literal('checks'), checks: Type.Array(CheckSchema) }),
  /** Evento dal giornale del runner: `seq` cresce per run, senza buchi; il server lo conferma. */
  Type.Object({
    type: Type.Literal('run.event'),
    seq: Type.Integer({ minimum: 1 }),
    event: RunEventSchema,
  }),
  /** Fine del reinvio dopo `hello`: ora il server può (ri)avviare le run. */
  Type.Object({ type: Type.Literal('ready') }),
  /** Risposta di claude a una richiesta di assistenza (`text`), o l'errore. */
  Type.Object({
    type: Type.Literal('assist.result'),
    requestId: Type.String({ minLength: 1 }),
    text: Type.Union([Type.String(), Type.Null()]),
    error: Type.Optional(Type.String()),
  }),
  /** Cartella scelta col dialogo del PC: `path` null se l'utente ha annullato. */
  Type.Object({
    type: Type.Literal('folder.picked'),
    requestId: Type.String({ minLength: 1 }),
    path: Type.Union([Type.String(), Type.Null()]),
    /** Con `files`: i file scelti (vuoto se l'utente ha annullato). */
    paths: Type.Optional(Type.Array(Type.String())),
    error: Type.Optional(Type.String()),
  }),
  /** Prompt del progetto dopo l'operazione richiesta, o l'errore. */
  Type.Object({
    type: Type.Literal('prompts.result'),
    requestId: Type.String({ minLength: 1 }),
    prompts: Type.Array(ProjectPromptSchema),
    error: Type.Optional(Type.String()),
  }),
  /** Cosa claude carica all'avvio nella cartella, o l'errore. */
  Type.Object({
    type: Type.Literal('context.result'),
    requestId: Type.String({ minLength: 1 }),
    inventory: Type.Union([ContextInventorySchema, Type.Null()]),
    error: Type.Optional(Type.String()),
  }),
  /** Programmi del PC con cui aprire una cartella, o l'errore. */
  Type.Object({
    type: Type.Literal('targets.result'),
    requestId: Type.String({ minLength: 1 }),
    targets: Type.Array(OpenTargetSchema),
    error: Type.Optional(Type.String()),
  }),
  /** Programma aperto sul PC, o l'errore. */
  Type.Object({
    type: Type.Literal('target.opened'),
    requestId: Type.String({ minLength: 1 }),
    error: Type.Optional(Type.String()),
  }),
  /** Esito di una `session.request`: programmi, stato della sessione o nulla (aperta), o l'errore. */
  Type.Object({
    type: Type.Literal('session.result'),
    requestId: Type.String({ minLength: 1 }),
    targets: Type.Optional(Type.Array(OpenTargetSchema)),
    state: Type.Optional(SessionStateSchema),
    error: Type.Optional(Type.String()),
  }),
  /** Processi del task (dopo l'eventuale chiusura), o l'errore. */
  Type.Object({
    type: Type.Literal('processes.result'),
    requestId: Type.String({ minLength: 1 }),
    processes: Type.Array(TaskProcessSchema),
    error: Type.Optional(Type.String()),
  }),
  Type.Object({
    type: Type.Literal('run.prompt'),
    runId: Type.String(),
    promptId: Id,
    prompt: PromptSchema,
  }),
  /**
   * Chat essenziale: claude ha capito il progetto (strumento `open_project`). Il server lo
   * registra se è nuovo e passa il lavoro a un task diretto nella sua cartella.
   */
  Type.Object({
    type: Type.Literal('chat.open'),
    requestId: Type.String({ minLength: 1 }),
    runId: Type.String({ minLength: 1 }),
    path: Type.String({ minLength: 1, maxLength: 1000 }),
    name: Type.Optional(Type.String({ maxLength: 120 })),
    request: Type.String({ minLength: 1, maxLength: 20_000 }),
    /** Workflow con cui lavorare (nome); senza, un task diretto. */
    workflow: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
  }),
  /**
   * Chat essenziale: l'utente chiede una nuova sessione (strumento `new_session`). Il server apre
   * un task nello stesso progetto, che aspetta il primo messaggio o parte da `message`; questo si
   * chiude a fine turno. Risposta: `chat.opened`.
   */
  Type.Object({
    type: Type.Literal('chat.renew'),
    requestId: Type.String({ minLength: 1 }),
    runId: Type.String({ minLength: 1 }),
    /** Messaggio di continuazione scritto da claude: primo messaggio della nuova sessione. */
    message: Type.Optional(Type.String({ minLength: 1, maxLength: 20_000 })),
  }),
  /**
   * Chat essenziale: controlla se c'è una nuova versione di Jeko e, con `install`, la installa;
   * l'app si riavvia alla fine del turno (strumenti `check_update` e `install_update`).
   */
  Type.Object({
    type: Type.Literal('app.update'),
    requestId: Type.String({ minLength: 1 }),
    runId: Type.String({ minLength: 1 }),
    install: Type.Boolean(),
  }),
  /** Limiti d'uso dell'abbonamento, letti dall'uscita di un turno dell'agente. */
  Type.Object({ type: Type.Literal('limits'), limits: UsageLimitsSchema }),
  /** Limiti d'uso letti su richiesta (`limits.request`), o l'errore. */
  Type.Object({
    type: Type.Literal('limits.result'),
    requestId: Type.String({ minLength: 1 }),
    limits: Type.Union([UsageLimitsSchema, Type.Null()]),
    error: Type.Optional(Type.String()),
  }),
]);
export type RunnerToServer = Static<typeof RunnerToServerSchema>;

export const RunStartSchema = Type.Object({
  type: Type.Literal('run.start'),
  runId: Type.String(),
  workflow: WorkflowSchema,
  request: Type.String(),
  mode: RunModeSchema,
  inputs: Type.Optional(Type.Record(Type.String(), Type.String())),
  cwd: Type.Optional(Type.String()),
  state: Type.Optional(RunStateSchema),
  /** Opzioni dell'utente al momento dell'avvio. */
  settings: Type.Optional(UserSettingsSchema),
  /** Esclusioni dal contesto di claude, dal progetto della cartella. */
  exclude: Type.Optional(ContextExclusionsSchema),
  /** Ragionamento e modello scelti dall'utente, per i passi agent che non li fissano. */
  agent: Type.Optional(AgentChoiceSchema),
  /**
   * Agente della run, fissato al primo avvio: una ripresa usa lo stesso anche se nelle Opzioni
   * è cambiato (la sessione è di quell'agente). Senza, quello delle `settings`.
   */
  agentId: Type.Optional(AgentId),
  /** Sessione di claude da cui ripartire (copiata) al primo turno: task che continua un altro. */
  forkSession: Type.Optional(Type.String({ minLength: 1 })),
  /** Cartelle fuori dal progetto che l'agente può leggere: quelle degli allegati. */
  dirs: Type.Optional(Type.Array(Type.String({ minLength: 1 }))),
  /** Task della chat essenziale: claude può passare il lavoro a un progetto (`open_project`). */
  chat: Type.Optional(Type.Boolean()),
});
export type RunStart = Static<typeof RunStartSchema>;

export const ServerToRunnerSchema = Type.Union([
  RunStartSchema,
  Type.Object({
    type: Type.Literal('run.answer'),
    runId: Type.String(),
    promptId: Id,
    answer: AnswerSchema,
  }),
  Type.Object({ type: Type.Literal('run.cancel'), runId: Type.String() }),
  /** Task diretto: ferma il turno di claude in corso; il task resta aperto. */
  Type.Object({ type: Type.Literal('run.interrupt'), runId: Type.String() }),
  /** Rifai le verifiche dell'ambiente e rimandale. */
  Type.Object({ type: Type.Literal('checks.request') }),
  /**
   * Agente scelto nelle impostazioni, per assistenza, analisi del contesto e verifiche (le run
   * lo ricevono nelle `settings` di `run.start`). Il runner rifà le verifiche se cambia.
   */
  Type.Object({ type: Type.Literal('agents.config'), agents: AgentsSettingsSchema }),
  /** Chiedi a claude, senza strumenti né progetto, una risposta testuale al prompt. */
  Type.Object({
    type: Type.Literal('assist.request'),
    requestId: Type.String({ minLength: 1 }),
    prompt: Type.String({ minLength: 1 }),
  }),
  /** Leggi ora i limiti d'uso dell'abbonamento (un turno minimo dell'agente) e rimandali. */
  Type.Object({ type: Type.Literal('limits.request'), requestId: Type.String({ minLength: 1 }) }),
  /** Apri sul PC il dialogo di scelta di una cartella e rimanda quella scelta. */
  Type.Object({
    type: Type.Literal('folder.pick'),
    requestId: Type.String({ minLength: 1 }),
    start: Type.Optional(Type.String()),
    title: Type.Optional(Type.String({ maxLength: 200 })),
    /** Scegli dei file (anche più d'uno) invece di una cartella. */
    files: Type.Optional(Type.Boolean()),
  }),
  /** Prompt del progetto in `.jeko/prompts/`: elenco, salvataggio o eliminazione di uno. */
  Type.Object({
    type: Type.Literal('prompts.request'),
    requestId: Type.String({ minLength: 1 }),
    cwd: Type.String({ minLength: 1 }),
    op: Type.Union([
      Type.Object({ kind: Type.Literal('list') }),
      Type.Object({ kind: Type.Literal('save'), name: PromptName, text: Type.String() }),
      Type.Object({ kind: Type.Literal('delete'), name: PromptName }),
    ]),
  }),
  /** Avvia claude un attimo nella cartella e rimanda cosa carica (strumenti, MCP, plugin…). */
  Type.Object({
    type: Type.Literal('context.request'),
    requestId: Type.String({ minLength: 1 }),
    cwd: Type.String({ minLength: 1 }),
  }),
  /** Elenca i terminali e gli IDE installati sul PC. */
  Type.Object({ type: Type.Literal('targets.request'), requestId: Type.String({ minLength: 1 }) }),
  /** Apri sul PC la cartella con uno di quei programmi. */
  Type.Object({
    type: Type.Literal('target.open'),
    requestId: Type.String({ minLength: 1 }),
    target: Type.String({ minLength: 1 }),
    cwd: Type.String({ minLength: 1 }),
  }),
  /**
   * Sessione di un agente fuori da Jeko: con quali programmi si apre, aprirla con uno di
   * quelli, o controllare se è aperta altrove o è stata eliminata.
   */
  Type.Object({
    type: Type.Literal('session.request'),
    requestId: Type.String({ minLength: 1 }),
    agentId: AgentId,
    op: Type.Union([
      Type.Object({ kind: Type.Literal('targets') }),
      Type.Object({
        kind: Type.Literal('open'),
        target: Type.String({ minLength: 1 }),
        sessionId: Type.String({ minLength: 1 }),
        cwd: Type.String({ minLength: 1 }),
      }),
      Type.Object({ kind: Type.Literal('check'), sessionId: Type.String({ minLength: 1 }) }),
    ]),
  }),
  /** Processi lasciati attivi da un task: elenco, o chiusura di quelli vivi e poi l'elenco. */
  Type.Object({
    type: Type.Literal('processes.request'),
    requestId: Type.String({ minLength: 1 }),
    runId: Type.String({ minLength: 1 }),
    stop: Type.Boolean(),
  }),
  /** Esito di `chat.open` e `chat.renew`: il task che continua il lavoro e il nome del progetto, o l'errore. */
  Type.Object({
    type: Type.Literal('chat.opened'),
    requestId: Type.String({ minLength: 1 }),
    runId: Type.Optional(Type.String()),
    project: Type.Optional(Type.String()),
    queued: Type.Optional(Type.Boolean()),
    error: Type.Optional(Type.String()),
  }),
  /** Esito di `app.update`: versioni, se è stata installata la nuova (riavvio a fine turno), o l'errore. */
  Type.Object({
    type: Type.Literal('app.updated'),
    requestId: Type.String({ minLength: 1 }),
    current: Type.Optional(Type.String()),
    latest: Type.Optional(Type.Union([Type.String(), Type.Null()])),
    available: Type.Optional(Type.Boolean()),
    installed: Type.Optional(Type.Boolean()),
    notes: Type.Optional(Type.String()),
    error: Type.Optional(Type.String()),
  }),
  /** Eventi salvati fino a `seq` compreso: il runner può toglierli dal giornale. */
  Type.Object({
    type: Type.Literal('run.ack'),
    runId: Type.String(),
    seq: Type.Integer({ minimum: 1 }),
  }),
]);
export type ServerToRunner = Static<typeof ServerToRunnerSchema>;

/** Richiesta della web-app: aprire la cartella del progetto con un programma del PC. */
export const OpenProjectSchema = Type.Object(
  { target: OpenTargetSchema.properties.id },
  { additionalProperties: false },
);
export type OpenProject = Static<typeof OpenProjectSchema>;

/** Richiesta della web-app: aprire il dialogo di scelta della cartella sul PC del runner. */
export const PickFolderSchema = Type.Object(
  {
    start: Type.Optional(Type.String({ maxLength: 1000 })),
    title: Type.Optional(Type.String({ maxLength: 200 })),
  },
  { additionalProperties: false },
);
export type PickFolder = Static<typeof PickFolderSchema>;

export const IssueSchema = Type.Object({
  path: Type.Array(Type.Union([Type.String(), Type.Number()])),
  message: Type.String(),
  line: Type.Optional(Type.Integer()),
  col: Type.Optional(Type.Integer()),
});

/** Esito della verifica di uno YAML: il workflow letto, o gli errori con la riga. */
export const WorkflowCheckSchema = Type.Union([
  Type.Object({ ok: Type.Literal(true), workflow: WorkflowSchema }),
  Type.Object({ ok: Type.Literal(false), issues: Type.Array(IssueSchema) }),
]);
export type WorkflowCheck = Static<typeof WorkflowCheckSchema>;

/** Modifica di un workflow chiesta all'AI: lo YAML attuale e cosa cambiare. */
export const AssistWorkflowSchema = Type.Object(
  {
    yaml: Type.String({ maxLength: 100_000 }),
    request: Type.String({ minLength: 1, maxLength: 4000 }),
  },
  { additionalProperties: false },
);
export type AssistWorkflow = Static<typeof AssistWorkflowSchema>;

/** Proposta dell'AI: lo YAML nuovo, un riassunto e gli errori rimasti (vuoti se valido). */
export const WorkflowProposalSchema = Type.Object({
  yaml: Type.String(),
  summary: Type.String(),
  issues: Type.Array(IssueSchema),
});
export type WorkflowProposal = Static<typeof WorkflowProposalSchema>;

// ---------- REST ----------

export const WorkflowRecordSchema = Type.Object({
  name: Type.String(),
  version: Type.Integer(),
  kind: WorkflowKindSchema,
  description: Type.Optional(Type.String()),
  yaml: Type.String(),
  createdAt: Timestamp,
});
export type WorkflowRecord = Static<typeof WorkflowRecordSchema>;

export const SaveWorkflowSchema = Type.Object(
  { yaml: Type.String({ minLength: 1 }) },
  { additionalProperties: false },
);

export const RunRowStatusSchema = Type.Union([
  Type.Literal('queued'),
  Type.Literal('running'),
  Type.Literal('waiting'),
  Type.Literal('done'),
  Type.Literal('failed'),
  Type.Literal('rejected'),
  Type.Literal('cancelled'),
]);
export type RunRowStatus = Static<typeof RunRowStatusSchema>;

export const FINAL_STATUSES: readonly RunRowStatus[] = ['done', 'failed', 'rejected', 'cancelled'];

export const StartRunSchema = Type.Object(
  {
    /** Senza workflow: quello del progetto della cartella, o il predefinito. */
    workflow: Type.Optional(Type.String({ minLength: 1 })),
    version: Type.Optional(Type.Integer({ minimum: 1 })),
    request: Type.String({ minLength: 1 }),
    mode: RunModeSchema,
    inputs: Type.Optional(Type.Record(Type.String(), Type.String())),
    cwd: Type.Optional(Type.String({ minLength: 1 })),
    /** Task diretto: niente workflow di sviluppo, claude esegue la richiesta così com'è. */
    direct: Type.Optional(Type.Boolean()),
    /** Ragionamento e modello del task; i campi assenti vengono dal progetto della cartella. */
    agent: Type.Optional(AgentChoiceSchema),
    /** Task diretto chiuso da cui continuare: claude riparte dalla sua conversazione. */
    from: Type.Optional(Id),
    /** File da passare all'agente: le copie vanno nella cartella del task. */
    attachments: Type.Optional(Attachments),
    /**
     * Chat essenziale: task diretto nella cartella dei progetti (`cwd` non serve) che passa il
     * lavoro al progetto scelto.
     */
    chat: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);
export type StartRun = Static<typeof StartRunSchema>;

/** Nuovo progetto creato da Jeko: nome, richiesta e, se c'è, il template da seguire. */
export const CreateProjectRunSchema = Type.Object(
  {
    name: Type.String({ minLength: 1, maxLength: 120, pattern: '\\S' }),
    request: Type.String({ minLength: 1 }),
    template: Type.Optional(Type.String({ minLength: 1 })),
    mode: RunModeSchema,
  },
  { additionalProperties: false },
);
export type CreateProjectRun = Static<typeof CreateProjectRunSchema>;

export const RunSummarySchema = Type.Object({
  id: Id,
  workflow: Type.String(),
  version: Type.Integer(),
  request: Type.String(),
  mode: RunModeSchema,
  status: RunRowStatusSchema,
  error: Type.Union([Type.String(), Type.Null()]),
  /** Cartella in cui lavora: lega la run al suo progetto. */
  cwd: Type.Union([Type.String(), Type.Null()]),
  /** Consumo dei turni di claude finora (dall'ultimo stato salvato). */
  usage: Type.Union([AgentUsageSchema, Type.Null()]),
  /** Percorso per l'elenco dei task: passi del workflow o turni del task diretto. */
  path: Type.Array(StepMarkSchema),
  /** Task diretto: il messaggio di ciascun turno, nell'ordine dei pallini (accorciato). */
  turns: Type.Optional(Type.Array(Type.String())),
  /** Task diretto: indici dei pallini che aprono una nuova sessione nello stesso task. */
  breaks: Type.Optional(Type.Array(Type.Integer({ minimum: 0 }))),
  /** Task da cui questo continua, se c'è. */
  from: Type.Optional(Id),
  /**
   * Nato senza richiesta (nuova sessione): `request` è il primo messaggio, vuota finché non arriva.
   */
  blank: Type.Optional(Type.Boolean()),
  /** Ragionamento e modello scelti all'avvio (task e progetto); assente se nessuno. */
  agent: Type.Optional(AgentChoiceSchema),
  /** Sessione aperta fuori da Jeko: il task è in pausa finché non la si riprende. */
  external: Type.Optional(ExternalSessionSchema),
  /** Task diretto: messaggio in coda, inviato quando il task torna in attesa. */
  queued: Type.Optional(QueuedMessageSchema),
  /**
   * Task diretto fermo per il limite d'uso: fino a quando (azzeramento). Intanto i messaggi
   * vanno in coda e partono da soli all'azzeramento.
   */
  limited: Type.Optional(Timestamp),
  /** Allegati della richiesta, se ce ne sono. */
  attachments: Type.Optional(Attachments),
  /** Task della chat essenziale (anche quelli a cui la chat ha passato il lavoro). */
  chat: Type.Optional(Type.Boolean()),
  /** Chat: task che ha passato il lavoro a questo (la sua richiesta l'ha scritta claude). */
  parent: Type.Optional(Id),
  /** Chat: task a cui questo ha passato il lavoro. */
  next: Type.Optional(Id),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type RunSummary = Static<typeof RunSummarySchema>;

export const PromptRecordSchema = Type.Object({
  id: Id,
  runId: Id,
  prompt: PromptSchema,
  answer: Type.Union([AnswerSchema, Type.Null()]),
  status: Type.Union([
    Type.Literal('pending'),
    Type.Literal('answered'),
    Type.Literal('superseded'),
  ]),
  createdAt: Timestamp,
});
export type PromptRecord = Static<typeof PromptRecordSchema>;

export const RunEventRecordSchema = Type.Object({
  seq: Type.Integer(),
  event: RunEventSchema,
  at: Timestamp,
});
export type RunEventRecord = Static<typeof RunEventRecordSchema>;

export type RunDetail = RunSummary & { events: RunEventRecord[]; prompts: PromptRecord[] };

/** Stato del primo avvio: servizio, runner e verifiche dell'ambiente. */
export interface SetupStatus {
  completed: boolean;
  server: { version: string; workflows: number };
  runner: {
    connected: boolean;
    runnerId?: string;
    version?: string;
    checks: Check[] | null;
    checkedAt?: string;
    /** Agenti disponibili nel runner. */
    agents?: AgentInfo[];
  };
}

/** Aggiornamento dell'app dalle release GitHub. */
export interface UpdateInfo {
  current: string;
  /** Ultima versione pubblicata; null se non si sa (nessuna release, errore). */
  latest: string | null;
  available: boolean;
  /** Perché non si può installare: avvio dai sorgenti, cartella dell'app non scrivibile. */
  blocked: 'source' | 'readonly' | null;
  checkedAt: string;
  notes?: string;
  error?: string;
}

/** Informazioni sull'app (`GET /api/app`). */
export interface AppInfo {
  version: string;
  /** Gira come app desktop (Neutralino): solo lì ci sono gli aggiornamenti. */
  desktop: boolean;
  /** Ultimo controllo degli aggiornamenti, se fatto. */
  update: UpdateInfo | null;
  /** Task in coda o al lavoro: finché ci sono non si aggiorna. */
  active: number;
  /**
   * Avvio con Windows, nascosto nella tray: null se non si può (non è l'app installata, o il
   * sistema non è Windows).
   */
  autostart: boolean | null;
}

// ---------- WebSocket admin (solo server → admin) ----------

export type AdminMessage =
  | { type: 'runner'; connected: boolean; runnerId?: string }
  | { type: 'run.status'; runId: string; status: RunRowStatus; error: string | null }
  | { type: 'run.event'; runId: string; record: RunEventRecord }
  | { type: 'run.prompt'; runId: string; prompt: PromptRecord }
  /** Percorso aggiornato della run, per l'elenco dei task. */
  | { type: 'run.path'; runId: string; path: StepMark[]; turns?: string[]; breaks?: number[] }
  /** Sessione del task aperta fuori da Jeko (pausa), o ripresa (null). */
  | { type: 'run.external'; runId: string; external: ExternalSession | null }
  /** Messaggio in coda del task cambiato (null: inviato o tolto). */
  | { type: 'run.queued'; runId: string; queued: QueuedMessage | null }
  /** Task diretto fermo per il limite d'uso fino a `limited`, o di nuovo operativo (null). */
  | { type: 'run.limited'; runId: string; limited: string | null }
  /** Un workflow di creazione ha aggiunto un progetto. */
  | { type: 'project.added'; project: Project }
  /** Task conclusi eliminati dall'utente. */
  | { type: 'runs.removed'; ids: string[] }
  /** Modelli predefiniti di claude visti nei task: per cartella e l'ultimo in assoluto. */
  | { type: 'claude.models'; models: ClaudeModels }
  /** Ultimi limiti d'uso dell'abbonamento (null se non ancora noti). */
  | { type: 'limits'; limits: UsageLimits | null }
  /** Code dei progetti cambiate; le note che toccano vanno rilette. */
  | { type: 'sequences'; sequences: Sequence[] }
  /** Accesso remoto cambiato: dispositivi o collegamento col relay. */
  | { type: 'remote' }
  /** Verifiche del runner aggiornate (anche quella di compatibilità con l'agente). */
  | { type: 'checks'; checks: Check[] };

// ---------- accesso remoto ----------

/** `rejected`: il relay non accetta Jeko (segreto sbagliato o mancante); non si riprova da soli. */
export type RemoteStatus = 'off' | 'connecting' | 'online' | 'offline' | 'rejected';

export interface RemoteDeviceInfo {
  id: string;
  name: string | null;
  createdAt: string;
  confirmed: boolean;
  seenAt: string | null;
  /** Non confermato: entro quando va aperto e confermato. */
  expiresAt: string | null;
  /** Pagina aperta adesso. */
  online: boolean;
}

/** `GET /api/remote`. */
export interface RemoteInfo {
  enabled: boolean;
  relayUrl: string;
  /** C'è un segreto del relay salvato (il valore non torna mai indietro). */
  hasSecret: boolean;
  /** Relay su questo PC (avviato da Jeko su 127.0.0.1). */
  localRelay: boolean;
  /** Perché il relay su questo PC non è partito. */
  localRelayError: string | null;
  status: RemoteStatus;
  devices: RemoteDeviceInfo[];
}

export const RemoteConfigSchema = Type.Object(
  {
    enabled: Type.Boolean(),
    relayUrl: Type.Union([
      Type.Literal(''),
      Type.String({ pattern: '^https?://[^\\s/?#]+(/[^\\s?#]*)?$', maxLength: 300 }),
    ]),
    /** Segreto del relay (`RELAY_SECRET`): assente = invariato, '' = nessuno. */
    secret: Type.Optional(Type.String({ maxLength: 200 })),
    /** Relay su questo PC: assente = invariato. */
    localRelay: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);
export type RemoteConfig = Static<typeof RemoteConfigSchema>;

/** Modello predefinito di claude per cartella (`folderKey`), e l'ultimo visto. */
export interface ClaudeModels {
  byFolder: Record<string, string>;
  last: string | null;
}

/** Task conclusi da eliminare: quelli ancora aperti restano. */
export const RemoveRunsSchema = Type.Object(
  { ids: Type.Array(Id, { minItems: 1, maxItems: 500, uniqueItems: true }) },
  { additionalProperties: false },
);

// ---------- statistiche ----------

/** Consumo sommato di un gruppo di run (solo quelle che l'hanno registrato). */
export interface UsageTotals {
  runs: number;
  durationMs: number;
  tokens: number;
  costUsd: number;
}

/** Statistiche delle run ancora presenti, di un progetto o di tutti, da una data. */
export interface Stats {
  /** Inizio del periodo (giorno locale, YYYY-MM-DD); null = dalla prima run. */
  from: string | null;
  to: string;
  totals: {
    runs: number;
    byStatus: Partial<Record<RunRowStatus, number>>;
    /** Segui workflow e richiesta libera. */
    plan: UsageTotals;
    direct: UsageTotals;
  };
  /** Un giorno per riga, dal primo del periodo a oggi. */
  days: { day: string; plan: UsageTotals; direct: UsageTotals }[];
  /** Per progetto (null = run fuori da un progetto), dal più caro. */
  projects: {
    id: string | null;
    name: string;
    runs: number;
    done: number;
    failed: number;
    usage: UsageTotals;
  }[];
  /** Passi agent sommati per workflow e passo, dal più caro. */
  steps: { workflow: string; stepId: string; title: string; runs: number; usage: UsageTotals }[];
}
