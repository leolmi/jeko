import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentQuestion, AgentRequest } from '../engine/engine.js';
import type { ProcessStarter } from '../processes.js';
import { claudeToolCall } from '../agents/claude/cli.js';
import type { TurnPermissions } from '../agents/driver.js';
import type { ApprovalEndpoint, Authorizer, ProjectOpener } from './endpoint.js';
import type { HookPolicy } from './hook.js';
import { ASK_TOOL, ENV, MCP_SERVER_NAME, PERMISSION_PROMPT_TOOL } from './protocol.js';

/** Bundle unico del servizio: `node jeko.js mcp` e `node jeko.js hook` sono gli script dei permessi. */
export const BUNDLE = 'jeko.js';

/**
 * Comando (argv) per lanciare uno script del runner: il bundle `jeko.js <name>` o, in sviluppo,
 * `<name>-main.ts` con tsx (risolto da qui: claude gira nella cartella del progetto).
 */
export function nodeScript(dir: string, name: string): string[] {
  const bundle = join(dir, BUNDLE);
  if (existsSync(bundle)) return [process.execPath, bundle, name];
  return [process.execPath, '--import', import.meta.resolve('tsx'), join(dir, `${name}-main.ts`)];
}

/** Riga di comando per l'hook: claude la passa a una shell, quindi barre in avanti e virgolette. */
function commandLine(argv: string[]): string {
  return argv.map((a) => `"${a.replaceAll('\\', '/')}"`).join(' ');
}

export interface BridgeOptions {
  endpoint: ApprovalEndpoint;
  /** Cartella del bundle `jeko.js`, o `src/` del runner in sviluppo. */
  scriptsDir: string;
}

/** Domande di AskUserQuestion nel formato di claude; [] se l'input non è riconosciuto. */
export function parseQuestions(input: Record<string, unknown>): AgentQuestion[] {
  const list = Array.isArray(input['questions']) ? (input['questions'] as unknown[]) : [];
  const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
  return list.flatMap((q): AgentQuestion[] => {
    const o = (q ?? {}) as Record<string, unknown>;
    const question = str(o['question']);
    if (!question) return [];
    const options = (Array.isArray(o['options']) ? (o['options'] as unknown[]) : []).flatMap(
      (opt) => {
        const r = (opt ?? {}) as Record<string, unknown>;
        const label = str(r['label']);
        const description = str(r['description']);
        return label ? [{ label, ...(description && { description }) }] : [];
      },
    );
    const header = str(o['header']);
    return [
      {
        question,
        ...(header && { header }),
        ...(options.length > 0 && { options }),
        ...(o['multiSelect'] === true && { multiSelect: true }),
      },
    ];
  });
}

const NO_QUESTIONS =
  "in questa modalità non si fanno domande all'utente: scegli tu l'opzione più ragionevole e prosegui";

/**
 * AskUserQuestion: ogni domanda diventa una richiesta `ask` nella chat; le risposte tornano a
 * claude nell'input dello strumento (`answers`, domanda → risposta).
 */
export async function answerQuestions(
  input: Record<string, unknown>,
  ask: (q: AgentQuestion) => Promise<string | null>,
): ReturnType<Authorizer> {
  const questions = parseQuestions(input);
  if (questions.length === 0) return { approved: false, note: 'domande non valide' };
  const answers: Record<string, string> = {};
  for (const q of questions) {
    const value = await ask(q);
    if (value === null || value === '') {
      return { approved: false, note: "l'utente non ha risposto, procedi con il tuo giudizio" };
    }
    answers[q.question] = value;
  }
  return { approved: true, updatedInput: { ...input, answers } };
}

/**
 * Prepara i permessi di un turno nella sua cartella; con `token` riaggancia un turno esistente.
 * `startProcess` serve allo strumento `start_process` (senza, risponde che non è disponibile);
 * `openProject` accende `open_project` (chat essenziale).
 */
export type PermissionBridge = (
  req: AgentRequest,
  dir: string,
  token?: string,
  startProcess?: ProcessStarter,
  openProject?: ProjectOpener,
) => TurnPermissions;

/**
 * Collega un turno di claude ai permessi di Jeko:
 * - server MCP `jeko` con lo strumento `approve` come `--permission-prompt-tool`;
 * - hook PreToolUse (via `--settings`) che forza la richiesta quando una policy lo vuole.
 */
export function createPermissionBridge(opts: BridgeOptions): PermissionBridge {
  const mcp = nodeScript(opts.scriptsDir, 'mcp');
  const hook = nodeScript(opts.scriptsDir, 'hook');

  return (req, dir, existing, startProcess, openProject) => {
    const { token, dispose } = opts.endpoint.register(
      async (tool, input) => {
        if (tool !== ASK_TOOL)
          return { approved: await req.authorize(claudeToolCall(tool, input)) };
        if (!req.askUser) return { approved: false, note: NO_QUESTIONS };
        return answerQuestions(input, req.askUser);
      },
      existing,
      startProcess,
      openProject,
    );
    const mcpConfig = join(dir, 'mcp.json');
    const settings = join(dir, 'settings.json');
    const [command, ...args] = mcp;
    writeFileSync(
      mcpConfig,
      JSON.stringify({
        mcpServers: {
          [MCP_SERVER_NAME]: {
            type: 'stdio',
            command,
            args,
            env: {
              [ENV.pipe]: opts.endpoint.path,
              [ENV.token]: token,
              ...(openProject && { [ENV.chat]: '1' }),
            },
          },
        },
      }),
    );
    writeFileSync(
      settings,
      JSON.stringify({
        hooks: {
          PreToolUse: [
            { matcher: '*', hooks: [{ type: 'command', command: commandLine(hook), timeout: 30 }] },
          ],
        },
      }),
    );
    const policy: HookPolicy = req.gates;
    return {
      token,
      input: {
        mcpConfig,
        settings,
        permissionPromptTool: PERMISSION_PROMPT_TOOL,
        env: { [ENV.policy]: JSON.stringify(policy) },
      },
      dispose,
    };
  };
}
