import type { NeutralinoInfo } from './neutralino.js';

/** Quello che serve di una finestra Neutralino collegata (`NeutralinoLink`). */
export interface WindowLink {
  connect(): void;
  onClose(handler: () => void): void;
  onEvent(handler: (event: string, data: unknown) => void): void;
  call(method: string, data?: unknown): Promise<unknown>;
  show(): void;
  hide(): void;
  visible(): Promise<boolean | null>;
  exit(): void;
}

export interface TrayTexts {
  open: string;
  quit: string;
}

export interface DesktopWindowsOptions {
  create: (info: NeutralinoInfo) => WindowLink;
  /** L'avvio con Windows è attivo: icona nella tray e una sola finestra. */
  tray: () => boolean;
  texts: () => Promise<TrayTexts>;
  /** Una finestra si è chiusa. */
  onClosed: () => void;
}

/** Icona della tray: nelle risorse di Neutralino (`resources.neu`). */
const TRAY_ICON = '/desktop/icon.png';

/**
 * Le finestre dell'app collegate al servizio. Con l'avvio con Windows ognuna ha l'icona nella
 * tray (Apri, Esci), la finestra nascosta si riapre da lì e se ne tiene una sola: aprendo
 * l'app un'altra volta si mostra quella che c'è e la nuova si chiude.
 * Nascondere alla chiusura vale solo per la finestra lanciata con
 * `--window-exit-process-on-close=false`: le altre escono da sole e l'evento non conta.
 */
export class DesktopWindows {
  private readonly links = new Set<WindowLink>();

  constructor(private readonly opts: DesktopWindowsOptions) {}

  get count(): number {
    return this.links.size;
  }

  attach(info: NeutralinoInfo): void {
    const link = this.opts.create(info);
    const existing = [...this.links];
    this.links.add(link);
    link.onClose(() => {
      this.links.delete(link);
      this.opts.onClosed();
    });
    link.onEvent((event, data) => {
      if (event === 'windowClose') link.hide();
      else if (event === 'trayMenuItemClicked') {
        const id = (data as { id?: string } | null)?.id;
        if (id === 'open') link.show();
        else if (id === 'quit') this.exitAll();
      }
    });
    link.connect();
    if (!this.opts.tray()) return;
    if (existing.length) {
      existing[0]!.show();
      link.exit();
    } else void this.setTray(link);
  }

  /** Avvio con Windows appena acceso: l'icona nella tray anche sulle finestre già aperte. */
  enableTray(): void {
    for (const link of this.links) void this.setTray(link);
  }

  exitAll(): void {
    for (const link of this.links) link.exit();
  }

  /** Almeno una finestra è visibile (nel dubbio sì). */
  async anyVisible(): Promise<boolean> {
    const all = await Promise.all([...this.links].map((l) => l.visible()));
    return all.length === 0 || all.some((v) => v !== false);
  }

  private async setTray(link: WindowLink): Promise<void> {
    // Un errore qui non deve far cadere il servizio: si rinuncia alla lingua delle voci.
    const t = await this.opts.texts().catch(() => ({ open: 'Apri Jeko', quit: 'Esci' }));
    await link.call('os.setTray', {
      icon: TRAY_ICON,
      menuItems: [
        { id: 'open', text: t.open },
        { id: 'quit', text: t.quit },
      ],
    });
  }
}
