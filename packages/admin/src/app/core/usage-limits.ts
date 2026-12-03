import { computed, inject, Injectable, signal } from '@angular/core';
import { windowModel, type UsageWindow } from '@jeko/shared';
import { peakNow, percent, usedNow } from '../ui/limits';
import { I18n, type I18nKey } from './i18n';
import { Projects } from './projects';
import { Realtime } from './realtime';

/** Limiti d'uso dell'abbonamento per l'interfaccia: quota attuale, nomi e azzeramenti. */
@Injectable({ providedIn: 'root' })
export class UsageLimitsView {
  private readonly rt = inject(Realtime);
  private readonly projects = inject(Projects);
  private readonly i18n = inject(I18n);
  /** Ora, aggiornata ogni minuto: le quote si azzerano col tempo. */
  private readonly now = signal(Date.now());

  readonly limits = this.rt.limits;
  /** Ultimo modello visto nei task: le finestre riservate a un modello valgono solo per lui. */
  readonly model = computed(() => this.projects.defaultModel(null) ?? null);
  readonly peak = computed(() => peakNow(this.limits(), this.model(), this.now()));
  readonly windows = computed(() =>
    (this.limits()?.windows ?? []).map((w) => ({ ...w, utilization: usedNow(w, this.now()) })),
  );

  constructor() {
    setInterval(() => this.now.set(Date.now()), 60_000);
  }

  label(id: string): string {
    const key = `limits.window.${id}` as I18nKey;
    const known = this.i18n.t(key);
    if (known !== key) return known;
    const model = windowModel(id);
    return model ? this.i18n.t('limits.window.model', { model }) : id;
  }

  reset(w: UsageWindow): string {
    if (!w.resetsAt) return '';
    return Date.parse(w.resetsAt) <= this.now()
      ? this.i18n.t('limits.resetDone')
      : this.i18n.t('limits.reset', { when: this.i18n.ago(w.resetsAt) });
  }

  /** Suggerimento della barra in alto. */
  readonly tip = computed(() => {
    const p = this.peak();
    if (!p) return '';
    const text = this.i18n.t('limits.tip', {
      pct: percent(p.utilization),
      window: this.label(p.id),
    });
    const reset = this.reset(p);
    return reset ? `${text} · ${reset}` : text;
  });
}
