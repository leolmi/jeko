import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterOutlet } from '@angular/router';
import { filter, map } from 'rxjs';
import { AppUpdate } from './core/app-update';
import { I18n, type I18nKey } from './core/i18n';
import { Notes } from './core/notes';
import { Projects } from './core/projects';
import { Realtime } from './core/realtime';
import { Runs } from './core/runs';
import { chatRoot } from './chat/chat-storage';
import { chatChain } from './chat/essential-items';
import { Settings } from './core/settings';
import { Setup } from './core/setup';
import { Theme } from './core/theme';
import { UsageLimitsView } from './core/usage-limits';
import { limitColor, percent } from './ui/limits';
import { UpdatePrompt } from './settings/update-prompt';
import { Splash } from './setup/splash';
import { Wizard } from './setup/wizard';
import { DialogHost } from './ui/dialog-host';
import { Icon, type IconName } from './ui/icon';
import { runTone } from './ui/mode-tone';
import { Prefs } from './ui/prefs';

/** Splash minimo, per non far lampeggiare la schermata di caricamento. */
const SPLASH_MS = 600;

@Component({
  selector: 'jk-root',
  imports: [RouterOutlet, RouterLink, Splash, Wizard, Prefs, Icon, UpdatePrompt, DialogHost],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @switch (phase()) {
      @case ('splash') {
        <jk-splash [offline]="setup.offline()" />
      }
      @case ('setup') {
        <!-- A wizard concluso lo stato diventa "completed" e si passa all'app. -->
        <jk-wizard />
      }
      @default {
        <div class="flex h-screen flex-col">
          <header
            class="relative flex h-14 shrink-0 items-center gap-6 border-b border-line bg-surface px-4"
          >
            <a routerLink="/chat" class="flex items-baseline gap-1.5">
              <span class="font-mono text-lg font-semibold tracking-tight">jeko</span>
              @if (setup.status()?.server?.version; as v) {
                <span class="font-mono text-xs text-muted">v{{ v }}</span>
              }
              <!--              <span class="hidden text-xs text-faint sm:inline">{{ i18n.t('app.tagline') }}</span>-->
            </a>
            <!-- Una versione nuova: apre il popup per installarla. -->
            @if (updates.update()?.available && updates.update()?.latest; as v) {
              <button
                type="button"
                class="-ml-3 flex items-center gap-1 rounded-full bg-accent px-2 py-0.5 font-mono text-xs text-accent-fg hover:opacity-90"
                [title]="i18n.t('update.badge', { v })"
                [attr.aria-label]="i18n.t('update.badge', { v })"
                (click)="updates.promptOpen.set(true)"
              >
                <jk-icon name="download" [size]="14" />
                v{{ v }}
              </button>
            }
            <!-- Limiti d'uso dell'abbonamento, al centro: la finestra più piena, da verde a rosso. -->
            @if (limits.peak(); as p) {
              <a
                routerLink="/opzioni"
                class="absolute left-1/2 block -translate-x-1/2 py-2"
                role="meter"
                aria-valuemin="0"
                aria-valuemax="100"
                [attr.aria-valuenow]="pct(p.utilization)"
                [attr.aria-label]="limits.tip()"
                [title]="limits.tip()"
              >
                <!-- Dentro la quota usata (da verde a rosso); il contorno si chiude man mano
                     che passa la sessione di 5 ore, in senso orario dal lato sinistro (le nove). -->
                <span class="relative block h-5 w-32">
                  @let e = limits.sessionElapsed();
                  @if (e !== null) {
                    <svg class="absolute inset-0" width="128" height="20" aria-hidden="true">
                      <path
                        d="M1 10A9 9 0 0 1 10 1H118A9 9 0 0 1 118 19H10A9 9 0 0 1 1 10Z"
                        pathLength="100"
                        fill="none"
                        stroke-width="2"
                        class="stroke-faint transition-[stroke-dasharray]"
                        [attr.stroke-dasharray]="e * 100 + ' 100'"
                      />
                    </svg>
                  }
                  <span class="absolute inset-1 overflow-hidden rounded-full bg-subtle">
                    <span
                      class="block h-full rounded-full transition-[width]"
                      [style.width.%]="pct(p.utilization)"
                      [style.background-color]="color(p.utilization)"
                    ></span>
                  </span>
                </span>
              </a>
            }
            <span class="ml-auto flex items-center gap-2 text-xs text-muted" aria-live="polite">
              <span
                class="size-2 rounded-full"
                [class]="
                  !rt.online()
                    ? 'bg-red-500'
                    : rt.runner().connected
                      ? 'bg-emerald-500'
                      : 'bg-amber-500'
                "
              ></span>
              <span class="hidden sm:inline">{{ connection() }}</span>
            </span>
            <jk-prefs />
          </header>
          <!-- Claude Code è cambiato in ciò che Jeko usa (verifica una volta per versione). -->
          @if (compat(); as c) {
            <div
              class="flex shrink-0 items-center gap-2 border-b border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-300"
              role="alert"
            >
              <jk-icon name="warning" [size]="18" class="shrink-0" />
              <span class="min-w-0 flex-1">{{ i18n.t('compat.banner', { v: c.version }) }}</span>
              <a routerLink="/opzioni" class="shrink-0 underline" [title]="c.detail">{{
                i18n.t('compat.details')
              }}</a>
              <button
                type="button"
                class="shrink-0 rounded p-0.5 hover:bg-amber-100 dark:hover:bg-amber-900"
                [title]="i18n.t('compat.dismiss')"
                [attr.aria-label]="i18n.t('compat.dismiss')"
                (click)="compatHidden.set(true)"
              >
                <jk-icon name="close" [size]="16" />
              </button>
            </div>
          }
          <div class="flex min-h-0 flex-1">
            <!-- Pagine principali: una barra di sole icone, il nome nel suggerimento. -->
            <nav
              class="flex w-14 shrink-0 flex-col items-center gap-1 border-r border-line bg-surface py-3"
              [attr.aria-label]="i18n.t('nav.label')"
            >
              @for (l of links; track l.path) {
                <a
                  class="relative flex size-10 items-center justify-center rounded-lg text-muted transition-colors hover:bg-subtle hover:text-fg"
                  [routerLink]="l.path"
                  [class.bg-subtle]="section() === l.section"
                  [class.!text-fg]="section() === l.section"
                  [attr.aria-current]="section() === l.section ? 'page' : null"
                  [title]="linkTitle(l)"
                  [attr.aria-label]="linkTitle(l)"
                >
                  <jk-icon [name]="l.icon" [size]="22" />
                  <!-- Sui progetti, come nell'elenco: pulsa se un task lavora, cerchio se aspetta te. -->
                  <!-- Sulla chat essenziale, mentre lavora a un progetto. -->
                  @if (badge(l.section); as a) {
                    <span
                      class="absolute top-0.5 right-0.5 flex size-3.5 items-center justify-center rounded-full bg-surface"
                      [class]="a.status === 'waiting' ? 'border-[1.5px] ' + a.tone.ringBorder : ''"
                    >
                      <span
                        class="size-2 rounded-full"
                        [class]="a.tone.dot"
                        [class.animate-pulse]="a.status === 'running'"
                        [class.opacity-40]="a.status === 'queued'"
                      ></span>
                    </span>
                  }
                  <!-- Sulle note, quante sono ancora da fare. A 11px con pb-[1.5px] le cifre
                       (8px) stanno a 4px da sopra e da sotto; a 10px restavano 1px in basso. -->
                  @if (l.section === 'note' && notes.todo().length; as n) {
                    <span
                      class="absolute top-0 right-0 flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 pb-[1.5px] text-[11px] leading-none font-semibold text-accent-fg tabular-nums"
                      >{{ n > 99 ? '99+' : n }}</span
                    >
                  }
                </a>
              }
              <!-- Le opzioni in fondo alla barra. -->
              <a
                class="mt-auto flex size-10 items-center justify-center rounded-lg text-muted transition-colors hover:bg-subtle hover:text-fg"
                routerLink="/opzioni"
                [class.bg-subtle]="section() === 'opzioni'"
                [class.!text-fg]="section() === 'opzioni'"
                [attr.aria-current]="section() === 'opzioni' ? 'page' : null"
                [title]="i18n.t('settings.title')"
                [attr.aria-label]="i18n.t('settings.title')"
              >
                <jk-icon name="settings" [size]="22" />
              </a>
            </nav>
            <main class="min-h-0 min-w-0 flex-1">
              <router-outlet />
            </main>
          </div>
        </div>
        <jk-update-prompt />
      }
    }
    <jk-dialog-host />
  `,
})
export class App {
  protected readonly i18n = inject(I18n);
  protected readonly rt = inject(Realtime);
  protected readonly setup = inject(Setup);
  private readonly projects = inject(Projects);
  private readonly runs = inject(Runs);
  protected readonly notes = inject(Notes);
  protected readonly limits = inject(UsageLimitsView);
  protected readonly updates = inject(AppUpdate);
  protected readonly pct = percent;
  protected readonly color = limitColor;
  private readonly minDelay = signal(true);
  /** Avviso di compatibilità chiuso: torna alla prossima apertura. */
  protected readonly compatHidden = signal(false);
  /** Verifica di compatibilità con claude fallita: versione e differenze trovate. */
  protected readonly compat = computed(() => {
    if (this.compatHidden()) return null;
    const c = this.setup.status()?.runner.checks?.find((x) => x.id === 'claude.compat');
    if (!c || c.ok) return null;
    const detail = c.detail ?? '';
    // Il dettaglio è "<versione di claude --version>: differenze"; la versione senza "(Claude Code)".
    const version = (detail.split(':')[0] ?? '').replace(/\s*\(.*\)\s*$/, '');
    return { version, detail };
  });
  protected readonly phase = computed(() => {
    const s = this.setup.status();
    if (!s || this.minDelay()) return 'splash';
    return s.completed ? 'ready' : 'setup';
  });
  private readonly url = toSignal(
    inject(Router).events.pipe(
      filter((e) => e instanceof NavigationEnd),
      map((e) => e.urlAfterRedirects),
    ),
    { initialValue: inject(Router).url },
  );
  protected readonly links: { path: string; section: string; icon: IconName; label: I18nKey }[] = [
    { path: '/chat', section: 'chat', icon: 'forum', label: 'nav.chat' },
    { path: '/', section: 'projects', icon: 'folder', label: 'nav.projects' },
    { path: '/note', section: 'note', icon: 'lightbulb', label: 'nav.notes' },
    { path: '/workflow', section: 'workflow', icon: 'account_tree', label: 'nav.workflows' },
    { path: '/statistiche', section: 'statistiche', icon: 'bar_chart', label: 'nav.stats' },
  ];
  /**
   * Il task aperto più importante, per il pallino sui progetti: uno che aspetta l'utente,
   * altrimenti uno che lavora, altrimenti uno in coda. Solo i task che la pagina dei progetti
   * mostra: la chat essenziale fuori da un progetto, in attesa del messaggio seguente, no.
   */
  protected readonly activity = computed(() => {
    const open = [...this.projects.views().flatMap((p) => p.open), ...this.projects.creating()];
    for (const status of ['waiting', 'running', 'queued'] as const) {
      const run = open.find((r) => r.status === status);
      if (run) return { status, tone: runTone(run) };
    }
    return null;
  });
  /** La chat essenziale al lavoro: il suo ultimo task gira o aspetta che si liberi il progetto. */
  protected readonly chatActivity = computed(() => {
    const run = chatChain(chatRoot(), this.runs.list()).at(-1);
    if (run?.status !== 'running' && run?.status !== 'queued') return null;
    return { status: run.status, tone: runTone(run) };
  });

  protected badge(section: string) {
    if (section === 'projects') return this.activity();
    return section === 'chat' ? this.chatActivity() : null;
  }

  protected linkTitle(l: { section: string; label: I18nKey }): string {
    const a = this.badge(l.section);
    const name = this.i18n.t(l.label);
    const todo = l.section === 'note' ? this.notes.todo().length : 0;
    if (todo) return `${name} · ${todo}`;
    return a ? `${name} · ${this.i18n.t(`status.${a.status}`)}` : name;
  }

  /** Sezione attiva: una delle pagine principali; i task, le chat e i nuovi progetti sono "projects". */
  protected readonly section = computed(
    () =>
      /^\/(chat|workflow|statistiche|note|opzioni)(?=\/|$|\?)/.exec(this.url())?.[1] ?? 'projects',
  );
  protected readonly connection = computed(() =>
    this.i18n.t(
      !this.rt.online() ? 'server.off' : this.rt.runner().connected ? 'runner.on' : 'runner.off',
    ),
  );

  private readonly settings = inject(Settings);

  constructor() {
    inject(Theme);
    this.rt.start();
    setTimeout(() => this.minDelay.set(false), SPLASH_MS);
    void this.boot();
  }

  /** Riprova finché il server non risponde; poi legge le opzioni (servono i formati). */
  private async boot(): Promise<void> {
    while (!(await this.setup.load())) await new Promise((r) => setTimeout(r, 3000));
    if (!this.settings.value()) await this.settings.load().catch(() => undefined);
    if (!this.notes.loaded()) this.notes.load();
  }
}
