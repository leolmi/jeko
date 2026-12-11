import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { Router, RouterLink } from '@angular/router';
import type { Note, NoteKind, RunMode, Sequence } from '@jeko/shared';
import { chatRoot, savedAgent, setChatRoot } from '../chat/chat-storage';
import { chatChain } from '../chat/essential-items';
import { Dialog } from '../core/dialog';
import { I18n } from '../core/i18n';
import { Notes } from '../core/notes';
import { Projects } from '../core/projects';
import { Realtime } from '../core/realtime';
import { Runs } from '../core/runs';
import { Sequences } from '../core/sequences';
import { Icon } from '../ui/icon';
import { Md } from '../ui/md';
import { Menu, MENU_ITEM } from '../ui/menu';
import { Segmented, type SegmentOption } from '../ui/segmented';
import { storage } from '../core/storage';
import { canMerge, mergedBody, parseCollapsed, toggleId } from './note-merge';
import {
  firstLine,
  fromLocalInput,
  insertAt,
  moveAt,
  queueable,
  seqStateKey,
  removeAt,
  splitGroup,
  toLocalInput,
} from './note-sequence';
import { noteChatPlan } from './note-to-chat';

interface Group {
  /** Id del progetto; '' = senza progetto. */
  id: string;
  name: string;
  /** Note dell'elenco: senza quelle normali in coda o al lavoro nella coda. */
  notes: Note[];
  /** Coda del progetto, se c'è, con la nota al lavoro e quelle in coda. */
  seq?: Sequence | undefined;
  current?: Note | undefined;
  queue: Note[];
}

/**
 * Note ancora da lavorare, raggruppate per progetto: idee e problemi visti, in pratica dei
 * prompt. Senza progetto possono diventare un progetto nuovo.
 */
@Component({
  selector: 'jk-notes-page',
  imports: [NgTemplateOutlet, RouterLink, Icon, Md, Menu, Segmented],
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
          <h3 class="mb-2 flex items-center gap-2">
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
          @if (g.id && (!closed || g.seq)) {
            <!--
              Coda del progetto: ci si trascinano le note da lavorare in sequenza (le fisse anche
              più volte) e dentro si riordinano. Sopra lo stato e i comandi.
            -->
            <div
              class="mb-3 rounded-lg border border-dashed px-3 py-2 text-xs"
              [class]="zoneOn() === g.id ? 'border-accent bg-subtle' : 'border-line'"
              (dragover)="zoneOver($event, g)"
              (dragleave)="zoneLeave($event, g)"
              (drop)="zoneDrop($event, g, null)"
            >
              @if (g.seq; as s) {
                <div class="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                  <jk-icon name="playlist_play" [size]="16" class="text-accent" />
                  <span class="font-medium">{{ i18n.t('notes.seq.title') }}</span>
                  <span class="text-muted tabular-nums">
                    {{ i18n.t('notes.seq.left', { n: s.noteIds.length + (s.current ? 1 : 0) }) }}
                    @if (s.done) {
                      · {{ i18n.t('notes.seq.done', { n: s.done }) }}
                    }
                  </span>
                  <span
                    [class]="
                      s.status === 'running' ? 'text-muted' : 'text-amber-700 dark:text-amber-400'
                    "
                    >{{ seqState(s) }}</span
                  >
                  @if (!s.current && s.status !== 'paused') {
                    <label class="flex items-center gap-1 text-muted">
                      {{ i18n.t('notes.seq.startAt') }}
                      <input
                        type="datetime-local"
                        class="jk-input w-auto px-1.5 py-0.5 text-xs"
                        [value]="startValue(s)"
                        (change)="setStart(s, $any($event.target).value)"
                      />
                    </label>
                  }
                  <span class="ml-auto flex items-center gap-1">
                    @if (s.status === 'running') {
                      <button
                        type="button"
                        class="jk-btn-ghost px-2 py-1 text-xs"
                        (click)="seqPause(s)"
                      >
                        <jk-icon name="pause" [size]="14" />
                        {{ i18n.t('notes.seq.pause') }}
                      </button>
                    } @else {
                      <button
                        type="button"
                        class="jk-btn-ghost px-2 py-1 text-xs"
                        (click)="seqResume(s)"
                      >
                        <jk-icon name="play_arrow" [size]="14" />
                        {{ i18n.t('notes.seq.resume') }}
                      </button>
                    }
                    <button
                      type="button"
                      class="jk-btn-ghost px-2 py-1 text-xs"
                      [title]="i18n.t('notes.seq.clear')"
                      [attr.aria-label]="i18n.t('notes.seq.clear')"
                      (click)="seqClear(s)"
                    >
                      <jk-icon name="playlist_remove" [size]="14" />
                    </button>
                  </span>
                  @if (s.error && s.status !== 'running') {
                    <p class="w-full truncate font-mono text-faint" [title]="s.error">
                      {{ s.error }}
                    </p>
                  }
                </div>
                <ol class="mt-2 flex flex-col gap-1">
                  @if (g.current; as c) {
                    <li class="flex items-center gap-2 rounded-md bg-surface px-2 py-1.5">
                      <jk-icon name="play_arrow" [size]="14" class="shrink-0 text-accent" />
                      @if (c.pinned) {
                        <jk-icon name="push_pin" [size]="14" class="shrink-0 text-faint" />
                      }
                      <span class="min-w-0 flex-1 truncate" [title]="c.body">{{
                        firstLine(c.body)
                      }}</span>
                      <a
                        class="shrink-0 text-muted underline hover:text-fg"
                        [routerLink]="['/runs', s.current!.runId]"
                        >{{ i18n.t(asks(s) ? 'notes.seq.asks' : 'notes.seq.current') }}</a
                      >
                    </li>
                  }
                  @for (q of g.queue; track $index) {
                    <!-- Le fisse si modificano dall'elenco; le altre, non ancora prese, da qui. -->
                    @if (editing() === q.id && !q.pinned) {
                      <li class="flex rounded-md bg-surface px-2 py-2">
                        <ng-container *ngTemplateOutlet="editor; context: { $implicit: q }" />
                      </li>
                    } @else {
                      <li
                        class="flex cursor-grab items-center gap-2 rounded-md bg-surface px-2 py-1.5"
                        [class.ring-2]="chipOn() === g.id + ':' + $index"
                        [class.ring-accent]="chipOn() === g.id + ':' + $index"
                        [class.opacity-50]="dragIndex() === $index && dragging()?.id === q.id"
                        draggable="true"
                        (dragstart)="chipStart($event, q, $index)"
                        (dragover)="chipOver($event, g, $index)"
                        (drop)="zoneDrop($event, g, $index)"
                        (dragend)="dragEnd()"
                      >
                        <span class="w-6 shrink-0 text-right text-faint tabular-nums"
                          >{{ $index + (g.current ? 2 : 1) }}.</span
                        >
                        @if (q.pinned) {
                          <jk-icon name="push_pin" [size]="14" class="shrink-0 text-faint" />
                        }
                        <span class="min-w-0 flex-1 truncate" [title]="q.body">{{
                          firstLine(q.body)
                        }}</span>
                        @if (!q.pinned) {
                          <button
                            type="button"
                            class="shrink-0 rounded p-0.5 text-faint hover:text-fg"
                            [title]="i18n.t('notes.edit')"
                            [attr.aria-label]="i18n.t('notes.edit')"
                            (click)="edit(q)"
                          >
                            <jk-icon name="edit" [size]="14" />
                          </button>
                        }
                        <button
                          type="button"
                          class="shrink-0 rounded p-0.5 text-faint hover:text-fg"
                          [title]="i18n.t('notes.seq.remove')"
                          [attr.aria-label]="i18n.t('notes.seq.remove')"
                          (click)="unqueueAt(g, $index)"
                        >
                          <jk-icon name="close" [size]="14" />
                        </button>
                      </li>
                    }
                  }
                </ol>
              } @else {
                <div class="flex flex-wrap items-center gap-2 text-faint">
                  <jk-icon name="playlist_play" [size]="16" />
                  <span>{{ i18n.t('notes.seq.drop') }}</span>
                  @if (queueable(g.notes).length) {
                    <button
                      type="button"
                      class="ml-auto flex items-center gap-1 rounded px-1.5 py-0.5 text-muted hover:bg-subtle hover:text-fg"
                      [title]="i18n.t('notes.seq.start.hint')"
                      (click)="startQueue(g)"
                    >
                      {{ i18n.t('notes.seq.start') }}
                    </button>
                  }
                </div>
              }
            </div>
          }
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
                [title]="
                  n.status ? '' : i18n.t(n.pinned ? 'notes.pinned.drag' : 'notes.merge.drag')
                "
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
                  <ng-container *ngTemplateOutlet="editor; context: { $implicit: n }" />
                } @else {
                  <div class="min-w-48 flex-1">
                    <jk-md [text]="n.body" />
                    <p class="mt-1 flex items-center gap-2 text-xs text-faint">
                      <span [title]="i18n.dateTime(n.createdAt)">{{ i18n.ago(n.createdAt) }}</span>
                      @if (n.pinned) {
                        <span class="flex items-center gap-0.5 text-accent">
                          <jk-icon name="push_pin" [size]="12" />
                          {{ i18n.t('notes.pinned') }}
                        </span>
                      }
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
                      @if (n.projectId) {
                        <button
                          type="button"
                          role="menuitem"
                          [class]="ITEM"
                          (click)="enqueue(g, n)"
                        >
                          <jk-icon name="playlist_add" [size]="16" class="text-faint" />
                          {{ i18n.t('notes.seq.add') }}
                        </button>
                      }
                    }
                    <button
                      type="button"
                      role="menuitem"
                      [class]="ITEM"
                      [title]="i18n.t('notes.pin.hint')"
                      (click)="pin(n)"
                    >
                      <jk-icon name="push_pin" [size]="16" class="text-faint" />
                      {{ i18n.t(n.pinned ? 'notes.unpin' : 'notes.pin') }}
                    </button>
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

    <!-- Modifica di una nota: nell'elenco o nella coda (se non ancora presa in carico). -->
    <ng-template #editor let-n>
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
          <jk-segmented [label]="i18n.t('notes.kind')" [options]="kinds()" [(value)]="editKind" />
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
          <button type="button" class="jk-btn-ghost ml-auto" (click)="editing.set(null)">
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
    </ng-template>
  `,
})
export class NotesPage {
  protected readonly i18n = inject(I18n);
  private readonly dialog = inject(Dialog);
  protected readonly notes = inject(Notes);
  private readonly projects = inject(Projects);
  private readonly router = inject(Router);
  private readonly runs = inject(Runs);
  protected readonly sequences = inject(Sequences);
  private readonly realtime = inject(Realtime);
  protected readonly ITEM = MENU_ITEM;
  protected readonly queueable = queueable;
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
  /** Trascinando dalla coda: posizione dell'elemento trascinato. */
  protected readonly dragIndex = signal<number | null>(null);
  /** Coda (id del progetto) ed elemento della coda (`progetto:posizione`) su cui cadrebbe. */
  protected readonly zoneOn = signal<string | null>(null);
  protected readonly chipOn = signal<string | null>(null);
  protected readonly firstLine = firstLine;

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
      .map((p) => {
        const seq = this.sequences.of(p.id);
        const { current, queue, rest } = splitGroup(
          todo.filter((n) => n.projectId === p.id),
          seq,
        );
        return { id: p.id, name: p.name, notes: rest, seq, current, queue };
      })
      .filter((g) => g.notes.length || g.seq);
    const loose = todo.filter((n) => !n.projectId);
    if (loose.length)
      groups.push({ id: '', name: this.i18n.t('notes.noProject'), notes: loose, queue: [] });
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
  protected async toChat(n: Note): Promise<void> {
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
    if (!(await this.dialog.confirm(ask))) return;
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

  // ---------- coda del progetto ----------

  /** Modalità dei task della coda: l'ultima scelta nel composer. */
  private mode(): RunMode {
    const m = storage.get('mode');
    return m === 'headless' || m === 'interactive' ? m : 'checkpoint';
  }

  private queueCall(p: Promise<void>): void {
    this.error.set(false);
    p.catch(() => this.error.set(true));
  }

  protected startQueue(g: Group): void {
    this.queueCall(this.sequences.set(g.id, { noteIds: queueable(g.notes), mode: this.mode() }));
  }

  /** Mette in coda le note dell'elenco (`ids`), o la crea. */
  private setQueue(g: Group, noteIds: string[]): void {
    this.queueCall(this.sequences.set(g.id, g.seq ? { noteIds } : { noteIds, mode: this.mode() }));
  }

  protected enqueue(g: Group, n: Note): void {
    this.setQueue(g, insertAt(g.seq?.noteIds ?? [], n.id, null));
  }

  protected unqueueAt(g: Group, index: number): void {
    if (g.seq) this.setQueue(g, removeAt(g.seq.noteIds, index));
  }

  protected pin(n: Note): void {
    this.notes.pin(n, !n.pinned).catch(() => this.error.set(true));
  }

  /** Si accetta una nota da fare del progetto (normale e non già in coda) o un elemento della coda. */
  private accepts(g: Group): boolean {
    const from = this.dragging();
    if (!from || from.projectId !== g.id) return false;
    if (this.dragIndex() !== null) return true;
    return !from.status && (!!from.pinned || !g.seq?.noteIds.includes(from.id));
  }

  protected zoneOver(e: DragEvent, g: Group): void {
    if (!this.accepts(g)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = this.dragIndex() === null ? 'copy' : 'move';
    this.zoneOn.set(g.id);
    this.chipOn.set(null);
  }

  protected zoneLeave(e: DragEvent, g: Group): void {
    const to = e.relatedTarget as Node | null;
    if (this.zoneOn() === g.id && !(to && (e.currentTarget as Node).contains(to)))
      this.zoneOn.set(null);
  }

  protected chipOver(e: DragEvent, g: Group, index: number): void {
    if (!this.accepts(g)) return;
    e.preventDefault();
    e.stopPropagation();
    this.zoneOn.set(g.id);
    this.chipOn.set(`${g.id}:${index}`);
  }

  protected chipStart(e: DragEvent, n: Note, index: number): void {
    this.dragging.set(n);
    this.dragIndex.set(index);
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', n.body);
    }
  }

  /** Nota lasciata nella coda, prima della posizione `before` (null = in fondo). */
  protected zoneDrop(e: DragEvent, g: Group, before: number | null): void {
    e.preventDefault();
    e.stopPropagation();
    const ok = this.accepts(g);
    const from = this.dragging();
    const index = this.dragIndex();
    this.dragEnd();
    if (!ok || !from) return;
    const ids = g.seq?.noteIds ?? [];
    this.setQueue(g, index === null ? insertAt(ids, from.id, before) : moveAt(ids, index, before));
  }

  protected seqState(s: Sequence): string {
    const key = seqStateKey(s);
    if (key) return this.i18n.t(key, { time: s.until ? this.i18n.time(s.until) : '' });
    return this.realtime.runner().connected ? '' : this.i18n.t('notes.seq.offline');
  }

  /** Il task della nota al lavoro aspetta l'utente (domanda, permesso, approvazione). */
  protected asks(s: Sequence): boolean {
    const run = this.runs.list().find((r) => r.id === s.current?.runId);
    return run?.status === 'waiting' && s.status === 'running';
  }

  protected startValue(s: Sequence): string {
    return toLocalInput(s.reason === 'start' ? s.until : undefined);
  }

  protected setStart(s: Sequence, value: string): void {
    this.queueCall(
      this.sequences.set(s.projectId, { noteIds: s.noteIds, startAt: fromLocalInput(value) }),
    );
  }

  protected seqPause(s: Sequence): void {
    this.queueCall(this.sequences.pause(s.projectId));
  }

  protected seqResume(s: Sequence): void {
    this.queueCall(this.sequences.resume(s.projectId));
  }

  protected async seqClear(s: Sequence): Promise<void> {
    if (!(await this.dialog.confirm(this.i18n.t('notes.seq.clear.confirm')))) return;
    this.queueCall(this.sequences.remove(s.projectId));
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
      // Sulla nota si sposta (unione), nella coda si copia il riferimento.
      e.dataTransfer.effectAllowed = 'copyMove';
      e.dataTransfer.setData('text/plain', n.body);
    }
  }

  protected dragOver(e: DragEvent, n: Note): void {
    const from = this.dragging();
    if (!from || this.dragIndex() !== null || !canMerge(from, n)) return;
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
    const queued = this.dragIndex() !== null;
    this.dragEnd();
    if (!from || queued || !canMerge(from, to)) return;
    const body = mergedBody(from, to);
    if (!body) return void this.dialog.alert(this.i18n.t('notes.merge.tooLong'));
    this.error.set(false);
    this.notes
      .update(to, { body })
      .then(() => this.notes.remove(from))
      .catch(() => this.error.set(true));
  }

  protected dragEnd(): void {
    this.dragging.set(null);
    this.dropOn.set(null);
    this.dragIndex.set(null);
    this.zoneOn.set(null);
    this.chipOn.set(null);
  }

  protected copy(n: Note): void {
    navigator.clipboard.writeText(n.body).catch(() => this.error.set(true));
  }

  protected async remove(n: Note): Promise<void> {
    if (
      !(await this.dialog.confirm(
        this.i18n.t('notes.delete.confirm', { text: n.body.slice(0, 80) }),
      ))
    )
      return;
    this.notes.remove(n).catch(() => this.error.set(true));
  }
}
