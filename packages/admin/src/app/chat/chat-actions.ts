import { HttpClient } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import type { OpenProject, OpenTarget } from '@jeko/shared';
import { I18n } from '../core/i18n';
import { OpenTargets } from '../core/open-targets';
import { Icon } from '../ui/icon';
import { Menu, MENU_ITEM } from '../ui/menu';

/**
 * Menu "+" della chat essenziale: collega file del PC e, se la chat lavora a un progetto, apre
 * la sua cartella con un terminale o un IDE (sottomenu) o ne copia il percorso.
 */
@Component({
  selector: 'jk-chat-actions',
  imports: [Icon, Menu],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'inline-flex' },
  template: `
    <jk-menu
      [label]="i18n.t(error() ? 'open.error' : 'chat.actions')"
      [button]="'jk-btn-ghost px-1.5 py-1' + (error() ? ' text-red-600 dark:text-red-400' : '')"
      (opened)="opened()"
    >
      <jk-icon trigger name="add" [size]="20" />
      @if (sub()) {
        <!-- Sottomenu: i programmi con cui aprire la cartella; un clic qui non chiude. -->
        <button
          type="button"
          role="menuitem"
          [class]="ITEM + ' text-muted'"
          (click)="$event.stopPropagation(); sub.set(false)"
        >
          <jk-icon name="arrow_back" [size]="16" class="text-faint" />
          {{ i18n.t('chat.actions.back') }}
        </button>
        <div class="mx-1 my-1 h-px bg-line"></div>
        @for (t of terminals(); track t.id) {
          <button type="button" role="menuitem" [class]="ITEM" (click)="openWith(t.id)">
            <jk-icon name="terminal" [size]="16" class="text-faint" />
            {{ t.label }}
          </button>
        }
        @if (terminals().length && ides().length) {
          <div class="mx-1 my-1 h-px bg-line"></div>
        }
        @for (t of ides(); track t.id) {
          <button type="button" role="menuitem" [class]="ITEM" (click)="openWith(t.id)">
            <jk-icon name="code" [size]="16" class="text-faint" />
            {{ t.label }}
          </button>
        }
        @if (!targets.list().length) {
          <p class="px-2.5 py-1.5 text-sm text-faint">{{ i18n.t(emptyLabel()) }}</p>
        }
      } @else {
        <button
          type="button"
          role="menuitem"
          [class]="ITEM + ' disabled:opacity-50'"
          [disabled]="!connected()"
          [title]="i18n.t('attach.pick')"
          (click)="pick.emit()"
        >
          <jk-icon name="attach_file" [size]="16" class="text-faint" />
          {{ i18n.t('chat.actions.attach') }}
        </button>
        @if (project(); as p) {
          <button
            type="button"
            role="menuitem"
            [class]="ITEM"
            [title]="p.path"
            (click)="$event.stopPropagation(); sub.set(true)"
          >
            <jk-icon name="folder" [size]="16" class="text-faint" />
            <span class="flex-1">{{ i18n.t('chat.actions.open') }}</span>
            <jk-icon name="chevron_right" [size]="16" class="text-faint" />
          </button>
          <button type="button" role="menuitem" [class]="ITEM" (click)="copyPath(p.path)">
            <jk-icon name="content_copy" [size]="16" class="text-faint" />
            {{ i18n.t('chat.actions.copyPath') }}
          </button>
        }
      }
    </jk-menu>
  `,
})
export class ChatActions {
  protected readonly i18n = inject(I18n);
  protected readonly targets = inject(OpenTargets);
  private readonly http = inject(HttpClient);
  /** Progetto della chat (registrato in Jeko); null se la chat non ci lavora ancora. */
  readonly project = input<{ id: string; path: string } | null>(null);
  /** Runner collegato: serve al dialogo dei file. */
  readonly connected = input(true);
  /** Collega file del PC (il dialogo lo apre chi ospita il menu). */
  readonly pick = output();
  protected readonly ITEM = MENU_ITEM;
  protected readonly sub = signal(false);
  protected readonly error = signal(false);
  protected readonly terminals = computed(() => this.ofKind('terminal'));
  protected readonly ides = computed(() => this.ofKind('ide'));
  protected readonly emptyLabel = computed(() => {
    const s = this.targets.state();
    return s === 'loading' ? 'open.loading' : s === 'error' ? 'open.unavailable' : 'open.empty';
  });

  private ofKind(kind: OpenTarget['kind']): OpenTarget[] {
    return this.targets.list().filter((t) => t.kind === kind);
  }

  /** Il menu si riapre sempre dal primo livello; i programmi si rileggono se c'è un progetto. */
  protected opened(): void {
    this.sub.set(false);
    this.error.set(false);
    if (this.project()) this.targets.load();
  }

  protected openWith(target: string): void {
    const p = this.project();
    if (!p) return;
    const body: OpenProject = { target };
    this.http.post(`/api/projects/${p.id}/open`, body).subscribe({
      error: () => this.error.set(true),
    });
  }

  protected copyPath(path: string): void {
    void navigator.clipboard.writeText(path).catch(() => undefined);
  }
}
