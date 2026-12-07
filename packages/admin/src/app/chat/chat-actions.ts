import { NgTemplateOutlet } from '@angular/common';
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
import { placeFlyout, type FlyoutPlace } from '../ui/flyout';
import { Icon } from '../ui/icon';
import { Menu, MENU_ITEM } from '../ui/menu';
import { chatWide, toggleChatWide } from './chat-storage';

/**
 * Menu "+" della chat essenziale: collega file del PC e, se la chat lavora a un progetto, apre
 * la sua cartella con Esplora risorse, un terminale o un IDE (sottomenu accanto, o al posto del menu sugli schermi
 * stretti) o ne copia il percorso.
 */
@Component({
  selector: 'jk-chat-actions',
  imports: [Icon, Menu, NgTemplateOutlet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'inline-flex' },
  template: `
    <jk-menu
      [label]="i18n.t(error() ? 'open.error' : 'chat.actions')"
      [button]="'jk-btn-ghost px-1.5 py-1' + (error() ? ' text-red-600 dark:text-red-400' : '')"
      (opened)="opened()"
    >
      <jk-icon trigger name="add" [size]="20" />
      <!-- I programmi con cui aprire la cartella: accanto al menu o al suo posto. -->
      <ng-template #programs>
        @for (t of files(); track t.id) {
          <button type="button" role="menuitem" [class]="ITEM" (click)="openWith(t.id)">
            <jk-icon name="folder_open" [size]="16" class="text-faint" />
            {{ t.id === 'explorer' ? i18n.t('open.explorer') : t.label }}
          </button>
        }
        @if (files().length && (terminals().length || ides().length)) {
          <div class="mx-1 my-1 h-px bg-line"></div>
        }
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
      </ng-template>
      @if (sub() === 'inline') {
        <!-- Senza posto accanto (schermi stretti): al posto del menu; un clic qui non chiude. -->
        <button
          type="button"
          role="menuitem"
          [class]="ITEM + ' text-muted'"
          (click)="$event.stopPropagation(); sub.set(null)"
        >
          <jk-icon name="arrow_back" [size]="16" class="text-faint" />
          {{ i18n.t('chat.actions.back') }}
        </button>
        <div class="mx-1 my-1 h-px bg-line"></div>
        <ng-container [ngTemplateOutlet]="programs" />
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
            [class.bg-subtle]="!!sub()"
            [title]="p.path"
            aria-haspopup="menu"
            [attr.aria-expanded]="!!sub()"
            (click)="$event.stopPropagation(); openSub($event)"
          >
            <jk-icon name="folder" [size]="16" class="text-faint" />
            <span class="flex-1">{{ i18n.t('chat.actions.open') }}</span>
            <jk-icon
              [name]="flyoutLeft() ? 'chevron_left' : 'chevron_right'"
              [size]="16"
              class="text-faint"
            />
          </button>
          @if (sub(); as s) {
            @if (s !== 'inline') {
              <!-- Fisso come il menu: lo scorrimento del menu non lo taglia. -->
              <div
                class="fixed z-50 min-w-48 overflow-y-auto rounded-xl border border-line bg-surface p-1 text-fg shadow-xl"
                [style.left.px]="s.left"
                [style.right.px]="s.right"
                [style.top.px]="s.top"
                [style.bottom.px]="s.bottom"
                [style.max-height.px]="s.maxHeight"
                role="menu"
              >
                <ng-container [ngTemplateOutlet]="programs" />
              </div>
            }
          }
          <button type="button" role="menuitem" [class]="ITEM" (click)="copyPath(p.path)">
            <jk-icon name="content_copy" [size]="16" class="text-faint" />
            {{ i18n.t('chat.actions.copyPath') }}
          </button>
        }
        <div class="mx-1 my-1 h-px bg-line"></div>
        <button
          type="button"
          role="menuitemcheckbox"
          [class]="ITEM"
          [attr.aria-checked]="wide()"
          (click)="toggleWide()"
        >
          <jk-icon name="width" [size]="16" class="text-faint" />
          <span class="flex-1">{{ i18n.t('chat.actions.wide') }}</span>
          @if (wide()) {
            <jk-icon name="check" [size]="16" class="text-accent" />
          }
        </button>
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
  protected readonly wide = chatWide;
  protected readonly toggleWide = toggleChatWide;
  /** Sottomenu aperto: accanto al menu (dove), al suo posto ('inline') o chiuso. */
  protected readonly sub = signal<FlyoutPlace | 'inline' | null>(null);
  protected readonly flyoutLeft = computed(() => {
    const s = this.sub();
    return !!s && s !== 'inline' && s.right !== undefined;
  });
  protected readonly error = signal(false);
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

  /** Il menu si riapre sempre dal primo livello; i programmi si rileggono se c'è un progetto. */
  protected opened(): void {
    this.sub.set(null);
    this.error.set(false);
    if (this.project()) this.targets.load();
  }

  /** Accanto al menu se nella finestra c'è posto, altrimenti al suo posto; di nuovo chiude. */
  protected openSub(e: MouseEvent): void {
    if (this.sub()) return this.sub.set(null);
    const item = e.currentTarget as HTMLElement;
    const menu = item.closest('[role="menu"]');
    const place =
      menu &&
      placeFlyout(item.getBoundingClientRect(), menu.getBoundingClientRect(), {
        width: window.innerWidth,
        height: window.innerHeight,
      });
    this.sub.set(place ?? 'inline');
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
