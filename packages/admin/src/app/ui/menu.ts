import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';

/** Voce di un menu (classi del pulsante). */
export const MENU_ITEM =
  'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm whitespace-nowrap hover:bg-subtle';

/** Distanza dal pulsante e dai bordi della finestra. */
const GAP = 6;

interface Place {
  left?: number;
  right?: number;
  top?: number;
  bottom?: number;
  maxHeight: number;
}

/**
 * Pulsante che apre un menu: il contenuto con `trigger` sta nel pulsante, il resto sono le voci.
 * Si chiude scegliendo una voce, cliccando fuori, con Esc o scorrendo la pagina.
 */
@Component({
  selector: 'jk-menu',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'relative inline-block',
    '(document:click)': 'outside($event)',
    '(document:keydown.escape)': 'close()',
  },
  template: `
    <button
      #trigger
      type="button"
      [class]="button()"
      aria-haspopup="menu"
      [attr.aria-expanded]="!!at()"
      [attr.aria-label]="label()"
      [title]="label()"
      [disabled]="disabled()"
      (click)="toggle()"
    >
      <ng-content select="[trigger]" />
    </button>
    @if (at(); as p) {
      <!-- Fisso, calcolato dal pulsante: un contenitore che scorre non lo taglia. -->
      <div
        class="fixed z-50 min-w-48 overflow-y-auto rounded-xl border border-line bg-surface p-1 text-fg shadow-xl"
        [style.left.px]="p.left"
        [style.right.px]="p.right"
        [style.top.px]="p.top"
        [style.bottom.px]="p.bottom"
        [style.max-height.px]="p.maxHeight"
        role="menu"
      >
        <ng-content />
      </div>
    }
  `,
})
export class Menu {
  private readonly el = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly label = input.required<string>();
  /** Classi del pulsante. */
  readonly button = input('jk-btn-ghost px-1.5 py-1');
  readonly disabled = input(false);
  /** Il menu si sta aprendo: il momento di caricare le voci. */
  readonly opened = output();

  /** Menu aperto: dove, in coordinate della finestra; null se chiuso. */
  protected readonly at = signal<Place | null>(null);
  private readonly trigger = viewChild.required<ElementRef<HTMLElement>>('trigger');

  constructor() {
    // Scorrendo o ridimensionando il menu resterebbe staccato dal pulsante: si chiude.
    const onScroll = (e: Event) => {
      if (this.at() && !this.el.nativeElement.contains(e.target as Node)) this.close();
    };
    const onResize = () => this.close();
    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    inject(DestroyRef).onDestroy(() => {
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    });
  }

  protected toggle(): void {
    if (this.at()) return this.close();
    const r = this.trigger().nativeElement.getBoundingClientRect();
    // Verso il lato della finestra in cui c'è più posto.
    const up = r.top > window.innerHeight - r.bottom;
    const toRight = r.left + r.width / 2 < window.innerWidth / 2;
    this.at.set({
      ...(toRight ? { left: r.left } : { right: window.innerWidth - r.right }),
      ...(up ? { bottom: window.innerHeight - r.top + GAP } : { top: r.bottom + GAP }),
      maxHeight: (up ? r.top : window.innerHeight - r.bottom) - 2 * GAP,
    });
    this.opened.emit();
  }

  protected close(): void {
    this.at.set(null);
  }

  /** Un clic fuori dal pulsante chiude: anche su una voce, che l'ha già gestito. */
  protected outside(e: MouseEvent): void {
    if (this.at() && !this.trigger().nativeElement.contains(e.target as Node)) this.close();
  }
}
