import { randomBytes } from 'node:crypto';
import {
  recordLeaks,
  recordSanitizer,
  sanitizeRecordBody,
  sanitizeRecordJson,
  sanitizeRecordText,
} from '../ton-record-sanitize';
import { selftestKnownValues, selftestRoles } from '../ton-selftest-recorder';
import { dryRunTonWallet, walletContractFor } from '../ton-wallet';

// `ton:selftest --record` (S12, Q-15): every address, hash and BOC is shortened before a file is
// written, and the written text is checked again. Synthetic values only (a random dry-run key).

const wallet = dryRunTonWallet('testnet');
const raw = wallet.address.toRawString();
const friendly = wallet.address.toString({ urlSafe: true, bounceable: false, testOnly: true });
const hexHash = randomBytes(32).toString('hex');
const b64Hash = randomBytes(32).toString('base64');
const boc = randomBytes(300).toString('base64');

describe('ton:selftest --record sanitizer', () => {
  it('shortens addresses, hashes and BOCs in free text, keeps numbers', () => {
    const text = `account ${raw} (${friendly}) tx ${hexHash} / ${b64Hash} boc ${boc} lt 47000000000003`;
    const out = sanitizeRecordText(text);
    for (const value of [raw, friendly, hexHash, b64Hash, boc]) expect(out).not.toContain(value);
    expect(out).toContain('lt 47000000000003');
    expect(out).toContain(`<addr:0:${raw.slice(2, 6)}…${raw.slice(-4)}>`);
    expect(out).toContain('<blob:400 chars>');
    expect(recordLeaks(out, [raw, friendly])).toEqual([]);
  });

  it('walks a toncenter-like JSON body: shape and numbers stay, values are cut', () => {
    const body = JSON.stringify({
      ok: true,
      result: [
        {
          '@type': 'raw.transaction',
          utime: 1_765_000_000,
          data: boc,
          transaction_id: { lt: '47000000000003', hash: b64Hash },
          fee: '2753208',
          in_msg: { source: friendly, destination: raw, value: '10000000', bounced: true },
        },
      ],
    });
    const out = JSON.stringify(sanitizeRecordBody(body));
    expect(out).toContain('"utime":1765000000');
    expect(out).toContain('"fee":"2753208"');
    expect(out).toContain('"bounced":true');
    expect(out).toContain('"lt":"47000000000003"');
    expect(recordLeaks(out, [raw, friendly, b64Hash, boc])).toEqual([]);
  });

  it('a body that is not JSON is sanitized as text', () => {
    expect(sanitizeRecordBody(`error at ${raw}`)).toBe(
      `error at <addr:0:${raw.slice(2, 6)}…${raw.slice(-4)}>`,
    );
  });

  it('bigints become strings, other non-JSON values null', () => {
    expect(sanitizeRecordJson({ a: 10n, b: [1, 'x'], c: () => 1 })).toEqual({
      a: '10',
      b: [1, 'x'],
      c: null,
    });
  });

  it('SA L-1: bytes become their size, class instances (an Address, a Buffer) are never walked', () => {
    const out = sanitizeRecordJson({
      buffer: Buffer.from(boc, 'base64'),
      view: new Uint8Array(7),
      arrayBuffer: new ArrayBuffer(5),
      address: wallet.address,
      date: new Date(0),
      plain: Object.assign(Object.create(null) as object, { n: 1 }),
    });
    expect(out).toEqual({
      buffer: '<blob:300 bytes>',
      view: '<blob:7 bytes>',
      arrayBuffer: '<blob:5 bytes>',
      address: '<object>',
      date: '<object>',
      plain: { n: 1 },
    });
    expect(recordLeaks(JSON.stringify(out), selftestKnownValues(wallet))).toEqual([]);
  });

  it('SA L-2: our own accounts and key become role labels, nothing of them is left', () => {
    const s = recordSanitizer(selftestRoles(wallet));
    const sub2 = walletContractFor(wallet.own.publicKey, 'testnet', 2).address;
    const text = [
      raw,
      raw.toUpperCase(),
      friendly,
      wallet.address.hash.toString('hex'),
      sub2.toString({ urlSafe: false, bounceable: true, testOnly: false }),
      wallet.own.publicKey.toString('base64'),
      `other ${hexHash}`,
    ].join(' ');
    expect(s.text(text)).toBe(
      `<our-wallet> <our-wallet> <our-wallet> <our-wallet> <subwallet-2> <our-public-key> other <hex:${hexHash.slice(0, 4)}…${hexHash.slice(-4)}>`,
    );
  });

  it('SA I-1 / CR #4: message texts keep their length only, keys are sanitized too', () => {
    const s = recordSanitizer(selftestRoles(wallet));
    const out = s.json({
      in_msg: { message: `hello ${raw}`, msg_data: { text: 'aGVsbG8=' }, value: '5' },
      [raw]: 1,
    });
    expect(out).toEqual({
      in_msg: {
        message: `<text:${String(6 + raw.length)} chars>`,
        msg_data: { text: '<text:8 chars>' },
        value: '5',
      },
      '<our-wallet>': 1,
    });
  });

  it('the leak check catches what slipped through, naming rules only', () => {
    expect(recordLeaks(`x ${raw}`, [])).toContain('raw-address');
    expect(recordLeaks(`x ${b64Hash}`, [])).toContain('long-token');
    // Not a mnemonic: the NATO alphabet, only the look (a dozen short lowercase words).
    const words = 'alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima';
    expect(recordLeaks(words, [])).toContain('word-run');
    const pubkey = wallet.own.publicKey.toString('hex').slice(0, 20);
    expect(recordLeaks(`k ${pubkey}`, [pubkey])).toEqual(['known-value']);
    expect(recordLeaks('toncenter answered 404: not found', [raw])).toEqual([]);
  });
});
