import {
  MANUAL_FX_RATE_BOUNDS,
  judgeLiveRate,
  type AdminFxGuardPair,
  type AdminFxGuardResponse,
} from '@repo/shared';
import { percentToBps } from '../catalog/sku-form-model';

/** A stored rate without the zeros a source pads it with: "1.37200000" -> "1.372". */
export function plainRate(rate: string): string {
  return rate.includes('.') ? rate.replace(/\.?0+$/, '') : rate;
}

/**
 * True when the live sync would refuse the current rate under another limit, by the sync's own rule
 * (`judgeLiveRate`): the owner is told before lowering it. Nothing to compare with: false.
 */
export function limitRefusesCurrent(guard: AdminFxGuardPair, maxJumpBps: number): boolean {
  const { pair, current, anchors, downsideBps } = guard;
  if (current === null || anchors === null) return false;
  const verdict = judgeLiveRate({
    pair,
    rate: current.rate,
    bounds: MANUAL_FX_RATE_BOUNDS[pair],
    references: { extremes: [{ rate: anchors.low }, { rate: anchors.high }], manual: null },
    maxJumpBps,
    downsideBps,
    firstAllowed: false,
  });
  return !verdict.ok;
}

export type TypedLimit =
  | { readonly kind: 'empty' | 'invalid' | 'same' }
  | { readonly kind: 'raise' | 'lower'; readonly bps: number };

/** The typed percent against the limit in force and the hard rails the API names. */
export function typedLimit(text: string, limit: AdminFxGuardResponse['jumpLimit']): TypedLimit {
  if (text.trim() === '') return { kind: 'empty' };
  const bps = percentToBps(text);
  if (bps === null || bps < limit.minBps || bps > limit.maxBps) return { kind: 'invalid' };
  if (bps === limit.maxJumpBps) return { kind: 'same' };
  return { kind: bps > limit.maxJumpBps ? 'raise' : 'lower', bps };
}
