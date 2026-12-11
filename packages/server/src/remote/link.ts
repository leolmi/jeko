import { createHash, type webcrypto } from 'node:crypto';
import {
  folderKey,
  type AdminMessage,
  type Lang,
  type Project,
  type RemoteStatus,
  type RunSummary,
  type UsageLimits,
  type WorkflowRecord,
} from '@jeko/shared';
import { importKey, open, seal } from './seal.js';
import type { RemoteStore } from './store.js';

/** Richiesta HTTP fatta dentro al servizio (es. `app.inject`). */
export type Inject = (req: {
  method: string;
  url: string;
  payload?: unknown;
}) => Promise<{ status: number; body: string }>;

export interface RemoteLinkOptions {
  store: RemoteStore;
  inject: Inject;
  /** Iscrizione ai messaggi che il servizio manda alle pagine admin. */
  subscribe: (fn: (msg: AdminMessage) => void) => void;
  /** Avvisa le pagine admin: dispositivi o stato del collegamento cambiati. */
  changed: () => void;
  log: { info: (m: string) => void; warn: (m: string) => void };
  /** Modello predefinito di claude nella cartella (per i task senza modello scelto). */
  defaultModel?: (cwd: string | null) => string | null;
  /** Lingua scelta in Jeko: anche la pagina remota usa quella. */
  lang?: () => Promise<Lang | undefined>;
  /** Ultimi limiti d'uso dell'abbonamento: la pagina remota mostra quota e azzeramento. */
  limits?: () => UsageLimits | null;
  /** Indirizzo a cui collegarsi, se non è quello del QR (es. il relay su questo PC). */
  hostUrl?: () => string;
  /** Solo per i test. */
  WebSocketImpl?: typeof WebSocket;
}

/**
 * Cosa può fare un dispositivo remoto: leggere progetti e task, avviarli, rispondere, mettere in
 * coda messaggi, annullare; leggere, scrivere ed eliminare le note; vedere le code delle note;
 * aggiornare l'app.
 */
const ALLOWED: [string, RegExp][] = [
  ['GET', /^\/api\/projects$/],
  ['GET', /^\/api\/notes$/],
  ['POST', /^\/api\/notes$/],
  ['PATCH', /^\/api\/notes\/[\w-]+$/],
  ['DELETE', /^\/api\/notes\/[\w-]+$/],
  // Code delle note: solo da vedere.
  ['GET', /^\/api\/sequences$/],
  ['GET', /^\/api\/runs$/],
  ['GET', /^\/api\/runs\/[\w-]+$/],
  ['POST', /^\/api\/runs$/],
  ['POST', /^\/api\/runs\/[\w-]+\/prompts\/[\w-]+$/],
  ['POST', /^\/api\/runs\/[\w-]+\/cancel$/],
  ['POST', /^\/api\/runs\/[\w-]+\/queue$/],
  // Versione e aggiornamenti dell'app (l'installazione riavvia Jeko).
  ['GET', /^\/api\/app$/],
  ['POST', /^\/api\/app\/update\/check$/],
  ['POST', /^\/api\/app\/update\/install$/],
];
/** Messaggi admin girati ai dispositivi; quelli segnati cambiano anche lo stato salvato. */
const FORWARD: Partial<Record<AdminMessage['type'], boolean>> = {
  runner: false,
  'run.status': true,
  'run.prompt': true,
  'run.path': true,
  'run.event': false,
  'project.added': true,
  'runs.removed': true,
  'claude.models': true,
  limits: true,
  'run.queued': false,
  'run.limited': true,
  sequences: false,
};
/** Errori mandati ai dispositivi, nella lingua di Jeko. */
const ERRORS = {
  toConfirm: { it: 'Dispositivo da confermare sul PC', en: 'Device to be confirmed on the PC' },
  notAllowed: { it: 'Richiesta non ammessa da remoto', en: 'Request not allowed remotely' },
  notProject: { it: 'Cartella non di un progetto', en: 'Folder is not a project' },
} satisfies Record<string, Record<Lang, string>>;
const MAX_SKEW_MS = 2 * 60_000;
const STATE_DEBOUNCE_MS = 1500;
/** Task conclusi nello stato salvato sul relay (quelli aperti ci sono tutti). */
const FINAL_IN_STATE = 30;
const EVENTS_IN_DETAIL = 150;

type DeviceBody =
  /** `rekey`: chiave generata dal dispositivo, che sostituisce quella del QR. */
  | { t: 'hello'; name?: string; rekey?: string }
  | { t: 'req'; id: string; method: string; path: string; body?: unknown };

/**
 * Collegamento col relay: Jeko apre la connessione (niente porte aperte sul PC) e risponde ai
 * dispositivi confermati facendo le stesse richieste della web-app, ma solo quelle ammesse.
 */
export class RemoteLink {
  private socket: WebSocket | null = null;
  private retry: NodeJS.Timeout | null = null;
  private backoff = 1000;
  private stateTimer: NodeJS.Timeout | null = null;
  private readonly keys = new Map<string, webcrypto.CryptoKey>();
  /** Dispositivi con la pagina aperta adesso. */
  private readonly online = new Set<string>();
  /** Messaggi già visti (contro chi li rimanda): hash → ts. */
  private readonly seen = new Map<string, number>();
  private _status: RemoteStatus = 'off';

  constructor(private readonly opts: RemoteLinkOptions) {
    opts.subscribe((msg) => this.onAdmin(msg));
  }

  get status(): RemoteStatus {
    return this._status;
  }
  get onlineDevices(): string[] {
    return [...this.online];
  }
  /** Ci sono dispositivi confermati: il servizio resta acceso anche a finestra chiusa. */
  get keepsAlive(): boolean {
    return this.opts.store.enabled && this.opts.store.devices().some((d) => d.confirmed);
  }

  /** (Ri)collega secondo la configurazione salvata. */
  start(): void {
    this.stop();
    if (!this.opts.store.enabled) return;
    this.connect();
  }

  stop(): void {
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    const s = this.socket;
    this.socket = null;
    s?.close();
    this.online.clear();
    this.setStatus('off');
  }

  /** Dispositivo revocato: il relay chiude le sue pagine e dimentica il suo stato. */
  drop(deviceId: string): void {
    this.keys.delete(deviceId);
    this.online.delete(deviceId);
    this.sendRaw({ relay: 'drop', d: deviceId });
  }

  /** Dispositivo appena confermato: riceve subito lo stato. */
  async confirmed(deviceId: string): Promise<void> {
    await this.pushState([deviceId]);
  }

  private connect(): void {
    const Impl = this.opts.WebSocketImpl ?? WebSocket;
    const base = (this.opts.hostUrl?.() ?? this.opts.store.relayUrl).replace(/^http/, 'ws');
    let socket: WebSocket;
    try {
      socket = new Impl(`${base}/ws/host?c=${encodeURIComponent(this.opts.store.channel)}`);
    } catch (e) {
      this.opts.log.warn(`relay: indirizzo non valido (${String(e)})`);
      this.setStatus('offline');
      return;
    }
    this.socket = socket;
    this.setStatus('connecting');
    socket.onopen = () =>
      socket.send(
        JSON.stringify({
          relay: 'auth',
          token: this.opts.store.token,
          ...(this.opts.store.secret && { secret: this.opts.store.secret }),
        }),
      );
    socket.onmessage = (e) => void this.onFrame(String(e.data));
    socket.onclose = (e) => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.online.clear();
      // Rifiutato: riprovare non serve finché non cambiano segreto o relay (start()).
      if (e.code === 4401) {
        this.opts.log.warn('relay: accesso rifiutato (segreto o token)');
        return this.setStatus('rejected');
      }
      this.setStatus('offline');
      this.retry = setTimeout(() => this.connect(), this.backoff);
      this.backoff = Math.min(this.backoff * 2, 30_000);
    };
    socket.onerror = () => {};
  }

  private setStatus(s: RemoteStatus): void {
    if (s === this._status) return;
    this._status = s;
    this.opts.changed();
  }

  private sendRaw(msg: unknown): void {
    const s = this.socket;
    if (s && s.readyState === s.OPEN) s.send(JSON.stringify(msg));
  }

  private async key(deviceId: string): Promise<webcrypto.CryptoKey | null> {
    const device = this.opts.store.device(deviceId);
    if (!device) return null;
    let key = this.keys.get(deviceId);
    if (!key) this.keys.set(deviceId, (key = await importKey(device.key)));
    return key;
  }

  private async sendTo(
    deviceId: string,
    body: unknown,
    state = false,
    withKey?: webcrypto.CryptoKey,
  ): Promise<void> {
    const key = withKey ?? (await this.key(deviceId));
    if (!key) return;
    this.sendRaw({
      d: deviceId,
      m: await seal(key, 'h2c', deviceId, body),
      ...(state && { s: true }),
    });
  }

  private async onFrame(data: string): Promise<void> {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(data) as Record<string, unknown>;
    } catch {
      return;
    }
    if (msg['relay'] === 'ok') {
      this.backoff = 1000;
      this.setStatus('online');
      const clients = Array.isArray(msg['clients']) ? (msg['clients'] as string[]) : [];
      for (const d of clients) {
        if (this.opts.store.device(d)) this.online.add(d);
        else this.drop(d);
      }
      // Stato nuovo per tutti: il relay potrebbe essere ripartito senza.
      await this.pushState();
      return;
    }
    if (msg['relay'] === 'client' && typeof msg['d'] === 'string') {
      if (msg['online'] === true) {
        // Dispositivo che Jeko non conosce più (revocato o dati azzerati): la pagina lo dice
        // invece di restare su «Collegamento…».
        if (!this.opts.store.device(msg['d'])) return this.drop(msg['d']);
        this.online.add(msg['d']);
        await this.pushState([msg['d']]);
      } else this.online.delete(msg['d']);
      return;
    }
    const d = msg['d'];
    const m = msg['m'];
    if (typeof d !== 'string' || typeof m !== 'string') return;
    const key = await this.key(d);
    if (!key) return this.drop(d);
    const opened = await open<DeviceBody>(key, 'c2h', d, m);
    if (!opened) return this.onRetired(d, m);
    if (!this.fresh(m, opened.ts)) return;
    await this.onDevice(d, opened.body);
  }

  /**
   * Messaggio con la chiave del QR, già sostituita: o è lo stesso dispositivo che non ha saputo
   * che la sua chiave è stata presa (ripete la stessa), o è il link riaperto altrove, che
   * riceve «link già usato».
   */
  private async onRetired(d: string, m: string): Promise<void> {
    const retired = this.opts.store.device(d)?.retired;
    if (!retired) return;
    const old = await importKey(retired).catch(() => null);
    const opened = old && (await open<DeviceBody>(old, 'c2h', d, m));
    if (!opened || !this.fresh(m, opened.ts) || opened.body?.t !== 'hello') return;
    if (opened.body.rekey === this.opts.store.device(d)?.key) await this.onDevice(d, opened.body);
    else await this.sendTo(d, { t: 'used', lang: await this.lang() }, false, old);
  }

  /** Scarta i messaggi vecchi o già visti. */
  private fresh(m: string, ts: number): boolean {
    const now = Date.now();
    if (Math.abs(now - ts) > MAX_SKEW_MS) return false;
    for (const [h, t] of this.seen) if (now - t > 2 * MAX_SKEW_MS) this.seen.delete(h);
    const h = createHash('sha256').update(m).digest('base64url');
    if (this.seen.has(h)) return false;
    this.seen.set(h, ts);
    return true;
  }

  private async onDevice(d: string, body: DeviceBody): Promise<void> {
    const device = this.opts.store.device(d);
    if (!device || !body || typeof body !== 'object') return;
    if (body.t === 'hello') {
      if (!device.bound && isKey(body.rekey) && this.opts.store.bind(d, body.rekey)) {
        this.keys.delete(d);
        this.opts.log.info(`accesso remoto: il dispositivo ${d} ha la sua chiave`);
      }
      const name = typeof body.name === 'string' ? body.name.slice(0, 60) : device.name;
      this.opts.store.update(d, { name, seenAt: new Date().toISOString() });
      this.opts.changed();
      if (device.confirmed) await this.pushState([d]);
      else await this.sendTo(d, { t: 'state', confirmed: false, lang: await this.lang() });
      return;
    }
    if (body.t !== 'req' || typeof body.id !== 'string') return;
    const reply = (status: number, res: unknown) =>
      this.sendTo(d, { t: 'res', id: body.id, status, body: res });
    const error = async (status: number, key: keyof typeof ERRORS) =>
      reply(status, { message: ERRORS[key][await this.lang()] });
    if (!device.confirmed) return error(403, 'toConfirm');
    const method = String(body.method).toUpperCase();
    const path = String(body.path);
    if (!ALLOWED.some(([mm, re]) => mm === method && re.test(path)))
      return error(403, 'notAllowed');
    // Da remoto i task si avviano solo nella cartella di un progetto.
    if (method === 'POST' && path === '/api/runs') {
      const cwd = (body.body as { cwd?: unknown } | undefined)?.cwd;
      const projects = await this.get<Project[]>('/api/projects');
      if (typeof cwd !== 'string' || !projects?.some((p) => folderKey(p.path) === folderKey(cwd)))
        return error(400, 'notProject');
    }
    const res = await this.opts.inject({
      method,
      url: path,
      ...(body.body !== undefined && { payload: body.body }),
    });
    let parsed: unknown = null;
    try {
      parsed = res.body ? JSON.parse(res.body) : null;
    } catch {
      parsed = res.body;
    }
    if (method === 'GET' && /^\/api\/runs\/[\w-]+$/.test(path) && res.status === 200)
      parsed = this.withAgent(trimDetail(parsed) as RunSummary);
    await reply(res.status, parsed);
  }

  /** Modello e impegno del task: quelli scelti, o il modello predefinito di claude lì. */
  private withAgent<T extends RunSummary>(r: T): RemoteRun<T> {
    return {
      ...r,
      model: r.agent?.model ?? this.opts.defaultModel?.(r.cwd) ?? null,
      effort: r.agent?.effort ?? null,
    };
  }

  private async lang(): Promise<Lang> {
    return (await this.opts.lang?.().catch(() => undefined)) ?? 'it';
  }

  private async get<T>(url: string): Promise<T | null> {
    const res = await this.opts.inject({ method: 'GET', url });
    return res.status === 200 ? (JSON.parse(res.body) as T) : null;
  }

  private onAdmin(msg: AdminMessage): void {
    const updatesState = FORWARD[msg.type];
    if (updatesState === undefined || this._status !== 'online') return;
    for (const d of this.online) {
      if (this.opts.store.device(d)?.confirmed) void this.sendTo(d, { t: 'event', msg });
    }
    if (updatesState) this.scheduleState();
  }

  /** Qualcosa è cambiato senza un messaggio alle pagine (es. preferiti): stato da rimandare. */
  refresh(): void {
    if (this._status === 'online') this.scheduleState();
  }

  private scheduleState(): void {
    if (this.stateTimer) return;
    this.stateTimer = setTimeout(() => {
      this.stateTimer = null;
      void this.pushState();
    }, STATE_DEBOUNCE_MS);
    this.stateTimer.unref();
  }

  /** Stato (progetti e task) ai dispositivi confermati: il relay tiene l'ultimo. */
  private async pushState(only?: string[]): Promise<void> {
    if (this._status !== 'online') return;
    const devices = this.opts.store.devices().filter((dev) => !only || only.includes(dev.id));
    if (devices.length === 0) return;
    const [projects, runs, workflows, lang] = await Promise.all([
      this.get<Project[]>('/api/projects'),
      this.get<RunSummary[]>('/api/runs'),
      this.get<WorkflowRecord[]>('/api/workflows'),
      this.lang(),
    ]);
    const state = {
      t: 'state',
      confirmed: true,
      at: new Date().toISOString(),
      lang,
      projects: (projects ?? []).map(({ id, name, path, favorite, agent, workflow }) => ({
        id,
        name,
        path,
        favorite,
        agent,
        workflow,
        defaultModel: this.opts.defaultModel?.(path) ?? null,
      })),
      runs: stateRuns(runs ?? []).map((r) => this.withAgent(r)),
      // Workflow di sviluppo da scegliere nella chat: il primo è il predefinito.
      workflows: (workflows ?? []).filter((w) => w.kind === 'develop').map((w) => w.name),
      // Limiti d'uso e ultimo modello usato (le finestre riservate a un modello valgono per lui).
      limits: this.opts.limits?.() ?? null,
      model: this.opts.defaultModel?.(null) ?? null,
    };
    for (const dev of devices) {
      if (dev.confirmed) await this.sendTo(dev.id, state, true);
      else if (this.online.has(dev.id))
        await this.sendTo(dev.id, { t: 'state', confirmed: false, lang });
    }
  }
}

type RemoteRun<T extends RunSummary = RunSummary> = T & {
  model: string | null;
  effort: string | null;
};

function stateRuns(runs: RunSummary[]): RunSummary[] {
  const open = runs.filter((r) => ['queued', 'running', 'waiting'].includes(r.status));
  const final = runs
    .filter((r) => !open.includes(r))
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
    .slice(0, FINAL_IN_STATE);
  return [...open, ...final].map((r) => ({ ...r, request: r.request.slice(0, 400) }));
}

/**
 * Dettaglio di un task alleggerito per il telefono: ultimi eventi, testi accorciati, e
 * `session` se claude ha avuto almeno un turno (un task diretto chiuso può ripartire da lì).
 */
function trimDetail(detail: unknown): unknown {
  if (!detail || typeof detail !== 'object') return detail;
  const d = detail as { events?: { event: Record<string, unknown> }[] };
  if (!Array.isArray(d.events)) return detail;
  // Gli stati non vanno al telefono: basta sapere se claude ha una sessione da cui ripartire.
  const session = d.events.some(
    (e) =>
      e.event['type'] === 'state' && !!(e.event['state'] as { sessionId?: unknown })?.sessionId,
  );
  const events = d.events
    .filter((e) => e.event['type'] !== 'state')
    .slice(-EVENTS_IN_DETAIL)
    .map((e) => {
      const ev = { ...e.event };
      for (const k of ['text', 'output'])
        if (typeof ev[k] === 'string' && (ev[k] as string).length > 4000)
          ev[k] = `${(ev[k] as string).slice(0, 4000)}…`;
      return { ...e, event: ev };
    });
  return { ...d, events, session };
}

/** Chiave AES-256 in base64url (32 byte). */
function isKey(v: unknown): v is string {
  return (
    typeof v === 'string' && /^[\w-]{43}$/.test(v) && Buffer.from(v, 'base64url').length === 32
  );
}
