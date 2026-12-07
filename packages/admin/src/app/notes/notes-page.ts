import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import type { Note, NoteKind } from '@jeko/shared';
import { chatRoot, savedAgent, setChatRoot } from '../chat/chat-storage';
import { chatChain } from '../chat/essential-items';
import { I18n } from '../core/i18n';
import { Notes } from '../core/notes';
import { Projects } from '../core/projects';
import { Runs } from '../core/runs';
import { Icon } from '../ui/icon';
import { Md } from '../ui/md';
import { Menu, MENU_ITEM } from '../ui/menu';
import { Segmented, type SegmentOption } from '../ui/segmented';
import { storage } from '../core/storage';
import { canMerge, mergedBody, parseCollapsed, toggleId } from './note-merge';
import { noteChatPlan } from './note-to-chat';

interface Group {
  /** Id del progetto; '' = senza progetto. */
  id: string;
  name: string;
  notes: Note[];
}

/**
 * Note ancora da lavorare, raggruppate per progetto: idee e problemi visti, in pratica dei
 * prompt. Senza progetto possono diventare un progetto nuovo.
 */
@Component({
  selector: 'jk-notes-page',
  imports: [RouterLink, Icon, Md, Menu, Segmented],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block h-full overflow-y-auto' },
  template: `
    <div class="mx-auto max-w-3xl px-6 py-6">
      <h2 class="text-xl font-semibold tracking-tight">{{ i18n.t('notes.title') }}</h2>

      <!-- Nuova nota: si scrive al volo, Ctrl+Invio per aggiungerla. -->
      <div class="mt-4 rounded-xl border border-line bg-surface p-3">
        <textarea
          class="block w-full resize-y bg-transparent font-mono text-sm leading-relaxed outline-none"
          rows="3"
          [attr.aria-label]="i18n.t('notes.new')"
          [placeholder]="i18n.t('notes.placeholder')"
          [value]="body()"
          (input)="body.set($any($event.target).value)"
          (keydown.control.enter)="add()"
        ></textarea>
        <div class="mt-2 flex flex-wrap items-center gap-3">
          <jk-segmented [label]="i18n.t('notes.kind')" [options]="kinds()" [(value)]="kind" />
          <select
            class="jk-input w-auto max-w-56 py-1.5"
            [attr.aria-label]="i18n.t('notes.project')"
            [value]="projectId()"
            (change)="projectId.set($any($event.target).value)"
          >
            <option value="">{{ i18n.t('notes.noProject') }}</option>
            @for (p of projectOptions(); track p.id) {
              <option [value]="p.id">{{ p.name }}</option>
            }
          </select>
          @if (error()) {
            <span class="text-xs text-red-600 dark:text-red-400">{{ i18n.t('notes.error') }}</span>
          }
          <button
            type="button"
            class="jk-btn-primary ml-auto"
            [disabled]="!body().trim() || saving()"
            (click)="add()"
          >
            <jk-icon name="add" [size]="16" />
            {{ i18n.t('notes.add') }}
          </button>
        </div>
      </div>

      @for (g of groups(); track g.id) {
        @let closed = collapsed().includes(g.id);
        <section class="mt-7">
          <!-- Il gruppo si comprime: resta il nome con il numero delle note. -->
          <h3 class="mb-2">
            <button
              type="button"
              class="flex items-center gap-1 rounded px-1 text-xs font-medium tracking-wide text-faint uppercase hover:text-fg"
              [attr.aria-expanded]="!closed"
              (click)="toggleGroup(g.id)"
            >
              <jk-icon [name]="closed ? 'chevron_right' : 'expand_more'" [size]="16" />
              {{ g.name }}
              <span class="font-normal tabular-nums">({{ g.notes.length }})</span>
            </button>
          </h3>
          <ul class="flex flex-col gap-2" [hidden]="closed">
            @for (n of g.notes; track n.id) {
              <!-- Una nota da fare trascinata su un'altra le aggiunge il suo testo. -->
              <li
                class="flex flex-wrap items-start gap-x-3 gap-y-2 rounded-xl border border-line bg-surface px-4 py-3"
                [attr.draggable]="!n.status && editing() !== n.id"
                [class.cursor-grab]="!n.status && editing() !== n.id"
                [class.opacity-50]="dragging()?.id === n.id"
                [class.ring-2]="dropOn() === n.id"
                [class.ring-accent]="dropOn() === n.id"
                [title]="n.status ? '' : i18n.t('notes.merge.drag')"
                (dragstart)="dragStart($event, n)"
                (dragover)="dragOver($event, n)"
                (dragleave)="dragLeave($event, n)"
                (drop)="drop($event, n)"
                (dragend)="dragEnd()"
              >
                <span
                  class="mt-0.5 shrink-0"
                  [class]="n.kind === 'idea' ? 'text-amber-500' : 'text-red-500'"
                  [title]="i18n.t(n.kind === 'idea' ? 'notes.idea' : 'notes.issue')"
                  role="img"
                  [attr.aria-label]="i18n.t(n.kind === 'idea' ? 'notes.idea' : 'notes.issue')"
                >
                  <jk-icon [name]="n.kind === 'idea' ? 'lightbulb' : 'bug_report'" [size]="18" />
                </span>
                @if (editing() === n.id) {
                  <div class="flex min-w-48 flex-1 flex-col gap-2">
                    <textarea
                      class="jk-input min-h-24 w-full font-mono text-sm"
                      [attr.aria-label]="i18n.t('notes.edit')"
                      [value]="editBody()"
                      (input)="editBody.set($any($event.target).value)"
                      (keydown.control.enter)="save(n)"
                      (keydown.escape)="editing.set(null)"
                    ></textarea>
                    <div class="flex flex-wrap items-center gap-2">
                      <jk-segmented
                        [label]="i18n.t('notes.kind')"
                        [options]="kinds()"
                        [(value)]="editKind"
                      />
                      <select
                        class="jk-input w-auto max-w-56 py-1.5"
                        [attr.aria-label]="i18n.t('notes.project')"
                        [value]="editProject()"
                        (change)="editProject.set($any($event.target).value)"
                      >
                        <option value="">{{ i18n.t('notes.noProject') }}</option>
                        @for (p of projectOptions(); track p.id) {
                          <option [value]="p.id">{{ p.name }}</option>
                        }
                      </select>
                      <button
                        type="button"
                        class="jk-btn-ghost ml-auto"
                        (click)="editing.set(null)"
                      >
                        {{ i18n.t('notes.cancel') }}
                      </button>
                      <button
                        type="button"
                        class="jk-btn-primary"
                        [disabled]="!editBody().trim()"
                        (click)="save(n)"
                      >
                        {{ i18n.t('notes.save') }}
                      </button>
                    </div>
                  </div>
                } @else {
                  <div class="min-w-48 flex-1">
                    <jk-md [text]="n.body" />
                    <p class="mt-1 flex items-center gap-2 text-xs text-faint">
                      <span [title]="i18n.dateTime(n.createdAt)">{{ i18n.ago(n.createdAt) }}</span>
                      @if (notes.isPending(n)) {
                        <span class="text-amber-700 dark:text-amber-400">{{
                          i18n.t(n.projectId ? 'notes.pending' : 'notes.pending.new')
                        }}</span>
                      } @else if (n.runId && notes.isWorking(n)) {
                        <a
                          class="text-amber-700 underline hover:text-fg dark:text-amber-400"
                          [routerLink]="['/runs', n.runId]"
                          >{{ i18n.t('notes.working.run') }}</a
                        >
                      } @else if (notes.isWorking(n)) {
                        <span class="text-amber-700 dark:text-amber-400">{{
                          i18n.t('notes.working')
                        }}</span>
                      }
                    </p>
                  </div>
                  <jk-menu class="ml-auto shrink-0" [label]="i18n.t('notes.menu')">
                    <jk-icon trigger name="more_vert" [size]="18" />
                    <button type="button" role="menuitem" [class]="ITEM" (click)="toChat(n)">
                      <jk-icon name="forum" [size]="16" class="text-faint" />
                      {{ i18n.t('notes.toChat') }}
                    </button>
                    @if (notes.isWorking(n)) {
                      <button
                        type="button"
                        role="menuitem"
                        [class]="ITEM"
                        [title]="i18n.t('notes.restore.hint')"
                        (click)="notes.settle(n, false)"
                      >
                        <jk-icon name="undo" [size]="16" class="text-faint" />
                        {{ i18n.t('notes.restore') }}
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        [class]="ITEM"
                        (click)="notes.settle(n, true)"
                      >
                        <jk-icon name="check" [size]="16" class="text-faint" />
                        {{ i18n.t('notes.done') }}
                      </button>
                    } @else {
                      <button
                        type="button"
                        role="menuitem"
                        [class]="ITEM"
                        [title]="i18n.t(n.projectId ? 'notes.toTask.hint' : 'notes.toProject.hint')"
                        (click)="toTask(n)"
                      >
                        <jk-icon name="arrow_forward" [size]="16" class="text-faint" />
                        {{ i18n.t(n.projectId ? 'notes.toTask' : 'notes.toProject') }}
                      </button>
                    }
                    <button type="button" role="menuitem" [class]="ITEM" (click)="copy(n)">
                      <jk-icon name="content_copy" [size]="16" class="text-faint" />
                      {{ i18n.t('notes.copy') }}
                    </button>
                    <hr class="my-1 border-line" />
                    <button type="button" role="menuitem" [class]="ITEM" (click)="edit(n)">
                      <jk-icon name="edit" [size]="16" class="text-faint" />
                      {{ i18n.t('notes.edit') }}
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      [class]="ITEM + ' text-red-600 dark:text-red-400'"
                      (click)="remove(n)"
                    >
                      <jk-icon name="delete" [size]="16" />
                      {{ i18n.t('notes.delete') }}
                    </button>
                  </jk-menu>
                }
              </li>
            }
          </ul>
        </section>
      } @empty {
        @if (notes.loaded()) {
          <p class="mt-10 text-center text-sm text-faint">{{ i18n.t('notes.empty') }}</p>
        }
      }
    </div>
  `,
})
export class NotesPage {
  protected readonly i18n = inject(I18n);
  protected readonly notes = inject(Notes);
  private readonly projects = inject(Projects);
  private readonly router = inject(Router);
  private readonly runs = inject(Runs);
  protected readonly ITEM = MENU_ITEM;
  /** Chat in partenza da una nota. */
  protected readonly chatting = signal(false);

  protected readonly body = signal('');
  protected readonly kind = signal<NoteKind>('idea');
  /** Progetto della nuova nota: parte da quello attivo; '' = nessuno. */
  protected readonly projectId = signal(this.projects.activeId() ?? '');
  protected readonly saving = signal(false);
  protected readonly error = signal(false);
  protected readonly editing = signal<string | null>(null);
  protected readonly editBody = signal('');
  protected readonly editKind = signal<NoteKind>('idea');
  protected readonly editProject = signal('');
  /** Gruppi compressi (id del progetto, '' = senza progetto), ricordati su questo PC. */
  protected readonly collapsed = signal(parseCollapsed(storage.get('notes.collapsed')));
  /** Nota trascinata e nota su cui cadrebbe. */
  protected readonly dragging = signal<Note | null>(null);
  protected readonly dropOn = signal<string | null>(null);

  protected readonly kinds = computed((): SegmentOption<NoteKind>[] => [
    { value: 'idea', label: this.i18n.t('notes.idea'), icon: 'lightbulb' },
    { value: 'issue', label: this.i18n.t('notes.issue'), icon: 'bug_report' },
  ]);
  protected readonly projectOptions = computed(() =>
    [...this.projects.list()].sort((a, b) => a.name.localeCompare(b.name)),
  );

  /** Note da fare o in lavorazione per progetto, in ordine di nome; senza progetto in fondo. */
  protected readonly groups = computed((): Group[] => {
    const todo = this.notes.open();
    const groups: Group[] = this.projectOptions()
      .map((p) => ({ id: p.id, name: p.name, notes: todo.filter((n) => n.projectId === p.id) }))
      .filter((g) => g.notes.length);
    const loose = todo.filter((n) => !n.projectId);
    if (loose.length) groups.push({ id: '', name: this.i18n.t('notes.noProject'), notes: loose });
    return groups;
  });

  constructor() {
    this.notes.load();
  }

  protected add(): void {
    const body = this.body().trim();
    if (!body || this.saving()) return;
    this.saving.set(true);
    this.error.set(false);
    this.notes
      .add({ body, kind: this.kind(), projectId: this.projectId() || null })
      .then(() => this.body.set(''))
      .catch(() => this.error.set(true))
      .finally(() => this.saving.set(false));
  }

  protected edit(n: Note): void {
    this.editBody.set(n.body);
    this.editKind.set(n.kind);
    this.editProject.set(n.projectId ?? '');
    this.editing.set(n.id);
  }

  protected save(n: Note): void {
    const body = this.editBody().trim();
    if (!body) return;
    this.notes
      .update(n, { body, kind: this.editKind(), projectId: this.editProject() || null })
      .then(() => this.editing.set(null))
      .catch(() => this.error.set(true));
  }

  /** Con un progetto: la sua chat, col testo pronto. Senza: un progetto nuovo. */
  protected toTask(n: Note): void {
    this.notes.toTask(n);
    void this.router.navigate([n.projectId ? '/' : '/nuovo']);
  }

  /**
   * Porta la nota nella chat essenziale ed elimina la nota, dopo conferma. Se la chat lavora
   * sullo stesso progetto la nota va in coda al suo task; altrimenti parte una chat nuova
   * (sul progetto della nota, se ce l'ha), che sostituisce quella in corso senza chiuderla.
   */
  protected toChat(n: Note): void {
    if (this.chatting()) return;
    const head = chatChain(chatRoot(), this.runs.list()).at(-1);
    const headProject = head?.parent ? (this.projects.of(head) ?? null) : null;
    const plan = noteChatPlan(head, headProject?.id ?? null, n.projectId ?? null);
    const ask =
      plan.kind === 'queue'
        ? this.i18n.t('notes.toChat.queue', { name: headProject?.name ?? '' })
        : plan.kind === 'replace'
          ? headProject
            ? this.i18n.t('notes.toChat.replaceProject', { name: headProject.name })
            : this.i18n.t('notes.toChat.replace')
          : this.i18n.t('notes.toChat.confirm');
    if (!globalThis.confirm(ask)) return;
    this.chatting.set(true);
    this.error.set(false);
    const opened = () =>
      this.notes
        .remove(n)
        .catch(() => undefined)
        .finally(() => {
          this.chatting.set(false);
          void this.router.navigate(['/chat']);
        });
    const failed = () => {
      this.chatting.set(false);
      this.error.set(true);
    };
    if (plan.kind === 'queue') {
      this.runs.enqueue(plan.runId, n.body).subscribe({ next: opened, error: failed });
      return;
    }
    const name = n.projectId ? this.projects.list().find((p) => p.id === n.projectId)?.name : null;
    const request = name ? this.i18n.t('notes.toChat.request', { name, text: n.body }) : n.body;
    const agent = savedAgent();
    const body = { request, mode: 'checkpoint' as const, direct: true, chat: true };
    // Il task della chat sostituita resta aperto: lo si ritrova tra i task del progetto.
    this.runs.start(Object.keys(agent).length ? { ...body, agent } : body).subscribe({
      next: (run) => {
        setChatRoot(run.id);
        opened();
      },
      error: failed,
    });
  }

  protected toggleGroup(id: string): void {
    const next = toggleId(this.collapsed(), id);
    this.collapsed.set(next);
    storage.set('notes.collapsed', JSON.stringify(next));
  }

  protected dragStart(e: DragEvent, n: Note): void {
    if (n.status || this.editing() === n.id) return e.preventDefault();
    this.dragging.set(n);
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', n.body);
    }
  }

  protected dragOver(e: DragEvent, n: Note): void {
    const from = this.dragging();
    if (!from || !canMerge(from, n)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    this.dropOn.set(n.id);
  }

  /** Esce davvero dalla nota, non solo verso un suo elemento interno. */
  protected dragLeave(e: DragEvent, n: Note): void {
    const to = e.relatedTarget as Node | null;
    if (this.dropOn() === n.id && !(to && (e.currentTarget as Node).contains(to)))
      this.dropOn.set(null);
  }

  /** Il testo della nota trascinata va in fondo a quella d'arrivo; la trascinata si elimina. */
  protected drop(e: DragEvent, to: Note): void {
    e.preventDefault();
    const from = this.dragging();
    this.dragEnd();
    if (!from || !canMerge(from, to)) return;
    const body = mergedBody(from, to);
    if (!body) return globalThis.alert(this.i18n.t('notes.merge.tooLong'));
    this.error.set(false);
    this.notes
      .update(to, { body })
      .then(() => this.notes.remove(from))
      .catch(() => this.error.set(true));
  }

  protected dragEnd(): void {
    this.dragging.set(null);
    this.dropOn.set(null);
  }

  protected copy(n: Note): void {
    navigator.clipboard.writeText(n.body).catch(() => this.error.set(true));
  }

  protected remove(n: Note): void {
    if (!globalThis.confirm(this.i18n.t('notes.delete.confirm', { text: n.body.slice(0, 80) })))
      return;
    this.notes.remove(n).catch(() => this.error.set(true));
  }
}
