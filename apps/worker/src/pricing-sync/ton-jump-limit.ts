import { Inject, Injectable, Logger } from '@nestjs/common';
import { TON_JUMP_LIMIT_DEFAULT_BPS, isTonJumpLimitBps, safeTonJumpLimitBps } from '@repo/shared';
import { LivePriceRepository } from './live-price.repository';

/** The limit as the sync needs it (a fixed value in unit tests). */
export interface TonJumpLimitReader {
  current(): Promise<number>;
}

/**
 * The owner's jump limit of the live TON rate (`FxJumpLimit`, set in the admin panel), read again
 * on every sync: no restart. One instance serves the FX sync and the Fragment cost, whose limit is
 * derived from it.
 * No row: the default (20%). A broken value or a failed read (the worker deployed before the
 * migration, the database away) is logged and never loosens the guard: the last good value, at
 * most the default (safeTonJumpLimitBps). The sync itself goes on.
 */
@Injectable()
export class TonJumpLimit implements TonJumpLimitReader {
  private readonly logger = new Logger(TonJumpLimit.name);
  private lastGood: number | null = null;

  constructor(
    @Inject(LivePriceRepository) private readonly reads: Pick<LivePriceRepository, 'jumpLimit'>,
  ) {}

  async current(): Promise<number> {
    let problem: string;
    try {
      const row = await this.reads.jumpLimit();
      const limit = row === null ? TON_JUMP_LIMIT_DEFAULT_BPS : row.maxJumpBps;
      if (isTonJumpLimitBps(limit)) {
        this.lastGood = limit;
        return limit;
      }
      problem = `the stored value ${String(limit)} is out of range`;
    } catch (error) {
      problem = `not read (${error instanceof Error ? error.name : 'error'})`;
    }
    const limit = safeTonJumpLimitBps(this.lastGood);
    this.logger.error(`TON jump limit: ${problem}; using ${String(limit)} bps`);
    return limit;
  }
}
