import { Test } from '@nestjs/testing';
import { FulfillLanes } from '../fulfill-lanes';

// Who runs beside whom is tested through the processor (fulfill-order.processor.spec.ts) and a real
// BullMQ worker (fulfill-lanes.e2e-spec.ts); here: a process that is being stopped (audit M-1).

it('Nest stops the lanes before it closes the workers: what waits, and what comes, does not begin', async () => {
  const ran: string[] = [];
  const run = (name: string) => () => {
    ran.push(name);
    return Promise.resolve(name);
  };
  let end: () => void = () => undefined;
  const closed: (string | null)[] = [];
  // Where bull-workers-shutdown.ts closes the BullMQ workers, which waits for every active job.
  const closer = {
    beforeApplicationShutdown: async () => {
      end();
      closed.push(...(await Promise.all([first, second])));
      closed.push(await lanes.payout(run('late payout')), await lanes.supplier(run('late game')));
    },
  };
  const module = await Test.createTestingModule({
    providers: [FulfillLanes, { provide: 'CLOSER', useValue: closer }],
  }).compile();
  await module.init();
  const lanes = module.get(FulfillLanes);
  const first = lanes.payout(async () => {
    ran.push('first');
    await new Promise<void>((resolve) => (end = resolve));
    return 'first';
  });
  const second = lanes.payout(run('second'));
  await new Promise((resolve) => setImmediate(resolve));
  await module.close();
  // The one that ran was let to its end.
  expect(closed).toEqual(['first', null, null, null]);
  expect(ran).toEqual(['first']);
});
