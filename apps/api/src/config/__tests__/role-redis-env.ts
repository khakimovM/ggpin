import type { Env } from '../env';
import { buildTestEnv } from './test-env';

/**
 * The config of an app process on the role-test Redis: the production image, redis.conf and ACL
 * template with fake passwords, started by `npm run test:roles -w worker`
 * (apps/worker/test/redis-acl/run-redis-acl.mjs), which also runs the `*.roles-spec.ts` files here.
 */
export function buildRoleRedisEnv(user: 'api'): Env {
  const host = process.env['REDIS_ACL_HOST'];
  const port = process.env['REDIS_ACL_PORT'];
  if (!host || !port) {
    throw new Error('REDIS_ACL_HOST/PORT unset: run with `npm run test:roles -w worker`');
  }
  const url = new URL(`redis://${host}:${port}`);
  url.username = user;
  url.password = `${user}-pw-secret`;
  return buildTestEnv({ LOG_LEVEL: 'silent', REDIS_URL: url.toString() });
}
