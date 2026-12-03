import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../spawn.js';
import type { LimitsReading } from '../driver.js';
import { parseLimits } from './cli.js';

const TIMEOUT = 60_000;

/** Ultima lettura dei limiti nelle righe dello stream-json; null se non ce ne sono. */
export function lastLimits(stdout: string): LimitsReading | null {
  let found: LimitsReading | null = null;
  for (const line of stdout.split(/\r?\n/)) found = parseLimits(line) ?? found;
  return found;
}

/**
 * Limiti d'uso letti con un turno minimo di claude (modello piccolo, senza strumenti, in una
 * cartella vuota): claude li riporta in `rate_limit_event` a ogni richiesta.
 */
export function claudeLimitsProbe(claude: string[]) {
  return async (): Promise<LimitsReading | null> => {
    const cwd = mkdtempSync(join(tmpdir(), 'jeko-limits-'));
    try {
      const res = await run(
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
        ],
        { cwd, stdin: 'Rispondi solo: ok', timeout: TIMEOUT, windowsHide: true },
      );
      const limits = lastLimits(res.stdout);
      if (!limits && res.code !== 0)
        throw new Error(res.stderr.trim() || `claude è uscito con ${res.code}`);
      return limits;
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  };
}
