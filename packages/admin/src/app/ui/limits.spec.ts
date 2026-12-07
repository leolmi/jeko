import type { UsageLimits } from '@jeko/shared';
import {
  elapsed,
  limitColor,
  peakNow,
  percent,
  remaining,
  sessionElapsed,
  usedNow,
} from './limits';

const now = Date.parse('2026-12-03T10:00:00Z');
const limits: UsageLimits = {
  agent: 'claude',
  at: '2026-12-03T09:00:00Z',
  windows: [
    { id: 'five_hour', utilization: 0.9, resetsAt: '2026-12-03T09:30:00Z' },
    { id: 'seven_day', utilization: 0.4, resetsAt: '2026-12-08T09:00:00Z' },
  ],
};

describe('limiti d’uso', () => {
  it('una finestra già azzerata conta 0', () => {
    expect(usedNow(limits.windows[0]!, now)).toBe(0);
    expect(usedNow(limits.windows[1]!, now)).toBe(0.4);
  });

  it('la barra segue la finestra più piena adesso', () => {
    expect(peakNow(limits, 'claude-opus-5-5', now)?.id).toBe('seven_day');
    expect(peakNow(null, null, now)).toBeNull();
  });

  it('tempo trascorso della finestra', () => {
    const w = { id: 'five_hour', utilization: 0.5, resetsAt: '2026-12-03T11:15:00Z' };
    expect(elapsed(w, now)).toBe(0.75);
    expect(elapsed({ ...w, resetsAt: '2026-12-03T09:00:00Z' }, now)).toBe(1);
    expect(elapsed({ ...w, id: 'boh' }, now)).toBeNull();
    expect(elapsed({ id: 'seven_day', utilization: 0 }, now)).toBeNull();
  });

  it('a che punto si è della sessione di 5 ore', () => {
    const s = { id: 'five_hour', utilization: 0.2, resetsAt: '2026-12-03T11:15:00Z' };
    const week = limits.windows[1]!;
    expect(sessionElapsed([week, s], now)).toBe(0.75);
    expect(sessionElapsed(limits.windows, now)).toBeNull(); // sessione già finita
    expect(sessionElapsed([week], now)).toBeNull();
  });

  it('tempo che manca, compatto', () => {
    const u = { d: 'g', h: 'h', m: 'min' };
    expect(remaining(45 * 60_000, u)).toBe('45 min');
    expect(remaining((2 * 60 + 14) * 60_000, u)).toBe('2 h 14 min');
    expect(remaining(2 * 3_600_000, u)).toBe('2 h');
    expect(remaining((3 * 24 + 4) * 3_600_000 + 59_000, u)).toBe('3 g 4 h');
    expect(remaining(-5, u)).toBe('0 min');
  });

  it('colore da verde a rosso e percentuale', () => {
    expect(limitColor(0)).toBe('hsl(120 75% 45%)');
    expect(limitColor(0.5)).toBe('hsl(60 75% 45%)');
    expect(limitColor(2)).toBe('hsl(0 75% 45%)');
    expect(percent(0.346)).toBe(35);
  });
});
