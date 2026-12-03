import type { OpenTarget, SessionState } from '@jeko/shared';
import type { AgentDriver } from './agents/driver.js';
import { isDir, type OpenerFinder } from './open-with.js';

/** Quello che serve dal sistema per aprire e controllare una sessione fuori da Jeko. */
export interface SessionDeps {
  openers: OpenerFinder;
  runInTerminal(argv: string[], cwd: string, name: string): Promise<void>;
  openUri(uri: string): Promise<void>;
  countProcesses(text: string): Promise<number>;
  /** Attesa fra l'apertura della cartella nell'IDE e il link della sessione. */
  linkDelayMs?: number;
}

/** Sessioni di un agente fuori da Jeko, per id dell'agente (quello fissato nella run). */
export interface SessionTools {
  targets(agentId: string): Promise<OpenTarget[]>;
  open(agentId: string, target: string, sessionId: string, cwd: string): Promise<void>;
  check(agentId: string, sessionId: string): Promise<SessionState>;
}

export const TERMINAL_TARGET = 'session-terminal';
const linkTarget = (ide: string) => `session-${ide}`;

/** Gli id delle sessioni finiscono in script e righe di comando: solo lettere, cifre, `_` e `-`. */
export const validSessionId = (id: string) => /^[\w-]{1,200}$/.test(id);

function checkId(id: string): void {
  if (!validSessionId(id)) throw new Error(`Sessione non valida: ${id}`);
}

/** Programmi con cui riaprire le sessioni dell'agente: il terminale e gli IDE installati. */
export async function sessionTargets(agent: AgentDriver, deps: SessionDeps): Promise<OpenTarget[]> {
  const ext = agent.external;
  if (!ext) return [];
  const installed = ext.links?.length ? await deps.openers() : [];
  return [
    { id: TERMINAL_TARGET, label: ext.terminalLabel, kind: 'terminal' },
    ...(ext.links ?? [])
      .filter((l) => installed.some((o) => o.id === l.ide))
      .map((l): OpenTarget => ({ id: linkTarget(l.ide), label: l.label, kind: 'ide' })),
  ];
}

/** Riapre la sessione col programma scelto, nella cartella del task. */
export async function openSession(
  agent: AgentDriver,
  deps: SessionDeps,
  target: string,
  sessionId: string,
  cwd: string,
): Promise<void> {
  const ext = agent.external;
  if (!ext) throw new Error(`${agent.label} non riapre le sessioni fuori da Jeko`);
  checkId(sessionId);
  if (!isDir(cwd)) throw new Error(`Cartella inesistente: ${cwd}`);
  if (target === TERMINAL_TARGET) {
    const argv = [...agent.command, ...ext.resumeArgs(sessionId)];
    return deps.runInTerminal(argv, cwd, `jeko-${sessionId}`);
  }
  const link = ext.links?.find((l) => linkTarget(l.ide) === target);
  const ide = link && (await deps.openers()).find((o) => o.id === link.ide);
  if (!link || !ide) throw new Error(`Programma non trovato: ${target}`);
  // Il link apre la sessione nella finestra che ha la cartella: prima la si apre.
  await ide.open(cwd);
  await new Promise((r) => setTimeout(r, deps.linkDelayMs ?? 3000));
  await deps.openUri(link.uri(sessionId));
}

/**
 * Sessione aperta in un altro programma (un processo ne ha l'id nella riga di comando) ed
 * esistente; `exists` è null se l'agente non sa dirlo.
 */
export async function checkSession(
  agent: AgentDriver,
  deps: SessionDeps,
  sessionId: string,
): Promise<SessionState> {
  checkId(sessionId);
  const exists = agent.external?.exists ? agent.external.exists(sessionId) : null;
  const busy = (await deps.countProcesses(sessionId)) > 0;
  return { busy, exists };
}

/** Le sessioni dell'agente dato dall'id (con il comando delle impostazioni). */
export function sessionTools(
  agentOf: (id: string) => AgentDriver,
  deps: SessionDeps,
): SessionTools {
  return {
    targets: (id) => sessionTargets(agentOf(id), deps),
    open: (id, target, sessionId, cwd) => openSession(agentOf(id), deps, target, sessionId, cwd),
    check: (id, sessionId) => checkSession(agentOf(id), deps, sessionId),
  };
}
