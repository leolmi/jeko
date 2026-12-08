import { join } from 'node:path';
import {
  directWorkflow,
  FINAL_STATUSES,
  type AdminMessage,
  type Sequence,
  type SetSequence,
} from '@jeko/shared';
import { now, readJson, writeJson } from '../data/files.js';
import type { NoteStore } from '../notes/store.js';
import type { ProjectStore } from '../projects/store.js';
import type { RunnerHub } from '../runs/hub.js';
import type { RunStore } from '../runs/store.js';
import type { UsageLimitsStore } from '../settings/usage-limits.js';
import {
  classifyFailure,
  limitReset,
  NETWORK_RETRIES,
  NETWORK_RETRY_MS,
  retryMessage,
} from './classify.js';

/** Ogni quanto si ricontrollano le code (attese finite, limiti tornati liberi). */
const TICK_MS = 20_000;
const ERROR_MAX = 500;

export interface SequencerDeps {
  dataDir: string;
  runs: RunStore;
  notes: NoteStore;
  projects: ProjectStore;
  hub: RunnerHub;
  limits: UsageLimitsStore;
  log: { error(obj: unknown, msg: string): void };
  clock?: () => Date;
}

/**
 * Code dei progetti (`sequences.json`): avvia le note una alla volta come task diretti e li
 * segue. Turno riuscito: il task si chiude, la nota è lavorata e parte la seguente. Turno
 * fallito: limite d'uso e rete fermano la coda fino al reset (o al nuovo tentativo), il resto
 * la mette in pausa. Le domande e i permessi del task aspettano l'utente come sempre.
 */
export class Sequencer {
  private readonly file: string;
  private items: Sequence[];
  private chain: Promise<void> = Promise.resolve();
  private timer: NodeJS.Timeout | undefined;
  private readonly clock: () => Date;

  constructor(private readonly d: SequencerDeps) {
    this.file = join(d.dataDir, 'sequences.json');
    this.items = readJson<Sequence[]>(this.file, []);
    this.clock = d.clock ?? (() => new Date());
  }

  /** Comincia a seguire le code: a intervalli e a ogni cambio dei loro task. */
  start(): void {
    this.d.hub.onBroadcast((msg) => {
      if (this.concerns(msg)) void this.kick();
    });
    this.timer = setInterval(() => void this.kick(), TICK_MS);
    this.timer.unref();
    void this.kick();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  list(): Sequence[] {
    return this.items.map((s) => ({ ...s }));
  }

  /** Crea o cambia la coda del progetto; null se non resta niente da fare. */
  async set(projectId: string, body: SetSequence): Promise<Sequence | null> {
    await this.serial(() => {
      const at = this.clock();
      const old = this.items.find((s) => s.projectId === projectId);
      // Solo le note fisse possono esserci più volte.
      const pinned = new Set(
        this.d.notes
          .list()
          .filter((n) => n.pinned)
          .map((n) => n.id),
      );
      const noteIds = body.noteIds.filter(
        (id, i) => pinned.has(id) || body.noteIds.indexOf(id) === i,
      );
      let s: Sequence = old
        ? { ...old, noteIds, ...(body.mode && { mode: body.mode }) }
        : {
            projectId,
            noteIds,
            mode: body.mode ?? 'checkpoint',
            status: 'running',
            done: 0,
            updatedAt: now(),
          };
      if (body.startAt && Date.parse(body.startAt) > at.getTime() && !s.current)
        s = { ...rest(s), status: 'waiting', reason: 'start', until: body.startAt };
      else if (body.startAt !== undefined && s.reason === 'start')
        s = { ...rest(s), status: 'running' };
      this.put(s);
    });
    await this.kick();
    return this.items.find((s) => s.projectId === projectId) ?? null;
  }

  async pause(projectId: string): Promise<Sequence | null> {
    await this.serial(() => {
      const s = this.items.find((x) => x.projectId === projectId);
      if (s && s.status !== 'paused') this.put({ ...rest(s), status: 'paused', reason: 'user' });
    });
    return this.items.find((s) => s.projectId === projectId) ?? null;
  }

  /** Riprende subito, anche prima del reset o dell'ora d'inizio. */
  async resume(projectId: string): Promise<Sequence | null> {
    await this.serial(() => {
      const s = this.items.find((x) => x.projectId === projectId);
      if (s && s.status !== 'running') {
        const current = s.current && { ...s.current, retries: 0 };
        this.put({ ...rest(s), status: 'running', ...(current && { current }) });
      }
    });
    await this.kick();
    return this.items.find((s) => s.projectId === projectId) ?? null;
  }

  /** Toglie la coda; il task della nota in corso resta aperto come gli altri. */
  async remove(projectId: string): Promise<boolean> {
    let found = false;
    await this.serial(() => {
      found = this.items.some((s) => s.projectId === projectId);
      if (found) this.save(this.items.filter((s) => s.projectId !== projectId));
    });
    return found;
  }

  /** Un giro su tutte le code; le chiamate si mettono in fila. */
  kick(): Promise<void> {
    return this.serial(async () => {
      for (const s of [...this.items]) {
        const next = await this.advance(s);
        if (!next) this.save(this.items.filter((x) => x.projectId !== s.projectId));
        else if (JSON.stringify(next) !== JSON.stringify(s)) this.put(next);
      }
    });
  }

  private serial(fn: () => void | Promise<void>): Promise<void> {
    const next = this.chain.then(fn);
    this.chain = next.catch((e: unknown) => this.d.log.error({ err: e }, 'errore nelle code'));
    return this.chain;
  }

  private concerns(msg: AdminMessage): boolean {
    if (msg.type === 'runner') return msg.connected;
    if (msg.type !== 'run.status' && msg.type !== 'run.prompt') return false;
    return this.items.some((s) => s.current?.runId === msg.runId);
  }

  /** Porta avanti la coda; null quando è finita (o il progetto non c'è più). */
  private async advance(seq: Sequence): Promise<Sequence | null> {
    const at = this.clock();
    const project = (await this.d.projects.list()).find((p) => p.id === seq.projectId);
    if (!project) return null;
    const notes = this.d.notes.list();
    const todo = (id: string) =>
      notes.some((n) => n.id === id && n.projectId === seq.projectId && !n.status);
    let s: Sequence = { ...seq, noteIds: seq.noteIds.filter(todo) };
    if (s.status === 'waiting' && (!s.until || Date.parse(s.until) <= at.getTime()))
      s = { ...rest(s), status: 'running' };

    if (s.current) s = await this.follow(s, at);

    // Senza note da fare la coda finisce, anche se ferma o in attesa dell'ora d'inizio.
    if (!s.current && !s.noteIds.length) return null;
    if (s.current || s.status !== 'running') return s;
    if (!this.d.hub.connected) return s;
    const reset = limitReset(this.d.limits.get(), at);
    if (reset) return { ...rest(s), status: 'waiting', reason: 'limit', until: reset };

    const [noteId, ...others] = s.noteIds;
    const note = notes.find((n) => n.id === noteId)!;
    const definition = directWorkflow();
    const run = await this.d.runs.create({
      workflow: definition.name,
      version: definition.version,
      definition,
      request: note.body,
      mode: s.mode,
      cwd: project.path,
      agent: project.agent,
    });
    // Una nota fissa resta da fare: può tornare più avanti nella stessa coda.
    if (!note.pinned) this.d.notes.update(note.id, { status: 'working', runId: run.id });
    await this.d.hub.start();
    return { ...rest(s), noteIds: others, current: { noteId: note.id, runId: run.id, retries: 0 } };
  }

  /** Segue il task della nota in corso. */
  private async follow(s: Sequence, at: Date): Promise<Sequence> {
    const cur = s.current!;
    const run = await this.d.runs.get(cur.runId);
    const without = (): Sequence => {
      const { current: _c, ...other } = s;
      return other;
    };
    if (!run) {
      this.back(cur.noteId);
      return without();
    }
    if (FINAL_STATUSES.includes(run.status)) {
      if (run.status === 'done') {
        this.settle(cur.noteId, run.id);
        return { ...without(), done: s.done + 1 };
      }
      this.back(cur.noteId);
      const failed = run.status === 'failed';
      return {
        ...rest(without()),
        ...(failed && { noteIds: [cur.noteId, ...s.noteIds] }),
        status: 'paused',
        reason: failed ? 'failed' : 'interrupted',
        ...(run.error && { error: run.error.slice(0, ERROR_MAX) }),
      };
    }
    const follow = this.d.runs.pendingFollowUp(run.id);
    if (!follow) return s;
    if (follow === cur.handled) {
      // Turno fallito già visto: si riprova quando la coda riparte.
      if (s.status !== 'running') return s;
      const body = this.d.notes.list().find((n) => n.id === cur.noteId)?.body ?? run.request;
      const { handled: _h, ...next } = cur;
      const sent = await this.d.hub.answer(run.id, follow, {
        kind: 'ask',
        value: retryMessage(body),
      });
      return sent === 'ok' ? { ...rest(s), current: next } : s;
    }
    const last = (await this.d.runs.detail(run.id))?.events
      .map((e) => e.event)
      .findLast((e) => e.type === 'step.finished');
    if (!last || last.type !== 'step.finished' || last.ok) {
      // Turno riuscito: la nota è lavorata, il task si chiude.
      await this.d.hub.answer(run.id, follow, { kind: 'ask', value: null });
      return s;
    }
    const failure = classifyFailure(last.output, this.d.limits.get(), at);
    const error = last.output.trim().slice(0, ERROR_MAX);
    const handled = { ...cur, handled: follow };
    switch (failure.reason) {
      case 'limit':
        return {
          ...rest(s),
          current: handled,
          status: 'waiting',
          reason: 'limit',
          until: failure.until,
          error,
        };
      case 'network':
        if (cur.retries < NETWORK_RETRIES)
          return {
            ...rest(s),
            current: { ...handled, retries: cur.retries + 1 },
            status: 'waiting',
            reason: 'network',
            until: new Date(at.getTime() + NETWORK_RETRY_MS).toISOString(),
            error,
          };
        return { ...rest(s), current: handled, status: 'paused', reason: 'network', error };
      default:
        return { ...rest(s), current: handled, status: 'paused', reason: failure.reason, error };
    }
  }

  /** Nota lavorata dal task della coda. */
  private settle(noteId: string, runId: string): void {
    const n = this.d.notes.list().find((x) => x.id === noteId);
    if (n?.status === 'working' && n.runId === runId)
      this.d.notes.update(noteId, { status: 'done' });
  }

  /** La nota torna da fare. */
  private back(noteId: string): void {
    const n = this.d.notes.list().find((x) => x.id === noteId);
    if (n?.status === 'working') this.d.notes.update(noteId, { status: null, runId: null });
  }

  private put(s: Sequence): void {
    const next = { ...s, updatedAt: now() };
    const others = this.items.filter((x) => x.projectId !== s.projectId);
    this.save([...others, next]);
  }

  private save(items: Sequence[]): void {
    writeJson(this.file, items);
    this.items = items;
    this.d.hub.sequencesChanged(this.list());
  }
}

/** Senza stato di attesa o pausa (motivo, ora, errore). */
function rest(s: Sequence): Sequence {
  const { reason: _r, until: _u, error: _e, ...other } = s;
  return other;
}
