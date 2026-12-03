import { describe, expect, it } from 'vitest';
import { safeName } from './store.js';

describe('safeName', () => {
  it('toglie cartelle e caratteri vietati', () => {
    expect(safeName(String.raw`C:\tmp\../foto.png`)).toBe('foto.png');
    expect(safeName('a<b>c:d"e|f?g*.txt')).toBe('a_b_c_d_e_f_g_.txt');
  });

  it('evita nomi vuoti o riservati', () => {
    expect(safeName('')).toBe('file');
    expect(safeName('...')).toBe('file');
    expect(safeName('nota. . ')).toBe('nota');
    expect(safeName('NUL.txt')).toBe('_NUL.txt');
    expect(safeName('con')).toBe('_con');
  });
});
