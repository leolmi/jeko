import { randomUUID } from 'node:crypto';

/** Dati per collegarsi a Neutralino come estensione (li passa sullo stdin dell'estensione). */
export interface NeutralinoInfo {
  nlPort: string;
  nlToken: string;
  nlConnectToken: string;
  nlExtensionId: string;
}

export function parseNeutralinoInfo(text: string | undefined): NeutralinoInfo | null {
  if (!text) return null;
  try {
    const o = JSON.parse(text) as Partial<NeutralinoInfo>;
    return o.nlPort && o.nlToken && o.nlExtensionId
      ? {
          nlPort: String(o.nlPort),
          nlToken: o.nlToken,
          nlConnectToken: o.nlConnectToken ?? '',
          nlExtensionId: o.nlExtensionId,
        }
      : null;
  } catch {
    return null;
  }
}

/** Legge dallo stdin il JSON che Neutralino scrive all'avvio dell'estensione (o null). */
export function readNeutralinoStdin(timeoutMs = 3000): Promise<NeutralinoInfo | null> {
  return new Promise((resolve) => {
    let text = '';
    const done = (info: NeutralinoInfo | null) => {
      clearTimeout(timer);
      process.stdin.off('data', onData);
      process.stdin.pause();
      resolve(info);
    };
    const onData = (chunk: Buffer) => {
      text += chunk.toString('utf8');
      const info = parseNeutralinoInfo(text.trim().split(/\r?\n/)[0]);
      if (info) done(info);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    process.stdin.on('data', onData);
    process.stdin.on('end', () => done(parseNeutralinoInfo(text.trim())));
  });
}

/**
 * Collegamento del servizio alla finestra Neutralino: serve a sapere quando la finestra si
 * chiude (la connessione cade), a chiuderla (riavvio dopo un aggiornamento), a mostrarla o
 * nasconderla e a gestire l'icona nella tray.
 */
export class NeutralinoLink {
  private ws: WebSocket | null = null;
  private closed = false;
  private readonly closeHandlers: (() => void)[] = [];
  private readonly eventHandlers: ((event: string, data: unknown) => void)[] = [];
  /** Chiamate fatte prima che la connessione sia aperta. */
  private readonly pending: string[] = [];
  private readonly replies = new Map<string, (data: unknown) => void>();

  constructor(
    private readonly info: NeutralinoInfo,
    private readonly log: { warn(msg: string): void },
  ) {}

  connect(): void {
    const { nlPort, nlExtensionId, nlConnectToken } = this.info;
    const url = `ws://127.0.0.1:${nlPort}?extensionId=${encodeURIComponent(nlExtensionId)}&connectToken=${encodeURIComponent(nlConnectToken)}`;
    const ws = new WebSocket(url);
    this.ws = ws;
    let opened = false;
    ws.addEventListener('open', () => {
      opened = true;
      for (const msg of this.pending.splice(0)) ws.send(msg);
    });
    // Alla chiusura della finestra arriva anche un errore: conta solo se non ci si è mai collegati.
    ws.addEventListener('error', () => {
      if (!opened) this.log.warn('connessione a Neutralino non riuscita');
    });
    ws.addEventListener('message', (e) => this.receive(String(e.data)));
    ws.addEventListener('close', () => {
      if (this.closed) return;
      this.closed = true;
      for (const reply of this.replies.values()) reply(undefined);
      this.replies.clear();
      for (const h of this.closeHandlers) h();
    });
  }

  /** La finestra si è chiusa (o non c'è mai stata). */
  onClose(handler: () => void): void {
    if (this.closed) handler();
    else this.closeHandlers.push(handler);
  }

  /** Eventi di Neutralino (es. `windowClose`, `trayMenuItemClicked`). */
  onEvent(handler: (event: string, data: unknown) => void): void {
    this.eventHandlers.push(handler);
  }

  /** Chiama l'API nativa di Neutralino; la risposta (`data`) arriva nella promessa. */
  call(method: string, data?: unknown, timeoutMs = 3000): Promise<unknown> {
    if (this.closed) return Promise.resolve(undefined);
    const id = randomUUID();
    const msg = JSON.stringify({ id, method, accessToken: this.info.nlToken, data });
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(msg);
    else this.pending.push(msg);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.replies.delete(id);
        resolve(undefined);
      }, timeoutMs);
      timer.unref();
      this.replies.set(id, (d) => {
        clearTimeout(timer);
        resolve(d);
      });
    });
  }

  /** Mostra la finestra e la porta davanti. */
  show(): void {
    for (const m of ['window.show', 'window.unminimize', 'window.focus']) void this.call(m);
  }

  hide(): void {
    void this.call('window.hide');
  }

  /** La finestra è visibile (null se non risponde). */
  async visible(): Promise<boolean | null> {
    const d = (await this.call('window.isVisible', undefined, 1500)) as
      { returnValue?: boolean } | undefined;
    return typeof d?.returnValue === 'boolean' ? d.returnValue : null;
  }

  /**
   * Chiude l'app Neutralino (la finestra). Se la connessione è ancora in apertura (finestra
   * appena collegata) la chiamata parte appena si apre.
   */
  exit(): void {
    void this.call('app.exit', { code: 0 });
  }

  private receive(text: string): void {
    let msg: { id?: string; event?: string; data?: unknown };
    try {
      msg = JSON.parse(text) as typeof msg;
    } catch {
      return;
    }
    if (msg.event) for (const h of this.eventHandlers) h(msg.event, msg.data);
    else if (msg.id) {
      const reply = this.replies.get(msg.id);
      this.replies.delete(msg.id);
      reply?.(msg.data);
    }
  }
}
