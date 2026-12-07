import { execFile, spawn, spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { basename, delimiter, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { pickedLines, type FilePicker } from '../file-picker.js';
import type { FolderPicker } from '../folder-picker.js';
import { run as collect } from '../spawn.js';
import {
  EDITORS,
  isDir,
  isFile,
  JETBRAINS,
  launch,
  type Opener,
  type OpenerFinder,
} from '../open-with.js';
import type { Platform } from './index.js';

const run = promisify(execFile);

/** Dopo SIGTERM, quanto si aspetta prima di SIGKILL. */
const KILL_GRACE_MS = 5000;

/** Parti comuni a Linux e macOS. */
const posix = {
  appBinary: 'jeko',
  appEntries: ['jeko', 'resources.neu', 'server', 'icon.png'],

  /** `ps` c'è su Linux e su macOS; in inglese (`LC_ALL=C`) la data si legge con Date.parse. */
  processStart(pid: number): number | null {
    const res = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
      encoding: 'utf8',
      env: { ...process.env, LC_ALL: 'C' },
      timeout: 5000,
    });
    return res.status === 0 ? parsePsStart(res.stdout) : null;
  },

  /**
   * I processi che Jeko lancia sono capi del loro gruppo (`detached`): si chiude il gruppo,
   * prima con garbo e poi, se resiste, con SIGKILL.
   */
  killTree(pid: number): void {
    const signal = (sig: NodeJS.Signals) => {
      try {
        process.kill(-pid, sig);
        return true;
      } catch {
        try {
          process.kill(pid, sig);
          return true;
        } catch {
          return false; // già terminato
        }
      }
    };
    if (!signal('SIGTERM')) return;
    // Se il gruppo è già finito, kill fallisce e non succede niente.
    setTimeout(() => signal('SIGKILL'), KILL_GRACE_MS).unref();
  },

  /** Processi con il testo nella riga di comando (`ps` stesso non ce l'ha). */
  async countProcesses(text: string): Promise<number> {
    const res = await collect(['ps', '-eo', 'args=']);
    if (res.code !== 0) throw new Error(res.stderr.trim() || 'Processi non letti');
    return res.stdout.split('\n').filter((l) => l.includes(text)).length;
  },

  async extract(archive: string, dest: string): Promise<void> {
    await run('tar', ['-xzf', archive, '-C', dest]);
  },

  /** Una shell staccata aspetta l'uscita del servizio (al massimo 2 minuti) e riapre l'app. */
  relaunch(pid: number, appDir: string): void {
    spawn('/bin/sh', ['-c', relaunchShell(pid, join(appDir, 'jeko'))], {
      cwd: appDir,
      detached: true,
      stdio: 'ignore',
    }).unref();
  },
};

/** Riga di `ps -o lstart=` (es. `Tue Nov  4 10:00:00 2026`, ora locale) in ms. */
export function parsePsStart(out: string): number | null {
  const s = out.trim().replace(/\s+/g, ' ');
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : t;
}

/** Stringa tra apici singoli per sh. */
export const shQuote = (v: string) => `'${v.replaceAll("'", `'\\''`)}'`;

/** Script di `relaunch`: aspetta che `pid` esca e poi lancia `bin`. */
export function relaunchShell(pid: number, bin: string): string {
  return [
    'i=0',
    `while kill -0 ${pid} 2>/dev/null && [ "$i" -lt 240 ]; do sleep 0.5; i=$((i+1)); done`,
    `exec ${shQuote(bin)}`,
  ].join('\n');
}

/** zenity (GNOME e quasi tutti) o kdialog (KDE): il primo che c'è. */
export const linuxFolderPicker: FolderPicker = async ({ start, title }) => {
  const tries: string[][] = [
    [
      'zenity',
      '--file-selection',
      '--directory',
      ...(title ? ['--title', title] : []),
      ...(start ? [`--filename=${start.replace(/\/*$/, '/')}`] : []),
    ],
    ['kdialog', '--getexistingdirectory', start || homedir(), ...(title ? ['--title', title] : [])],
  ];
  for (const argv of tries) {
    const res = await collect(argv);
    if (res.code === -1 && /ENOENT/.test(res.stderr)) continue; // non installato
    if (res.code === 0) return res.stdout.trim() || null;
    if (res.code === 1) return null; // annullato
    throw new Error(res.stderr.trim() || `${argv[0]} è uscito con ${res.code}`);
  }
  throw new Error('Per il dialogo delle cartelle serve zenity o kdialog');
};

/** `choose folder` di AppleScript; annullare è l'errore -128. */
export const macFolderPicker: FolderPicker = async ({ start, title }) => {
  const script = [
    'on run argv',
    'set t to item 1 of argv',
    'set s to item 2 of argv',
    'if s is "" then',
    'return POSIX path of (choose folder with prompt t)',
    'end if',
    'return POSIX path of (choose folder with prompt t default location (POSIX file s))',
    'end run',
  ];
  const res = await collect([
    'osascript',
    ...script.flatMap((l) => ['-e', l]),
    title ?? '',
    start ?? '',
  ]);
  if (res.code === 0) return res.stdout.trim().replace(/(.)\/$/, '$1') || null;
  if (/-128/.test(res.stderr)) return null;
  throw new Error(res.stderr.trim() || `osascript è uscito con ${res.code}`);
};

/** File da collegare: zenity o kdialog, con più scelte, un percorso per riga. */
export const linuxFilePicker: FilePicker = async ({ start, title }) => {
  const tries: string[][] = [
    [
      'zenity',
      '--file-selection',
      '--multiple',
      '--separator=\n',
      ...(title ? ['--title', title] : []),
      ...(start ? [`--filename=${start.replace(/\/*$/, '/')}`] : []),
    ],
    [
      'kdialog',
      '--getopenfilename',
      start || homedir(),
      '--multiple',
      '--separate-output',
      ...(title ? ['--title', title] : []),
    ],
  ];
  for (const argv of tries) {
    const res = await collect(argv);
    if (res.code === -1 && /ENOENT/.test(res.stderr)) continue; // non installato
    if (res.code === 0) return pickedLines(res.stdout);
    if (res.code === 1) return []; // annullato
    throw new Error(res.stderr.trim() || `${argv[0]} è uscito con ${res.code}`);
  }
  throw new Error('Per il dialogo dei file serve zenity o kdialog');
};

/** `choose file` di AppleScript con più scelte; annullare è l'errore -128. */
export const macFilePicker: FilePicker = async ({ start, title }) => {
  const script = [
    'on run argv',
    'set t to item 1 of argv',
    'set s to item 2 of argv',
    'if s is "" then',
    'set picked to choose file with prompt t with multiple selections allowed',
    'else',
    'set picked to choose file with prompt t default location (POSIX file s) with multiple selections allowed',
    'end if',
    'set out to ""',
    'repeat with f in picked',
    'set out to out & POSIX path of f & linefeed',
    'end repeat',
    'return out',
    'end run',
  ];
  const res = await collect([
    'osascript',
    ...script.flatMap((l) => ['-e', l]),
    title ?? '',
    start ?? '',
  ]);
  if (res.code === 0) return pickedLines(res.stdout);
  if (/-128/.test(res.stderr)) return [];
  throw new Error(res.stderr.trim() || `osascript è uscito con ${res.code}`);
};

/** Cerca un comando nelle cartelle date. */
const command = (name: string, dirs: string[]) => dirs.map((d) => join(d, name)).find(isFile);

const LINUX_TERMINALS = [
  { bin: 'x-terminal-emulator', label: 'Terminal' },
  { bin: 'gnome-terminal', label: 'GNOME Terminal' },
  { bin: 'konsole', label: 'Konsole' },
  { bin: 'xfce4-terminal', label: 'Xfce Terminal' },
  { bin: 'kitty', label: 'kitty' },
  { bin: 'alacritty', label: 'Alacritty' },
  { bin: 'xterm', label: 'xterm' },
];

/** Nomi dei pacchetti snap, diversi dal comando di JetBrains. */
const SNAPS: Record<string, string[]> = {
  idea: ['intellij-idea-ultimate', 'intellij-idea-community'],
  pycharm: ['pycharm-professional', 'pycharm-community'],
  'android-studio': ['android-studio'],
};

/** Terminali e IDE con un comando nel PATH (anche snap e script di JetBrains Toolbox). */
const linuxOpeners: OpenerFinder = async () => {
  const dirs = (process.env['PATH'] ?? '').split(delimiter).filter(Boolean);
  const toolbox = join(homedir(), '.local', 'share', 'JetBrains', 'Toolbox', 'scripts');
  const custom = process.env['TERMINAL'];
  const terminals = [
    ...(custom ? [{ bin: custom, label: basename(custom) }] : []),
    ...LINUX_TERMINALS.filter((t) => t.bin !== custom),
  ].flatMap(({ bin, label }): Opener[] => {
    const file = isAbsolute(bin) ? bin : command(bin, dirs);
    if (!file || !isFile(file)) return [];
    return [{ id: bin, label, kind: 'terminal', open: (cwd) => launch(file, [], cwd) }];
  });
  const ides = [...EDITORS, ...JETBRAINS].flatMap(({ id, label, bin }): Opener[] => {
    const file = [bin, ...(SNAPS[id] ?? [])]
      .map((n) => command(n, [...dirs, '/snap/bin', toolbox]))
      .find((f) => f !== undefined);
    return file ? [{ id, label, kind: 'ide', open: (cwd) => launch(file, [cwd], cwd) }] : [];
  });
  const xdg = command('xdg-open', dirs);
  const files: Opener[] = xdg
    ? [{ id: 'files', label: 'File', kind: 'files', open: (cwd) => launch(xdg, [cwd], cwd) }]
    : [];
  return [...files, ...terminals, ...ides];
};

/** App in /Applications (o in quella dell'utente): si aprono con `open -a`. */
const macOpeners: OpenerFinder = async () => {
  const dirs = [
    '/Applications',
    join(homedir(), 'Applications'),
    join(homedir(), 'Applications', 'JetBrains Toolbox'),
    '/System/Applications/Utilities',
  ];
  const opener = (kind: Opener['kind'], id: string, label: string, ...apps: string[]): Opener[] => {
    const app = apps.flatMap((a) => dirs.map((d) => join(d, `${a}.app`))).find(isDir);
    return app ? [{ id, label, kind, open: (cwd) => launch('open', ['-a', app, cwd], cwd) }] : [];
  };
  return [
    { id: 'finder', label: 'Finder', kind: 'files', open: (cwd) => launch('open', [cwd], cwd) },
    ...opener('terminal', 'terminal', 'Terminal', 'Terminal'),
    ...opener('terminal', 'iterm', 'iTerm', 'iTerm'),
    ...opener('terminal', 'warp', 'Warp', 'Warp'),
    ...opener('terminal', 'ghostty', 'Ghostty', 'Ghostty'),
    ...EDITORS.flatMap((e) => opener('ide', e.id, e.label, e.app)),
    ...JETBRAINS.flatMap(({ id, label }) =>
      opener('ide', id, label, label, `${label} Ultimate`, `${label} CE`),
    ),
  ];
};

/** Riga di shell che entra nella cartella ed esegue il comando. */
export const shellLine = (argv: string[], cwd: string) =>
  `cd ${shQuote(cwd)} && exec ${argv.map(shQuote).join(' ')}`;

/** Il terminale di `$TERMINAL` o il primo installato; gnome-terminal vuole `--` invece di `-e`. */
async function linuxRunInTerminal(argv: string[], cwd: string): Promise<void> {
  const dirs = (process.env['PATH'] ?? '').split(delimiter).filter(Boolean);
  const custom = process.env['TERMINAL'];
  const bin = [...(custom ? [custom] : []), ...LINUX_TERMINALS.map((t) => t.bin)]
    .map((b) => (isAbsolute(b) ? b : command(b, dirs)))
    .find((f): f is string => !!f && isFile(f));
  if (!bin) throw new Error('Nessun terminale trovato');
  const sh = ['sh', '-c', shellLine(argv, cwd)];
  await launch(bin, basename(bin) === 'gnome-terminal' ? ['--', ...sh] : ['-e', ...sh], cwd);
}

/** Una finestra nuova del Terminale di macOS. */
async function macRunInTerminal(argv: string[], cwd: string): Promise<void> {
  const line = shellLine(argv, cwd).replaceAll('\\', '\\\\').replaceAll('"', '\\"');
  await launch(
    'osascript',
    [
      '-e',
      `tell application "Terminal" to do script "${line}"`,
      '-e',
      'tell application "Terminal" to activate',
    ],
    cwd,
  );
}

export function linux(arch: string): Platform {
  return {
    ...posix,
    os: 'linux',
    dataHome: (env) => env['XDG_DATA_HOME'] || join(homedir(), '.local', 'share'),
    packageKey: arch === 'x64' ? 'linux-x64' : arch === 'arm64' ? 'linux-arm64' : null,
    folderPicker: linuxFolderPicker,
    filePicker: linuxFilePicker,
    openers: linuxOpeners,
    runInTerminal: linuxRunInTerminal,
    openUri: (uri) => launch('xdg-open', [uri], homedir()),
  };
}

export const mac: Platform = {
  ...posix,
  os: 'mac',
  dataHome: () => join(homedir(), 'Library', 'Application Support'),
  packageKey: 'mac-universal',
  folderPicker: macFolderPicker,
  filePicker: macFilePicker,
  openers: macOpeners,
  runInTerminal: macRunInTerminal,
  openUri: (uri) => launch('open', [uri], homedir()),
};
