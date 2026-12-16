import { AdminReasonSchema, AdminSupplierSkuSchema, ProductInputSchema } from '@repo/shared';
import { validationError } from '../../../common/admin/admin-input';
import type { Db } from '../../../infra/prisma/db';
import {
  actorAfter,
  checkedActor,
  type CardAdminActor,
  type CheckedActor,
} from '../../payments/card-admin.input';
import {
  GAME_PRODUCTS,
  GAME_ROUTE,
  GAMES_CATEGORY,
  packCode,
  type GameProduct,
} from './games-catalog';
import type { GamesImportRepository, NewGameProduct } from './games-import.repository';

/** The simulated game supplier of a dry run (apps/worker, D-107). Development databases only. */
export const SIM_GAMES_ROUTE = { adapter: 'SIM_GAMES', priority: 2 } as const;

export interface GamesImportOptions {
  /** The markup of every new package, in basis points; the owner changes it in the panel. */
  readonly markupBps: number;
  /** Also a SIM_GAMES route, switched on. The caller has checked the database is a dev one. */
  readonly simRoute: boolean;
}

/**
 * ADD: nothing of it exists. EXISTS: a product with this slug is there (added before, perhaps edited
 * since). CODE_IN_USE: another product already sells one of these packs.
 */
export type GameOutcome = 'ADD' | 'EXISTS' | 'CODE_IN_USE';

export interface GamePlan {
  readonly game: GameProduct;
  readonly outcome: GameOutcome;
}

const codesOf = (game: GameProduct): string[] =>
  game.lists.flatMap((list) => list.packs.map((pack) => packCode(list, pack)));

/** The rows of a new game: the product, its route and every package switched off. */
export function gameRows(
  game: GameProduct,
  categoryId: string,
  sort: number,
  { markupBps, simRoute }: GamesImportOptions,
): NewGameProduct {
  const packs = game.lists.flatMap((list) => list.packs.map((pack) => ({ list, pack })));
  return {
    product: {
      slug: game.slug,
      categoryId,
      nameUz: game.nameUz,
      nameRu: game.nameRu,
      descriptionUz: game.descriptionUz,
      descriptionRu: game.descriptionRu,
      helpUz: game.helpUz,
      helpRu: game.helpRu,
      // No licensed picture yet: the store draws its empty slot for a path without a file, as it does
      // for Stars and Premium, until the owner uploads one in the panel (D-105).
      imageUrl: `/assets/products/${game.slug}.svg`,
      regionBadge: game.regionBadge,
      deliveryType: 'GAME_ID',
      inputSchema: ProductInputSchema.parse(game.inputSchema),
      isAuto: true,
      isActive: false,
      sort,
    },
    routes: [
      { ...GAME_ROUTE, isEnabled: false },
      ...(simRoute ? [{ ...SIM_GAMES_ROUTE, isEnabled: true }] : []),
    ],
    skus: packs.map(({ list, pack }, index) => {
      const labels = game.labels(pack.quantity);
      return {
        tab: list.tab,
        labelUz: labels.uz,
        labelRu: labels.ru,
        quantity: pack.quantity,
        supplierSku: AdminSupplierSkuSchema.parse(packCode(list, pack)),
        markupBps,
        isActive: false,
        sort: index + 1,
      };
    }),
  };
}

/**
 * Adds the games of games-catalog.ts to the catalog, switched off. Create-only: a product that is
 * there is left alone whole (its packages and routes too), whatever the owner did to it since.
 */
export class GamesImportService {
  constructor(private readonly repository: GamesImportRepository) {}

  /** What `apply` would do now. Writes nothing: the transaction is read-only. */
  plan(): Promise<readonly GamePlan[]> {
    return this.repository.readOnly((tx) => this.planIn(tx));
  }

  /** One transaction: every new game with its audit row, or none of them. */
  async apply(
    options: GamesImportOptions,
    input: { readonly reason: string; readonly actor: CardAdminActor },
  ): Promise<readonly GamePlan[]> {
    const reason = AdminReasonSchema.safeParse(input.reason);
    if (!reason.success) throw validationError('reason');
    const who = { actor: checkedActor(input.actor), reason: reason.data };
    return this.repository.write(async (tx) => {
      const plan = await this.planIn(tx);
      const games = plan.filter(({ outcome }) => outcome === 'ADD').map(({ game }) => game);
      if (games.length === 0) return plan;
      const categoryId = await this.categoryFor(tx, who);
      const lastSort = await this.repository.lastProductSort(tx);
      for (const [index, game] of games.entries()) {
        const rows = gameRows(game, categoryId, lastSort + 1 + index, options);
        const productId = await this.repository.createProduct(tx, rows);
        await this.repository.createAudit(tx, {
          action: 'PRODUCT_CREATE',
          targetType: 'Product',
          targetId: productId,
          after: {
            ...actorAfter(who.actor),
            slug: game.slug,
            isActive: false,
            markupBps: options.markupBps,
            routes: rows.routes.map(({ adapter, isEnabled }) => ({
              adapter,
              isEnabled: isEnabled === true,
            })),
            skus: rows.skus.map(({ tab, quantity, supplierSku }) => ({
              tab: tab ?? null,
              quantity,
              supplierSku: supplierSku ?? null,
            })),
          },
          reason: who.reason,
          ip: who.actor.ip,
        });
      }
      return plan;
    });
  }

  private async planIn(tx: Db): Promise<readonly GamePlan[]> {
    const slugs = await this.repository.existingSlugs(
      tx,
      GAME_PRODUCTS.map((game) => game.slug),
    );
    const used = await this.repository.usedCodes(tx, GAME_PRODUCTS.flatMap(codesOf));
    return GAME_PRODUCTS.map((game) => {
      if (slugs.has(game.slug)) return { game, outcome: 'EXISTS' };
      return { game, outcome: codesOf(game).some((c) => used.has(c)) ? 'CODE_IN_USE' : 'ADD' };
    });
  }

  private async categoryFor(
    tx: Db,
    { actor, reason }: { readonly actor: CheckedActor; readonly reason: string },
  ): Promise<string> {
    const found = await this.repository.categoryId(tx, GAMES_CATEGORY.slug);
    if (found !== null) return found;
    const id = await this.repository.createCategory(tx, { ...GAMES_CATEGORY });
    await this.repository.createAudit(tx, {
      action: 'CATEGORY_CREATE',
      targetType: 'Category',
      targetId: id,
      after: { ...actorAfter(actor), ...GAMES_CATEGORY },
      reason,
      ip: actor.ip,
    });
    return id;
  }
}
