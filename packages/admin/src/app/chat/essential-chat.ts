import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import {
  DIRECT_FOLLOW_UP,
  FINAL_STATUSES,
  type AgentChoice,
  type Answer,
  type RunDetail,
} from '@jeko/shared';
import { I18n } from '../core/i18n';
import { Projects } from '../core/projects';
import { Realtime } from '../core/realtime';
import { named, Runs } from '../core/runs';
import { storage } from '../core/storage';
import { AgentChoiceSelect } from '../ui/agent-choice';
import { Icon } from '../ui/icon';
import { Md } from '../ui/md';
import { chatChain, essentialItems, pendingPrompt } from './essential-items';
import { PromptCard } from './prompt-card';
import { nextPhrase, workingPhrases } from './working-phrase';

/** Ogni quanto cambia la frase di attesa. */
const PHRASE_MS = 6000;

const ROOT_KEY = 'chat';
const AGENT_KEY = 'chat.agent';

/** Modello e ragionamento salvati per la chat; `{}` se assenti o illeggibili. */
function savedAgent(): AgentChoice {
  try {
    const v: unknown = JSON.parse(storage.get(AGENT_KEY) ?? '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as AgentChoice) : {};
  } catch {
    return {};
  }
}

/**
 * Chat essenziale: si parte chiedendo il progetto, claude lo capisce e passa il lavoro a un
 * task nella sua cartella. Si vedono solo i messaggi, le risposte e le domande.
 */
@Component({
  selector: 'jk-essential-chat',
  imports: [FormsModule, RouterLink, AgentChoiceSelect, Icon, Md, PromptCard],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'relative flex h-full flex-col' },
  template: `
    @if (chain().length) {
      <button
        type="button"
        class="absolute top-4 right-5 z-10 flex size-12 items-center justify-center rounded-full bg-accent text-accent-fg shadow-lg transition hover:scale-105 hover:shadow-xl disabled:opacity-60"
        [disabled]="resetting()"
        [title]="i18n.t('chat.newIdea')"
        [attr.aria-label]="i18n.t('chat.newIdea')"
        (click)="newIdea()"
      >
        <jk-icon name="auto_mode" [size]="26" />
      </button>
    }
    <div #scroller class="min-h-0 flex-1 overflow-y-auto">
      <ol class="mx-auto flex max-w-3xl flex-col gap-5 px-6 pt-16 pb-8 text-base leading-relaxed">
        <li>
          <p class="text-fg">{{ startText() }}</p>
        </li>
        @for (item of items(); track item.key) {
          <li>
            @switch (item.kind) {
              @case ('user') {
                <div class="flex justify-end">
                  <p
                    class="max-w-[85%] rounded-2xl rounded-br-md bg-subtle px-4 py-2.5 whitespace-pre-wrap"
                  >
                    {{ item.text }}
                  </p>
                </div>
              }
              @case ('agent') {
                <jk-md class="text-base" [text]="item.text" />
              }
              @case ('switch') {
                <div class="flex items-center gap-3 text-sm text-muted">
                  <span class="h-px flex-1 bg-line"></span>
                  <jk-icon name="arrow_forward" [size]="16" class="text-faint" />
                  <a class="hover:text-fg hover:underline" [routerLink]="['/runs', item.runId]">{{
                    item.project
                  }}</a>
                  <span class="h-px flex-1 bg-line"></span>
                </div>
              }
              @case ('prompt') {
                @if (item.record.status === 'pending') {
                  <jk-prompt-card
                    [record]="item.record"
                    [busy]="sending()"
                    [error]="failed()"
                    (answer)="answer(item.runId, item.record.id, $event)"
                  />
                }
              }
              @case ('error') {
                <p class="text-sm text-red-600 dark:text-red-400">{{ item.text }}</p>
              }
            }
          </li>
        }
        @if (queued(); as q) {
          <!-- Messaggio in coda: parte da solo quando claude finisce il turno. -->
          <li class="flex flex-col items-end gap-1">
            <p
              class="max-w-[85%] rounded-2xl rounded-br-md border border-dashed border-accent px-4 py-2.5 whitespace-pre-wrap"
            >
              {{ q.text }}
            </p>
            <div class="flex items-center gap-2 text-xs text-muted">
              <jk-icon name="hourglass" [size]="14" class="text-faint" />
              <span>{{ i18n.t('thread.queued') }}</span>
              <button
                type="button"
                class="flex items-center gap-1 rounded-full px-2 py-1 hover:text-fg disabled:opacity-60"
                [disabled]="unqueuing()"
                (click)="unqueue()"
              >
                <jk-icon name="close" [size]="14" />
                {{ i18n.t('thread.queued.remove') }}
              </button>
            </div>
          </li>
        }
        @if (working(); as w) {
          <li class="flex items-center gap-2 text-sm text-muted" aria-live="polite">
            <span class="size-2 animate-pulse rounded-full bg-amber-500"></span>
            {{ w === 'queued' ? i18n.t('chat.queued') : workingText() }}
          </li>
        }
      </ol>
    </div>
    <div class="mx-auto w-full max-w-3xl px-6 pb-6">
      @if (error(); as e) {
        <p class="mb-2 text-sm text-red-600 dark:text-red-400">{{ e }}</p>
      }
      <div class="mb-2 flex min-h-10 items-center gap-3 px-1 text-sm text-muted">
        @if (project(); as p) {
          <p class="flex min-w-0 items-center gap-1.5" [title]="p.path">
            <jk-icon name="folder" [size]="16" class="text-faint" />
            {{ i18n.t('chat.project') }}
            <a
              class="truncate font-medium text-fg hover:underline"
              [routerLink]="['/runs', p.runId]"
              >{{ p.name }}</a
            >
          </p>
        }
        <!-- Modello e ragionamento: si scelgono per la chat nuova; dopo, sono quelli del task. -->
        <jk-agent-choice
          class="ml-auto"
          [up]="true"
          [defaultModel]="defaultModel()"
          [value]="chatAgent() ?? agent()"
          (valueChange)="agent.set($event)"
          [disabled]="!!chatAgent()"
          [attr.title]="chatAgent() ? i18n.t('composer.fromTask') : null"
        />
        @if (working() === 'running') {
          <button
            type="button"
            class="flex size-10 items-center justify-center rounded-full bg-subtle text-fg transition hover:bg-line disabled:opacity-60"
            [disabled]="stopping()"
            [attr.aria-label]="i18n.t('chat.stop')"
            [title]="i18n.t('chat.stop')"
            (click)="stop()"
          >
            <jk-icon name="stop" [size]="28" />
          </button>
        }
      </div>
      <textarea
        #box
        rows="1"
        class="block max-h-[40vh] w-full resize-none overflow-y-auto rounded-2xl border border-line bg-surface px-4 py-3 text-base leading-relaxed text-fg shadow-sm outline-none focus:border-faint disabled:opacity-60"
        [attr.aria-label]="i18n.t('chat.input')"
        [placeholder]="placeholder()"
        [ngModel]="draft()"
        (ngModelChange)="draft.set($event)"
        (input)="fit()"
        (keydown.enter)="onEnter($event)"
      ></textarea>
    </div>
  `,
})
export class EssentialChat {
  protected readonly i18n = inject(I18n);
  private readonly http = inject(HttpClient);
  private readonly runs = inject(Runs);
  private readonly projects = inject(Projects);

  /** Primo task della chat in corso; null = pagina vuota. */
  private readonly root = signal<string | null>(storage.get(ROOT_KEY) || null);
  /** Dettagli dei task della chat, per id. */
  private readonly details = signal<Record<string, RunDetail>>({});
  protected readonly draft = signal('');
  protected readonly sending = signal(false);
  protected readonly failed = signal(false);
  protected readonly resetting = signal(false);
  /** Interruzione chiesta, finché il turno non si ferma. */
  protected readonly stopping = signal(false);
  protected readonly error = signal<string | null>(null);
  private readonly box = viewChild<ElementRef<HTMLTextAreaElement>>('box');
  private readonly scroller = viewChild<ElementRef<HTMLElement>>('scroller');

  protected readonly chain = computed(() => chatChain(this.root(), this.runs.list()));
  /** Ultimo task della chat: quello che riceve i messaggi. */
  private readonly head = computed(() => {
    const run = this.chain().at(-1);
    return run ? (this.details()[run.id] ?? null) : null;
  });
  protected readonly items = computed(() => {
    const d = this.details();
    return this.chain().flatMap((r) => {
      const run = d[r.id];
      if (!run) return [];
      const project = this.projects.of(r)?.name ?? r.cwd ?? '';
      return essentialItems(run, project);
    });
  });
  private readonly pending = computed(() => pendingPrompt(this.head() ?? undefined));
  /** Claude sta lavorando o il task aspetta che si liberi il progetto. */
  protected readonly working = computed(() => {
    const h = this.head();
    if (!h || this.pending()) return null;
    if (h.status === 'queued') return 'queued';
    return h.status === 'running' ? 'running' : null;
  });
  /** Progetto su cui si lavora: quello dell'ultimo task, se nato da un passaggio. */
  protected readonly project = computed(() => {
    const run = this.chain().at(-1);
    if (!run?.parent) return null;
    const path = run.cwd ?? '';
    return { name: this.projects.of(run)?.name ?? path, path, runId: run.id };
  });
  /** Prima riga: la domanda sul progetto o, dopo una nuova sessione, da dove ripartire. */
  protected readonly startText = computed(() => {
    const first = this.chain()[0];
    if (!first?.blank || !first.parent) return this.i18n.t('chat.start');
    const name = this.projects.of(first)?.name ?? first.cwd ?? '';
    return this.i18n.t('chat.fresh', { name });
  });
  /** Frase di attesa mostrata mentre claude lavora: una a caso, cambiata ogni tanto. */
  private readonly phrase = signal(-1);
  protected readonly workingText = computed(() => {
    const list = workingPhrases(this.i18n.t('chat.working'));
    return list[Math.max(0, this.phrase()) % list.length];
  });
  /** Messaggio in coda nell'ultimo task: parte quando claude finisce il turno. */
  protected readonly queued = computed(() => this.chain().at(-1)?.queued ?? null);
  protected readonly unqueuing = signal(false);
  /** Modello e ragionamento per la prossima chat nuova (ricordati in locale). */
  protected readonly agent = signal<AgentChoice>(savedAgent());
  /** Chat aperta: modello e ragionamento sono quelli del task, da vedere soltanto. */
  protected readonly chatAgent = computed(() => {
    if (this.target() === 'start') return null;
    return this.chain().at(-1)?.agent ?? (this.chain().length ? {} : null);
  });
  protected readonly defaultModel = computed(() =>
    this.projects.defaultModel(this.chain().at(-1)?.cwd),
  );
  /**
   * Dove va il messaggio: una chat nuova (pagina vuota o chat chiusa), la risposta al testo che
   * claude aspetta, altrimenti la coda del task al lavoro; null finché il task non è caricato.
   */
  private readonly target = computed(() => {
    const h = this.head();
    if (!h) return this.chain().length ? null : 'start';
    if (FINAL_STATUSES.includes(h.status)) return 'start';
    return this.pending()?.prompt.kind === 'ask' ? 'continue' : 'queue';
  });
  protected readonly placeholder = computed(() => {
    const h = this.head();
    if (h && FINAL_STATUSES.includes(h.status)) return this.i18n.t('chat.closed');
    if (this.target() === 'queue') return this.i18n.t('chat.queue.placeholder');
    return this.i18n.t('chat.placeholder');
  });

  constructor() {
    effect(() => storage.set(ROOT_KEY, this.root() ?? ''));
    effect(() => storage.set(AGENT_KEY, JSON.stringify(this.agent())));
    // Carica i task della chat che mancano (anche quello nuovo dopo un passaggio).
    effect(() => {
      const ids = this.chain().map((r) => r.id);
      const known = untracked(this.details);
      for (const id of ids) if (!known[id]) this.load(id);
    });

    const rt = inject(Realtime);
    const off = rt.on((msg) => {
      if (!('runId' in msg)) return;
      const r = this.details()[msg.runId];
      if (!r) return;
      switch (msg.type) {
        case 'run.status':
          return this.put({ ...r, status: msg.status, error: msg.error });
        case 'run.event':
          if (r.events.some((e) => e.seq === msg.record.seq)) return;
          return this.put({ ...r, events: [...r.events, msg.record] });
        case 'run.prompt': {
          const others = r.prompts.filter((p) => p.id !== msg.prompt.id);
          return this.put(named({ ...r, prompts: [...others, msg.prompt] }, msg.prompt));
        }
        default:
          return;
      }
    });
    const offReconnect = rt.onReconnect(() => {
      for (const r of this.chain()) this.load(r.id);
    });
    inject(DestroyRef).onDestroy(() => {
      off();
      offReconnect();
    });

    // Il pulsante di stop torna attivo al turno seguente.
    effect(() => {
      if (this.working() !== 'running') untracked(() => this.stopping.set(false));
    });

    // A ogni attesa una frase nuova, poi un'altra ogni qualche secondo finché dura.
    effect((onCleanup) => {
      if (this.working() !== 'running') return;
      const count = untracked(() => workingPhrases(this.i18n.t('chat.working')).length);
      const change = () => this.phrase.update((p) => nextPhrase(count, p));
      untracked(change);
      const timer = setInterval(change, PHRASE_MS);
      onCleanup(() => clearInterval(timer));
    });

    afterRenderEffect(() => {
      this.items();
      this.working();
      this.queued();
      const el = this.scroller()?.nativeElement;
      el?.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    });
  }

  private put(run: RunDetail): void {
    this.details.update((d) => ({ ...d, [run.id]: run }));
  }

  private load(id: string): void {
    this.http.get<RunDetail>(`/api/runs/${id}`).subscribe({
      next: (r) => this.put(r),
      error: () => undefined,
    });
  }

  /** Il riquadro cresce verso l'alto con il testo, fino al massimo del CSS. */
  protected fit(): void {
    const el = this.box()?.nativeElement;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  }

  protected onEnter(e: Event): void {
    const k = e as KeyboardEvent;
    if (k.shiftKey || k.isComposing) return;
    k.preventDefault();
    this.send();
  }

  private send(): void {
    const text = this.draft().trim();
    const target = this.target();
    if (!text || !target || this.sending()) return;
    const h = this.head();
    const p = this.pending();
    const done = () => {
      this.sending.set(false);
      queueMicrotask(() => this.box()?.nativeElement.focus());
    };
    const fail = (e: unknown) => {
      this.sending.set(false);
      // Il messaggio non è partito: torna nel riquadro per riprovare.
      if (!this.draft()) this.draft.set(text);
      setTimeout(() => this.fit());
      this.error.set(e instanceof HttpErrorResponse ? (e.error?.message ?? e.message) : String(e));
    };
    this.sending.set(true);
    this.error.set(null);
    // Il riquadro si svuota e torna a una riga subito, senza aspettare la risposta.
    this.draft.set('');
    const box = this.box()?.nativeElement;
    if (box) box.style.height = '';
    if (target === 'continue' && h && p) {
      this.runs.continue(h.id, p.id, text).subscribe({ next: done, error: fail });
      return;
    }
    // Claude è al lavoro: il messaggio aspetta in coda la fine del turno.
    if (target === 'queue' && h) {
      this.runs.enqueue(h.id, text).subscribe({ next: done, error: fail });
      return;
    }
    // Pagina vuota o chat chiusa: ne parte una nuova.
    const agent = this.agent();
    const body = { request: text, mode: 'checkpoint' as const, direct: true, chat: true };
    this.runs.start(Object.keys(agent).length ? { ...body, agent } : body).subscribe({
      next: (run) => {
        this.details.set({});
        this.root.set(run.id);
        done();
      },
      error: fail,
    });
  }

  /** Toglie il messaggio in coda; se il riquadro è vuoto, il testo torna lì da correggere. */
  protected unqueue(): void {
    const run = this.chain().at(-1);
    const text = run?.queued?.text;
    if (!run || this.unqueuing()) return;
    this.unqueuing.set(true);
    this.runs.unqueue(run.id).subscribe({
      next: () => {
        this.unqueuing.set(false);
        if (text && !this.draft().trim()) {
          this.draft.set(text);
          setTimeout(() => this.fit());
        }
      },
      error: () => this.unqueuing.set(false),
    });
  }

  /** Ferma il ragionamento in corso: il task resta aperto e aspetta il messaggio seguente. */
  protected stop(): void {
    const h = this.head();
    if (!h) return;
    this.stopping.set(true);
    this.runs.interrupt(h.id).subscribe({
      error: (e: unknown) => {
        this.stopping.set(false);
        this.error.set(
          e instanceof HttpErrorResponse ? (e.error?.message ?? e.message) : String(e),
        );
      },
    });
  }

  protected answer(runId: string, promptId: string, answer: Answer): void {
    this.sending.set(true);
    this.failed.set(false);
    this.http.post(`/api/runs/${runId}/prompts/${promptId}`, answer).subscribe({
      next: () => this.sending.set(false),
      error: () => {
        this.sending.set(false);
        this.failed.set(true);
      },
    });
  }

  /**
   * Nuova idea: chiude il task in corso e torna alla pagina vuota. Chiede conferma se il task
   * lavora o è già su un progetto.
   */
  protected newIdea(): void {
    const h = this.head();
    const project = this.projects.of(this.chain().at(-1))?.name;
    const clear = () => {
      this.resetting.set(false);
      this.root.set(null);
      this.details.set({});
      this.error.set(null);
    };
    if (!h || FINAL_STATUSES.includes(h.status)) return clear();
    const p = this.pending();
    const idle = p?.prompt.kind === 'ask' && p.prompt.stepId === DIRECT_FOLLOW_UP;
    if (project || !idle) {
      const ask = project
        ? this.i18n.t('chat.newIdea.confirmProject', { name: project })
        : this.i18n.t('chat.newIdea.confirm');
      if (!globalThis.confirm(ask)) return;
    }
    this.resetting.set(true);
    if (idle && p) {
      this.runs.continue(h.id, p.id, null).subscribe({ next: clear, error: clear });
      return;
    }
    this.http.post(`/api/runs/${h.id}/cancel`, {}).subscribe({ next: clear, error: clear });
  }
}
