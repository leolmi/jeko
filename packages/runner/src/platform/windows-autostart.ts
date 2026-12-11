import { execFile } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Autostart } from './index.js';

const run = promisify(execFile);

/**
 * Argomenti di Neutralino per l'avvio con Windows: finestra nascosta (resta l'icona nella
 * tray) che alla chiusura si nasconde invece di uscire (lo fa il servizio, su `windowClose`).
 */
export const TRAY_ARGS = ['--window-hidden=true', '--window-exit-process-on-close=false'];

/** Collegamento nella cartella Esecuzione automatica dell'utente (niente permessi di admin). */
export function startupShortcut(env: NodeJS.ProcessEnv = process.env): string {
  const appData = env['APPDATA'] ?? join(homedir(), 'AppData', 'Roaming');
  return join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'Jeko.lnk');
}

/** Script PowerShell che crea il collegamento a `jeko.exe` con gli argomenti della tray. */
export function shortcutScript(lnk: string, appDir: string): string {
  const q = (v: string) => `'${v.replaceAll("'", "''")}'`;
  const exe = join(appDir, 'jeko.exe');
  return [
    `$s = (New-Object -ComObject WScript.Shell).CreateShortcut(${q(lnk)})`,
    `$s.TargetPath = ${q(exe)}`,
    `$s.Arguments = ${q(TRAY_ARGS.join(' '))}`,
    `$s.WorkingDirectory = ${q(appDir)}`,
    `$s.IconLocation = ${q(`${exe},0`)}`,
    `$s.Description = 'Jeko'`,
    '$s.Save()',
  ].join('\r\n');
}

export const windowsAutostart: Autostart = {
  enabled: () => existsSync(startupShortcut()),
  async set(appDir, on) {
    const lnk = startupShortcut();
    if (!on) return rmSync(lnk, { force: true });
    // In base64 (UTF-16LE): niente problemi di virgolette né di lettere accentate.
    const encoded = Buffer.from(shortcutScript(lnk, appDir), 'utf16le').toString('base64');
    await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      windowsHide: true,
      timeout: 20_000,
    });
  },
  trayArgs: TRAY_ARGS,
};
