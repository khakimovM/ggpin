'use client';

import {
  DURATION,
  ErrorState,
  FadeIn,
  Icon,
  Skeleton,
  useMotionReady,
  useReducedMotion,
} from '@repo/ui';
import { Plus } from 'lucide-react';
import * as m from 'motion/react-m';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import Link from 'next/link';
import { AnimatedMoney } from './AnimatedMoney';
import { BonusAction } from './BonusAction';
import { HelpAction } from './HelpAction';
import { useWallet } from './use-wallet';

const BLOB =
  'pointer-events-none absolute -z-10 rounded-full animate-[gg-drift_14s_ease-in-out_infinite]';
const ON_PRIMARY_BUTTON =
  'bg-[color-mix(in_oklab,var(--primary-foreground)_16%,transparent)] text-primary-foreground';

/**
 * The wallet card of the Mini App home (MiniApp.dc.html `home`). The balance is the server's
 * `GET /me/wallet`, never computed here. "To‘ldirish" opens the top-up (`/tg/topup`); "Bonus kod"
 * says "Tez orada" in a toast until the bonus-code screen exists (see BonusAction); "Yordam" opens
 * the help screen (`/tg/help`, see HelpAction).
 */
export function WalletCard() {
  const t = useTranslations('wallet.card');
  const common = useTranslations('common');
  const wallet = useWallet();
  // Skeleton → content: only content that replaces a skeleton this mount showed fades in. Fixed
  // at mount on purpose (accepted): a later hard reload of the data inside this mount does not fade.
  const [hadSkeleton] = useState(() => wallet.isPending);
  const reduced = useReducedMotion();
  const ready = useMotionReady();

  if (wallet.isPending) {
    return (
      <div aria-busy="true">
        <span className="sr-only" role="status">
          {t('loading')}
        </span>
        <Skeleton className="h-[208px] rounded-[28px]" />
      </div>
    );
  }
  if (wallet.isError) {
    return (
      <ErrorState
        title={t('error.title')}
        retryLabel={common('retry')}
        retrying={wallet.isFetching}
        onRetry={() => void wallet.refetch()}
        className="rounded-[28px]"
      />
    );
  }

  // Skeleton → card: a 140 ms fade of the whole card (the balance itself is never animated by it).
  return (
    <FadeIn animate={hadSkeleton}>
      <section
        aria-label={t('label')}
        className="relative isolate flex flex-col gap-[18px] overflow-hidden rounded-[28px] bg-primary p-5 text-primary-foreground shadow-glow"
      >
        <span
          aria-hidden="true"
          className={`${BLOB} -top-[120px] -right-[90px] size-[260px] bg-[radial-gradient(closest-side,color-mix(in_oklab,var(--primary-foreground)_26%,transparent),transparent)]`}
        />
        <span
          aria-hidden="true"
          className={`${BLOB} -bottom-[120px] -left-20 size-[220px] bg-[radial-gradient(closest-side,color-mix(in_oklab,var(--accent)_45%,transparent),transparent)] [animation-delay:-4s]`}
        />
        <span
          aria-hidden="true"
          className={`${BLOB} -bottom-[70px] right-10 size-[140px] bg-[radial-gradient(closest-side,color-mix(in_oklab,var(--premium)_55%,transparent),transparent)] [animation-delay:-8s]`}
        />
        <span className="flex items-center justify-between">
          <span className="text-sm leading-[18px] font-bold">{t('balance')}</span>
          <span
            aria-hidden="true"
            className="font-display text-sm leading-none font-extrabold tracking-[-.12em] opacity-50"
          >
            g<span className="text-accent">g</span>
          </span>
        </span>
        <span className="flex items-baseline gap-2 tabular-nums" data-testid="wallet-balance">
          <AnimatedMoney
            tiyin={wallet.data.balanceTiyin}
            className="font-display text-[40px] leading-[44px] font-semibold tracking-[-.035em]"
          />
          <span className="text-[17px] leading-[22px] font-bold">{common('currency.uzs')}</span>
        </span>
        {/* Motion table "Wallet card": the actions fade in 140 ms after the card, dur-base. */}
        <m.div
          initial={reduced || !ready ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: DURATION.base, delay: DURATION.fast }}
          className="flex flex-col gap-2"
        >
          <Link
            href="/tg/topup"
            className="flex min-h-12 items-center justify-center gap-2 rounded-[14px] text-center bg-primary-foreground text-[15px] font-extrabold text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-foreground"
          >
            <Icon icon={Plus} size={18} />
            {t('topUp')}
          </Link>
          <div className="grid grid-cols-2 gap-2">
            <BonusAction className={ON_PRIMARY_BUTTON} />
            <HelpAction className={ON_PRIMARY_BUTTON} />
          </div>
        </m.div>
      </section>
    </FadeIn>
  );
}
