import { describe, expect, it } from 'vitest';
import {
  isPhrase,
  PHRASE_LIMIT,
  phraseKey,
  prunePhrases,
  suggestPhrase,
  type Phrase,
} from './phrases.js';

const now = new Date('2026-12-11T10:00:00.000Z');
const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000).toISOString();
let n = 0;
const phrase = (text: string, uses: number, age = 0, pinned = false): Phrase => ({
  id: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
  text,
  uses,
  lastUsed: daysAgo(age),
  ...(pinned && { pinned: true }),
});

describe('messaggi frequenti', () => {
  it('rende uguali le varianti di maiuscole, spazi e punteggiatura finale', () => {
    expect(phraseKey('  Fai i  test. ')).toBe('fai i test');
    expect(phraseKey('fai i test!?')).toBe('fai i test');
    expect(phraseKey('...')).toBe('');
  });

  it('tiene solo messaggi brevi su una riga', () => {
    expect(isPhrase('fai i test')).toBe(true);
    expect(isPhrase('riga uno\nriga due')).toBe(false);
    expect(isPhrase('x'.repeat(151))).toBe(false);
    expect(isPhrase(' ! ')).toBe(false);
  });

  it('completa con la voce migliore che comincia come il testo', () => {
    const list = [phrase('Fai i test', 3), phrase('Fai il commit', 5), phrase('fai la review', 1)];
    expect(suggestPhrase('fai i ', list, now)).toBe('test');
    expect(suggestPhrase('Fai i t', list, now)).toBe('est');
    // "fai i" non basta a distinguere: vince la più usata.
    expect(suggestPhrase('fai i', list, now)).toBe('l commit');
    // Usata una volta sola: non si suggerisce.
    expect(suggestPhrase('fai la', list, now)).toBeNull();
    expect(suggestPhrase('f', list, now)).toBeNull();
    expect(suggestPhrase('Fai i test', list, now)).toBeNull();
    expect(suggestPhrase('x\nfai', list, now)).toBeNull();
  });

  it('suggerisce le voci fissate anche se mai usate', () => {
    expect(suggestPhrase('rilascia', [phrase('rilascia la versione', 0, 0, true)], now)).toBe(
      ' la versione',
    );
  });

  it('fa scadere le voci usate una volta e tiene le migliori oltre il limite', () => {
    const old = phrase('vecchia', 1, 40);
    const fresh = phrase('nuova', 1, 2);
    const kept = phrase('frequente', 4, 90);
    const pinned = phrase('fissata', 0, 400, true);
    expect(prunePhrases([old, fresh, kept, pinned], now).map((p) => p.text)).toEqual([
      'fissata',
      'nuova',
      'frequente',
    ]);
    const many = Array.from({ length: PHRASE_LIMIT + 5 }, (_, i) => phrase(`voce ${i}`, i + 2));
    const pruned = prunePhrases([...many, pinned], now);
    expect(pruned).toHaveLength(PHRASE_LIMIT);
    expect(pruned[0]).toBe(pinned);
    expect(pruned.some((p) => p.text === 'voce 0')).toBe(false);
  });
});
