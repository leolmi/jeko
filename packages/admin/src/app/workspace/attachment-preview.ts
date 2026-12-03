import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import type { Attachment } from '@jeko/shared';
import { I18n } from '../core/i18n';
import { CopyButton } from '../ui/copy-button';
import { Icon } from '../ui/icon';
import { formatSize, previewKind } from './attachment-list';

/** Allegato ingrandito: l'immagine o il file nel riquadro del browser, con nome e percorso. */
@Component({
  selector: 'jk-attachment-preview',
  imports: [Icon, CopyButton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown.escape)': 'closed.emit()' },
  template: `
    <div class="fixed inset-0 z-50 flex items-center justify-center p-6">
      <!-- Lo sfondo chiude, come Esc. -->
      <button
        type="button"
        tabindex="-1"
        class="absolute inset-0 cursor-default bg-black/60"
        [attr.aria-label]="i18n.t('attach.close')"
        (click)="closed.emit()"
      ></button>
      <div
        role="dialog"
        aria-modal="true"
        [attr.aria-label]="item().name"
        class="relative flex max-h-full w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-xl"
      >
        <div class="flex items-center gap-2 border-b border-line px-4 py-2">
          <jk-icon [name]="item().kind === 'copy' ? 'attach_file' : 'folder'" [size]="16" />
          <span class="min-w-0 flex-1 truncate text-sm font-medium" [title]="item().path">
            {{ item().name }}
          </span>
          @if (item().size !== undefined) {
            <span class="text-xs text-faint">{{ size() }}</span>
          }
          <button
            type="button"
            class="jk-btn-ghost px-1.5 py-1"
            [title]="i18n.t('attach.close')"
            [attr.aria-label]="i18n.t('attach.close')"
            (click)="closed.emit()"
          >
            <jk-icon name="close" [size]="16" />
          </button>
        </div>
        <div class="flex min-h-0 flex-1 items-center justify-center bg-subtle">
          @switch (kind()) {
            @case ('image') {
              <img
                [src]="url()"
                [alt]="item().name"
                class="max-h-[75vh] max-w-full object-contain"
              />
            }
            @case ('frame') {
              <iframe
                [src]="frameUrl()"
                [title]="item().name"
                class="h-[75vh] w-full border-0 bg-white"
              ></iframe>
            }
            @default {
              <p class="px-6 py-12 text-sm text-muted">{{ i18n.t('attach.noPreview') }}</p>
            }
          }
        </div>
        <div class="flex items-center gap-2 border-t border-line px-4 py-1.5 text-xs text-faint">
          <span>{{ i18n.t(item().kind === 'copy' ? 'attach.copy' : 'attach.link') }}:</span>
          <code class="min-w-0 flex-1 truncate" [title]="item().path">{{ item().path }}</code>
          <jk-copy [text]="item().path" />
        </div>
      </div>
    </div>
  `,
})
export class AttachmentPreview {
  protected readonly i18n = inject(I18n);
  private readonly sanitizer = inject(DomSanitizer);
  readonly item = input.required<Attachment>();
  /** Indirizzo del file: in attesa d'invio o già del task. */
  readonly src = input.required<string>();
  readonly closed = output<void>();

  protected readonly kind = computed(() => previewKind(this.item()));
  protected readonly url = this.src;
  // Indirizzo del servizio locale, isolato da CSP sandbox: si può mostrare in un riquadro.
  protected readonly frameUrl = computed(() =>
    this.sanitizer.bypassSecurityTrustResourceUrl(this.url()),
  );
  protected readonly size = computed(() => formatSize(this.item().size ?? 0, this.i18n.lang()));
}
