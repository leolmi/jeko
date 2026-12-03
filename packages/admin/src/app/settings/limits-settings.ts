import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { I18n } from '../core/i18n';
import { UsageLimitsView } from '../core/usage-limits';
import { limitColor, percent } from '../ui/limits';

/** Limiti d'uso dell'abbonamento, finestra per finestra. */
@Component({
  selector: 'jk-limits-settings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <section class="rounded-xl border border-line bg-surface p-4">
      <p class="text-sm font-medium">{{ i18n.t('limits.title') }}</p>
      @if (limits.limits(); as l) {
        <p class="mt-0.5 text-xs text-faint" [title]="i18n.dateTime(l.at)">
          {{ i18n.t('limits.hint', { ago: i18n.ago(l.at) }) }}
        </p>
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
      } @else {
        <p class="mt-0.5 text-xs text-faint">{{ i18n.t('limits.none') }}</p>
      }
    </section>
  `,
})
export class LimitsSettings {
  protected readonly i18n = inject(I18n);
  protected readonly limits = inject(UsageLimitsView);
  protected readonly pct = percent;
  protected readonly color = limitColor;
}
