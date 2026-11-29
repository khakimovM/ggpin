import { TG_OUTBOX_PRIORITY, tgOutboxJobId } from '@repo/shared';
import type { Queue } from 'bullmq';
import { TgOutboxEnqueuer } from '../tg-outbox.enqueuer';

function setup(slotWait = 0) {
  const add = jest.fn().mockResolvedValue(undefined);
  const runCommand = jest.fn((..._args: unknown[]) => Promise.resolve(slotWait));
  const client = { defineCommand: jest.fn(), runCommand };
  const toKey = (id: string): string => `bull:tg-outbox:${id}`;
  const queue = { add, client: Promise.resolve(client), toKey } as unknown as Queue;
  return { add, runCommand, enqueuer: new TgOutboxEnqueuer(queue) };
}

describe('TgOutboxEnqueuer', () => {
  it('adds the validated job with messageId as the BullMQ jobId', async () => {
    const { add, enqueuer } = setup();
    const id = tgOutboxJobId('order', 'abc123', 'delivered');
    await enqueuer.enqueue(id, { chatId: '555', text: 'hi' });
    expect(add).toHaveBeenCalledWith(
      'send',
      { chatId: '555', text: 'hi' },
      { jobId: id, priority: TG_OUTBOX_PRIORITY.normal },
    );
  });

  it('every job carries a priority: normal by default, critical on request and for an owner code', async () => {
    const { add, enqueuer } = setup();
    await enqueuer.enqueue('alert-x-1-555', { chatId: '555', text: 'a' }, 'critical');
    await enqueuer.enqueueEphemeral('owner_otp-1', { chatId: '555', text: 'b' });
    expect(add).toHaveBeenNthCalledWith(1, 'send', expect.anything(), {
      jobId: 'alert-x-1-555',
      priority: TG_OUTBOX_PRIORITY.critical,
    });
    expect(add).toHaveBeenNthCalledWith(2, 'send', expect.anything(), {
      jobId: 'owner_otp-1',
      priority: TG_OUTBOX_PRIORITY.critical,
      removeOnComplete: true,
      removeOnFail: true,
    });
  });

  // P11-S6 round 4 (SA M-1r (a)): the slot is reserved when the job is added, and the job is added
  // delayed to it, so it never goes active before its turn.
  it('an ordinary job reserves its chat slot first and is added delayed to it', async () => {
    const { add, runCommand, enqueuer } = setup(2_200);
    await enqueuer.enqueue(
      'order-abc-delivered',
      { chatId: '555', text: 'hi' },
      'normal',
      'fulfillment',
    );
    const [, args] = runCommand.mock.calls[0] as [string, string[]];
    expect(args.slice(0, 5)).toEqual([
      'tg-outbox:chat:555',
      'tg-outbox:chat:555:grid',
      'tg-outbox:chat:555:lanes',
      'tg-outbox:chat:555:seen',
      'bull:tg-outbox:order-abc-delivered',
    ]);
    expect(args.slice(5, 9)).toEqual(['reserve', 'order-abc-delivered', '3', 'n:fulfillment']);
    expect(add).toHaveBeenCalledWith('send', expect.anything(), {
      jobId: 'order-abc-delivered',
      priority: TG_OUTBOX_PRIORITY.normal,
      delay: 2_200,
    });
  });

  it('a worker critical alert reserves on its source lane; nothing to wait: no delay', async () => {
    const { add, runCommand, enqueuer } = setup(0);
    await enqueuer.enqueue(
      'alert-b-1-555',
      { chatId: '555', text: 'a' },
      'workerCritical',
      'bankfeed',
    );
    const [, args] = runCommand.mock.calls[0] as [string, string[]];
    expect(args.slice(7, 9)).toEqual(['1', 'wc:bankfeed']);
    expect(add).toHaveBeenCalledWith('send', expect.anything(), {
      jobId: 'alert-b-1-555',
      priority: TG_OUTBOX_PRIORITY.workerCritical,
    });
  });

  it('an api critical job and an owner code reserve nothing', async () => {
    const { runCommand, enqueuer } = setup(5_000);
    await enqueuer.enqueue(
      'alert-x-1-555',
      { chatId: '555', text: 'a' },
      'critical',
      'fulfillment',
    );
    await enqueuer.enqueueEphemeral('owner_otp-1', { chatId: '555', text: 'b' });
    expect(runCommand).not.toHaveBeenCalled();
  });

  it('rejects an invalid job before touching the queue', async () => {
    const { add, enqueuer } = setup();
    await expect(
      enqueuer.enqueue('order-abc-delivered', { chatId: 'not-digits', text: 'hi' }),
    ).rejects.toThrow();
    expect(add).not.toHaveBeenCalled();
  });
});
