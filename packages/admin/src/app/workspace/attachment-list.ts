import type { Attachment } from '@jeko/shared';

/** Estensione per i tipi che arrivano dagli appunti senza un nome vero. */
const EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
  'image/svg+xml': 'svg',
  'text/plain': 'txt',
  'text/html': 'html',
  'application/pdf': 'pdf',
};

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * Nome con cui salvare un file. Un'immagine incollata arriva come `image.png` (o senza nome):
 * diventa `incollato-AAAAMMGG-hhmmss.png`, così due incollati non si confondono.
 */
export function attachmentName(file: { name: string; type: string }, at: Date): string {
  const generic = !file.name || /^image\.\w+$/i.test(file.name);
  if (!generic) return file.name;
  const ext = file.name.split('.').pop() || EXT[file.type] || 'bin';
  const stamp =
    `${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}-` +
    `${pad(at.getHours())}${pad(at.getMinutes())}${pad(at.getSeconds())}`;
  return `incollato-${stamp}.${ext.toLowerCase()}`;
}

/** Tipi che il browser mostra da solo in un riquadro (il servizio li manda isolati). */
const FRAMED = /^(text\/|application\/(pdf|json|xml|javascript|x-yaml|yaml)$)/;

/** Come mostrare l'allegato ingrandito: immagine, riquadro del browser, o solo i dati. */
export function previewKind(a: Pick<Attachment, 'kind' | 'mime'>): 'image' | 'frame' | 'none' {
  if (a.kind !== 'copy' || !a.mime) return 'none';
  if (a.mime.startsWith('image/')) return 'image';
  return FRAMED.test(a.mime) ? 'frame' : 'none';
}

/** Dimensione leggibile: 512 B, 1,2 KB, 3,4 MB, 5,6 GB. */
export function formatSize(bytes: number, locale = 'it'): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  const mb = kb / 1024;
  const fmt = (n: number) => n.toLocaleString(locale, { maximumFractionDigits: 1 });
  if (kb < 1024) return `${fmt(kb)} KB`;
  return mb < 1024 ? `${fmt(mb)} MB` : `${fmt(mb / 1024)} GB`;
}

/** Percorso assoluto: `C:\…`, `\\server\…` o `/…` (seguito da un nome). */
const ABSOLUTE = /^(?:[a-z]:[\\/]|\\\\[^\\]+\\|\/[^/\s])/i;

/**
 * Testo incollato fatto solo di percorsi assoluti, uno per riga (anche fra virgolette, come
 * da "Copia come percorso" di Esplora risorse): i percorsi, o null se è testo qualsiasi.
 */
export function pastedPaths(text: string): string[] | null {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean);
  if (!lines.length || lines.length > 30) return null;
  return lines.every((l) => ABSOLUTE.test(l)) ? lines : null;
}
