import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { I18n } from '../core/i18n';
import { UsageLimitsView } from '../core/usage-limits';
import { Icon } from '../ui/icon';
import { limitColor, percent } from '../ui/limits';

/** Limiti d'uso dell'abbonamento, finestra per finestra. */
@Component({
  selector: 'jk-limits-settings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'block' },
  template: `
    <section class="rounded-xl border border-line bg-surface p-4">
      <div class="flex items-start gap-3">
        <div class="min-w-0 flex-1">
          <p class="text-sm font-medium">{{ i18n.t('limits.title') }}</p>
          @if (limits.limits(); as l) {
            <p class="mt-0.5 text-xs text-faint" [title]="i18n.dateTime(l.at)">
              {{ i18n.t('limits.hint', { ago: i18n.ago(l.at) }) }}
            </p>
          } @else {
            <p class="mt-0.5 text-xs text-faint">{{ i18n.t('limits.none') }}</p>
          }
        </div>
        <button
          type="button"
          class="jk-btn-outline shrink-0"
          [disabled]="refreshing()"
          [title]="i18n.t('limits.refresh.hint')"
          (click)="refresh()"
        >
          <jk-icon name="refresh" [size]="16" [class]="refreshing() ? 'animate-spin' : ''" />
          {{ i18n.t('limits.refresh') }}
        </button>
      </div>
      @if (error(); as e) {
        <p class="mt-2 text-xs text-red-600 dark:text-red-400">{{ e }}</p>
      }
      @if (limits.limits()) {
        <ul class="mt-3 space-y-3">
          @for (w of limits.windows(); track w.id) {
            <li>
              <div class="flex items-baseline gap-2 text-sm">
                <span class="min-w-0 flex-1 truncate">{{ limits.label(w.id) }}</span>
                <span class="font-mono text-xs tabular-nums">{{ pct(w.utilization) }}%</span>
              </div>
              <div class="mt-1 h-1.5 overflow-hidden rounded-full bg-subtle">
                <div
                  class="h-full rounded-full"
                  [style.width.%]="pct(w.utilization)"
                  [style.background-color]="color(w.utilization)"
                ></div>
              </div>
              @if (limits.reset(w); as r) {
                <p
                  class="mt-1 text-xs text-faint"
                  [title]="w.resetsAt ? i18n.dateTime(w.resetsAt) : ''"
                >
                  {{ r }}
                </p>
              }
            </li>
          }
        </ul>
        <p class="mt-3 text-xs text-faint">
          {{ i18n.t('limits.peak', { model: limits.model() ?? '—' }) }}
        </p>
      }
    </section>
  `,
})
export class LimitsSettings {
  protected readonly i18n = inject(I18n);
  protected readonly limits = inject(UsageLimitsView);
  private readonly http = inject(HttpClient);
  protected readonly pct = percent;
  protected readonly color = limitColor;
  protected readonly refreshing = signal(false);
  protected readonly error = signal('');

  /** Chiede al runner di leggere ora i limiti; arrivano poi anche dal canale in tempo reale. */
  protected async refresh(): Promise<void> {
    this.refreshing.set(true);
    this.error.set('');
    try {
      const l = await firstValueFrom(this.http.post('/api/limits/refresh', {}));
      if (!l) this.error.set(this.i18n.t('limits.refresh.empty'));
    } catch (e) {
      const msg = e instanceof HttpErrorResponse ? (e.error as { message?: string })?.message : '';
      this.error.set(this.i18n.t('limits.refresh.error', { reason: msg || '—' }));
    } finally {
      this.refreshing.set(false);
    }
  }
}
