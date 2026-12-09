import { fakeContext, fakeRequest } from '../../auth/__tests__/guard-context';
import type { AuthUser } from '../../auth/auth-user';
import { AppError } from '../../exceptions/app-error';
import { BetaGateGuard } from '../beta-gate.guard';

const contextFor = (authUser: AuthUser | undefined) =>
  fakeContext(fakeRequest({ method: 'POST', ...(authUser === undefined ? {} : { authUser }) }))
    .context;

const user = (telegramId: bigint): AuthUser => ({ id: 'u1', telegramId, channel: 'tg' });

function codeOf(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
  return undefined;
}

describe('BetaGateGuard', () => {
  const closed = new BetaGateGuard({
    BETA_MODE: 'closed',
    BETA_ALLOWLIST_TELEGRAM_IDS: [700n],
  });

  it('lets an allowlisted account through', () => {
    expect(closed.canActivate(contextFor(user(700n)))).toBe(true);
  });

  it('refuses everyone else with 403 BETA_CLOSED (its own code, never the generic 403 → 404)', () => {
    let thrown: unknown;
    try {
      closed.canActivate(contextFor(user(701n)));
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(AppError);
    expect(thrown).toMatchObject({ code: 'BETA_CLOSED', status: 403 });
  });

  it('without a session it is UNAUTHORIZED, not BETA_CLOSED', () => {
    expect(codeOf(() => closed.canActivate(contextFor(undefined)))).toBe('UNAUTHORIZED');
  });

  it('open (or unset) lets everyone through', () => {
    const open = new BetaGateGuard({ BETA_MODE: 'open', BETA_ALLOWLIST_TELEGRAM_IDS: [] });
    const unset = new BetaGateGuard({ BETA_ALLOWLIST_TELEGRAM_IDS: [] });
    expect(open.canActivate(contextFor(user(701n)))).toBe(true);
    expect(unset.canActivate(contextFor(user(701n)))).toBe(true);
  });
});
