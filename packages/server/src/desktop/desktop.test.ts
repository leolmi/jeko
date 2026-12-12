import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// rmSync spiabile, per simulare un `.old` ancora in uso.
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  return { ...fs, rmSync: vi.fn(fs.rmSync) };
});
import { Lifecycle } from './lifecycle.js';
import { NeutralinoLink, parseNeutralinoInfo } from './neutralino.js';
import { platformFor } from '../../../runner/src/platform/index.js';
import { relaunchShell, shQuote } from '../../../runner/src/platform/posix.js';
import { relaunchScript } from '../../../runner/src/platform/windows.js';
import {
  shortcutScript,
  startupShortcut,
  TRAY_ARGS,
} from '../../../runner/src/platform/windows-autostart.js';
import { compareVersions, packageFor, replaceEntries, Updater } from './updater.js';
import { DesktopWindows, type WindowLink } from './windows.js';

describe('vita del servizio desktop', () => {
  afterEach(() => vi.useRealTimers());

  const setup = (state: { windows: number; active: number }) => {
    vi.useFakeTimers();
    const onIdle = vi.fn();
    const life = new Lifecycle({
      windows: () => state.windows,
      activeRuns: () => state.active,
      onIdle,
      intervalMs: 100,
    });
    return { life, onIdle };
  };

  it('non esce finché la finestra non si è mai aperta', () => {
    const { onIdle } = setup({ windows: 0, active: 0 });
    vi.advanceTimersByTime(1000);
    expect(onIdle).not.toHaveBeenCalled();
  });

  it('chiusa la finestra, aspetta la fine dei task attivi', () => {
    const state = { windows: 1, active: 1 };
    const { onIdle } = setup(state);
    vi.advanceTimersByTime(200);
    state.windows = 0;
    vi.advanceTimersByTime(1000);
    expect(onIdle).not.toHaveBeenCalled();
    state.active = 0; // finito, o fermo a un gate
    vi.advanceTimersByTime(250);
    expect(onIdle).toHaveBeenCalledOnce();
  });

  it('una pagina che si ricarica non lo fa uscire', () => {
    const state = { windows: 1, active: 0 };
    const { onIdle } = setup(state);
    vi.advanceTimersByTime(100);
    state.windows = 0;
    vi.advanceTimersByTime(100);
    state.windows = 1;
    vi.advanceTimersByTime(500);
    expect(onIdle).not.toHaveBeenCalled();
  });

  it('esce subito se Neutralino si chiude prima della finestra', () => {
    const { life, onIdle } = setup({ windows: 0, active: 0 });
    life.arm();
    vi.advanceTimersByTime(250);
    expect(onIdle).toHaveBeenCalledOnce();
  });
});

describe('aggiornamento', () => {
  it('confronta le versioni', () => {
    expect(compareVersions('0.10.0', '0.9.9')).toBeGreaterThan(0);
    expect(compareVersions('v1.2', '1.2.0')).toBe(0);
    expect(compareVersions('1.0.0', '1.0.1')).toBeLessThan(0);
  });

  it('sostituisce file e cartelle, tenendo i vecchi come .old', () => {
    const app = mkdtempSync(join(tmpdir(), 'jeko-app-'));
    const pkg = mkdtempSync(join(tmpdir(), 'jeko-pkg-'));
    writeFileSync(join(app, 'jeko.exe'), 'vecchio');
    mkdirSync(join(app, 'server', 'admin'), { recursive: true });
    writeFileSync(join(app, 'server', 'admin', 'main-old.js'), 'x');
    writeFileSync(join(pkg, 'jeko.exe'), 'nuovo');
    mkdirSync(join(pkg, 'server', 'admin'), { recursive: true });
    writeFileSync(join(pkg, 'server', 'jeko.js'), 'servizio');
    writeFileSync(join(pkg, 'server', 'admin', 'main-new.js'), 'y');

    replaceEntries(app, pkg, ['jeko.exe', 'resources.neu', 'server']);
    expect(readFileSync(join(app, 'jeko.exe'), 'utf8')).toBe('nuovo');
    expect(readFileSync(join(app, 'jeko.exe.old'), 'utf8')).toBe('vecchio');
    expect(existsSync(join(app, 'server', 'admin', 'main-old.js'))).toBe(false);
    expect(existsSync(join(app, 'server', 'admin', 'main-new.js'))).toBe(true);
    expect(existsSync(join(app, 'resources.neu'))).toBe(false);

    new Updater({ version: '1', appDir: app, repo: 'x/y', log: console }).cleanup();
    expect(existsSync(join(app, 'jeko.exe.old'))).toBe(false);
    expect(existsSync(join(app, 'server.old'))).toBe(false);
  });

  it('se il .old di prima non si cancella, lo sposta e va avanti', () => {
    const app = mkdtempSync(join(tmpdir(), 'jeko-app-'));
    const pkg = mkdtempSync(join(tmpdir(), 'jeko-pkg-'));
    writeFileSync(join(app, 'jeko.exe'), 'attuale');
    writeFileSync(join(pkg, 'jeko.exe'), 'nuovo');
    writeFileSync(join(app, 'jeko.exe.old'), 'ancora aperto');
    vi.mocked(rmSync).mockImplementationOnce(() => {
      throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
    });
    replaceEntries(app, pkg, ['jeko.exe']);
    expect(readFileSync(join(app, 'jeko.exe'), 'utf8')).toBe('nuovo');
    expect(readFileSync(join(app, 'jeko.exe.old'), 'utf8')).toBe('attuale');
    expect(readdirSync(app).filter((n) => /^jeko\.exe\.\d+\.old$/.test(n))).toHaveLength(1);
  });

  it('trova la release più nuova dal manifest', async () => {
    const fake = (async (url: string) => {
      if (url.includes('/releases/latest'))
        return Response.json({
          body: 'note',
          assets: [
            { name: 'manifest.json', browser_download_url: 'https://x/manifest.json' },
            { name: 'jeko-0.2.0-win-x64.zip', browser_download_url: 'https://x/zip' },
          ],
        });
      return Response.json({
        version: '0.2.0',
        package: { name: 'jeko-0.2.0-win-x64.zip', size: 1, sha256: 'x' },
      });
    }) as typeof fetch;
    const u = new Updater({
      version: '0.1.0',
      appDir: null,
      repo: 'x/y',
      log: console,
      fetch: fake,
      platform: platformFor('win32'),
    });
    expect(await u.check()).toMatchObject({
      current: '0.1.0',
      latest: '0.2.0',
      available: true,
      blocked: 'source',
      notes: 'note',
    });
    await expect(u.install()).rejects.toThrow();
  });

  it('sceglie il pacchetto del sistema, con quello Windows delle versioni vecchie', () => {
    const p = (name: string) => ({ name, size: 1, sha256: 'x' });
    const old = { version: '0.2.2', package: p('win.zip') };
    const all = { version: '0.3.0', package: p('win.zip'), packages: { 'linux-x64': p('l.tgz') } };
    expect(packageFor(old, platformFor('win32').packageKey)?.name).toBe('win.zip');
    expect(packageFor(old, platformFor('linux', 'x64').packageKey)).toBeUndefined();
    expect(packageFor(all, platformFor('linux', 'x64').packageKey)?.name).toBe('l.tgz');
    expect(packageFor(all, platformFor('linux', 'ia32').packageKey)).toBeUndefined();
    expect(platformFor('darwin', 'arm64').packageKey).toBe('mac-universal');
  });

  it("legge i dati dell'estensione Neutralino", () => {
    expect(
      parseNeutralinoInfo(
        '{"nlPort":"5000","nlToken":"t","nlConnectToken":"c","nlExtensionId":"e"}',
      ),
    ).toEqual({ nlPort: '5000', nlToken: 't', nlConnectToken: 'c', nlExtensionId: 'e' });
    expect(parseNeutralinoInfo('{}')).toBeNull();
    expect(parseNeutralinoInfo('boh')).toBeNull();
  });
});

describe('riavvio dopo l’aggiornamento', () => {
  it('aspetta il servizio e riapre jeko.exe, con gli apici dei percorsi raddoppiati', () => {
    const dir = join('app', "d'Leo");
    const script = relaunchScript(42, dir);
    const q = (v: string) => `'${v.replaceAll("'", "''")}'`;
    expect(script).toContain('Wait-Process -Id 42 ');
    expect(script).toContain(
      `Start-Process -FilePath ${q(join(dir, 'jeko.exe'))} -WorkingDirectory ${q(dir)}`,
    );
    expect(script).toContain("d''Leo");
    expect(script).not.toContain('-ArgumentList');
    // Prima di riaprire chiude i jeko.exe rimasti della stessa cartella.
    const stop = script.indexOf('Stop-Process');
    expect(stop).toBeGreaterThan(0);
    expect(stop).toBeLessThan(script.indexOf('Start-Process'));
    expect(script).toContain(`StartsWith(${q(`${dir}\\`.toLowerCase())})`);
  });

  it('con l’avvio con Windows riapre jeko.exe con gli argomenti della tray', () => {
    const script = relaunchScript(42, 'app', TRAY_ARGS);
    expect(script).toContain(
      "-ArgumentList '--window-hidden=true','--window-exit-process-on-close=false'",
    );
  });

  it('su Linux e macOS aspetta il servizio con kill -0 e riapre jeko', () => {
    const script = relaunchShell(42, "/home/leo/d'app/jeko");
    expect(script).toContain('kill -0 42');
    expect(script).toContain(`exec ${shQuote("/home/leo/d'app/jeko")}`);
    expect(shQuote("d'app")).toBe(String.raw`'d'\''app'`);
  });
});

describe('avvio con Windows', () => {
  it('mette il collegamento nella cartella Esecuzione automatica', () => {
    expect(startupShortcut({ APPDATA: 'roaming' })).toBe(
      join('roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'Jeko.lnk'),
    );
  });

  it('il collegamento apre jeko.exe nascosto nella tray, dalla sua cartella', () => {
    const dir = join('app', "d'Leo");
    const script = shortcutScript('x.lnk', dir);
    expect(script).toContain(`$s.TargetPath = '${join(dir, 'jeko.exe').replaceAll("'", "''")}'`);
    expect(script).toContain(`$s.WorkingDirectory = '${dir.replaceAll("'", "''")}'`);
    expect(script).toContain(
      "$s.Arguments = '--window-hidden=true --window-exit-process-on-close=false'",
    );
  });
});

describe('finestre dell’app e tray', () => {
  const info = { nlPort: '1', nlToken: 't', nlConnectToken: 'c', nlExtensionId: 'e' };

  const fakeLink = () => {
    const events: ((e: string, d: unknown) => void)[] = [];
    const closes: (() => void)[] = [];
    const link = {
      connect: vi.fn(),
      onClose: (h: () => void) => void closes.push(h),
      onEvent: (h: (e: string, d: unknown) => void) => void events.push(h),
      call: vi.fn(async () => ({ success: true })),
      show: vi.fn(),
      hide: vi.fn(),
      visible: vi.fn(async () => true as boolean | null),
      exit: vi.fn(),
      emit: (e: string, d?: unknown) => events.forEach((h) => h(e, d)),
      close: () => closes.forEach((h) => h()),
    };
    return link satisfies WindowLink;
  };

  const setup = (tray: boolean) => {
    const links: ReturnType<typeof fakeLink>[] = [];
    const onClosed = vi.fn();
    const wins = new DesktopWindows({
      create: () => {
        const l = fakeLink();
        links.push(l);
        return l;
      },
      tray: () => tray,
      texts: async () => ({ open: 'Apri Jeko', quit: 'Esci' }),
      onClosed,
    });
    return { wins, links, onClosed };
  };

  it('con l’avvio con Windows mette l’icona nella tray', async () => {
    const { wins, links } = setup(true);
    wins.attach(info);
    await vi.waitFor(() => expect(links[0]!.call).toHaveBeenCalled());
    expect(links[0]!.call).toHaveBeenCalledWith('os.setTray', {
      icon: '/desktop/icon.png',
      menuItems: [
        { id: 'open', text: 'Apri Jeko' },
        { id: 'quit', text: 'Esci' },
      ],
    });
  });

  it('senza avvio con Windows niente tray e più finestre', () => {
    const { wins, links } = setup(false);
    wins.attach(info);
    wins.attach(info);
    expect(wins.count).toBe(2);
    expect(links[0]!.call).not.toHaveBeenCalled();
    expect(links[1]!.exit).not.toHaveBeenCalled();
  });

  it('con l’avvio con Windows una sola finestra: riapre quella che c’è', () => {
    const { wins, links } = setup(true);
    wins.attach(info);
    wins.attach(info);
    expect(links[0]!.show).toHaveBeenCalled();
    expect(links[1]!.exit).toHaveBeenCalled();
  });

  it('alla chiusura nasconde; dalla tray riapre o esce', () => {
    const { wins, links, onClosed } = setup(true);
    wins.attach(info);
    const l = links[0]!;
    l.emit('windowClose');
    expect(l.hide).toHaveBeenCalled();
    l.emit('trayMenuItemClicked', { id: 'open', text: 'Apri Jeko' });
    expect(l.show).toHaveBeenCalled();
    l.emit('trayMenuItemClicked', { id: 'quit', text: 'Esci' });
    expect(l.exit).toHaveBeenCalled();
    l.close();
    expect(wins.count).toBe(0);
    expect(onClosed).toHaveBeenCalled();
  });

  it('chiude la finestra anche se la connessione è ancora in apertura', () => {
    const sent: string[] = [];
    let open: (() => void) | undefined;
    class FakeWs {
      static OPEN = 1;
      readyState = 0;
      addEventListener(type: string, h: () => void) {
        if (type === 'open')
          open = () => {
            this.readyState = 1;
            h();
          };
      }
      send(msg: string) {
        sent.push(msg);
      }
    }
    vi.stubGlobal('WebSocket', FakeWs);
    try {
      const link = new NeutralinoLink(info, { warn: () => {} });
      link.connect();
      link.exit();
      expect(sent).toEqual([]);
      open!();
      expect(sent.map((m) => (JSON.parse(m) as { method: string }).method)).toEqual(['app.exit']);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('visibile se almeno una finestra lo è, o se non risponde', async () => {
    const { wins, links } = setup(false);
    wins.attach(info);
    links[0]!.visible.mockResolvedValue(false);
    expect(await wins.anyVisible()).toBe(false);
    links[0]!.visible.mockResolvedValue(null);
    expect(await wins.anyVisible()).toBe(true);
  });
});
