/**
 * Contratto locale tra il server MCP dei permessi (processo figlio di claude) e il runner.
 * Viaggia in HTTP su una named pipe (socket Unix fuori da Windows): nessuna porta aperta.
 *
 * Attesa lunga a tappe: il runner risponde `pending` dopo qualche secondo e il server MCP
 * ripete la stessa richiesta (stesso `requestId`), così nessun timeout HTTP la interrompe.
 */
export interface ApprovalRequest {
  /** Generato dal server MCP per ogni chiamata e ripetuto nei tentativi. */
  requestId: string;
  toolName: string;
  input: Record<string, unknown>;
}

/** Risposta nel formato atteso da `--permission-prompt-tool`. */
export type ClaudeDecision =
  | { behavior: 'allow'; updatedInput: Record<string, unknown> }
  | { behavior: 'deny'; message: string };

export type ApprovalResponse =
  { status: 'pending' } | { status: 'decided'; decision: ClaudeDecision };

/** Avvio di un processo che resta attivo dopo il turno (strumento `start_process`). */
export interface ProcessRequest {
  command: string;
  /** Cartella di lavoro; relativa a quella del turno. */
  cwd?: string;
}

export interface ProcessResponse {
  pid: number;
  log: string;
  /** Ancora vivo dopo qualche secondo dall'avvio. */
  running: boolean;
  exitCode?: number | null;
  /** Ultime righe del log. */
  output: string;
}

/** Chat essenziale: passa il lavoro a un progetto (strumento `open_project`). */
export interface ProjectRequest {
  /** Cartella del progetto, assoluta. */
  path: string;
  name?: string;
  /** Cosa vuole fare l'utente: la richiesta del task nel progetto. */
  request: string;
  /** Workflow con cui lavorare (nome); senza, un task diretto. */
  workflow?: string;
}

export interface ProjectResponse {
  runId: string;
  project: string;
  /** Il task aspetta che si liberi la cartella (c'è già un task aperto lì). */
  queued: boolean;
}

/** Chat essenziale: nuova sessione (strumento `new_session`). */
export interface RenewRequest {
  /** Messaggio di continuazione: primo messaggio della nuova sessione, che parte subito. */
  message?: string;
}

/** Chat essenziale: aggiornamento di Jeko (strumenti `check_update` e `install_update`). */
export interface UpdateRequest {
  /** Installa la nuova versione, se c'è; Jeko si riavvia a fine turno. */
  install: boolean;
}

export interface UpdateResponse {
  current: string;
  latest: string | null;
  available: boolean;
  /** Installata ora: Jeko si chiude e si riapre a fine turno. */
  installed: boolean;
  notes?: string;
}

/** Chat essenziale: apre la cartella del progetto con un terminale o un IDE (strumento `open_with`). */
export interface OpenWithRequest {
  /** Id o nome del programma; senza, solo l'elenco di quelli installati. */
  program?: string;
}

export interface OpenWithResponse {
  /** Nome del programma aperto; assente se non è stato indicato o non si trova. */
  opened?: string;
  /** Cartella in cui l'ha aperto. */
  cwd: string;
  /** Programmi installati con cui aprire la cartella. */
  programs: { id: string; label: string; kind: 'files' | 'terminal' | 'ide' }[];
}

export const APPROVAL_PATH = '/approval';
export const OPEN_WITH_PATH = '/open-with';
export const PROCESS_PATH = '/process';
export const PROJECT_PATH = '/project';
export const UPDATE_PATH = '/update';
export const RENEW_PATH = '/renew';
export const MCP_SERVER_NAME = 'jeko';
export const MCP_TOOL_NAME = 'approve';
export const PROCESS_TOOL_NAME = 'start_process';
export const OPEN_PROJECT_TOOL_NAME = 'open_project';
export const CHECK_UPDATE_TOOL_NAME = 'check_update';
export const INSTALL_UPDATE_TOOL_NAME = 'install_update';
export const NEW_SESSION_TOOL_NAME = 'new_session';
export const OPEN_WITH_TOOL_NAME = 'open_with';
export const PERMISSION_PROMPT_TOOL = `mcp__${MCP_SERVER_NAME}__${MCP_TOOL_NAME}`;
export const START_PROCESS_TOOL = `mcp__${MCP_SERVER_NAME}__${PROCESS_TOOL_NAME}`;
/** Strumento con cui claude fa domande all'utente: passa sempre da Jeko. */
export const ASK_TOOL = 'AskUserQuestion';

/** Variabili d'ambiente con cui il runner configura server MCP e hook di un turno. */
export const ENV = {
  pipe: 'JEKO_APPROVAL_PIPE',
  token: 'JEKO_APPROVAL_TOKEN',
  policy: 'JEKO_POLICY',
  /** Turno della chat essenziale: il server MCP offre `open_project` e gli aggiornamenti. */
  chat: 'JEKO_CHAT',
} as const;
