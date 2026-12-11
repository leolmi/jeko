import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { AppUpdate } from '../core/app-update';
import { I18n } from '../core/i18n';

/** Avvio con Windows, nascosto nella tray (solo nell'app installata). */
@Component({
  selector: 'jk-autostart-settings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block rounded-xl border border-line bg-surface p-4' },
  template: `
    <label class="flex items-start gap-3">
      <input
        type="checkbox"
        class="mt-1"
        [checked]="!!on()"
        [disabled]="saving() || on() === null"
        (change)="set($any($event.target).checked)"
      />
      <span class="min-w-0 flex-1">
        <span class="block text-sm font-medium">{{ i18n.t('settings.autostart') }}</span>
        <span class="mt-0.5 block text-xs text-faint">
          {{
            i18n.t(
              on() === null && app.info()
                ? 'settings.autostart.unavailable'
                : 'settings.autostart.hint'
            )
          }}
        </span>
      </span>
    </label>
    @if (error()) {
      <p class="mt-2 text-xs text-red-600 dark:text-red-400">{{ i18n.t('settings.error') }}</p>
    }
  `,
})
export class AutostartSettings {
  protected readonly i18n = inject(I18n);
  protected readonly app = inject(AppUpdate);
  private readonly http = inject(HttpClient);
  protected readonly on = computed(() => this.app.info()?.autostart ?? null);
  protected readonly saving = signal(false);
  protected readonly error = signal(false);

  protected async set(on: boolean): Promise<void> {
    this.saving.set(true);
    this.error.set(false);
    try {
      const res = await firstValueFrom(
        this.http.put<{ on: boolean }>('/api/app/autostart', { on }),
      );
      this.app.info.update((i) => i && { ...i, autostart: res.on });
    } catch {
      this.error.set(true);
      await this.app.load();
    } finally {
      this.saving.set(false);
    }
  }
}
