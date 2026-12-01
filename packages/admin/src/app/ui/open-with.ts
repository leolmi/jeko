import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import type { OpenProject, OpenTarget } from '@jeko/shared';
import { I18n } from '../core/i18n';
import { OpenTargets } from '../core/open-targets';
import { Icon } from './icon';
import { Menu, MENU_ITEM } from './menu';

/** Apre sul PC la cartella del progetto con un terminale o un IDE, scelto da un menu. */
@Component({
  selector: 'jk-open-with',
  imports: [Icon, Menu],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'inline-flex' },
  template: `
    <jk-menu
      [label]="i18n.t(error() ? 'open.error' : 'open.title')"
      [button]="'jk-btn-ghost px-1.5 py-1' + (error() ? ' text-red-600 dark:text-red-400' : '')"
      (opened)="targets.load()"
    >
      <jk-icon trigger name="terminal" [size]="16" />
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
  protected readonly targets = inject(OpenTargets);
  private readonly http = inject(HttpClient);
  readonly projectId = input.required<string>();
  protected readonly ITEM = MENU_ITEM;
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

  protected open(target: string): void {
    this.error.set(false);
    const body: OpenProject = { target };
    this.http.post(`/api/projects/${this.projectId()}/open`, body).subscribe({
      error: () => this.error.set(true),
    });
  }
}
