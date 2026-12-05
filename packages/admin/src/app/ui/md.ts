import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  input,
} from '@angular/core';
import { I18n } from '../core/i18n';
import { iconPath, type IconName } from './icon';
import { renderMarkdown } from './markdown';

/** Quanto resta la conferma dopo una copia. */
const FEEDBACK_MS = 1500;
const SVG = 'http://www.w3.org/2000/svg';

/**
 * Testo in markdown reso leggibile (risposte di claude, note…). Ogni blocco di codice ha un
 * pulsante per copiarne solo il contenuto: aggiunto qui dopo il rendering, perché la pulizia
 * di [innerHTML] toglierebbe pulsanti e SVG.
 */
@Component({
  selector: 'jk-md',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'jk-md block break-words', '[innerHTML]': 'html()' },
  template: '',
})
export class Md {
  private readonly i18n = inject(I18n);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  readonly text = input.required<string>();
  protected readonly html = computed(() => renderMarkdown(this.text()));
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();

  constructor() {
    afterRenderEffect(() => {
      this.html();
      for (const box of this.host.querySelectorAll<HTMLElement>('.jk-md-code')) {
        if (!box.querySelector('.jk-md-copy')) box.append(this.copyButton(box));
      }
    });
    inject(DestroyRef).onDestroy(() => this.timers.forEach(clearTimeout));
  }

  private copyButton(box: HTMLElement): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'jk-md-copy jk-btn-ghost px-1.5 py-1';
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '14');
    svg.setAttribute('height', '14');
    svg.setAttribute('fill', 'currentColor');
    const path = document.createElementNS(SVG, 'path');
    svg.append(path);
    button.append(svg);
    const show = (icon: IconName, label: 'copy.do' | 'copy.done' | 'copy.error', color = '') => {
      path.setAttribute('d', iconPath(icon));
      svg.setAttribute('class', color);
      button.title = this.i18n.t(label);
      button.setAttribute('aria-label', button.title);
    };
    show('content_copy', 'copy.do');
    button.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(box.querySelector('code')?.textContent ?? '');
        show('check', 'copy.done', 'text-emerald-500');
      } catch {
        show('error', 'copy.error', 'text-red-500');
      }
      const timer = setTimeout(() => {
        this.timers.delete(timer);
        show('content_copy', 'copy.do');
      }, FEEDBACK_MS);
      this.timers.add(timer);
    });
    return button;
  }
}
