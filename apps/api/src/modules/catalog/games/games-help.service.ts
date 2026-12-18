import { AdminReasonSchema } from '@repo/shared';
import { validationError } from '../../../common/admin/admin-input';
import type { Db } from '../../../infra/prisma/db';
import { actorAfter, checkedActor, type CardAdminActor } from '../../payments/card-admin.input';
import { GAME_PRODUCTS, type GameProduct } from './games-catalog';
import type { GameHelpRow, GamesImportRepository } from './games-import.repository';

/**
 * FILL: the stored product has no "how do I find my id" text in either language and the catalog has
 * one. SAME: it already has the catalog's. KEPT: it has a text of its own (the owner's, from the
 * panel), which is never replaced. NONE: the catalog has no text either. MISSING: no such product.
 */
export type HelpOutcome = 'FILL' | 'SAME' | 'KEPT' | 'NONE' | 'MISSING';

export interface HelpPlan {
  readonly game: GameProduct;
  readonly outcome: HelpOutcome;
}

interface HelpStep extends HelpPlan {
  readonly id: string | null;
}

function outcomeOf(game: GameProduct, row: GameHelpRow | undefined): HelpOutcome {
  if (row === undefined) return 'MISSING';
  if (row.helpUz === game.helpUz && row.helpRu === game.helpRu) {
    return game.helpUz === null ? 'NONE' : 'SAME';
  }
  if (row.helpUz !== null || row.helpRu !== null) return 'KEPT';
  return game.helpUz === null || game.helpRu === null ? 'NONE' : 'FILL';
}

/**
 * Writes the help text of games-catalog.ts into a game added before it had one (`catalog-games
 * --sync-help`). Only a product whose two help columns are both empty is written, and nothing else of
 * it: a text the owner typed in the panel stays. Being on sale does not matter; the text moves no
 * money and changes no form. Each write has its audit row with the before and after.
 */
export class GamesHelpService {
  constructor(private readonly repository: GamesImportRepository) {}

  /** What `apply` would do now, in a read-only transaction. */
  plan(): Promise<readonly HelpPlan[]> {
    return this.repository.readOnly((tx) => this.steps(tx));
  }

  /** One transaction: every filled text with its audit row, or none of them. */
  async apply(input: {
    readonly reason: string;
    readonly actor: CardAdminActor;
  }): Promise<readonly HelpPlan[]> {
    const reason = AdminReasonSchema.safeParse(input.reason);
    if (!reason.success) throw validationError('reason');
    const actor = checkedActor(input.actor);
    return this.repository.write(async (tx) => {
      // Locked before they are read: a panel edit of the text cannot land between the two.
      await this.repository.lockProducts(
        tx,
        GAME_PRODUCTS.map(({ slug }) => slug),
      );
      const steps = await this.steps(tx);
      for (const { game, id, outcome } of steps) {
        if (outcome !== 'FILL' || id === null || game.helpUz === null || game.helpRu === null) {
          continue;
        }
        const help = { helpUz: game.helpUz, helpRu: game.helpRu };
        await this.repository.fillEmptyHelp(tx, id, help);
        await this.repository.createAudit(tx, {
          action: 'PRODUCT_UPDATE',
          targetType: 'Product',
          targetId: id,
          before: { helpUz: null, helpRu: null },
          after: { ...actorAfter(actor), ...help },
          reason: reason.data,
          ip: actor.ip,
        });
      }
      return steps.map(({ game, outcome }) => ({ game, outcome }));
    });
  }

  private async steps(tx: Db): Promise<readonly HelpStep[]> {
    const rows = await this.repository.helps(
      tx,
      GAME_PRODUCTS.map(({ slug }) => slug),
    );
    return GAME_PRODUCTS.map((game) => {
      const row = rows.find(({ slug }) => slug === game.slug);
      return { game, id: row?.id ?? null, outcome: outcomeOf(game, row) };
    });
  }
}
