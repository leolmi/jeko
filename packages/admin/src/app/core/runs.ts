import { HttpClient } from '@angular/common/http';
import { inject, Injectable, signal } from '@angular/core';
import {
  DIRECT_FOLLOW_UP,
  type Answer,
  type Attachment,
  type CreateProjectRun,
  type PromptRecord,
  type RunSummary,
  type StartRun,
} from '@jeko/shared';
import { firstValueFrom, tap, type Observable } from 'rxjs';
import { Realtime } from './realtime';

/** Una nuova sessione prende il nome dal primo messaggio che l'utente le manda. */
export function named<T extends RunSummary>(run: T, p: PromptRecord): T {
  if (!run.blank || run.request || p.runId !== run.id) return run;
  if (p.prompt.stepId !== DIRECT_FOLLOW_UP || p.answer?.kind !== 'ask') return run;
  const text = p.answer.value?.trim();
  return text ? { ...run, request: text } : run;
}

/** Elenco delle run, tenuto aggiornato dagli eventi del server. */
@Injectable({ providedIn: 'root' })
export class Runs {
  private readonly http = inject(HttpClient);
  readonly list = signal<RunSummary[]>([]);
  readonly loaded = signal(false);
  /**
   * Task diretto aperto nella pagina, in attesa del messaggio seguente: il composer lo manda lì
   * invece di avviare un task nuovo.
   */
  readonly followUp = signal<{
    runId: string;
    promptId: string;
    cwd: string | null;
    /** Sessione aperta fuori da Jeko (nome del programma): finché non si riprende non si scrive. */
    paused: string | null;
  } | null>(null);
  /**
   * Task chiuso aperto nella pagina: il composer avvisa che ne avvia uno nuovo, che continua
   * da questo se `fork` (task diretto con una sessione di claude).
   */
  readonly closed = signal<{ id: string; cwd: string | null; fork: boolean } | null>(null);

  constructor() {
    const rt = inject(Realtime);
    this.reload();
    rt.onReconnect(() => this.reload());
    rt.on((msg) => {
      if (msg.type === 'runs.removed') return this.drop(msg.ids);
      if (msg.type === 'run.path') {
        const { runId, path } = msg;
        return this.list.update((runs) => runs.map((r) => (r.id === runId ? { ...r, path } : r)));
      }
      if (msg.type === 'run.external') {
        const { runId, external } = msg;
        return this.list.update((runs) =>
          runs.map((r) => {
            if (r.id !== runId) return r;
            const { external: _, ...rest } = r;
            return external ? { ...rest, external } : rest;
          }),
        );
      }
      if (msg.type === 'run.prompt') {
        return this.list.update((runs) => runs.map((r) => named(r, msg.prompt)));
      }
      if (msg.type !== 'run.status') return;
      const known = this.list().some((r) => r.id === msg.runId);
      if (!known) return this.reload();
      this.list.update((runs) =>
        runs.map((r) =>
          r.id === msg.runId
            ? { ...r, status: msg.status, error: msg.error, updatedAt: new Date().toISOString() }
            : r,
        ),
      );
    });
  }

  reload(): void {
    this.http.get<RunSummary[]>('/api/runs').subscribe({
      next: (runs) => {
        this.list.set(runs);
        this.loaded.set(true);
      },
      error: () => this.loaded.set(true),
    });
  }

  /** Messaggio seguente di un task diretto; null lo chiude. */
  continue(
    runId: string,
    promptId: string,
    value: string | null,
    attachments: Attachment[] = [],
  ): Observable<unknown> {
    const answer: Answer = { kind: 'ask', value, ...(attachments.length && { attachments }) };
    return this.http.post(`/api/runs/${runId}/prompts/${promptId}`, answer);
  }

  /** Chiude il task diretto e ne apre uno nuovo, vuoto, con le stesse caratteristiche. */
  renew(runId: string): Observable<RunSummary> {
    return this.add(this.http.post<RunSummary>(`/api/runs/${runId}/renew`, {}));
  }

  /** Riprende in Jeko la sessione aperta fuori; `closed` se non esisteva più (task chiuso). */
  resumeSession(runId: string): Observable<{ closed: boolean }> {
    return this.http.post<{ closed: boolean }>(`/api/runs/${runId}/session/resume`, {});
  }

  /** Elimina i task conclusi fra quelli dati; il server ignora quelli ancora aperti. */
  async remove(ids: string[]): Promise<void> {
    if (!ids.length) return;
    const { removed } = await firstValueFrom(
      this.http.post<{ removed: string[] }>('/api/runs/remove', { ids }),
    );
    this.drop(removed);
  }

  private drop(ids: string[]): void {
    const gone = new Set(ids);
    this.list.update((runs) => runs.filter((r) => !gone.has(r.id)));
  }

  start(body: StartRun): Observable<RunSummary> {
    return this.add(this.http.post<RunSummary>('/api/runs', body));
  }

  /** Nuovo progetto creato da Jeko, da un template o dalla sola richiesta. */
  createProject(body: CreateProjectRun): Observable<RunSummary> {
    return this.add(this.http.post<RunSummary>('/api/projects/create', body));
  }

  private add(req: Observable<RunSummary>): Observable<RunSummary> {
    return req.pipe(
      tap((run) => this.list.update((runs) => [run, ...runs.filter((r) => r.id !== run.id)])),
    );
  }
}
