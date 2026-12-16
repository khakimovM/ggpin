// The order list of the simulated game supplier (D-108): like the real one it gives every accepted
// order a new id, has no idempotency key and no place for our reference. In memory, no network.

export interface SimulatedOrder {
  readonly id: string;
  /** Ours, for tests only: the supplier itself does not know it and `lookup` never uses it. */
  readonly ourRef: string;
  readonly supplierSku: string;
  readonly playerId: string;
  readonly zone: string | null;
  readonly createdAtMs: number;
  /** Not in the list before this moment. */
  readonly listedAtMs: number;
  /** PROCESSING before this moment, then `outcome`. */
  readonly doneAtMs: number;
  readonly outcome: 'COMPLETED' | 'FAILED';
}

export type NewSimulatedOrder = Omit<SimulatedOrder, 'id'>;

/** How long a SLOW top-up takes, and when a LATE_ID order shows in the list. Tests shorten them. */
export const SIM_SLOW_TOPUP_MS = 45_000;
export const SIM_LATE_ID_MS = 10_000;

export class SimulatedOrderBook {
  slowTopupMs = SIM_SLOW_TOPUP_MS;
  lateIdMs = SIM_LATE_ID_MS;
  private readonly orders: SimulatedOrder[] = [];

  /** Every call is another order: a caller that sends twice has paid twice. */
  add(order: NewSimulatedOrder): SimulatedOrder {
    const added = { ...order, id: `sim-order-${String(this.orders.length + 1)}-${order.ourRef}` };
    this.orders.push(added);
    return added;
  }

  byId(id: string): SimulatedOrder | null {
    return this.orders.find((order) => order.id === id) ?? null;
  }

  listed(nowMs: number): readonly SimulatedOrder[] {
    return this.orders.filter((order) => order.listedAtMs <= nowMs);
  }

  all(): readonly SimulatedOrder[] {
    return [...this.orders];
  }
}
