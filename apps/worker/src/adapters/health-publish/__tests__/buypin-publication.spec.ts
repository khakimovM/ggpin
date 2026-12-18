import type { AdapterHealthReason } from '@repo/shared';
import type { BuypinStatus } from '../../buypin/buypin-health';
import { buypinPublication } from '../buypin-publication';

const OK: BuypinStatus = { health: 'OK', reason: null };
const down = (reason: AdapterHealthReason): BuypinStatus => ({ health: 'DOWN', reason });

describe('what the panel is told about BuyPin', () => {
  it.each([
    ['off', true, OK, 'DOWN', 'OFF'],
    ['off', false, down('AUTH'), 'DOWN', 'OFF'],
    ['readonly', false, OK, 'DEGRADED', 'READONLY'],
    ['readonly', false, down('RESELLER'), 'DOWN', 'RESELLER'],
    ['live', false, OK, 'DOWN', 'NOT_ROUTED'],
    ['live', true, down('LOW_BALANCE'), 'DOWN', 'LOW_BALANCE'],
    ['live', true, down('PAUSED'), 'DOWN', 'PAUSED'],
    ['live', true, OK, 'OK', null],
  ] as const)('%s, routed %s, watch %j: %s %s', (mode, routed, watch, health, reason) => {
    expect(buypinPublication({ mode, routed, watch })).toEqual({ health, reason });
  });

  it('a DOWN watch without a reason is still DOWN (NO_ANSWER), never OK', () => {
    expect(
      buypinPublication({ mode: 'live', routed: true, watch: { health: 'DOWN', reason: null } }),
    ).toEqual({ health: 'DOWN', reason: 'NO_ANSWER' });
  });
});
