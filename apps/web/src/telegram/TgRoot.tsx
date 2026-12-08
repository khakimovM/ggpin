'use client';

import { MotionProvider } from '@repo/ui';
import type { ReactNode } from 'react';
import { Providers } from '../app/providers';
import { TgGate } from '../features/tg-auth/TgGate';
import { TelegramProvider } from './TelegramProvider';
import { TgIntlProvider, type TgCatalogs } from './TgIntlProvider';
import { TgToastProvider } from './TgToastProvider';

/**
 * Everything the Mini App screens run inside, outermost first: the Telegram connection (theme,
 * safe area), Motion's lazily loaded features, the language, the query client, and the gate that
 * stands between a visitor and the app until Telegram has signed them in. The server layout only
 * supplies the catalogs.
 */
export function TgRoot({ catalogs, children }: { catalogs: TgCatalogs; children: ReactNode }) {
  return (
    <TelegramProvider>
      <MotionProvider>
        <TgIntlProvider catalogs={catalogs}>
          <Providers>
            <TgToastProvider>
              <TgGate>{children}</TgGate>
            </TgToastProvider>
          </Providers>
        </TgIntlProvider>
      </MotionProvider>
    </TelegramProvider>
  );
}
