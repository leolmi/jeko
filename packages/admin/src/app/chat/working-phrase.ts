import type { RunDetail } from '@jeko/shared';
import type { I18nKey } from '../core/i18n';

type DoingKey = Extract<I18nKey, `chat.doing.${string}`>;

/** Le frasi di attesa della chat: un'unica traduzione con le frasi separate da `|`. */
export function workingPhrases(text: string): string[] {
  const list = text
    .split('|')
    .map((s) => s.trim())
    .filter(Boolean);
  return list.length ? list : [text];
}

/** Indice a caso di una frase fra `count`, diverso da `previous` se ce n'è più d'una. */
export function nextPhrase(count: number, previous: number, random = Math.random): number {
  if (count <= 1) return 0;
  if (previous < 0 || previous >= count) return Math.floor(random() * count);
  const i = Math.floor(random() * (count - 1));
  return i >= previous ? i + 1 : i;
}

/** Cosa sta facendo claude: chiave della traduzione (`chat.doing.*`) e oggetto dell'azione. */
export interface Doing {
  key: DoingKey;
  what: string;
  tool: string;
}

const MAX_WHAT = 60;

/** Chiave della frase per ogni strumento noto; gli altri usano `chat.doing.tool`. */
const TOOL_KEYS: Record<string, string> = {
  Read: 'read',
  NotebookRead: 'read',
  Edit: 'edit',
  MultiEdit: 'edit',
  NotebookEdit: 'edit',
  Write: 'write',
  Bash: 'run',
  PowerShell: 'run',
  Grep: 'search',
  Glob: 'find',
  WebFetch: 'fetch',
  WebSearch: 'web',
  Agent: 'agent',
  Task: 'agent',
  TodoWrite: 'todo',
  Skill: 'skill',
};

const FILE_TOOLS = new Set(['read', 'edit', 'write']);

function clip(s: string): string {
  return s.length > MAX_WHAT ? `${s.slice(0, MAX_WHAT - 1)}…` : s;
}

/** Nome del file di un percorso (con `/` o `\`). */
function base(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}

/**
 * L'azione in corso: l'ultimo strumento usato da claude nel passo ancora aperto, se dopo non ha
 * scritto testo (allora sta ragionando e valgono le frasi di attesa).
 */
export function currentDoing(run: RunDetail | null | undefined): Doing | null {
  if (!run) return null;
  for (let i = run.events.length - 1; i >= 0; i--) {
    const e = run.events[i]!.event;
    if (e.type === 'step.finished' || e.type === 'step.skipped') return null;
    if (e.type !== 'agent.activity') continue;
    if (e.kind !== 'tool' || !e.tool) return null;
    const name = e.tool.startsWith('mcp__') ? (e.tool.split('__').at(-1) ?? e.tool) : e.tool;
    const key = TOOL_KEYS[name] ?? 'tool';
    const text = e.text.trim();
    const what = clip(FILE_TOOLS.has(key) ? base(text) : text);
    // Senza oggetto la frase non dice nulla (tranne la lista dei passi, che non ne ha).
    if (!what && key !== 'todo') return null;
    return { key: `chat.doing.${key}` as DoingKey, what, tool: name };
  }
  return null;
}
