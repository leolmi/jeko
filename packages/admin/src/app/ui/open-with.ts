import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import type { OpenProject, OpenTarget } from '@jeko/shared';
import { Dialog } from '../core/dialog';
import { I18n } from '../core/i18n';
import { OpenTargets } from '../core/open-targets';
import { Settings } from '../core/settings';
import { Icon } from './icon';
import { Menu, MENU_ITEM } from './menu';

/**
 * Apre sul PC la cartella del progetto con un terminale o un IDE, scelto da un menu. Con
 * `runId`, in cima ci sono anche i programmi con cui riaprire la sessione dell'agente del task.
 */
@Component({
  selector: 'jk-open-with',
  imports: [Icon, Menu],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'inline-flex' },
  template: `
    <jk-menu
      [label]="i18n.t(error() ? 'open.error' : 'open.title')"
      [button]="'jk-btn-ghost px-1.5 py-1' + (error() ? ' text-red-600 dark:text-red-400' : '')"
      (opened)="load()"
    >
      <jk-icon trigger name="terminal" [size]="16" />
      @if (sessions().length) {
        <p class="px-2.5 pt-1.5 pb-1 text-xs text-faint">{{ i18n.t('open.session') }}</p>
        @for (t of sessions(); track t.id) {
          <button type="button" role="menuitem" [class]="ITEM" (click)="openSession(t.id)">
            <jk-icon
              [name]="t.kind === 'ide' ? 'code' : 'terminal'"
              [size]="16"
              class="text-accent"
            />
            {{ t.label }}
          </button>
        }
        <div class="mx-1 my-1 h-px bg-line"></div>
      }
      @for (t of files(); track t.id) {
        <button type="button" role="menuitem" [class]="ITEM" (click)="open(t.id)">
          <jk-icon name="folder_open" [size]="16" class="text-faint" />
          {{ t.id === 'explorer' ? i18n.t('open.explorer') : t.label }}
        </button>
      }
      @if (files().length && (terminals().length || ides().length)) {
        <div class="mx-1 my-1 h-px bg-line"></div>
      }
      @for (t of terminals(); track t.id) {
        <button type="button" role="menuitem" [class]="ITEM" (click)="open(t.id)">
          <jk-icon name="terminal" [size]="16" class="text-faint" />
          {{ t.label }}
        </button>
      }
      @if (terminals().length && ides().length) {
        <div class="mx-1 my-1 h-px bg-line"></div>
      }
      @for (t of ides(); track t.id) {
        <button type="button" role="menuitem" [class]="ITEM" (click)="open(t.id)">
          <jk-icon name="code" [size]="16" class="text-faint" />
          {{ t.label }}
        </button>
      }
      @if (!targets.list().length) {
        <p class="px-2.5 py-1.5 text-sm text-faint">
          {{ i18n.t(emptyLabel()) }}
        </p>
      }
    </jk-menu>
  `,
})
export class OpenWith {
  protected readonly i18n = inject(I18n);
  private readonly dialog = inject(Dialog);
  protected readonly targets = inject(OpenTargets);
  private readonly http = inject(HttpClient);
  private readonly settings = inject(Settings);
  readonly projectId = input.required<string>();
  /** Task la cui sessione si può riaprire fuori da Jeko (in attesa di un messaggio o chiuso). */
  readonly runId = input<string | null>(null);
  protected readonly ITEM = MENU_ITEM;
  protected readonly error = signal(false);
  protected readonly sessions = signal<OpenTarget[]>([]);
  protected readonly files = computed(() => this.ofKind('files'));
  protected readonly terminals = computed(() => this.ofKind('terminal'));
  protected readonly ides = computed(() => this.ofKind('ide'));
  protected readonly emptyLabel = computed(() => {
    const s = this.targets.state();
    return s === 'loading' ? 'open.loading' : s === 'error' ? 'open.unavailable' : 'open.empty';
  });

  private ofKind(kind: OpenTarget['kind']): OpenTarget[] {
    return this.targets.list().filter((t) => t.kind === kind);
  }

  protected load(): void {
    this.targets.load();
    const id = this.runId();
    // Riaprire le sessioni fuori da Jeko è un'opzione, spenta di serie.
    if (!id || !this.settings.value()?.externalSessions) return this.sessions.set([]);
    this.http.get<OpenTarget[]>(`/api/runs/${id}/session/targets`).subscribe({
      next: (list) => this.sessions.set(this.runId() === id ? list : []),
      error: () => this.sessions.set([]),
    });
  }

  protected open(target: string): void {
    this.error.set(false);
    const body: OpenProject = { target };
    this.http.post(`/api/projects/${this.projectId()}/open`, body).subscribe({
      error: () => this.error.set(true),
    });
  }

  /** Riapre la sessione: se è aperta il task va in pausa; se non esiste più lo si dice. */
  protected openSession(target: string): void {
    const id = this.runId();
    if (!id) return;
    this.error.set(false);
    const body: OpenProject = { target };
    this.http.post(`/api/runs/${id}/session/open`, body).subscribe({
      error: (e: unknown) => {
        if (!(e instanceof HttpErrorResponse)) return this.error.set(true);
        if (e.status === 410)
          return void this.dialog.alert(
            this.i18n.t(e.error?.closed ? 'open.session.closed' : 'open.session.missing'),
          );
        void this.dialog.alert(e.error?.message ?? e.message);
      },
    });
  }
}
