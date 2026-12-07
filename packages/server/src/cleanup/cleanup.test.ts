import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ProjectStore } from '../projects/store.js';
import { RunStore } from '../runs/store.js';
import { Cleanup, decodeFolder, parseWorktrees, sessionFolder } from './cleanup.js';

const DAY = 24 * 60 * 60 * 1000;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
}

/** Repository con un commit, un worktree con modifiche e due branch (una unita, una no). */
function repo(root: string): string {
  const dir = join(root, 'progetto');
  mkdirSync(dir);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'config', 'user.name', 'test');
  writeFileSync(join(dir, 'a.txt'), 'a');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'primo');
  git(dir, 'branch', 'unita');
  git(dir, 'checkout', '-q', '-b', 'nuova');
  writeFileSync(join(dir, 'b.txt'), 'b');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'secondo');
  git(dir, 'checkout', '-q', 'main');
  git(dir, 'worktree', 'add', '-q', join(root, 'wt'), '-b', 'wt-branch');
  writeFileSync(join(root, 'wt', 'c.txt'), 'non salvato');
  return dir;
}

async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'jeko-cleanup-'));
  const data = join(root, 'data');
  const claude = join(root, 'claude');
  const logs = join(root, 'logs');
  mkdirSync(data);
  const path = repo(root);
  const projects = new ProjectStore(data);
  const p = (await projects.add({ name: 'Progetto', path }))!;
  const runs = new RunStore(data);
  const now = Date.now() + 60 * DAY;
  const removed: string[] = [];
  const cleanup = new Cleanup({
    dataDir: data,
    projects,
    runs,
    claudeDir: claude,
    logsDir: logs,
    runsRemoved: (ids) => removed.push(...ids),
    now: () => now,
  });
  return { root, claude, logs, path, p, runs, cleanup, removed, now };
}

describe('pulizia', () => {
  it('legge l’elenco dei worktree di git', () => {
    const list = parseWorktrees(
      'worktree C:/a\nHEAD 1\nbranch refs/heads/main\n\nworktree C:/b\nHEAD 2\ndetached\nlocked\n',
    );
    expect(list).toHaveLength(2);
    expect(list[0]!.branch).toBe('main');
    expect(list[1]).toMatchObject({ head: '2', locked: true });
    expect(list[1]!.branch).toBeUndefined();
  });

  it('codifica il nome della cartella delle sessioni come claude', () => {
    expect(sessionFolder('C:\\Leo\\sviluppo\\jeko')).toBe('C--Leo-sviluppo-jeko');
  });

  it('trova worktree e branch, con modifiche e unione', async () => {
    const { cleanup, p } = await setup();
    const { items } = await cleanup.scan(30);
    const wt = items.find((i) => i.kind === 'worktree');
    expect(wt).toMatchObject({ project: p.id, branch: 'wt-branch', dirty: true, merged: true });
    expect(wt!.bytes).toBeGreaterThan(0);
    const branches = Object.fromEntries(
      items.filter((i) => i.kind === 'branch').map((i) => [i.branch, i.merged]),
    );
    // main è quella attiva e wt-branch è del worktree: non compaiono.
    expect(branches).toEqual({ unita: true, nuova: false });
  });

  it('elimina un worktree e una branch non unita', async () => {
    const { cleanup, root, path } = await setup();
    const { items } = await cleanup.scan(30);
    const ids = items
      .filter((i) => i.kind === 'worktree' || (i.kind === 'branch' && i.branch === 'nuova'))
      .map((i) => i.id);
    const result = await cleanup.remove([...ids, 'worktree:sconosciuto'], 30);
    expect(result.removed).toEqual(ids);
    expect(result.failed.map((f) => f.id)).toEqual(['worktree:sconosciuto']);
    expect(existsSync(join(root, 'wt'))).toBe(false);
    expect(git(path, 'branch', '--list', 'nuova').trim()).toBe('');
  });

  it('raggruppa per progetto i task chiusi da tempo e li elimina', async () => {
    const { cleanup, runs, path, p, removed } = await setup();
    const base = { workflow: 'w', version: 1, request: 'r', mode: 'checkpoint' as const };
    const closed = await runs.create({ ...base, cwd: path });
    await runs.setStatus(closed.id, 'done');
    const open = await runs.create({ ...base, cwd: path });
    const { items } = await cleanup.scan(30);
    const item = items.find((i) => i.kind === 'runs');
    expect(item).toMatchObject({ project: p.id, count: 1 });
    await cleanup.remove([item!.id], 30);
    expect(removed).toEqual([closed.id]);
    expect(await runs.get(open.id)).not.toBeNull();
  });

  it('sessioni: vecchie di una cartella esistente, tutte di una cartella sparita', async () => {
    const { cleanup, claude, path, p, now } = await setup();
    const mine = join(claude, sessionFolder(path));
    mkdirSync(join(mine, 'memory'), { recursive: true });
    writeFileSync(join(mine, 'memory', 'MEMORY.md'), 'x');
    writeFileSync(join(mine, 'vecchia.jsonl'), '{}');
    mkdirSync(join(mine, 'vecchia'));
    writeFileSync(join(mine, 'recente.jsonl'), '{}');
    const old = (now - 40 * DAY) / 1000;
    utimesSync(join(mine, 'vecchia.jsonl'), old, old);
    utimesSync(join(mine, 'recente.jsonl'), now / 1000, now / 1000);

    const gone = join(tmpdir(), 'jeko-sparita-xyz');
    const other = join(claude, sessionFolder(gone));
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, 's.jsonl'), `${JSON.stringify({ cwd: gone })}\n`);

    const { items } = await cleanup.scan(30);
    const sessions = items.filter((i) => i.kind === 'sessions');
    expect(sessions.find((i) => i.project === p.id)).toMatchObject({ count: 1, path });
    expect(sessions.find((i) => i.missing)).toMatchObject({ path: gone, count: 1 });

    await cleanup.remove(
      sessions.map((i) => i.id),
      30,
    );
    expect(existsSync(join(mine, 'vecchia.jsonl'))).toBe(false);
    expect(existsSync(join(mine, 'vecchia'))).toBe(false);
    expect(existsSync(join(mine, 'recente.jsonl'))).toBe(true);
    expect(existsSync(join(mine, 'memory', 'MEMORY.md'))).toBe(true);
    expect(existsSync(other)).toBe(false);
  });

  it('ritrova la cartella dal nome codificato, anche con trattini nei nomi', async () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'jeko-decode-')));
    const deep = join(root, 'a-b', 'c.d');
    mkdirSync(deep, { recursive: true });
    expect(await decodeFolder(sessionFolder(deep))).toBe(deep);
    expect(await decodeFolder(sessionFolder(join(root, 'manca')))).toBeNull();
  });

  it('registri: tutti tranne quello in uso', async () => {
    const { cleanup, logs } = await setup();
    mkdirSync(logs);
    writeFileSync(join(logs, 'jeko.log'), 'in uso');
    writeFileSync(join(logs, 'jeko.log.1'), 'vecchio');
    const { items } = await cleanup.scan(30);
    expect(items.filter((i) => i.kind === 'log').map((i) => i.id)).toEqual(['log:jeko.log.1']);
  });
});
