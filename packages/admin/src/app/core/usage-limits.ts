import { computed, inject, Injectable, signal } from '@angular/core';
import { windowModel, type UsageWindow } from '@jeko/shared';
import { peakNow, percent, remaining, sessionElapsed, usedNow } from '../ui/limits';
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
    setInterval(() => this.now.set(Date.now()), 30_000);
  }

  label(id: string): string {
    const key = `limits.window.${id}` as I18nKey;
    const known = this.i18n.t(key);
    if (known !== key) return known;
    const model = windowModel(id);
    return model ? this.i18n.t('limits.window.model', { model }) : id;
  }

  /** A che punto si è della sessione di 5 ore (0..1); null se non c'è una sessione in corso. */
  readonly sessionElapsed = computed(() =>
    sessionElapsed(this.limits()?.windows ?? [], this.now()),
  );

  /** «si azzera alle 14:30 (tra 2 h 14 min)»; con la data se non è oggi. */
  reset(w: UsageWindow): string {
    if (!w.resetsAt) return '';
    const at = new Date(w.resetsAt);
    const now = this.now();
    if (at.getTime() <= now) return this.i18n.t('limits.resetDone');
    const today = at.toDateString() === new Date(now).toDateString();
    const when = today
      ? this.i18n.time(at)
      : `${this.i18n.weekday(at)} ${this.i18n.dayMonth(at)} ${this.i18n.time(at)}`;
    const left = remaining(at.getTime() - now, {
      d: this.i18n.t('limits.unit.d'),
      h: this.i18n.t('limits.unit.h'),
      m: this.i18n.t('limits.unit.m'),
    });
    return this.i18n.t(today ? 'limits.resetAt' : 'limits.resetOn', { when, left });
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
