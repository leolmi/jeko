import { encodeCommand } from './folder-picker.js';
import { run } from './spawn.js';

/** Apre il dialogo di scelta dei file (più d'uno): i percorsi scelti, vuoto se si annulla. */
export type FilePicker = (opts: { start?: string; title?: string }) => Promise<string[]>;

/** Righe non vuote dell'uscita del dialogo: un percorso per riga. */
export const pickedLines = (out: string) =>
  out
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

/**
 * Dialogo dei file di Windows (OpenFileDialog, che su Windows 10 e 11 è quello moderno di
 * Esplora risorse), con lo stesso modulo invisibile in primo piano del dialogo delle cartelle.
 */
export const FILE_PICKER_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
$owner = New-Object System.Windows.Forms.Form
$owner.FormBorderStyle = 'None'
$owner.ShowInTaskbar = $false
$owner.TopMost = $true
$owner.Opacity = 0
$owner.StartPosition = 'Manual'
$area = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$owner.Size = New-Object System.Drawing.Size(1, 1)
$owner.Location = New-Object System.Drawing.Point([int]($area.X + $area.Width / 2), [int]($area.Y + $area.Height / 3))
$owner.Show()
$owner.Activate()
$dialog = New-Object System.Windows.Forms.OpenFileDialog
$dialog.Multiselect = $true
$dialog.CheckFileExists = $true
if ($env:JEKO_PICK_TITLE) { $dialog.Title = $env:JEKO_PICK_TITLE }
if ($env:JEKO_PICK_START) { $dialog.InitialDirectory = $env:JEKO_PICK_START }
try {
  $result = $dialog.ShowDialog($owner)
} finally {
  $owner.Close()
}
if ($result -eq [System.Windows.Forms.DialogResult]::OK) {
  [Console]::Out.Write(($dialog.FileNames -join [Environment]::NewLine))
}
`;
const ENCODED = encodeCommand(FILE_PICKER_SCRIPT);

export const windowsFilePicker: FilePicker = async ({ start, title }) => {
  const res = await run(
    ['powershell.exe', '-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', ENCODED],
    {
      windowsHide: true,
      env: { ...process.env, JEKO_PICK_START: start ?? '', JEKO_PICK_TITLE: title ?? '' },
    },
  );
  if (res.code !== 0) throw new Error(res.stderr.trim() || `PowerShell è uscito con ${res.code}`);
  return pickedLines(res.stdout);
};
