import type { RunStep } from './fulfill-ton.runner';

/**
 * The order is with a slow supplier (D-108): the job gives the queue back and looks again after
 * `waitMs`. Nothing is in flight in this process meanwhile; the attempt row is the whole state.
 */
export interface WaitStep {
  readonly waitMs: number;
}

/** What a supplier step ends with: the core's own steps, or "look again later". */
export type DriveStep = RunStep | WaitStep;

export function isWait(step: DriveStep): step is WaitStep {
  return typeof step === 'object';
}
