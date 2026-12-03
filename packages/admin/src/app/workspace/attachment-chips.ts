import { ChangeDetectionStrategy, Component, inject, input, output } from '@angular/core';
import type { Attachment } from '@jeko/shared';
import { I18n } from '../core/i18n';
import { Icon } from '../ui/icon';

/** Allegati in fila: miniatura o nome; clic per ingrandirli, × (se si può) per toglierli. */
@Component({
  selector: 'jk-attachment-chips',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex flex-wrap gap-2' },
  template: `
    @for (a of items(); track a.id) {
      <div
        class="flex h-10 max-w-56 items-center overflow-hidden rounded-lg border border-line bg-subtle text-fg"
      >
        <button
          type="button"
          class="flex h-full min-w-0 items-center gap-1.5 pr-2 text-left text-xs hover:text-accent"
          [title]="a.path"
          [attr.aria-label]="i18n.t('attach.open') + ': ' + a.name"
          (click)="opened.emit(a)"
        >
          @if (a.kind === 'copy' && a.mime?.startsWith('image/')) {
            <img [src]="url()(a)" alt="" class="h-full w-10 shrink-0 object-cover" />
          } @else {
            <jk-icon
              [name]="a.kind === 'link' ? 'folder' : 'description'"
              [size]="16"
              class="ml-2 shrink-0 text-muted"
            />
          }
          <span class="truncate">{{ a.name }}</span>
        </button>
        @if (removable()) {
          <button
            type="button"
            class="h-full shrink-0 px-1.5 text-faint hover:text-red-500"
            [title]="i18n.t('attach.remove')"
            [attr.aria-label]="i18n.t('attach.remove') + ': ' + a.name"
            (click)="removed.emit(a)"
          >
            <jk-icon name="close" [size]="14" />
          </button>
        }
      </div>
    }
    <ng-content />
  `,
})
export class AttachmentChips {
  protected readonly i18n = inject(I18n);
  readonly items = input.required<readonly Attachment[]>();
  /** Indirizzo del file (per le miniature): in attesa d'invio o già del task. */
  readonly url = input.required<(a: Attachment) => string>();
  readonly removable = input(false);
  readonly opened = output<Attachment>();
  readonly removed = output<Attachment>();
}
