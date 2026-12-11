import { createHash } from 'node:crypto';
import {
  DIRECT_FOLLOW_UP,
  DIRECT_WORKFLOW,
  evalExpr,
  orderedVars,
  renderTemplate,
  truthy,
  type CheckStep,
  addUsage,
  type AgentChoice,
  type AgentUsage,
  type ContextFill,
  type Effort,
  type Functions,
  type GateLevel,
  type Policy,
  type PolicyAction,
  type RunEvent,
  type RunMode,
  type RunState,
  type RunStatus,
  type Step,
  type UserSettings,
  type Workflow,
} from '@jeko/shared';
import {
  classifyCommand,
  classifyTool,
  gateStops,
  policyStops,
  type LocalCheck,
  type ToolCall,
} from './policy.js';

// ---------- host: tutto ciò che il motore non fa da sé ----------

export interface AskRequest {
  stepId: string;
  question: string;
  enum?: string[];
  default?: string;
  required: boolean;
  /** Domanda di claude (AskUserQuestion): scelte suggerite, ma la risposta è libera. */
  header?: string;
  options?: { label: string; description?: string }[];
  multiSelect?: boolean;
}

/** Una domanda di claude (strumento AskUserQuestion). */
export type AgentQuestion = Pick<AskRequest, 'question' | 'header' | 'options' | 'multiSelect'>;

export interface ApproveRequest {
  stepId: string;
  message: string;
  reason: 'gate' | 'policy';
  actions?: PolicyAction[];
  /** Gate: uscita dell'ultimo passo agent prima del gate (es. il piano da approvare). */
  output?: string;
}

export interface AgentRequest {
  stepId: string;
  instructions: string;
  cwd?: string;
  tools?: string[];
  effort?: Effort;
  model?: string;
  sessionId?: string;
  /** Riparte da una copia di `sessionId` (`--fork-session`) invece di continuarla. */
  fork?: boolean;
  /** Identifica il turno anche dopo un riavvio del runner: un turno finito non si riesegue. */
  turnKey: string;
  /** Annulla il turno (run annullata). */
  signal?: AbortSignal;
  /** Policy e modalità: servono all'hook di claude per sapere quando chiedere. */
  gates: { policies: Policy[]; mode: RunMode };
  /** Da chiamare quando l'agente chiede il permesso per uno strumento (tradotto dal driver). */
  authorize: (call: ToolCall) => Promise<boolean>;
  /** Domanda di claude all'utente; null se l'utente non risponde. Assente in headless. */
  askUser?: (q: AgentQuestion) => Promise<string | null>;
  /** Avanzamento del turno: testo di claude o strumento usato. */
  onActivity?: (a: { kind: 'text' | 'tool'; tool?: string; text: string }) => void;
}

export interface AgentResult {
  ok: boolean;
  output: string;
  sessionId?: string;
  /** Tempi e token del turno, se claude li riporta. */
  usage?: AgentUsage;
  /** Modello con cui il turno è girato, se claude lo riporta. */
  model?: string;
  /** Quanto è piena la sessione a fine turno, se claude lo riporta. */
  context?: ContextFill;
}

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type Review = { ok: true } | { ok: false; feedback: string };

/** Risposta al messaggio seguente di un task diretto. */
export interface FollowUp {
  text: string | null;
  /** L'utente rinnova la sessione: il task continua, il turno seguente parte vuoto. */
  newSession?: boolean;
}

export interface Host {
  ask(req: AskRequest): Promise<string | null>;
  /** Messaggio seguente di un task diretto; senza, si usa `ask` (nessuna nuova sessione). */
  followUp?(req: AskRequest): Promise<FollowUp>;
  approve(req: ApproveRequest): Promise<{ approved: boolean; note?: string }>;
  /** Solo in modalità interactive, dopo ogni passo agent. */
  review(req: { stepId: string; output: string }): Promise<Review>;
  agent(req: AgentRequest): Promise<AgentResult>;
  exec(argv: string[], cwd?: string): Promise<ExecResult>;
  /** Comandi del progetto (`.jeko/commands.yaml`) per i check con `commands`. */
  projectCommands?(cwd?: string): Promise<Record<string, string[]>>;
  /** Prompt del progetto (`.jeko/prompts/<nome>.md`) per i passi agent con `prompt`; null se manca. */
  projectPrompt?(name: string, cwd?: string): Promise<string | null>;
  /** Il pacchetto npm è già installato? (`npx eslint` non è un'installazione). */
  hasPackage?(spec: string, cwd?: string): boolean;
  functions: Functions;
  emit(event: RunEvent): void;
}

export interface RunOptions {
  runId: string;
  workflow: Workflow;
  request: string;
  mode: RunMode;
  /** Valori degli input già ricavati dalla richiesta. */
  inputs?: Record<string, string>;
  /** Per riprendere una run interrotta. */
  state?: RunState;
  /** Opzioni dell'utente (dal server): `projectsDir` diventa `jeko.projectsDir`. */
  settings?: UserSettings;
  /** Ragionamento e modello scelti dall'utente: valgono nei passi agent che non li fissano. */
  agent?: AgentChoice;
  /** Sessione di claude di un altro task: il primo turno parte da una sua copia. */
  forkSession?: string;
  /** Annulla la run: si ferma prima del passo successivo o mentre attende l'utente. */
  signal?: AbortSignal;
  /** Task diretto: interrompe il turno in corso; il task resta aperto in attesa di un messaggio. */
  turns?: TurnSwitch;
}

/** Interruttore del turno di claude in corso, per fermarlo senza chiudere il task. */
export class TurnSwitch {
  private current: AbortController | null = null;

  begin(): AbortSignal {
    this.current = new AbortController();
    return this.current.signal;
  }

  end(): void {
    this.current = null;
  }

  /** False se non c'è un turno in corso. */
  interrupt(): boolean {
    if (!this.current) return false;
    this.current.abort();
    return true;
  }
}

export interface RunOutcome {
  status: RunStatus;
  state: RunState;
  error?: string;
}

const MAX_ASK_ATTEMPTS = 3;
const MAX_REVIEW_ROUNDS = 5;

class Stop extends Error {
  constructor(
    readonly status: Exclude<RunStatus, 'done'>,
    message: string,
  ) {
    super(message);
  }
}

// ---------- motore ----------

export async function runWorkflow(opts: RunOptions, host: Host): Promise<RunOutcome> {
  const { runId, workflow: wf, mode } = opts;
  const resumed = opts.state !== undefined;
  const state: RunState = opts.state
    ? structuredClone(opts.state)
    : { stepIndex: 0, values: {}, retries: {}, steps: {} };

  const emit = (e: DistributiveOmit<RunEvent, 'runId'>) => host.emit({ ...e, runId } as RunEvent);
  const ctx = () => ({
    vars: {
      ...state.values,
      request: opts.request,
      steps: state.steps,
      jeko: {
        mode,
        runId,
        lastFailure: state.lastFailure ?? null,
        projectsDir: opts.settings?.projectsDir ?? null,
      },
    },
    functions: host.functions,
  });
  const render = (tpl: string) => renderTemplate(tpl, ctx());
  const test = (expr: string) => truthy(evalExpr(expr, ctx()));

  /** Applica le policy a un comando: true se si può procedere. */
  const authorize = async (stepId: string, actions: PolicyAction[], command: string) => {
    if (!policyStops(actions, wf.policies, mode)) return true;
    const { approved } = await host.approve({
      stepId,
      message: `Il passo vuole eseguire: ${command}`,
      reason: 'policy',
      actions,
    });
    emit({ type: 'policy.gate', stepId, actions, command, approved });
    return approved;
  };

  const local = (cwd?: string): LocalCheck | undefined =>
    host.hasPackage && ((spec) => host.hasPackage!(spec, cwd));

  const finish = (status: RunStatus, error?: string): RunOutcome => {
    emit({ type: 'run.finished', status, ...(error !== undefined && { error }) });
    return { status, state, ...(error !== undefined && { error }) };
  };

  emit({ type: 'run.started', workflow: wf.name, version: wf.version, mode });

  try {
    if (!resumed) {
      await collectInputs();
      for (const [name, tpl] of orderedVars(wf.vars ?? {})) state.values[name] = render(tpl);
      // Nuova sessione senza richiesta: niente primo turno, si aspetta il messaggio dell'utente.
      if (wf.name === DIRECT_WORKFLOW && !opts.request.trim()) state.stepIndex = wf.steps.length;
      emit({ type: 'state', state });
    }

    while (state.stepIndex < wf.steps.length) {
      if (opts.signal?.aborted) throw new Stop('cancelled', 'Run annullata');
      const step = wf.steps[state.stepIndex]!;
      const title = step.title !== undefined && { title: step.title };
      emit({ type: 'step.started', stepId: step.id, index: state.stepIndex, ...title });

      if (step.when && !test(step.when)) {
        emit({ type: 'step.skipped', stepId: step.id, ...title });
        state.stepIndex++;
        continue;
      }

      const jump = await runStep(step);
      state.stepIndex = jump ?? state.stepIndex + 1;
      emit({ type: 'state', state });
    }
    if (wf.name === DIRECT_WORKFLOW) await followUps();
    return finish('done');
  } catch (e) {
    // Fermata dall'utente: il passo interrotto fallisce, ma la run è annullata, non fallita.
    if (opts.signal?.aborted) return finish('cancelled', 'Run annullata');
    if (e instanceof Stop) return finish(e.status, e.message);
    return finish('failed', e instanceof Error ? e.message : String(e));
  }

  // ---------- input ----------

  async function collectInputs(): Promise<void> {
    for (const [name, input] of Object.entries(wf.inputs ?? {})) {
      if (input.when && !test(input.when)) {
        state.values[name] = null;
        continue;
      }
      let value: string | null = opts.inputs?.[name] ?? null;
      if (value === null && input.default !== undefined && mode === 'headless')
        value = input.default;
      for (let attempt = 0; value === null || !allowed(value, input.enum); attempt++) {
        if (attempt >= MAX_ASK_ATTEMPTS) throw new Stop('failed', `Input '${name}' non valido`);
        value = await host.ask({
          stepId: `input:${name}`,
          question: input.prompt,
          required: input.required ?? false,
          ...(input.enum && { enum: input.enum }),
          ...(input.default !== undefined && { default: input.default }),
        });
        if (value === null || value === '') {
          if (input.default !== undefined) value = input.default;
          else if (!input.required) break;
          else value = null;
        }
      }
      state.values[name] = value;
    }
  }

  // ---------- passi ----------

  /** Esegue un passo; restituisce l'indice a cui saltare, se diverso dal successivo. */
  async function runStep(step: Step): Promise<number | undefined> {
    switch (step.type) {
      case 'agent':
        return void (await agentStep(step));
      case 'ask':
        return void (await askStep(step));
      case 'gate':
        return void (await gateStep(step.id, render(step.message), step.level ?? 'interactive'));
      case 'check':
        return checkStep(step);
    }
  }

  /**
   * Task diretto: dopo la risposta (anche un errore, es. limite d'uso) resta aperto. Ogni
   * messaggio dell'utente è un nuovo passo agent nella stessa sessione di claude; una nuova
   * sessione la azzera senza chiudere il task; nessun messaggio chiude il task.
   */
  async function followUps(): Promise<void> {
    const base = wf.steps.find((s) => s.type === 'agent');
    if (!base) return;
    for (;;) {
      const req = { stepId: DIRECT_FOLLOW_UP, question: 'Altro?', required: false };
      const next: FollowUp = host.followUp
        ? await host.followUp(req)
        : { text: await host.ask(req) };
      if (next.newSession) {
        delete state.sessionId;
        state.renewed = true;
        emit({ type: 'state', state });
        continue;
      }
      const text = next.text?.trim();
      if (!text) return;
      const n = Object.keys(state.steps).filter((id) => id.startsWith(base.id)).length + 1;
      const step = { ...base, id: n === 1 ? base.id : `${base.id}-${n}` };
      const title = base.title !== undefined && { title: base.title };
      emit({ type: 'step.started', stepId: step.id, index: state.stepIndex, ...title });
      // Il messaggio è dell'utente: va a claude così com'è, senza segnaposto.
      await agentStep(step, text);
      emit({ type: 'state', state });
    }
  }

  async function agentStep(step: Extract<Step, { type: 'agent' }>, raw?: string): Promise<void> {
    const cwd = step.cwd ? render(step.cwd) : undefined;
    let instructions: string;
    if (raw !== undefined) instructions = raw;
    else if (step.prompt !== undefined) {
      // Prompt del progetto: il workflow resta generico, chi non lo definisce salta il passo.
      const text = (await host.projectPrompt?.(step.prompt, cwd)) ?? null;
      if (!text?.trim()) {
        const title = step.title !== undefined && { title: step.title };
        const note = `Prompt "${step.prompt}" non presente`;
        emit({ type: 'step.skipped', stepId: step.id, note, ...title });
        return;
      }
      instructions = render(text);
    } else instructions = render(step.instructions ?? '');
    if (state.lastFailure) {
      instructions += `\n\nAttenzione, il controllo precedente è fallito:\n${state.lastFailure}`;
    }

    // Il passo del workflow vince sulla scelta dell'utente.
    const effort = step.effort ?? opts.agent?.effort;
    const model = step.model ?? opts.agent?.model;
    let usage: AgentUsage | undefined;
    for (let round = 0; ; round++) {
      // Lo stato si salva a fine passo: dopo un riavvio i turni del passo hanno le stesse chiavi.
      const n = state.turns ?? 0;
      state.turns = n + 1;
      const hash = createHash('sha256').update(instructions).digest('hex').slice(0, 8);
      // Task diretto: il turno si può interrompere da solo, senza annullare la run.
      const turn = wf.name === DIRECT_WORKFLOW ? opts.turns?.begin() : undefined;
      const signal =
        turn && opts.signal ? AbortSignal.any([opts.signal, turn]) : (turn ?? opts.signal);
      const res = await host
        .agent({
          stepId: step.id,
          instructions,
          turnKey: `${step.id}-${n}-${hash}`,
          ...(signal && { signal }),
          ...(cwd !== undefined && { cwd }),
          ...(step.tools && { tools: step.tools }),
          ...(effort && { effort }),
          ...(model && { model }),
          // Senza sessione propria, il primo turno copia quella del task da cui si continua
          // (non dopo una nuova sessione chiesta dall'utente).
          ...(state.sessionId !== undefined
            ? { sessionId: state.sessionId }
            : opts.forkSession !== undefined &&
              !state.renewed && { sessionId: opts.forkSession, fork: true }),
          gates: { policies: wf.policies ?? [], mode },
          authorize: async (call) => {
            const { actions, command } = classifyTool(call, local(cwd));
            return authorize(step.id, actions, command);
          },
          // In headless la run si ferma solo ai gate `always`: claude decide da sé.
          ...(mode !== 'headless' && {
            askUser: (q: AgentQuestion) => host.ask({ stepId: step.id, required: false, ...q }),
          }),
          onActivity: (a) => emit({ type: 'agent.activity', stepId: step.id, ...a }),
        })
        .finally(() => turn && opts.turns?.end());
      if (res.sessionId) state.sessionId = res.sessionId;
      if (res.usage) {
        usage = addUsage(usage, res.usage);
        state.usage = addUsage(state.usage, res.usage);
      }
      // Senza modello scelto, quello del turno è il predefinito di claude in quella cartella.
      record(step.id, res.ok, res.output, usage, model ? undefined : res.model, res.context);
      // Task diretto: il turno fallito (es. limite d'uso) non chiude il task, che aspetta il
      // messaggio seguente nella stessa sessione. Annullato: l'attesa si interrompe da sé.
      if (!res.ok && wf.name === DIRECT_WORKFLOW && !opts.signal?.aborted) return;
      if (!res.ok) throw new Stop('failed', `Il passo '${step.id}' è fallito`);

      if (mode !== 'interactive') return;
      const review = await host.review({ stepId: step.id, output: res.output });
      if (review.ok) return;
      if (round + 1 >= MAX_REVIEW_ROUNDS) {
        throw new Stop('failed', `Troppe revisioni per il passo '${step.id}'`);
      }
      instructions = review.feedback;
    }
  }

  async function askStep(step: Extract<Step, { type: 'ask' }>): Promise<void> {
    const question = render(step.question);
    for (let attempt = 0; attempt < MAX_ASK_ATTEMPTS; attempt++) {
      const answer = await host.ask({
        stepId: step.id,
        question,
        required: step.required ?? false,
        ...(step.enum && { enum: step.enum }),
      });
      const empty = answer === null || answer === '';
      if (empty && step.required) continue;
      if (!empty && !allowed(answer, step.enum)) continue;
      state.values[step.into] = empty ? null : answer;
      record(step.id, true, answer ?? '');
      return;
    }
    throw new Stop('failed', `Nessuna risposta valida per '${step.id}'`);
  }

  async function gateStep(stepId: string, message: string, level: GateLevel): Promise<void> {
    if (!gateStops(level, mode)) {
      record(stepId, true, 'saltato (headless)');
      return;
    }
    const output = lastAgentOutput();
    const { approved, note } = await host.approve({
      stepId,
      message,
      reason: 'gate',
      ...(output && { output }),
    });
    record(stepId, approved, note ?? (approved ? 'approvato' : 'rifiutato'));
    if (!approved) throw new Stop('rejected', note ?? `Gate '${stepId}' rifiutato`);
  }

  async function checkStep(step: CheckStep): Promise<number | undefined> {
    const failure = await runCheck(step);
    if (failure === null) {
      delete state.lastFailure;
      record(step.id, true, 'ok');
      return undefined;
    }
    record(step.id, false, failure);

    const onFail = step.onFail ?? 'stop';
    if (onFail === 'stop') throw new Stop('failed', `Controllo '${step.id}' fallito: ${failure}`);

    const used = state.retries[step.id] ?? 0;
    if (used >= onFail.retries) {
      throw new Stop('failed', `Controllo '${step.id}' fallito dopo ${used} tentativi: ${failure}`);
    }
    state.retries[step.id] = used + 1;
    state.lastFailure = `[${step.id}] ${failure}`;
    return wf.steps.findIndex((s) => s.id === onFail.goto);
  }

  /** null se il controllo passa, altrimenti il motivo. */
  async function runCheck(step: CheckStep): Promise<string | null> {
    const cwd = step.cwd ? render(step.cwd) : undefined;
    const argvs: string[][] = [];
    if (step.commands?.length) {
      let known: Record<string, string[]>;
      try {
        known = (await host.projectCommands?.(cwd)) ?? {};
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      }
      // Un comando che il progetto non definisce si salta: non tutti hanno lint o typecheck.
      for (const name of step.commands) if (known[name]) argvs.push(known[name]);
    }
    for (const cmd of step.exec ?? []) argvs.push(cmd.map(render));
    for (const argv of argvs) {
      const line = argv.join(' ');
      if (!(await authorize(step.id, classifyCommand(line, local(cwd)), line))) {
        throw new Stop('rejected', `Comando non approvato: ${line}`);
      }
      const res = await host.exec(argv, cwd);
      if (res.code !== 0) {
        const out = (res.stderr || res.stdout).trim();
        return `'${line}' è uscito con codice ${res.code}${out ? `\n${tail(out)}` : ''}`;
      }
    }
    if (step.expect && !test(step.expect)) return `condizione falsa: ${step.expect}`;
    return null;
  }

  /** Uscita dell'ultimo passo agent già eseguito prima del passo corrente. */
  function lastAgentOutput(): string | undefined {
    for (let i = state.stepIndex - 1; i >= 0; i--) {
      const step = wf.steps[i]!;
      const done = state.steps[step.id];
      if (step.type === 'agent' && done?.output.trim()) return done.output;
    }
    return undefined;
  }

  function record(
    stepId: string,
    ok: boolean,
    output: string,
    usage?: AgentUsage,
    defaultModel?: string,
    context?: ContextFill,
  ): void {
    state.steps[stepId] = { ok, output };
    emit({
      type: 'step.finished',
      stepId,
      ok,
      output,
      ...(usage && { usage }),
      ...(defaultModel && { defaultModel }),
      ...(context && { context }),
    });
  }
}

function allowed(value: string | null, values: string[] | undefined): boolean {
  return value !== null && (!values || values.includes(value));
}

function tail(text: string, lines = 30): string {
  const all = text.split('\n');
  return all.length > lines ? ['…', ...all.slice(-lines)].join('\n') : text;
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
