import { describe, expect, it } from 'vitest';
import { encodeCommand } from './folder-picker.js';
import { FILE_PICKER_SCRIPT, pickedLines } from './file-picker.js';
import { run } from './spawn.js';

describe('dialogo dei file', () => {
  it('legge un percorso per riga', () => {
    expect(pickedLines('C:\\a.txt\r\nC:\\b c.png\n\n')).toEqual(['C:\\a.txt', 'C:\\b c.png']);
    expect(pickedLines('')).toEqual([]);
  });

  // Controlla la sintassi dello script senza aprire il dialogo.
  it.runIf(process.platform === 'win32')(
    'lo script è PowerShell valido',
    async () => {
      const check =
        '$errors = $null; $script = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:JEKO_SCRIPT)); ' +
        '[void][System.Management.Automation.Language.Parser]::ParseInput($script, [ref]$null, [ref]$errors); ' +
        '[Console]::Out.Write($errors.Count)';
      const res = await run(
        [
          'powershell.exe',
          '-NoProfile',
          '-NonInteractive',
          '-EncodedCommand',
          encodeCommand(check),
        ],
        {
          windowsHide: true,
          env: { ...process.env, JEKO_SCRIPT: Buffer.from(FILE_PICKER_SCRIPT).toString('base64') },
        },
      );
      expect(res.stderr).toBe('');
      expect(res.stdout).toBe('0');
    },
    30_000,
  );
});
