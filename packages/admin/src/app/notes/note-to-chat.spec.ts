import type { RunSummary } from '@jeko/shared';
import { noteChatPlan } from './note-to-chat';

const ID = '00000000-0000-4000-8000-000000000001';
const run = (status: RunSummary['status']): RunSummary => ({
  id: ID,
  workflow: 'diretto',
  version: 1,
  request: 'jeko',
  mode: 'checkpoint',
  status,
  error: null,
  cwd: null,
  usage: null,
  path: [],
  chat: true,
  createdAt: '2026-01-01T10:00:00.000Z',
  updatedAt: '2026-01-01T10:00:00.000Z',
});

describe('noteChatPlan', () => {
  it('senza chat o con la chat chiusa ne apre una nuova', () => {
    expect(noteChatPlan(undefined, null, 'p1')).toEqual({ kind: 'new' });
    expect(noteChatPlan(run('done'), 'p1', 'p1')).toEqual({ kind: 'new' });
  });

  it('con la chat al lavoro sullo stesso progetto mette la nota in coda', () => {
    expect(noteChatPlan(run('running'), 'p1', 'p1')).toEqual({ kind: 'queue', runId: ID });
    expect(noteChatPlan(run('waiting'), 'p1', 'p1')).toEqual({ kind: 'queue', runId: ID });
  });

  it('con la chat su un altro progetto, o su nessuno, la sostituisce', () => {
    expect(noteChatPlan(run('running'), 'p2', 'p1')).toEqual({ kind: 'replace', runId: ID });
    expect(noteChatPlan(run('running'), null, 'p1')).toEqual({ kind: 'replace', runId: ID });
    expect(noteChatPlan(run('running'), null, null)).toEqual({ kind: 'replace', runId: ID });
  });
});
