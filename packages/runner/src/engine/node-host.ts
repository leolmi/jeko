import { join, resolve } from 'node:path';
import { claudeDriver } from '../agents/claude/index.js';
import type { AgentDriver, LimitsReading } from '../agents/driver.js';
import { knowledgePrompt, type ContextExclusions, type RunEvent } from '@jeko/shared';
import { loadKnowledge } from '../knowledge.js';
import { readPrompt } from '../prompts.js';
import type { PermissionBridge } from '../permissions/bridge.js';
import type { ProjectOpener } from '../permissions/endpoint.js';
import type { ProcessRequest, ProcessResponse } from '../permissions/protocol.js';
import { run } from '../spawn.js';
import { durableTurn } from '../turn.js';
import type { Host } from './engine.js';
import { hostFunctions } from './host-functions.js';
import { localPackage } from './policy.js';

export interface NodeHostOptions {
  /** Cartella di lavoro predefinita (per WF2 la cartella del progetto). */
  cwd?: string;
  /** Dove stanno i turni dell'agente della run (nel suo giornale). */
  turnsDir: string;
  /** Agente dei turni; di default Claude Code. */
  agent?: AgentDriver;
  /** Interazione con l'utente: fornita da chi usa il runner (server via WebSocket). */
  ask: Host['ask'];
  followUp?: Host['followUp'];
  approve: Host['approve'];
  review: Host['review'];
  emit: (e: RunEvent) => void;
  /** Collega ogni turno dell'agente ai permessi di Jeko (server MCP + hook). */
  permissions?: PermissionBridge;
  /** Esclusioni dal contesto dell'agente, dal progetto della run. */
  exclude?: ContextExclusions;
  /** Cartelle fuori dal progetto che l'agente può leggere (allegati). */
  dirs?: string[];
  /** Processi che restano attivi dopo il turno (strumento `start_process`), per questa run. */
  startProcess?: (req: { command: string; cwd: string }) => Promise<ProcessResponse>;
  /** Chat essenziale: passa il lavoro a un progetto (strumento `open_project`). */
  openProject?: ProjectOpener;
  /** Limiti d'uso dell'abbonamento letti nei turni dell'agente. */
  onLimits?: (l: LimitsReading) => void;
}

/** Host reale: comandi locali, file system e agente (CLI). */
export function createNodeHost(opts: NodeHostOptions): Host {
  const agent = opts.agent ?? claudeDriver();
  // Cartelle la cui conoscenza (.jeko/) l'agente ha già ricevuto in questa run.
  const informed = new Set<string>();
  const withKnowledge = (instructions: string, dir: string | undefined) => {
    if (dir === undefined || informed.has(dir)) return instructions;
    const k = loadKnowledge(dir);
    if (!k) return instructions; // un progetto nuovo la crea più avanti
    informed.add(dir);
    return `${knowledgePrompt(k)}\n\n---\n\n${instructions}`;
  };
  return {
    ask: opts.ask,
    ...(opts.followUp && { followUp: opts.followUp }),
    approve: opts.approve,
    review: opts.review,
    emit: opts.emit,
    functions: hostFunctions,
    exec: (argv, cwd) =>
      run(argv, { ...((cwd ?? opts.cwd) !== undefined && { cwd: cwd ?? opts.cwd }) }),
    projectPrompt: async (name, cwd) => readPrompt(cwd ?? opts.cwd ?? process.cwd(), name),
    hasPackage: (spec, cwd) => localPackage(cwd ?? opts.cwd ?? process.cwd())(spec),
    projectCommands: async (cwd) => {
      const k = loadKnowledge(cwd ?? opts.cwd ?? process.cwd());
      if (k?.commandsError) throw new Error(k.commandsError);
      return k?.commands ?? {};
    },
    agent: (req) => {
      const permissions = opts.permissions;
      const cwd = req.cwd ?? opts.cwd;
      const start = opts.startProcess;
      const startProcess =
        start &&
        ((p: ProcessRequest) =>
          start({ command: p.command, cwd: resolve(cwd ?? process.cwd(), p.cwd ?? '.') }));
      return durableTurn({
        dir: join(opts.turnsDir, req.turnKey),
        agent,
        prompt: withKnowledge(req.instructions, cwd),
        cwd,
        sessionId: req.sessionId,
        fork: req.fork,
        allowedTools: req.tools,
        effort: req.effort,
        model: req.model,
        exclude: opts.exclude,
        dirs: opts.dirs,
        signal: req.signal,
        onActivity: req.onActivity,
        onLimits: opts.onLimits,
        ...(permissions && {
          permissions: (dir: string, token?: string) =>
            permissions(req, dir, token, startProcess, opts.openProject),
        }),
      });
    },
  };
}
