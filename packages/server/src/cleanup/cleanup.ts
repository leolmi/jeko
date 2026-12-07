import { execFile } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { open, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import {
  FINAL_STATUSES,
  folderKey,
  type CleanupItem,
  type CleanupReport,
  type CleanupResult,
  type Project,
  type RunSummary,
} from '@jeko/shared';
import type { ProjectStore } from '../projects/store.js';
import type { RunStore } from '../runs/store.js';

const DAY = 24 * 60 * 60 * 1000;
/** Il registro in uso: gli altri file della cartella sono copie vecchie. */
const CURRENT_LOG = 'jeko.log';
/** Cartella della memoria di claude dentro le sessioni di un progetto: non si tocca. */
const MEMORY = 'memory';
/** Quanto leggere di ogni sessione per trovare la cartella in cui lavorava. */
const HEAD_BYTES = 64 * 1024;

export interface CleanupOptions {
  dataDir: string;
  projects: ProjectStore;
  runs: RunStore;
  /** Sessioni di claude: `~/.claude/projects` (o `CLAUDE_CONFIG_DIR/projects`). */
  claudeDir?: string | undefined;
  /** Registri di Jeko; di serie `<dati>/../logs`. */
  logsDir?: string | undefined;
  /** Task eliminati, da annunciare alle pagine aperte. */
  runsRemoved?: (ids: string[]) => void;
  now?: () => number;
}

/** Cartelle note, per nome codificato delle sessioni: progetto e percorso. */
type Folders = Map<string, { project: string | null; path: string }>;

/** Elemento trovato dall'analisi, con il modo di eliminarlo. */
interface Found {
  item: CleanupItem;
  remove: () => Promise<void>;
}

/** Cartella delle sessioni di claude di serie. */
export function defaultClaudeDir(): string {
  const base = process.env['CLAUDE_CONFIG_DIR'] || join(homedir(), '.claude');
  return join(base, 'projects');
}

/** Nome della cartella delle sessioni di claude per un percorso: ogni carattere non alfanumerico è `-`. */
export function sessionFolder(path: string): string {
  return path.replace(/[^a-zA-Z0-9]/g, '-');
}

/**
 * Dati superflui o ingombranti: si analizzano su richiesta e si eliminano uno a uno. Si elimina
 * solo ciò che una nuova analisi ritrova, mai un percorso arbitrario.
 */
export class Cleanup {
  private readonly claudeDir: string;
  private readonly logsDir: string;
  private readonly now: () => number;

  constructor(private readonly o: CleanupOptions) {
    this.claudeDir = o.claudeDir ?? defaultClaudeDir();
    this.logsDir = o.logsDir ?? join(o.dataDir, '..', 'logs');
    this.now = o.now ?? Date.now;
  }

  async scan(days: number): Promise<CleanupReport> {
    return { days, items: (await this.find(days)).map((f) => f.item) };
  }

  async remove(ids: string[], days: number): Promise<CleanupResult> {
    const found = new Map((await this.find(days)).map((f) => [f.item.id, f]));
    const result: CleanupResult = { removed: [], failed: [] };
    for (const id of ids) {
      const f = found.get(id);
      if (!f) {
        result.failed.push({ id, message: 'non più presente' });
        continue;
      }
      if (f.item.locked) {
        result.failed.push({ id, message: 'in uso' });
        continue;
      }
      try {
        await f.remove();
        result.removed.push(id);
      } catch (e) {
        result.failed.push({ id, message: e instanceof Error ? e.message : String(e) });
      }
    }
    return result;
  }

  private async find(days: number): Promise<Found[]> {
    const cutoff = this.now() - days * DAY;
    const projects = await this.o.projects.list();
    const git = await this.gitItems(projects);
    // Le cartelle dei worktree contano come cartelle del loro progetto (per le sessioni).
    const folders: Folders = new Map();
    for (const p of projects) folders.set(sessionFolder(p.path), { project: p.id, path: p.path });
    for (const { item } of git)
      if (item.kind === 'worktree' && item.path)
        folders.set(sessionFolder(item.path), { project: item.project, path: item.path });
    return [
      ...git,
      ...(await this.runItems(projects, cutoff)),
      ...(await this.sessionItems(projects, folders, cutoff)),
      ...(await this.logItems()),
    ];
  }

  // ---------- worktree e branch ----------

  private async gitItems(projects: Project[]): Promise<Found[]> {
    const out: Found[] = [];
    const seen = new Set<string>();
    for (const p of projects) {
      const key = folderKey(p.path);
      if (!key || seen.has(key) || !existsSync(p.path)) continue;
      seen.add(key);
      const list = await git(p.path, ['worktree', 'list', '--porcelain']).catch(() => null);
      if (list === null) continue;
      const [main, ...others] = parseWorktrees(list);
      if (!main) continue;
      const base = main.branch ?? main.head;
      for (const w of others) out.push(await this.worktree(p, w, base));
      out.push(...(await this.branches(p, main, others, base)));
    }
    return out;
  }

  private async worktree(p: Project, w: Worktree, base: string): Promise<Found> {
    const missing = !existsSync(w.path) || w.prunable;
    const ref = w.branch ?? w.head;
    const [dirty, merged, size] = missing
      ? [false, true, { bytes: 0, last: 0 }]
      : await Promise.all([
          git(w.path, ['status', '--porcelain'])
            .then((s) => s.trim() !== '')
            .catch(() => false),
          isAncestor(p.path, ref, base),
          dirSize(w.path),
        ]);
    const item: CleanupItem = {
      id: `worktree:${folderKey(w.path)}`,
      kind: 'worktree',
      project: p.id,
      path: w.path,
      ...(w.branch && { branch: w.branch }),
      bytes: size.bytes,
      ...(dirty && { dirty: true }),
      merged,
      ...(w.locked && { locked: true }),
      ...(missing && { missing: true }),
      ...(size.last && { lastUsed: new Date(size.last).toISOString() }),
    };
    return {
      item,
      remove: async () => {
        if (missing) {
          await git(p.path, ['worktree', 'prune']);
          return;
        }
        try {
          await git(p.path, ['worktree', 'remove', '--force', w.path]);
        } catch {
          // File bloccati o percorsi lunghi: si toglie la cartella a mano e poi la registrazione.
          rmSync(w.path, { recursive: true, force: true, maxRetries: 3 });
          await git(p.path, ['worktree', 'prune']);
        }
      },
    };
  }

  /** Branch locali fuori uso: non quella attiva né quelle di un worktree. */
  private async branches(
    p: Project,
    main: Worktree,
    others: Worktree[],
    base: string,
  ): Promise<Found[]> {
    const used = new Set([main, ...others].map((w) => w.branch).filter(Boolean));
    const refs = await git(p.path, [
      'for-each-ref',
      'refs/heads',
      '--format=%(refname:short)%09%(committerdate:iso-strict)',
    ]).catch(() => '');
    const out: Found[] = [];
    for (const line of refs.split('\n')) {
      const [name, date] = line.trim().split('\t');
      if (!name || used.has(name)) continue;
      const merged = await isAncestor(p.path, name, base);
      out.push({
        item: {
          id: `branch:${folderKey(p.path)}:${name}`,
          kind: 'branch',
          project: p.id,
          branch: name,
          bytes: 0,
          merged,
          ...(date && { lastUsed: new Date(date).toISOString() }),
        },
        remove: async () => {
          await git(p.path, ['branch', merged ? '-d' : '-D', name]);
        },
      });
    }
    return out;
  }

  // ---------- task chiusi ----------

  private async runItems(projects: Project[], cutoff: number): Promise<Found[]> {
    const byFolder = new Map(projects.map((p) => [folderKey(p.path), p.id]));
    const groups = new Map<string | null, RunSummary[]>();
    for (const r of await this.o.runs.list(Number.POSITIVE_INFINITY)) {
      if (!FINAL_STATUSES.includes(r.status) || Date.parse(r.updatedAt) >= cutoff) continue;
      const project = byFolder.get(folderKey(r.cwd)) ?? null;
      groups.set(project, [...(groups.get(project) ?? []), r]);
    }
    const out: Found[] = [];
    for (const [project, list] of groups) {
      let bytes = 0;
      for (const r of list) bytes += (await dirSize(this.o.runs.dirOf(r.id))).bytes;
      const last = Math.max(...list.map((r) => Date.parse(r.updatedAt)));
      const ids = list.map((r) => r.id);
      out.push({
        item: {
          id: `runs:${project ?? 'other'}`,
          kind: 'runs',
          project,
          bytes,
          count: list.length,
          lastUsed: new Date(last).toISOString(),
        },
        remove: async () => {
          const removed = await this.o.runs.remove(ids);
          this.o.runsRemoved?.(removed);
        },
      });
    }
    return out;
  }

  // ---------- sessioni di claude ----------

  private async sessionItems(
    projects: Project[],
    folders: Folders,
    cutoff: number,
  ): Promise<Found[]> {
    const entries = await readdir(this.claudeDir, { withFileTypes: true }).catch(() => []);
    const out: Found[] = [];
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const dir = join(this.claudeDir, e.name);
      const files = await sessionFiles(dir);
      const known = folders.get(e.name);
      const path = known?.path ?? (await sessionPath(dir, files)) ?? (await decodeFolder(e.name));
      const project = known ? known.project : projectOf(path, projects);
      if (path && existsSync(path)) {
        // Cartella che c'è ancora: solo le sessioni vecchie (e i loro file accanto).
        const old = files.filter((f) => f.mtime < cutoff);
        if (!old.length) continue;
        let bytes = 0;
        for (const f of old) bytes += f.size + (await dirSize(join(dir, f.id))).bytes;
        out.push({
          item: {
            id: `sessions:${e.name}`,
            kind: 'sessions',
            project,
            path,
            bytes,
            count: old.length,
            lastUsed: new Date(Math.max(...old.map((f) => f.mtime))).toISOString(),
          },
          remove: async () => {
            for (const f of old) {
              rmSync(join(dir, `${f.id}.jsonl`), { force: true });
              rmSync(join(dir, f.id), { recursive: true, force: true });
            }
          },
        });
        continue;
      }
      // Cartella sparita (o non riconosciuta e ferma da tempo): via tutte le sessioni.
      const size = await dirSize(dir);
      if (!path && size.last >= cutoff) continue;
      out.push({
        item: {
          id: `sessions:${e.name}`,
          kind: 'sessions',
          project,
          ...(path && { path }),
          bytes: size.bytes,
          count: files.length,
          missing: true,
          ...(size.last && { lastUsed: new Date(size.last).toISOString() }),
        },
        remove: async () => {
          rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
        },
      });
    }
    return out;
  }

  // ---------- registri ----------

  private async logItems(): Promise<Found[]> {
    const entries = await readdir(this.logsDir, { withFileTypes: true }).catch(() => []);
    const out: Found[] = [];
    for (const e of entries) {
      if (!e.isFile() || e.name === CURRENT_LOG) continue;
      const path = join(this.logsDir, e.name);
      const s = await stat(path);
      out.push({
        item: {
          id: `log:${e.name}`,
          kind: 'log',
          project: null,
          path,
          bytes: s.size,
          lastUsed: s.mtime.toISOString(),
        },
        remove: async () => rmSync(path, { force: true }),
      });
    }
    return out;
  }
}

// ---------- aiuti ----------

interface Worktree {
  path: string;
  head: string;
  branch?: string;
  locked: boolean;
  prunable: boolean;
}

/** Legge `git worktree list --porcelain`: il primo è la cartella principale. */
export function parseWorktrees(text: string): Worktree[] {
  const out: Worktree[] = [];
  for (const block of text.replace(/\r/g, '').split(/\n\n+/)) {
    const w: Worktree = { path: '', head: '', locked: false, prunable: false };
    for (const line of block.split('\n')) {
      const [key, ...rest] = line.split(' ');
      const value = rest.join(' ');
      if (key === 'worktree') w.path = value;
      else if (key === 'HEAD') w.head = value;
      else if (key === 'branch') w.branch = value.replace(/^refs\/heads\//, '');
      else if (key === 'locked') w.locked = true;
      else if (key === 'prunable') w.prunable = true;
    }
    if (w.path)
      out.push({ ...w, path: w.path.replace(/\//g, process.platform === 'win32' ? '\\' : '/') });
  }
  return out;
}

function git(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      { cwd, windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: 60_000 },
      (err, stdout, stderr) =>
        err ? reject(new Error(stderr.trim() || err.message)) : resolve(stdout),
    );
  });
}

/** `ref` è già tutta dentro `base` (nessun commit andrebbe perso). */
async function isAncestor(cwd: string, ref: string, base: string): Promise<boolean> {
  if (!ref || !base) return false;
  return git(cwd, ['merge-base', '--is-ancestor', ref, base]).then(
    () => true,
    () => false,
  );
}

/** Spazio occupato e modifica più recente; i collegamenti (junction, symlink) non si seguono. */
export async function dirSize(dir: string): Promise<{ bytes: number; last: number }> {
  let bytes = 0;
  let last = 0;
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop()!;
    const entries = await readdir(d, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      const p = join(d, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        stack.push(p);
        continue;
      }
      const s = await stat(p).catch(() => null);
      if (!s) continue;
      bytes += s.size;
      last = Math.max(last, s.mtimeMs);
    }
  }
  return { bytes, last };
}

interface SessionFile {
  id: string;
  size: number;
  mtime: number;
}

/** Sessioni (`<id>.jsonl`) di una cartella, la più recente prima; la memoria resta fuori. */
async function sessionFiles(dir: string): Promise<SessionFile[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const out: SessionFile[] = [];
  for (const e of entries) {
    if (!e.isFile() || !e.name.endsWith('.jsonl')) continue;
    const id = basename(e.name, '.jsonl');
    if (id === MEMORY) continue;
    const s = await stat(join(dir, e.name)).catch(() => null);
    if (s) out.push({ id, size: s.size, mtime: s.mtimeMs });
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

/**
 * Cartella a cui appartengono le sessioni: la `cwd` scritta nelle sessioni che, codificata, dà
 * il nome della cartella. Null se nessuna.
 */
async function sessionPath(dir: string, files: SessionFile[]): Promise<string | null> {
  const name = basename(dir);
  for (const f of files.slice(0, 20)) {
    const head = await readHead(join(dir, `${f.id}.jsonl`), HEAD_BYTES);
    for (const m of head.matchAll(/"cwd":"((?:[^"\\]|\\.)*)"/g)) {
      let cwd: string;
      try {
        cwd = JSON.parse(`"${m[1]}"`) as string;
      } catch {
        continue;
      }
      if (sessionFolder(cwd) === name) return cwd;
    }
  }
  return null;
}

/**
 * Cartella esistente il cui nome codificato è `name`, cercata scendendo dalla radice (`C--…` su
 * Windows, `-…` altrove); null se non c'è. Serve quando le sessioni non dicono la cartella.
 */
export async function decodeFolder(name: string, depth = 12): Promise<string | null> {
  const drive = /^([a-zA-Z])--(.*)$/.exec(name);
  if (drive) return walk(`${drive[1]}:\\`, drive[2]!, depth);
  return name.startsWith('-') ? walk('/', name.slice(1), depth) : null;

  async function walk(dir: string, rest: string, left: number): Promise<string | null> {
    if (left <= 0) return null;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const code = sessionFolder(e.name);
      if (rest === code) return join(dir, e.name);
      if (!rest.startsWith(`${code}-`)) continue;
      const found = await walk(join(dir, e.name), rest.slice(code.length + 1), left - 1);
      if (found) return found;
    }
    return null;
  }
}

/** Progetto che contiene la cartella (anche una sua sottocartella). */
function projectOf(path: string | null, projects: Project[]): string | null {
  const key = folderKey(path);
  if (!key) return null;
  return (
    projects.find((p) => {
      const k = folderKey(p.path);
      return k && (key === k || key.startsWith(`${k}/`));
    })?.id ?? null
  );
}

async function readHead(file: string, bytes: number): Promise<string> {
  const h = await open(file, 'r').catch(() => null);
  if (!h) return '';
  try {
    const buf = Buffer.alloc(bytes);
    const { bytesRead } = await h.read(buf, 0, bytes, 0);
    return buf.subarray(0, bytesRead).toString('utf8');
  } finally {
    await h.close();
  }
}
