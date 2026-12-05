import { spawn } from 'node:child_process';
import { accessSync, constants, readdirSync, statSync } from 'node:fs';
import type { OpenTarget } from '@jeko/shared';

/** Programma del PC con cui aprire la cartella di un progetto: un terminale o un IDE. */
export interface Opener extends OpenTarget {
  open(cwd: string): Promise<void>;
}

/** I programmi installati, nell'ordine in cui si mostrano. */
export type OpenerFinder = () => Promise<Opener[]>;

export function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

export function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/** Come `isFile`, ma vale anche per gli alias di WindowsApps (wt.exe), che `stat` non apre. */
export function exists(p: string): boolean {
  try {
    accessSync(p, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

/** Nomi nella cartella; nessuno se non si legge. */
export function entries(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** Lancia il programma staccato dal runner; fallisce se non si avvia (es. non installato). */
export function launch(file: string, args: string[], cwd: string, verbatim = false): Promise<void> {
  // Ereditata da un servizio lanciato dentro un'app Electron, VS Code partirebbe come Node.
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, {
      cwd,
      env,
      detached: true,
      stdio: 'ignore',
      windowsVerbatimArguments: verbatim,
    });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

/** Editor che aprono la cartella passata come argomento. */
export const EDITORS = [
  { id: 'vscode', label: 'VS Code', bin: 'code', app: 'Visual Studio Code' },
  {
    id: 'vscode-insiders',
    label: 'VS Code Insiders',
    bin: 'code-insiders',
    app: 'Visual Studio Code - Insiders',
  },
  { id: 'vscodium', label: 'VSCodium', bin: 'codium', app: 'VSCodium' },
  { id: 'cursor', label: 'Cursor', bin: 'cursor', app: 'Cursor' },
  { id: 'windsurf', label: 'Windsurf', bin: 'windsurf', app: 'Windsurf' },
  { id: 'zed', label: 'Zed', bin: 'zed', app: 'Zed' },
  { id: 'sublime', label: 'Sublime Text', bin: 'subl', app: 'Sublime Text' },
] as const;

/** IDE di JetBrains (e Android Studio): `bin` è il nome dell'eseguibile, senza `64.exe`. */
export const JETBRAINS = [
  { id: 'webstorm', label: 'WebStorm', bin: 'webstorm' },
  { id: 'idea', label: 'IntelliJ IDEA', bin: 'idea' },
  { id: 'pycharm', label: 'PyCharm', bin: 'pycharm' },
  { id: 'phpstorm', label: 'PhpStorm', bin: 'phpstorm' },
  { id: 'rider', label: 'Rider', bin: 'rider' },
  { id: 'clion', label: 'CLion', bin: 'clion' },
  { id: 'goland', label: 'GoLand', bin: 'goland' },
  { id: 'rubymine', label: 'RubyMine', bin: 'rubymine' },
  { id: 'rustrover', label: 'RustRover', bin: 'rustrover' },
  { id: 'android-studio', label: 'Android Studio', bin: 'studio' },
] as const;

/**
 * Il programma chiesto a parole (chat): id o nome esatti, senza badare a maiuscole, poi il primo
 * il cui nome contiene la richiesta (es. «bash» → «Bash (Git)»).
 */
export function findOpener<T extends OpenTarget>(openers: T[], name: string): T | undefined {
  const q = name.trim().toLowerCase();
  if (!q) return undefined;
  return (
    openers.find((o) => o.id.toLowerCase() === q || o.label.toLowerCase() === q) ??
    openers.find((o) => o.label.toLowerCase().includes(q))
  );
}

/**
 * Chat essenziale (`open_with`): apre la cartella col programma chiesto, se c'è; in ogni caso
 * restituisce quelli installati, così claude può proporli.
 */
export async function openInChat(
  find: OpenerFinder,
  program: string | undefined,
  cwd: string,
): Promise<{ opened?: string; cwd: string; programs: OpenTarget[] }> {
  if (!isDir(cwd)) throw new Error(`Cartella inesistente: ${cwd}`);
  const openers = await find();
  const programs = openers.map(({ id, label, kind }) => ({ id, label, kind }));
  const opener = program === undefined ? undefined : findOpener(openers, program);
  if (!opener) return { cwd, programs };
  await opener.open(cwd);
  return { opened: opener.label, cwd, programs };
}

/** Apre la cartella col programma scelto. */
export async function openWith(find: OpenerFinder, id: string, cwd: string): Promise<void> {
  if (!isDir(cwd)) throw new Error(`Cartella inesistente: ${cwd}`);
  const opener = (await find()).find((o) => o.id === id);
  if (!opener) throw new Error(`Programma non trovato: ${id}`);
  await opener.open(cwd);
}
