import { execFile, spawn, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { windowsFilePicker } from '../file-picker.js';
import { windowsFolderPicker } from '../folder-picker.js';
import type { Platform } from './index.js';
import { windowsAutostart } from './windows-autostart.js';
import { windowsOpeners } from './windows-openers.js';
import { windowsCountProcesses, windowsOpenUri, windowsRunInTerminal } from './windows-session.js';

const run = promisify(execFile);

export const windows: Platform = {
  os: 'win',
  dataHome: (env) => env['LOCALAPPDATA'] ?? join(homedir(), 'AppData', 'Local'),
  appBinary: 'jeko.exe',
  appEntries: ['jeko.exe', 'resources.neu', 'server'],
  packageKey: 'win-x64',

  processStart(pid) {
    const res = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')`,
      ],
      { encoding: 'utf8', windowsHide: true, timeout: 10_000 },
    );
    const t = Date.parse(res.stdout.trim());
    return Number.isNaN(t) ? null : t;
  },

  // Su Windows i figli non muoiono con il padre.
  killTree(pid) {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
  },

  folderPicker: windowsFolderPicker,
  filePicker: windowsFilePicker,

  openers: windowsOpeners(),
  runInTerminal: windowsRunInTerminal,
  openUri: windowsOpenUri,
  countProcesses: windowsCountProcesses,

  async extract(archive, dest) {
    // tar.exe di Windows (10 e successivi) apre anche gli zip; quello di Git, se nel PATH, no.
    const tar = join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'tar.exe');
    await run(tar, ['-xf', archive, '-C', dest], { windowsHide: true });
  },

  /**
   * Uno script PowerShell avviato con `cmd /c start`: lanciato direttamente da Node, con
   * `detached` PowerShell esce subito senza far niente, e senza muore insieme al servizio.
   */
  relaunch(pid, appDir, args = []) {
    const dir = join(tmpdir(), 'jeko-update');
    mkdirSync(dir, { recursive: true });
    const script = join(dir, 'relaunch.ps1');
    // Con il BOM PowerShell 5.1 legge l'UTF-8 (percorsi con lettere accentate).
    writeFileSync(script, `\uFEFF${relaunchScript(pid, appDir, args)}`, 'utf8');
    spawn(
      'cmd.exe',
      [
        '/d',
        '/c',
        `start "" /min powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${script}"`,
      ],
      { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true },
    ).unref();
  },

  autostart: windowsAutostart,
};

/**
 * Script che aspetta la fine del processo `pid` e poi riapre `jeko.exe` da `appDir`. Prima chiude
 * le finestre dell'app rimaste aperte (es. una nella tray non collegata al servizio): girano dal
 * vecchio eseguibile, ora `jeko.exe.old`, e lo terrebbero bloccato.
 */
export function relaunchScript(pid: number, appDir: string, args: readonly string[] = []): string {
  const q = (v: string) => `'${v.replaceAll("'", "''")}'`;
  const list = args.length ? ` -ArgumentList ${args.map(q).join(',')}` : '';
  const prefix = q(`${join(appDir, '.').replace(/[\\/]+$/, '')}\\`.toLowerCase());
  return [
    `Wait-Process -Id ${pid} -Timeout 120 -ErrorAction SilentlyContinue`,
    `$left = @(Get-CimInstance Win32_Process -Filter "Name='jeko.exe'" | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.ToLower().StartsWith(${prefix}) })`,
    `$left | ForEach-Object { Wait-Process -Id $_.ProcessId -Timeout 5 -ErrorAction SilentlyContinue }`,
    `$left | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
    `Start-Process -FilePath ${q(join(appDir, 'jeko.exe'))} -WorkingDirectory ${q(appDir)}${list}`,
    '',
  ].join('\r\n');
}
