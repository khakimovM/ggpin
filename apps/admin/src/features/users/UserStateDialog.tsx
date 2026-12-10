import type { AdminUserDetailResponse } from '@repo/shared';
import { Ban, LogOut, ShieldCheck, Snowflake, Sun } from 'lucide-react';
import { useTranslations } from 'use-intl';
import {
  changeUserState,
  revokeUserSessions,
  type UserStateAction,
} from '../../lib/api/writes-users';
import { requestConfirmation } from '../../lib/api/confirmations';
import { ConfirmCodeStep } from '../common/ConfirmCodeStep';
import { ReasonDialog } from '../common/ReasonDialog';
import { useAdminAction } from '../common/use-admin-action';
import { useCodeStep } from '../common/use-code-step';

export type UserStateKind = UserStateAction | 'users.sessionsRevoke';

const LOOK = {
  'users.block': { dialog: 'block', icon: Ban, tone: 'danger' },
  'users.unblock': { dialog: 'unblock', icon: ShieldCheck, tone: 'primary' },
  'users.freeze': { dialog: 'freeze', icon: Snowflake, tone: 'primary' },
  'users.unfreeze': { dialog: 'unfreeze', icon: Sun, tone: 'primary' },
  'users.sessionsRevoke': { dialog: 'sessions', icon: LogOut, tone: 'danger' },
} as const;

interface Props {
  kind: UserStateKind;
  user: AdminUserDetailResponse;
  /** How the user is named in the texts (`@username` or the Telegram name). */
  name: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * Block / unblock / freeze / unfreeze / end sessions (AdminOps.dc.html `block`, `freeze`,
 * `sessions`): a reason; lifting a block or a freeze also needs the admin's step-up code (K15
 * A-3, docs/04), bound to this user. Ending web sessions is part of a block (D-63 (9)), so its
 * toast says how many ended.
 */
export function UserStateDialog({ kind, user, name, open, onOpenChange }: Props) {
  const t = useTranslations();
  const act = useAdminAction();
  const look = LOOK[kind];
  const unlock = kind === 'users.unblock' || kind === 'users.unfreeze';
  const code = useCodeStep(unlock ? { action: kind, targetId: user.id } : null);
  const title = t(`admin.users.dialog.${look.dialog}.title`);
  const body =
    look.dialog === 'sessions'
      ? t('admin.users.dialog.sessions.body', { count: user.activeSessionsCount })
      : t(`admin.users.dialog.${look.dialog}.body`, { name });
  return (
    <ReasonDialog
      action={act.idOf(kind, user.id)}
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={body}
      icon={look.icon}
      tone={look.tone}
      submitLabel={t(`admin.users.dialog.${look.dialog}.cta`)}
      actor={act.actor}
      extraValid={!unlock || code.otp !== null}
      onOutcomeFound={(applied) => act.found(kind, applied)}
      onRestart={code.reset}
      onSubmit={async ({ reason, idempotencyKey }) => {
        try {
          const result =
            kind === 'users.sessionsRevoke'
              ? await revokeUserSessions(user.id, { reason }, idempotencyKey)
              : await changeUserState(
                  kind,
                  user.id,
                  unlock && code.otp !== null ? { reason, otp: code.otp } : { reason },
                  idempotencyKey,
                );
          const revoked = result.revokedSessions;
          act.finished(
            kind,
            result,
            revoked > 0 ? t('admin.users.result.revoked', { count: revoked }) : undefined,
          );
        } catch (error) {
          code.refused(error);
          throw error;
        }
      }}
    >
      {unlock ? (
        <ConfirmCodeStep
          key={code.binding}
          requestCode={() => requestConfirmation({ action: kind, targetId: user.id })}
          onChange={code.setOtp}
          problem={code.problem}
          onCodeRequested={code.clearProblem}
        />
      ) : null}
    </ReasonDialog>
  );
}
