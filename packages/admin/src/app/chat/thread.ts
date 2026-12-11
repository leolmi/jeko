import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom, type Observable } from 'rxjs';
import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { Router, RouterLink } from '@angular/router';
import {
  DIRECT_FOLLOW_UP,
  DIRECT_WORKFLOW,
  FINAL_STATUSES,
  type Answer,
  type Attachment,
  type RunDetail,
  type TaskProcess,
} from '@jeko/shared';
import { Dialog } from '../core/dialog';
import { I18n, type I18nKey } from '../core/i18n';
import { Notes } from '../core/notes';
import { Projects } from '../core/projects';
import { Realtime } from '../core/realtime';
import { named, Runs } from '../core/runs';
import { CopyButton } from '../ui/copy-button';
import { Icon } from '../ui/icon';
import { Md } from '../ui/md';
import { Menu, MENU_ITEM } from '../ui/menu';
import { ModeBadge, runTone } from '../ui/mode-tone';
import { OpenWith } from '../ui/open-with';
import { Status } from '../ui/status';
import { PromptCard } from './prompt-card';
import { buildBreakdown } from './breakdown';
import { buildTimeline } from './timeline';
import { UsageBar } from './usage-bar';
import { AttachmentChips } from '../workspace/attachment-chips';
import { AttachmentPreview } from '../workspace/attachment-preview';

/** Filo di una run: la richiesta, l'avanzamento e le domande a cui rispondere. */
@Component({
  selector: 'jk-thread',
  imports: [
    NgTemplateOutlet,
    RouterLink,
    CopyButton,
    Icon,
    Md,
    Menu,
    OpenWith,
    Status,
    PromptCard,
    ModeBadge,
    UsageBar,
    AttachmentChips,
    AttachmentPreview,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex h-full flex-col' },
  template: `
    @if (missing()) {
      <p class="m-auto text-sm text-muted">{{ i18n.t('thread.notFound') }}</p>
    } @else if (run(); as r) {
      <header class="flex items-center gap-3 border-b border-line px-6 py-3">
        <a
          routerLink="/"
          class="jk-btn-ghost -ml-2 px-1.5"
          [title]="i18n.t('tasks.back')"
          [attr.aria-label]="i18n.t('tasks.back')"
        >
          <jk-icon name="arrow_back" [size]="18" />
        </a>
        <div class="min-w-0 flex-1">
          <p class="truncate text-sm font-medium">{{ r.request || i18n.t('tasks.blank') }}</p>
          <p class="font-mono text-xs text-faint">
            {{ r.workflow }}@{{ r.version }} · {{ r.mode }}
            @if (r.usage; as u) {
              @let use = i18n.usage(u);
              <span class="cursor-help" [title]="use.detail">· {{ use.short }}</span>
            }
          </p>
          @if (origin(); as o) {
            <p class="truncate text-xs text-muted">
              {{ i18n.t('thread.from') }}
              <a class="underline hover:text-fg" [routerLink]="['/runs', o.id]">{{
                o.request || i18n.t('tasks.blank')
              }}</a>
            </p>
          }
        </div>
        <jk-mode-badge [tone]="runTone(r)" />
        <jk-status [status]="r.status" />
        @if (project(); as p) {
          @if (p.path) {
            <jk-open-with [projectId]="p.id" [runId]="sessionRun()" />
          }
        }
        @if (!final() && alive().length > 0) {
          <button
            type="button"
            class="jk-btn-ghost"
            [title]="i18n.t('thread.processes.title')"
            [disabled]="stopping()"
            (click)="stopProcesses()"
          >
            <jk-icon name="terminal" [size]="16" />
            {{ i18n.t('thread.processes', { n: alive().length }) }}
          </button>
        }
        @if (!final()) {
          <button type="button" class="jk-btn-ghost" (click)="cancel()">
            <jk-icon name="stop" [size]="16" />
            {{ i18n.t('thread.cancel') }}
          </button>
        } @else {
          <button
            type="button"
            class="jk-btn-danger py-1"
            [title]="i18n.t('tasks.delete')"
            [attr.aria-label]="i18n.t('tasks.delete')"
            (click)="remove()"
          >
            <jk-icon name="delete" [size]="18" />
          </button>
        }
      </header>
      @if (breakdown(); as b) {
        <jk-usage-bar class="border-b border-line px-6 py-1.5" [breakdown]="b" />
      }

      <div #scroller class="flex-1 overflow-y-auto">
        <ol class="flex flex-col gap-3 px-6 py-8">
          @for (item of timeline(); track item.key) {
            <li>
              @switch (item.kind) {
                @case ('request') {
                  <div class="flex justify-end">
                    <div
                      class="max-w-[85%] rounded-2xl rounded-br-md bg-accent px-4 py-2.5 text-accent-fg"
                    >
                      <p class="text-sm leading-relaxed whitespace-pre-wrap">{{ item.text }}</p>
                    </div>
                  </div>
                  @if (item.attachments; as files) {
                    <jk-attachment-chips
                      class="mt-1.5 justify-end"
                      [items]="files"
                      [url]="attachmentUrl"
                      (opened)="preview.set($event)"
                    />
                  }
                }
                @case ('step') {
                  <div class="group">
                    <div class="flex items-center gap-2.5 text-sm">
                      @switch (item.state) {
                        @case ('running') {
                          <span class="flex size-5 items-center justify-center">
                            <span
                              class="size-2 animate-pulse rounded-full"
                              [class]="runTone(r).dot"
                            ></span>
                          </span>
                        }
                        @case ('ok') {
                          <jk-icon name="check_circle" [size]="20" class="text-emerald-500" />
                        }
                        @case ('failed') {
                          <jk-icon name="error" [size]="20" class="text-red-500" />
                        }
                        @case ('skipped') {
                          <jk-icon name="skip_next" [size]="20" class="text-faint" />
                        }
                      }
                      <span
                        [class]="item.state === 'skipped' ? 'text-faint line-through' : 'text-fg'"
                        [class.font-mono]="!item.title"
                        >{{ item.title ?? item.stepId }}</span
                      >
                      @if (item.title) {
                        <span class="font-mono text-xs text-faint">{{ item.stepId }}</span>
                      }
                      @if (item.state === 'running') {
                        <span class="text-xs text-muted">{{ i18n.t('thread.step.running') }}…</span>
                      }
                      @if (item.state === 'skipped' && item.output) {
                        <span class="text-xs text-faint">· {{ item.output }}</span>
                      }
                      @if (item.usage; as u) {
                        @let use = i18n.usage(u);
                        <span class="ml-auto cursor-help text-xs text-faint" [title]="use.detail">{{
                          use.short
                        }}</span>
                      }
                      <span
                        class="text-xs text-faint"
                        [class.ml-auto]="!item.usage"
                        [title]="i18n.dateTime(item.at)"
                        >{{ i18n.time(item.at) }}</span
                      >
                    </div>
                    @if (item.state === 'running' && item.activity.length > 0) {
                      <ul class="mt-1.5 ml-7 flex flex-col gap-1">
                        @for (a of item.activity.slice(-3); track a.key) {
                          <li>
                            <ng-container *ngTemplateOutlet="act; context: { $implicit: a }" />
                          </li>
                        }
                      </ul>
                    }
                    @if (item.activity.length > (item.state === 'running' ? 3 : 0)) {
                      <details class="mt-1 ml-7">
                        <summary
                          class="cursor-pointer text-xs text-muted select-none hover:text-fg"
                        >
                          {{ i18n.t('thread.activity') }} ({{ item.activity.length }})
                        </summary>
                        <ul class="mt-1.5 flex max-h-80 flex-col gap-1 overflow-auto">
                          @for (a of item.activity; track a.key) {
                            <li>
                              <ng-container *ngTemplateOutlet="act; context: { $implicit: a }" />
                            </li>
                          }
                        </ul>
                      </details>
                    }
                    @if (direct() && item.state !== 'running' && item.output) {
                      <!-- Task diretto: l'uscita è la risposta di claude, da leggere subito. -->
                      <div class="relative mt-2 ml-7">
                        <jk-md
                          class="rounded-2xl rounded-bl-md border border-line bg-surface py-3 pr-12 pl-4 text-fg"
                          [text]="item.output"
                        />
                        <jk-copy class="absolute top-2 right-2" [text]="item.output" />
                      </div>
                    } @else if (item.output && item.state !== 'skipped') {
                      <details class="mt-1 ml-7">
                        <summary
                          class="cursor-pointer text-xs text-muted select-none hover:text-fg"
                        >
                          {{ i18n.t('thread.output') }}
                        </summary>
                        <div class="relative mt-1.5">
                          <pre
                            class="max-h-80 overflow-auto rounded-lg bg-subtle p-3 pr-11 font-mono text-xs leading-relaxed whitespace-pre-wrap"
                            >{{ item.output }}</pre>
                          <jk-copy class="absolute top-1.5 right-3" [text]="item.output" />
                        </div>
                      </details>
                    }
                  </div>
                }
                @case ('policy') {
                  <div class="ml-7 flex items-center gap-2 text-xs text-muted">
                    <jk-icon name="shield" [size]="14" />
                    <span>{{ i18n.t('thread.policy') }}</span>
                    <code class="truncate rounded bg-subtle px-1.5 py-0.5 font-mono">{{
                      item.command
                    }}</code>
                    <span
                      [class]="
                        item.approved
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-red-600 dark:text-red-400'
                      "
                    >
                      {{
                        i18n.t(item.approved ? 'thread.policy.approved' : 'thread.policy.denied')
                      }}
                    </span>
                  </div>
                }
                @case ('prompt') {
                  <jk-prompt-card
                    [record]="item.record"
                    [stepTitle]="item.stepTitle"
                    [busy]="sending() === item.record.id"
                    [error]="failed() === item.record.id"
                    (answer)="answer(item.record.id, $event)"
                  />
                }
                @case ('session') {
                  <div class="mt-4 flex items-center gap-3 text-xs text-muted">
                    <span class="h-px flex-1 bg-line"></span>
                    <jk-icon name="refresh" [size]="14" class="text-faint" />
                    <span>{{ i18n.t('thread.session.new') }}</span>
                    <span class="h-px flex-1 bg-line"></span>
                  </div>
                }
                @case ('finished') {
                  <div class="mt-4 flex items-center gap-3 text-xs text-muted">
                    <span class="h-px flex-1 bg-line"></span>
                    <span>{{ i18n.t(finishedLabel(item.status)) }}</span>
                    <span class="h-px flex-1 bg-line"></span>
                  </div>
                  @if (item.error && item.status !== 'cancelled') {
                    <p class="mt-2 text-center text-xs text-red-600 dark:text-red-400">
                      {{ item.error }}
                    </p>
                  }
                }
              }
            </li>
          }
          @if (r.queued; as q) {
            <!-- Messaggio in coda: parte da solo quando claude finisce il turno. -->
            <li class="flex flex-col items-end gap-1">
              <div
                class="max-w-[85%] rounded-2xl rounded-br-md border border-dashed border-accent px-4 py-2.5"
              >
                <p class="text-sm leading-relaxed whitespace-pre-wrap">{{ q.text }}</p>
              </div>
              @if (q.attachments; as files) {
                <jk-attachment-chips
                  class="justify-end"
                  [items]="files"
                  [url]="attachmentUrl"
                  (opened)="preview.set($event)"
                />
              }
              <div class="flex items-center gap-2 text-xs text-muted">
                <jk-icon name="hourglass" [size]="14" class="text-faint" />
                <span>{{
                  r.limited
                    ? i18n.t('thread.queued.limited', { at: i18n.when(r.limited) })
                    : i18n.t('thread.queued')
                }}</span>
                <button
                  type="button"
                  class="jk-btn-ghost px-2 py-1 text-xs"
                  [disabled]="unqueuing()"
                  (click)="unqueue(r.id)"
                >
                  <jk-icon name="close" [size]="14" />
                  {{ i18n.t('thread.queued.remove') }}
                </button>
              </div>
            </li>
          }
          @if (followUp(); as p) {
            <li class="mt-2 flex items-center gap-3 text-xs text-muted">
              <span class="h-px flex-1 bg-line"></span>
              @if (r.external; as ext) {
                <span
                  class="text-amber-600 dark:text-amber-400"
                  [title]="i18n.t('thread.external.hint')"
                >
                  <jk-icon name="pause" [size]="14" class="align-[-2px]" />
                  {{ i18n.t('thread.external', { target: ext.label }) }}
                </span>
                <button
                  type="button"
                  class="jk-btn-ghost px-2 py-1 text-xs"
                  [title]="i18n.t('thread.external.hint')"
                  [disabled]="resuming()"
                  (click)="resumeSession(r.id)"
                >
                  <jk-icon name="play_arrow" [size]="14" />
                  {{ i18n.t('thread.external.resume') }}
                </button>
              } @else if (r.limited) {
                <span class="text-amber-600 dark:text-amber-400">
                  <jk-icon name="hourglass" [size]="14" class="align-[-2px]" />
                  {{ i18n.t('thread.limited', { at: i18n.when(r.limited) }) }}
                </span>
              } @else {
                <span>{{
                  i18n.t(r.blank && !r.request ? 'thread.followUp.blank' : 'thread.followUp')
                }}</span>
              }
              @if (closeError()) {
                <span class="text-red-600 dark:text-red-400">{{
                  i18n.t('thread.followUp.error')
                }}</span>
              }
              <jk-menu
                [label]="i18n.t('thread.followUp.close')"
                button="jk-btn-ghost px-2 py-1 text-xs"
                [disabled]="closing()"
              >
                <ng-container ngProjectAs="[trigger]">
                  <jk-icon name="check" [size]="14" />
                  {{ i18n.t('thread.followUp.close') }}
                  <jk-icon name="expand_more" [size]="14" class="text-faint" />
                </ng-container>
                <button
                  type="button"
                  role="menuitem"
                  [class]="ITEM"
                  (click)="closeTask(r.id, p.id)"
                >
                  <jk-icon name="check" [size]="16" class="text-faint" />
                  {{ i18n.t('thread.followUp.close') }}
                </button>
                <button type="button" role="menuitem" [class]="ITEM" (click)="renewTask(r.id)">
                  <jk-icon name="refresh" [size]="16" class="text-faint" />
                  {{ i18n.t('thread.followUp.renew') }}
                </button>
              </jk-menu>
              <span class="h-px flex-1 bg-line"></span>
            </li>
          }
          @if (final() && runNotes().length) {
            <li
              class="mt-2 flex flex-col gap-2 rounded-xl border border-amber-500/40 bg-amber-500/5 px-4 py-3"
            >
              <p class="text-sm">{{ i18n.t('thread.notes.ask') }}</p>
              <ul class="flex flex-col gap-1">
                @for (n of runNotes(); track n.id) {
                  <li class="flex min-w-0 items-center gap-2 text-sm text-muted">
                    <jk-icon
                      [name]="n.kind === 'idea' ? 'lightbulb' : 'bug_report'"
                      [size]="16"
                      [class]="n.kind === 'idea' ? 'text-amber-500' : 'text-red-500'"
                    />
                    <span class="min-w-0 truncate" [title]="n.body">{{ firstLine(n.body) }}</span>
                  </li>
                }
              </ul>
              <div class="flex flex-wrap justify-end gap-2">
                <button
                  type="button"
                  class="jk-btn-ghost py-1 text-xs"
                  (click)="settle(r.id, false)"
                >
                  <jk-icon name="undo" [size]="14" />
                  {{ i18n.t('thread.notes.no') }}
                </button>
                <button
                  type="button"
                  class="jk-btn-primary py-1 text-xs"
                  (click)="settle(r.id, true)"
                >
                  <jk-icon name="check" [size]="14" />
                  {{ i18n.t('thread.notes.yes') }}
                </button>
              </div>
            </li>
          }
        </ol>
      </div>
    }

    <ng-template #act let-a>
      @if (a.kind === 'tool') {
        <div class="flex min-w-0 items-center gap-2 text-xs text-muted">
          <jk-icon name="code" [size]="14" class="shrink-0 text-faint" />
          <span class="shrink-0 font-mono text-fg">{{ a.tool }}</span>
          <span class="truncate font-mono">{{ a.text }}</span>
        </div>
      } @else {
        <p class="line-clamp-3 text-xs leading-relaxed whitespace-pre-wrap text-muted">
          {{ a.text }}
        </p>
      }
    </ng-template>
    @if (preview(); as a) {
      <jk-attachment-preview [item]="a" [src]="attachmentUrl(a)" (closed)="preview.set(null)" />
    }
  `,
})
export class Thread {
  protected readonly i18n = inject(I18n);
  private readonly dialog = inject(Dialog);
  private readonly http = inject(HttpClient);
  readonly id = input.required<string>();

  protected readonly run = signal<RunDetail | null>(null);
  /** Allegato ingrandito; i file stanno nella cartella del task. */
  protected readonly preview = signal<Attachment | null>(null);
  protected readonly attachmentUrl = (a: Attachment) =>
    `/api/runs/${this.run()?.id ?? ''}/attachments/${a.id}`;
  protected readonly missing = signal(false);
  /** Task diretto, senza workflow di sviluppo: l'uscita si mostra come risposta. */
  protected readonly direct = computed(() => this.run()?.workflow === DIRECT_WORKFLOW);
  protected readonly runTone = runTone;
  /** Task diretto in attesa del messaggio seguente (lo scrive l'utente nel composer). */
  protected readonly followUp = computed(() => {
    const r = this.run();
    if (!r || FINAL_STATUSES.includes(r.status)) return null;
    return (
      r.prompts.find((p) => p.status === 'pending' && p.prompt.stepId === DIRECT_FOLLOW_UP) ?? null
    );
  });
  private readonly runs = inject(Runs);
  /** Task da cui questo continua, se esiste ancora. */
  protected readonly origin = computed(() => {
    const from = this.run()?.from;
    return from ? (this.runs.list().find((r) => r.id === from) ?? null) : null;
  });
  private readonly router = inject(Router);
  private readonly projects = inject(Projects);
  protected readonly project = computed(() => this.projects.of(this.run() ?? undefined));
  protected readonly ITEM = MENU_ITEM;
  /** Chiusura del task in corso, o non riuscita. */
  protected readonly closing = signal(false);
  protected readonly closeError = signal(false);
  private readonly notes = inject(Notes);
  /** Note in lavorazione nel task: a task concluso si chiede se sono state lavorate. */
  protected readonly runNotes = computed(() => {
    const r = this.run();
    return r ? this.notes.ofRun(r.id) : [];
  });
  protected firstLine = (body: string) => body.trim().split('\n')[0];
  /** Chiuso dall'utente: risposto sulle note, si torna ai task del progetto. */
  private backAfterSettle = false;
  /** Task di cui si aspetta il dettaglio, e se nel frattempo ne è cambiato qualcosa. */
  private loading: string | null = null;
  private stale = false;
  protected readonly sending = signal<string | null>(null);
  protected readonly failed = signal<string | null>(null);
  protected readonly timeline = computed(() => {
    const r = this.run();
    return r ? buildTimeline(r) : [];
  });
  /** Dove ha speso la run, passo per passo. */
  protected readonly breakdown = computed(() => buildBreakdown(this.timeline()));
  protected readonly final = computed(() => {
    const r = this.run();
    return !r || FINAL_STATUSES.includes(r.status);
  });
  private readonly scroller = viewChild<ElementRef<HTMLElement>>('scroller');
  /** Processi lasciati attivi dal task (strumento start_process di claude). */
  protected readonly processes = signal<TaskProcess[]>([]);
  protected readonly alive = computed(() => this.processes().filter((p) => p.alive));
  protected readonly stopping = signal(false);
  /**
   * Task diretto la cui sessione si può aprire fuori da Jeko: in attesa del messaggio seguente
   * (e non già aperta altrove) o chiuso.
   */
  protected readonly sessionRun = computed(() => {
    const r = this.run();
    if (!r || !this.direct()) return null;
    return (this.followUp() && !r.external) || this.final() ? r.id : null;
  });
  protected readonly resuming = signal(false);
  protected readonly unqueuing = signal(false);

  constructor() {
    if (!this.notes.loaded()) this.notes.load();
    effect(() => this.load(this.id()));
    // A task aperto si guarda quali processi ha lasciato attivi, a ogni cambio di stato (es. a
    // fine turno); a task chiuso li ha già chiusi Jeko.
    const openRun = computed(() => {
      const r = this.run();
      return r && !FINAL_STATUSES.includes(r.status) ? `${r.id}|${r.status}` : null;
    });
    effect(() => {
      const key = openRun();
      if (key) this.loadProcesses(key.split('|')[0]!);
      else this.processes.set([]);
    });
    effect(() => {
      const p = this.followUp();
      const r = this.run();
      // Fermo per il limite d'uso: come al lavoro, il messaggio va in coda.
      this.runs.followUp.set(
        p && r && !r.limited
          ? { runId: r.id, promptId: p.id, cwd: r.cwd, paused: r.external?.label ?? null }
          : null,
      );
    });
    effect(() => {
      const r = this.run();
      const working =
        !!r &&
        this.direct() &&
        !FINAL_STATUSES.includes(r.status) &&
        !r.next &&
        (!this.followUp() || !!r.limited);
      this.runs.working.set(
        working ? { runId: r.id, cwd: r.cwd, limited: r.limited ?? null } : null,
      );
    });
    effect(() => {
      const r = this.run();
      if (!r || !FINAL_STATUSES.includes(r.status)) return this.runs.closed.set(null);
      // Si continua da un task diretto se claude ha avuto almeno un turno (c'è la sessione).
      const session = r.events.some((e) => e.event.type === 'state' && !!e.event.state.sessionId);
      this.runs.closed.set({ id: r.id, cwd: r.cwd, fork: this.direct() && session });
    });

    const rt = inject(Realtime);
    const offMsg = rt.on((msg) => {
      // Il dettaglio in viaggio potrebbe essere di prima di questo messaggio: si rilegge.
      if ('runId' in msg && msg.runId === this.loading) this.stale = true;
      const r = this.run();
      if (!r || !('runId' in msg) || msg.runId !== r.id) return;
      switch (msg.type) {
        case 'run.status':
          return this.run.set({ ...r, status: msg.status, error: msg.error });
        case 'run.external': {
          const { external: _, ...rest } = r;
          return this.run.set(msg.external ? { ...rest, external: msg.external } : rest);
        }
        case 'run.queued': {
          const { queued: _, ...rest } = r;
          return this.run.set(msg.queued ? { ...rest, queued: msg.queued } : rest);
        }
        case 'run.limited': {
          const { limited: _, ...rest } = r;
          return this.run.set(msg.limited ? { ...rest, limited: msg.limited } : rest);
        }
        case 'run.event':
          if (r.events.some((e) => e.seq === msg.record.seq)) return;
          return this.run.set({
            ...r,
            events: [...r.events, msg.record],
            // Lo stato salvato porta il consumo della run finora.
            ...(msg.record.event.type === 'state' && {
              usage: msg.record.event.state.usage ?? null,
            }),
          });
        case 'run.prompt': {
          const others = r.prompts.filter((p) => p.id !== msg.prompt.id);
          return this.run.set(named({ ...r, prompts: [...others, msg.prompt] }, msg.prompt));
        }
      }
    });
    const offReconnect = rt.onReconnect(() => this.load(this.id()));
    inject(DestroyRef).onDestroy(() => {
      offMsg();
      offReconnect();
      this.runs.followUp.set(null);
      this.runs.closed.set(null);
      this.runs.working.set(null);
    });

    // Resta in fondo al filo quando arriva qualcosa di nuovo; aprendo un task ci va subito.
    let shown: string | null = null;
    afterRenderEffect(() => {
      void [this.timeline(), this.run()?.queued];
      const el = this.scroller()?.nativeElement;
      if (!el) return;
      const id = this.run()?.id ?? null;
      el.scrollTo({ top: el.scrollHeight, behavior: id === shown ? 'smooth' : 'instant' });
      shown = id;
    });
  }

  private load(id: string): void {
    this.loading = id;
    this.stale = false;
    this.missing.set(false);
    this.http.get<RunDetail>(`/api/runs/${id}`).subscribe({
      next: (r) => {
        if (this.loading !== id) return;
        this.loading = null;
        this.run.set(r);
        if (this.stale) this.load(id);
      },
      error: () => {
        if (this.loading !== id) return;
        this.loading = null;
        this.run.set(null);
        this.missing.set(true);
      },
    });
  }

  /**
   * Chiude il task e torna ai task del progetto; se lavorava delle note, prima si resta qui a
   * chiedere se sono state lavorate.
   */
  protected closeTask(runId: string, promptId: string): void {
    this.leave(this.runs.continue(runId, promptId, null), () => {
      if (!this.notes.ofRun(runId).length) return ['/'];
      this.backAfterSettle = true;
      return null;
    });
  }

  /**
   * Nuova sessione nello stesso task: le note restano sue, si resta qui col cursore nella chat,
   * pronti a incollare il riassunto copiato dalla sessione precedente.
   */
  protected renewTask(runId: string): void {
    this.leave(this.runs.renew(runId), () => {
      this.runs.focusComposer.update((n) => n + 1);
      return null;
    });
  }

  /**
   * Riprende in Jeko la sessione aperta fuori, se l'altro programma l'ha lasciata. Se nel
   * frattempo è stata eliminata il server chiude il task: lo si dice e si invita a crearne uno.
   */
  protected resumeSession(runId: string): void {
    if (this.resuming()) return;
    this.resuming.set(true);
    this.runs.resumeSession(runId).subscribe({
      next: ({ closed }) => {
        this.resuming.set(false);
        if (closed) void this.dialog.alert(this.i18n.t('open.session.closed'));
      },
      error: (e: unknown) => {
        this.resuming.set(false);
        const error = e instanceof HttpErrorResponse ? (e.error?.message ?? e.message) : String(e);
        void this.dialog.alert(this.i18n.t('thread.external.failed', { error }));
      },
    });
  }

  /** Toglie il messaggio in coda; se la chat è vuota, il testo torna lì da correggere. */
  protected unqueue(runId: string): void {
    const text = this.run()?.queued?.text;
    const p = this.project();
    if (this.unqueuing()) return;
    this.unqueuing.set(true);
    this.runs.unqueue(runId).subscribe({
      next: () => {
        this.unqueuing.set(false);
        if (text && p && !this.projects.drafts()[p.id]?.trim()) this.projects.setDraft(p.id, text);
      },
      error: () => this.unqueuing.set(false),
    });
  }

  /** Le note del task chiuso sono lavorate (escono dall'elenco) o tornano da fare. */
  protected settle(runId: string, done: boolean): void {
    this.notes.settleRun(runId, done);
    if (this.backAfterSettle) void this.router.navigate(['/']);
  }

  private leave<T>(request: Observable<T>, to: (result: T) => string[] | null): void {
    if (this.closing()) return;
    this.closing.set(true);
    this.closeError.set(false);
    request.subscribe({
      next: (result) => {
        this.closing.set(false);
        const path = to(result);
        if (path) void this.router.navigate(path);
      },
      error: () => {
        this.closing.set(false);
        this.closeError.set(true);
      },
    });
  }

  protected answer(promptId: string, answer: Answer): void {
    const r = this.run();
    if (!r) return;
    this.sending.set(promptId);
    this.failed.set(null);
    this.http.post(`/api/runs/${r.id}/prompts/${promptId}`, answer).subscribe({
      next: () => this.sending.set(null),
      error: () => {
        this.sending.set(null);
        this.failed.set(promptId);
      },
    });
  }

  /** Elimina il task concluso con la sua storia e torna ai task del progetto. */
  protected async remove(): Promise<void> {
    const r = this.run();
    if (!r) return;
    const ask = this.i18n.t('tasks.delete.confirm', {
      request: (r.request || this.i18n.t('tasks.blank')).slice(0, 80),
    });
    if (!(await this.dialog.confirm(ask))) return;
    this.runs
      .remove([r.id])
      .then(() => this.router.navigate(['/']))
      .catch(() => undefined);
  }

  private loadProcesses(id: string): void {
    this.http.get<TaskProcess[]>(`/api/runs/${id}/processes`).subscribe({
      next: (list) => {
        if (this.run()?.id === id) this.processes.set(list);
      },
      error: () => undefined,
    });
  }

  /** Chiude, dopo conferma, i processi del task ancora attivi (elenco riletto al momento). */
  protected async stopProcesses(): Promise<void> {
    const r = this.run();
    if (!r || this.stopping()) return;
    const fail = (e: unknown) => {
      const error = e instanceof HttpErrorResponse ? (e.error?.message ?? e.message) : String(e);
      void this.dialog.alert(this.i18n.t('thread.processes.failed', { error }));
    };
    this.stopping.set(true);
    try {
      const list = await firstValueFrom(
        this.http.get<TaskProcess[]>(`/api/runs/${r.id}/processes`),
      );
      this.processes.set(list);
      const alive = list.filter((p) => p.alive);
      if (alive.length === 0) return void this.dialog.alert(this.i18n.t('thread.processes.none'));
      const lines = alive.map((p) => `• PID ${p.pid}: ${p.command}`).join('\n');
      if (!(await this.dialog.confirm(this.i18n.t('thread.processes.confirm', { list: lines }))))
        return;
      this.processes.set(
        await firstValueFrom(this.http.post<TaskProcess[]>(`/api/runs/${r.id}/processes/stop`, {})),
      );
    } catch (e) {
      fail(e);
    } finally {
      this.stopping.set(false);
    }
  }

  protected cancel(): void {
    const r = this.run();
    if (r) this.http.post(`/api/runs/${r.id}/cancel`, {}).subscribe();
  }

  protected finishedLabel(status: string): I18nKey {
    return `thread.finished.${status}` as I18nKey;
  }
}
