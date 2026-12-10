import type { AdminUser } from '@repo/db';
import type { ReviewEffects } from '../../../payments/review-effects';
import type { AdminPrincipal } from '../../common/admin-request';
import type {
  AdminSensitiveReadRepository,
  SensitiveReadRow,
} from '../admin-sensitive-read.repository';
import { AdminSensitiveReads, sensitiveReadAuditId } from '../admin-sensitive-reads';

// K15 A-3: a full phone or a raw bank text is audited once per admin, target and Tashkent day; the
// owners' adminAction alert is queued on every read under that day's audit id (the notify queue
// dedupes by job id), so a read after a Redis outage still raises the alert the first one lost.
const NOON = new Date('2026-12-10T07:00:00.000Z'); // 12:00 Tashkent
const LATE = new Date('2026-12-10T18:59:00.000Z'); // 23:59 Tashkent
const NEXT = new Date('2026-12-10T19:01:00.000Z'); // 00:01 Tashkent, the next day

describe('sensitiveReadAuditId', () => {
  it('is the same within one Tashkent day and differs across days, admins, targets, actions', () => {
    const id = sensitiveReadAuditId('USER_PHONE_VIEW', 'a1', 'u1', NOON);
    expect(id).toMatch(/^v[0-9a-f]{31}$/);
    expect(sensitiveReadAuditId('USER_PHONE_VIEW', 'a1', 'u1', LATE)).toBe(id);
    for (const other of [
      sensitiveReadAuditId('USER_PHONE_VIEW', 'a1', 'u1', NEXT),
      sensitiveReadAuditId('USER_PHONE_VIEW', 'a2', 'u1', NOON),
      sensitiveReadAuditId('USER_PHONE_VIEW', 'a1', 'u2', NOON),
      sensitiveReadAuditId('BANK_MESSAGE_RAW_VIEW', 'a1', 'u1', NOON),
    ]) {
      expect(other).not.toBe(id);
    }
  });
});

describe('AdminSensitiveReads', () => {
  function setup() {
    const seen = new Set<string>();
    const rows: SensitiveReadRow[] = [];
    const repo = {
      recordOnce: (row: SensitiveReadRow) => {
        rows.push(row);
        if (seen.has(row.id)) return Promise.resolve(false);
        seen.add(row.id);
        return Promise.resolve(true);
      },
    } as unknown as AdminSensitiveReadRepository;
    const alerted: string[] = [];
    const effects = {
      adminAction: (id: string) => {
        alerted.push(id);
        return Promise.resolve(true);
      },
    } as unknown as ReviewEffects;
    const reads = new AdminSensitiveReads(repo, effects, { now: () => NOON });
    const principal = {
      sessionId: 's1',
      admin: { id: 'a1', name: 'Ali', role: 'OPERATOR' } as AdminUser,
    } as AdminPrincipal;
    return { reads, rows, alerted, principal };
  }

  it('records the phone read with the admin and the ip; every read queues the same day id', async () => {
    const { reads, rows, alerted, principal } = setup();
    await reads.phoneShown(principal, '203.0.113.9', 'u1');
    await reads.phoneShown(principal, '203.0.113.9', 'u1');
    expect(rows[0]).toMatchObject({
      action: 'USER_PHONE_VIEW',
      targetType: 'User',
      targetId: 'u1',
      adminId: 'a1',
      adminName: 'Ali',
      adminRole: 'OPERATOR',
      ip: '203.0.113.9',
    });
    const id = sensitiveReadAuditId('USER_PHONE_VIEW', 'a1', 'u1', NOON);
    expect(alerted).toEqual([id, id]);
  });

  it('records a raw bank message read as BANK_MESSAGE_RAW_VIEW', async () => {
    const { reads, rows, alerted, principal } = setup();
    await reads.bankRawShown(principal, null, 'm1');
    expect(rows[0]).toMatchObject({ action: 'BANK_MESSAGE_RAW_VIEW', targetType: 'BankMessage' });
    expect(alerted).toHaveLength(1);
  });

  it('an alert the first read could not queue (Redis down) is queued by the next read', async () => {
    const { principal } = setup();
    const queued: string[] = [];
    let redisUp = false;
    const repo = {
      recordOnce: () => Promise.resolve(false),
    } as unknown as AdminSensitiveReadRepository;
    const effects = {
      adminAction: (id: string) => {
        if (redisUp) queued.push(id);
        return Promise.resolve(redisUp);
      },
    } as unknown as ReviewEffects;
    const reads = new AdminSensitiveReads(repo, effects, { now: () => NOON });
    await reads.bankRawShown(principal, null, 'm1');
    expect(queued).toEqual([]);
    redisUp = true;
    await reads.bankRawShown(principal, null, 'm1');
    expect(queued).toEqual([sensitiveReadAuditId('BANK_MESSAGE_RAW_VIEW', 'a1', 'm1', NOON)]);
  });

  it('a failed audit write fails the read (never an unrecorded sensitive read), no alert', async () => {
    const { principal } = setup();
    const repo = {
      recordOnce: () => Promise.reject(new Error('db down')),
    } as unknown as AdminSensitiveReadRepository;
    const alerted: string[] = [];
    const effects = {
      adminAction: (id: string) => Promise.resolve(alerted.push(id) > 0),
    } as unknown as ReviewEffects;
    const reads = new AdminSensitiveReads(repo, effects, { now: () => NOON });
    await expect(reads.phoneShown(principal, null, 'u1')).rejects.toThrow('db down');
    expect(alerted).toEqual([]);
  });
});
