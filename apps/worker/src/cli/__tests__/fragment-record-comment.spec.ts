import { beginCell, type Cell } from '@ton/core';
import {
  commentTemplate,
  payloadCommentTemplate,
  payloadCommentText,
} from '../fragment-record-comment';
import { readPayloadInfo } from '../fragment-record-read';

// The recorder's own minimal BOC reader (no TON library in the tool) against BOCs serialized by
// @ton/core: the comment template of Q-2 (owner 2026-12-02). Synthetic comments only.

const REQ = 'Synth0ReqId0Of24Chars0Ab';
const comment = (text: string, op = 0): Cell =>
  beginCell().storeUint(op, 32).storeStringTail(text).endCell();
const b64 = (cell: Cell, idx = false, crc32 = false): string =>
  cell.toBoc({ idx, crc32 }).toString('base64');

describe('payloadCommentText', () => {
  it.each([
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ])('reads a one-cell comment (idx %s, crc %s)', (idx, crc) => {
    expect(payloadCommentText(b64(comment(`50 Stars Ref#${REQ}`), idx, crc))).toBe(
      `50 Stars Ref#${REQ}`,
    );
  });

  it('reads a snake over several cells', () => {
    const text = `${'long text '.repeat(40)}Ref#${REQ}`;
    expect(payloadCommentText(b64(comment(text)))).toBe(text);
  });

  it('reads an empty comment and a comment with a non-byte-aligned tail as null', () => {
    expect(payloadCommentText(b64(comment('')))).toBe('');
    expect(
      payloadCommentText(b64(beginCell().storeUint(0, 32).storeUint(1, 3).endCell())),
    ).toBeNull();
  });

  it.each([
    ['another op', b64(comment(`Ref#${REQ}`, 0x0f8a7ea5))],
    ['not a BOC', Buffer.from('nope').toString('base64')],
    ['an empty string', ''],
    [
      'a fork',
      b64(beginCell().storeUint(0, 32).storeRef(comment('a')).storeRef(comment('b')).endCell()),
    ],
    [
      'bad UTF-8',
      b64(
        beginCell()
          .storeUint(0, 32)
          .storeBuffer(Buffer.from([0xc3, 0x28]))
          .endCell(),
      ),
    ],
  ])('%s: null', (_, boc) => {
    expect(payloadCommentText(boc)).toBeNull();
  });
});

describe('the template', () => {
  it('replaces the init request id and any other id, keeps the wording', () => {
    expect(commentTemplate(`50 Telegram Stars \n\nRef#${REQ}`, REQ)).toBe(
      '50 Telegram Stars <U+000A><U+000A>Ref#<REQ_ID>',
    );
    expect(commentTemplate('Ref#someoneElse', REQ)).toBe('Ref#<OTHER_REF>');
    // SA L-4: anything outside [A-Za-z0-9 #<>_.-] is shown as ?.
    expect(commentTemplate('Synthetic «Ali» ‘x’ @me', REQ)).toBe('Synthetic ?Ali? ?x? ?me');
    expect(payloadCommentTemplate(b64(comment(`x Ref#${REQ}`)), REQ)).toBe('x Ref#<REQ_ID>');
  });

  it('format 7: the gap and the group separators are written as code points, digits stay', () => {
    const nbsp = String.fromCharCode(0xa0);
    const nnbsp = String.fromCharCode(0x202f);
    expect(commentTemplate(`1${nnbsp}000 Telegram Stars \n\nRef#${REQ}`, REQ)).toBe(
      '1<U+202F>000 Telegram Stars <U+000A><U+000A>Ref#<REQ_ID>',
    );
    expect(commentTemplate(`1${nbsp}000 Telegram Stars\r\n\tRef#x1`, REQ)).toBe(
      '1<U+00A0>000 Telegram Stars<U+000D><U+000A><U+0009>Ref#<OTHER_REF>',
    );
    expect(commentTemplate('1,000 / 1.000 / 1 000 Telegram Stars', REQ)).toBe(
      '1<U+002C>000 ? 1.000 ? 1 000 Telegram Stars',
    );
    expect(commentTemplate(`Telegram Premium for 12 months \n\nRef#${REQ}`, REQ)).toBe(
      'Telegram Premium for 12 months <U+000A><U+000A>Ref#<REQ_ID>',
    );
    // Only those: letters outside ASCII, invisible marks and other symbols stay `?`.
    const zwsp = String.fromCharCode(0x200b);
    const rlm = String.fromCharCode(0x200f);
    expect(commentTemplate(`${rlm}5${zwsp}0 Ali\u00e9 \u0665`, REQ)).toBe('?5?0 Ali? ?');
  });

  it('readPayloadInfo puts the template next to the size and the magic', () => {
    const body = JSON.stringify({
      transaction: { messages: [{ address: 'a', payload: b64(comment(`Ref#${REQ}`)) }] },
    });
    expect(readPayloadInfo(body, REQ)).toEqual([
      expect.objectContaining({ bocMagic: true, comment: 'Ref#<REQ_ID>' }),
    ]);
    // The request id itself never appears in what is staged.
    expect(JSON.stringify(readPayloadInfo(body, REQ))).not.toContain(REQ);
  });
});
