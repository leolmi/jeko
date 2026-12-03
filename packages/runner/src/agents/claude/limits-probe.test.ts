import { describe, expect, it } from 'vitest';
import { lastLimits } from './limits-probe.js';

const event = (utilization: number) =>
  JSON.stringify({
    type: 'rate_limit_event',
    rate_limit_info: { unifiedWindows: { five_hour: { utilization } } },
  });

describe('lettura dei limiti su richiesta', () => {
  it('prende l’ultimo rate_limit_event dello stream', () => {
    const out = ['{"type":"system"}', event(0.2), '{"type":"assistant"}', event(0.3), ''].join(
      '\r\n',
    );
    expect(lastLimits(out)?.windows).toEqual([{ id: 'five_hour', utilization: 0.3 }]);
  });

  it('null se claude non li riporta', () => {
    expect(lastLimits('{"type":"result"}\n')).toBeNull();
    expect(lastLimits('')).toBeNull();
  });
});
