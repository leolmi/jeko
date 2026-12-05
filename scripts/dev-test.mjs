#!/usr/bin/env node
// Ambiente di prova accanto all'app installata: altra porta, altra pipe del runner, altri dati.
// Avvia il servizio (tsx watch) e la web-app (ng serve) con il proxy verso quel servizio.
//
//   npm run dev:test            servizio su 4320, web-app su http://localhost:4220
//   JEKO_TEST_PORT=4330 JEKO_TEST_ADMIN_PORT=4230 npm run dev:test
//
// I dati di prova stanno in `<dati utente>/jeko-test` (es. %LOCALAPPDATA%\jeko-test).
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.JEKO_TEST_PORT ?? 4320);
const adminPort = Number(process.env.JEKO_TEST_ADMIN_PORT ?? 4220);
const win = process.platform === 'win32';
const dataHome = win
  ? (process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'))
  : (process.env.XDG_DATA_HOME ?? join(homedir(), '.local', 'share'));
const base = join(dataHome, 'jeko-test');

/** La porta è libera su 127.0.0.1? */
const free = (p) =>
  new Promise((resolve) => {
    const s = createServer()
      .once('error', () => resolve(false))
      .once('listening', () => s.close(() => resolve(true)))
      .listen(p, '127.0.0.1');
  });

for (const p of [port, adminPort]) {
  if (!(await free(p))) {
    console.error(
      `Porta ${p} occupata: l'ambiente di prova è già acceso? (JEKO_TEST_PORT / JEKO_TEST_ADMIN_PORT)`,
    );
    process.exit(1);
  }
}

const env = {
  ...process.env,
  JEKO_PORT: String(port),
  JEKO_RUNNER_PIPE: 'jeko-runner-test',
  JEKO_DATA_DIR: join(base, 'data'),
  JEKO_RUNNER_DATA: join(base, 'runner'),
};
// Il servizio di prova non è l'app desktop: niente finestra né aggiornamenti.
delete env.JEKO_NL;

// Proxy della web-app verso il servizio di prova (`.tmp/` è ignorata da git).
const proxy = join(root, '.tmp', 'proxy.test.json');
mkdirSync(dirname(proxy), { recursive: true });
const target = `http://127.0.0.1:${port}`;
writeFileSync(
  proxy,
  JSON.stringify(
    {
      '/api': { target, secure: false },
      '/ws': { target, secure: false, ws: true },
    },
    null,
    2,
  ),
);

// Su Windows npm è un .cmd e va lanciato dalla shell: una riga sola (gli argomenti sono nostri).
const npm = (args, opts = {}) =>
  win
    ? spawn(`npm ${args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ')}`, {
        cwd: root,
        env,
        stdio: 'inherit',
        shell: true,
        ...opts,
      })
    : spawn('npm', args, { cwd: root, env, stdio: 'inherit', ...opts });

console.log(`Build di @jeko/shared…`);
const build = spawnSync(
  win ? 'npm run build -w @jeko/shared' : 'npm',
  win ? [] : ['run', 'build', '-w', '@jeko/shared'],
  {
    cwd: root,
    stdio: 'inherit',
    shell: win,
  },
);
if (build.status !== 0) process.exit(build.status ?? 1);

console.log(`\nAmbiente di prova: dati in ${base}`);
console.log(`  servizio  ${target}`);
console.log(`  web-app   http://localhost:${adminPort}\n`);

const children = [
  npm(['run', 'dev', '-w', '@jeko/server']),
  npm(['start', '-w', '@jeko/admin', '--', '--port', String(adminPort), '--proxy-config', proxy]),
];

let closing = false;
const stop = (code = 0) => {
  if (closing) return;
  closing = true;
  for (const c of children) {
    if (c.exitCode !== null || !c.pid) continue;
    // Su Windows npm passa da cmd: si chiude l'albero intero.
    if (win) spawnSync('taskkill', ['/pid', String(c.pid), '/t', '/f'], { stdio: 'ignore' });
    else c.kill('SIGTERM');
  }
  process.exit(code);
};
for (const c of children) c.on('exit', (code) => stop(code ?? 0));
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
