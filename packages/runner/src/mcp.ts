import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import {
  CHECK_UPDATE_TOOL_NAME,
  ENV,
  INSTALL_UPDATE_TOOL_NAME,
  MCP_SERVER_NAME,
  MCP_TOOL_NAME,
  NEW_SESSION_TOOL_NAME,
  OPEN_PROJECT_TOOL_NAME,
  OPEN_WITH_TOOL_NAME,
  PROCESS_TOOL_NAME,
  type OpenWithResponse,
  type UpdateResponse,
} from './permissions/protocol.js';
import {
  requestDecision,
  requestOpenWith,
  requestProcess,
  requestProject,
  requestRenew,
  requestUpdate,
  type RequestOptions,
} from './permissions/request.js';

const CHECK_UPDATE_DESCRIPTION =
  "Controlla se c'è una nuova versione di Jeko (l'app in cui gira questa chat). Restituisce " +
  'la versione installata, l’ultima pubblicata e le sue note. Non installa nulla.';

const INSTALL_UPDATE_DESCRIPTION =
  'Installa la nuova versione di Jeko, se c’è: la scarica e la mette al posto di quella ' +
  'attuale; alla fine di questo turno Jeko si chiude e si riapre da solo (si interrompono ' +
  'anche finestre e chat aperte). Usalo solo se l’utente ha chiesto di aggiornare e ha dato il ' +
  'consenso a chiudere e riavviare Jeko; se non è chiaro, chiediglielo prima.';

/** Testo per claude dell'esito di un controllo o di un'installazione. */
export function updateText(r: UpdateResponse): string {
  if (r.installed)
    return (
      `Installata la versione ${r.latest} (prima ${r.current}). Jeko si chiude e si riapre ` +
      'alla fine di questo turno: rispondi con una riga, senza altri strumenti.'
    );
  if (!r.latest) return `Versione installata ${r.current}; nessuna release pubblicata trovata.`;
  if (!r.available)
    return `Jeko è aggiornato: versione ${r.current} (ultima pubblicata ${r.latest}).`;
  return (
    `C'è una nuova versione: ${r.latest} (installata ${r.current}).` +
    (r.notes ? `\nNote della versione:\n${r.notes}` : '')
  );
}

const OPEN_PROJECT_DESCRIPTION =
  "Chat essenziale di Jeko: passa il lavoro al progetto scelto dall'utente. Jeko registra il " +
  'progetto se è nuovo (la cartella deve esistere) e apre un task nella sua cartella con la ' +
  'richiesta data, diretto o con il workflow indicato; questa chat si chiude. Usalo anche quando, lavorando a un progetto, ' +
  "l'utente chiede esplicitamente di passare a un altro.";

const NEW_SESSION_DESCRIPTION =
  "Chat essenziale di Jeko: nuova sessione sullo stesso progetto. Usalo quando l'utente chiede " +
  'di passare a una nuova sessione (anche a parole, es. «nuova sessione», «ripartiamo da ' +
  'zero»). Jeko azzera la chat e apre un task nella cartella del progetto: senza `message` ' +
  "aspetta il messaggio dell'utente, con `message` parte subito da quello. Questa sessione si " +
  'chiude a fine turno. Dopo rispondi con una sola riga.';

const OPEN_WITH_DESCRIPTION =
  'Chat essenziale di Jeko: apre sul PC la cartella del progetto di questo task con un ' +
  'terminale (PowerShell, cmd, Bash…), un IDE (VS Code…) o Esplora risorse (Finder sul Mac), in ' +
  "una finestra dell'utente. Usalo quando l'utente chiede di aprire una console, un terminale, " +
  'una shell, un editor o la cartella sul ' +
  'progetto. Senza `program`, o se non si trova, restituisce i programmi installati: scegli ' +
  'quello giusto e richiamalo, o chiedi all’utente se non è chiaro. Non serve per eseguire ' +
  'comandi: quello che si scrive nella finestra non passa da Jeko.';

const KIND_TEXT = { files: 'gestore dei file', terminal: 'terminale', ide: 'IDE' } as const;

/** Testo per claude dell'esito di `open_with`. */
export function openWithText(r: OpenWithResponse, program?: string): string {
  const list = r.programs.length
    ? r.programs.map((p) => `- ${p.id}: ${p.label} (${KIND_TEXT[p.kind]})`).join('\n')
    : '(nessuno)';
  if (r.opened) return `Aperto ${r.opened} nella cartella ${r.cwd}.`;
  const head = program?.trim()
    ? `Nessun programma installato corrisponde a «${program}».`
    : `Programmi con cui aprire ${r.cwd}:`;
  return `${head}\n${program?.trim() ? 'Installati:\n' : ''}${list}`;
}

const PROCESS_DESCRIPTION =
  'Avvia un processo che deve restare attivo dopo la fine del turno (server di sviluppo, ' +
  'watcher e simili). Lo avvia Jeko, staccato da questa sessione, con uscita su un file di ' +
  'log; Jeko lo chiude quando il task viene chiuso. Il comando passa alla shell di sistema ' +
  '(cmd.exe su Windows, sh altrove). Restituisce PID, file di log, se è ancora attivo dopo ' +
  'qualche secondo e le ultime righe del log. Usalo al posto di run_in_background, ' +
  'Start-Process, nohup e simili.';

/**
 * Server MCP di Jeko, avviato da claude (stdio) per un turno. Il suo strumento `approve`
 * è il `--permission-prompt-tool`: ogni richiesta di permesso va al runner. `start_process`
 * fa avviare al runner i processi che devono sopravvivere al turno.
 */
export function createMcpServer(
  approval: RequestOptions,
  opts: { chat?: boolean } = {},
): McpServer {
  const server = new McpServer({ name: MCP_SERVER_NAME, version: '0.1.0' });

  server.registerTool(
    MCP_TOOL_NAME,
    {
      description: 'Decide le richieste di permesso di Claude Code tramite Jeko.',
      inputSchema: {
        tool_name: z.string(),
        input: z.record(z.string(), z.unknown()),
        tool_use_id: z.string().optional(),
      },
    },
    async ({ tool_name, input }) => {
      const decision = await requestDecision(approval, tool_name, input);
      return { content: [{ type: 'text', text: JSON.stringify(decision) }] };
    },
  );

  server.registerTool(
    PROCESS_TOOL_NAME,
    {
      description: PROCESS_DESCRIPTION,
      inputSchema: {
        command: z.string().min(1).describe('Riga di comando da eseguire'),
        cwd: z.string().optional().describe('Cartella di lavoro (predefinita: quella del task)'),
      },
    },
    async ({ command, cwd }) => {
      try {
        const p = await requestProcess(approval, { command, ...(cwd !== undefined && { cwd }) });
        const state = p.running
          ? 'attivo'
          : `uscito subito (codice ${p.exitCode ?? 'sconosciuto'})`;
        const text =
          `PID ${p.pid}, ${state}\nLog: ${p.log}` +
          (p.output ? `\nUltime righe del log:\n${p.output}` : '\nLog ancora vuoto.');
        return { content: [{ type: 'text', text }], isError: !p.running };
      } catch (e) {
        const text = `Avvio non riuscito: ${e instanceof Error ? e.message : String(e)}`;
        return { content: [{ type: 'text', text }], isError: true };
      }
    },
  );

  if (opts.chat) {
    const update = (install: boolean) => async () => {
      try {
        const r = await requestUpdate(approval, { install });
        return { content: [{ type: 'text' as const, text: updateText(r) }] };
      } catch (e) {
        const text = `Non riuscito: ${e instanceof Error ? e.message : String(e)}`;
        return { content: [{ type: 'text' as const, text }], isError: true };
      }
    };
    server.registerTool(
      CHECK_UPDATE_TOOL_NAME,
      { description: CHECK_UPDATE_DESCRIPTION, inputSchema: {} },
      update(false),
    );
    server.registerTool(
      INSTALL_UPDATE_TOOL_NAME,
      { description: INSTALL_UPDATE_DESCRIPTION, inputSchema: {} },
      update(true),
    );
  }

  if (opts.chat)
    server.registerTool(
      OPEN_PROJECT_TOOL_NAME,
      {
        description: OPEN_PROJECT_DESCRIPTION,
        inputSchema: {
          path: z.string().min(1).describe('Cartella del progetto, percorso assoluto'),
          name: z.string().optional().describe('Nome del progetto (per uno nuovo)'),
          request: z
            .string()
            .min(1)
            .describe("Cosa vuole fare l'utente, completo: chi lo riceve non vede questa chat"),
          workflow: z
            .string()
            .optional()
            .describe(
              "Workflow di Jeko con cui svolgere la richiesta (nome esatto), solo se l'utente lo " +
                'chiede; senza, un task diretto',
            ),
        },
      },
      async ({ path, name, request, workflow }) => {
        try {
          const r = await requestProject(approval, {
            path,
            request,
            ...(name !== undefined && { name }),
            ...(workflow !== undefined && { workflow }),
          });
          const text =
            `Lavoro passato al progetto ${r.project}` +
            (workflow ? ` con il workflow ${workflow}` : '') +
            ': continua in un nuovo task nella sua ' +
            'cartella, questa chat si chiude.' +
            (r.queued ? ' Il task parte quando si chiude quello già aperto nel progetto.' : '');
          return { content: [{ type: 'text', text }] };
        } catch (e) {
          const text = `Non riuscito: ${e instanceof Error ? e.message : String(e)}`;
          return { content: [{ type: 'text', text }], isError: true };
        }
      },
    );

  if (opts.chat)
    server.registerTool(
      NEW_SESSION_TOOL_NAME,
      {
        description: NEW_SESSION_DESCRIPTION,
        inputSchema: {
          message: z
            .string()
            .optional()
            .describe(
              'Messaggio di continuazione (stato, cosa resta da fare, file chiave): la nuova ' +
                'sessione parte da qui e non vede questa chat',
            ),
        },
      },
      async ({ message }) => {
        try {
          const r = await requestRenew(approval, message?.trim() ? { message } : {});
          const text =
            `Nuova sessione aperta sul progetto ${r.project}: la chat riparte da lì, questa ` +
            'sessione si chiude.' +
            (r.queued ? ' Parte appena si chiude questo turno.' : '');
          return { content: [{ type: 'text', text }] };
        } catch (e) {
          const text = `Non riuscito: ${e instanceof Error ? e.message : String(e)}`;
          return { content: [{ type: 'text', text }], isError: true };
        }
      },
    );

  if (opts.chat)
    server.registerTool(
      OPEN_WITH_TOOL_NAME,
      {
        description: OPEN_WITH_DESCRIPTION,
        inputSchema: {
          program: z
            .string()
            .optional()
            .describe(
              'Programma da aprire: id o nome (es. "powershell", "cmd", "git-bash", "VS Code"); ' +
                'senza, elenca quelli installati',
            ),
        },
      },
      async ({ program }) => {
        try {
          const r = await requestOpenWith(approval, {
            ...(program !== undefined && { program }),
          });
          return { content: [{ type: 'text', text: openWithText(r, program) }] };
        } catch (e) {
          const text = `Non riuscito: ${e instanceof Error ? e.message : String(e)}`;
          return { content: [{ type: 'text', text }], isError: true };
        }
      },
    );

  return server;
}

export async function startMcpStdio(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const server = createMcpServer(
    { pipe: env[ENV.pipe] ?? '', token: env[ENV.token] ?? '' },
    { chat: env[ENV.chat] === '1' },
  );
  await server.connect(new StdioServerTransport());
}
