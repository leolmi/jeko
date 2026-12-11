import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { basename, isAbsolute } from 'node:path';
import type { FastifyBaseLogger } from 'fastify';
import type { WebSocket } from 'ws';
import {
  agentAnswer,
  DIRECT_FOLLOW_UP,
  DIRECT_WORKFLOW,
  directWorkflow,
  FINAL_STATUSES,
  folderKey,
  noExclusions,
  RunnerToServerSchema,
  validator,
  withAttachments,
  type AdminMessage,
  type AgentInfo,
  type Answer,
  type Attachment,
  type Check,
  type ContextInventory,
  type ExternalSession,
  type SessionState,
  type OpenTarget,
  type ProjectPrompt,
  type RunEvent,
  type RunnerToServer,
  type RunRowStatus,
  type Sequence,
  type ServerToRunner,
  type TaskProcess,
  type UpdateInfo,
  type UsageLimits,
  type Workflow,
} from '@jeko/shared';
import type { ProjectStore } from '../projects/store.js';
import { classifyFailure } from '../sequence/classify.js';
import type { ClaudeModelStore } from '../settings/claude-models.js';
import type { UserSettingsStore } from '../settings/store.js';
import type { UsageLimitsStore } from '../settings/usage-limits.js';
import type { WorkflowStore } from '../workflows/store.js';
import type { RunLaunch, RunStore } from './store.js';

const isRunnerMessage = validator(RunnerToServerSchema);

/** Capo del server della connessione con il runner (in memoria, stesso processo). */
export interface RunnerSocket {
  readonly OPEN: number;
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(event: 'message', listener: (data: unknown) => void): unknown;
  on(event: 'close', listener: () => void): unknown;
}

/** Quanto si aspetta che l'utente scelga una cartella nel dialogo. */
const PICK_TIMEOUT_MS = 10 * 60_000;
const OPEN_TIMEOUT_MS = 15_000;
/** Quanto si aspetta una risposta di claude a una richiesta di assistenza. */
const ASSIST_TIMEOUT_MS = 5 * 60_000;
/** Lettura del contesto: claude parte, carica plugin e server MCP e manda l'elenco. */
const CONTEXT_TIMEOUT_MS = 90_000;
/** Controllo dei processi: su Windows serve un PowerShell per processo. */
const PROCESSES_TIMEOUT_MS = 60_000;
/** Lettura dei limiti d'uso: un turno minimo dell'agente. */
const LIMITS_TIMEOUT_MS = 90_000;

/** Aggiornamenti dell'app desktop, per la chat essenziale. */
export interface AppUpdates {
  check(): Promise<UpdateInfo>;
  install(): Promise<void>;
  /** Chiude finestre e servizio e riapre l'app. */
  restart(): void;
}

/** Attesa tra la fine del turno e il riavvio: le pagine ricevono l'ultima risposta. */
const RESTART_DELAY_MS = 1500;
/** Margine dopo l'azzeramento del limite d'uso prima di mandare il messaggio in coda. */
const LIMIT_MARGIN_MS = 30_000;

export type AnswerOutcome = 'ok' | 'not-found' | 'already-answered' | 'wrong-kind' | 'external';
/** `sent`: il task era già in attesa e il messaggio è partito subito. */
export type EnqueueOutcome = 'queued' | 'sent' | 'not-found' | 'closed' | 'external';

/**
 * Collega il runner (nello stesso processo) con le run salvate e con le pagine admin aperte.
 */
export class RunnerHub {
  private runner: {
    socket: RunnerSocket;
    runnerId: string;
    version: string;
    activeRuns: string[];
    agents?: AgentInfo[];
  } | null = null;
  /** Ultime verifiche dell'ambiente ricevute dal runner collegato. */
  private checks: { list: Check[]; at: string } | null = null;
  private readonly admins = new Set<WebSocket>();
  private readonly listeners = new Set<(msg: AdminMessage) => void>();
  private pumping: Promise<void> = Promise.resolve();
  /** Aggiornamenti dell'app (solo nell'app desktop). */
  private app: AppUpdates | undefined;
  /** Chat che ha installato un aggiornamento: alla fine del suo turno l'app si riavvia. */
  private restartAfter: string | null = null;
  /** Richieste al runner (dialogo della cartella, assistenza) in attesa della risposta. */
  private readonly requests = new Map<
    string,
    { resolve: (value: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
  >();
  /** Task fermi per il limite d'uso: all'azzeramento tornano operativi e parte la coda. */
  private readonly limitTimers = new Map<string, NodeJS.Timeout>();

  constructor(
    private readonly runs: RunStore,
    private readonly workflows: WorkflowStore,
    private readonly settings: UserSettingsStore,
    private readonly projects: ProjectStore,
    private readonly log: FastifyBaseLogger,
    private readonly models: ClaudeModelStore,
    private readonly limits: UsageLimitsStore,
  ) {}

  get connected(): boolean {
    return this.runner !== null;
  }

  /** App desktop: la chat essenziale può controllare e installare gli aggiornamenti. */
  useApp(app: AppUpdates): void {
    this.app = app;
  }

  /** Pagine admin collegate (finestre dell'app aperte). */
  get adminCount(): number {
    return this.admins.size;
  }

  /** Runner collegato e sue verifiche, per il primo avvio. */
  get runnerInfo() {
    return {
      connected: this.runner !== null,
      ...(this.runner && { runnerId: this.runner.runnerId, version: this.runner.version }),
      checks: this.checks?.list ?? null,
      ...(this.checks && { checkedAt: this.checks.at }),
      ...(this.runner?.agents && { agents: this.runner.agents }),
    };
  }

  /** Manda al runner l'agente scelto nelle impostazioni (dopo il collegamento e a ogni modifica). */
  async sendAgentsConfig(): Promise<void> {
    const agents = (await this.settings.get()).agents ?? {};
    this.sendRunner({ type: 'agents.config', agents });
  }

  /** Chiede al runner di rifare le verifiche; false se non è collegato. */
  requestChecks(): boolean {
    return this.sendRunner({ type: 'checks.request' });
  }

  /**
   * Apre sul PC del runner il dialogo di scelta di una cartella e ne attende la risposta:
   * il percorso, o null se l'utente annulla. Fallisce se il runner manca o si scollega.
   */
  pickFolder(opts: { start?: string; title?: string }, timeoutMs = PICK_TIMEOUT_MS) {
    return this.request(timeoutMs, (requestId) => ({
      type: 'folder.pick',
      requestId,
      ...(opts.start && { start: opts.start }),
      ...(opts.title && { title: opts.title }),
    }));
  }

  /**
   * Apre sul PC del runner il dialogo dei file (più d'uno) e ne attende la risposta: i
   * percorsi scelti, vuoto se l'utente annulla.
   */
  pickFiles(opts: { start?: string; title?: string }, timeoutMs = PICK_TIMEOUT_MS) {
    return this.request<string[]>(timeoutMs, (requestId) => ({
      type: 'folder.pick',
      requestId,
      files: true,
      ...(opts.start && { start: opts.start }),
      ...(opts.title && { title: opts.title }),
    }));
  }

  /** Terminali e IDE installati sul PC del runner. */
  openTargets(timeoutMs = OPEN_TIMEOUT_MS) {
    return this.request<OpenTarget[]>(timeoutMs, (requestId) => ({
      type: 'targets.request',
      requestId,
    }));
  }

  /** Apre sul PC del runner la cartella con il programma scelto. */
  async openTarget(cwd: string, target: string, timeoutMs = OPEN_TIMEOUT_MS): Promise<void> {
    await this.request(timeoutMs, (requestId) => ({
      type: 'target.open',
      requestId,
      target,
      cwd,
    }));
  }

  /** Programmi con cui riaprire fuori da Jeko le sessioni dell'agente. */
  sessionTargets(agentId: string, timeoutMs = OPEN_TIMEOUT_MS) {
    return this.request<OpenTarget[]>(timeoutMs, (requestId) => ({
      type: 'session.request',
      requestId,
      agentId,
      op: { kind: 'targets' },
    }));
  }

  /** Riapre la sessione dell'agente fuori da Jeko, nella cartella, col programma scelto. */
  async openSession(
    agentId: string,
    target: string,
    sessionId: string,
    cwd: string,
    timeoutMs = OPEN_TIMEOUT_MS,
  ): Promise<void> {
    await this.request(timeoutMs, (requestId) => ({
      type: 'session.request',
      requestId,
      agentId,
      op: { kind: 'open', target, sessionId, cwd },
    }));
  }

  /** La sessione è aperta in un altro programma? Esiste ancora? */
  checkSession(agentId: string, sessionId: string, timeoutMs = PROCESSES_TIMEOUT_MS) {
    return this.request<SessionState>(timeoutMs, (requestId) => ({
      type: 'session.request',
      requestId,
      agentId,
      op: { kind: 'check', sessionId },
    }));
  }

  /** Sessione del task aperta fuori da Jeko (pausa) o ripresa (null), avvisando le pagine. */
  async setExternal(runId: string, external: ExternalSession | null): Promise<void> {
    if (await this.runs.setExternal(runId, external))
      this.broadcast({ type: 'run.external', runId, external });
  }

  /** Cosa claude carica all'avvio nella cartella: strumenti, server MCP, plugin e skill. */
  contextInventory(cwd: string, timeoutMs = CONTEXT_TIMEOUT_MS) {
    return this.request<ContextInventory>(timeoutMs, (requestId) => ({
      type: 'context.request',
      requestId,
      cwd,
    }));
  }

  /** Processi lasciati attivi da un task: elenco, o chiusura di quelli vivi (`stop`) e poi l'elenco. */
  taskProcesses(runId: string, stop: boolean, timeoutMs = PROCESSES_TIMEOUT_MS) {
    return this.request<TaskProcess[]>(timeoutMs, (requestId) => ({
      type: 'processes.request',
      requestId,
      runId,
      stop,
    }));
  }

  /** Chiede a claude, tramite il runner, una risposta testuale a un prompt. */
  assist(prompt: string, timeoutMs = ASSIST_TIMEOUT_MS) {
    return this.request(timeoutMs, (requestId) => ({ type: 'assist.request', requestId, prompt }));
  }

  /**
   * Limiti d'uso letti ora dal runner (un turno minimo dell'agente), salvati e mandati alle
   * pagine; null se l'agente non li ha riportati.
   */
  async refreshLimits(timeoutMs = LIMITS_TIMEOUT_MS): Promise<UsageLimits | null> {
    const limits = await this.request<UsageLimits | null>(timeoutMs, (requestId) => ({
      type: 'limits.request',
      requestId,
    }));
    if (limits) {
      this.limits.set(limits);
      this.broadcast({ type: 'limits', limits });
    }
    return limits;
  }

  /** Prompt del progetto nella cartella: elenco, o salvataggio/eliminazione e poi l'elenco. */
  projectPrompts(
    cwd: string,
    op: Extract<ServerToRunner, { type: 'prompts.request' }>['op'],
    timeoutMs = OPEN_TIMEOUT_MS,
  ) {
    return this.request<ProjectPrompt[]>(timeoutMs, (requestId) => ({
      type: 'prompts.request',
      requestId,
      cwd,
      op,
    }));
  }

  /** Manda una richiesta al runner e ne attende la risposta (errori: offline, timeout…). */
  private request<T = string | null>(
    timeoutMs: number,
    build: (requestId: string) => ServerToRunner,
  ) {
    return new Promise<T>((resolve, reject) => {
      const requestId = randomUUID();
      const timer = setTimeout(() => this.settle(requestId, new Error('timeout')), timeoutMs);
      this.requests.set(requestId, { resolve: resolve as (v: unknown) => void, reject, timer });
      if (!this.sendRunner(build(requestId))) this.settle(requestId, new Error('offline'));
    });
  }

  private settle(requestId: string, result: unknown): void {
    const pending = this.requests.get(requestId);
    if (!pending) return;
    this.requests.delete(requestId);
    clearTimeout(pending.timer);
    if (result instanceof Error) pending.reject(result);
    else pending.resolve(result);
  }

  // ---------- connessioni ----------

  attachRunner(socket: RunnerSocket): void {
    // I messaggi di un socket si elaborano in ordine: gli eventi di una run dipendono dai precedenti.
    let queue = Promise.resolve();
    socket.on('message', (raw) => {
      queue = queue
        .then(() => this.onRunnerMessage(socket, raw))
        .catch((e: unknown) => {
          this.log.error({ err: e }, 'errore nel messaggio del runner');
        });
    });
    socket.on('close', () => {
      if (this.runner?.socket !== socket) return;
      this.runner = null;
      this.checks = null;
      for (const id of [...this.requests.keys()]) this.settle(id, new Error('offline'));
      this.broadcast({ type: 'runner', connected: false });
    });
  }

  attachAdmin(socket: WebSocket): void {
    this.admins.add(socket);
    socket.on('close', () => this.admins.delete(socket));
    this.sendTo(socket, {
      type: 'runner',
      connected: this.connected,
      ...(this.runner && { runnerId: this.runner.runnerId }),
    });
    this.sendTo(socket, { type: 'claude.models', models: this.models.get() });
    this.sendTo(socket, { type: 'limits', limits: this.limits.get() });
  }

  // ---------- azioni dall'API ----------

  /** Avvia una run appena creata se c'è un runner e la sua cartella è libera; altrimenti resta in coda. */
  async start(): Promise<void> {
    await this.pump(false);
  }

  async answer(runId: string, promptId: string, answer: Answer): Promise<AnswerOutcome> {
    const current = await this.runs.getPrompt(promptId);
    if (!current || current.runId !== runId) return 'not-found';
    if (current.prompt.kind !== answer.kind) return 'wrong-kind';
    // Sessione aperta fuori da Jeko: un nuovo turno la userebbe insieme all'altro programma.
    const external = (await this.runs.session(runId))?.external;
    // Chiudere si può: nessun messaggio (null, o vuoto se la validazione l'ha reso stringa).
    if (external && !(answer.kind === 'ask' && !answer.value?.trim())) return 'external';
    const record = await this.runs.answerPrompt(promptId, answer);
    if (!record) return 'already-answered';

    this.broadcast({ type: 'run.prompt', runId, prompt: record });
    if ((await this.runs.pendingCount(runId)) === 0) await this.setStatus(runId, 'running');
    else await this.sendPath(runId);
    // Se il runner non c'è, riceverà la risposta quando rimanda la richiesta.
    this.sendRunner({ type: 'run.answer', runId, promptId, answer: agentAnswer(answer) });
    return 'ok';
  }

  /**
   * Mette un messaggio in coda in un task diretto ancora aperto: parte da solo quando il task
   * torna in attesa del messaggio seguente (subito, se lo è già). Gli allegati sono già del task.
   */
  async enqueue(runId: string, text: string, attachments: Attachment[]): Promise<EnqueueOutcome> {
    const run = await this.runs.get(runId);
    if (!run) return 'not-found';
    if (run.workflow !== DIRECT_WORKFLOW || FINAL_STATUSES.includes(run.status) || run.next)
      return 'closed';
    if (run.external) return 'external';
    const queued = await this.runs.enqueue(runId, text, attachments);
    this.broadcast({ type: 'run.queued', runId, queued });
    return (await this.flushQueued(runId)) ? 'sent' : 'queued';
  }

  /** Toglie il messaggio in coda (l'utente ci ha ripensato); false se non c'era. */
  async unqueue(runId: string): Promise<boolean> {
    if (!(await this.runs.takeQueued(runId))) return false;
    this.broadcast({ type: 'run.queued', runId, queued: null });
    return true;
  }

  /** Se il task è in attesa del messaggio seguente e ne ha uno in coda, lo manda. */
  private async flushQueued(runId: string): Promise<boolean> {
    const promptId = this.runs.pendingFollowUp(runId);
    const run = await this.runs.get(runId);
    if (!promptId || !run?.queued || run.external || run.next) return false;
    // Fermo per il limite d'uso: il messaggio parte all'azzeramento.
    if (run.limited && Date.parse(run.limited) > Date.now()) return false;
    const queued = await this.runs.takeQueued(runId);
    if (!queued) return false;
    this.broadcast({ type: 'run.queued', runId, queued: null });
    const answer: Answer = {
      kind: 'ask',
      value: queued.text,
      ...(queued.attachments?.length && { attachments: queued.attachments }),
    };
    return (await this.answer(runId, promptId, answer)) === 'ok';
  }

  /**
   * Task diretto fermo per il limite d'uso fino a `until`, o di nuovo operativo (null): avvisa
   * le pagine e all'azzeramento manda il messaggio in coda.
   */
  private async setLimited(runId: string, until: string | null): Promise<void> {
    clearTimeout(this.limitTimers.get(runId));
    this.limitTimers.delete(runId);
    if (await this.runs.setLimited(runId, until))
      this.broadcast({ type: 'run.limited', runId, limited: until });
    if (until) this.armLimit(runId, until);
  }

  private armLimit(runId: string, until: string): void {
    clearTimeout(this.limitTimers.get(runId));
    const wait = Math.max(0, Date.parse(until) - Date.now()) + LIMIT_MARGIN_MS;
    const timer = setTimeout(() => void this.releaseLimit(runId), wait);
    timer.unref();
    this.limitTimers.set(runId, timer);
  }

  private async releaseLimit(runId: string): Promise<void> {
    await this.setLimited(runId, null);
    await this.flushQueued(runId);
  }

  async cancel(runId: string): Promise<boolean> {
    const run = await this.runs.get(runId);
    if (!run || FINAL_STATUSES.includes(run.status)) return false;
    if (run.status === 'queued' || !this.runner) {
      await this.runs.supersedePending(runId);
      await this.setStatus(runId, 'cancelled');
    } else {
      this.sendRunner({ type: 'run.cancel', runId });
    }
    return true;
  }

  /** Task diretto al lavoro: ferma il turno di claude, il task torna ad aspettare un messaggio. */
  async interrupt(runId: string): Promise<boolean> {
    const run = await this.runs.get(runId);
    if (!run || run.status !== 'running' || run.workflow !== DIRECT_WORKFLOW || !this.runner)
      return false;
    this.sendRunner({ type: 'run.interrupt', runId });
    return true;
  }

  // ---------- messaggi dal runner ----------

  private async onRunnerMessage(socket: RunnerSocket, raw: unknown): Promise<void> {
    let msg: unknown;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      socket.close(1003, 'JSON non valido');
      return;
    }
    if (!isRunnerMessage(msg)) {
      this.log.warn({ errors: isRunnerMessage.errors }, 'messaggio del runner non valido');
      socket.close(1008, 'Messaggio non valido');
      return;
    }
    if (msg.type !== 'hello' && this.runner?.socket !== socket) {
      socket.close(1008, 'Manca hello');
      return;
    }
    switch (msg.type) {
      case 'hello':
        return this.onHello(socket, msg);
      case 'ready':
        return this.onReady();
      case 'run.event':
        return this.onEvent(msg.seq, msg.event);
      case 'run.prompt':
        return this.onPrompt(msg);
      case 'chat.open':
        return this.onChatOpen(msg);
      case 'chat.renew':
        return this.onChatRenew(msg);
      case 'app.update':
        return this.onAppUpdate(msg);
      case 'checks':
        this.checks = { list: msg.checks, at: new Date().toISOString() };
        this.broadcast({ type: 'checks', checks: msg.checks });
        return;
      case 'limits':
        this.limits.set(msg.limits);
        this.broadcast({ type: 'limits', limits: msg.limits });
        return;
      case 'folder.picked':
        return this.settle(
          msg.requestId,
          msg.error ? new Error(msg.error) : (msg.paths ?? msg.path),
        );
      case 'limits.result':
        return this.settle(msg.requestId, msg.error ? new Error(msg.error) : msg.limits);
      case 'assist.result':
        return this.settle(msg.requestId, msg.error ? new Error(msg.error) : msg.text);
      case 'targets.result':
        return this.settle(msg.requestId, msg.error ? new Error(msg.error) : msg.targets);
      case 'target.opened':
        return this.settle(msg.requestId, msg.error ? new Error(msg.error) : null);
      case 'prompts.result':
        return this.settle(msg.requestId, msg.error ? new Error(msg.error) : msg.prompts);
      case 'session.result':
        return this.settle(
          msg.requestId,
          msg.error ? new Error(msg.error) : (msg.targets ?? msg.state ?? null),
        );
      case 'processes.result':
        return this.settle(msg.requestId, msg.error ? new Error(msg.error) : msg.processes);
      case 'context.result':
        return this.settle(
          msg.requestId,
          msg.error || !msg.inventory ? new Error(msg.error ?? 'nessun elenco') : msg.inventory,
        );
    }
  }

  private async onHello(socket: RunnerSocket, msg: Extract<RunnerToServer, { type: 'hello' }>) {
    if (this.runner && this.runner.socket !== socket) this.runner.socket.close(4000, 'Sostituito');
    this.runner = {
      socket,
      runnerId: msg.runnerId,
      version: msg.version,
      activeRuns: msg.activeRuns,
      ...(msg.agents && { agents: msg.agents }),
    };
    this.checks = msg.checks ? { list: msg.checks, at: new Date().toISOString() } : null;
    this.log.info({ runnerId: msg.runnerId, version: msg.version }, 'runner collegato');
    this.broadcast({ type: 'runner', connected: true, runnerId: msg.runnerId });
    await this.sendAgentsConfig();
  }

  /** Il runner ha reinviato il suo giornale: ora lo stato salvato è aggiornato. */
  private async onReady() {
    // Dopo un riavvio: i task fermi per il limite ripartono all'azzeramento.
    for (const { id, until } of this.runs.limitedRuns()) this.armLimit(id, until);
    await this.pump(true);
  }

  private async onEvent(seq: number, event: RunEvent) {
    const run = await this.runs.get(event.runId);
    const record = run && (await this.runs.addEvent(run.id, seq, event));
    // Si conferma comunque (anche un doppione o una run sconosciuta): il runner può dimenticarlo.
    this.sendRunner({ type: 'run.ack', runId: event.runId, seq });
    if (!run || !record) return;
    this.broadcast({ type: 'run.event', runId: run.id, record });

    if (event.type === 'step.finished' && event.defaultModel) {
      if (this.models.record(run.cwd, event.defaultModel))
        this.broadcast({ type: 'claude.models', models: this.models.get() });
    }
    if (event.type === 'state') {
      await this.runs.saveState(run.id, event.state);
      await this.sendPath(run.id);
    }
    // Task diretto: turno fallito per il limite d'uso (fermo fino all'azzeramento) o riuscito.
    if (event.type === 'step.finished' && run.workflow === DIRECT_WORKFLOW) {
      const failure = event.ok
        ? null
        : classifyFailure(event.output, this.limits.get(), new Date());
      if (failure?.reason === 'limit') await this.setLimited(run.id, failure.until);
      else if (event.ok && run.limited) await this.setLimited(run.id, null);
    }
    if (event.type === 'run.finished') {
      clearTimeout(this.limitTimers.get(run.id));
      this.limitTimers.delete(run.id);
    }
    // Una run già conclusa non cambia esito (es. annullata quando era appena finita).
    if (event.type === 'run.finished' && !FINAL_STATUSES.includes(run.status)) {
      await this.runs.supersedePending(run.id);
      await this.setStatus(run.id, event.status, event.error ?? null);
      if (this.restartAfter === run.id) return this.restartApp();
      if (event.status === 'done') await this.addCreatedProject(run.id, run.workflow, run.version);
      // La cartella si è liberata: può partire la prossima in coda.
      await this.pump(false);
    }
  }

  private async onPrompt(msg: Extract<RunnerToServer, { type: 'run.prompt' }>) {
    const run = await this.runs.get(msg.runId);
    if (!run || FINAL_STATUSES.includes(run.status)) return;
    const { record, created } = await this.runs.addPrompt(run.id, msg.promptId, msg.prompt);
    if (!created && record.status === 'answered' && record.answer) {
      // Il runner si era scollegato prima di ricevere la risposta.
      this.sendRunner({
        type: 'run.answer',
        runId: run.id,
        promptId: record.id,
        answer: agentAnswer(record.answer),
      });
      return;
    }
    if (created) this.broadcast({ type: 'run.prompt', runId: run.id, prompt: record });
    await this.setStatus(run.id, 'waiting');
    // Chat che ha installato un aggiornamento: finito il turno, l'app si riavvia.
    if (this.restartAfter === run.id) return this.restartApp();
    // Chat che ha passato il lavoro a un progetto: finito il turno, si chiude da sola.
    if (run.next && msg.prompt.kind === 'ask' && msg.prompt.stepId === DIRECT_FOLLOW_UP)
      return void (await this.answer(run.id, record.id, { kind: 'ask', value: null }));
    // Finito il turno, parte il messaggio messo in coda nel frattempo.
    await this.flushQueued(run.id);
  }

  /**
   * Chat essenziale: claude ha capito il progetto. Lo si registra se è nuovo e si apre un task
   * diretto nella sua cartella, che continua la chat; questa si chiude a fine turno.
   */
  private async onChatOpen(msg: Extract<RunnerToServer, { type: 'chat.open' }>) {
    const reply = (r: { runId?: string; project?: string; queued?: boolean; error?: string }) =>
      void this.sendRunner({ type: 'chat.opened', requestId: msg.requestId, ...r });
    const run = await this.runs.get(msg.runId);
    if (!run?.chat || FINAL_STATUSES.includes(run.status))
      return reply({ error: 'Non è un task aperto della chat' });
    if (run.next) return reply({ error: 'Il lavoro è già passato a un altro task' });
    const path = msg.path.trim();
    let dir = false;
    try {
      dir = isAbsolute(path) && statSync(path).isDirectory();
    } catch {
      dir = false;
    }
    if (!dir) return reply({ error: `Cartella non trovata: ${path} (serve un percorso assoluto)` });
    // Workflow chiesto dall'utente: uno di sviluppo, per nome (maiuscole a parte).
    const wanted = msg.workflow?.trim().toLowerCase();
    let chosen: { name: string; version: number; workflow: Workflow } | null = null;
    if (wanted && wanted !== DIRECT_WORKFLOW) {
      const name = (await this.workflows.list()).find(
        (w) => w.kind === 'develop' && w.name.toLowerCase() === wanted,
      )?.name;
      const def = name ? await this.workflows.definition(name) : null;
      if (!name || !def) return reply({ error: `Workflow non trovato: ${msg.workflow}` });
      chosen = { name, ...def };
    }
    let project = await this.projects.byPath(path);
    if (!project) {
      const name = msg.name?.trim() || basename(path) || path;
      project = await this.projects.add({ name, path });
      if (!project) return reply({ error: 'Progetto non registrato' });
      this.broadcast({ type: 'project.added', project });
    }
    const definition = chosen?.workflow ?? directWorkflow();
    const next = await this.runs.create({
      workflow: chosen?.name ?? definition.name,
      version: chosen?.version ?? definition.version,
      definition,
      request: msg.request,
      mode: run.mode,
      cwd: project.path,
      // Modello e ragionamento scelti nella chat, campo per campo, su quelli del progetto.
      agent: { ...project.agent, ...run.agent },
      // Solo il task diretto resta una chat (può passare ad altri progetti); un workflow no.
      ...(!chosen && { chat: true }),
      parent: run.id,
    });
    await this.runs.setNext(run.id, next.id);
    // Le pagine scoprono il task nuovo (e il legame) rileggendo l'elenco.
    this.broadcast({ type: 'run.status', runId: next.id, status: 'queued', error: null });
    await this.pump(false);
    const queued = (await this.runs.get(next.id))?.status === 'queued';
    reply({ runId: next.id, project: project.name, queued });
  }

  /**
   * Chat essenziale: nuova sessione chiesta dall'utente. Si apre un task diretto nello stesso
   * progetto, che aspetta il primo messaggio o parte dal messaggio di continuazione; questo si
   * chiude a fine turno e la chat riparte da quello.
   */
  private async onChatRenew(msg: Extract<RunnerToServer, { type: 'chat.renew' }>) {
    const reply = (r: { runId?: string; project?: string; queued?: boolean; error?: string }) =>
      void this.sendRunner({ type: 'chat.opened', requestId: msg.requestId, ...r });
    const run = await this.runs.get(msg.runId);
    if (!run?.chat || FINAL_STATUSES.includes(run.status))
      return reply({ error: 'Non è un task aperto della chat' });
    if (run.next) return reply({ error: 'Il lavoro è già passato a un altro task' });
    // Solo i task nati da un passaggio lavorano in un progetto; la chat iniziale no.
    const project = run.parent && run.cwd ? await this.projects.byPath(run.cwd) : null;
    if (!project) return reply({ error: 'Nessun progetto in lavorazione: scegline prima uno' });
    const definition = directWorkflow();
    const next = await this.runs.create({
      workflow: definition.name,
      version: definition.version,
      definition,
      request: msg.message?.trim() ?? '',
      blank: true,
      mode: run.mode,
      cwd: project.path,
      agent: { ...project.agent, ...run.agent },
      chat: true,
      parent: run.id,
    });
    await this.runs.setNext(run.id, next.id);
    this.broadcast({ type: 'run.status', runId: next.id, status: 'queued', error: null });
    await this.pump(false);
    const queued = (await this.runs.get(next.id))?.status === 'queued';
    reply({ runId: next.id, project: project.name, queued });
  }

  /**
   * Chat essenziale: controlla gli aggiornamenti e, con `install`, installa la nuova versione.
   * Il riavvio aspetta la fine del turno, così claude può ancora rispondere all'utente.
   */
  private async onAppUpdate(msg: Extract<RunnerToServer, { type: 'app.update' }>) {
    type Reply = Omit<Extract<ServerToRunner, { type: 'app.updated' }>, 'type' | 'requestId'>;
    const reply = (r: Reply) =>
      void this.sendRunner({ type: 'app.updated', requestId: msg.requestId, ...r });
    const run = await this.runs.get(msg.runId);
    if (!run?.chat || FINAL_STATUSES.includes(run.status))
      return reply({ error: 'Non è un task aperto della chat' });
    const app = this.app;
    if (!app)
      return reply({ error: 'Gli aggiornamenti si fanno solo dall’app installata di Jeko' });
    if (this.restartAfter) return reply({ error: 'Aggiornamento già installato: Jeko si riavvia' });
    const info = await app.check();
    if (info.error) return reply({ error: `Controllo non riuscito: ${info.error}` });
    const result = {
      current: info.current,
      latest: info.latest,
      available: info.available,
      ...(info.notes && { notes: info.notes.slice(0, 4000) }),
    };
    if (!msg.install || !info.available) return reply({ ...result, installed: false });
    if (info.blocked)
      return reply({
        error:
          info.blocked === 'source'
            ? 'Jeko gira dai sorgenti: non si aggiorna da qui'
            : 'La cartella dell’app non è scrivibile',
      });
    // Il riavvio chiude il servizio: gli altri task al lavoro si perderebbero a metà turno.
    const mine = run.status === 'running' || run.status === 'queued' ? 1 : 0;
    if (this.runs.activeCount - mine > 0)
      return reply({ error: 'Ci sono altri task al lavoro: aggiorna quando hanno finito' });
    try {
      await app.install();
    } catch (e) {
      return reply({ error: e instanceof Error ? e.message : String(e) });
    }
    this.log.info(`aggiornamento ${info.latest} installato dalla chat: riavvio a fine turno`);
    this.restartAfter = run.id;
    reply({ ...result, installed: true });
  }

  /** Riavvia l'app dopo l'aggiornamento installato dalla chat. */
  private restartApp(): void {
    this.restartAfter = null;
    const app = this.app;
    if (!app) return;
    this.log.info('riavvio dopo l’aggiornamento');
    setTimeout(() => app.restart(), RESTART_DELAY_MS);
  }

  // ---------- supporto ----------

  /**
   * Un workflow di creazione concluso aggiunge il progetto all'elenco. Per convenzione
   * il workflow ha l'input `name` e la variabile `dir` (la cartella creata).
   */
  private async addCreatedProject(runId: string, workflow: string, version: number) {
    const def =
      (await this.runs.definition(runId)) ??
      (await this.workflows.definition(workflow, version))?.workflow;
    if (def?.kind !== 'create') return;
    const { name, dir } = await this.runs.values(runId);
    if (typeof name !== 'string' || typeof dir !== 'string' || !name.trim() || !dir.trim()) return;
    // `dir` unisce la cartella dei progetti (es. `C:\dev`) e lo slug con `/`: un solo separatore.
    const path = dir.includes('\\') ? dir.replace(/\//g, '\\') : dir;
    const project = await this.projects.add({ name, path });
    if (project) this.broadcast({ type: 'project.added', project });
  }

  /**
   * Avvia le run in coda, una sola attiva per cartella: due run nella stessa cartella
   * toccherebbero gli stessi file. Con `resume` riavvia anche quelle già partite che il
   * runner non ha più (dopo un suo riavvio). Le chiamate si mettono in fila.
   */
  private pump(resume: boolean): Promise<void> {
    const next = this.pumping.then(() => this.launchNext(resume));
    this.pumping = next.catch((e: unknown) => this.log.error({ err: e }, 'errore nella coda'));
    return next;
  }

  private async launchNext(resume: boolean): Promise<void> {
    if (!this.runner) return;
    const alive = this.runner.activeRuns;
    const busy = new Set<string>();
    for (const run of await this.runs.launchable()) {
      const key = folderKey(run.cwd);
      if (run.status !== 'queued') {
        // Già partita: tiene occupata la cartella, che sia viva nel runner o da riprendere.
        if (key) busy.add(key);
        if (!resume || alive.includes(run.id)) continue;
        await this.runs.supersedePending(run.id);
        if ((await this.launch(run)) === 'offline') return;
        continue;
      }
      if (key && busy.has(key)) continue;
      const outcome = await this.launch(run);
      if (outcome === 'offline') return;
      if (outcome === 'sent' && key) busy.add(key);
    }
  }

  private async launch(run: RunLaunch): Promise<'sent' | 'failed' | 'offline'> {
    const def = run.definition
      ? { workflow: run.definition }
      : await this.workflows.definition(run.workflow, run.version);
    if (!def) {
      await this.setStatus(run.id, 'failed', `Workflow ${run.workflow}@${run.version} non trovato`);
      return 'failed';
    }
    const settings = await this.settings.get();
    const exclude = (await this.projects.byPath(run.cwd))?.exclude;
    // L'agente si fissa al primo avvio: le riprese non cambiano agente con le Opzioni.
    const agentId = run.agentId ?? settings.agents?.default ?? this.runner?.agents?.[0]?.id;
    if (agentId && !run.agentId) await this.runs.fixAgent(run.id, agentId);
    const sent = this.sendRunner({
      type: 'run.start',
      runId: run.id,
      workflow: def.workflow,
      // L'agente riceve i percorsi degli allegati in fondo alla richiesta.
      request: withAttachments(run.request, run.attachments),
      mode: run.mode,
      ...(run.inputs && { inputs: run.inputs }),
      ...(run.cwd && { cwd: run.cwd }),
      ...(run.state && { state: run.state }),
      settings,
      ...(exclude && !noExclusions(exclude) && { exclude }),
      ...(run.agent && { agent: run.agent }),
      ...(agentId && { agentId }),
      ...(run.forkSession && { forkSession: run.forkSession }),
      ...(run.dirs.length && { dirs: run.dirs }),
      ...(run.chat && { chat: true }),
    });
    if (!sent) return 'offline';
    await this.setStatus(run.id, 'running');
    return 'sent';
  }

  private async setStatus(runId: string, status: RunRowStatus, error: string | null = null) {
    await this.runs.setStatus(runId, status, error);
    this.broadcast({ type: 'run.status', runId, status, error });
    // Task chiuso: la sessione non è più di Jeko, la pausa non ha più senso.
    if (FINAL_STATUSES.includes(status)) {
      await this.setExternal(runId, null);
      // Il messaggio in coda non ha più dove andare.
      await this.unqueue(runId);
    }
    await this.sendPath(runId);
  }

  private async sendPath(runId: string): Promise<void> {
    const run = await this.runs.get(runId);
    if (run)
      this.broadcast({
        type: 'run.path',
        runId,
        path: run.path,
        ...(run.turns && { turns: run.turns }),
        ...(run.breaks && { breaks: run.breaks }),
      });
  }

  private sendRunner(msg: ServerToRunner): boolean {
    const socket = this.runner?.socket;
    if (!socket || socket.readyState !== socket.OPEN) return false;
    socket.send(JSON.stringify(msg));
    return true;
  }

  private sendTo(socket: WebSocket, msg: AdminMessage): void {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(msg));
  }

  /** Avvisa le pagine aperte che dei task conclusi sono stati eliminati. */
  runsRemoved(ids: string[]): void {
    if (ids.length) this.broadcast({ type: 'runs.removed', ids });
  }

  /** Chi riceve anche i messaggi per le pagine admin (es. l'accesso remoto). */
  onBroadcast(fn: (msg: AdminMessage) => void): void {
    this.listeners.add(fn);
  }

  /** Code dei progetti cambiate: le pagine le aggiornano (e rileggono le note). */
  sequencesChanged(sequences: Sequence[]): void {
    this.broadcast({ type: 'sequences', sequences });
  }

  /** Accesso remoto cambiato (dispositivi, collegamento): le pagine admin lo rileggono. */
  remoteChanged(): void {
    this.broadcast({ type: 'remote' });
  }

  private broadcast(msg: AdminMessage): void {
    for (const s of this.admins) this.sendTo(s, msg);
    for (const fn of this.listeners) fn(msg);
  }
}
