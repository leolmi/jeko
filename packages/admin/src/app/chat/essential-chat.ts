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
  ATTACHMENT_MAX_BYTES,
  DIRECT_FOLLOW_UP,
  FINAL_STATUSES,
  type AgentChoice,
  type Answer,
  type Attachment,
  type RunDetail,
} from '@jeko/shared';
import { Attachments } from '../core/attachments';
import { Dialog } from '../core/dialog';
import { I18n } from '../core/i18n';
import { acceptsPhrase, Phrases } from '../core/phrases';
import { Projects } from '../core/projects';
import { Realtime } from '../core/realtime';
import { named, Runs } from '../core/runs';
import { storage } from '../core/storage';
import { AgentChoiceSelect } from '../ui/agent-choice';
import { Icon } from '../ui/icon';
import { Md } from '../ui/md';
import { AttachmentChips } from '../workspace/attachment-chips';
import { pastedPaths } from '../workspace/attachment-list';
import { AttachmentPreview } from '../workspace/attachment-preview';
import { ChatActions } from './chat-actions';
import {
  CHAT_AGENT_KEY,
  chatDraft,
  chatRoot,
  chatWide,
  savedAgent,
  setChatRoot,
  storeChatDraft,
} from './chat-storage';
import {
  chatChain,
  essentialItems,
  pendingPrompt,
  proposesNewSession,
  SESSION_FULL,
  sessionFill,
} from './essential-items';
import { PromptCard } from './prompt-card';
import { currentDoing, nextPhrase, workingPhrases } from './working-phrase';

/** Ogni quanto cambia la frase di attesa. */
const PHRASE_MS = 6000;

const AGENT_KEY = CHAT_AGENT_KEY;
/** Allegati non ancora inviati della chat essenziale (come quelli di un progetto). */
const DRAFT_KEY = 'chat';

/**
 * Chat essenziale: si parte chiedendo il progetto, claude lo capisce e passa il lavoro a un
 * task nella sua cartella. Si vedono solo i messaggi, le risposte e le domande.
 */
@Component({
  selector: 'jk-essential-chat',
  imports: [
    FormsModule,
    RouterLink,
    AgentChoiceSelect,
    AttachmentChips,
    AttachmentPreview,
    ChatActions,
    Icon,
    Md,
    PromptCard,
  ],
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
        <jk-icon name="tips_and_updates" [size]="26" />
      </button>
    }
    <div #scroller class="min-h-0 flex-1 overflow-y-auto">
      <ol
        class="mx-auto flex flex-col gap-5 px-6 pt-16 pb-8 text-base leading-relaxed"
        [class.max-w-3xl]="!wide()"
      >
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
                @if (item.attachments; as files) {
                  <jk-attachment-chips
                    class="mt-1.5 justify-end"
                    [items]="files"
                    [url]="runUrl(item.runId)"
                    (opened)="open($event, runUrl(item.runId))"
                  />
                }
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
            @if (q.attachments; as files) {
              <jk-attachment-chips
                class="justify-end"
                [items]="files"
                [url]="runUrl(q.runId)"
                (opened)="open($event, runUrl(q.runId))"
              />
            }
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
            {{
              w === 'queued'
                ? i18n.t('chat.queued')
                : w === 'limited'
                  ? i18n.t('thread.limited', { at: i18n.when(limitedAt()!) })
                  : workingText()
            }}
          </li>
        }
      </ol>
    </div>
    <div class="mx-auto w-full max-w-3xl px-6 pb-6">
      @if (error() || attachError(); as e) {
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
        <!-- Menu "+": collega file del PC, apre la cartella del progetto, ne copia il percorso. -->
        <jk-chat-actions
          class="ml-auto"
          [project]="actionsProject()"
          [connected]="rt.runner().connected"
          (pick)="pickFiles()"
        />
        <!-- Modello e ragionamento: si scelgono per la chat nuova; dopo, sono quelli del task. -->
        <jk-agent-choice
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
      <!-- Riquadro: allegati sopra il testo; i file si possono trascinare o incollare. -->
      <div
        class="relative rounded-2xl border border-line bg-surface shadow-sm focus-within:border-faint"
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
        @if (files().length || uploading()) {
          <jk-attachment-chips
            class="px-3 pt-2.5"
            [items]="files()"
            [url]="draftUrl"
            [removable]="true"
            (opened)="open($event, draftUrl)"
            (removed)="attachments.remove(DRAFT, $event)"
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
              class="pointer-events-none absolute inset-0 overflow-hidden px-4 py-3 text-base leading-relaxed break-words whitespace-pre-wrap"
              [class.pr-12]="!!refreshLabel()"
            >
              <span class="invisible">{{ draft() }}</span><span class="text-faint">{{ r }}</span>
            </div>
          }
          <textarea
            #box
            rows="1"
            class="block max-h-[40vh] w-full resize-none overflow-y-auto rounded-2xl bg-transparent px-4 py-3 text-base leading-relaxed text-fg outline-none disabled:opacity-60"
            [attr.aria-label]="i18n.t('chat.input')"
            [placeholder]="placeholder()"
            [ngModel]="draft()"
            (ngModelChange)="draft.set($event)"
            (input)="fit()"
            (keydown.enter)="onEnter($event)"
            (keydown)="onKeydown($event)"
            (paste)="onPaste($event)"
            [class.pr-12]="!!refreshLabel()"
          ></textarea>
        </div>
        <!-- Sessione quasi piena o nuova sessione proposta da claude: si apre col messaggio di continuazione. -->
        @if (refreshLabel(); as label) {
          <button
            type="button"
            class="absolute right-2 bottom-2 flex size-9 items-center justify-center text-accent transition hover:scale-110 disabled:opacity-40"
            [disabled]="target() !== 'continue' || sending()"
            [title]="label"
            [attr.aria-label]="label"
            (click)="refreshSession()"
          >
            <jk-icon name="refresh" [size]="30" />
          </button>
        }
      </div>
    </div>
    @if (preview(); as p) {
      <jk-attachment-preview [item]="p.item" [src]="p.url(p.item)" (closed)="preview.set(null)" />
    }
  `,
})
export class EssentialChat {
  protected readonly i18n = inject(I18n);
  private readonly dialog = inject(Dialog);
  private readonly http = inject(HttpClient);
  private readonly runs = inject(Runs);
  private readonly projects = inject(Projects);
  protected readonly attachments = inject(Attachments);
  private readonly phrases = inject(Phrases);
  protected readonly rt = inject(Realtime);
  protected readonly DRAFT = DRAFT_KEY;
  protected readonly draftUrl = (a: Attachment) => this.attachments.url(a);
  /** Indirizzo degli allegati già passati a un task della chat. */
  protected readonly runUrl = (runId: string) => (a: Attachment) =>
    `/api/runs/${runId}/attachments/${a.id}`;
  /** Allegati da inviare col prossimo messaggio, in caricamento, ingrandito, trascinamento. */
  protected readonly files = computed(() => this.attachments.of(DRAFT_KEY));
  protected readonly uploading = computed(() => (this.attachments.uploading()[DRAFT_KEY] ?? 0) > 0);
  protected readonly preview = signal<{
    item: Attachment;
    url: (a: Attachment) => string;
  } | null>(null);
  protected readonly dragging = signal(false);
  protected readonly attachError = signal('');

  /** Primo task della chat in corso; null = pagina vuota. */
  private readonly root = chatRoot;
  /** Messaggi a tutta larghezza (opzione del menu "+"). */
  protected readonly wide = chatWide;
  /** Dettagli dei task della chat, per id. */
  private readonly details = signal<Record<string, RunDetail>>({});
  /** Testo da inviare: resta cambiando pagina. */
  protected readonly draft = chatDraft;
  /** Testo per cui il suggerimento è stato scartato (Esc): torna cambiando il testo. */
  private readonly dismissed = signal<string | null>(null);
  /** Resto del messaggio frequente che comincia come il testo scritto. */
  protected readonly rest = computed(() => {
    const d = this.draft();
    return d === this.dismissed() ? null : this.phrases.suggest(d);
  });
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
    if (this.limitedAt()) return 'limited';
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
  /** Progetto per il menu "+": solo se è tra quelli di Jeko (la cartella si apre per id). */
  protected readonly actionsProject = computed(() => {
    const p = this.projects.of(this.chain().at(-1));
    return this.project() && p ? { id: p.id, path: p.path } : null;
  });
  /**
   * Quanto è piena la sessione del task al lavoro su un progetto (0–1), solo dalla soglia in su;
   * null altrimenti o se la chat non è su un progetto (solo lì si può rinnovare).
   */
  protected readonly fill = computed(() => {
    const h = this.head();
    if (!this.project() || !h || FINAL_STATUSES.includes(h.status)) return null;
    const f = sessionFill(h);
    // Il pulsante compare solo quando conviene rinnovare.
    return f !== null && f >= SESSION_FULL ? f : null;
  });
  /** Claude ha proposto una nuova sessione col messaggio da incollare (lavoro concluso). */
  protected readonly proposed = computed(
    () => !!this.project() && !this.fill() && proposesNewSession(this.items()),
  );
  /** Testo del pulsante di rinnovo, o null se non va mostrato. */
  protected readonly refreshLabel = computed(() => {
    const f = this.fill();
    if (f !== null) return this.i18n.t('chat.refresh', { pct: this.pct(f) });
    return this.proposed() ? this.i18n.t('chat.refresh.proposed') : null;
  });
  protected readonly pct = (f: number) => Math.round(f * 100);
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
    // Se claude sta usando uno strumento, la frase dice cosa fa; altrimenti una di attesa.
    const doing = currentDoing(this.head());
    if (doing) return this.i18n.t(doing.key, { what: doing.what, tool: doing.tool });
    const list = workingPhrases(this.i18n.t('chat.working'));
    return list[Math.max(0, this.phrase()) % list.length];
  });
  /** Messaggio in coda nell'ultimo task: parte quando claude finisce il turno. */
  /** Ultimo task fermo per il limite d'uso: fino a quando. */
  protected readonly limitedAt = computed(() => {
    const h = this.head();
    return h && !FINAL_STATUSES.includes(h.status) ? (h.limited ?? null) : null;
  });
  protected readonly queued = computed(() => {
    const run = this.chain().at(-1);
    return run?.queued ? { ...run.queued, runId: run.id } : null;
  });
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
    // Fermo per il limite d'uso: il messaggio aspetta in coda l'azzeramento.
    return this.pending()?.prompt.kind === 'ask' && !h.limited ? 'continue' : 'queue';
  });
  protected readonly placeholder = computed(() => {
    const h = this.head();
    if (h && FINAL_STATUSES.includes(h.status)) return this.i18n.t('chat.closed');
    if (this.limitedAt()) return this.i18n.t('composer.limited.placeholder');
    if (this.target() === 'queue') return this.i18n.t('chat.queue.placeholder');
    return this.i18n.t('chat.placeholder');
  });

  constructor() {
    effect(() => storage.set(AGENT_KEY, JSON.stringify(this.agent())));
    effect(() => storeChatDraft(this.draft()));
    // Testo ripreso tornando sulla pagina: il riquadro prende la sua altezza.
    if (this.draft()) setTimeout(() => this.fit());
    // Carica i task della chat che mancano (anche quello nuovo dopo un passaggio).
    effect(() => {
      const ids = this.chain().map((r) => r.id);
      const known = untracked(this.details);
      for (const id of ids) if (!known[id]) this.load(id);
    });

    const rt = this.rt;
    const off = rt.on((msg) => {
      if (!('runId' in msg)) return;
      const r = this.details()[msg.runId];
      if (!r) return;
      switch (msg.type) {
        case 'run.status':
          return this.put({ ...r, status: msg.status, error: msg.error });
        case 'run.limited': {
          const { limited: _, ...rest } = r;
          return this.put(msg.limited ? { ...rest, limited: msg.limited } : rest);
        }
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
    this.draft.set(this.draft() + rest);
    setTimeout(() => this.fit());
  }

  protected onEnter(e: Event): void {
    const k = e as KeyboardEvent;
    if (k.shiftKey || k.isComposing) return;
    k.preventDefault();
    this.send();
  }

  /**
   * Rinnova la sessione: claude scrive il messaggio di continuazione e apre con quello una nuova
   * sessione sul progetto (strumento `new_session`), che parte da sola. Quanto scritto nel
   * riquadro resta lì.
   */
  protected refreshSession(): void {
    const h = this.head();
    const p = this.pending();
    if (this.target() !== 'continue' || !h || !p || this.sending()) return;
    this.sending.set(true);
    this.error.set(null);
    // Se claude ha già proposto il messaggio, usa quello; altrimenti lo scrive ora.
    const message = this.proposed() ? 'chat.refresh.proposedMessage' : 'chat.refresh.message';
    this.runs.continue(h.id, p.id, this.i18n.t(message)).subscribe({
      next: () => this.sending.set(false),
      error: (e: unknown) => {
        this.sending.set(false);
        this.error.set(
          e instanceof HttpErrorResponse ? (e.error?.message ?? e.message) : String(e),
        );
      },
    });
  }

  private send(): void {
    const text = this.draft().trim();
    const target = this.target();
    if (!text || !target || this.sending()) return;
    const h = this.head();
    const p = this.pending();
    const files = this.files();
    const done = () => {
      this.sending.set(false);
      // Gli allegati sono passati al task: il riquadro riparte vuoto.
      this.attachments.clear(DRAFT_KEY);
      // Il server ha contato il messaggio: i frequenti si rileggono.
      this.phrases.load();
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
      this.runs.continue(h.id, p.id, text, files).subscribe({ next: done, error: fail });
      return;
    }
    // Claude è al lavoro: il messaggio aspetta in coda la fine del turno.
    if (target === 'queue' && h) {
      this.runs.enqueue(h.id, text, files).subscribe({ next: done, error: fail });
      return;
    }
    // Pagina vuota o chat chiusa: ne parte una nuova.
    const agent = this.agent();
    const body = {
      request: text,
      mode: 'checkpoint' as const,
      direct: true,
      chat: true,
      ...(files.length && { attachments: files }),
    };
    this.runs.start(Object.keys(agent).length ? { ...body, agent } : body).subscribe({
      next: (run) => {
        this.details.set({});
        setChatRoot(run.id);
        done();
      },
      error: fail,
    });
  }

  protected open(item: Attachment, url: (a: Attachment) => string): void {
    this.preview.set({ item, url });
  }

  /** Incollando dei file (anche un'immagine dagli appunti) diventano allegati; il testo no. */
  protected onPaste(e: ClipboardEvent): void {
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
    let linked = false;
    try {
      linked = await this.attachments.link(DRAFT_KEY, paths);
    } catch {
      /* il testo resta testo */
    }
    if (linked) return;
    area.setRangeText(text, at.start, at.end, 'end');
    this.draft.set(area.value);
    this.fit();
  }

  /** Il dialogo dei file parte dalla cartella del progetto della chat, se c'è. */
  protected async pickFiles(): Promise<void> {
    this.attachError.set('');
    try {
      await this.attachments.pick(DRAFT_KEY, this.project()?.path || undefined);
    } catch {
      this.attachError.set(this.i18n.t('attach.pick.error'));
    }
  }

  protected onDragOver(e: DragEvent): void {
    if (!e.dataTransfer?.types.includes('Files')) return;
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
    if (!files.length) return;
    e.preventDefault();
    void this.attach(files);
  }

  private async attach(files: File[]): Promise<void> {
    this.attachError.set('');
    const first = (await this.attachments.upload(DRAFT_KEY, files))[0];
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
  protected async newIdea(): Promise<void> {
    const h = this.head();
    const project = this.projects.of(this.chain().at(-1))?.name;
    const clear = () => {
      this.resetting.set(false);
      setChatRoot(null);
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
      if (!(await this.dialog.confirm(ask))) return;
    }
    this.resetting.set(true);
    if (idle && p) {
      this.runs.continue(h.id, p.id, null).subscribe({ next: clear, error: clear });
      return;
    }
    this.http.post(`/api/runs/${h.id}/cancel`, {}).subscribe({ next: clear, error: clear });
  }
}
