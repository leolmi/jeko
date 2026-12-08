import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  DIRECT_FOLLOW_UP,
  DIRECT_WORKFLOW,
  FINAL_STATUSES,
  runPath,
  sessionBreaks,
  turnTexts,
  type AgentChoice,
  type Answer,
  type Attachment,
  type ExternalSession,
  type Prompt,
  type PromptRecord,
  type QueuedMessage,
  type RunDetail,
  type RunEvent,
  type RunEventRecord,
  type RunMode,
  type RunRowStatus,
  type RunState,
  type RunSummary,
  type Workflow,
} from '@jeko/shared';
import { appendLine, now, readJson, readLines, writeJson } from '../data/files.js';

export interface NewRun {
  workflow: string;
  version: number;
  request: string;
  mode: RunMode;
  inputs?: Record<string, string> | undefined;
  cwd?: string | undefined;
  /** Definizione con cui la run parte e riparte, anche se il workflow viene eliminato. */
  definition?: Workflow | undefined;
  /** Ragionamento e modello scelti dall'utente. */
  agent?: AgentChoice | undefined;
  /** Task da cui continua e sessione di claude da copiare al primo turno. */
  from?: string | undefined;
  forkSession?: string | undefined;
  /** Agente già fissato (task che ne continua un altro: la sessione è di quell'agente). */
  agentId?: string | undefined;
  /** Nuova sessione: nasce senza richiesta. */
  blank?: boolean | undefined;
  /** Chat essenziale, e il task della chat che le ha passato il lavoro. */
  chat?: boolean | undefined;
  parent?: string | undefined;
}

const ATTACHMENTS = 'attachments';

/** Allegati del task: della richiesta, dei messaggi inviati dopo e di quello in coda. */
const allAttachments = (r: RunFile): Attachment[] => [
  ...(r.attachments ?? []),
  ...r.prompts.flatMap((p) => (p.answer?.kind === 'ask' ? (p.answer.attachments ?? []) : [])),
  ...(r.queued?.attachments ?? []),
];

const isDir = (path: string) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** Dati per (ri)avviare una run sul runner. */
export interface RunLaunch {
  id: string;
  workflow: string;
  version: number;
  request: string;
  mode: RunMode;
  status: RunRowStatus;
  inputs: Record<string, string> | null;
  cwd: string | null;
  state: RunState | null;
  definition: Workflow | null;
  agent: AgentChoice | null;
  forkSession: string | null;
  agentId: string | null;
  /** Allegati della richiesta. */
  attachments: Attachment[];
  /** Cartelle degli allegati che l'agente può leggere: le copie del task e i collegamenti. */
  dirs: string[];
  /** Chat essenziale: l'agente può passare il lavoro a un progetto. */
  chat: boolean;
}

/** Contenuto di `runs/<id>/run.json`: la run con le sue richieste all'utente. */
export interface RunFile extends Omit<RunSummary, 'usage' | 'path' | 'turns' | 'breaks' | 'agent'> {
  inputs: Record<string, string> | null;
  state: RunState | null;
  definition: Workflow | null;
  /** Assente nelle run nate prima della scelta. */
  agent?: AgentChoice | null;
  /** Sessione di claude da copiare al primo turno (task che ne continua un altro). */
  forkSession?: string;
  /** Agente della run, fissato al primo avvio (assente prima di allora). */
  agentId?: string;
  prompts: (PromptRecord & { answeredAt?: string })[];
}

/** Riga di `runs/<id>/events.jsonl`. */
export interface EventLine extends RunEventRecord {
  /** Numero dell'evento nel giornale del runner: un reinvio non crea doppioni. */
  runnerSeq: number;
}

const RUN = 'run.json';
const EVENTS = 'events.jsonl';

/** Primo messaggio di un task nato senza richiesta; vuoto finché non arriva. */
const firstMessage = (prompts: RunFile['prompts']): string => {
  for (const { prompt, answer } of prompts)
    if (prompt.stepId === DIRECT_FOLLOW_UP && answer?.kind === 'ask' && answer.value?.trim())
      return answer.value.trim();
  return '';
};

const summary = ({
  inputs: _i,
  agent,
  forkSession: _f,
  agentId: _a,
  state,
  definition,
  prompts,
  ...run
}: RunFile): RunSummary => ({
  ...run,
  ...(run.blank && { request: run.request || firstMessage(prompts) }),
  ...(agent && Object.keys(agent).length && { agent }),
  usage: state?.usage ?? null,
  path: runPath({ ...run, definition, state, prompts }),
  ...(run.workflow === DIRECT_WORKFLOW && {
    turns: turnTexts({ ...run, prompts }),
    breaks: sessionBreaks({ ...run, prompts }),
  }),
});

const publicPrompt = ({ answeredAt: _, ...p }: RunFile['prompts'][number]): PromptRecord => p;

/**
 * Run su file: una cartella per run con `run.json` (stato e richieste) ed `events.jsonl`
 * (eventi in coda). Le run stanno in memoria; gli eventi si leggono quando servono.
 */
export class RunStore {
  private readonly dir: string;
  private readonly runs = new Map<string, RunFile>();
  /** Per run: ultimo numero di evento e numeri del runner già visti (caricati al primo uso). */
  private readonly seqs = new Map<string, { last: number; runner: Set<number> }>();

  constructor(dataDir: string) {
    this.dir = join(dataDir, 'runs');
    if (!existsSync(this.dir)) return;
    for (const d of readdirSync(this.dir, { withFileTypes: true })) {
      if (!d.isDirectory() || !existsSync(join(this.dir, d.name, RUN))) continue;
      const run = readJson<RunFile>(join(this.dir, d.name, RUN), null as never);
      this.runs.set(run.id, run);
    }
  }

  /** Cartella di una run (anche per lo script di migrazione). */
  static runDir(dataDir: string, id: string): string {
    return join(dataDir, 'runs', id);
  }

  async create(run: NewRun): Promise<RunSummary> {
    const at = now();
    const file: RunFile = {
      id: randomUUID(),
      workflow: run.workflow,
      version: run.version,
      request: run.request,
      mode: run.mode,
      status: 'queued',
      error: null,
      cwd: run.cwd ?? null,
      inputs: run.inputs ?? null,
      state: null,
      definition: run.definition ?? null,
      agent: run.agent && Object.keys(run.agent).length ? run.agent : null,
      ...(run.from && { from: run.from }),
      ...(run.forkSession && { forkSession: run.forkSession }),
      ...(run.agentId && { agentId: run.agentId }),
      ...(run.blank && { blank: true }),
      ...(run.chat && { chat: true }),
      ...(run.parent && { parent: run.parent }),
      prompts: [],
      createdAt: at,
      updatedAt: at,
    };
    this.write(file);
    return summary(file);
  }

  async list(limit = 200): Promise<RunSummary[]> {
    return [...this.runs.values()]
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
      .slice(0, limit)
      .map(summary);
  }

  /** Cartella di una run (eventi, richieste, allegati). */
  dirOf(id: string): string {
    return join(this.dir, id);
  }

  /** Run attive: in coda o al lavoro (quelle ferme a una richiesta all'utente no). */
  get activeCount(): number {
    return [...this.runs.values()].filter((r) => r.status === 'queued' || r.status === 'running')
      .length;
  }

  /** Elimina le run concluse fra quelle date (eventi e richieste vanno con loro); gli id tolti. */
  async remove(ids: string[]): Promise<string[]> {
    const removed: string[] = [];
    for (const id of ids) {
      const run = this.runs.get(id);
      if (!run || !FINAL_STATUSES.includes(run.status)) continue;
      rmSync(join(this.dir, id), { recursive: true, force: true });
      this.runs.delete(id);
      this.seqs.delete(id);
      removed.push(id);
    }
    return removed;
  }

  /**
   * Task diretto chiuso da cui se ne può continuare un altro: cartella, sessione e agente.
   * Null se non esiste, non è diretto, è ancora aperto o non ha mai avuto un turno.
   */
  async forkSource(
    id: string,
  ): Promise<{ cwd: string | null; sessionId: string; agentId?: string } | null> {
    const run = this.runs.get(id);
    const sessionId = run?.state?.sessionId;
    if (!run || !sessionId || run.workflow !== DIRECT_WORKFLOW) return null;
    if (!FINAL_STATUSES.includes(run.status)) return null;
    return { cwd: run.cwd, sessionId, ...(run.agentId && { agentId: run.agentId }) };
  }

  async get(id: string): Promise<RunSummary | null> {
    const run = this.runs.get(id);
    return run ? summary(run) : null;
  }

  async detail(id: string): Promise<RunDetail | null> {
    const run = this.runs.get(id);
    if (!run) return null;
    const events = readLines<EventLine>(join(this.dir, id, EVENTS)).map(
      ({ runnerSeq: _, ...e }) => e,
    );
    return { ...summary(run), events, prompts: run.prompts.map(publicPrompt) };
  }

  /** Run da avviare o riprendere all'avvio del runner. */
  async launchable(): Promise<RunLaunch[]> {
    return [...this.runs.values()]
      .filter((r) => r.status === 'queued' || r.status === 'running' || r.status === 'waiting')
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0))
      .map((r) => ({
        attachments: r.attachments ?? [],
        dirs: this.dirsOf(r),
        id: r.id,
        workflow: r.workflow,
        version: r.version,
        request: r.request,
        mode: r.mode,
        status: r.status,
        inputs: r.inputs,
        cwd: r.cwd,
        state: r.state,
        definition: r.definition,
        agent: r.agent ?? null,
        forkSession: r.forkSession ?? null,
        agentId: r.agentId ?? null,
        chat: r.chat === true,
      }));
  }

  /** Cartella delle copie allegate al task (richiesta e messaggi). */
  attachmentsDir(id: string): string {
    return join(this.dir, id, ATTACHMENTS);
  }

  /** Copia allegata al task (alla richiesta o a un messaggio), per vederla; null se non c'è. */
  attachment(runId: string, id: string): Attachment | null {
    const r = this.runs.get(runId);
    if (!r) return null;
    const a = allAttachments(r).find((x) => x.id === id && x.kind === 'copy');
    return a && a.path.startsWith(this.attachmentsDir(runId)) && existsSync(a.path) ? a : null;
  }

  async setAttachments(id: string, attachments: Attachment[]): Promise<void> {
    if (attachments.length) this.change(id, (r) => ({ ...r, attachments }));
  }

  /**
   * Cartelle da aprire all'agente: quella delle copie (creata, così vale anche per i messaggi
   * che arriveranno) e quelle dei collegamenti, della richiesta e dei messaggi già inviati.
   */
  private dirsOf(r: RunFile): string[] {
    const copies = this.attachmentsDir(r.id);
    mkdirSync(copies, { recursive: true });
    const links = allAttachments(r)
      .filter((a) => a.kind === 'link')
      .map((a) => (isDir(a.path) ? a.path : dirname(a.path)));
    return [...new Set([copies, ...links])];
  }

  /** Sessione dell'agente della run e cosa serve per aprirla fuori da Jeko; null se la run non c'è. */
  async session(id: string): Promise<{
    sessionId: string | null;
    agentId: string | null;
    cwd: string | null;
    direct: boolean;
    status: RunRowStatus;
    external: ExternalSession | null;
  } | null> {
    const run = this.runs.get(id);
    if (!run) return null;
    return {
      sessionId: run.state?.sessionId ?? null,
      agentId: run.agentId ?? null,
      cwd: run.cwd,
      direct: run.workflow === DIRECT_WORKFLOW,
      status: run.status,
      external: run.external ?? null,
    };
  }

  /** Sessione aperta fuori da Jeko (pausa) o ripresa (null); false se non è cambiato niente. */
  async setExternal(id: string, external: ExternalSession | null): Promise<boolean> {
    const run = this.runs.get(id);
    if (!run || (!external && !run.external)) return false;
    const { external: _, ...rest } = run;
    this.write({ ...rest, ...(external && { external }), updatedAt: now() });
    return true;
  }

  /**
   * Aggiunge un messaggio alla coda del task: se ce n'è già uno, si unisce a quello (testi
   * separati da una riga vuota, allegati in fila). Null se la run non c'è.
   */
  async enqueue(
    id: string,
    text: string,
    attachments: Attachment[],
  ): Promise<QueuedMessage | null> {
    const run = this.runs.get(id);
    if (!run) return null;
    const prev = run.queued;
    const all = [...(prev?.attachments ?? []), ...attachments];
    const queued: QueuedMessage = {
      text: prev ? `${prev.text}\n\n${text}` : text,
      ...(all.length && { attachments: all }),
      ...(prev && { count: (prev.count ?? 1) + 1 }),
      at: now(),
    };
    this.write({ ...run, queued, updatedAt: now() });
    return queued;
  }

  /** Toglie il messaggio in coda e lo restituisce; null se non c'era. */
  async takeQueued(id: string): Promise<QueuedMessage | null> {
    const run = this.runs.get(id);
    if (!run?.queued) return null;
    const { queued, ...rest } = run;
    this.write({ ...rest, updatedAt: now() });
    return queued;
  }

  /** Task fermo per il limite d'uso fino a `until`, o di nuovo operativo (null); false se uguale. */
  async setLimited(id: string, until: string | null): Promise<boolean> {
    const run = this.runs.get(id);
    if (!run || (run.limited ?? null) === until) return false;
    const { limited: _, ...rest } = run;
    this.write({ ...rest, ...(until && { limited: until }), updatedAt: now() });
    return true;
  }

  /** Task aperti fermi per il limite d'uso, con l'ora dell'azzeramento. */
  limitedRuns(): { id: string; until: string }[] {
    return [...this.runs.values()]
      .filter((r) => r.limited && !FINAL_STATUSES.includes(r.status))
      .map((r) => ({ id: r.id, until: r.limited! }));
  }

  /** Chat essenziale: il task a cui la run ha passato il lavoro. */
  async setNext(id: string, next: string): Promise<void> {
    this.change(id, (r) => ({ ...r, next, updatedAt: now() }));
  }

  /** Fissa l'agente della run (al primo avvio). */
  async fixAgent(id: string, agentId: string): Promise<void> {
    this.change(id, (r) => ({ ...r, agentId }));
  }

  /** Definizione propria della run, se ne ha una (run di creazione). */
  async definition(id: string): Promise<Workflow | null> {
    return this.runs.get(id)?.definition ?? null;
  }

  /** Valori della run (input e variabili) dall'ultimo stato salvato. */
  async values(id: string): Promise<Record<string, unknown>> {
    return this.runs.get(id)?.state?.values ?? {};
  }

  async setStatus(id: string, status: RunRowStatus, error: string | null = null): Promise<void> {
    this.change(id, (r) => ({ ...r, status, error, updatedAt: now() }));
  }

  async saveState(id: string, state: RunState): Promise<void> {
    this.change(id, (r) => ({ ...r, state, updatedAt: now() }));
  }

  /** Salva l'evento; null se quel numero del giornale del runner c'era già (reinvio). */
  async addEvent(id: string, runnerSeq: number, event: RunEvent): Promise<RunEventRecord | null> {
    if (!this.runs.has(id)) return null;
    const seqs = this.seqsOf(id);
    if (seqs.runner.has(runnerSeq)) return null;
    const record: RunEventRecord = { seq: seqs.last + 1, event, at: now() };
    appendLine(join(this.dir, id, EVENTS), JSON.stringify({ ...record, runnerSeq }));
    seqs.last = record.seq;
    seqs.runner.add(runnerSeq);
    return record;
  }

  /** Registra una richiesta; se esiste già (runner riconnesso) restituisce quella salvata. */
  async addPrompt(
    runId: string,
    promptId: string,
    prompt: Prompt,
  ): Promise<{ record: PromptRecord; created: boolean }> {
    const existing = await this.getPrompt(promptId);
    if (existing) return { record: existing, created: false };
    const record: PromptRecord = {
      id: promptId,
      runId,
      prompt,
      answer: null,
      status: 'pending',
      createdAt: now(),
    };
    this.change(runId, (r) => ({ ...r, prompts: [...r.prompts, record] }));
    return { record, created: true };
  }

  async getPrompt(promptId: string): Promise<PromptRecord | null> {
    for (const run of this.runs.values()) {
      const p = run.prompts.find((x) => x.id === promptId);
      if (p) return publicPrompt(p);
    }
    return null;
  }

  /** Salva la risposta solo se la richiesta è ancora in attesa. */
  async answerPrompt(promptId: string, answer: Answer): Promise<PromptRecord | null> {
    const current = await this.getPrompt(promptId);
    if (current?.status !== 'pending') return null;
    const record: PromptRecord = { ...current, answer, status: 'answered' };
    this.change(current.runId, (r) => ({
      ...r,
      prompts: r.prompts.map((p) => (p.id === promptId ? { ...record, answeredAt: now() } : p)),
    }));
    return record;
  }

  /** Richiesta del messaggio seguente in attesa (task diretto); null se non c'è. */
  pendingFollowUp(runId: string): string | null {
    const p = this.runs
      .get(runId)
      ?.prompts.find((x) => x.status === 'pending' && x.prompt.stepId === DIRECT_FOLLOW_UP);
    return p?.id ?? null;
  }

  async pendingCount(runId: string): Promise<number> {
    return this.runs.get(runId)?.prompts.filter((p) => p.status === 'pending').length ?? 0;
  }

  /** Le richieste in attesa di una run ripartita da zero non hanno più senso. */
  async supersedePending(runId: string): Promise<void> {
    const run = this.runs.get(runId);
    if (!run?.prompts.some((p) => p.status === 'pending')) return;
    this.change(runId, (r) => ({
      ...r,
      prompts: r.prompts.map((p) =>
        p.status === 'pending' ? { ...p, status: 'superseded' as const } : p,
      ),
    }));
  }

  private seqsOf(id: string) {
    let s = this.seqs.get(id);
    if (!s) {
      const lines = readLines<EventLine>(join(this.dir, id, EVENTS));
      s = {
        last: lines.reduce((m, l) => Math.max(m, l.seq), 0),
        runner: new Set(lines.map((l) => l.runnerSeq)),
      };
      this.seqs.set(id, s);
    }
    return s;
  }

  private change(id: string, fn: (r: RunFile) => RunFile): void {
    const run = this.runs.get(id);
    if (run) this.write(fn(run));
  }

  private write(run: RunFile): void {
    writeJson(join(this.dir, run.id, RUN), run);
    this.runs.set(run.id, run);
  }
}
