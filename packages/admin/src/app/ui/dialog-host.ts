import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  effect,
  inject,
  viewChild,
} from '@angular/core';
import { Dialog } from '../core/dialog';
import { I18n } from '../core/i18n';

/** Disegna gli avvisi e le conferme di `Dialog`, col nome di Jeko nel titolo. */
@Component({
  selector: 'jk-dialog-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown.escape)': 'escape()' },
  template: `
    @if (dialog.current(); as d) {
      <div class="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4">
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="jk-dialog-title"
          aria-describedby="jk-dialog-body"
          class="w-full max-w-md rounded-xl border border-line bg-surface p-5 shadow-xl"
        >
          <h2 id="jk-dialog-title" class="font-mono text-base font-semibold tracking-tight">
            jeko
          </h2>
          <p id="jk-dialog-body" class="mt-2 text-sm whitespace-pre-wrap">{{ d.message }}</p>
          <div class="mt-4 flex justify-end gap-2">
            @if (d.cancel) {
              <button type="button" class="jk-btn-outline" (click)="dialog.close(false)">
                {{ i18n.t('dialog.cancel') }}
              </button>
            }
            <button #ok type="button" class="jk-btn-primary" (click)="dialog.close(true)">
              {{ i18n.t('dialog.ok') }}
            </button>
          </div>
        </div>
      </div>
    }
  `,
})
export class DialogHost {
  protected readonly dialog = inject(Dialog);
  protected readonly i18n = inject(I18n);
  private readonly ok = viewChild<ElementRef<HTMLButtonElement>>('ok');

  constructor() {
    // Il fuoco sul pulsante OK: Invio conferma, Esc annulla.
    effect(() => {
      if (this.dialog.current()) this.ok()?.nativeElement.focus();
    });
  }

  protected escape(): void {
    if (this.dialog.current()) this.dialog.close(false);
  }
}
