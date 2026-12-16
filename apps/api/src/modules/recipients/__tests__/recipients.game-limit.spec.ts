import type { RecipientProduct } from '../recipients.repository';
import {
  GAME_RECIPIENT_CHECK_LIMIT,
  GAME_RECIPIENT_HOURLY_LIMIT,
  RECIPIENT_CHECK_LIMIT,
  gameRecipientCheckLimitKey,
  gameRecipientHourlyLimitKey,
} from '../recipients.service';
import { PRODUCT, TOKEN, body, failure, setup } from './recipients-service.fixtures';

// Every check of a game player is a request to a game supplier (D-108): its own, lower limits.

const inputSchema = [
  { key: 'playerId', type: 'digits', label: 'fields.playerId', min: 5, max: 12 },
];
const product: RecipientProduct = { ...PRODUCT, deliveryType: 'GAME_ID', inputSchema };
const game = { productId: 'p1', input: { playerId: '5123456789' } };

it('6 a minute and 40 an hour, each with its own key and window', async () => {
  expect(GAME_RECIPIENT_CHECK_LIMIT).toEqual({ max: 6, windowSec: 60 });
  expect(GAME_RECIPIENT_HOURLY_LIMIT).toEqual({ max: 40, windowSec: 3_600 });
  expect(GAME_RECIPIENT_CHECK_LIMIT.max).toBeLessThan(RECIPIENT_CHECK_LIMIT.max);
  const { service, hit } = setup({ product, gameCount: 6, gameHourCount: 40 });
  await expect(service.validate('u1', game)).resolves.toMatchObject({ recipientToken: TOKEN });
  expect(hit.mock.calls.slice(1)).toEqual([
    [gameRecipientCheckLimitKey('u1'), 60],
    [gameRecipientHourlyLimitKey('u1'), 3_600],
  ]);
});

it.each([
  ['the 7th in a minute', { gameCount: 7 }, ['limit', 'product', 'game-limit']],
  [
    'the 41st in an hour',
    { gameHourCount: 41 },
    ['limit', 'product', 'game-limit', 'game-hour-limit'],
  ],
])('%s is 429 before the slot and the lookup', async (_name, counts, done) => {
  const { service, calls } = setup({ product, ...counts });
  const error = await failure(service.validate('u1', game));
  expect(error.code).toBe('RATE_LIMITED');
  expect(error.headers).toEqual({ 'Retry-After': '42' });
  expect(calls).toEqual(done);
});

it('an input the form refuses, and a Telegram product, cost none of it', async () => {
  const bad = setup({ product });
  const error = await failure(
    bad.service.validate('u1', { productId: 'p1', input: { playerId: 'abc' } }),
  );
  expect(error.code).toBe('VALIDATION_ERROR');
  expect(bad.calls).toEqual(['limit', 'product']);
  const stars = setup({ gameCount: 7, gameHourCount: 41 });
  await expect(stars.service.validate('u1', body('aziz_k'))).resolves.toMatchObject({
    recipientToken: TOKEN,
  });
});
