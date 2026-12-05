import { describe, expect, it } from 'vitest';
import { nextPhrase, workingPhrases } from './working-phrase';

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
