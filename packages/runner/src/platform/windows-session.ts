import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch } from '../open-with.js';
import { run } from '../spawn.js';
import { onPath } from './windows-openers.js';

const cmd = () => process.env['ComSpec'] ?? 'cmd.exe';

/** Argomento per cmd: tra virgolette se ha spazi o caratteri speciali. */
export const cmdQuote = (a: string) => (/^[\w.:\\/=-]+$/.test(a) ? a : `"${a}"`);

/**
 * Script `.cmd` che entra nella cartella ed esegue il comando: passa da un file perché le
 * virgolette di percorsi e argomenti non si perdano fra `start`, `wt` e `cmd /c`.
 */
export function terminalScript(argv: string[], cwd: string): string {
  return [
    '@echo off',
    'chcp 65001 >nul',
    `cd /d ${cmdQuote(cwd)}`,
    argv.map(cmdQuote).join(' '),
    '',
  ].join('\r\n');
}

/**
 * Terminale con il comando: Windows Terminal se c'è, altrimenti una console. Chiuso il comando
 * si chiude anche la finestra, così la sessione torna libera.
 */
export async function windowsRunInTerminal(
  argv: string[],
  cwd: string,
  name: string,
): Promise<void> {
  const dir = join(tmpdir(), 'jeko-sessions');
  mkdirSync(dir, { recursive: true });
  const script = join(dir, `${name}.cmd`);
  writeFileSync(script, terminalScript(argv, cwd), 'utf8');
  const wt = onPath('wt.exe', process.env);
  if (wt) return launch(wt, [`-d . "${cmd()}" /d /c "${script}"`], cwd, true);
  return launch(cmd(), [`/d /c start "" "${cmd()}" /d /c "${script}"`], cwd, true);
}

/** Apre il link con il programma registrato per il suo schema. */
export const windowsOpenUri = (uri: string): Promise<void> =>
  launch(cmd(), [`/d /c start "" "${uri.replaceAll('"', '%22')}"`], tmpdir(), true);

/** Processi vivi con il testo nella riga di comando (escluso il PowerShell che li cerca). */
export async function windowsCountProcesses(text: string): Promise<number> {
  const like = text.replace(/['%[\]]/g, '');
  const res = await run(
    [
      'powershell.exe',
      '-NoProfile',
      '-Command',
      `@(Get-CimInstance Win32_Process -Filter "CommandLine LIKE '%${like}%' AND ProcessId <> $PID").Count`,
    ],
    { timeout: 30_000 },
  );
  const n = Number.parseInt(res.stdout.trim(), 10);
  if (res.code !== 0 || Number.isNaN(n)) throw new Error(res.stderr.trim() || 'Processi non letti');
  return n;
}
