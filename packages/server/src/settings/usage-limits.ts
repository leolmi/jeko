import type { UsageLimits } from '@jeko/shared';
import type { SettingsFile } from '../data/files.js';

const KEY = 'usage.limits';

/**
 * Ultimi limiti d'uso dell'abbonamento visti nei turni: si salvano perché si conoscono solo
 * mentre un task lavora, e dopo un riavvio servono comunque (con l'ora della lettura).
 */
export class UsageLimitsStore {
  constructor(private readonly settings: SettingsFile) {}

  get(): UsageLimits | null {
    const saved = this.settings.get<UsageLimits>(KEY);
    return saved && typeof saved === 'object' && Array.isArray(saved.windows) ? saved : null;
  }

  set(limits: UsageLimits): void {
    this.settings.set(KEY, limits);
  }
}
