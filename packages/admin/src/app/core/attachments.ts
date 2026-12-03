import { HttpClient } from '@angular/common/http';
import { effect, inject, Injectable, signal } from '@angular/core';
import { ATTACHMENT_MAX_BYTES, type Attachment } from '@jeko/shared';
import { firstValueFrom } from 'rxjs';
import { attachmentName } from '../workspace/attachment-list';
import { storage } from './storage';

function readDrafts(): Record<string, Attachment[]> {
  try {
    return JSON.parse(storage.get('attachments') ?? '{}') as Record<string, Attachment[]>;
  } catch {
    return {};
  }
}

/** File non caricato: troppo grande o rifiutato dal servizio. */
export interface AttachmentFailure {
  name: string;
  tooBig: boolean;
}

/**
 * Allegati della chat non ancora inviati, per progetto, come il testo: le copie (incollate o
 * trascinate) si salvano subito nel servizio locale, che ne dà il percorso per l'agente.
 */
@Injectable({ providedIn: 'root' })
export class Attachments {
  private readonly http = inject(HttpClient);
  readonly drafts = signal<Record<string, Attachment[]>>(readDrafts());
  /** Caricamenti in corso, per progetto. */
  readonly uploading = signal<Record<string, number>>({});

  constructor() {
    effect(() => storage.set('attachments', JSON.stringify(this.drafts())));
  }

  of(projectId: string): Attachment[] {
    return this.drafts()[projectId] ?? [];
  }

  /** URL del file per l'anteprima (solo le copie). */
  url(a: Attachment): string {
    return `/api/attachments/${a.id}`;
  }

  /** Carica i file e li aggiunge al progetto; restituisce quelli non riusciti. */
  async upload(projectId: string, files: File[]): Promise<AttachmentFailure[]> {
    const failed: AttachmentFailure[] = [];
    await Promise.all(
      files.map(async (file) => {
        const name = attachmentName(file, new Date());
        if (file.size > ATTACHMENT_MAX_BYTES) {
          failed.push({ name, tooBig: true });
          return;
        }
        this.busy(projectId, 1);
        try {
          const a = await firstValueFrom(
            this.http.post<Attachment>('/api/attachments', file, {
              params: { name },
              headers: { 'content-type': file.type || 'application/octet-stream' },
            }),
          );
          this.add(projectId, a);
        } catch {
          failed.push({ name, tooBig: false });
        } finally {
          this.busy(projectId, -1);
        }
      }),
    );
    return failed;
  }

  /**
   * Collega dei file del PC col dialogo dei file (aperto dal runner), partendo dalla cartella
   * del progetto: quanti ne ha aggiunti (0 se annullato).
   */
  async pick(projectId: string, start?: string): Promise<number> {
    this.busy(projectId, 1);
    try {
      const list = await firstValueFrom(
        this.http.post<Attachment[]>('/api/attachments/pick', start ? { start } : {}),
      );
      list.forEach((a) => this.add(projectId, a));
      return list.length;
    } finally {
      this.busy(projectId, -1);
    }
  }

  /**
   * Collega i percorsi incollati, solo se esistono tutti (altrimenti era testo): true se
   * collegati.
   */
  async link(projectId: string, paths: string[]): Promise<boolean> {
    const list = await firstValueFrom(
      this.http.post<Attachment[]>('/api/attachments/links', { paths }),
    );
    if (list.length < new Set(paths).size) return false;
    list.forEach((a) => this.add(projectId, a));
    return true;
  }

  add(projectId: string, a: Attachment): void {
    // Lo stesso file collegato due volte resta uno.
    if (a.kind === 'link' && this.of(projectId).some((x) => x.path === a.path)) return;
    this.drafts.update((d) => ({ ...d, [projectId]: [...(d[projectId] ?? []), a] }));
  }

  /** Toglie l'allegato dalla chat; una copia si cancella anche dal disco. */
  remove(projectId: string, a: Attachment): void {
    this.drop(projectId, a.id);
    if (a.kind === 'copy') this.http.delete(this.url(a)).subscribe({ error: () => undefined });
  }

  /** Inviato il messaggio: gli allegati passano al task, la chat si svuota (i file restano). */
  clear(projectId: string): void {
    this.drafts.update((d) => {
      const { [projectId]: _, ...rest } = d;
      return rest;
    });
  }

  private drop(projectId: string, id: string): void {
    this.drafts.update((d) => {
      const left = (d[projectId] ?? []).filter((x) => x.id !== id);
      const { [projectId]: _, ...rest } = d;
      return left.length ? { ...rest, [projectId]: left } : rest;
    });
  }

  private busy(projectId: string, delta: number): void {
    this.uploading.update((u) => {
      const n = (u[projectId] ?? 0) + delta;
      const { [projectId]: _, ...rest } = u;
      return n > 0 ? { ...rest, [projectId]: n } : rest;
    });
  }
}
