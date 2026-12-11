import type { FilePicker } from '../file-picker.js';
import type { FolderPicker } from '../folder-picker.js';
import type { OpenerFinder } from '../open-with.js';
import { linux, mac } from './posix.js';
import { windows } from './windows.js';

export type Os = 'win' | 'linux' | 'mac';

/**
 * Quello che cambia da un sistema all'altro: cartelle, processi, dialoghi, terminale e
 * aggiornamento dell'app. Il resto del codice passa da qui e non guarda `process.platform`.
 * Linux e macOS sono provvisori: macOS non è mai stato provato su un Mac vero.
 */
export interface Platform {
  os: Os;
  /** Cartella dei dati dell'utente, prima di `jeko/` (es. `%LOCALAPPDATA%`, `~/.local/share`). */
  dataHome(env: NodeJS.ProcessEnv): string;
  /** Eseguibile di Neutralino nella cartella dell'app. */
  appBinary: string;
  /** Cosa sostituisce un aggiornamento nella cartella dell'app. */
  appEntries: readonly string[];
  /** Chiave del pacchetto in `manifest.json` (`win-x64`, `linux-x64`…); null se non c'è. */
  packageKey: string | null;
  /** Istante di avvio di un processo (ms), se si riesce a leggerlo. */
  processStart(pid: number): number | null;
  /** Chiude il processo e i suoi figli. */
  killTree(pid: number): void;
  folderPicker: FolderPicker | undefined;
  /** Dialogo dei file da collegare a un messaggio (più d'uno). */
  filePicker: FilePicker | undefined;
  /** Terminali e IDE installati, con cui aprire una cartella. */
  openers: OpenerFinder;
  /**
   * Apre un terminale che esegue il comando nella cartella e si chiude con lui; `name` (lettere,
   * cifre, `-`) finisce nella riga di comando del terminale, così lo ritrova `countProcesses`.
   */
  runInTerminal(argv: string[], cwd: string, name: string): Promise<void>;
  /** Apre un link col programma registrato per il suo schema (es. `vscode://`). */
  openUri(uri: string): Promise<void>;
  /** Quanti processi vivi hanno il testo nella riga di comando. */
  countProcesses(text: string): Promise<number>;
  /** Estrae il pacchetto di aggiornamento in `dest`. */
  extract(archive: string, dest: string): Promise<void>;
  /** Riapre l'app di `appDir` appena il processo `pid` è uscito, con gli argomenti di Neutralino. */
  relaunch(pid: number, appDir: string, args?: readonly string[]): void;
  /** Avvio con il sistema, con la finestra nascosta e l'icona nella tray (solo Windows). */
  autostart?: Autostart;
}

export interface Autostart {
  /** L'avvio con il sistema è attivo. */
  enabled(): boolean;
  set(appDir: string, on: boolean): Promise<void>;
  /** Argomenti di Neutralino della finestra nella tray (nascosta, che non esce alla chiusura). */
  trayArgs: readonly string[];
}

export function platformFor(p: NodeJS.Platform, arch: string = process.arch): Platform {
  if (p === 'win32') return windows;
  if (p === 'darwin') return mac;
  return linux(arch);
}

export const platform: Platform = platformFor(process.platform);
