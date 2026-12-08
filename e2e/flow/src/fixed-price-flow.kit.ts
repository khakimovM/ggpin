import { randomBytes } from 'node:crypto';
import {
  CatalogProductDetailSchema,
  CreateOrderResponseSchema,
  OrderDetailSchema,
  QuoteResponseSchema,
  ValidateRecipientResponseSchema,
  type Locale,
} from '@repo/shared';
import {
  newKey,
  type PaymentsE2e,
} from '../../../apps/api/src/modules/payments/__tests__/payments-e2e.helpers';
import { fund } from './premium-flow.fixtures';

// The store side of the fixed-price flow specs (D-87), each step through the real HTTP routes with
// a Mini App bearer: the public catalog, POST /recipients/validate (answered by the worker's real
// consumer over the dry-run simulator), POST /quotes by pack or by typed quantity, POST /orders.
// The wallet is funded by a confirmed TOPUP entry (premium-flow.fixtures.ts `fund`; the top-up flow
// itself is topup-flow.e2e-spec.ts). Plus the database reads the specs assert on.

export interface FlowBuyer {
  readonly id: string;
  readonly bearer: Record<string, string>;
  readonly funded: bigint;
}

export type Choice = { readonly skuId: string } | { readonly quantity: number };

export interface FixedKitDeps {
  readonly e2e: PaymentsE2e;
  readonly productId: () => string;
  /** Filled for the spec's cleanup. */
  readonly userIds: string[];
  readonly orderIds: Set<string>;
}

export function fixedPriceFlowKit(deps: FixedKitDeps) {
  const { e2e, productId, userIds, orderIds } = deps;
  const sfx = randomBytes(4).toString('hex');
  let seq = 0;

  async function buyer(locale: Locale, fundTiyin: bigint): Promise<FlowBuyer> {
    const user = await e2e.newUser({ locale });
    userIds.push(user.id);
    await fund(e2e.db(), (key) => e2e.redis().del(key), user.id, fundTiyin);
    return { ...user, funded: fundTiyin };
  }

  /** A username unique to this run that the simulator answers FOUND for. */
  const username = (): string => `fixed${sfx}_${String(++seq)}`;

  /** The public product page (no session): its packs and their display prices. */
  async function catalogOf(locale: Locale = 'uz') {
    const { slug } = await e2e.db().product.findUniqueOrThrow({ where: { id: productId() } });
    const res = await e2e.get(`/catalog/products/${slug}?locale=${locale}`, null);
    expect(res.status).toBe(200);
    const detail = CatalogProductDetailSchema.parse(res.body.data);
    const priceOf = (skuId: string): string | null | undefined =>
      detail.skus.find((sku) => sku.id === skuId)?.fromPriceTiyin;
    return { detail, priceOf };
  }

  /** validate (200), then POST /quotes for the choice: the raw reply. */
  async function quoteReply(user: FlowBuyer, choice: Choice) {
    const checked = await e2e.send('POST', '/recipients/validate', user.bearer, {
      productId: productId(),
      input: { username: username() },
    });
    expect(checked.status).toBe(200);
    const { recipientToken } = ValidateRecipientResponseSchema.parse(checked.body.data);
    return e2e.send('POST', '/quotes', user.bearer, {
      productId: productId(),
      recipientToken,
      ...choice,
    });
  }

  /** A quote that must be issued (201): the parsed answer and its stored row. */
  async function quote(user: FlowBuyer, choice: Choice) {
    const res = await quoteReply(user, choice);
    expect(res.status).toBe(201);
    const shown = QuoteResponseSchema.parse(res.body.data);
    const row = await e2e.db().quote.findUniqueOrThrow({ where: { id: shown.quoteId } });
    return { shown, row };
  }

  /** A quote that must be refused: the status and the error code. */
  async function refusal(user: FlowBuyer, choice: Choice) {
    const res = await quoteReply(user, choice);
    return [res.status, res.body.error?.code] as const;
  }

  async function placed(user: FlowBuyer, quoteId: string) {
    const res = await e2e.send(
      'POST',
      '/orders',
      { ...user.bearer, 'idempotency-key': newKey() },
      { quoteId },
    );
    expect(res.status).toBe(201);
    const created = CreateOrderResponseSchema.parse(res.body.data).order;
    orderIds.add(created.id);
    return created;
  }

  async function detail(user: FlowBuyer, orderId: string) {
    const res = await e2e.get(`/orders/${orderId}?locale=uz`, user);
    expect(res.status).toBe(200);
    return OrderDetailSchema.parse(res.body.data);
  }

  /** The user's ledger, oldest first: [kind, amount, refType, refId]. */
  async function ledgerOf(userId: string) {
    const rows = await e2e.db().ledgerEntry.findMany({
      where: { userId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((e) => [e.kind, e.amountTiyin, e.refType, e.refId] as const);
  }

  /** The amounts (nanotons) of the TON transfers made for an order's attempts. */
  async function transfersOf(orderId: string): Promise<bigint[]> {
    const rows = await e2e.db().tonTransfer.findMany({
      where: { attempt: { orderId } },
      select: { amountNanoTon: true },
    });
    return rows.map((r) => r.amountNanoTon);
  }

  return { buyer, catalogOf, quote, refusal, placed, detail, ledgerOf, transfersOf };
}
