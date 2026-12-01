import { HttpClient } from '@angular/common/http';
import { inject, Injectable, signal } from '@angular/core';
import type { OpenTarget } from '@jeko/shared';

/** Terminali e IDE del PC: si rileggono a ogni apertura del menu, intanto valgono gli ultimi. */
@Injectable({ providedIn: 'root' })
export class OpenTargets {
  private readonly http = inject(HttpClient);
  readonly list = signal<OpenTarget[]>([]);
  readonly state = signal<'loading' | 'ready' | 'error'>('loading');

  load(): void {
    this.state.set('loading');
    this.http.get<OpenTarget[]>('/api/open-targets').subscribe({
      next: (list) => {
        this.list.set(list);
        this.state.set('ready');
      },
      error: () => {
        this.list.set([]);
        this.state.set('error');
      },
    });
  }
}
