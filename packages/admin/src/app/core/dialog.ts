import { Injectable, signal } from '@angular/core';

/** Un messaggio aperto: con `cancel` è una conferma, senza un semplice avviso. */
export interface DialogRequest {
  message: string;
  cancel: boolean;
  resolve: (ok: boolean) => void;
}

/**
 * Avvisi e conferme di Jeko, al posto di `alert`/`confirm` del browser (che nel titolo
 * mostrano l'indirizzo). Li disegna `jk-dialog-host`; se ne arriva uno mentre un altro è
 * aperto, aspetta il suo turno.
 */
@Injectable({ providedIn: 'root' })
export class Dialog {
  private readonly queue: DialogRequest[] = [];
  readonly current = signal<DialogRequest | null>(null);

  confirm(message: string): Promise<boolean> {
    return this.open(message, true);
  }

  alert(message: string): Promise<void> {
    return this.open(message, false).then(() => undefined);
  }

  /** Chiude quello aperto con la risposta data e passa al seguente. */
  close(ok: boolean): void {
    const c = this.current();
    if (!c) return;
    c.resolve(ok);
    this.current.set(this.queue.shift() ?? null);
  }

  private open(message: string, cancel: boolean): Promise<boolean> {
    return new Promise((resolve) => {
      const req = { message, cancel, resolve };
      if (this.current()) this.queue.push(req);
      else this.current.set(req);
    });
  }
}
