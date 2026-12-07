import { beginCell, type Cell } from '@ton/core';
import { COMMENT_MAX_BYTES, commentRef, commentText, payloadNamesRequest } from '../ton-comment';
import { PayloadRefMismatchError, assertPayloadNamesRequest } from '../ton-order-sign-checks';

// The payment comment and its Ref# (stage 2, D-82 (4)(a), SA I-1). Synthetic comments only: the
// recorded payload is redacted, so no Fragment wording is assumed beyond `Ref#<req_id>`.

const REQ = 'Synth0ReqId0Of24Chars0Ab';
const comment = (text: string, op = 0): Cell =>
  beginCell().storeUint(op, 32).storeStringTail(text).endCell();

describe('commentText', () => {
  it('reads an op-0 comment, also one that snakes over several cells', () => {
    expect(commentText(comment(`50 stars Ref#${REQ}`))).toBe(`50 stars Ref#${REQ}`);
    const long = `${'x'.repeat(300)} Ref#${REQ}`;
    expect(commentText(comment(long))).toBe(long);
  });

  it('null for another op, a split byte, a fork, too long or bad UTF-8', () => {
    expect(commentText(comment(`Ref#${REQ}`, 0x0f8a7ea5))).toBeNull();
    expect(commentText(beginCell().storeUint(0, 16).endCell())).toBeNull();
    expect(commentText(beginCell().storeUint(0, 32).storeUint(1, 3).endCell())).toBeNull();
    const fork = beginCell()
      .storeUint(0, 32)
      .storeRef(beginCell().storeStringTail('a').endCell())
      .storeRef(beginCell().storeStringTail('b').endCell())
      .endCell();
    expect(commentText(fork)).toBeNull();
    expect(commentText(comment('y'.repeat(COMMENT_MAX_BYTES + 1)))).toBeNull();
    const badUtf8 = beginCell()
      .storeUint(0, 32)
      .storeBuffer(Buffer.from([0xc3, 0x28]))
      .endCell();
    expect(commentText(badUtf8)).toBeNull();
  });
});

describe('commentRef', () => {
  it.each([
    [`Ref#${REQ}`, REQ],
    [`50 Telegram Stars \n\nRef#${REQ}`, REQ],
    [`Ref#${REQ} tail`, REQ],
    [`Ref#${REQ}.`, REQ],
  ])('%j names %s', (text, ref) => {
    expect(commentRef(text)).toBe(ref);
  });

  it.each([
    ['no Ref', 'just a comment'],
    ['an empty id', 'Ref# x'],
    ['two Refs', `Ref#${REQ} Ref#${REQ}`],
    ['an id longer than 128', `Ref#${'a'.repeat(129)}`],
    ['lower-case mark', `ref#${REQ}`],
  ])('%s: null', (_, text) => {
    expect(commentRef(text)).toBeNull();
  });
});

describe('payloadNamesRequest', () => {
  it('true only for exactly our request id', () => {
    expect(payloadNamesRequest(comment(`Ref#${REQ}`), REQ)).toBe(true);
    expect(payloadNamesRequest(comment(`Ref#${REQ}x`), REQ)).toBe(false);
    expect(payloadNamesRequest(comment(`Ref#${REQ.slice(1)}`), REQ)).toBe(false);
    expect(payloadNamesRequest(comment(`Ref#other`), REQ)).toBe(false);
    expect(payloadNamesRequest(comment(`Ref#${REQ}`, 1), REQ)).toBe(false);
  });
});

describe('assertPayloadNamesRequest (the signing-time check)', () => {
  const payload = comment(`Ref#${REQ}`);
  const hash = payload.hash().toString('hex');
  const request = (boc: unknown) => ({ fragment: { reqId: REQ }, ton: { payloadBoc: boc } });
  const b64 = (cell: Cell) => cell.toBoc().toString('base64');

  it('passes for the stored payload that names the request', () => {
    expect(() => assertPayloadNamesRequest(request(b64(payload)), hash, REQ)).not.toThrow();
  });

  it.each([
    ['another request id', () => assertPayloadNamesRequest(request(b64(payload)), hash, 'other')],
    [
      'a payload naming another request',
      () => {
        const other = comment('Ref#other');
        assertPayloadNamesRequest(request(b64(other)), other.hash().toString('hex'), REQ);
      },
    ],
    [
      'a hash that is not the signed one',
      () => assertPayloadNamesRequest(request(b64(payload)), '0'.repeat(64), REQ),
    ],
    ['no payload', () => assertPayloadNamesRequest({ fragment: { reqId: REQ } }, hash, REQ)],
    ['a payload that is no BOC', () => assertPayloadNamesRequest(request('bm9wZQ=='), hash, REQ)],
    ['a request that is no object', () => assertPayloadNamesRequest(null, hash, REQ)],
  ])('%s: PayloadRefMismatchError (nothing signed)', (_, run) => {
    expect(run).toThrow(PayloadRefMismatchError);
  });
});
