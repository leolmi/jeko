import { httpResource } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { DIRECT_WORKFLOW, type Note, type RunSummary, type WorkflowRecord } from '@jeko/shared';
import { Dialog } from '../core/dialog';
import { I18n } from '../core/i18n';
import { Notes } from '../core/notes';
import { isOpen, Projects } from '../core/projects';
import { Runs } from '../core/runs';
import { Icon } from '../ui/icon';
import { Menu, MENU_ITEM } from '../ui/menu';
import { OpenWith } from '../ui/open-with';
import { runTone, TONES } from '../ui/mode-tone';
import { RunPath } from '../ui/run-path';
import { Status } from '../ui/status';

/** Task del progetto attivo: prima quelli aperti, a richiesta anche quelli chiusi. */
@Component({
  selector: 'jk-tasks',
  imports: [RouterLink, Icon, Menu, OpenWith, Status, RunPath],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block h-full overflow-y-auto' },
  template: `
    @if (projects.active(); as p) {
      <div class="px-6 py-5">
        <div class="flex items-baseline gap-3">
          <h2 class="truncate text-xl font-semibold tracking-tight">{{ p.name }}</h2>
          <span class="truncate font-mono text-xs text-faint">{{ p.path }}</span>
          <span class="ml-auto flex shrink-0 items-center gap-3">
            <a
              class="flex items-center gap-1 text-xs text-faint hover:text-fg"
              [title]="i18n.t('tasks.workflow.hint')"
              [routerLink]="['/progetti', p.id]"
            >
              @if (p.workflow === DIRECT) {
                <jk-icon name="flash_on" [size]="14" />
                <span>{{ i18n.t('composer.direct') }}</span>
              } @else {
                <jk-icon name="account_tree" [size]="14" />
                <span class="font-mono">{{ p.workflow ?? develop()[0]?.name ?? '—' }}</span>
              }
            </a>
            @if (projectNotes().length) {
              <jk-menu
                [label]="i18n.t('tasks.notes', { n: projectNotes().length })"
                button="jk-btn-ghost gap-1 px-1.5 py-1 text-xs"
                (opened)="notes.load()"
              >
                <jk-icon trigger name="lightbulb" [size]="16" />
                <span trigger class="tabular-nums">{{ projectNotes().length }}</span>
                @for (n of projectNotes(); track n.id) {
                  @let working = notes.isWorking(n);
                  <button
                    type="button"
                    role="menuitem"
                    [class]="NOTE_ITEM"
                    [title]="working ? i18n.t('notes.restore.hint') + ' — ' + n.body : n.body"
                    (click)="working ? notes.settle(n, false) : noteToChat(n)"
                  >
                    <jk-icon
                      [name]="n.kind === 'idea' ? 'lightbulb' : 'bug_report'"
                      [size]="16"
                      [class]="n.kind === 'idea' ? 'text-amber-500' : 'text-red-500'"
                    />
                    <span class="min-w-0 flex-1 truncate" [class.text-faint]="working">{{
                      firstLine(n.body)
                    }}</span>
                    @if (working) {
                      <span class="flex shrink-0 items-center gap-1 text-xs text-faint">
                        <jk-icon name="undo" [size]="14" />
                        {{ i18n.t('notes.restore') }}
                      </span>
                    }
                  </button>
                }
              </jk-menu>
            }
            @if (p.path) {
              <jk-open-with [projectId]="p.id" />
            }
            <a
              class="jk-btn-ghost px-1.5 py-1"
              [title]="i18n.t('project.settings')"
              [attr.aria-label]="i18n.t('project.settings')"
              [routerLink]="['/progetti', p.id]"
            >
              <jk-icon name="settings" [size]="16" />
            </a>
            @if (p.closed.length) {
              <button
                type="button"
                class="text-xs text-faint hover:text-fg"
                (click)="showClosed.set(!showClosed())"
              >
                {{
                  showClosed()
                    ? i18n.t('tasks.hideClosed')
                    : i18n.t('tasks.showClosed', { n: p.closed.length })
                }}
              </button>
            }
            <button
              type="button"
              class="jk-btn-danger py-1"
              [title]="i18n.t('tasks.remove')"
              [attr.aria-label]="i18n.t('tasks.remove')"
              (click)="remove(p.id, p.name)"
            >
              <jk-icon name="delete" [size]="18" />
            </button>
          </span>
        </div>
        @if (!p.path) {
          <p class="mt-2 text-sm text-amber-700 dark:text-amber-400">
            {{ i18n.t('tasks.noPath') }}
          </p>
        }

        <ul
          class="mt-4 divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface"
        >
          @for (t of tasks(); track t.id) {
            <li class="flex items-center transition-colors hover:bg-subtle">
              <a
                class="flex min-w-0 flex-1 items-center gap-3 px-4 py-3"
                [routerLink]="['/runs', t.id]"
              >
                <jk-status class="w-24" [status]="t.status" />
                @let tone = runTone(t);
                <span
                  class="size-2.5 shrink-0 rounded-full"
                  [class]="tone.dot"
                  [title]="i18n.t(tone.label)"
                  [attr.aria-label]="i18n.t(tone.label)"
                  role="img"
                ></span>
                <span class="flex min-w-0 flex-1 flex-col gap-1.5">
                  <span class="truncate text-sm">{{ t.request || i18n.t('tasks.blank') }}</span>
                  @if (t.path.length || t.queued) {
                    <jk-run-path
                      [path]="t.path"
                      [tone]="tone"
                      [direct]="tone === tones.direct"
                      [queued]="t.queued ? (t.queued.count ?? 1) : 0"
                      [queuedText]="t.queued?.text ?? ''"
                      [turns]="t.turns ?? []"
                      [breaks]="t.breaks ?? []"
                    />
                  }
                </span>
                <span class="shrink-0 text-xs text-faint" [title]="i18n.dateTime(t.createdAt)">{{
                  i18n.ago(t.createdAt)
                }}</span>
              </a>
              @if (!isOpen(t)) {
                <button
                  type="button"
                  class="jk-btn-danger mr-2 py-1"
                  [title]="i18n.t('tasks.delete')"
                  [attr.aria-label]="i18n.t('tasks.delete')"
                  (click)="deleteTasks([t.id], t.request || i18n.t('tasks.blank'))"
                >
                  <jk-icon name="delete" [size]="16" />
                </button>
              }
            </li>
          } @empty {
            <li class="px-4 py-6 text-center text-sm text-faint">{{ i18n.t('tasks.empty') }}</li>
          }
        </ul>
        @if (showClosed() && p.closed.length > 1) {
          <div class="mt-2 flex justify-end">
            <button
              type="button"
              class="jk-btn-danger text-xs"
              (click)="deleteTasks(closedIds(p.closed), null)"
            >
              <jk-icon name="delete" [size]="16" />
              {{ i18n.t('tasks.deleteClosed', { n: p.closed.length }) }}
            </button>
          </div>
        }
        @if (deleteError()) {
          <p class="mt-2 text-right text-xs text-red-600 dark:text-red-400">
            {{ i18n.t('tasks.delete.error') }}
          </p>
        }
      </div>
    } @else if (projects.loaded()) {
      <p class="flex h-full items-center justify-center text-sm text-faint">
        {{ i18n.t('tasks.none') }}
      </p>
    }
  `,
})
export class Tasks {
  protected readonly i18n = inject(I18n);
  private readonly dialog = inject(Dialog);
  protected readonly projects = inject(Projects);
  protected readonly DIRECT = DIRECT_WORKFLOW;
  protected readonly showClosed = signal(false);
  protected readonly tasks = computed(() => {
    const p = this.projects.active();
    if (!p) return [];
    return this.showClosed() ? [...p.open, ...p.closed] : p.open;
  });

  private readonly workflows = httpResource<WorkflowRecord[]>(() => '/api/workflows');
  protected readonly develop = computed(() =>
    (this.workflows.hasValue() ? this.workflows.value() : []).filter((w) => w.kind === 'develop'),
  );

  protected readonly notes = inject(Notes);
  protected readonly NOTE_ITEM = `${MENU_ITEM} max-w-96`;
  /** Idee e problemi del progetto attivo da fare (prima) o in lavorazione. */
  protected readonly projectNotes = computed(() => {
    const id = this.projects.active()?.id;
    const mine = this.notes.open().filter((n) => n.projectId === id);
    return [...mine.filter((n) => !n.status), ...mine.filter((n) => n.status)];
  });
  protected firstLine = (body: string) => body.trim().split('\n')[0];

  private readonly runs = inject(Runs);
  protected readonly isOpen = isOpen;
  protected readonly runTone = runTone;
  protected readonly tones = TONES;
  protected readonly deleteError = signal(false);
  protected closedIds = (closed: RunSummary[]) => closed.map((r) => r.id);

  /** Elimina task conclusi, con i loro eventi: uno (con la sua richiesta) o tutti i chiusi. */
  protected async deleteTasks(ids: string[], request: string | null): Promise<void> {
    const ask =
      request === null
        ? this.i18n.t('tasks.deleteClosed.confirm', { n: ids.length })
        : this.i18n.t('tasks.delete.confirm', { request: request.slice(0, 80) });
    if (!(await this.dialog.confirm(ask))) return;
    this.deleteError.set(false);
    this.runs.remove(ids).catch(() => this.deleteError.set(true));
  }

  constructor() {
    if (!this.notes.loaded()) this.notes.load();
  }

  /** Mette la nota nella chat al posto del testo che c'è, chiedendo prima se ce n'è altro. */
  protected async noteToChat(n: Note): Promise<void> {
    const draft = (this.projects.drafts()[n.projectId ?? ''] ?? '').trim();
    if (
      draft &&
      draft !== n.body.trim() &&
      !(await this.dialog.confirm(this.i18n.t('tasks.notes.replace')))
    )
      return;
    this.notes.toTask(n, { replace: true });
  }

  protected async remove(id: string, name: string): Promise<void> {
    if (!(await this.dialog.confirm(this.i18n.t('tasks.remove.confirm', { name })))) return;
    void this.projects.remove(id).catch(() => undefined);
  }
}
