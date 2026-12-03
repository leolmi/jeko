import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, isAbsolute, join, normalize } from 'node:path';
import type { Attachment } from '@jeko/shared';
import { readJson, writeJson } from '../data/files.js';

/** Dopo quanto una copia mai inviata si considera abbandonata (30 giorni). */
export const ABANDONED_MS = 30 * 24 * 60 * 60 * 1000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Nomi riservati di Windows: non si possono usare come nome di file. */
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;

/**
 * Nome di file sicuro su ogni sistema: senza cartelle, caratteri vietati, punti o spazi in
 * fondo, nomi riservati; `file` se non resta niente.
 */
export function safeName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const clean = base
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"|?*\u0000-\u001f]/g, '_')
    .replace(/[. ]+$/, '')
    .trim()
    .slice(0, 200);
  if (!clean || /^\.+$/.test(clean)) return 'file';
  return RESERVED.test(clean) ? `_${clean}` : clean;
}

/**
 * Copie da passare all'agente (incollate o trascinate), in `attachments/<id>/`: il file col
 * suo nome, così l'agente lo vede com'era, e `meta.json` con i dati dell'allegato.
 */
export class AttachmentStore {
  private readonly dir: string;

  constructor(dataDir: string) {
    this.dir = join(dataDir, 'attachments');
  }

  /**
   * Toglie le copie mai inviate più vecchie di `maxAgeMs` (bozze abbandonate): quelle inviate
   * sono già nella cartella del loro task. Restituisce quante ne ha tolte.
   */
  prune(maxAgeMs = ABANDONED_MS, now = Date.now()): number {
    if (!existsSync(this.dir)) return 0;
    let removed = 0;
    for (const d of readdirSync(this.dir, { withFileTypes: true })) {
      if (!d.isDirectory() || !UUID.test(d.name)) continue;
      const folder = join(this.dir, d.name);
      try {
        if (now - statSync(folder).mtimeMs <= maxAgeMs) continue;
        rmSync(folder, { recursive: true, force: true });
        removed++;
      } catch {
        /* in uso o già tolta: ci si riprova al prossimo avvio */
      }
    }
    return removed;
  }

  add(name: string, content: Buffer, mime?: string): Attachment {
    const id = randomUUID();
    const folder = join(this.dir, id);
    mkdirSync(folder, { recursive: true });
    const file = safeName(name);
    const path = join(folder, file);
    writeFileSync(path, content);
    const attachment: Attachment = {
      id,
      kind: 'copy',
      name: file,
      path,
      ...(mime && { mime }),
      size: content.length,
    };
    writeJson(join(folder, 'meta.json'), attachment);
    return attachment;
  }

  get(id: string): Attachment | null {
    if (!UUID.test(id)) return null;
    const meta = join(this.dir, id, 'meta.json');
    const a = readJson<Attachment | null>(meta, null);
    return a && existsSync(a.path) ? a : null;
  }

  /**
   * Collegamenti ai percorsi dati (file o cartelle del PC): solo quelli assoluti che esistono,
   * senza doppioni.
   */
  links(paths: readonly string[]): Attachment[] {
    const out: Attachment[] = [];
    for (const raw of paths) {
      if (!isAbsolute(raw)) continue;
      const path = normalize(raw);
      if (out.some((a) => a.path === path)) continue;
      let size: number | undefined;
      try {
        const s = statSync(path);
        if (s.isFile()) size = s.size;
      } catch {
        continue;
      }
      out.push({
        id: randomUUID(),
        kind: 'link',
        name: basename(path) || path,
        path,
        ...(size !== undefined && { size }),
      });
    }
    return out;
  }

  /**
   * Allegati di un messaggio da inviare, verificati: le copie com'erano salvate qui (il
   * percorso mandato da fuori non conta), i collegamenti se il percorso esiste. Null se uno
   * non va.
   */
  resolve(list: readonly Attachment[]): Attachment[] | null {
    const out: Attachment[] = [];
    for (const a of list) {
      if (a.kind === 'copy') {
        const saved = this.get(a.id);
        if (!saved) return null;
        out.push(saved);
      } else {
        if (!isAbsolute(a.path) || !existsSync(a.path)) return null;
        out.push(a);
      }
    }
    return out;
  }

  /**
   * Sposta le copie nella cartella del task (`runs/<id>/attachments/<id>/`): vanno via con
   * lui. Gli allegati coi percorsi nuovi; i collegamenti restano dove sono.
   */
  move(list: readonly Attachment[], dir: string): Attachment[] {
    return list.map((a) => {
      if (a.kind !== 'copy') return a;
      const from = join(this.dir, a.id);
      const to = join(dir, a.id);
      mkdirSync(dir, { recursive: true });
      renameSync(from, to);
      rmSync(join(to, 'meta.json'), { force: true });
      return { ...a, path: join(to, a.name) };
    });
  }

  remove(id: string): boolean {
    if (!UUID.test(id) || !existsSync(join(this.dir, id))) return false;
    rmSync(join(this.dir, id), { recursive: true, force: true });
    return true;
  }
}
