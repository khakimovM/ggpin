import { Test } from '@nestjs/testing';
import { BuypinApiKey } from '../../../config/buypin-env';
import { buildTestEnv } from '../../../config/__tests__/test-env';
import { WorkerConfigModule, type WorkerConfig } from '../../../config/config.module';
import { NotifyQueueStub } from '../../__tests__/notify-queue-stub';
import { BuypinClient } from '../buypin-client';
import { BUYPIN_CLIENT, BuypinHealth } from '../buypin-health';
import { BUYPIN_PAYOUT, BuypinModule, buildBuypin } from '../buypin.module';
import { TEST_KEY, json, meAnswer } from './buypin-fakes';

// The real Nest wiring, started and stopped. Node's fetch is replaced: nothing leaves the process.

const BUYPIN: WorkerConfig['BUYPIN'] = {
  mode: 'readonly',
  key: new BuypinApiKey(TEST_KEY),
  costSurchargeBps: null,
  minBalanceMicroUsdt: null,
};

/** Plans without an end: good whatever today's date is. */
const LIFETIME = { tariff: { expires_at: null }, validation_tariff: { expires_at: null } };

async function started(config: WorkerConfig) {
  const fetch = jest.spyOn(globalThis, 'fetch').mockImplementation(() => {
    return Promise.resolve(json(meAnswer({ shop: LIFETIME })));
  });
  const module = await Test.createTestingModule({
    imports: [WorkerConfigModule.forRoot(config), NotifyQueueStub, BuypinModule],
  }).compile();
  await module.init();
  await module.close();
  return { fetch, client: module.get<BuypinClient | null>(BUYPIN_CLIENT), module };
}

afterEach(() => jest.restoreAllMocks());

describe('BuypinModule', () => {
  it('off, and any mode in a dry run: the worker starts without a client or a request', async () => {
    for (const config of [buildTestEnv(), { ...buildTestEnv(), BUYPIN }]) {
      const { fetch, client } = await started(config);
      expect(client).toBeNull();
      expect(fetch).not.toHaveBeenCalled();
    }
  });

  it('readonly with real fulfillment: one look at the account right after the start', async () => {
    const config = { ...buildTestEnv(), FULFILLMENT_DRY_RUN: false, BUYPIN };
    const { fetch, client, module } = await started(config);
    expect(client).toBeInstanceOf(BuypinClient);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['https://buypin.net/api/v1/me']);
    expect(module.get(BuypinHealth).health()).toBe('OK');
    expect(module.get(BUYPIN_PAYOUT)).toBeNull();
  });

  it('only `live` builds what can buy; `readonly` has no such object at all', () => {
    const built = (patch: Partial<NonNullable<WorkerConfig['BUYPIN']>>) =>
      buildBuypin({ FULFILLMENT_DRY_RUN: false, BUYPIN: { ...BUYPIN, ...patch } })?.live;
    expect(built({ costSurchargeBps: 100 })).toBeNull();
    expect(built({ mode: 'live', costSurchargeBps: null })).toBeNull();
    expect(built({ mode: 'live', costSurchargeBps: 100 })).toMatchObject({ surchargeBps: 100 });
  });
});
