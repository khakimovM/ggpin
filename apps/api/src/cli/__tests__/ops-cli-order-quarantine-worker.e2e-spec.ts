import { WORKER_HEARTBEAT_KEY } from '@repo/shared';
import { OwnerOtpVerifier } from '../../common/admin/owner-otp/owner-otp.verifier';
import { RedisService } from '../../infra/redis/redis.service';
import { cliChannelForCliModule } from '../../modules/orders/admin/operator-channel';
import { OrderQuarantineRepository } from '../../modules/orders/admin/order-quarantine.repository';
import { OrderQuarantineService } from '../../modules/orders/admin/order-quarantine.service';
import { WorkerLiveness } from '../../modules/orders/admin/worker-liveness';
import { ACTOR, useOpsE2e } from './ops-e2e.harness';

// Security audit M-2 (owner 2026-12-04): order:quarantine-after-restore refuses while the
// fulfillment worker runs (its `worker:heartbeat` in Redis), and fails closed, without an override,
// when the heartbeat cannot be read. Nothing is read, asked or written then.

const t = useOpsE2e();
const WHO = ['--reason', 'restored from the 03:00 dump', '--operator', ACTOR.operator];

describe('order:quarantine-after-restore and the worker (M-2)', () => {
  it('a heartbeat in Redis: WORKER_RUNNING, the owner is told to stop the worker, nothing asked', async () => {
    const redis = t.app().get(RedisService).client;
    await redis.set(WORKER_HEARTBEAT_KEY, 'e2e', 'PX', 60_000);
    try {
      const run = await t.run(['order:quarantine-after-restore', ...WHO]);
      expect(run.code).toBe(1);
      expect(run.asked).toEqual([]);
      expect(run.out).toEqual([]);
      const err = run.err.join('\n');
      expect(err).toContain('stop it first');
      expect(err).toContain('WORKER_RUNNING');
    } finally {
      await redis.del(WORKER_HEARTBEAT_KEY);
    }
    // Stopped (the key gone): the command reads the scope again. Other suites may leave open
    // orders, so it can go on to ask for the code and print its usage, which names WORKER_RUNNING:
    // assert the refusal line itself is gone, not the word.
    const after = await t.run(['order:quarantine-after-restore', ...WHO]);
    expect(after.err.join('\n')).not.toContain('stop it first');
  });

  it('Redis unreachable: WORKER_STATE_UNKNOWN, no override', async () => {
    const dead = new RedisService({ ...t.env, REDIS_URL: 'redis://127.0.0.1:1/15' });
    try {
      const service = new OrderQuarantineService(
        t.app().get(OrderQuarantineRepository),
        t.app().get(OwnerOtpVerifier),
        cliChannelForCliModule(),
        new WorkerLiveness(dead),
      );
      await expect(service.preview({})).rejects.toMatchObject({
        details: { field: 'worker', reason: 'WORKER_STATE_UNKNOWN' },
      });
      await expect(
        service.quarantine({ reason: 'restored', operator: ACTOR.operator }),
      ).rejects.toMatchObject({ details: { field: 'worker', reason: 'WORKER_STATE_UNKNOWN' } });
    } finally {
      dead.client.disconnect();
    }
  });
});
