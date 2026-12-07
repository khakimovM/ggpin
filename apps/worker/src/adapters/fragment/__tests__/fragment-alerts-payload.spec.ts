import { Logger } from '@nestjs/common';
import { notifyJobSchema } from '@repo/shared';
import { beginCell, type Cell } from '@ton/core';
import { FragmentAlerts, adapterDownRef } from '../fragment-alerts';
import {
  PAYLOAD_BOC_MAX_CHARS,
  PAYLOAD_MAX_CELLS,
  PAYLOAD_MAX_DEPTH,
  checkedPayload,
} from '../fragment-payload';

// S8 round 2: the owner's `fragmentAdapterDown` producer (one alert per latch cause and UTC day,
// a valid notify job, failures logged and never thrown) and the payload form checks (SA M-1 part).

const DAY_MS = 86_400_000;
const AT = 21_915 * DAY_MS + 3_600_000;

afterEach(() => jest.restoreAllMocks());

describe('FragmentAlerts.adapterDown', () => {
  it('queues one OWNER_ALERT per cause and day, with the job id as the dedupe key', async () => {
    const add = jest.fn(() => Promise.resolve({}));
    const alerts = new FragmentAlerts({ add });
    await alerts.adapterDown('SHAPE', AT);
    await alerts.adapterDown('PAYEE', AT);
    const [first, second] = add.mock.calls as unknown as [string, unknown, { jobId: string }][];
    expect(first?.[1]).toEqual({
      kind: 'OWNER_ALERT',
      alert: 'fragmentAdapterDown',
      refId: 'SHAPE_21915',
    });
    expect(notifyJobSchema.safeParse(first?.[1]).success).toBe(true);
    expect(second?.[1]).toMatchObject({ refId: 'PAYEE_21915' });
    expect(first?.[2].jobId).not.toBe(second?.[2].jobId);
    // The same cause later that day: the same job id (BullMQ drops it); the next day a new one.
    await alerts.adapterDown('SHAPE', AT + 3_600_000);
    await alerts.adapterDown('SHAPE', AT + DAY_MS);
    const ids = (add.mock.calls as unknown as [string, unknown, { jobId: string }][]).map(
      (c) => c[2].jobId,
    );
    expect(ids[2]).toBe(ids[0]);
    expect(ids[3]).not.toBe(ids[0]);
  });

  it('a queue failure is logged, never thrown (the adapter is DOWN either way)', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const add = jest.fn(() => Promise.reject(new Error('redis down')));
    const alerts = new FragmentAlerts({ add });
    await expect(alerts.adapterDown('SHAPE', AT)).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledTimes(1);
  });

  it('the ref is <cause>_<UTC day>', () => {
    expect(adapterDownRef('SHAPE', AT)).toBe('SHAPE_21915');
    expect(adapterDownRef('PAYEE', 21_916 * DAY_MS)).toBe('PAYEE_21916');
  });
});

/** A chain of `depth` cells, each referring to the next. */
function chain(depth: number): Cell {
  let cell = beginCell().storeUint(depth, 8).endCell();
  for (let i = 1; i < depth; i += 1) cell = beginCell().storeUint(i, 8).storeRef(cell).endCell();
  return cell;
}

const b64 = (cell: Cell): string => cell.toBoc().toString('base64');

describe('checkedPayload (form only; the content is stage 2)', () => {
  it('a plain comment passes and keeps its hash', () => {
    const comment = beginCell().storeUint(0, 32).storeStringTail('50 Telegram Stars').endCell();
    expect(checkedPayload(b64(comment))?.hash().equals(comment.hash())).toBe(true);
  });

  it('length is bounded BEFORE decoding; not base64 is refused', () => {
    expect(checkedPayload('A'.repeat(PAYLOAD_BOC_MAX_CHARS + 4))).toBeNull();
    expect(checkedPayload('')).toBeNull();
    expect(checkedPayload('not base64!')).toBeNull();
    expect(checkedPayload('bm90IGEgYm9j')).toBeNull();
  });

  it('depth: the limit passes, one more is refused', () => {
    expect(checkedPayload(b64(chain(PAYLOAD_MAX_DEPTH + 1)))).not.toBeNull();
    expect(checkedPayload(b64(chain(PAYLOAD_MAX_DEPTH + 2)))).toBeNull();
  });

  it('more than PAYLOAD_MAX_CELLS cells is refused', () => {
    const leaf = (n: number) => beginCell().storeUint(n, 16).endCell();
    const wide = (base: number) => {
      const b = beginCell();
      for (let i = 0; i < 4; i += 1) b.storeRef(leaf(base + i));
      return b.endCell();
    };
    const level = (base: number) => {
      const b = beginCell();
      for (let i = 0; i < 4; i += 1) b.storeRef(wide(base + i * 10));
      return b.endCell();
    };
    // 1 + 4 + 16 = 21 cells: fine; 1 + 2 * 21 = 43 > 32: refused.
    expect(checkedPayload(b64(level(0)))).not.toBeNull();
    const big = beginCell().storeRef(level(0)).storeRef(level(100)).endCell();
    expect(PAYLOAD_MAX_CELLS).toBeLessThan(43);
    expect(checkedPayload(b64(big))).toBeNull();
  });

  it('an exotic (library) cell is refused', () => {
    const target = beginCell().storeUint(7, 8).endCell();
    // A library cell: type 2, then the hash of the cell it stands for.
    const library = beginCell()
      .storeUint(2, 8)
      .storeBuffer(target.hash())
      .endCell({ exotic: true });
    expect(library.isExotic).toBe(true);
    const root = beginCell().storeUint(0, 32).storeRef(library).endCell();
    expect(checkedPayload(b64(root))).toBeNull();
  });
});
