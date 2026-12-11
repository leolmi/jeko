import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  linkedSignal,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { httpResource } from '@angular/common/http';
import { Router } from '@angular/router';
import {
  ATTACHMENT_MAX_BYTES,
  DIRECT_WORKFLOW,
  type AgentChoice,
  type Attachment,
  type RunMode,
  type WorkflowRecord,
} from '@jeko/shared';
import { Attachments } from '../core/attachments';
import { I18n } from '../core/i18n';
import { Notes } from '../core/notes';
import { acceptsPhrase, Phrases } from '../core/phrases';
import { Projects } from '../core/projects';
import { Realtime } from '../core/realtime';
import { Runs } from '../core/runs';
import { storage } from '../core/storage';
import { AgentChoiceSelect } from '../ui/agent-choice';
import { Icon } from '../ui/icon';
import { ModeBadge, TONES } from '../ui/mode-tone';
import { WorkflowChoice, type WorkflowOption } from '../ui/workflow-choice';
import { Segmented, type SegmentOption } from '../ui/segmented';
import { AttachmentChips } from './attachment-chips';
import { pastedPaths } from './attachment-list';
import { AttachmentPreview } from './attachment-preview';

export const MODES: RunMode[] = ['headless', 'checkpoint', 'interactive'];

/**
 * Chat in fondo alla pagina: un nuovo task sul progetto attivo, nella sua cartella.
 * Il testo non inviato resta al progetto: cambiando progetto si ritrova il suo.
 */
@Component({
  selector: 'jk-task-composer',
  imports: [
    Icon,
    Segmented,
    ModeBadge,
    AgentChoiceSelect,
    WorkflowChoice,
    AttachmentChips,
    AttachmentPreview,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex flex-col bg-surface px-6 py-3' },
  template: `
    <div
      class="relative flex min-h-0 flex-col rounded-2xl border-2 bg-bg transition-colors"
      [class]="tone().border"
      [class.opacity-60]="!project()"
      (dragover)="onDragOver($event)"
      (dragleave)="onDragLeave($event)"
      (drop)="onDrop($event)"
    >
      @if (dragging()) {
        <div
          class="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-2xl bg-bg/90 text-sm text-muted"
        >
          <jk-icon name="attach_file" [size]="18" class="mr-1.5" />
          {{ i18n.t('attach.drop') }}
        </div>
      }
      <!-- Nell'angolo: non ruba una riga al testo, che a destra le lascia spazio. -->
      <jk-mode-badge class="absolute top-2 right-3" [tone]="tone()" [small]="true" />
      @if (items().length || uploading()) {
        <jk-attachment-chips
          class="px-3 pt-2.5 pr-32"
          [items]="items()"
          [url]="draftUrl"
          [removable]="true"
          (opened)="preview.set($event)"
          (removed)="removeAttachment($event)"
        >
          @if (uploading()) {
            <span class="flex h-10 items-center gap-1.5 px-2 text-xs text-faint">
              <jk-icon name="hourglass" [size]="14" class="animate-pulse" />
              {{ i18n.t('attach.uploading') }}
            </span>
          }
        </jk-attachment-chips>
      }
      <div class="relative">
        <!-- Resto di un messaggio frequente, in grigio dopo il testo scritto: Tab lo completa. -->
        @if (rest(); as r) {
          <div
            aria-hidden="true"
            class="pointer-events-none absolute inset-0 overflow-hidden pt-2.5 pr-32 pl-4 text-sm leading-relaxed break-words whitespace-pre-wrap"
          >
            <span class="invisible">{{ draft() }}</span><span class="text-faint">{{ r }}</span>
          </div>
        }
        <textarea
          #box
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
                      : working()?.limited
                        ? 'composer.limited.placeholder'
                        : working()
                          ? 'composer.queue.placeholder'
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
          (keydown)="onKeydown($event)"
          (paste)="onPaste($event)"
        ></textarea>
      </div>
      <div class="flex flex-wrap items-center gap-3 px-3 pt-1 pb-1.5">
        <!-- Continuando un task, modalità, workflow e modello sono quelli del task: si vedono soltanto. -->
        <jk-segmented
          [label]="i18n.t('composer.mode')"
          [options]="modes()"
          [value]="followRun()?.mode ?? mode()"
          (valueChange)="mode.set($event)"
          [disabled]="inTask()"
          [attr.title]="inTask() ? i18n.t('composer.fromTask') : null"
        />
        <!-- Workflow del task: parte da quello predefinito del progetto, o la richiesta libera. -->
        <jk-workflow-choice
          [options]="workflowOptions()"
          [preset]="projectWorkflow()"
          [value]="inTask() || fork() ? DIRECT : workflow()"
          (valueChange)="pickWorkflow($event)"
          [disabled]="inTask() || !!fork()"
          [title]="inTask() || fork() ? i18n.t('composer.fromTask') : ''"
          (opened)="workflows.reload()"
        />
        <!-- Vuoti, valgono quelli del progetto; continuando, quelli del task. -->
        <jk-agent-choice
          [up]="true"
          [inherited]="inTask() ? undefined : project()?.agent"
          [defaultModel]="defaultModel()"
          [value]="inTask() ? (followRun()?.agent ?? {}) : agent()"
          (valueChange)="agent.set($event)"
          [disabled]="inTask()"
          [attr.title]="inTask() ? i18n.t('composer.fromTask') : null"
        />
        <!-- Collega file del PC: il dialogo si apre col runner, i file restano dove sono. -->
        <button
          type="button"
          class="jk-btn-ghost px-1.5 py-1"
          [title]="i18n.t('attach.pick')"
          [attr.aria-label]="i18n.t('attach.pick')"
          [disabled]="!canAttach() || !rt.runner().connected"
          (click)="pickFiles()"
        >
          <jk-icon name="attach_file" [size]="18" />
        </button>
        <span class="hidden min-w-0 flex-1 truncate text-xs text-faint lg:inline">
          @if (error()) {
            <span class="text-red-600 dark:text-red-400">{{ i18n.t('composer.error') }}</span>
          } @else if (attachError()) {
            <span class="text-red-600 dark:text-red-400">{{ attachError() }}</span>
          } @else if (rest()) {
            {{ i18n.t('phrases.accept') }}
          } @else if (!rt.runner().connected) {
            {{ i18n.t('composer.queued') }}
          } @else if (working()?.limited; as at) {
            {{ i18n.t('composer.limited.hint', { at: i18n.when(at) }) }}
          } @else if (working()) {
            {{ i18n.t('composer.queue.hint') }}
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
                : busy() || working()
                  ? 'composer.enqueue'
                  : 'composer.send'
            )
          }}
        </button>
      </div>
    </div>
    @if (preview(); as a) {
      <jk-attachment-preview [item]="a" [src]="draftUrl(a)" (closed)="preview.set(null)" />
    }
  `,
})
export class TaskComposer {
  protected readonly i18n = inject(I18n);
  protected readonly rt = inject(Realtime);
  private readonly projects = inject(Projects);
  private readonly runs = inject(Runs);
  private readonly notes = inject(Notes);
  private readonly router = inject(Router);
  private readonly attachments = inject(Attachments);
  private readonly phrases = inject(Phrases);
  protected readonly draftUrl = (a: Attachment) => this.attachments.url(a);

  protected readonly project = this.projects.active;
  protected readonly draft = computed(() => {
    const p = this.project();
    return (p && this.projects.drafts()[p.id]) ?? '';
  });
  /** Testo per cui il suggerimento è stato scartato (Esc): torna cambiando il testo. */
  private readonly dismissed = signal<string | null>(null);
  /** Resto del messaggio frequente che comincia come il testo scritto. */
  protected readonly rest = computed(() => {
    const d = this.draft();
    return d === this.dismissed() ? null : this.phrases.suggest(d);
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
  protected readonly DIRECT = DIRECT_WORKFLOW;
  /** Workflow di sviluppo da scegliere: si rileggono aprendo l'elenco, se sono cambiati. */
  protected readonly workflows = httpResource<WorkflowRecord[]>(() => '/api/workflows');
  protected readonly develop = computed(() =>
    (this.workflows.hasValue() ? this.workflows.value() : []).filter((w) => w.kind === 'develop'),
  );
  /** Predefinito del progetto ('' finché non si sa qual è il predefinito di sviluppo). */
  protected readonly projectWorkflow = computed(
    () => this.project()?.workflow ?? this.develop()[0]?.name ?? '',
  );
  /**
   * Workflow del nuovo task, o il task diretto: l'ultimo scelto nel progetto (salvato in
   * locale), finché esiste; altrimenti il predefinito del progetto.
   */
  protected readonly workflow = linkedSignal<string, string>({
    source: () => `${this.project()?.id ?? ''}|${this.projectWorkflow()}`,
    computation: () => {
      const id = this.project()?.id;
      const last = id ? storage.get(`workflow.${id}`) : null;
      const known =
        last === DIRECT_WORKFLOW ||
        (!!last && (!this.workflows.hasValue() || this.develop().some((w) => w.name === last)));
      return known ? last! : this.projectWorkflow();
    },
  });

  /** Scelta dal menu: vale anche per i prossimi messaggi del progetto. */
  protected pickWorkflow(value: string): void {
    this.workflow.set(value);
    const id = this.project()?.id;
    if (id) storage.set(`workflow.${id}`, value);
  }
  /**
   * Scelte del menu: i workflow di sviluppo, uno fuori elenco (eliminato, o l'elenco non ancora
   * arrivato) e la richiesta libera.
   */
  protected readonly workflowOptions = computed((): WorkflowOption[] => {
    const list: WorkflowOption[] = this.develop().map((w) => ({
      value: w.name,
      label: w.name,
      ...(w.description && { description: w.description }),
      direct: false,
    }));
    const w = this.workflow();
    if (w !== DIRECT_WORKFLOW && !list.some((o) => o.value === w))
      list.push({
        value: w,
        label: !w
          ? this.i18n.t('agent.default')
          : this.workflows.hasValue()
            ? this.i18n.t('tasks.workflow.missing', { name: w })
            : w,
        direct: false,
      });
    list.push({
      value: DIRECT_WORKFLOW,
      label: this.i18n.t('composer.direct'),
      description: this.i18n.t('composer.direct.desc'),
      direct: true,
    });
    return list;
  });
  /** Task diretto del progetto aperto in pagina, in attesa del messaggio seguente. */
  protected readonly followUp = computed(() => {
    const f = this.runs.followUp();
    const path = this.project()?.path;
    return f && path && f.cwd?.toLowerCase() === path.toLowerCase() ? f : null;
  });
  /** Task diretto del progetto aperto in pagina, al lavoro: il messaggio va nella sua coda. */
  protected readonly working = computed(() => {
    const w = this.runs.working();
    const path = this.project()?.path;
    return w && path && w.cwd?.toLowerCase() === path.toLowerCase() ? w : null;
  });
  /** Il task che si sta continuando (o in cui si mette in coda): modalità e modello sono i suoi. */
  protected readonly followRun = computed(() => {
    const id = this.followUp()?.runId ?? this.working()?.runId;
    return id ? (this.runs.list().find((r) => r.id === id) ?? null) : null;
  });
  /** Si scrive dentro un task aperto (messaggio seguente o in coda): non se ne avvia uno nuovo. */
  protected readonly inTask = computed(() => !!this.followUp() || !!this.working());
  /** In pagina c'è un task chiuso del progetto: scrivendo se ne avvia uno nuovo. */
  protected readonly closed = computed(() => {
    const c = this.runs.closed();
    const path = this.project()?.path;
    return c && path && c.cwd?.toLowerCase() === path.toLowerCase() ? c : null;
  });
  /** Il task chiuso è diretto: il nuovo, diretto anche lui, riparte dalla sua conversazione. */
  protected readonly fork = computed(() => (this.closed()?.fork ? this.closed() : null));
  /** Modalità mostrata in alto: continuando, è quella del task (sempre diretto). */
  protected readonly isDirect = computed(
    () => this.inTask() || !!this.fork() || this.workflow() === DIRECT_WORKFLOW,
  );
  protected readonly tone = computed(() => (this.isDirect() ? TONES.direct : TONES.plan));
  protected readonly sending = signal(false);
  protected readonly error = signal(false);
  /** Allegati della chat del progetto, in caricamento, ingrandito, trascinamento in corso. */
  protected readonly items = computed(() => {
    const p = this.project();
    return p ? this.attachments.of(p.id) : [];
  });
  protected readonly uploading = computed(() => {
    const p = this.project();
    return p ? (this.attachments.uploading()[p.id] ?? 0) > 0 : false;
  });
  protected readonly preview = signal<Attachment | null>(null);
  protected readonly dragging = signal(false);
  protected readonly attachError = signal('');
  protected readonly valid = computed(
    () => !!this.project()?.path && !this.followUp()?.paused && this.draft().trim().length > 0,
  );

  private readonly box = viewChild<ElementRef<HTMLTextAreaElement>>('box');

  constructor() {
    effect(() => storage.set('mode', this.mode()));
    // Richiesta di focus (es. nuova sessione): solo quelle arrivate dopo la creazione.
    const seen = untracked(this.runs.focusComposer);
    effect(() => {
      if (this.runs.focusComposer() === seen) return;
      queueMicrotask(() => this.box()?.nativeElement.focus());
    });
  }

  protected setDraft(text: string): void {
    const p = this.project();
    if (!p) return;
    this.projects.setDraft(p.id, text);
    // Svuotata la chat, le note messe lì tornano da fare.
    if (!text.trim()) this.notes.dropPending(p.id);
  }

  /** Incollando dei file (anche un'immagine dagli appunti) diventano allegati; il testo no. */
  protected onPaste(e: ClipboardEvent): void {
    if (!this.canAttach()) return;
    const files = [...(e.clipboardData?.files ?? [])];
    if (files.length) {
      e.preventDefault();
      void this.attach(files);
      return;
    }
    // Solo percorsi (es. "Copia come percorso"): diventano collegamenti se esistono.
    const text = e.clipboardData?.getData('text/plain') ?? '';
    const paths = pastedPaths(text);
    if (!paths) return;
    e.preventDefault();
    const area = e.target as HTMLTextAreaElement;
    const at = { start: area.selectionStart, end: area.selectionEnd };
    void this.linkPasted(paths, text, area, at);
  }

  /** Se qualche percorso non esiste, il testo incollato torna testo, dov'era il cursore. */
  private async linkPasted(
    paths: string[],
    text: string,
    area: HTMLTextAreaElement,
    at: { start: number; end: number },
  ): Promise<void> {
    const p = this.project();
    if (!p) return;
    let linked = false;
    try {
      linked = await this.attachments.link(p.id, paths);
    } catch {
      /* il testo resta testo */
    }
    if (linked) return;
    area.setRangeText(text, at.start, at.end, 'end');
    this.setDraft(area.value);
  }

  protected async pickFiles(): Promise<void> {
    const p = this.project();
    if (!p || !this.canAttach()) return;
    this.attachError.set('');
    try {
      await this.attachments.pick(p.id, p.path);
    } catch {
      this.attachError.set(this.i18n.t('attach.pick.error'));
    }
  }

  protected onDragOver(e: DragEvent): void {
    if (!this.canAttach() || !e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    this.dragging.set(true);
  }

  protected onDragLeave(e: DragEvent): void {
    // Passando sopra un elemento interno non si esce dal riquadro.
    const to = e.relatedTarget as Node | null;
    if (!to || !(e.currentTarget as Node).contains(to)) this.dragging.set(false);
  }

  protected onDrop(e: DragEvent): void {
    this.dragging.set(false);
    const files = [...(e.dataTransfer?.files ?? [])];
    if (!files.length || !this.canAttach()) return;
    e.preventDefault();
    void this.attach(files);
  }

  protected removeAttachment(a: Attachment): void {
    const p = this.project();
    if (p) this.attachments.remove(p.id, a);
  }

  protected canAttach(): boolean {
    return !!this.project()?.path && !this.followUp()?.paused;
  }

  private async attach(files: File[]): Promise<void> {
    const p = this.project();
    if (!p) return;
    this.attachError.set('');
    const failed = await this.attachments.upload(p.id, files);
    const first = failed[0];
    if (first)
      this.attachError.set(
        first.tooBig
          ? this.i18n.t('attach.tooBig', {
              mb: ATTACHMENT_MAX_BYTES / 1024 / 1024,
              name: first.name,
            })
          : this.i18n.t('attach.error', { name: first.name }),
      );
  }

  /** Tab (o Freccia destra in fondo) completa col messaggio frequente; Esc lo scarta. */
  protected onKeydown(e: KeyboardEvent): void {
    const rest = this.rest();
    if (!rest) return;
    if (e.key === 'Escape') {
      this.dismissed.set(this.draft());
      return;
    }
    if (!acceptsPhrase(e)) return;
    e.preventDefault();
    this.setDraft(this.draft() + rest);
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
    const files = this.items();
    const done = () => {
      this.sending.set(false);
      this.projects.setDraft(p.id, '');
      // Il server ha contato il messaggio: i frequenti si rileggono.
      this.phrases.load();
      // Gli allegati sono passati al task: la chat riparte vuota.
      this.attachments.clear(p.id);
    };
    const error = () => {
      this.sending.set(false);
      this.error.set(true);
    };
    // Task diretto aperto in pagina: il messaggio lo continua, non ne avvia uno nuovo.
    const f = this.followUp();
    if (f) {
      this.runs.continue(f.runId, f.promptId, request, files).subscribe({
        next: () => {
          this.notes.linkRun(p.id, f.runId);
          done();
        },
        error,
      });
      return;
    }
    // Task diretto al lavoro: il messaggio aspetta in coda la fine del turno.
    const w = this.working();
    if (w) {
      this.runs.enqueue(w.runId, request, files).subscribe({
        next: () => {
          this.notes.linkRun(p.id, w.runId);
          done();
        },
        error,
      });
      return;
    }
    const from = this.fork()?.id;
    const workflow = this.workflow();
    this.runs
      .start({
        request,
        mode: this.mode(),
        cwd: p.path,
        ...(workflow === DIRECT_WORKFLOW || from ? { direct: true } : workflow ? { workflow } : {}),
        ...(from && { from }),
        ...(files.length && { attachments: files }),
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
