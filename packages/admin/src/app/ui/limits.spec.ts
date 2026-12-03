import type { UsageLimits } from '@jeko/shared';
import { limitColor, peakNow, percent, usedNow } from './limits';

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

  it('colore da verde a rosso e percentuale', () => {
    expect(limitColor(0)).toBe('hsl(120 75% 45%)');
    expect(limitColor(0.5)).toBe('hsl(60 75% 45%)');
    expect(limitColor(2)).toBe('hsl(0 75% 45%)');
    expect(percent(0.346)).toBe(35);
  });
});
