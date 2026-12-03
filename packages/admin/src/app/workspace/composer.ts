import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  linkedSignal,
  signal,
} from '@angular/core';
import { Router } from '@angular/router';
import type { AgentChoice, RunMode } from '@jeko/shared';
import { I18n } from '../core/i18n';
import { Notes } from '../core/notes';
import { Projects } from '../core/projects';
import { Realtime } from '../core/realtime';
import { Runs } from '../core/runs';
import { storage } from '../core/storage';
import { AgentChoiceSelect } from '../ui/agent-choice';
import { Icon } from '../ui/icon';
import { ModeBadge, TONES } from '../ui/mode-tone';
import { Segmented, type SegmentOption } from '../ui/segmented';

export const MODES: RunMode[] = ['headless', 'checkpoint', 'interactive'];

/**
 * Chat in fondo alla pagina: un nuovo task sul progetto attivo, nella sua cartella.
 * Il testo non inviato resta al progetto: cambiando progetto si ritrova il suo.
 */
@Component({
  selector: 'jk-task-composer',
  imports: [Icon, Segmented, ModeBadge, AgentChoiceSelect],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex flex-col bg-surface px-6 py-3' },
  template: `
    <div
      class="relative flex min-h-0 flex-col rounded-2xl border-2 bg-bg transition-colors"
      [class]="tone().border"
      [class.opacity-60]="!project()"
    >
      <!-- Nell'angolo: non ruba una riga al testo, che a destra le lascia spazio. -->
      <jk-mode-badge class="absolute top-2 right-3" [tone]="tone()" [small]="true" />
      <textarea
        class="block min-h-[calc(1lh+0.75rem)] w-full resize-none bg-transparent pt-2.5 pr-32 pl-4 text-sm leading-relaxed outline-none [field-sizing:content]"
        [attr.aria-label]="i18n.t('composer.request')"
        [placeholder]="
          !project()
            ? i18n.t('ws.empty')
            : followUp()?.paused
              ? i18n.t('composer.paused.placeholder', { target: followUp()!.paused! })
              : i18n.t(
                  followUp()
                    ? 'composer.continue.placeholder'
                    : fork()
                      ? 'composer.fork.placeholder'
                      : closed()
                        ? 'composer.closed.placeholder'
                        : 'composer.placeholder',
                  { name: project()!.name }
                )
        "
        [disabled]="!project()?.path || !!followUp()?.paused"
        [value]="draft()"
        (input)="setDraft($any($event.target).value)"
        (keydown.enter)="onEnter($any($event))"
      ></textarea>
      <div class="flex flex-wrap items-center gap-3 px-3 pt-1 pb-1.5">
        <!-- Continuando un task, modalità, workflow e modello sono quelli del task: si vedono soltanto. -->
        <jk-segmented
          [label]="i18n.t('composer.mode')"
          [options]="modes()"
          [value]="followRun()?.mode ?? mode()"
          (valueChange)="mode.set($event)"
          [disabled]="!!followUp()"
          [attr.title]="followUp() ? i18n.t('composer.fromTask') : null"
        />
        <!-- Con o senza workflow: un pulsante, l'icona evidenziata è la modalità attiva. -->
        <button
          type="button"
          class="inline-flex rounded-lg bg-subtle p-0.5"
          [class.invisible]="followUp() || fork()"
          [attr.aria-label]="i18n.t('composer.switch')"
          [attr.aria-pressed]="direct()"
          [title]="i18n.t(direct() ? 'composer.direct.hint' : 'composer.plan.hint')"
          (click)="direct.set(!direct())"
        >
          <span
            class="rounded-md p-1.5 transition-colors"
            [class]="!direct() ? TONES.plan.active : 'text-muted'"
          >
            <jk-icon name="account_tree" [size]="16" />
          </span>
          <span
            class="rounded-md p-1.5 transition-colors"
            [class]="direct() ? TONES.direct.active : 'text-muted'"
          >
            <jk-icon name="flash_on" [size]="16" />
          </span>
        </button>
        <!-- Vuoti, valgono quelli del progetto; continuando, quelli del task. -->
        <jk-agent-choice
          [up]="true"
          [inherited]="followUp() ? undefined : project()?.agent"
          [defaultModel]="defaultModel()"
          [value]="followUp() ? (followRun()?.agent ?? {}) : agent()"
          (valueChange)="agent.set($event)"
          [disabled]="!!followUp()"
          [attr.title]="followUp() ? i18n.t('composer.fromTask') : null"
        />
        <span class="hidden min-w-0 flex-1 truncate text-xs text-faint lg:inline">
          @if (error()) {
            <span class="text-red-600 dark:text-red-400">{{ i18n.t('composer.error') }}</span>
          } @else if (!rt.runner().connected) {
            {{ i18n.t('composer.queued') }}
          } @else if (busy() && !followUp()) {
            {{ i18n.t('composer.busy') }}
          } @else {
            {{ i18n.t('composer.shortcut') }}
          }
        </span>
        <button
          type="button"
          class="jk-btn ml-auto hover:opacity-90"
          [class]="tone().active"
          [disabled]="!valid() || sending()"
          (click)="submit()"
        >
          <jk-icon name="send" [size]="16" />
          {{
            i18n.t(
              followUp() || (fork() && !busy())
                ? 'composer.continue'
                : busy()
                  ? 'composer.enqueue'
                  : 'composer.send'
            )
          }}
        </button>
      </div>
    </div>
  `,
})
export class TaskComposer {
  protected readonly i18n = inject(I18n);
  protected readonly rt = inject(Realtime);
  private readonly projects = inject(Projects);
  private readonly runs = inject(Runs);
  private readonly notes = inject(Notes);
  private readonly router = inject(Router);

  protected readonly project = this.projects.active;
  protected readonly draft = computed(() => {
    const p = this.project();
    return (p && this.projects.drafts()[p.id]) ?? '';
  });
  /** Il progetto ha già un task attivo: il nuovo andrà in coda. */
  protected readonly busy = computed(() => (this.project()?.open.length ?? 0) > 0);
  protected readonly mode = signal<RunMode>(
    MODES.find((m) => m === storage.get('mode')) ?? 'checkpoint',
  );
  protected readonly modes = computed((): SegmentOption<RunMode>[] =>
    MODES.map((m) => ({
      value: m,
      label: this.i18n.t(`composer.mode.${m}`),
      hint: this.i18n.t(`composer.mode.${m}.hint`),
    })),
  );
  /** Ragionamento e modello del task: si riparte da quelli del progetto a ogni cambio. */
  protected readonly agent = linkedSignal<string | undefined, AgentChoice>({
    source: () => this.project()?.id,
    computation: () => ({}),
  });
  protected readonly defaultModel = computed(() =>
    this.projects.defaultModel(this.project()?.path),
  );
  /** Task diretto, senza workflow di sviluppo: resta com'è, come la modalità. */
  protected readonly direct = signal(storage.get('direct') === '1');
  /** Task diretto del progetto aperto in pagina, in attesa del messaggio seguente. */
  protected readonly followUp = computed(() => {
    const f = this.runs.followUp();
    const path = this.project()?.path;
    return f && path && f.cwd?.toLowerCase() === path.toLowerCase() ? f : null;
  });
  /** Il task che si sta continuando: modalità e modello mostrati sono i suoi. */
  protected readonly followRun = computed(() => {
    const f = this.followUp();
    return f ? (this.runs.list().find((r) => r.id === f.runId) ?? null) : null;
  });
  /** In pagina c'è un task chiuso del progetto: scrivendo se ne avvia uno nuovo. */
  protected readonly closed = computed(() => {
    const c = this.runs.closed();
    const path = this.project()?.path;
    return c && path && c.cwd?.toLowerCase() === path.toLowerCase() ? c : null;
  });
  /** Il task chiuso è diretto: il nuovo, diretto anche lui, riparte dalla sua conversazione. */
  protected readonly fork = computed(() => (this.closed()?.fork ? this.closed() : null));
  /** Modalità mostrata in alto: continuando, è quella del task (sempre diretto). */
  protected readonly isDirect = computed(() => !!this.followUp() || !!this.fork() || this.direct());
  protected readonly TONES = TONES;
  protected readonly tone = computed(() => (this.isDirect() ? TONES.direct : TONES.plan));
  protected readonly sending = signal(false);
  protected readonly error = signal(false);
  protected readonly valid = computed(
    () => !!this.project()?.path && !this.followUp()?.paused && this.draft().trim().length > 0,
  );

  constructor() {
    effect(() => storage.set('mode', this.mode()));
    effect(() => storage.set('direct', this.direct() ? '1' : '0'));
  }

  protected setDraft(text: string): void {
    const p = this.project();
    if (!p) return;
    this.projects.setDraft(p.id, text);
    // Svuotata la chat, le note messe lì tornano da fare.
    if (!text.trim()) this.notes.dropPending(p.id);
  }

  /** Invio manda il messaggio; Ctrl+Invio (o Maiusc+Invio) va a capo. */
  protected onEnter(e: KeyboardEvent): void {
    if (e.isComposing || e.altKey || e.metaKey) return;
    if (e.shiftKey) return; // a capo del textarea
    e.preventDefault();
    if (!e.ctrlKey) {
      this.submit();
      return;
    }
    const area = e.target as HTMLTextAreaElement;
    area.setRangeText('\n', area.selectionStart, area.selectionEnd, 'end');
    this.setDraft(area.value);
  }

  protected submit(): void {
    const p = this.project();
    if (!p || !this.valid() || this.sending()) return;
    this.sending.set(true);
    this.error.set(false);
    const request = this.draft().trim();
    const done = () => {
      this.sending.set(false);
      this.projects.setDraft(p.id, '');
    };
    const error = () => {
      this.sending.set(false);
      this.error.set(true);
    };
    // Task diretto aperto in pagina: il messaggio lo continua, non ne avvia uno nuovo.
    const f = this.followUp();
    if (f) {
      this.runs.continue(f.runId, f.promptId, request).subscribe({
        next: () => {
          this.notes.linkRun(p.id, f.runId);
          done();
        },
        error,
      });
      return;
    }
    const from = this.fork()?.id;
    this.runs
      .start({
        request,
        mode: this.mode(),
        cwd: p.path,
        ...((this.direct() || from) && { direct: true }),
        ...(from && { from }),
        ...(Object.keys(this.agent()).length && { agent: this.agent() }),
      })
      .subscribe({
        next: (run) => {
          this.notes.linkRun(p.id, run.id);
          done();
          void this.router.navigate(['/runs', run.id]);
        },
        error,
      });
  }
}
