import { FulfillmentAlertRenderer } from '../fulfillment-alert.renderer';
import { FLOOR_BOOK } from './fulfillment-alert.sku-fixtures';
import { fakeSources } from './order-notify.test-fixtures';

// K4 review finding 2: the S12 bounce check's owner alerts. `tonBounceUnverified` is grouped (the
// hour of the reconciler's look, no row); `tonBounceWitnessDisagrees` names the transfer.
// Synthetic rows only.

const NOW = new Date('2030-01-01T09:00:00.000Z');
const TRANSFER = {
  id: 'cmtransfer1',
  seqno: 42,
  amountNanoTon: 1_500_000_000n,
  toAddress: `0:${'f'.repeat(64)}`,
  attempt: { order: { id: 'cmorder1', number: 1042, status: 'NEEDS_REVIEW' } },
};

const renderer = new FulfillmentAlertRenderer(
  fakeSources({ tonTransfer: () => Promise.resolve(TRANSFER) }),
  { now: () => NOW },
  FLOOR_BOOK,
);

describe('bounce witness alerts (K4 review 2)', () => {
  it('tonBounceUnverified prints the Tashkent hour and the threshold, no row', async () => {
    const text = await renderer.render('tonBounceUnverified', '525969');
    expect(text).toContain('01.01.2030 14:00');
    expect(text).toContain('6 soatdan');
    expect(await renderer.render('tonBounceUnverified', 'cmorder1')).toContain('Soat: ?');
  });

  it('tonBounceWitnessDisagrees names the order and the transfer', async () => {
    const text = await renderer.render('tonBounceWitnessDisagrees', 'cmtransfer1');
    expect(text).toContain('#1042');
    expect(text).toContain('cmtransfer1');
    expect(text).not.toContain('f'.repeat(64));
  });
});
