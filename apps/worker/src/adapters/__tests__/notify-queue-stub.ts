import { getQueueToken } from '@nestjs/bullmq';
import { Global, Module } from '@nestjs/common';
import { QUEUES } from '@repo/shared';

// The `notify-fulfillment` queue that FragmentAlerts (AdaptersModule, S8 round 2) injects. In the
// worker it comes from the global QueueModule of the fulfillment role; a test that builds a module
// graph without that QueueModule imports this stub instead. Its `add` records and resolves.

export const NOTIFY_FULFILLMENT_STUB = { add: jest.fn(() => Promise.resolve()) };

@Global()
@Module({
  providers: [
    { provide: getQueueToken(QUEUES.NOTIFY_FULFILLMENT), useValue: NOTIFY_FULFILLMENT_STUB },
  ],
  exports: [getQueueToken(QUEUES.NOTIFY_FULFILLMENT)],
})
export class NotifyQueueStub {}
