import { Logger } from '@nestjs/common';
import { describeErrorForLog } from '@repo/shared';
import { AesGcmError } from '../../crypto/aes-gcm';
import { AdapterTransientError } from '../fulfillment-adapter';
import type { RawAnswer } from './fragment-answers';
import { applySetCookies, cookieHeader, type FragmentJar } from './fragment-cookie-jar';
import type { FragmentAdapterMethod, FragmentProductSpec } from './fragment-forms';
import { FragmentHttpError, type FragmentHttp, type FragmentResponse } from './fragment-http';
import { fragmentPageState } from './fragment-login-state';
import { FRAGMENT_ORIGIN } from './fragment-page';
import type { FragmentLane, FragmentRateLimiter } from './fragment-rate-limit';
import { sessionReadiness, type SessionReadiness } from './fragment-readiness';
import type { FragmentSessionRepository, SessionRow } from './fragment-session.repository';
import {
  FragmentJarFormatError,
  FragmentSessionKeyMissingError,
  type FragmentSessionStore,
} from './fragment-session.store';

// The real adapter's way to fragment.com's internal API (phase 5 S8): `POST /api?hash=<hash>` with
// the session's cookies, through FragmentHttp (host allowlist, no redirects, hard timeout, size
// cap). For EVERY request, in this order — so a request that cannot be made costs nothing:
//
// 1. the caller's signal has not aborted (never a new request after the deadline, S3b gate I-1);
// 2. the ACTIVE session is READY (fragment-readiness.ts: seen logged in by the keep-alive,
//    recently, no failure since — fail-closed before paying, S7 N9) and its blob opens;
// 3. a token of the lane is taken (fragment-rate-limit.ts, audit I-2);
// 4. the request; every Set-Cookie is applied and the jar stored again (compare-and-set on the
//    row as read, so an import meanwhile is never overwritten, S7 audit N-1).
//
// A `hash` Fragment no longer accepts (the parse layer says STALE_HASH) makes the client read the
// product's page once for a new one (docs/suppliers/fragment.md §2) and repeat the call once.
// Anything that keeps us from an answer is a FragmentUnavailableError with a fixed code: never a
// cookie, the hash, a form value or a body (they hold the recipient's username).

export type FragmentUnavailableCode =
  | Exclude<SessionReadiness, 'READY'>
  | 'NO_KEY'
  | 'BAD_BLOB'
  | 'NO_HASH'
  | 'LOGGED_OUT'
  | 'BAD_PAGE'
  | 'SESSION_CHANGED'
  | 'RATE_LIMITED'
  | 'LINK_EXPIRED'
  | 'ADAPTER_DOWN'
  | 'ABORTED'
  | 'BUSY'
  | 'HTTP_STATUS'
  | FragmentHttpError['code'];

/** "Not now": nothing was sent (AdapterTransientError: the last try holds with NO_ADAPTER). */
export class FragmentUnavailableError extends AdapterTransientError {
  constructor(readonly code: FragmentUnavailableCode) {
    super(`fragment.com could not be asked: ${code}`);
    this.name = 'FragmentUnavailableError';
  }
}

/**
 * The parse layer threw on an answer (CR #7): an answer we cannot read is a shape we do not know,
 * never a "not now". The adapter treats it like a SHAPE answer of `method`.
 */
export class FragmentShapeError extends Error {
  constructor(readonly method: FragmentAdapterMethod) {
    super(`an answer of ${method} could not be parsed`);
    this.name = 'FragmentShapeError';
  }
}

/**
 * The session one `prepare` started with (CR #6): its search, init and link all run on that row.
 * Another ACTIVE row in between (an import, a failover) stops the payment; nothing was sent.
 */
export interface SessionPin {
  id: string | null;
}

export interface FragmentApiDeps {
  readonly http: FragmentHttp;
  readonly sessions: Pick<FragmentSessionRepository, 'active'>;
  readonly store: Pick<FragmentSessionStore, 'open' | 'save'>;
  readonly limiter: FragmentRateLimiter;
  /** How old the keep-alive's last OK may be (FRAGMENT_KEEPALIVE_EVERY_MS x HEALTH_TTL_PERIODS). */
  readonly maxOkAgeMs: number;
  readonly now?: () => Date;
}

/** Whether the parse layer said the call's `hash` is stale. */
export type StaleHashTest<A> = (answer: A) => boolean;

/** The XHR identity of the page's own calls (guess, docs/suppliers/fragment.md §3). */
const API_ACCEPT = 'application/json, text/javascript, */*; q=0.01';

/** One call's arguments, carried through the stale-hash repeat. */
interface Call<A> {
  readonly spec: FragmentProductSpec;
  readonly method: FragmentAdapterMethod;
  readonly fields: Readonly<Record<string, string>>;
  readonly lane: FragmentLane;
  readonly signal: AbortSignal;
  readonly parse: (raw: RawAnswer) => A;
  readonly pin: SessionPin;
}

interface OpenSession {
  readonly row: SessionRow;
  readonly jar: FragmentJar;
}

/** What the adapter needs of the client (tests give a fake). */
export type FragmentApi = Pick<FragmentApiClient, 'call'>;

export class FragmentApiClient {
  private readonly logger = new Logger(FragmentApiClient.name);

  constructor(private readonly deps: FragmentApiDeps) {}

  /**
   * One API call (repeated once with a new page `hash` when the first answer says it is stale).
   * `pin`: the calls of one prepare share it, so they all run on the same session row (CR #6).
   */
  async call<A>(
    spec: FragmentProductSpec,
    method: FragmentAdapterMethod,
    fields: Readonly<Record<string, string>>,
    lane: FragmentLane,
    signal: AbortSignal,
    parse: (raw: RawAnswer) => A,
    isStaleHash: StaleHashTest<A>,
    pin: SessionPin = { id: null },
  ): Promise<A> {
    const call: Call<A> = { spec, method, fields, lane, signal, parse, pin };
    const first = await this.post(call, null);
    if (!isStaleHash(first)) return first;
    return this.post(call, await this.refreshHash(spec, lane, signal, pin));
  }

  private async post<A>(call: Call<A>, freshHash: string | null): Promise<A> {
    const { spec, method, fields, lane, signal } = call;
    const session = await this.before(signal, call.pin);
    const hash = freshHash ?? session.jar.pageHash;
    if (hash === null) {
      // No hash stored yet: read the page first (it stores the jar again, so start over from it).
      return this.post(call, await this.refreshHash(spec, lane, signal, call.pin));
    }
    this.takeToken(lane);
    const response = await this.send(signal, {
      method: 'POST',
      path: `/api?hash=${encodeURIComponent(hash)}`,
      cookieHeader: cookieHeader(session.jar),
      form: { ...fields, method },
      headers: {
        accept: API_ACCEPT,
        origin: FRAGMENT_ORIGIN,
        referer: `${FRAGMENT_ORIGIN}${spec.pagePath}`,
        'x-requested-with': 'XMLHttpRequest',
      },
    });
    await this.keepCookies(session, response.setCookies, null);
    // A rate limit or a server error is transient, whatever the body says (HTTP semantics).
    if (response.status === 429 || response.status >= 500) {
      throw new FragmentUnavailableError('BUSY');
    }
    try {
      return call.parse({ status: response.status, body: response.body });
    } catch {
      throw new FragmentShapeError(method);
    }
  }

  /**
   * Reads the product's page for a new API `hash` and stores it in the jar. The page must be the
   * logged-in page (fragment-login-state.ts). TODO(fixtures): S7 audit L-3 — which markers tell
   * the two states apart, and whether the hash depends on the page, come from the recording.
   */
  private async refreshHash(
    spec: FragmentProductSpec,
    lane: FragmentLane,
    signal: AbortSignal,
    pin: SessionPin,
  ): Promise<string> {
    const session = await this.before(signal, pin);
    this.takeToken(lane);
    const response = await this.send(signal, {
      method: 'GET',
      path: spec.pagePath,
      cookieHeader: cookieHeader(session.jar),
    });
    if (response.status !== 200) {
      await this.keepCookies(session, response.setCookies, null);
      throw new FragmentUnavailableError('HTTP_STATUS');
    }
    const page = fragmentPageState(response.body);
    if (page.state !== 'LOGGED_IN') {
      await this.keepCookies(session, response.setCookies, null);
      throw new FragmentUnavailableError(page.state);
    }
    await this.keepCookies(session, response.setCookies, page.apiHash);
    return page.apiHash;
  }

  /** Steps 1 and 2: the deadline, then a READY session (the pinned one) whose blob opens. */
  private async before(signal: AbortSignal, pin: SessionPin): Promise<OpenSession> {
    if (signal.aborted) throw new FragmentUnavailableError('ABORTED');
    const row = await this.deps.sessions.active();
    const now = (this.deps.now ?? (() => new Date()))();
    const readiness = sessionReadiness(row, now.getTime(), this.deps.maxOkAgeMs);
    if (readiness !== 'READY' || row === null) {
      throw new FragmentUnavailableError(readiness === 'READY' ? 'NO_SESSION' : readiness);
    }
    if (pin.id === null) pin.id = row.id;
    else if (pin.id !== row.id) throw new FragmentUnavailableError('SESSION_CHANGED');
    if (signal.aborted) throw new FragmentUnavailableError('ABORTED');
    try {
      return { row, jar: this.deps.store.open(row.cookiesEnc) };
    } catch (error) {
      if (error instanceof FragmentSessionKeyMissingError) {
        throw new FragmentUnavailableError('NO_KEY');
      }
      if (error instanceof AesGcmError || error instanceof FragmentJarFormatError) {
        throw new FragmentUnavailableError('BAD_BLOB');
      }
      throw error;
    }
  }

  private takeToken(lane: FragmentLane): void {
    if (!this.deps.limiter.take(lane)) throw new FragmentUnavailableError('RATE_LIMITED');
  }

  private async send(
    signal: AbortSignal,
    request: Parameters<FragmentHttp['request']>[0],
  ): Promise<FragmentResponse> {
    try {
      return await this.deps.http.request({ ...request, signal });
    } catch (error) {
      if (error instanceof FragmentHttpError) throw new FragmentUnavailableError(error.code);
      throw error;
    }
  }

  /**
   * Step 4: Set-Cookie (and a new page hash) into the jar, stored against the row as it was read.
   * A failed store is logged and does not fail the call: the answer is still Fragment's answer,
   * and the next request starts again from the stored jar.
   */
  private async keepCookies(
    session: OpenSession,
    setCookies: readonly string[],
    pageHash: string | null,
  ): Promise<void> {
    let { jar, changed } = applySetCookies(session.jar, setCookies);
    if (pageHash !== null && pageHash !== jar.pageHash) {
      jar = { cookies: jar.cookies, pageHash };
      changed = true;
    }
    if (!changed) return;
    try {
      const saved = await this.deps.store.save(session.row, jar);
      if (!saved) this.logger.warn(`fragment session ${session.row.id}: jar moved, not stored`);
    } catch (error) {
      this.logger.error(
        `fragment session ${session.row.id}: jar not stored: ${describeErrorForLog(error)}`,
      );
    }
  }
}
