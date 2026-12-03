import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { I18n } from '../core/i18n';
import { Settings } from '../core/settings';

/** Sessioni dei task riapribili in un programma esterno (terminale, IDE): di serie no. */
@Component({
  selector: 'jk-session-settings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block rounded-xl border border-line bg-surface p-4' },
  template: `
    <label class="flex items-start gap-3">
      <input
        type="checkbox"
        class="mt-1"
        [checked]="!!settings.value()?.externalSessions"
        [disabled]="saving() || !settings.value()"
        (change)="set($any($event.target).checked)"
      />
      <span class="min-w-0 flex-1">
        <span class="block text-sm font-medium">{{ i18n.t('settings.externalSessions') }}</span>
        <span class="mt-0.5 block text-xs text-faint">
          {{ i18n.t('settings.externalSessions.hint') }}
        </span>
      </span>
    </label>
    @if (error()) {
      <p class="mt-2 text-xs text-red-600 dark:text-red-400">{{ i18n.t('settings.error') }}</p>
    }
  `,
})
export class SessionSettings {
  protected readonly i18n = inject(I18n);
  protected readonly settings = inject(Settings);
  protected readonly saving = signal(false);
  protected readonly error = signal(false);

  protected async set(on: boolean): Promise<void> {
    const s = this.settings.value();
    if (!s) return;
    this.saving.set(true);
    this.error.set(false);
    const { externalSessions: _, ...rest } = s;
    try {
      await this.settings.save(on ? { ...rest, externalSessions: true } : rest);
    } catch {
      this.error.set(true);
    } finally {
      this.saving.set(false);
    }
  }
}
