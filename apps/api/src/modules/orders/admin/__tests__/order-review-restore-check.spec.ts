import { restoreCheckApplies } from '../order-review.input';

// Security audit M-1 (owner 2026-12-04): a restore-quarantined order is refunded only with MANUAL
// evidence and the RESTORE_CHECKED statement; the statement is refused where it does not apply.

const MANUAL = { kind: 'MANUAL', evidence: 'checked', reason: 'checked' } as const;
const NOT_SENT = {
  kind: 'TON_NOT_SENT',
  extMsgHash: 'a'.repeat(64),
  walletAddress: `0:${'b'.repeat(64)}`,
  seqno: 1,
  validUntil: '2026-12-04T03:00:00.000Z',
  checkedSeqno: 1,
  checkedAt: '2026-12-04T03:02:00.000Z',
  reason: 'expired',
} as const;

/** What `work` threw (undefined: it did not throw). */
function refusal(work: () => unknown): unknown {
  try {
    work();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe('restoreCheckApplies', () => {
  it('a quarantined refund: MANUAL + the statement, nothing else', () => {
    expect(restoreCheckApplies(true, 'FAILED', MANUAL, true)).toBe(true);
    expect(refusal(() => restoreCheckApplies(true, 'FAILED', NOT_SENT, true))).toMatchObject({
      details: { field: 'proof', reason: 'QUARANTINE_NEEDS_MANUAL' },
    });
    expect(refusal(() => restoreCheckApplies(true, 'FAILED', MANUAL, false))).toMatchObject({
      details: { field: 'confirmRestoreChecked', reason: 'RESTORE_CHECK_REQUIRED' },
    });
  });

  it('anywhere else the statement is refused, and nothing is asked', () => {
    expect(restoreCheckApplies(false, 'FAILED', NOT_SENT, false)).toBe(false);
    expect(restoreCheckApplies(true, 'DELIVERED', MANUAL, false)).toBe(false);
    for (const [quarantined, to] of [
      [false, 'FAILED'],
      [true, 'DELIVERED'],
    ] as const) {
      expect(refusal(() => restoreCheckApplies(quarantined, to, MANUAL, true))).toMatchObject({
        details: { field: 'confirmRestoreChecked', reason: 'NOT_APPLICABLE' },
      });
    }
  });
});
