import { Logger } from '@nestjs/common';
import type { RedisService } from '../../../infra/redis/redis.service';
import { FirstChoiceStore } from '../first-choice-store';

function store(set: jest.Mock): FirstChoiceStore {
  return new FirstChoiceStore({ client: { set } } as unknown as RedisService);
}

describe('FirstChoiceStore (B-L1)', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('claims once with SET NX under the api-owned rl: prefix', async () => {
    const set = jest.fn().mockResolvedValue('OK');
    await expect(store(set).claim(42n)).resolves.toBe(true);
    expect(set).toHaveBeenCalledWith('rl:lang-first:42', '1', 'EX', 2_592_000, 'NX');
  });

  it('a replay (key already set) is not a first choice', async () => {
    await expect(store(jest.fn().mockResolvedValue(null)).claim(42n)).resolves.toBe(false);
  });

  it('Redis down: no note, no throw', async () => {
    await expect(store(jest.fn().mockRejectedValue(new Error('down'))).claim(42n)).resolves.toBe(
      false,
    );
  });
});
