import { HttpClient } from '@angular/common/http';
import { inject, Injectable, signal } from '@angular/core';
import type { Sequence, SetSequence } from '@jeko/shared';
import { firstValueFrom, type Observable } from 'rxjs';
import { Notes } from './notes';
import { Realtime } from './realtime';

/**
 * Code dei progetti: le note da fare lavorate una dopo l'altra dal server, anche a pagina
 * chiusa. Quando cambiano, il server lo dice e le note si rileggono (le lavora lui).
 */
@Injectable({ providedIn: 'root' })
export class Sequences {
  private readonly http = inject(HttpClient);
  private readonly notes = inject(Notes);
  readonly list = signal<Sequence[]>([]);

  constructor() {
    const rt = inject(Realtime);
    this.load();
    rt.onReconnect(() => this.load());
    rt.on((msg) => {
      if (msg.type !== 'sequences') return;
      this.list.set(msg.sequences);
      this.notes.load();
    });
  }

  of(projectId: string): Sequence | undefined {
    return this.list().find((s) => s.projectId === projectId);
  }

  load(): void {
    this.http.get<Sequence[]>('/api/sequences').subscribe({
      next: (l) => this.list.set(l),
      error: () => undefined,
    });
  }

  set(projectId: string, body: SetSequence): Promise<void> {
    return this.call(this.http.put<Res>(`/api/sequences/${projectId}`, body), projectId);
  }

  pause(projectId: string): Promise<void> {
    return this.call(this.http.post<Res>(`/api/sequences/${projectId}/pause`, {}), projectId);
  }

  resume(projectId: string): Promise<void> {
    return this.call(this.http.post<Res>(`/api/sequences/${projectId}/resume`, {}), projectId);
  }

  async remove(projectId: string): Promise<void> {
    await firstValueFrom(this.http.delete(`/api/sequences/${projectId}`));
    this.list.update((l) => l.filter((s) => s.projectId !== projectId));
  }

  private async call(req: Observable<Res>, projectId: string): Promise<void> {
    const { sequence } = await firstValueFrom(req);
    this.list.update((l) => [
      ...l.filter((s) => s.projectId !== projectId),
      ...(sequence ? [sequence] : []),
    ]);
  }
}

interface Res {
  sequence: Sequence | null;
}
