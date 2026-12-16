import { isDeepStrictEqual } from 'node:util';
import { AdminReasonSchema, ProductInputSchema, type ProductInput } from '@repo/shared';
import { validationError } from '../../../common/admin/admin-input';
import type { Db } from '../../../infra/prisma/db';
import { actorAfter, checkedActor, type CardAdminActor } from '../../payments/card-admin.input';
import { GAME_PRODUCTS, type GameProduct } from './games-catalog';
import type { GameFormRow, GamesImportRepository } from './games-import.repository';

/**
 * SYNC: the stored form differs from games-catalog.ts and may be replaced. SAME: nothing to do.
 * MISSING: no such product. ACTIVE: it is on sale, so it is left alone. OTHER_FIELDS: not our form
 * (another delivery type, an unreadable form, other field keys), so replacing it is not a repair.
 */
export type FormOutcome = 'SYNC' | 'SAME' | 'MISSING' | 'ACTIVE' | 'OTHER_FIELDS';

export interface FormPlan {
  readonly game: GameProduct;
  readonly outcome: FormOutcome;
}

interface FormStep extends FormPlan {
  readonly id: string | null;
  readonly before: ProductInput;
  readonly after: ProductInput;
}

function stepOf(game: GameProduct, row: GameFormRow | undefined): FormStep {
  const after = ProductInputSchema.parse(game.inputSchema);
  const stored = ProductInputSchema.safeParse(row?.inputSchema);
  const before = stored.success ? stored.data : [];
  const step = (outcome: FormOutcome): FormStep => ({
    game,
    outcome,
    id: row?.id ?? null,
    before,
    after,
  });
  if (row === undefined) return step('MISSING');
  const keys = (form: ProductInput): string[] => form.map(({ key }) => key);
  if (row.deliveryType !== 'GAME_ID' || !isDeepStrictEqual(keys(before), keys(after))) {
    return step('OTHER_FIELDS');
  }
  if (isDeepStrictEqual(before, after)) return step('SAME');
  return step(row.isActive ? 'ACTIVE' : 'SYNC');
}

/**
 * Brings the id form (`inputSchema`) of a switched-off game to the one in games-catalog.ts: the panel
 * cannot edit it. Nothing else of the product is touched, and the field keys never change. A check
 * or a quote made with the old form is checked again at the purchase (gameRecipientGap).
 */
export class GamesFormService {
  constructor(private readonly repository: GamesImportRepository) {}

  /** What `apply` would do now, in a read-only transaction. */
  plan(): Promise<readonly FormPlan[]> {
    return this.repository.readOnly((tx) => this.steps(tx));
  }

  /** One transaction: every changed form with its audit row, or none of them. */
  async apply(input: {
    readonly reason: string;
    readonly actor: CardAdminActor;
  }): Promise<readonly FormPlan[]> {
    const reason = AdminReasonSchema.safeParse(input.reason);
    if (!reason.success) throw validationError('reason');
    const actor = checkedActor(input.actor);
    return this.repository.write(async (tx) => {
      // Locked before they are read: the panel cannot switch a game on between the two.
      await this.repository.lockProducts(
        tx,
        GAME_PRODUCTS.map(({ slug }) => slug),
      );
      const steps = await this.steps(tx);
      for (const { id, outcome, before, after } of steps) {
        if (outcome !== 'SYNC' || id === null) continue;
        await this.repository.updateInactiveForm(tx, id, after);
        await this.repository.createAudit(tx, {
          action: 'PRODUCT_UPDATE',
          targetType: 'Product',
          targetId: id,
          before: { inputSchema: before },
          after: { ...actorAfter(actor), inputSchema: after },
          reason: reason.data,
          ip: actor.ip,
        });
      }
      return steps;
    });
  }

  private async steps(tx: Db): Promise<readonly FormStep[]> {
    const rows = await this.repository.forms(
      tx,
      GAME_PRODUCTS.map(({ slug }) => slug),
    );
    return GAME_PRODUCTS.map((game) =>
      stepOf(
        game,
        rows.find(({ slug }) => slug === game.slug),
      ),
    );
  }
}
