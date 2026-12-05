import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import { findOpener, openInChat, openWith, type Opener } from './open-with.js';
import { newestFirst, parseVsWhere } from './platform/windows-openers.js';

describe('apri con', () => {
  it('apre la cartella col programma scelto', async () => {
    const open = vi.fn(async () => undefined);
    const find = async (): Promise<Opener[]> => [{ id: 'x', label: 'X', kind: 'ide', open }];
    await openWith(find, 'x', tmpdir());
    expect(open).toHaveBeenCalledWith(tmpdir());
    await expect(openWith(find, 'y', tmpdir())).rejects.toThrow('non trovato');
    await expect(openWith(find, 'x', '/non/esiste')).rejects.toThrow('inesistente');
  });

  it('dalla chat trova il programma per id o nome, anche in parte', () => {
    const list: Opener[] = [
      { id: 'powershell', label: 'PowerShell', kind: 'terminal', open: vi.fn() },
      { id: 'git-bash', label: 'Bash (Git)', kind: 'terminal', open: vi.fn() },
      { id: 'vscode', label: 'VS Code', kind: 'ide', open: vi.fn() },
    ];
    expect(findOpener(list, 'PowerShell')?.id).toBe('powershell');
    expect(findOpener(list, 'vs code')?.id).toBe('vscode');
    expect(findOpener(list, 'bash')?.id).toBe('git-bash');
    expect(findOpener(list, 'zsh')).toBeUndefined();
    expect(findOpener(list, ' ')).toBeUndefined();
  });

  it('dalla chat apre il programma o elenca quelli installati', async () => {
    const open = vi.fn(async () => undefined);
    const find = async (): Promise<Opener[]> => [
      { id: 'cmd', label: 'Console', kind: 'terminal', open },
    ];
    const programs = [{ id: 'cmd', label: 'Console', kind: 'terminal' }];
    expect(await openInChat(find, undefined, tmpdir())).toEqual({ cwd: tmpdir(), programs });
    expect(await openInChat(find, 'zsh', tmpdir())).toEqual({ cwd: tmpdir(), programs });
    expect(open).not.toHaveBeenCalled();
    expect(await openInChat(find, 'console', tmpdir())).toMatchObject({ opened: 'Console' });
    expect(open).toHaveBeenCalledWith(tmpdir());
    await expect(openInChat(find, 'cmd', '/non/esiste')).rejects.toThrow('inesistente');
  });

  it('di Visual Studio tiene solo quelli con un IDE', () => {
    const vs = { instanceId: 'a', displayName: 'VS 2022', productPath: 'C:/VS/devenv.exe' };
    const tools = { instanceId: 'b', displayName: 'Tools', productPath: 'C:/LaunchDevCmd.bat' };
    expect(parseVsWhere(JSON.stringify([vs, tools, {}]))).toEqual([vs]);
    expect(parseVsWhere('')).toEqual([]);
  });

  it('preferisce la versione più recente', () => {
    expect(newestFirst(['WebStorm 2025.9', 'WebStorm 2025.10', 'WebStorm'])).toEqual([
      'WebStorm',
      'WebStorm 2025.10',
      'WebStorm 2025.9',
    ]);
  });
});
