import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import type { CleanupItem, CleanupReport, CleanupResult } from '@jeko/shared';
import { firstValueFrom } from 'rxjs';
import { Dialog } from '../core/dialog';
import { I18n, type I18nKey } from '../core/i18n';
import { Projects } from '../core/projects';
import { Icon, type IconName } from '../ui/icon';
import { formatSize } from '../workspace/attachment-list';
import { cleanupGroups, cleanupRisk, safeBytes } from './cleanup-view';

const DAYS = [7, 30, 90, 180];
const ICONS: Record<CleanupItem['kind'], IconName> = {
  worktree: 'account_tree',
  branch: 'code',
  runs: 'history',
  sessions: 'forum',
  log: 'description',
};

/**
 * Pulizia: worktree, branch, task chiusi, sessioni di claude e registri che non servono più.
 * Si analizza su richiesta; ogni voce si elimina a parte, dopo conferma.
 */
@Component({
  selector: 'jk-cleanup-settings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'block' },
  template: `
    <section class="rounded-xl border border-line bg-surface p-4">
      <div class="flex items-start gap-3">
        <div class="min-w-0 flex-1">
          <p class="text-sm font-medium">{{ i18n.t('cleanup.title') }}</p>
          <p class="mt-0.5 text-xs text-faint">{{ i18n.t('cleanup.hint') }}</p>
        </div>
        <label class="flex shrink-0 items-center gap-2 text-xs text-muted">
          {{ i18n.t('cleanup.days') }}
          <select
            class="jk-input w-auto py-1 text-xs"
            [value]="days()"
            [disabled]="scanning()"
            (change)="setDays(+$any($event.target).value)"
          >
            @for (d of dayOptions; track d) {
              <option [value]="d">{{ i18n.t('cleanup.daysN', { n: d }) }}</option>
            }
          </select>
        </label>
        <button
          type="button"
          class="jk-btn-outline shrink-0"
          [disabled]="scanning() || !!removing()"
          (click)="scan()"
        >
          <jk-icon name="refresh" [size]="16" [class]="scanning() ? 'animate-spin' : ''" />
          {{ i18n.t(report() ? 'cleanup.rescan' : 'cleanup.scan') }}
        </button>
      </div>

      @if (error(); as e) {
        <p class="mt-2 text-xs text-red-600 dark:text-red-400">{{ e }}</p>
      }

      @if (report(); as r) {
        @if (!r.items.length) {
          <p class="mt-3 text-sm text-muted">{{ i18n.t('cleanup.empty') }}</p>
        } @else {
          <p class="mt-3 text-xs text-muted">
            {{ i18n.t('cleanup.total', { size: size(total()), safe: size(safe()) }) }}
          </p>
          @for (g of groups(); track g.id) {
            <div class="mt-4">
              <p class="flex items-baseline gap-2 text-xs font-semibold text-muted">
                <span class="min-w-0 flex-1 truncate">{{ g.name ?? i18n.t('cleanup.other') }}</span>
                <span class="font-mono tabular-nums">{{ size(g.bytes) }}</span>
              </p>
              <ul class="mt-1 divide-y divide-line rounded-lg border border-line">
                @for (item of g.items; track item.id) {
                  <li class="flex items-center gap-3 px-3 py-2">
                    <jk-icon [name]="icon(item)" [size]="18" class="shrink-0 text-muted" />
                    <div class="min-w-0 flex-1">
                      <p class="truncate text-sm" [title]="item.path ?? ''">{{ title(item) }}</p>
                      <p class="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-faint">
                        @if (item.bytes) {
                          <span class="font-mono tabular-nums">{{ size(item.bytes) }}</span>
                        }
                        @if (item.lastUsed) {
                          <span [title]="i18n.dateTime(item.lastUsed)">{{
                            i18n.t('cleanup.lastUsed', { ago: i18n.ago(item.lastUsed) })
                          }}</span>
                        }
                        @for (b of badges(item); track b.key) {
                          <span
                            class="rounded px-1.5 py-px"
                            [class]="
                              b.warn
                                ? 'bg-amber-100 text-amber-900 dark:bg-amber-500/15 dark:text-amber-200'
                                : 'bg-subtle text-muted'
                            "
                            >{{ i18n.t(b.key) }}</span
                          >
                        }
                      </p>
                    </div>
                    <button
                      type="button"
                      class="jk-btn-outline shrink-0"
                      [disabled]="!!item.locked || !!removing() || scanning()"
                      [title]="item.locked ? i18n.t('cleanup.badge.locked') : ''"
                      (click)="remove(item)"
                    >
                      <jk-icon
                        [name]="removing() === item.id ? 'refresh' : 'delete'"
                        [size]="16"
                        [class]="removing() === item.id ? 'animate-spin' : ''"
                      />
                      {{ i18n.t('cleanup.remove') }}
                    </button>
                  </li>
                }
              </ul>
            </div>
          }
        }
      }
    </section>
  `,
})
export class CleanupSettings {
  protected readonly i18n = inject(I18n);
  private readonly dialog = inject(Dialog);
  private readonly http = inject(HttpClient);
  private readonly projects = inject(Projects);
  protected readonly dayOptions = DAYS;
  protected readonly days = signal(30);
  protected readonly report = signal<CleanupReport | null>(null);
  protected readonly scanning = signal(false);
  /** Voce in eliminazione. */
  protected readonly removing = signal<string | null>(null);
  protected readonly error = signal('');

  protected readonly groups = computed(() =>
    cleanupGroups(this.report()?.items ?? [], this.projects.list()),
  );
  protected readonly total = computed(() =>
    (this.report()?.items ?? []).reduce((s, i) => s + i.bytes, 0),
  );
  protected readonly safe = computed(() => safeBytes(this.report()?.items ?? []));

  protected size(bytes: number): string {
    return formatSize(bytes, this.i18n.lang());
  }

  protected icon(item: CleanupItem): IconName {
    return ICONS[item.kind];
  }

  protected title(item: CleanupItem): string {
    const n = item.count ?? 0;
    switch (item.kind) {
      case 'worktree':
        return this.i18n.t('cleanup.worktree', {
          branch: item.branch ?? '—',
          path: item.path ?? '',
        });
      case 'branch':
        return this.i18n.t('cleanup.branch', { branch: item.branch ?? '' });
      case 'runs':
        return this.i18n.t('cleanup.runs', { n, days: this.report()?.days ?? 0 });
      case 'sessions':
        return item.missing
          ? this.i18n.t('cleanup.sessions.missing', {
              n,
              path: item.path ?? item.id.replace(/^sessions:/, ''),
            })
          : this.i18n.t('cleanup.sessions.old', { n, days: this.report()?.days ?? 0 });
      case 'log':
        return this.i18n.t('cleanup.log', { name: (item.path ?? '').split(/[\\/]/).pop() ?? '' });
    }
  }

  protected badges(item: CleanupItem): { key: I18nKey; warn: boolean }[] {
    const out: { key: I18nKey; warn: boolean }[] = [];
    if (item.locked) out.push({ key: 'cleanup.badge.locked', warn: false });
    if (item.missing && item.kind === 'worktree')
      out.push({ key: 'cleanup.badge.missing', warn: false });
    if (item.dirty) out.push({ key: 'cleanup.badge.dirty', warn: true });
    if (item.kind === 'worktree' || item.kind === 'branch')
      out.push(
        item.merged
          ? { key: 'cleanup.badge.merged', warn: false }
          : { key: 'cleanup.badge.unmerged', warn: true },
      );
    return out;
  }

  protected setDays(d: number): void {
    this.days.set(d);
    if (this.report()) void this.scan();
  }

  protected async scan(): Promise<void> {
    this.scanning.set(true);
    this.error.set('');
    try {
      const r = await firstValueFrom(
        this.http.get<CleanupReport>('/api/cleanup', { params: { days: this.days() } }),
      );
      this.report.set(r);
    } catch (e) {
      this.error.set(this.message(e));
    } finally {
      this.scanning.set(false);
    }
  }

  protected async remove(item: CleanupItem): Promise<void> {
    if (!(await this.dialog.confirm(this.i18n.t('cleanup.confirm', { what: this.title(item) }))))
      return;
    const risk = cleanupRisk(item);
    if (risk && !(await this.dialog.confirm(this.i18n.t(`cleanup.confirm.${risk}`)))) return;
    this.removing.set(item.id);
    this.error.set('');
    try {
      const r = await firstValueFrom(
        this.http.post<CleanupResult>('/api/cleanup/remove', {
          ids: [item.id],
          days: this.report()?.days ?? this.days(),
        }),
      );
      // Togliere un worktree può far comparire la sua branch: si rianalizza.
      await this.scan();
      const failed = r.failed[0];
      if (failed) this.error.set(this.i18n.t('cleanup.error', { reason: failed.message }));
    } catch (e) {
      this.error.set(this.message(e));
    } finally {
      this.removing.set(null);
    }
  }

  private message(e: unknown): string {
    const msg = e instanceof HttpErrorResponse ? (e.error as { message?: string })?.message : '';
    return this.i18n.t('cleanup.error', { reason: msg || '—' });
  }
}
