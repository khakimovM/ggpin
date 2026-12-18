import { Injectable } from '@nestjs/common';
import {
  FX_DOWNSIDE_DEFAULT_BPS,
  MANUAL_FX_PAIRS,
  MANUAL_FX_RATE_BOUNDS,
  TON_JUMP_LIMIT_DEFAULT_BPS,
  TON_JUMP_LIMIT_MAX_BPS,
  TON_JUMP_LIMIT_MIN_BPS,
  fxAnchorRange,
  liveFxAcceptRange,
  liveFxMaxJumpBps,
  liveFxReferences,
  liveFxWindow,
  type AdminFxGuardPair,
  type AdminFxGuardResponse,
  type ManualFxPair,
} from '@repo/shared';
import { FxAdminRepository } from '../../fx-admin/fx-admin.repository';
import { iso } from '../read/admin-read-view';
import { AdminFxLimitService } from './admin-fx-limit.service';
import { fxRateView } from './admin-fx.view';

/**
 * `GET /admin/fx/guard` (docs/04 «Sozlamalar va kurs»): for each sourced pair the newest rate, the
 * anchors the live sync would compare the next rate with, the limit in force and the rates it
 * accepts. The same reads (@repo/db fx-anchors.ts) and the same rule (@repo/shared
 * live-fx-guard.ts) as the worker, at the database's clock.
 * Two of the worker's own settings are not known here (its environment is not the api's):
 * FX_*_MIN / _MAX, which may only be narrower than the shown bounds (MANUAL_FX_RATE_BOUNDS), and
 * FX_DOWNSIDE_MAX_BPS, shown as its default.
 */
@Injectable()
export class AdminFxGuardService {
  constructor(
    private readonly rates: FxAdminRepository,
    private readonly limits: AdminFxLimitService,
  ) {}

  async guard(): Promise<AdminFxGuardResponse> {
    const now = await this.rates.dbNow(this.rates.client);
    const limit = await this.limits.inForce();
    const pairs = await Promise.all(
      MANUAL_FX_PAIRS.map((pair) => this.pair(pair, limit.maxJumpBps, now)),
    );
    return {
      at: iso(now),
      jumpLimit: {
        maxJumpBps: limit.maxJumpBps,
        defaultBps: TON_JUMP_LIMIT_DEFAULT_BPS,
        minBps: TON_JUMP_LIMIT_MIN_BPS,
        maxBps: TON_JUMP_LIMIT_MAX_BPS,
        setAt: limit.setAt === null ? null : iso(limit.setAt),
      },
      pairs,
    };
  }

  private async pair(pair: ManualFxPair, tonBps: number, now: Date): Promise<AdminFxGuardPair> {
    const [references, current] = await Promise.all([
      liveFxReferences(this.rates.anchorReads(), pair, now),
      this.rates.latest(this.rates.client, pair, liveFxWindow(now).until),
    ]);
    const maxJumpBps = liveFxMaxJumpBps(pair, tonBps);
    const downsideBps = pair === 'USDT_UZS' ? FX_DOWNSIDE_DEFAULT_BPS : null;
    const anchors = fxAnchorRange(pair, references);
    const ownerAt = references.manual === null ? null : iso(references.manual.createdAt);
    const bounds = MANUAL_FX_RATE_BOUNDS[pair];
    return {
      pair,
      current: current === null ? null : fxRateView(current),
      anchors: anchors === null ? null : { ...anchors, ownerAt },
      maxJumpBps,
      downsideBps,
      accepts: liveFxAcceptRange({ pair, bounds, references, maxJumpBps, downsideBps }),
    };
  }
}
