import { describe, expect, it } from 'vitest';
import {
  RestoreEvidenceSchema,
  normalizeTonTxHash,
  parseRestoreEvidence,
  restoreEvidenceKey,
} from './restore-evidence';

const HEX = 'ab'.repeat(32);

describe('restore evidence (owner 2026-12-04)', () => {
  it('a TON hash has one spelling: 64 lowercase hex, from hex in any case or base64(url)', () => {
    expect(normalizeTonTxHash(HEX)).toBe(HEX);
    expect(normalizeTonTxHash(` ${HEX.toUpperCase()} `)).toBe(HEX);
    expect(normalizeTonTxHash('q6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq6s=')).toBe(HEX);
    expect(normalizeTonTxHash('q6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq6s')).toBe(HEX);
    expect(normalizeTonTxHash('AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA8')).toBe(
      '0'.repeat(62) + '0f',
    );
  });

  it('refuses everything else', () => {
    for (const bad of [
      '',
      HEX.slice(1),
      `${HEX}0`,
      `0x${HEX}`,
      'g'.repeat(64),
      // 43 base64 characters whose two spare bits are not zero: a second spelling.
      'q6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq6t',
      'q6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq6s==',
      'q6ur q6urq6urq6urq6urq6urq6urq6urq6urq6urq6s',
    ]) {
      expect(normalizeTonTxHash(bad), bad).toBeNull();
    }
  });

  it('takes exactly one piece of evidence and keys it', () => {
    expect(parseRestoreEvidence({})).toBeNull();
    expect(parseRestoreEvidence({ tonTx: HEX, fragmentRef: 'req-1234' })).toBeNull();
    const ton = parseRestoreEvidence({ tonTx: HEX.toUpperCase() });
    expect(ton).toEqual({ kind: 'TON_TX', txHash: HEX });
    expect(ton === null ? null : restoreEvidenceKey(ton)).toBe(`ton:${HEX}`);
    const fragment = parseRestoreEvidence({ fragmentRef: ' req-1234 ' });
    expect(fragment === null ? null : restoreEvidenceKey(fragment)).toBe('fragment:req-1234');
    // Security audit L-2: one spelling, lowercase (a direct caller cannot pass another).
    expect(parseRestoreEvidence({ fragmentRef: ' REQ-1234 ' })).toEqual({
      kind: 'FRAGMENT',
      ref: 'req-1234',
    });
    expect(RestoreEvidenceSchema.safeParse({ kind: 'FRAGMENT', ref: 'REQ-1234' }).success).toBe(
      false,
    );
    for (const ref of ['abc', 'has space', 'x'.repeat(129), 'tab\there', 'kirillcha-ж']) {
      expect(parseRestoreEvidence({ fragmentRef: ref }), ref).toBeNull();
    }
    expect(parseRestoreEvidence({ tonTx: 'not-a-hash' })).toBeNull();
  });
});
