import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  claudeCompat,
  missingFlags,
  streamMessages,
  streamProblems,
  USED_FLAGS,
} from './compat.js';

/** Turno minimo come lo scrive claude 2.x (solo i campi che contano). */
const TURN = [
  {
    type: 'system',
    subtype: 'init',
    model: 'claude-haiku-5-5',
    tools: [],
    mcp_servers: [],
    plugins: [{ name: 'p', source: 'p@m' }],
    skills: [],
  },
  { type: 'assistant', message: { content: [{ type: 'text', text: 'ok' }] } },
  {
    type: 'rate_limit_event',
    rate_limit_info: {
      unifiedWindows: { five_hour: { utilization: 0.3, resetsAt: 1796751600 } },
    },
  },
  {
    type: 'result',
    is_error: false,
    result: 'ok',
    session_id: 's',
    duration_ms: 1500,
    total_cost_usd: 0.001,
    usage: {
      input_tokens: 2,
      output_tokens: 4,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    },
  },
];

const HELP = USED_FLAGS.map((f) => `  ${f} <x>   descrizione`).join('\n');

describe('compatibilità con claude', () => {
  it('trova le opzioni mancanti nell’help', () => {
    expect(missingFlags(HELP)).toEqual([]);
    const without = HELP.replace('--fork-session', '--fork-sessions');
    expect(missingFlags(without)).toEqual(['--fork-session']);
  });

  it('accetta lo stream di un turno normale, anche con campi in più', () => {
    const extra = TURN.map((m) => ({ ...m, nuovo: 1 }));
    expect(streamProblems(extra)).toEqual([]);
  });

  it('segnala messaggi assenti e campi cambiati', () => {
    const changed = TURN.filter((m) => m.type !== 'assistant').map((m) =>
      m.type === 'result' ? { ...m, usage: { ...m.usage, output_tokens: '4' } } : m,
    );
    const noCost = changed.map((m) => {
      if (m.type !== 'result') return m;
      const { total_cost_usd: _, ...rest } = m as Record<string, unknown>;
      return rest;
    });
    expect(streamProblems(noCost)).toEqual([
      'messaggio assistant assente',
      'result: total_cost_usd assente, atteso number',
      'result: usage.output_tokens string, atteso number',
    ]);
  });

  it('senza abbonamento il messaggio dei limiti può mancare', () => {
    expect(streamProblems(TURN.filter((m) => m.type !== 'rate_limit_event'))).toEqual([]);
  });

  it('legge solo le righe JSON', () => {
    expect(streamMessages('{"type":"a"}\nnon json\n\n{"type":"b"}\r\n')).toHaveLength(2);
  });

  it('verifica una volta per versione e ricorda l’esito', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jeko-compat-test-'));
    const count = join(dir, 'count');
    writeFileSync(count, '');
    // claude finto: help senza --effort, turno senza il costo.
    const fake = join(dir, 'fake.mjs');
    const lines = TURN.map((m) =>
      m.type === 'result' ? { ...m, total_cost_usd: undefined } : m,
    ).map((m) => JSON.stringify(m));
    writeFileSync(
      fake,
      `import { appendFileSync } from 'node:fs';
const help = ${JSON.stringify(HELP.replace('--effort', '--effortless'))};
if (process.argv.includes('--help')) console.log(help);
else { appendFileSync(${JSON.stringify(count)}, 'x'); console.log(${JSON.stringify(lines.join('\n'))}); }`,
    );
    const file = join(dir, 'claude-compat.json');
    const claude = [process.execPath, fake];
    const first = await claudeCompat(claude, '9.9.9', { file });
    expect(first).toMatchObject({ id: 'claude.compat', ok: false, severity: 'warn' });
    expect(first?.detail).toContain('opzione --effort assente');
    expect(first?.detail).toContain('total_cost_usd');
    await claudeCompat(claude, '9.9.9', { file });
    expect(readFileSync(count, 'utf8')).toBe('x');
    await claudeCompat(claude, '9.9.10', { file });
    expect(readFileSync(count, 'utf8')).toBe('xx');
  });

  it('non decide se claude non lavora (accesso, rete)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jeko-compat-test-'));
    const fake = join(dir, 'fake.mjs');
    writeFileSync(fake, `console.error('Not logged in'); process.exit(1);`);
    const file = join(dir, 'claude-compat.json');
    expect(await claudeCompat([process.execPath, fake], '1.0.0', { file })).toBeNull();
  });
});
