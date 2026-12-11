import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { PHRASE_MAX_LENGTH } from '@jeko/shared';
import { I18n } from '../core/i18n';
import { Phrases } from '../core/phrases';
import { storage } from '../core/storage';
import { Icon } from '../ui/icon';

const OPEN_KEY = 'phrasesOpen';

/** Messaggi frequenti suggeriti in chat: si fissano o si tolgono. */
@Component({
  selector: 'jk-phrase-settings',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block rounded-xl border border-line bg-surface p-4' },
  template: `
    <!-- Si comprime perché la lista cresce: resta il titolo con il numero dei messaggi. -->
    <button
      type="button"
      class="-mx-1 flex items-center gap-1 rounded px-1 text-sm font-medium hover:text-accent"
      [attr.aria-expanded]="open()"
      (click)="toggle()"
    >
      <jk-icon [name]="open() ? 'expand_more' : 'chevron_right'" [size]="18" class="text-faint" />
      {{ i18n.t('phrases.title') }}
      <span class="text-xs font-normal text-faint tabular-nums">({{ phrases.list().length }})</span>
    </button>
    <p class="mt-0.5 text-xs text-faint">{{ i18n.t('phrases.hint') }}</p>

    @if (open()) {
      <form class="mt-3 flex gap-2" (submit)="$event.preventDefault(); add()">
        <input
          class="jk-input min-w-0 flex-1"
          [attr.maxlength]="MAX"
          [placeholder]="i18n.t('phrases.placeholder')"
          [value]="text()"
          (input)="text.set($any($event.target).value)"
        />
        <button type="submit" class="jk-btn-outline shrink-0" [disabled]="!text().trim() || busy()">
          <jk-icon name="push_pin" [size]="16" /> {{ i18n.t('phrases.add') }}
        </button>
      </form>
      @if (error()) {
        <p class="mt-2 text-xs text-red-600 dark:text-red-400">{{ i18n.t('phrases.error') }}</p>
      }

      <ul class="mt-3 divide-y divide-line overflow-hidden rounded-lg border border-line">
        @for (p of phrases.list(); track p.id) {
          <li class="flex items-center gap-3 px-3 py-1.5">
            <span class="min-w-0 flex-1 truncate text-sm">{{ p.text }}</span>
            <span class="shrink-0 text-xs text-faint">{{
              i18n.t('phrases.uses', { n: p.uses })
            }}</span>
            <button
              type="button"
              class="jk-btn-ghost px-1.5 py-1"
              [class.text-accent]="p.pinned"
              [class.text-faint]="!p.pinned"
              [title]="i18n.t(p.pinned ? 'phrases.unpin' : 'phrases.pin')"
              [attr.aria-label]="i18n.t(p.pinned ? 'phrases.unpin' : 'phrases.pin')"
              [attr.aria-pressed]="!!p.pinned"
              [disabled]="busy()"
              (click)="run(phrases.setPinned(p, !p.pinned))"
            >
              <jk-icon name="push_pin" [size]="16" />
            </button>
            <button
              type="button"
              class="jk-btn-danger py-1"
              [title]="i18n.t('phrases.delete')"
              [attr.aria-label]="i18n.t('phrases.delete')"
              [disabled]="busy()"
              (click)="run(phrases.remove(p))"
            >
              <jk-icon name="delete" [size]="16" />
            </button>
          </li>
        } @empty {
          <li class="px-3 py-4 text-center text-sm text-faint">{{ i18n.t('phrases.empty') }}</li>
        }
      </ul>
    }
  `,
})
export class PhraseSettings {
  protected readonly i18n = inject(I18n);
  protected readonly phrases = inject(Phrases);
  protected readonly MAX = PHRASE_MAX_LENGTH;
  protected readonly text = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal(false);
  /** Chiusa di default; lo stato resta nel browser. */
  protected readonly open = signal(storage.get(OPEN_KEY) === '1');

  constructor() {
    this.phrases.load();
  }

  protected toggle(): void {
    this.open.update((v) => !v);
    storage.set(OPEN_KEY, this.open() ? '1' : '0');
  }

  protected async add(): Promise<void> {
    const t = this.text().trim();
    if (!t) return;
    if (await this.run(this.phrases.pin(t))) this.text.set('');
  }

  protected async run(task: Promise<void>): Promise<boolean> {
    this.busy.set(true);
    this.error.set(false);
    try {
      await task;
      return true;
    } catch {
      this.error.set(true);
      return false;
    } finally {
      this.busy.set(false);
    }
  }
}
