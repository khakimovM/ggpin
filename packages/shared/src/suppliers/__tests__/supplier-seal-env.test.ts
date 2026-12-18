import { describe, expect, it } from 'vitest';
import {
  ALL_SECRET_ENV_NAMES,
  SUPPLIER_SEAL_SECRETS,
  isWorkerOnlySecretName,
  workerSecretProblems,
} from '../../env-secrets';
import { isSensitiveKey } from '../../log-redaction/keys';
import { workerRoleSecretProblems } from '../../worker-roles';

// D-120: the seal private key's file belongs to the fulfillment worker alone.
describe('SUPPLIER_SEAL_KEY_FILE', () => {
  const name = 'SUPPLIER_SEAL_KEY_FILE';
  const source = { [name]: '/run/secrets/supplier_seal_key' };

  it('is known, redacted in logs, and refused by the api and the bankfeed role', () => {
    expect(SUPPLIER_SEAL_SECRETS).toEqual([name]);
    expect(ALL_SECRET_ENV_NAMES).toContain(name);
    expect(isSensitiveKey(name)).toBe(true);
    expect(isWorkerOnlySecretName(name)).toBe(true);
    expect(workerSecretProblems(source)).toEqual([
      `${name}: worker-only secret must not be set in the API environment (remove it; only apps/worker may hold it)`,
    ]);
    expect(workerRoleSecretProblems('bankfeed', source)).toHaveLength(1);
    expect(workerRoleSecretProblems('fulfillment', source)).toEqual([]);
  });

  it('every other SUPPLIER_SEAL_* secret-shaped name is refused by the api too', () => {
    for (const other of ['SUPPLIER_SEAL_KEY', 'SUPPLIER_SEAL_PRIVATE_KEY', 'supplier_seal_key']) {
      expect(isWorkerOnlySecretName(other), other).toBe(true);
    }
  });
});
