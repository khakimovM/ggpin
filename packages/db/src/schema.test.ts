import { readFileSync } from 'node:fs';
import {
  LEDGER_KINDS,
  LEDGER_REF_TYPES as SHARED_LEDGER_REF_TYPES,
  ORDER_STATUSES,
} from '@repo/shared';
import { describe, expect, it } from 'vitest';
import { LEDGER_REF_TYPES, LedgerKind, OrderStatus } from './index.js';

// Schema-level guarantees that need no database. The behavioural counterparts (constraints
// actually firing) live in test/*.e2e.test.ts.
const schema = readFileSync(new URL('../prisma/schema.prisma', import.meta.url), 'utf8');

function modelBlocks(): Map<string, string> {
  const blocks = new Map<string, string>();
  for (const match of schema.matchAll(/^model (\w+) \{\n([\s\S]*?)^\}/gm)) {
    const [, name, body] = match;
    if (name !== undefined && body !== undefined) blocks.set(name, body);
  }
  return blocks;
}

const fieldNames = (body: string): string[] =>
  body
    .split('\n')
    .map((line) => line.trim().split(/\s+/)[0])
    .filter((name): name is string => name !== undefined && /^[a-z]\w*$/.test(name));

describe('schema.prisma', () => {
  it('OrderStatus enum equals ORDER_STATUSES from @repo/shared (same members, same order)', () => {
    expect(Object.values(OrderStatus)).toEqual([...ORDER_STATUSES]);
  });

  it('LedgerKind enum equals LEDGER_KINDS from @repo/shared (same members, same order)', () => {
    expect(Object.values(LedgerKind)).toEqual([...LEDGER_KINDS]);
  });

  it('LEDGER_REF_TYPES of @repo/db equals the one of @repo/shared', () => {
    expect([...LEDGER_REF_TYPES]).toEqual([...SHARED_LEDGER_REF_TYPES]);
    expect(LEDGER_REF_TYPES).toEqual(expect.arrayContaining(['BONUS', 'DISCOUNT_CODE']));
  });

  it('OrderReward: one decision per order, indexed for the referrer statistics and the buyer', () => {
    const body = modelBlocks().get('OrderReward') ?? '';
    expect(body).toMatch(/orderId\s+String\s+@unique/);
    expect(body).toContain('@@index([referrerId, createdAt])');
    expect(body).toContain('@@index([buyerId])');
  });

  it('parses every model', () => {
    expect(modelBlocks().size).toBeGreaterThanOrEqual(30);
  });

  it.each([
    'LedgerEntry',
    'CoinEntry',
    'AuditLog',
    'OrderEvent',
    'FxRate',
    'CostSnapshot',
    'BankMessage',
    'BankMessageText',
    'BankMessageOutcome',
    'OrderReward',
    'BonusRedemption',
  ])('append-only / immutable %s has no updatedAt', (model) => {
    const body = modelBlocks().get(model);
    expect(body).toBeDefined();
    expect(fieldNames(body ?? '')).not.toContain('updatedAt');
  });

  it('every model has createdAt (rules/20-database-prisma.md)', () => {
    for (const [name, body] of modelBlocks()) {
      expect(fieldNames(body), name).toContain('createdAt');
    }
  });

  it('Order keeps the FX snapshot id with an FK and an index', () => {
    const order = modelBlocks().get('Order') ?? '';
    expect(order).toMatch(/fxRateId\s+String\s/);
    expect(order).toContain('fields: [fxRateId], references: [id], onDelete: Restrict');
    expect(order).toContain('@@index([fxRateId])');
  });

  it('P2P: one payment per bank message, one outcome per message, reservation indexes', () => {
    const models = modelBlocks();
    expect(models.get('Payment')).toMatch(/bankMessageId\s+String\?\s+@unique/);
    expect(models.get('BankMessageOutcome')).toMatch(/bankMessageId\s+String\s+@unique/);
    const intent = models.get('PaymentIntent') ?? '';
    expect(intent).toContain('@@index([cardId, reservedUntil, amountTiyin])');
    expect(intent).toContain('@@index([userId, reservedUntil])');
  });

  it('keeps the raw bank text out of the append-only BankMessage', () => {
    expect(fieldNames(modelBlocks().get('BankMessage') ?? '')).not.toContain('text');
    expect(fieldNames(modelBlocks().get('BankMessageText') ?? '')).toContain('text');
  });

  it('uses no Decimal or Float column anywhere (money is BigInt minor units)', () => {
    expect(schema).not.toMatch(/^\s+\w+\s+(Decimal|Float)\b/m);
  });

  it('declares the idempotency uniques', () => {
    const models = modelBlocks();
    const expectations: Record<string, string> = {
      Payment: '@@unique([provider, providerTxnId])',
      BankMessage: '@@unique([senderId, tgMessageId])',
      PaymentReview: '@@unique([bankMessageId, kind])',
      Order: '@@unique([userId, idempotencyKey])',
      PaymentIntent: '@@unique([userId, idempotencyKey])',
      FulfillmentAttempt: '@@unique([orderId, attemptNo])',
      LedgerEntry: '@@unique([refType, refId, kind])',
      CoinEntry: '@@unique([refType, refId, kind])',
    };
    for (const [model, unique] of Object.entries(expectations)) {
      expect(models.get(model), model).toContain(unique);
    }
  });

  it('FulfillmentAttempt: one external payout (tx hash / supplier order id) per attempt', () => {
    const body = modelBlocks().get('FulfillmentAttempt') ?? '';
    expect(body).toContain('@@unique([adapter, externalRef])');
    // lookups by externalRef alone (reconciler, tx hash from the chain) still need this index
    expect(body).toContain('@@index([externalRef])');
  });

  it('never uses onDelete: SetNull, and cascades only on credential tables', () => {
    expect(schema).not.toContain('onDelete: SetNull');
    const cascading = [...modelBlocks()]
      .filter(([, body]) => body.includes('onDelete: Cascade'))
      .map(([name]) => name)
      .sort();
    expect(cascading).toEqual(['AdminSession', 'WebSession']);
  });

  it('p9 S10a admin read indexes are declared (the raw lower(username) one in the migration)', () => {
    const models = modelBlocks();
    const expectations: [string, string][] = [
      ['Order', '@@index([status, deliveredAt])'],
      ['Payment', '@@index([status, confirmedAt])'],
      ['LedgerEntry', '@@index([kind, createdAt])'],
      ['AuditLog', '@@index([action, createdAt])'],
      ['User', '@@index([createdAt])'],
      ['User', '@@index([lastSeenAt])'],
    ];
    for (const [model, index] of expectations) {
      expect(models.get(model), model).toContain(index);
    }
  });

  it('AdminSession keeps an optional userAgent; AuditLog names its three actor types', () => {
    const models = modelBlocks();
    expect(models.get('AdminSession')).toMatch(/userAgent\s+String\?/);
    expect(models.get('AuditLog')).toContain('actorType  String // ADMIN | SYSTEM | CLI');
  });
});
