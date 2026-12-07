import type { Logger } from '@nestjs/common';
import { isUniqueViolation } from '../bank-feed/prisma-errors';
import { errorKind, isGuardRefusal, isOrderPayloadDuplicate } from './ton-db-errors';
import { TonGatewayError } from './ton-gateway';
import type { TonLateRepository } from './ton-late.repository';
import type { LateOutcome, UniqueOn } from './ton-late-writes';
import type { TonNotice } from './ton-notices';
import type { TonNotifier } from './ton-notifier';
import type { OurTxFacts } from './ton-tx-facts';

// What one late look of TonLateService returns, and the write every look ends with (phase 5 S9f):
// the repository's one transaction, then the notices AFTER the commit (stable ids). A guard
// refusal (GG001) or a unique index (P2002) is REFUSED for the caller's alert, never retried here;
// a late CONFIRMED the unique index refused still sends its own alert (the chain fact stands even
// when the row cannot record it). A failed chain read is a WAIT, never an answer.

export type LateWritten = LateOutcome['kind'];

export type LateCheck =
  | { readonly kind: 'WRITTEN'; readonly what: LateWritten }
  | { readonly kind: 'NOTHING'; readonly why: string }
  | { readonly kind: 'WAIT'; readonly why: string }
  | {
      readonly kind: 'REFUSED';
      readonly orderId: string | null;
      readonly cause: string;
      /** Delta CR #3: the one-payload index refused it, not the seqno one (log and fact only). */
      readonly uniqueOn?: UniqueOn;
    };

export const nothing = (why: string): LateCheck => ({ kind: 'NOTHING', why });
export const wait = (why: string): LateCheck => ({ kind: 'WAIT', why });

export class LateWriter {
  constructor(
    private readonly repository: TonLateRepository,
    private readonly notifier: TonNotifier,
    private readonly logger: Logger,
  ) {}

  async write(
    transferId: string,
    outcome: LateOutcome,
    notices: readonly TonNotice[],
  ): Promise<LateCheck> {
    let applied;
    try {
      applied = await this.repository.apply(transferId, outcome);
    } catch (error) {
      if (!isGuardRefusal(error) && !isUniqueViolation(error)) throw error;
      const payload = isOrderPayloadDuplicate(error);
      const detail = `${errorKind(error)}${payload ? ', uniqueOn=payloadHash' : ''}`;
      this.logger.error(
        `transfer ${transferId}: ${outcome.kind} refused by the database (${detail})`,
      );
      if (outcome.kind === 'LATE_CONFIRMED') await this.notifier.send(notices);
      const cause = isGuardRefusal(error) ? 'GG001' : 'UNIQUE';
      const orderId = await this.repository.orderOf(transferId);
      return { kind: 'REFUSED', orderId, cause, ...(payload ? { uniqueOn: 'payloadHash' } : {}) };
    }
    if (!applied.written) return nothing('ALREADY');
    this.logger.log(`transfer ${transferId}: ${outcome.kind} recorded`);
    const review: TonNotice[] =
      applied.reviewed && applied.orderId !== null
        ? [
            { kind: 'ORDER_REVIEW', orderId: applied.orderId },
            { kind: 'ALERT', alert: 'needsReview', refId: applied.orderId },
          ]
        : [];
    await this.notifier.send([...notices, ...(applied.notices ?? []), ...review]);
    return { kind: 'WRITTEN', what: outcome.kind };
  }

  /**
   * A late CONFIRMED a unique index refused: the chain fact stays on the row that cannot hold it as
   * a `late` SEQNO_HELD mark, which ends the late scan of it (F3). Delta CR #3: when the index was
   * the one-payload one (the order re-signed the same payload after this EXPIRED transfer, and
   * that re-sign is CONFIRMED: two payments of one link) the mark says `uniqueOn: payloadHash`;
   * the alert stays `tonLateConfirmed` (no new reason or alert key, backlog: PAYLOAD_HELD).
   */
  keepHeld(
    transferId: string,
    tx: OurTxFacts,
    refused: Extract<LateCheck, { readonly kind: 'REFUSED' }>,
  ): Promise<LateCheck> {
    const on = refused.uniqueOn;
    const kept = on === undefined ? {} : { uniqueOn: on };
    const outcome: LateOutcome = { kind: 'LATE_SEQNO_HELD', tx, ...kept };
    return this.write(transferId, outcome, []);
  }

  /** A failed read is a WAIT for this transfer, never an answer. */
  async guarded(transferId: string, look: () => Promise<LateCheck>): Promise<LateCheck> {
    try {
      return await look();
    } catch (error) {
      if (!(error instanceof TonGatewayError)) throw error;
      this.logger.warn(`transfer ${transferId}: late look waits (${error.reason})`);
      return wait('GATEWAY');
    }
  }
}
