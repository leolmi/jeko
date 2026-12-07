import { DIRECT_FOLLOW_UP, type RunDetail, type RunSummary } from '@jeko/shared';
import { chatChain, essentialItems, pendingPrompt } from './essential-items';

const T = (s: number) => new Date(Date.UTC(2026, 0, 1, 10, 0, s)).toISOString();
const ID = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

const summary = (id: string, extra: Partial<RunSummary> = {}): RunSummary => ({
  id,
  workflow: 'diretto',
  version: 1,
  request: 'jeko',
  mode: 'checkpoint',
  status: 'waiting',
  error: null,
  cwd: null,
  usage: null,
  path: [],
  chat: true,
  createdAt: T(0),
  updatedAt: T(0),
  ...extra,
});

const detail = (extra: Partial<RunDetail> = {}): RunDetail => ({
  ...summary(ID(1)),
  events: [
    {
      seq: 1,
      at: T(1),
      event: { runId: ID(1), type: 'step.started', stepId: 'diretto', index: 0, title: 'Chat' },
    },
    {
      seq: 2,
      at: T(2),
      event: { runId: ID(1), type: 'step.finished', stepId: 'diretto', ok: true, output: 'Ok' },
    },
    {
      seq: 3,
      at: T(2),
      event: { runId: ID(1), type: 'agent.activity', stepId: 'diretto', kind: 'text', text: 'x' },
    },
  ],
  prompts: [
    {
      id: ID(9),
      runId: ID(1),
      prompt: { kind: 'ask', stepId: DIRECT_FOLLOW_UP, question: 'Altro?', required: false },
      answer: null,
      status: 'pending',
      createdAt: T(3),
    },
  ],
  ...extra,
});

describe('chatChain', () => {
  it('segue i passaggi di lavoro dalla radice', () => {
    const runs = [
      summary(ID(2), { parent: ID(1) }),
      summary(ID(1), { next: ID(2) }),
      summary(ID(3)),
    ];
    expect(chatChain(ID(1), runs).map((r) => r.id)).toEqual([ID(1), ID(2)]);
  });

  it('senza radice o con la radice eliminata è vuota', () => {
    expect(chatChain(null, [summary(ID(1))])).toEqual([]);
    expect(chatChain(ID(4), [summary(ID(1))])).toEqual([]);
  });

  it('una nuova sessione azzera la chat: si vede da lì in poi', () => {
    const runs = [
      summary(ID(1), { next: ID(2) }),
      summary(ID(2), { parent: ID(1), next: ID(3) }),
      summary(ID(3), { parent: ID(2), blank: true }),
    ];
    expect(chatChain(ID(1), runs).map((r) => r.id)).toEqual([ID(3)]);
  });

  it('non gira in tondo', () => {
    const runs = [summary(ID(1), { next: ID(2) }), summary(ID(2), { next: ID(1) })];
    expect(chatChain(ID(1), runs)).toHaveLength(2);
  });
});

describe('essentialItems', () => {
  it('mostra il messaggio e la risposta, non i passi né il seguito', () => {
    const items = essentialItems(detail(), 'jeko');
    expect(items.map((i) => i.kind)).toEqual(['user', 'agent']);
  });

  it('il messaggio porta gli allegati e il task a cui appartengono', () => {
    const file = { id: ID(7), kind: 'copy' as const, name: 'foto.png', path: 'C:/x/foto.png' };
    const [first] = essentialItems(detail({ attachments: [file] }), 'jeko');
    expect(first).toMatchObject({ kind: 'user', runId: ID(1), attachments: [file] });
  });

  it('la richiesta di un task nato da un passaggio diventa il cambio di progetto', () => {
    const items = essentialItems(detail({ parent: ID(5) }), 'jeko');
    expect(items[0]).toEqual({
      kind: 'switch',
      key: `${ID(1)}:request`,
      runId: ID(1),
      project: 'jeko',
    });
  });

  it('mostra l’errore di un task fallito', () => {
    const run = detail({ status: 'failed' });
    run.events.push({
      seq: 4,
      at: T(4),
      event: { runId: ID(1), type: 'run.finished', status: 'failed', error: 'rotto' },
    });
    expect(essentialItems(run, 'jeko').at(-1)).toMatchObject({ kind: 'error', text: 'rotto' });
  });
});

describe('pendingPrompt', () => {
  it('la domanda di claude viene prima del seguito', () => {
    const run = detail();
    run.prompts.push({
      id: ID(8),
      runId: ID(1),
      prompt: { kind: 'ask', stepId: 'diretto', question: 'Quale?', required: false },
      answer: null,
      status: 'pending',
      createdAt: T(4),
    });
    expect(pendingPrompt(run)?.id).toBe(ID(8));
  });

  it('nessuna a task chiuso', () => {
    expect(pendingPrompt(detail({ status: 'done' }))).toBeNull();
  });
});
