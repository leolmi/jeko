import { HttpClient } from '@angular/common/http';
import { computed, effect, inject, Injectable, signal } from '@angular/core';
import type { CreateNote, Note, UpdateNote } from '@jeko/shared';
import { firstValueFrom } from 'rxjs';
import { Projects } from './projects';
import { storage } from './storage';

/** Chiave delle note senza progetto: diventano la richiesta di un progetto nuovo. */
export const NEW_PROJECT = '_new';

function readPending(): Record<string, string[]> {
  try {
    return JSON.parse(storage.get('notes.pending') ?? '{}') as Record<string, string[]>;
  } catch {
    return {};
  }
}

/**
 * Note (idee e problemi), con o senza progetto. "Crea task" mette il testo nella chat del
 * progetto (o nella richiesta di un progetto nuovo) e la mette in lavorazione: resta in attesa
 * finché il task non parte, poi si lega a lui. Chiuso il task, la nota è lavorata (esce
 * dall'elenco) o torna da fare; in lavorazione si può sempre sbloccare.
 */
@Injectable({ providedIn: 'root' })
export class Notes {
  private readonly http = inject(HttpClient);
  private readonly projects = inject(Projects);
  readonly list = signal<Note[]>([]);
  readonly loaded = signal(false);
  /** Note ancora da trasformare in task. */
  readonly todo = computed(() => this.list().filter((n) => !n.status));
  /** Note da fare o in lavorazione: quelle lavorate escono dall'elenco. */
  readonly open = computed(() => this.list().filter((n) => n.status !== 'done'));
  /** Note messe in una chat e non ancora diventate un task, per progetto (o `NEW_PROJECT`). */
  readonly pending = signal<Record<string, string[]>>(readPending());

  constructor() {
    effect(() => storage.set('notes.pending', JSON.stringify(this.pending())));
  }

  load(): void {
    this.http.get<Note[]>('/api/notes').subscribe({
      next: (notes) => {
        this.list.set(notes);
        this.loaded.set(true);
      },
      error: () => this.loaded.set(true),
    });
  }

  async add(body: CreateNote): Promise<void> {
    const note = await firstValueFrom(this.http.post<Note>('/api/notes', body));
    this.list.update((l) => [note, ...l]);
  }

  async update(note: Note, body: UpdateNote): Promise<void> {
    const saved = await firstValueFrom(this.http.patch<Note>(`/api/notes/${note.id}`, body));
    this.list.update((l) => l.map((n) => (n.id === saved.id ? saved : n)));
  }

  async remove(note: Note): Promise<void> {
    await firstValueFrom(this.http.delete(`/api/notes/${note.id}`));
    this.list.update((l) => l.filter((n) => n.id !== note.id));
    this.unpend(note);
  }

  isPending(note: Note): boolean {
    return (this.pending()[note.projectId ?? NEW_PROJECT] ?? []).includes(note.id);
  }

  /** In lavorazione: messa in una chat o in un task, non va ripresa. */
  isWorking(note: Note): boolean {
    return note.status === 'working';
  }

  /** Note in lavorazione nel task. */
  ofRun(runId: string): Note[] {
    return this.list().filter((n) => n.runId === runId && n.status === 'working');
  }

  /**
   * Mette la nota in lavorazione, in attesa di diventare un task. Con un progetto il testo va
   * nella sua chat, in fondo a quello già scritto (o al suo posto, con `replace`); senza, lo
   * prende la pagina del nuovo progetto.
   */
  toTask(note: Note, { replace = false } = {}): void {
    const key = note.projectId ?? NEW_PROJECT;
    if (!this.isWorking(note)) this.patch(note.id, { status: 'working' });
    if (replace && note.projectId) {
      // Il testo della chat diventa solo questa nota: le altre messe lì tornano da fare.
      for (const id of this.pending()[key] ?? [])
        if (id !== note.id) this.patch(id, { status: null });
      this.pending.update((p) => ({ ...p, [key]: [note.id] }));
      this.projects.setDraft(note.projectId, note.body);
    } else if (!this.isPending(note)) {
      this.pending.update((p) => ({ ...p, [key]: [...(p[key] ?? []), note.id] }));
      if (note.projectId) {
        const draft = (this.projects.drafts()[note.projectId] ?? '').trim();
        this.projects.setDraft(note.projectId, draft ? `${draft}\n\n${note.body}` : note.body);
      }
    }
    if (note.projectId) this.projects.activeId.set(note.projectId);
  }

  /** Testo delle note in attesa di un progetto nuovo. */
  newProjectRequest(): string {
    const ids = this.pending()[NEW_PROJECT] ?? [];
    return this.list()
      .filter((n) => ids.includes(n.id))
      .map((n) => n.body)
      .join('\n\n');
  }

  /** La chat è stata svuotata prima di inviarla: le note messe lì tornano da fare. */
  dropPending(key: string): void {
    for (const id of this.pending()[key] ?? []) this.patch(id, { status: null });
    this.clearPending(key);
  }

  /** Il task è partito (o è continuato): le note in attesa si legano a lui. */
  linkRun(key: string, runId: string): void {
    const ids = this.pending()[key] ?? [];
    this.clearPending(key);
    for (const id of ids) this.patch(id, { runId, status: 'working' });
  }

  /** Chiuso il task: le sue note sono lavorate (escono dall'elenco) o tornano da fare. */
  settleRun(runId: string, done: boolean): void {
    for (const n of this.ofRun(runId)) this.settle(n, done);
  }

  /** Lavorata (esce dall'elenco) o di nuovo da fare (sbloccata). Una nota fissa resta da fare. */
  settle(note: Note, done: boolean): void {
    this.unpend(note);
    this.patch(note.id, done && !note.pinned ? { status: 'done' } : { status: null, runId: null });
  }

  /** Fissa (resta dopo il lavoro, si ripete in coda) o di nuovo normale. */
  pin(note: Note, pinned: boolean): Promise<void> {
    return this.update(note, { pinned });
  }

  private unpend(note: Note): void {
    const key = note.projectId ?? NEW_PROJECT;
    const ids = (this.pending()[key] ?? []).filter((x) => x !== note.id);
    if (ids.length) this.pending.update((p) => ({ ...p, [key]: ids }));
    else this.clearPending(key);
  }

  private clearPending(key: string): void {
    if (!this.pending()[key]) return;
    this.pending.update((p) => {
      const { [key]: _gone, ...rest } = p;
      return rest;
    });
  }

  private patch(id: string, body: UpdateNote): void {
    this.http.patch<Note>(`/api/notes/${id}`, body).subscribe({
      next: (saved) => this.list.update((l) => l.map((n) => (n.id === id ? saved : n))),
      error: () => undefined,
    });
  }
}
