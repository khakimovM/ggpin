import { describe, expect, it } from 'vitest';
import { basechainRawAddress, compromiseIncidentOf, rotationClosedIds } from './wallet-rotation';

// Spellings of ONE basechain account (the TON docs' example address), printed by @ton/core's
// Address.toString; the worker test ton-wallet-compromise.spec.ts cross-checks random ones too.
const HEX = '83dfd552e63729b472fcbcc8c45ebcc6691702558b68ec7527e1ba403a0f31a8';
const RAW = `0:${HEX}`;
const BOUNCEABLE = 'EQCD39VS5jcptHL8vMjEXrzGaRcCVYto7HUn4bpAOg8xqB2N';
const NON_BOUNCEABLE = 'UQCD39VS5jcptHL8vMjEXrzGaRcCVYto7HUn4bpAOg8xqEBI';
const TESTNET = 'kQCD39VS5jcptHL8vMjEXrzGaRcCVYto7HUn4bpAOg8xqKYH';

describe('basechainRawAddress (K8: the owner CLI compares wallets without @ton/core)', () => {
  it('raw in any case and both friendly forms name the same raw address', () => {
    expect(basechainRawAddress(RAW)).toBe(RAW);
    expect(basechainRawAddress(` 0:${HEX.toUpperCase()} `)).toBe(RAW);
    expect(basechainRawAddress(BOUNCEABLE)).toBe(RAW);
    expect(basechainRawAddress(NON_BOUNCEABLE)).toBe(RAW);
    expect(basechainRawAddress(TESTNET)).toBe(RAW);
  });

  it('refuses a bad checksum, a masterchain address, a wrong length and garbage', () => {
    const flipped = `${BOUNCEABLE.slice(0, -1)}${BOUNCEABLE.endsWith('N') ? 'M' : 'N'}`;
    expect(basechainRawAddress(flipped)).toBeNull();
    expect(basechainRawAddress(`-1:${HEX}`)).toBeNull();
    expect(basechainRawAddress(BOUNCEABLE.slice(1))).toBeNull();
    expect(basechainRawAddress('')).toBeNull();
    expect(basechainRawAddress(`00:${HEX}`)).toBeNull();
    // The masterchain account in friendly form, and an unknown tag byte (0x22).
    expect(basechainRawAddress('Ef-D39VS5jcptHL8vMjEXrzGaRcCVYto7HUn4bpAOg8xqOLF')).toBeNull();
    expect(basechainRawAddress('IgCD39VS5jcptHL8vMjEXrzGaRcCVYto7HUn4bpAOg8xqB2N')).toBeNull();
  });
});

describe('incident and closing rows', () => {
  it('only a TON_UNMATCHED_RESOLVED / SENT_ELSEWHERE proof is an incident', () => {
    const proof = { kind: 'TON_UNMATCHED_RESOLVED', finding: 'SENT_ELSEWHERE', transferId: 't1' };
    expect(compromiseIncidentOf({ id: 'a1', targetId: 'o1', after: { proof } })).toEqual({
      auditId: 'a1',
      orderId: 'o1',
      transferId: 't1',
    });
    const notSent = { after: { proof: { ...proof, finding: 'NOT_SENT' } } };
    expect(compromiseIncidentOf({ id: 'a2', targetId: 'o2', ...notSent })).toBeNull();
    expect(compromiseIncidentOf({ id: 'a3', targetId: 'o3', after: null })).toBeNull();
    const noTransfer = { proof: { kind: proof.kind, finding: proof.finding } };
    expect(compromiseIncidentOf({ id: 'a4', targetId: 'o4', after: noTransfer })).toMatchObject({
      transferId: null,
    });
  });

  it('a rotation row closes the string ids it lists, nothing else', () => {
    expect(rotationClosedIds({ closedAuditIds: ['a1', 7, 'a2'] })).toEqual(['a1', 'a2']);
    expect(rotationClosedIds({ closedAuditIds: 'a1' })).toEqual([]);
    expect(rotationClosedIds(null)).toEqual([]);
  });
});
