import { describe, expect, it } from 'vitest';
import { limitPeak, windowModel, type UsageLimits } from './limits.js';

const limits: UsageLimits = {
  agent: 'claude',
  at: '2026-12-03T10:00:00.000Z',
  windows: [
    { id: 'five_hour', utilization: 0.3 },
    { id: 'seven_day', utilization: 0.2 },
    { id: 'seven_day_opus', utilization: 0.8 },
  ],
};

describe('limiti d’uso', () => {
  it('riconosce le finestre riservate a un modello', () => {
    expect(windowModel('seven_day_opus')).toBe('opus');
    expect(windowModel('seven_day')).toBeNull();
    expect(windowModel('five_hour')).toBeNull();
  });

  it('prende la finestra più piena tra quelle di tutti i modelli e del modello usato', () => {
    expect(limitPeak(limits, 'claude-opus-5-5')?.id).toBe('seven_day_opus');
    expect(limitPeak(limits, 'claude-sonnet-5-5')?.id).toBe('five_hour');
    expect(limitPeak(limits, null)?.id).toBe('seven_day_opus');
    expect(limitPeak(null)).toBeNull();
    expect(limitPeak({ ...limits, windows: [] })).toBeNull();
  });
});
