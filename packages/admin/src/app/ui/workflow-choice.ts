import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  input,
  model,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { I18n } from '../core/i18n';
import { Icon } from './icon';
import { TONES } from './mode-tone';

/** Una scelta del menu: un workflow di sviluppo o la richiesta libera. */
export interface WorkflowOption {
  value: string;
  label: string;
  description?: string;
  direct: boolean;
}

const ITEM =
  'flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm hover:bg-subtle';
const PANEL = 'rounded-xl border border-line bg-surface p-1 shadow-xl';

/**
 * Workflow del task in un pulsante con icona, nome e descrizione: il menu elenca le scelte,
 * con quella predefinita del progetto (`preset`) segnata.
 */
@Component({
  selector: 'jk-workflow-choice',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'relative inline-block min-w-0',
    '(document:click)': 'outside($event)',
    '(document:keydown.escape)': 'close()',
  },
  template: `
    <button
      #trigger
      type="button"
      class="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-lg px-1.5 py-1 text-xs"
      [class]="disabled() ? 'pointer-events-none opacity-60' : 'hover:bg-subtle'"
      aria-haspopup="menu"
      [attr.aria-expanded]="!!open()"
      [attr.aria-label]="i18n.t('composer.workflow')"
      [title]="title() || current()?.description || ''"
      [disabled]="disabled()"
      (click)="toggle()"
    >
      <span
        class="flex size-6 shrink-0 items-center justify-center rounded-md"
        [class]="toneOf(current()).active"
      >
        <jk-icon [name]="toneOf(current()).icon" [size]="16" />
      </span>
      <span class="shrink-0 font-medium">{{ current()?.label ?? '…' }}</span>
      @if (current()?.description; as d) {
        <span class="hidden max-w-56 truncate text-faint xl:inline">{{ d }}</span>
      }
      @if (!disabled()) {
        <jk-icon name="expand_more" [size]="14" class="shrink-0 text-faint" />
      }
    </button>

    @if (open(); as at) {
      <!-- Fisso, calcolato dal pulsante: un contenitore che scorre non lo taglia. -->
      <div
        role="menu"
        class="fixed z-50 w-80"
        [style.left.px]="at.left"
        [style.bottom.px]="at.bottom"
      >
        <div [class]="PANEL">
          @for (o of options(); track o.value) {
            <button
              type="button"
              role="menuitemradio"
              [attr.aria-checked]="o.value === value()"
              [class]="ITEM"
              (click)="pick(o.value)"
            >
              <span
                class="flex size-7 shrink-0 items-center justify-center rounded-md"
                [class]="toneOf(o).active"
              >
                <jk-icon [name]="toneOf(o).icon" [size]="16" />
              </span>
              <span class="min-w-0 flex-1">
                <span class="flex items-center gap-1.5">
                  <span class="truncate font-medium">{{ o.label }}</span>
                  @if (o.value === preset()) {
                    <span class="shrink-0 rounded-full bg-subtle px-1.5 text-[10px] text-muted">
                      {{ i18n.t('composer.workflow.preset') }}
                    </span>
                  }
                </span>
                @if (o.description) {
                  <span class="line-clamp-2 text-xs text-faint">{{ o.description }}</span>
                }
              </span>
              @if (o.value === value()) {
                <jk-icon name="check" [size]="16" class="mt-0.5 shrink-0 text-sky-500" />
              }
            </button>
          }
        </div>
      </div>
    }
  `,
})
export class WorkflowChoice {
  protected readonly i18n = inject(I18n);
  private readonly el = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly value = model.required<string>();
  readonly options = input.required<WorkflowOption[]>();
  /** La scelta predefinita del progetto. */
  readonly preset = input('');
  /** Solo da vedere: mostra la scelta ma non apre il menu. */
  readonly disabled = input(false);
  /** Suggerimento del pulsante al posto della descrizione. */
  readonly title = input('');
  /** Il menu si è aperto (es. per rileggere i workflow). */
  readonly opened = output();

  protected readonly ITEM = ITEM;
  protected readonly PANEL = PANEL;
  /** Menu aperto, sopra al pulsante: dove, in coordinate della finestra; null se chiuso. */
  protected readonly open = signal<{ left: number; bottom: number } | null>(null);
  private readonly trigger = viewChild.required<ElementRef<HTMLElement>>('trigger');

  protected readonly current = computed(() => this.options().find((o) => o.value === this.value()));

  constructor() {
    // Scorrendo o ridimensionando il menu resterebbe staccato dal pulsante: si chiude.
    const onScroll = (e: Event) => {
      if (this.open() && !this.el.nativeElement.contains(e.target as Node)) this.close();
    };
    const onResize = () => this.close();
    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    inject(DestroyRef).onDestroy(() => {
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    });
  }

  protected toneOf(o: WorkflowOption | undefined) {
    return o?.direct ? TONES.direct : TONES.plan;
  }

  protected toggle(): void {
    if (this.open()) return this.open.set(null);
    const r = this.trigger().nativeElement.getBoundingClientRect();
    this.open.set({ left: r.left, bottom: window.innerHeight - r.top + 6 });
    this.opened.emit();
  }

  protected close(): void {
    this.open.set(null);
  }

  protected outside(e: MouseEvent): void {
    if (this.open() && !this.el.nativeElement.contains(e.target as Node)) this.close();
  }

  protected pick(v: string): void {
    this.value.set(v);
    this.close();
  }
}
