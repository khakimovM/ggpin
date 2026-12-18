// Which audited actions have after-commit effects, and the target type each is written with
// (order-effects-plan.ts plans them). Apart from the plan so that file stays one rule.
import { TON_TX_HINT_ACTION } from './tx-hint';

/** The two `AuditLog` columns the action table reads. */
interface ActionRow {
  readonly action: string;
  readonly targetType: string;
}

/** The audited actions that have effects (`AuditLog.action`). Anything else plans nothing. */
export const ORDER_EFFECTS_ACTIONS = {
  reviewResolve: 'ORDER_REVIEW_RESOLVE',
  retry: 'ORDER_RETRY',
  fxSet: 'FX_SET',
  fxJumpLimit: 'FX_JUMP_LIMIT',
  tonTxHint: TON_TX_HINT_ACTION,
} as const;
export type OrderEffectsAction = (typeof ORDER_EFFECTS_ACTIONS)[keyof typeof ORDER_EFFECTS_ACTIONS];

/**
 * `AuditLog.action` of the owner's refund of a DELIVERED order (admin panel or owner CLI, p9 S10).
 * The database lets an order leave DELIVERED for REFUNDED only with this row in the same
 * transaction (migration 20261128100000_p11_ledger_links, ggpin_order_delivered_refund_audit_check,
 * which spells the literal; packages/db holds the two equal in a unit test). Not in
 * ORDER_EFFECTS_ACTIONS: its effects are planned by the refund feature itself.
 */
export const ORDER_REFUND_AUDIT_ACTION = 'ORDER_REFUND';

/**
 * The `AuditLog.targetType` each action is written with (order-admin.repository.ts,
 * needs-review-resolve.ts, fx-admin.repository.ts, admin-fx-limit.repository.ts, the S9f hint
 * command). A row of a known action with another target type plans nothing: its `targetId` is not
 * what the plan would take it for.
 */
const TARGET_TYPE_OF: Readonly<Record<OrderEffectsAction, string>> = Object.freeze({
  [ORDER_EFFECTS_ACTIONS.reviewResolve]: 'Order',
  [ORDER_EFFECTS_ACTIONS.retry]: 'Order',
  [ORDER_EFFECTS_ACTIONS.fxSet]: 'FxRate',
  [ORDER_EFFECTS_ACTIONS.fxJumpLimit]: 'FxJumpLimit',
  [ORDER_EFFECTS_ACTIONS.tonTxHint]: 'TonTransfer',
});

/** The row's action when it is one with effects AND written on its own target type, else null. */
export function effectsActionOf(audit: ActionRow): OrderEffectsAction | null {
  const action = Object.values(ORDER_EFFECTS_ACTIONS).find((known) => known === audit.action);
  return action !== undefined && TARGET_TYPE_OF[action] === audit.targetType ? action : null;
}

/** True for a row whose effects the audit-effects sweep replays (action on its own target type). */
export function hasOrderEffects(audit: ActionRow): boolean {
  return effectsActionOf(audit) !== null;
}
