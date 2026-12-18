import { Logger } from '@nestjs/common';
import { TonJumpLimit } from '../ton-jump-limit';

// The owner's TON jump limit as the worker reads it: every sync, and never looser than what it
// knows to be set when the stored value is broken or out of reach.
describe('TonJumpLimit', () => {
  const jumpLimit = jest.fn<Promise<{ maxJumpBps: number } | null>, []>();
  let error: jest.SpyInstance;
  let limit: TonJumpLimit;

  beforeEach(() => {
    jumpLimit.mockReset();
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    limit = new TonJumpLimit({ jumpLimit });
  });
  afterEach(() => jest.restoreAllMocks());

  it('no row: 20%; a stored one is used and read again every time', async () => {
    jumpLimit.mockResolvedValueOnce(null);
    expect(await limit.current()).toBe(2000);
    for (const maxJumpBps of [3000, 500]) {
      jumpLimit.mockResolvedValueOnce({ maxJumpBps });
      expect(await limit.current()).toBe(maxJumpBps);
    }
    expect(error).not.toHaveBeenCalled();
  });

  it.each([0, 499, 3001, 10_000, -2000, 1500.5, Number.NaN])(
    'a broken value (%p): the default, logged',
    async (maxJumpBps) => {
      jumpLimit.mockResolvedValue({ maxJumpBps });
      expect(await limit.current()).toBe(2000);
      expect(error).toHaveBeenCalledWith(expect.stringContaining('using 2000 bps'));
    },
  );

  it('a failed read: never above 20%, and a lowered limit stays lowered', async () => {
    const down = () => jumpLimit.mockRejectedValueOnce(new Error('relation does not exist'));
    down();
    expect(await limit.current()).toBe(2000);
    jumpLimit.mockResolvedValueOnce({ maxJumpBps: 3000 });
    expect(await limit.current()).toBe(3000);
    down();
    expect(await limit.current()).toBe(2000);
    jumpLimit.mockResolvedValueOnce({ maxJumpBps: 1000 });
    expect(await limit.current()).toBe(1000);
    down();
    expect(await limit.current()).toBe(1000);
    expect(error).toHaveBeenCalledTimes(3);
  });
});
