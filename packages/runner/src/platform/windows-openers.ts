import { delimiter, join } from 'node:path';
import {
  EDITORS,
  entries,
  exists,
  isFile,
  JETBRAINS,
  launch,
  type Opener,
  type OpenerFinder,
} from '../open-with.js';
import { run } from '../spawn.js';

type Env = NodeJS.ProcessEnv;

/** Il primo percorso che esiste. */
const first = (paths: string[], check = isFile) => paths.find(check);

/** Cerca un file nelle cartelle del PATH. */
export function onPath(file: string, env: Env): string | undefined {
  const dirs = (env['PATH'] ?? env['Path'] ?? '').split(delimiter).filter(Boolean);
  return first(
    dirs.map((d) => join(d, file)),
    exists,
  );
}

/** Programma da console in una finestra nuova: `start` gliene apre una sua. */
function shell(file: string, args = ''): Opener['open'] {
  return (cwd) => {
    const cmd = process.env['ComSpec'] ?? 'cmd.exe';
    return launch(cmd, [`/d /c start "" "${file}"${args && ` ${args}`}`], cwd, true);
  };
}

const gui =
  (file: string): Opener['open'] =>
  (cwd) =>
    launch(file, [cwd], cwd);

const programFiles = (env: Env) =>
  [env['ProgramFiles'], env['ProgramW6432'], env['ProgramFiles(x86)']].filter(
    (d, i, all): d is string => !!d && all.indexOf(d) === i,
  );

/** I terminali sono dell'utente: quello che ci scrive non passa né da Jeko né da claude. */
async function terminals(env: Env): Promise<Opener[]> {
  const found: Opener[] = [];
  const add = (id: string, label: string, open: Opener['open']) =>
    found.push({ id, label, kind: 'terminal', open });

  const wt = onPath('wt.exe', env);
  if (wt) add('wt', 'Windows Terminal', (cwd) => launch(wt, ['-d', '.'], cwd));
  add('powershell', 'PowerShell', shell('powershell.exe', '-NoExit -NoLogo'));
  const pwsh =
    onPath('pwsh.exe', env) ??
    first(programFiles(env).map((d) => join(d, 'PowerShell', '7', 'pwsh.exe')));
  if (pwsh) add('pwsh', 'PowerShell 7', shell(pwsh, '-NoExit -NoLogo'));
  add('cmd', 'Console (cmd)', shell('cmd.exe', '/k'));

  // Git è in `<Git>\cmd\git.exe` (o `<Git>\mingw64\bin`): git-bash.exe è nella radice.
  const git = onPath('git.exe', env);
  const bash = first([
    ...(git ? [join(git, '../../git-bash.exe'), join(git, '../../../git-bash.exe')] : []),
    ...programFiles(env).map((d) => join(d, 'Git', 'git-bash.exe')),
    join(env['LOCALAPPDATA'] ?? '', 'Programs', 'Git', 'git-bash.exe'),
  ]);
  if (bash) add('git-bash', 'Bash (Git)', (cwd) => launch(bash, [`--cd=${cwd}`], cwd));

  // wsl.exe c'è anche senza distribuzioni: conta se ne è registrata una.
  const system = join(env['SystemRoot'] ?? 'C:\\Windows', 'System32');
  const lxss = await run([
    join(system, 'reg.exe'),
    'query',
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss',
    '/s',
    '/v',
    'DistributionName',
  ]);
  if (lxss.code === 0) add('wsl', 'Bash (WSL)', shell(join(system, 'wsl.exe')));
  return found;
}

/** Dove si installano gli editor, sotto `%LOCALAPPDATA%\Programs` o Programmi. */
const EDITOR_FILES: Record<(typeof EDITORS)[number]['id'], [dir: string, exe: string]> = {
  vscode: ['Microsoft VS Code', 'Code.exe'],
  'vscode-insiders': ['Microsoft VS Code Insiders', 'Code - Insiders.exe'],
  vscodium: ['VSCodium', 'VSCodium.exe'],
  cursor: ['cursor', 'Cursor.exe'],
  windsurf: ['Windsurf', 'Windsurf.exe'],
  zed: ['Zed', 'Zed.exe'],
  sublime: ['Sublime Text', 'sublime_text.exe'],
};

function editors(env: Env): Opener[] {
  const roots = [join(env['LOCALAPPDATA'] ?? '', 'Programs'), ...programFiles(env)];
  return EDITORS.flatMap(({ id, label, bin }): Opener[] => {
    const [dir, exe] = EDITOR_FILES[id];
    // Installato altrove: il comando nel PATH sta in `bin` (Cursor: `resources\app\bin`).
    const cmd = onPath(`${bin}.cmd`, env) ?? onPath(`${bin}.exe`, env);
    const file = first([
      ...roots.map((r) => join(r, dir, exe)),
      ...(cmd ? [1, 2, 4].map((up) => join(cmd, '../'.repeat(up), exe)) : []),
    ]);
    return file ? [{ id, label, kind: 'ide', open: gui(file) }] : [];
  });
}

/** `2025.10` dopo `2025.9`. */
const byVersion = new Intl.Collator('en', { numeric: true }).compare;

/** Cartelle dei programmi dalla più recente; senza versione nel nome è quella di Toolbox. */
export function newestFirst(names: string[]): string[] {
  return [...names].sort((a, b) => {
    const [x, y] = [/\d/.test(a), /\d/.test(b)];
    return x === y ? byVersion(b, a) : x ? 1 : -1;
  });
}

/** IDE JetBrains: `<radice>\<IDE versione>\bin\<nome>64.exe`, la versione più recente. */
function jetbrains(env: Env): Opener[] {
  const local = env['LOCALAPPDATA'] ?? '';
  const pf = programFiles(env);
  const roots = [
    join(local, 'Programs'), // Toolbox 2 e installazioni per utente
    ...pf.map((d) => join(d, 'JetBrains')),
    ...pf.map((d) => join(d, 'Android')),
  ];
  // Toolbox 1: apps\<IDE>\ch-0\<build>.
  const apps = join(local, 'JetBrains', 'Toolbox', 'apps');
  for (const ide of entries(apps))
    for (const channel of entries(join(apps, ide))) roots.push(join(apps, ide, channel));
  const homes = roots.flatMap((r) => newestFirst(entries(r)).map((name) => join(r, name)));
  return JETBRAINS.flatMap(({ id, label, bin }): Opener[] => {
    const file =
      first(homes.map((h) => join(h, 'bin', `${bin}64.exe`))) ?? onPath(`${bin}64.exe`, env);
    return file ? [{ id, label, kind: 'ide', open: gui(file) }] : [];
  });
}

interface VsInstance {
  instanceId: string;
  displayName: string;
  productPath: string;
}

/** Visual Studio installati, dall'elenco di vswhere (i Build Tools non hanno l'IDE). */
export function parseVsWhere(json: string): VsInstance[] {
  try {
    return (JSON.parse(json) as Partial<VsInstance>[]).filter(
      (v): v is VsInstance =>
        !!v.instanceId && !!v.displayName && /devenv\.exe$/i.test(v.productPath ?? ''),
    );
  } catch {
    return [];
  }
}

async function visualStudio(env: Env): Promise<Opener[]> {
  const vswhere = first(
    programFiles(env).map((d) => join(d, 'Microsoft Visual Studio', 'Installer', 'vswhere.exe')),
  );
  if (!vswhere) return [];
  const res = await run([vswhere, '-all', '-prerelease', '-format', 'json', '-utf8']);
  return parseVsWhere(res.stdout).map((v) => ({
    id: `vs-${v.instanceId}`,
    label: v.displayName,
    kind: 'ide',
    // Una sola soluzione nella cartella: si apre quella.
    open: (cwd) => {
      const solutions = entries(cwd).filter((f) => /\.slnx?$/i.test(f));
      return launch(v.productPath, [solutions.length === 1 ? solutions[0]! : cwd], cwd);
    },
  }));
}

export function windowsOpeners(env: Env = process.env): OpenerFinder {
  return async () => {
    const [shells, vs] = await Promise.all([terminals(env), visualStudio(env)]);
    const explorer: Opener = {
      id: 'explorer',
      label: 'Esplora risorse',
      kind: 'files',
      open: (cwd) => launch(join(env['SystemRoot'] ?? 'C:\\Windows', 'explorer.exe'), [cwd], cwd),
    };
    return [explorer, ...shells, ...editors(env), ...jetbrains(env), ...vs];
  };
}
