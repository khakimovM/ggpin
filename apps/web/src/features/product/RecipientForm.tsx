'use client';

import type { RecipientWarning } from '@repo/shared';
import { Button, Icon } from '@repo/ui';
import { Ban, CircleHelp, Globe, Info } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useCountdown } from '../auth/use-countdown';
import { GameFields } from './GameFields';
import { RecipientChecking } from './RecipientChecking';
import { RecipientConfirmed } from './RecipientConfirmed';
import { RecipientDown } from './RecipientDown';
import { RecipientFound } from './RecipientFound';
import { RecipientWarnings } from './RecipientWarnings';
import { UsernameField } from './UsernameField';
import type { RecipientFormSpec } from './recipient-form-spec';
import { useRecipientText } from './use-recipient-text';
import type { RecipientControls } from './use-validate-recipient';

const NO_WARNINGS: readonly RecipientWarning[] = [];

export interface RecipientFormProps {
  form: RecipientFormSpec;
  /** The catalog's region of the product ("GLOBAL"); a game with zones says whose accounts it serves. */
  region: string | null;
  controls: RecipientControls;
  /** The visitor's own username, for the "O‘zim" shortcut. */
  ownUsername: string | null;
  /** The catalog's `help` text exists: show "Qanday topaman?". */
  hasHelp: boolean;
  onHelp: () => void;
}

/**
 * "Kimga yuboramiz?" or, for a game, "O‘yinchi maʼlumotlari" (Product.dc.html `recipient`: idle,
 * checking, found, confirmed, notfound, invalid, down, plus the premium notes: the blocking
 * `blocked` and the non-blocking warnings; `busy` reuses the down note with its own text, the
 * handoff has no state of its own for it).
 * The two forms differ in their fields (UsernameField, GameFields) and words; the states are one.
 * Every message is text with an icon, never a colour alone.
 */
export function RecipientForm({
  form,
  region,
  controls,
  ownUsername,
  hasHelp,
  onHelp,
}: RecipientFormProps) {
  const t = useTranslations('store.product');
  const { state, canonical, check, confirm, reset } = controls;
  const { phase, found } = state;
  const game = form.kind === 'game';
  const { handle } = useRecipientText(form, canonical);
  const editing = phase !== 'found' && phase !== 'confirmed';
  const checking = phase === 'checking';
  // While the server said "busy", the main button is off too (a tap would do nothing); it comes
  // back with the note's retry button when Retry-After has passed.
  const busyLeftMs = useCountdown(phase === 'busy' ? state.retryAt : null);
  const waiting = phase === 'busy' && busyLeftMs > 0;
  const zoned = form.kind === 'game' && form.fields.some(({ label }) => label === 'fields.zone');

  return (
    <section
      aria-labelledby="recipient-title"
      className="flex flex-col gap-3 rounded-[24px] border border-border bg-card p-4"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 id="recipient-title" className="m-0 text-[17px] leading-[22px] font-extrabold">
          {game ? t('recipient.game.title') : t('recipient.title')}
        </h2>
        {hasHelp ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={onHelp}
            className={`min-h-8 rounded-full ${game ? 'shrink-0 px-2.5 text-xs whitespace-nowrap' : ''}`}
          >
            <Icon icon={CircleHelp} size={14} />
            {game ? t('recipient.game.helpOpen') : t('help.open')}
          </Button>
        ) : null}
      </div>

      {editing ? (
        <>
          {form.kind === 'game' ? (
            <GameFields fields={form.fields} controls={controls} waiting={waiting} />
          ) : (
            <UsernameField
              field={form.field}
              controls={controls}
              ownUsername={ownUsername}
              waiting={waiting}
            />
          )}
          {phase === 'down' || phase === 'busy' ? (
            <RecipientDown
              text={game ? t(`recipient.game.${phase}`) : t(`recipient.${phase}`)}
              onRetry={check}
              retryAt={state.retryAt}
            />
          ) : null}
          {phase === 'expired' ? (
            <div
              role="alert"
              className="flex items-center gap-2.5 rounded-[14px] bg-info-soft py-2.5 pr-2.5 pl-3 text-[13px] leading-[18px] font-bold text-info-text"
            >
              <Icon icon={Info} size={16} className="shrink-0" />
              <span className="min-w-0 flex-1">
                {game ? t('recipient.game.expired') : t('recipient.expired')}
              </span>
            </div>
          ) : null}
        </>
      ) : null}
      {/* Mounted in every phase (its live region must exist before "checking" starts); the
          skeleton only shows while checking, which is an editing phase, under the field. */}
      <RecipientChecking active={checking} />

      {/* Also beside the found player: the API does not check the region, so this is the moment to
          know the rule. It speaks of the product, never of the account. */}
      {phase !== 'confirmed' && zoned && region !== null ? (
        <div className="flex items-start gap-2 rounded-[14px] bg-info-soft px-3 py-2.5 text-[13px] leading-[18px] font-bold text-info-text">
          <Icon icon={Globe} size={16} className="mt-px shrink-0" />
          {t('recipient.game.region', { region: region === 'GLOBAL' ? 'Global' : region })}
        </div>
      ) : null}

      {phase === 'found' && found && handle !== null ? (
        <RecipientFound
          recipient={found}
          handle={handle}
          game={game}
          onChange={reset}
          onConfirm={confirm}
        />
      ) : null}
      {phase === 'confirmed' && found && handle !== null ? (
        <RecipientConfirmed recipient={found} handle={handle} game={game} onChange={reset} />
      ) : null}
      {/* Mounted in every phase, so the live region exists before a warning's text arrives. */}
      <RecipientWarnings warnings={!editing && found ? found.warnings : NO_WARNINGS} />

      {phase === 'blocked' ? (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-[14px] bg-danger-soft p-3 text-[13px] leading-[19px] font-bold text-danger-text"
        >
          <Icon icon={Ban} size={17} className="mt-px shrink-0" />
          <span className="flex flex-col gap-0.5">
            {t('recipient.blocked.title')}
            <span className="font-medium text-foreground-secondary">
              {t('recipient.blocked.body')}
            </span>
          </span>
        </div>
      ) : null}
    </section>
  );
}
