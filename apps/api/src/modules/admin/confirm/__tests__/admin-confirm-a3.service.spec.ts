import type { AdminUser } from '@repo/db';
import { AdminConfirmationBodySchema, type AdminConfirmationBody } from '@repo/shared';
import type { CardPauseService } from '../../../payments/card-pause.service';
import type { ReviewCreditService } from '../../../payments/review-credit.service';
import type { WalletAdminService } from '../../../wallet/wallet-admin.service';
import type { AdminCatalogWriteRepository } from '../../catalog/admin-catalog-write.repository';
import type { AdminBroadcastRepository } from '../../broadcast/admin-broadcast.repository';
import type { AdminPrincipal } from '../../common/admin-request';
import type { AdminPaymentsReadService } from '../../payments/admin-payments-read.service';
import type { AdminFxLimitService } from '../../settings/admin-fx-limit.service';
import type { AdminFxWriteService } from '../../settings/admin-fx-write.service';
import type { AdminUserActionsRepository } from '../../users/admin-user-actions.repository';
import type { AdminConfirmAdminsView } from '../admin-confirm-admins.view';
import { AdminConfirmService } from '../admin-confirm.service';
import type { AdminOtpIssuer } from '../admin-otp.issuer';

// K15 A-3: codes for unblock / unfreeze (always, a known user only) and for a SKU edit (only when
// a price field really changes, decided from the row the server reads).
const USER = 'cmuser000000000000000001';
const SKU = 'cmsku0000000000000000001';

interface Options {
  userExists?: boolean;
  markupBps?: number;
  role?: AdminUser['role'];
  fixed?: bigint | null;
  product?: boolean;
  fxFlags?: string[];
}

function setup(options: Options = {}) {
  const issuer = { issue: jest.fn().mockResolvedValue({ challengeId: 'c1', expiresInSec: 180 }) };
  const userActions = {
    client: () => ({}),
    flags: jest
      .fn()
      .mockResolvedValue(
        options.userExists === false ? null : { isBlocked: true, purchaseFrozen: false },
      ),
  };
  const catalog = {
    transaction: <T>(fn: (tx: never) => Promise<T>) => fn(undefined as never),
    skuProductId: () => Promise.resolve('p1'),
    sku: () =>
      Promise.resolve({
        markupBps: options.markupBps ?? 1500,
        minMarginTiyin: 0n,
        fixedPriceTiyin: options.fixed ?? null,
        quantity: 60,
        supplierSku: null,
        labelUz: '60 UC',
        labelRu: '60 UC ru',
      }),
    product: () =>
      Promise.resolve(
        options.product === false
          ? null
          : {
              id: 'p1',
              nameUz: 'PUBG <b>',
              nameRu: 'PUBG ru',
              skus: [{ id: SKU, markupBps: options.markupBps ?? 1500, fixedPriceTiyin: null }],
            },
      ),
  };
  const fxWrites = { bindingFlags: () => Promise.resolve(options.fxFlags ?? []) };
  const fxLimits = { inForce: () => Promise.resolve({ maxJumpBps: 2000, setAt: null }) };
  const service = new AdminConfirmService(
    issuer as unknown as AdminOtpIssuer,
    {} as WalletAdminService,
    {} as ReviewCreditService,
    {} as CardPauseService,
    {} as AdminPaymentsReadService,
    { ADMIN_CONFIRM_THRESHOLD_TIYIN: 100_000_000n },
    { now: () => new Date('2026-12-10T07:00:00.000Z') },
    {} as AdminConfirmAdminsView,
    userActions as unknown as AdminUserActionsRepository,
    catalog as unknown as AdminCatalogWriteRepository,
    {} as AdminBroadcastRepository,
    fxWrites as unknown as AdminFxWriteService,
    fxLimits as unknown as AdminFxLimitService,
  );
  const principal = {
    sessionId: 's1',
    admin: { id: 'a1', role: options.role ?? 'OWNER' } as AdminUser,
  } as AdminPrincipal;
  return { service, issuer, principal };
}

const body = (raw: object): AdminConfirmationBody => AdminConfirmationBodySchema.parse(raw);

describe('AdminConfirmService K15 A-3', () => {
  it.each(['users.unblock', 'users.unfreeze'] as const)(
    '%s: a code for a known user',
    async (action) => {
      const { service, issuer, principal } = setup();
      await service.create(principal, body({ action, targetId: USER }));
      expect(issuer.issue).toHaveBeenCalledWith(
        expect.objectContaining({ serverFlags: [], subject: { userId: USER } }),
      );
    },
  );

  it('an unknown user: 404, no code', async () => {
    const { service, issuer, principal } = setup({ userExists: false });
    await expect(
      service.create(principal, body({ action: 'users.unblock', targetId: USER })),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(issuer.issue).not.toHaveBeenCalled();
  });

  it('OPERATOR: 404 before anything is read', async () => {
    const { service, issuer, principal } = setup({ role: 'OPERATOR' });
    await expect(
      service.create(principal, body({ action: 'users.unfreeze', targetId: USER })),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(issuer.issue).not.toHaveBeenCalled();
  });

  it('catalog.skuUpdate: a code when the price changes, OTP_NOT_REQUIRED when it does not', async () => {
    const changes = setup({ markupBps: 1500 });
    await changes.service.create(
      changes.principal,
      body({ action: 'catalog.skuUpdate', targetId: SKU, markupBps: 1600 }),
    );
    expect(changes.issuer.issue).toHaveBeenCalledWith(
      expect.objectContaining({
        subject: {
          sku: {
            productUz: 'PUBG <b>',
            productRu: 'PUBG ru',
            labelUz: '60 UC',
            labelRu: '60 UC ru',
          },
        },
      }),
    );

    const same = setup({ markupBps: 1600 });
    await expect(
      same.service.create(
        same.principal,
        body({ action: 'catalog.skuUpdate', targetId: SKU, markupBps: 1600 }),
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(same.issuer.issue).not.toHaveBeenCalled();
  });

  it('catalog.skuUpdate: a new size of a fixed-price package needs a code; of a formula one, not', async () => {
    const fixedRow = setup({ fixed: 1_300_000n });
    await fixedRow.service.create(
      fixedRow.principal,
      body({
        action: 'catalog.skuUpdate',
        targetId: SKU,
        quantity: 75,
        fixedPriceTiyin: '1300000',
      }),
    );
    expect(fixedRow.issuer.issue).toHaveBeenCalledTimes(1);
    const formula = setup();
    await expect(
      formula.service.create(
        formula.principal,
        body({ action: 'catalog.skuUpdate', targetId: SKU, quantity: 75 }),
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(formula.issuer.issue).not.toHaveBeenCalled();
  });

  it('catalog.skuCreate: always a code for a known product (SA M-2), 404 for an unknown one', async () => {
    const create = {
      action: 'catalog.skuCreate',
      targetId: 'cmproduct00000000000000001',
      labelUz: '75 UC',
      labelRu: '75 UC ru',
      quantity: 75,
      markupBps: 0,
      minMarginTiyin: '0',
      isActive: true,
      sort: 1,
    };
    const known = setup();
    await known.service.create(known.principal, body(create)); // a formula package: still a code
    expect(known.issuer.issue).toHaveBeenCalledWith(
      expect.objectContaining({
        subject: {
          sku: {
            productUz: 'PUBG <b>',
            productRu: 'PUBG ru',
            labelUz: '75 UC',
            labelRu: '75 UC ru',
          },
        },
      }),
    );
    const unknown = setup({ product: false });
    await expect(unknown.service.create(unknown.principal, body(create))).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(unknown.issuer.issue).not.toHaveBeenCalled();
  });

  it('catalog.productMarkup: a code naming the product; a stale page 409, an unknown product 404', async () => {
    const asked = body({
      action: 'catalog.productMarkup',
      targetId: 'cmproduct00000000000000001',
      markupBps: 1000,
      packages: [{ id: SKU, markupBps: 1500 }],
    });
    const known = setup();
    await known.service.create(known.principal, asked);
    expect(known.issuer.issue).toHaveBeenCalledWith(
      expect.objectContaining({
        serverFlags: [],
        subject: { product: { nameUz: 'PUBG <b>', nameRu: 'PUBG ru' } },
      }),
    );
    const refused = [
      [setup({ markupBps: 1600 }), 'CATALOG_CHANGED'],
      [setup({ product: false }), 'NOT_FOUND'],
      [setup({ role: 'OPERATOR' }), 'NOT_FOUND'],
    ] as const;
    for (const [one, code] of refused) {
      await expect(one.service.create(one.principal, asked)).rejects.toMatchObject({ code });
      expect(one.issuer.issue).not.toHaveBeenCalled();
    }
  });

  it('fx.set: a code only for a flagged rate, bound to the server’s flags; OWNER only', async () => {
    const asked = body({ action: 'fx.set', pair: 'TON_USDT', rate: '3.1' });
    const fxFlags = ['TON_USDT: jump from r1'];
    const flagged = setup({ fxFlags });
    await flagged.service.create(flagged.principal, asked);
    expect(flagged.issuer.issue).toHaveBeenCalledWith(
      expect.objectContaining({
        serverFlags: fxFlags,
        subject: { fx: { pair: 'TON_USDT', rate: '3.1' } },
      }),
    );
    const plain = setup();
    await expect(plain.service.create(plain.principal, asked)).rejects.toBeDefined();
    expect(plain.issuer.issue).not.toHaveBeenCalled();
    const operator = setup({ fxFlags, role: 'OPERATOR' });
    await expect(operator.service.create(operator.principal, asked)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(operator.issuer.issue).not.toHaveBeenCalled();
  });

  it('fx.jumpLimit: a code only to raise the limit, bound to the limit in force', async () => {
    const raise = setup();
    await raise.service.create(raise.principal, body({ action: 'fx.jumpLimit', maxJumpBps: 2500 }));
    expect(raise.issuer.issue).toHaveBeenCalledWith(
      expect.objectContaining({ serverFlags: ['jump limit from 2000'] }),
    );
    for (const maxJumpBps of [1500, 2000]) {
      const lower = setup();
      const asked = body({ action: 'fx.jumpLimit', maxJumpBps });
      await expect(lower.service.create(lower.principal, asked)).rejects.toBeDefined();
      expect(lower.issuer.issue).not.toHaveBeenCalled();
    }
  });

  it('the skuUpdate body must name a price field', () => {
    expect(
      AdminConfirmationBodySchema.safeParse({ action: 'catalog.skuUpdate', targetId: SKU }).success,
    ).toBe(false);
  });
});
