// Broadcasts of the dev mock (docs/07 «Rassilka»): one finished with a picture, one cancelled and
// one draft. No SENDING row: one broadcast at a time, so a seeded SENDING one would refuse every
// send of a test. Parsed with the shared schema on load, like every fixture.
import { AdminBroadcastSchema, mediaPathOf, type AdminBroadcast } from '@repo/shared';
import { ago, mid } from './data-common';
import { adminOf } from './fixtures';

/** A picture the fixtures use (the mock serves no bytes: the preview shows the alt text). */
export const FIXTURE_IMAGE_SHA = 'c0ffee'.padEnd(64, '0');

const author = (() => {
  const owner = adminOf('OWNER');
  return { id: owner.id, name: owner.name };
})();

/** Who matches each audience in the mock (the real counts come from the users table). */
export function mockAudienceCount(audience: AdminBroadcast['audience'], empty: boolean): number {
  if (empty) return 0;
  switch (audience.kind) {
    case 'all':
      return 18_205;
    case 'locale':
      return audience.locale === 'uz' ? 12_940 : 5_265;
    case 'active':
      return Math.min(18_205, 1_500 + audience.days * 210);
    case 'buyers':
      return 5_230;
  }
}

const base = {
  button: null,
  image: null,
  sentCount: 0,
  failCount: 0,
  blockedCount: 0,
  recipientCount: null,
  testSentAt: null,
  startedAt: null,
  finishedAt: null,
  pausedUntil: null,
  createdBy: author,
} as const;

export const BROADCAST_FIXTURES: readonly AdminBroadcast[] = [
  {
    ...base,
    id: mid('bcst', 3),
    status: 'DRAFT',
    textUz: 'Yangi yil aksiyasi tez orada! 🎄\nKuzatib boring.',
    textRu: 'Скоро новогодняя акция! 🎄\nСледите за новостями.',
    audience: { kind: 'all' },
    createdAt: ago(90),
    updatedAt: ago(80),
  },
  {
    ...base,
    id: mid('bcst', 2),
    status: 'CANCELLED',
    textUz: 'Bugun Telegram Stars 3% arzon.',
    textRu: 'Сегодня Telegram Stars на 3% дешевле.',
    audience: { kind: 'locale', locale: 'uz' },
    testSentAt: ago(60 * 26),
    finishedAt: ago(60 * 25),
    createdAt: ago(60 * 27),
    updatedAt: ago(60 * 25),
  },
  {
    ...base,
    id: mid('bcst', 1),
    status: 'DONE',
    textUz: 'Assalomu alaykum! 🎮 Bu hafta PUBG Mobile UC’ga 5% chegirma — kod: PUBG5',
    textRu: 'Здравствуйте! 🎮 На этой неделе скидка 5% на UC PUBG Mobile — код: PUBG5',
    button: {
      textUz: 'Chegirmani olish',
      textRu: 'Получить скидку',
      url: 'https://t.me/ggpin_bot/app?startapp=pubg',
    },
    image: {
      sha256: FIXTURE_IMAGE_SHA,
      mime: 'image/png',
      url: mediaPathOf(FIXTURE_IMAGE_SHA, 'image/png'),
    },
    audience: { kind: 'active', days: 30 },
    sentCount: 7_736,
    failCount: 2,
    blockedCount: 74,
    testSentAt: ago(60 * 50),
    startedAt: ago(60 * 49),
    finishedAt: ago(60 * 48),
    createdAt: ago(60 * 52),
    updatedAt: ago(60 * 48),
  },
].map((fixture) => AdminBroadcastSchema.parse(fixture));
