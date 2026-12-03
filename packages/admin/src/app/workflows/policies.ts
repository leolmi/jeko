import {
  ChangeDetectionStrategy,
  Component,
  inject,
  input,
  linkedSignal,
  output,
} from '@angular/core';
import {
  matrixPolicies,
  POLICY_ACTIONS,
  policyMatrix,
  RUN_MODES,
  type Policy,
  type PolicyAction,
  type RunMode,
  type Workflow,
} from '@jeko/shared';
import { I18n, type I18nKey } from '../core/i18n';
import { Icon } from '../ui/icon';

/** Le policy del workflow: per ogni azione, in quali modalità la run chiede il permesso. */
@Component({
  selector: 'jk-workflow-policies',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <p class="jk-label">{{ i18n.t('wf.policies') }}</p>
    <p class="text-xs text-faint">
      {{ i18n.t(locked() ? 'wf.policies.locked' : 'wf.policies.hint') }}
    </p>
    <table class="mt-1.5 text-xs">
      <thead>
        <tr class="text-faint">
          <th></th>
          @for (m of modes; track m) {
            <th class="px-2 pb-1 text-center font-normal">{{ i18n.t(modeLabel(m)) }}</th>
          }
        </tr>
      </thead>
      <tbody>
        @for (a of actions; track a) {
          <tr>
            <td class="pr-3">
              <span class="inline-flex items-center gap-1.5">
                <jk-icon
                  name="shield"
                  [size]="13"
                  [class]="matrix()[a].length ? 'text-amber-600 dark:text-amber-400' : 'text-faint'"
                />
                {{ i18n.t(actionLabel(a)) }}
                <span class="font-mono text-faint">{{ a }}</span>
              </span>
            </td>
            @for (m of modes; track m) {
              <td class="px-2 py-0.5 text-center">
                <input
                  type="checkbox"
                  class="size-4 accent-accent align-middle"
                  [attr.aria-label]="i18n.t(actionLabel(a)) + ' · ' + i18n.t(modeLabel(m))"
                  [checked]="matrix()[a].includes(m)"
                  [disabled]="!editable() || locked()"
                  (change)="toggle(a, m, $any($event.target).checked)"
                />
              </td>
            }
          </tr>
        }
      </tbody>
    </table>
  `,
})
export class WorkflowPolicies {
  protected readonly i18n = inject(I18n);
  readonly workflow = input.required<Workflow>();
  /** Le policy si possono cambiare con le spunte. */
  readonly editable = input(false);
  /** Lo YAML ha errori: le spunte riscriverebbero un testo che non si legge. */
  readonly locked = input(false);
  readonly policiesChange = output<Policy[]>();

  protected readonly actions = POLICY_ACTIONS;
  protected readonly modes = RUN_MODES;
  /** Segue il workflow, ma tiene subito le spunte: la verifica dello YAML arriva dopo. */
  protected readonly matrix = linkedSignal(() => policyMatrix(this.workflow().policies));

  protected toggle(action: PolicyAction, mode: RunMode, on: boolean): void {
    const m = this.matrix();
    const modes = on ? [...m[action], mode] : m[action].filter((x) => x !== mode);
    const next = { ...m, [action]: modes };
    this.matrix.set(next);
    this.policiesChange.emit(matrixPolicies(next));
  }
  protected actionLabel(a: PolicyAction): I18nKey {
    return `policy.${a}`;
  }
  protected modeLabel(m: RunMode): I18nKey {
    return `composer.mode.${m}`;
  }
}
