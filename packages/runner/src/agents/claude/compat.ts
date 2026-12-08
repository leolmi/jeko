import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Check } from '@jeko/shared';
import { run } from '../../spawn.js';
import { NON_INTERACTIVE_TOOLS } from './cli.js';

/**
 * Revisione delle regole qui sotto: cambiandole si alza, così la verifica si rifà anche con
 * la stessa versione di claude.
 */
export const COMPAT_REV = 1;

const TIMEOUT = 90_000;

/**
 * Opzioni della CLI che Jeko usa (turni, limiti, contesto). `--permission-prompt-tool` manca:
 * claude non la elenca nell'help.
 */
export const USED_FLAGS = [
  '--print',
  '--output-format',
  '--verbose',
  '--session-id',
  '--resume',
  '--fork-session',
  '--allowedTools',
  '--disallowedTools',
  '--effort',
  '--model',
  '--mcp-config',
  '--settings',
  '--add-dir',
  '--append-system-prompt',
  '--disable-slash-commands',
  '--tools',
  '--no-session-persistence',
] as const;

/** Opzioni usate da Jeko che l'help di claude non elenca più. */
export function missingFlags(help: string): string[] {
  return USED_FLAGS.filter((f) => !new RegExp(`${f}(?![\\w-])`).test(help));
}

type Kind = 'string' | 'number' | 'boolean' | 'array' | 'object';

/**
 * Campo letto da Jeko: percorso a punti, con `[]` per ogni elemento di un array e `*` per
 * ogni valore di un oggetto.
 */
interface Field {
  path: string;
  kind: Kind;
}

/** Messaggio dello stream-json che Jeko legge, con i campi che usa. */
interface MessageSpec {
  id: string;
  match: (m: Record<string, unknown>) => boolean;
  /** Arriva sempre in un turno riuscito (`rate_limit_event` solo con l'abbonamento). */
  required: boolean;
  fields: Field[];
}

const f = (path: string, kind: Kind): Field => ({ path, kind });

/** Ciò che leggono `parseInit`, `parseStream`, `parseUsage`, `parseActivity` e `parseLimits`. */
export const STREAM_SPECS: readonly MessageSpec[] = [
  {
    id: 'system/init',
    match: (m) => m['type'] === 'system' && m['subtype'] === 'init',
    required: true,
    fields: [
      f('model', 'string'),
      f('tools', 'array'),
      f('mcp_servers', 'array'),
      f('mcp_servers.[].name', 'string'),
      f('plugins', 'array'),
      f('plugins.[].source', 'string'),
      f('skills', 'array'),
    ],
  },
  {
    id: 'assistant',
    match: (m) => m['type'] === 'assistant',
    required: true,
    fields: [f('message.content', 'array'), f('message.content.[].type', 'string')],
  },
  {
    id: 'result',
    match: (m) => m['type'] === 'result',
    required: true,
    fields: [
      f('is_error', 'boolean'),
      f('result', 'string'),
      f('session_id', 'string'),
      f('duration_ms', 'number'),
      f('total_cost_usd', 'number'),
      f('usage.input_tokens', 'number'),
      f('usage.output_tokens', 'number'),
      f('usage.cache_read_input_tokens', 'number'),
      f('usage.cache_creation_input_tokens', 'number'),
    ],
  },
  {
    id: 'rate_limit_event',
    match: (m) => m['type'] === 'rate_limit_event',
    required: false,
    fields: [
      f('rate_limit_info.unifiedWindows', 'object'),
      f('rate_limit_info.unifiedWindows.*.utilization', 'number'),
      f('rate_limit_info.unifiedWindows.*.resetsAt', 'number'),
    ],
  },
];

const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

/** Valori al percorso; `undefined` dove il percorso si interrompe. */
function valuesAt(v: unknown, segs: string[]): unknown[] {
  if (!segs.length) return [v];
  const [seg, ...rest] = segs as [string, ...string[]];
  if (seg === '[]') return Array.isArray(v) ? v.flatMap((x) => valuesAt(x, rest)) : [undefined];
  if (seg === '*')
    return isObject(v) ? Object.values(v).flatMap((x) => valuesAt(x, rest)) : [undefined];
  return isObject(v) ? valuesAt(v[seg], rest) : [undefined];
}

const kindOf = (v: unknown): Kind | 'assente' | 'null' =>
  v === undefined
    ? 'assente'
    : v === null
      ? 'null'
      : Array.isArray(v)
        ? 'array'
        : (typeof v as Kind);

/** Righe JSON dello stream (le altre si saltano). */
export function streamMessages(stdout: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const m: unknown = JSON.parse(line);
      if (isObject(m)) out.push(m);
    } catch {
      /* riga non JSON */
    }
  }
  return out;
}

/** Differenze fra lo stream-json di un turno e ciò che Jeko legge; [] se è tutto come atteso. */
export function streamProblems(messages: readonly Record<string, unknown>[]): string[] {
  const problems = new Set<string>();
  for (const spec of STREAM_SPECS) {
    const found = messages.filter(spec.match);
    if (!found.length && spec.required) problems.add(`messaggio ${spec.id} assente`);
    for (const m of found)
      for (const field of spec.fields) {
        const bad = valuesAt(m, field.path.split('.'))
          .map(kindOf)
          .find((k) => k !== field.kind);
        if (bad) problems.add(`${spec.id}: ${field.path} ${bad}, atteso ${field.kind}`);
      }
  }
  return [...problems];
}

/** Esito salvato: si rifà solo con un'altra versione di claude (o di {@link COMPAT_REV}). */
interface Saved {
  key: string;
  problems: string[];
}

function readSaved(file: string): Saved | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Saved;
  } catch {
    return null;
  }
}

const toCheck = (version: string, problems: readonly string[]): Check => ({
  id: 'claude.compat',
  ok: !problems.length,
  severity: 'warn',
  detail: problems.length ? `${version}: ${problems.join('; ')}` : version,
});

/** Verifiche in corso per chiave: due richieste insieme fanno un solo turno di prova. */
const pending = new Map<string, Promise<Check | null>>();

/**
 * Compatibilità di Jeko con questa versione di claude: le opzioni nell'help e un turno di prova
 * minimo (haiku, senza strumenti né sessione salvata) con lo stream-json confrontato con ciò che
 * Jeko legge. Una volta per versione: l'esito resta in `file`. Null se non si è potuto
 * verificare (niente rete, niente accesso…): si riprova al prossimo avvio.
 */
export function claudeCompat(
  claude: string[],
  version: string,
  opts: { file: string; env?: NodeJS.ProcessEnv },
): Promise<Check | null> {
  const key = `${version}#${COMPAT_REV}`;
  const saved = readSaved(opts.file);
  if (saved?.key === key) return Promise.resolve(toCheck(version, saved.problems));
  const inFlight = pending.get(key);
  if (inFlight) return inFlight;
  const p = verify(claude, opts.env)
    .then((problems) => {
      if (!problems) return null;
      mkdirSync(dirname(opts.file), { recursive: true });
      writeFileSync(opts.file, JSON.stringify({ key, problems } satisfies Saved));
      return toCheck(version, problems);
    })
    .finally(() => pending.delete(key));
  pending.set(key, p);
  return p;
}

/** Problemi trovati; null se la prova non dice nulla (claude non ha lavorato). */
async function verify(claude: string[], env?: NodeJS.ProcessEnv): Promise<string[] | null> {
  const cwd = mkdtempSync(join(tmpdir(), 'jeko-compat-'));
  try {
    const probe = await run(
      [
        ...claude,
        '-p',
        '--output-format',
        'stream-json',
        '--verbose',
        '--model',
        'haiku',
        '--tools',
        '',
        '--no-session-persistence',
        '--session-id',
        randomUUID(),
        '--append-system-prompt',
        'Rispondi solo: ok',
        '--disallowedTools',
        NON_INTERACTIVE_TOOLS.join(','),
      ],
      { cwd, stdin: 'ok', timeout: TIMEOUT, windowsHide: true, ...(env && { env }) },
    );
    const messages = streamMessages(probe.stdout);
    if (!messages.length) {
      // Argomenti rifiutati: è un problema di compatibilità; altro (rete, accesso) non si sa.
      const err = probe.stderr.trim().split(/\r?\n/)[0] ?? '';
      return /unknown option|unexpected argument|invalid/i.test(err)
        ? [`claude rifiuta gli argomenti: ${err}`]
        : null;
    }
    // Turno fallito (accesso, limite d'uso…): lo stream non è completo, non dice nulla.
    if (messages.some((m) => m['type'] === 'result' && m['is_error'] === true)) return null;
    const help = await run([...claude, '--help'], {
      timeout: 15_000,
      windowsHide: true,
      ...(env && { env }),
    });
    const flags =
      help.code === 0 ? missingFlags(help.stdout).map((f) => `opzione ${f} assente`) : [];
    return [...flags, ...streamProblems(messages)];
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
