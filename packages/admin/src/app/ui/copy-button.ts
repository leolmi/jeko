import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  input,
  signal,
} from '@angular/core';
import { I18n, type I18nKey } from '../core/i18n';
import { Icon, type IconName } from './icon';

/** Quanto resta la conferma (o l'errore) dopo una copia. */
const FEEDBACK_MS = 1500;

type State = 'idle' | 'ok' | 'error';
const LOOK: Record<State, { icon: IconName; label: I18nKey; color: string }> = {
  idle: { icon: 'content_copy', label: 'copy.do', color: '' },
  ok: { icon: 'check', label: 'copy.done', color: 'text-emerald-500' },
  error: { icon: 'error', label: 'copy.error', color: 'text-red-500' },
};

/** Copia un testo negli appunti, così com'è (il markdown resta markdown). */
@Component({
  selector: 'jk-copy',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'inline-flex' },
  template: `
    <button
      type="button"
      class="jk-btn-ghost px-1.5 py-1"
      [title]="i18n.t(look().label)"
      [attr.aria-label]="i18n.t(look().label)"
      (click)="copy()"
    >
      <jk-icon [name]="look().icon" [size]="14" [class]="look().color" />
    </button>
  `,
})
export class CopyButton {
  protected readonly i18n = inject(I18n);
  readonly text = input.required<string>();
  private readonly state = signal<State>('idle');
  protected readonly look = computed(() => LOOK[this.state()]);
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.timer));
  }

  protected async copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.text());
      this.state.set('ok');
    } catch {
      this.state.set('error');
    }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.state.set('idle'), FEEDBACK_MS);
  }
}
