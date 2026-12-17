import type { DestinationStream } from 'pino';
import { pinoHttp, type Options } from 'pino-http';
import { buildLoggerParams } from '../logger-params';
import { CaptureStream } from './capture-stream';

// D-115: a gift-card code through the real Pino logger of the api, in every way a line can carry it.

const CODE = 'FAKE0-CARD1-CODE2';

it('a gift-card code is in no log line of the api', () => {
  const stream = new CaptureStream();
  const params = buildLoggerParams({ LOG_LEVEL: 'info', NODE_ENV: 'test' }, stream);
  const [options, destination] = params.pinoHttp as [Options, DestinationStream];
  const { logger } = pinoHttp(options, destination);
  const answer = { order_id: 'bp-1', status: 'delivered', codes: [CODE], pin_code: CODE };

  logger.info(answer, 'bought');
  logger.info({ order: { id: 'o-1', voucher: { code: CODE } } }, 'order answer');
  logger.info({ voucherCode: CODE, codeEnc: CODE }, 'row');
  logger.info(`supplier answered ${JSON.stringify(answer)}`);
  logger.child({ pinCode: CODE }).warn('child');
  logger.error(
    { err: Object.assign(new Error(`pin_code=${CODE}`), { response: answer }) },
    'failed',
  );

  expect(stream.records()).toHaveLength(6);
  expect(stream.text()).not.toContain(CODE);
  expect(stream.text()).toContain('bp-1');
});
