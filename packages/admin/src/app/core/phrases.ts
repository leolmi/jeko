import { HttpClient } from '@angular/common/http';
import { inject, Injectable, signal } from '@angular/core';
import { suggestPhrase, type Phrase } from '@jeko/shared';
import { firstValueFrom } from 'rxjs';

/**
 * Messaggi frequenti (sul server, condivisi tra app installata e sviluppo): il server li conta a
 * ogni invio, qui si leggono per suggerire in grigio il resto del messaggio che si sta scrivendo.
 */
@Injectable({ providedIn: 'root' })
export class Phrases {
  private readonly http = inject(HttpClient);
  readonly list = signal<Phrase[]>([]);

  constructor() {
    this.load();
  }

  /** Da richiamare dopo un invio: il conteggio è cambiato. */
  load(): void {
    this.http.get<Phrase[]>('/api/phrases').subscribe({
      next: (l) => this.list.set(l),
      error: () => undefined,
    });
  }

  /** Il resto del messaggio frequente che comincia come `draft`, o null. */
  suggest(draft: string): string | null {
    return suggestPhrase(draft, this.list(), new Date());
  }

  async pin(text: string): Promise<void> {
    await firstValueFrom(this.http.post<Phrase>('/api/phrases', { text }));
    this.load();
  }

  async setPinned(p: Phrase, pinned: boolean): Promise<void> {
    await firstValueFrom(this.http.patch<Phrase>(`/api/phrases/${p.id}`, { pinned }));
    this.load();
  }

  async remove(p: Phrase): Promise<void> {
    await firstValueFrom(this.http.delete(`/api/phrases/${p.id}`));
    this.list.update((l) => l.filter((x) => x.id !== p.id));
  }
}

/** Tab o Freccia destra, col cursore in fondo al testo, accettano il suggerimento. */
export function acceptsPhrase(e: KeyboardEvent): boolean {
  if (e.isComposing || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return false;
  if (e.key !== 'Tab' && e.key !== 'ArrowRight') return false;
  const a = e.target as HTMLTextAreaElement;
  return a.selectionStart === a.selectionEnd && a.selectionEnd === a.value.length;
}
