import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { I18n } from '../core/i18n';
import { Icon } from '../ui/icon';
import type { Breakdown, StepShare } from './breakdown';

/** Colori dei passi, nell'ordine della quota (blu e ambra restano alle modalità). */
const COLORS = [
  'bg-violet-500',
  'bg-emerald-500',
  'bg-rose-500',
  'bg-indigo-400',
  'bg-teal-400',
  'bg-fuchsia-400',
  'bg-lime-500',
];
const OTHER = 'bg-zinc-400 dark:bg-zinc-500';

/**
 * Dove ha speso la run: una riga con la barra, l'ultimo passo e il totale.
 * Cliccata, apre il dettaglio con tutte le voci.
 */
@Component({
  selector: 'jk-usage-bar',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block', '(document:keydown.escape)': 'open.set(false)' },
  template: `
    @let b = breakdown();
    @let title = i18n.t(b.measure === 'cost' ? 'breakdown.title' : 'breakdown.tokens');
    <button
      type="button"
      class="flex w-full items-center gap-3 text-left hover:opacity-80"
      [title]="i18n.t('breakdown.details')"
      (click)="open.set(true)"
    >
      <span class="jk-label shrink-0">{{ title }}</span>
      <div
        class="flex h-1.5 min-w-0 flex-1 gap-px overflow-hidden rounded-full bg-subtle"
        role="img"
        [attr.aria-label]="summary(b)"
      >
        @for (s of b.steps; track s.stepId; let i = $index) {
          <span class="h-full" [class]="color(i)" [style.width.%]="s.share * 100"></span>
        }
      </div>
      <span class="max-w-[40%] shrink-0 truncate text-xs text-muted">
        {{ i18n.t('breakdown.last') }}: <span class="text-fg">{{ b.last.title }}</span>
        <span class="font-mono text-faint">{{ amount(b.last.value, b) }}</span>
      </span>
      <span class="shrink-0 font-mono text-xs text-muted">{{ amount(b.total, b) }}</span>
      <jk-icon name="chevron_right" [size]="14" class="shrink-0 text-faint" />
    </button>

    @if (open()) {
      <div class="fixed inset-0 z-50 flex items-center justify-center p-6">
        <!-- Lo sfondo chiude, come Esc. -->
        <button
          type="button"
          tabindex="-1"
          class="absolute inset-0 cursor-default bg-black/40"
          [attr.aria-label]="i18n.t('attach.close')"
          (click)="open.set(false)"
        ></button>
        <div
          role="dialog"
          aria-modal="true"
          [attr.aria-label]="title"
          class="relative flex max-h-full w-full max-w-lg flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-xl"
        >
          <div class="flex items-center gap-2 border-b border-line px-4 py-2">
            <span class="jk-label min-w-0 flex-1">{{ title }}</span>
            <span class="font-mono text-xs text-muted">{{ amount(b.total, b) }}</span>
            <button
              type="button"
              class="jk-btn-ghost px-1.5 py-1"
              [title]="i18n.t('attach.close')"
              [attr.aria-label]="i18n.t('attach.close')"
              (click)="open.set(false)"
            >
              <jk-icon name="close" [size]="16" />
            </button>
          </div>
          <div class="px-4 pt-3">
            <div class="flex h-2.5 gap-px overflow-hidden rounded-full bg-subtle">
              @for (s of b.steps; track s.stepId; let i = $index) {
                <span
                  class="h-full"
                  [class]="color(i)"
                  [style.width.%]="s.share * 100"
                  [title]="label(s, b)"
                ></span>
              }
            </div>
          </div>
          <ul class="min-h-0 flex-1 overflow-y-auto px-4 py-2 text-xs text-muted">
            @for (s of b.steps; track s.stepId; let i = $index) {
              <li class="flex items-center gap-2 py-1" [title]="i18n.usage(s.usage).detail">
                <span class="size-2 shrink-0 rounded-full" [class]="color(i)"></span>
                <span class="min-w-0 flex-1 truncate text-fg">{{ s.title }}</span>
                @if (s.runs > 1) {
                  <span class="text-faint">×{{ s.runs }}</span>
                }
                <span class="w-12 text-right font-mono">{{ percent(s.share) }}</span>
                <span class="w-20 text-right font-mono text-faint">{{ amount(s.value, b) }}</span>
              </li>
            }
          </ul>
        </div>
      </div>
    }
  `,
})
export class UsageBar {
  protected readonly i18n = inject(I18n);
  readonly breakdown = input.required<Breakdown>();
  protected readonly open = signal(false);

  protected color(i: number): string {
    return COLORS[i] ?? OTHER;
  }

  protected percent(share: number): string {
    return new Intl.NumberFormat(this.i18n.lang(), {
      style: 'percent',
      maximumFractionDigits: share < 0.1 ? 1 : 0,
    }).format(share);
  }

  protected amount(n: number, b: Breakdown): string {
    return b.measure === 'cost'
      ? this.i18n.money(n)
      : this.i18n.t('usage.tokens', { n: this.i18n.compact(n) });
  }

  protected label(s: StepShare, b: Breakdown): string {
    return `${s.title}: ${this.percent(s.share)} · ${this.amount(s.value, b)}`;
  }

  protected summary(b: Breakdown): string {
    return b.steps.map((s) => this.label(s, b)).join(', ');
  }
}
