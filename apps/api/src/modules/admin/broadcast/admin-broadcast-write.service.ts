import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  broadcastCaptionProblems,
  tashkentDayStart,
  type AdminBroadcastDraftBody,
  type AdminBroadcastResponse,
  type AdminBroadcastFieldErrorCode,
} from '@repo/shared';
import { runActorTransaction } from '../../../common/admin/admin-transaction';
import { checkedAuditActor, type AdminActor } from '../../../common/admin/audit-actor';
import { requireStepUp, verifyAdminStepUp } from '../../../common/admin/step-up';
import { confirmActorInTx, type ActorAfter } from '../../../common/admin/audit-actor.check';
import { CLOCK, type Clock } from '../../../common/clock/clock';
import { AppError } from '../../../common/exceptions/app-error';
import { APP_CONFIG, type AppConfig } from '../../../config/config.module';
import type { Db } from '../../../infra/prisma/db';
import type { Prisma } from '@repo/db';
import { BroadcastScheduler } from '../../notifications/broadcast/broadcast-scheduler';
import { TgOutboxEnqueuer } from '../../notifications/tg-outbox.enqueuer';
import { ReviewEffects } from '../../payments/review-effects';
import { tgOutboxJobId } from '@repo/shared';
import { AdminBroadcastReadService } from './admin-broadcast-read.service';
import { audienceOf, broadcastStatusOf, draftData, storedDraft } from './admin-broadcast.mapper';
import { AdminBroadcastRepository, type BroadcastDraftData } from './admin-broadcast.repository';
import { broadcastError, sendRefusal } from './admin-broadcast.rules';

type Audit = (
  action: string,
  targetId: string,
  before: Prisma.InputJsonObject,
  after: Prisma.InputJsonObject,
) => Promise<void>;

const LOCALES = ['uz', 'ru'] as const;

/**
 * The owner's broadcast writes (docs/04 «Rassilka», docs/07, D-72 (11)(12), D-106). Each is ONE
 * transaction on AdminWriteRunner's key: the acting admin re-read (`confirmActorInTx`), the row
 * locked, the rules on the locked state, the write and its AuditLog row (create, update, test,
 * send, cancel). Refusals are `400 VALIDATION_ERROR` + `fields[{ path, code }]`.
 * Side effects (the test messages, the first page job, the owners' alert) run after the commit
 * and never fail the answer: the resumer re-adds a missing page job within two minutes.
 */
@Injectable()
export class AdminBroadcastWriteService {
  private readonly logger = new Logger('Broadcast');

  constructor(
    private readonly repo: AdminBroadcastRepository,
    private readonly reads: AdminBroadcastReadService,
    private readonly outbox: TgOutboxEnqueuer,
    private readonly scheduler: BroadcastScheduler,
    @Inject(ReviewEffects) private readonly alerts: Pick<ReviewEffects, 'adminAction'>,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async create(actor: AdminActor, body: AdminBroadcastDraftBody): Promise<AdminBroadcastResponse> {
    checkCaption(body);
    return this.write(actor, async (tx, audit) => {
      await this.checkMedia(tx, body.imageSha256);
      const data = draftData(body);
      const id = await this.repo.create(tx, data, actor.adminId);
      await audit('BROADCAST_CREATE', id, {}, { broadcastId: id, ...auditDraft(data) });
      return this.answer(tx, actor, id, true);
    });
  }

  /** A changed draft drops its test (`testSentAt`) and the picture's file_id. Same body: no-op. */
  async update(actor: AdminActor, id: string, body: AdminBroadcastDraftBody) {
    checkCaption(body);
    return this.write(actor, async (tx, audit) => {
      const row = await this.lockDraft(tx, id);
      const before = storedDraft(row);
      const next = draftData(body);
      const changed = JSON.stringify(auditDraft(before)) !== JSON.stringify(auditDraft(next));
      if (changed) {
        await this.checkMedia(tx, body.imageSha256);
        await this.repo.updateDraft(tx, id, next);
        await audit('BROADCAST_UPDATE', id, auditDraft(before), auditDraft(next));
      }
      return this.answer(tx, actor, id, changed);
    });
  }

  /** The draft to the acting OWNER's own chat, uz and ru (D-72 (11)); counts nowhere. */
  async test(actor: AdminActor, id: string): Promise<AdminBroadcastResponse> {
    const done = await this.write(actor, async (tx, audit) => {
      await this.lockDraft(tx, id);
      const telegramId = await this.repo.adminTelegramId(tx, actor.adminId);
      if (telegramId === null) throw new AppError('NOT_FOUND');
      const now = this.clock.now();
      await this.repo.markTested(tx, id, now);
      await audit('BROADCAST_TEST', id, {}, { testSentAt: now.toISOString() });
      return { ...(await this.answer(tx, actor, id, true)), chatId: telegramId.toString() };
    });
    const { chatId, ...answer } = done;
    for (const locale of LOCALES) {
      const messageId = tgOutboxJobId('bctest', id, actor.request.auditId, locale);
      await this.outbox.enqueueBroadcast(messageId, {
        broadcastId: id,
        chatId,
        userId: null,
        locale,
      });
    }
    return answer;
  }

  /**
   * Always with the owner's step-up code (owner decision 2026-12-13, D-106): the code is checked
   * right after the row lock (its attempt counted even when the send is then refused); without a
   * verified code the answer is `400 fields[{ path: 'otp', code: 'OTP_REQUIRED' }]` and nothing
   * is written. POST /admin/confirmations gives no code for a broadcast that cannot be sent.
   */
  async send(actor: AdminActor, id: string): Promise<AdminBroadcastResponse> {
    const answer = await this.write(actor, async (tx, audit) => {
      const row = await this.lockRow(tx, id);
      const checked = checkedAuditActor(actor);
      const verified = await verifyAdminStepUp(checked);
      requireStepUp(checked, { confirmAmountTiyin: undefined, verified, thresholdTiyin: 0n });
      const now = this.clock.now();
      await this.repo.lockSends(tx);
      const audience = audienceOf(row);
      const recipients = await this.reads.recipients(tx, audience, now);
      const refusal = sendRefusal({
        status: row.status,
        testSentAt: row.testSentAt,
        startedToday: await this.repo.startedSince(tx, tashkentDayStart(now)),
        dailyMax: this.config.BROADCAST_DAILY_MAX,
        sendingNow: await this.repo.sendingCount(tx),
        recipients,
      });
      if (refusal !== null) throw broadcastError('broadcast', refusal);
      await this.repo.start(tx, id, now);
      await audit(
        'BROADCAST_SEND',
        id,
        { status: 'DRAFT' },
        { status: 'SENDING', recipientCount: recipients, otpVerified: verified },
      );
      return this.answer(tx, actor, id, true);
    });
    await this.scheduler.start(id);
    await this.alerts.adminAction(actor.request.auditId);
    return answer;
  }

  /** A draft or a sending broadcast; queued messages check the status and send nothing. */
  async cancel(actor: AdminActor, id: string): Promise<AdminBroadcastResponse> {
    return this.write(actor, async (tx, audit) => {
      const row = await this.lockRow(tx, id);
      if (row.status !== 'DRAFT' && row.status !== 'SENDING') {
        throw broadcastError('broadcast', 'BROADCAST_FINISHED');
      }
      await this.repo.cancel(tx, id, this.clock.now());
      await audit('BROADCAST_CANCEL', id, { status: row.status }, { status: 'CANCELLED' });
      return this.answer(tx, actor, id, true);
    });
  }

  private async lockRow(tx: Db, id: string) {
    if ((await this.repo.lock(tx, id)) === null) throw new AppError('NOT_FOUND');
    const row = await this.repo.find(tx, id);
    if (row === null) throw new AppError('NOT_FOUND');
    return { ...row, status: broadcastStatusOf(row) };
  }

  private async lockDraft(tx: Db, id: string) {
    const row = await this.lockRow(tx, id);
    if (row.status !== 'DRAFT') throw broadcastError('broadcast', 'BROADCAST_NOT_DRAFT');
    return row;
  }

  private async checkMedia(tx: Db, sha256: string | null): Promise<void> {
    if (sha256 !== null && !(await this.repo.mediaExists(tx, sha256))) {
      throw broadcastError('imageSha256', 'MEDIA_NOT_FOUND');
    }
  }

  private async answer(tx: Db, actor: AdminActor, id: string, applied: boolean) {
    return {
      broadcast: await this.reads.view(tx, id),
      auditId: applied ? actor.request.auditId : null,
      applied,
    };
  }

  private async write<R>(
    actor: AdminActor,
    work: (tx: Db, audit: Audit) => Promise<R>,
  ): Promise<R> {
    const checked = checkedAuditActor(actor);
    const now = this.clock.now();
    return runActorTransaction(this.repo, checked, async (tx) => {
      const who: ActorAfter = await confirmActorInTx(tx, checked, now);
      const audit: Audit = (action, targetId, before, after) =>
        this.repo.createAudit(tx, {
          id: actor.request.auditId,
          actorId: actor.adminId,
          ip: actor.ip,
          action,
          targetId,
          before,
          after: { ...after, ...who },
        });
      return work(tx, audit);
    });
  }
}

/** Caption limit with a picture (D-106), per language. */
function checkCaption(body: AdminBroadcastDraftBody): void {
  const problem = broadcastCaptionProblems(body)[0];
  if (problem !== undefined) {
    const code: AdminBroadcastFieldErrorCode = 'CAPTION_TOO_LONG';
    throw broadcastError(problem, code);
  }
}

/** The draft as the audit row keeps it (owner-written content, no user data). */
function auditDraft(data: BroadcastDraftData): Prisma.InputJsonObject {
  return {
    textUz: data.textUz,
    textRu: data.textRu,
    buttonTextUz: data.buttonTextUz,
    buttonTextRu: data.buttonTextRu,
    buttonUrl: data.buttonUrl,
    audience: data.audience,
    imageSha256: data.imageSha256,
  };
}
