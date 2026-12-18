// The server's flags of the two FX writes as the panel's code binds them, and back into data for
// the words of the code message (admin-otp-flags.ts). The client never sends them.

/** `TON_USDT: 1234 bps from <row id>` (fx-admin.plan.ts jumpFlag). */
const MOVE = /^(\w+): \d+ bps from (\S+)$/;

/**
 * The plan's flags for the code's binding: the pair and the row it jumps from, without the size of
 * the move. The size adds nothing to the binding (the code names the rate itself, and the row fixes
 * the other end), but for TON_UZS it changes with every 5-minute live rate of the other pair, and
 * would make a code the owner has just received wrong.
 */
export function fxBindingFlags(planFlags: string): string[] {
  if (planFlags === '') return [];
  return planFlags.split('; ').map((flag) => flag.replace(MOVE, '$1: jump from $2'));
}

/** The limit the code was asked under: raising from another one needs a new code. */
export function jumpLimitBindingFlag(currentBps: number): string {
  return `jump limit from ${String(currentBps)}`;
}

export type FxFlag =
  | { readonly kind: 'JUMP' | 'FIRST' | 'FAR'; readonly pair: string }
  | { readonly kind: 'LIMIT'; readonly fromBps: number };

const PAIR_FLAGS = [
  ['JUMP', /^(\w+): jump from \S+$/],
  ['FIRST', /^(\w+): no manual rate in 24 h$/],
  ['FAR', /^(\w+): far from the current rate$/],
] as const;

/** A binding flag as data; null for any other flag. */
export function parseFxFlag(flag: string): FxFlag | null {
  const limit = /^jump limit from (\d{1,5})$/.exec(flag);
  if (limit !== null) return { kind: 'LIMIT', fromBps: Number(limit[1]) };
  for (const [kind, text] of PAIR_FLAGS) {
    const pair = text.exec(flag)?.[1];
    if (pair !== undefined) return { kind, pair };
  }
  return null;
}
