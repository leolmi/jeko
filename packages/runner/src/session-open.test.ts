import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import type { AgentDriver } from './agents/driver.js';
import type { Opener } from './open-with.js';
import { terminalScript } from './platform/windows-session.js';
import {
  checkSession,
  openSession,
  sessionTargets,
  TERMINAL_TARGET,
  validSessionId,
  type SessionDeps,
} from './session-open.js';

const ID = '0b6f1c2e-1111-4222-8333-944455556666';

const agent = (external?: AgentDriver['external']) =>
  ({ id: 'a', label: 'Agente', command: ['agente'], ...(external && { external }) }) as AgentDriver;

const withLink = agent({
  terminalLabel: 'Agente nel terminale',
  resumeArgs: (id) => ['--resume', id],
  links: [
    { ide: 'vscode', label: 'Agente in VS Code', uri: (id) => `vscode://x/open?session=${id}` },
  ],
  exists: (id) => id === ID,
});

function deps(installed: Opener[] = [], busy = 0) {
  return {
    openers: async () => installed,
    runInTerminal: vi.fn(async () => undefined),
    openUri: vi.fn(async () => undefined),
    countProcesses: vi.fn(async () => busy),
    linkDelayMs: 0,
  } satisfies SessionDeps;
}

const vscode = (open = vi.fn(async () => undefined)): Opener => ({
  id: 'vscode',
  label: 'VS Code',
  kind: 'ide',
  open,
});

describe('sessione fuori da Jeko', () => {
  it('senza riapertura nell’agente non offre niente', async () => {
    expect(await sessionTargets(agent(), deps())).toEqual([]);
    await expect(openSession(agent(), deps(), TERMINAL_TARGET, ID, tmpdir())).rejects.toThrow(
      'non riapre',
    );
  });

  it('offre il terminale e i link solo con l’IDE installato', async () => {
    expect((await sessionTargets(withLink, deps())).map((t) => t.id)).toEqual([TERMINAL_TARGET]);
    const all = await sessionTargets(withLink, deps([vscode()]));
    expect(all).toEqual([
      { id: TERMINAL_TARGET, label: 'Agente nel terminale', kind: 'terminal' },
      { id: 'session-vscode', label: 'Agente in VS Code', kind: 'ide' },
    ]);
  });

  it('nel terminale riprende la sessione col comando dell’agente', async () => {
    const d = deps();
    await openSession(withLink, d, TERMINAL_TARGET, ID, tmpdir());
    expect(d.runInTerminal).toHaveBeenCalledWith(
      ['agente', '--resume', ID],
      tmpdir(),
      `jeko-${ID}`,
    );
  });

  it('nell’IDE apre prima la cartella e poi il link', async () => {
    const open = vi.fn(async () => undefined);
    const d = deps([vscode(open)]);
    await openSession(withLink, d, 'session-vscode', ID, tmpdir());
    expect(open).toHaveBeenCalledWith(tmpdir());
    expect(d.openUri).toHaveBeenCalledWith(`vscode://x/open?session=${ID}`);
    await expect(openSession(withLink, deps(), 'session-vscode', ID, tmpdir())).rejects.toThrow(
      'non trovato',
    );
  });

  it('rifiuta id che finirebbero male in script e righe di comando', async () => {
    expect(validSessionId(ID)).toBe(true);
    expect(validSessionId('a" & del *')).toBe(false);
    await expect(openSession(withLink, deps(), TERMINAL_TARGET, 'a&b', tmpdir())).rejects.toThrow(
      'non valida',
    );
  });

  it('dice se la sessione è aperta altrove e se esiste ancora', async () => {
    expect(await checkSession(withLink, deps([], 1), ID)).toEqual({ busy: true, exists: true });
    expect(await checkSession(withLink, deps(), 'altra')).toEqual({ busy: false, exists: false });
    expect(await checkSession(agent(), deps(), ID)).toEqual({ busy: false, exists: null });
  });

  it('lo script di Windows entra nella cartella e mette tra virgolette i percorsi con spazi', () => {
    const s = terminalScript(['C:\\Program Files\\a\\agente.exe', '--resume', ID], 'C:\\x y');
    expect(s.split('\r\n')).toEqual([
      '@echo off',
      'chcp 65001 >nul',
      'cd /d "C:\\x y"',
      `"C:\\Program Files\\a\\agente.exe" --resume ${ID}`,
      '',
    ]);
  });
});
