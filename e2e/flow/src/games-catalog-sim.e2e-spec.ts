import { ProductInputSchema } from '@repo/shared';
import { GAME_PRODUCTS } from '../../../apps/api/src/modules/catalog/games/games-catalog';
import { gameRows } from '../../../apps/api/src/modules/catalog/games/games-import.service';
import { buypinGameNeedsZone } from '../../../apps/worker/src/adapters/buypin/buypin-games';
import { parseBuypinSku } from '../../../apps/worker/src/adapters/buypin/buypin-sku';
import { SimulatedGamesAdapter } from '../../../apps/worker/src/adapters/simulator/simulated-games.adapter';
import { SimulatedGamesPrices } from '../../../apps/worker/src/adapters/simulator/simulated-games-prices';
import { SimulatorScript } from '../../../apps/worker/src/adapters/simulator/simulator-script';
import { buildE2eEnv } from '../../../apps/worker/src/config/__tests__/e2e-env';

// The games `catalog-games` adds (apps/api) as the worker reads them: every pack code is one the
// BuyPin adapter takes, and the dry run's SIM_GAMES prices every pack and finds a player of every
// form. The order itself is games-order-flow.e2e-spec.ts. No database.

const env = buildE2eEnv();
const prices = new SimulatedGamesPrices(env);
const adapter = new SimulatedGamesAdapter(env, new SimulatorScript());

describe.each(GAME_PRODUCTS.map((game) => [game.slug, game] as const))('%s', (slug, game) => {
  const { product, skus } = gameRows(game, 'cat', 1, { markupBps: 1_000, simRoute: true });
  const packs = skus.map(({ quantity, supplierSku }, index) => ({
    id: `sku${String(index)}`,
    quantity,
    supplierSku: supplierSku ?? null,
  }));
  const fields = ProductInputSchema.parse(product.inputSchema).map(({ key }) => key);

  it('its codes belong to BuyPin lists whose players the form asks for', () => {
    for (const { supplierSku } of packs) {
      const code = parseBuypinSku(supplierSku);
      if (code === null) throw new Error(`not a BuyPin code: ${String(supplierSku)}`);
      expect(fields.includes('zone')).toBe(buypinGameNeedsZone(code.game));
    }
  });

  it('SIM_GAMES prices every pack and finds the player', async () => {
    const lines = await prices.costs({
      productId: 'p1',
      slug,
      allowCustomQty: false,
      skus: packs,
    });
    expect(lines.map(({ skuId }) => skuId)).toEqual(packs.map(({ id }) => id));
    const input = Object.fromEntries(fields.map((key) => [key, '123456789']));
    await expect(adapter.validateRecipient({ id: 'p1', slug }, input)).resolves.toMatchObject({
      status: 'FOUND',
    });
  });
});
