import { describe, expect, it } from 'vitest';
import type { RunDetail } from '@jeko/shared';
import { currentDoing, nextPhrase, workingPhrases } from './working-phrase';

describe('frasi di attesa della chat', () => {
  it('separa le frasi con |', () => {
    expect(workingPhrases('ci penso… | sto ragionando…|')).toEqual([
      'ci penso…',
      'sto ragionando…',
    ]);
    expect(workingPhrases('Al lavoro…')).toEqual(['Al lavoro…']);
  });

  it('sceglie a caso una frase diversa dalla precedente', () => {
    for (const r of [0, 0.3, 0.6, 0.99])
      for (let prev = 0; prev < 4; prev++) {
        const i = nextPhrase(4, prev, () => r);
        expect(i).not.toBe(prev);
        expect(i).toBeGreaterThanOrEqual(0);
        expect(i).toBeLessThan(4);
      }
    expect(nextPhrase(4, -1, () => 0.99)).toBe(3);
    expect(nextPhrase(1, 0)).toBe(0);
  });
});

describe('azione in corso di claude', () => {
  type Ev = Record<string, unknown>;
  const run = (...events: Ev[]) =>
    ({
      events: events.map((event, seq) => ({ seq, at: '', event: { runId: 'r', ...event } })),
    }) as unknown as RunDetail;
  const started = { type: 'step.started', stepId: 's' };
  const tool = (name: string, text: string) => ({
    type: 'agent.activity',
    stepId: 's',
    kind: 'tool',
    tool: name,
    text,
  });

  it("dice l'ultimo strumento usato, coi file per nome", () => {
    expect(currentDoing(run(started, tool('Read', 'C:\\a\\src\\app.ts')))).toEqual({
      key: 'chat.doing.read',
      what: 'app.ts',
      tool: 'Read',
    });
    expect(currentDoing(run(started, tool('Bash', 'npm test')))?.what).toBe('npm test');
    expect(currentDoing(run(started, tool('mcp__jeko__open_with', 'x')))).toEqual({
      key: 'chat.doing.tool',
      what: 'x',
      tool: 'open_with',
    });
  });

  it('nessuna azione dopo un testo, a passo chiuso o senza oggetto', () => {
    const text = { type: 'agent.activity', stepId: 's', kind: 'text', text: 'ok' };
    expect(currentDoing(run(started, tool('Read', 'a.ts'), text))).toBeNull();
    expect(
      currentDoing(run(started, tool('Read', 'a.ts'), { type: 'step.finished', stepId: 's' })),
    ).toBeNull();
    expect(currentDoing(run(started, tool('Grep', '')))).toBeNull();
    expect(currentDoing(run(started, tool('TodoWrite', '')))?.key).toBe('chat.doing.todo');
    expect(currentDoing(null)).toBeNull();
  });
});
