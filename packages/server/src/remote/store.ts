import { join } from 'node:path';
import { readJson, writeJson } from '../data/files.js';
import { newId, newKey } from './seal.js';

/** Quanto vale un link di collegamento: entro questo tempo va aperto e confermato sul PC. */
export const PAIRING_TTL_MS = 15 * 60_000;

export interface RemoteDevice {
  id: string;
  /**
   * Chiave AES del dispositivo (base64url): prima quella del QR, poi (`bound`) quella che il
   * dispositivo ha generato da sé al primo collegamento.
   */
  key: string;
  /**
   * Il dispositivo ha sostituito la chiave del QR con la sua: il link non vale più. Assente nei
   * dispositivi collegati prima: la sostituiscono al prossimo collegamento.
   */
  bound?: boolean;
  /** Chiave del QR, sostituita: solo per dire a chi riapre il link che è già stato usato. */
  retired?: string;
  /** Nome dato dal dispositivo al primo collegamento. */
  name: string | null;
  createdAt: string;
  /** Confermato sul PC: solo allora vede i dati e può fare richieste. */
  confirmed: boolean;
  seenAt: string | null;
}

interface RemoteFile {
  enabled: boolean;
  relayUrl: string;
  /** Segreto del relay (`RELAY_SECRET`) per aprire il canale la prima volta; '' = nessuno. */
  secret?: string;
  /** Relay su questo PC: Jeko lo avvia da sé, col segreto `localSecret` (generato qui). */
  localRelay?: boolean;
  localSecret?: string;
  /** Canale sul relay e token che lo apre: si generano una volta. */
  channel: string;
  token: string;
  devices: RemoteDevice[];
}

/** Dispositivo come lo vede la pagina admin: senza chiave. */
export type PublicDevice = Omit<RemoteDevice, 'key' | 'retired' | 'bound'> & {
  expiresAt: string | null;
};

/** Accesso remoto: relay, canale e dispositivi collegati (`remote.json`). */
export class RemoteStore {
  private readonly file: string;
  private data: RemoteFile;

  constructor(dataDir: string) {
    this.file = join(dataDir, 'remote.json');
    this.data = readJson<RemoteFile>(this.file, {
      enabled: false,
      relayUrl: '',
      channel: newId(),
      token: newId(32),
      devices: [],
    });
  }

  get enabled(): boolean {
    return this.data.enabled && this.data.relayUrl !== '';
  }
  get relayUrl(): string {
    return this.data.relayUrl;
  }
  get localRelay(): boolean {
    return this.data.localRelay === true;
  }
  /** Segreto scritto nelle opzioni (per un relay esterno). */
  get ownSecret(): string {
    return this.data.secret ?? '';
  }
  /** Segreto con cui aprire il canale: quello del relay locale, se è quello in uso. */
  get secret(): string {
    return this.localRelay ? this.localSecret : this.ownSecret;
  }
  /** Segreto del relay locale: si genera la prima volta che serve. */
  get localSecret(): string {
    if (!this.data.localSecret) {
      this.data = { ...this.data, localSecret: newId(32) };
      this.save();
    }
    return this.data.localSecret!;
  }
  get channel(): string {
    return this.data.channel;
  }
  get token(): string {
    return this.data.token;
  }

  /** `secret` o `localRelay` assenti: restano quelli di prima. */
  configure(enabled: boolean, relayUrl: string, secret?: string, localRelay?: boolean): void {
    this.data = {
      ...this.data,
      enabled,
      relayUrl: relayUrl.trim().replace(/\/+$/, ''),
      ...(secret !== undefined && { secret: secret.trim() }),
      ...(localRelay !== undefined && { localRelay }),
    };
    this.save();
  }

  /** Dispositivi validi: i non confermati scadono dopo `PAIRING_TTL_MS`. */
  devices(now = Date.now()): RemoteDevice[] {
    const alive = this.data.devices.filter((d) => d.confirmed || !expired(d, now));
    if (alive.length !== this.data.devices.length) {
      this.data = { ...this.data, devices: alive };
      this.save();
    }
    return alive;
  }

  device(id: string): RemoteDevice | undefined {
    return this.devices().find((d) => d.id === id);
  }

  publicDevices(): PublicDevice[] {
    return this.devices().map(({ key: _, retired: __, bound: ___, ...d }) => ({
      ...d,
      expiresAt: d.confirmed
        ? null
        : new Date(Date.parse(d.createdAt) + PAIRING_TTL_MS).toISOString(),
    }));
  }

  pair(): RemoteDevice {
    const device: RemoteDevice = {
      id: newId(),
      key: newKey(),
      name: null,
      createdAt: new Date().toISOString(),
      confirmed: false,
      seenAt: null,
      bound: false,
    };
    this.data = { ...this.data, devices: [...this.devices(), device] };
    this.save();
    return device;
  }

  update(id: string, patch: Partial<Pick<RemoteDevice, 'name' | 'confirmed' | 'seenAt'>>): boolean {
    if (!this.device(id)) return false;
    this.data = {
      ...this.data,
      devices: this.data.devices.map((d) => (d.id === id ? { ...d, ...patch } : d)),
    };
    this.save();
    return true;
  }

  /** Il dispositivo sostituisce la chiave del QR con la sua: il link non vale più. */
  bind(id: string, key: string): boolean {
    const device = this.device(id);
    if (!device || device.bound) return false;
    this.data = {
      ...this.data,
      devices: this.data.devices.map((d) =>
        d.id === id ? { ...d, key, bound: true, retired: d.key } : d,
      ),
    };
    this.save();
    return true;
  }

  remove(id: string): boolean {
    const before = this.data.devices.length;
    this.data = { ...this.data, devices: this.data.devices.filter((d) => d.id !== id) };
    this.save();
    return this.data.devices.length < before;
  }

  /** Link del QR: la chiave sta dopo `#`, che il browser non manda al relay. */
  link(device: RemoteDevice): string {
    const q = new URLSearchParams({ c: this.data.channel, d: device.id, k: device.key });
    return `${this.data.relayUrl}/#${q.toString()}`;
  }

  private save(): void {
    writeJson(this.file, this.data);
  }
}

function expired(d: RemoteDevice, now: number): boolean {
  return now - Date.parse(d.createdAt) > PAIRING_TTL_MS;
}
