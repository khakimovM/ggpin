import { describe, expect, it } from 'vitest';
import { initialsWithoutReady } from './rule-patterns';

// The "every initial waits for the features" rule (rules.test.ts) reads each <m.x ...> tag on its
// own; these prove it flags what it must and lets the allowed forms through.
describe('initialsWithoutReady', () => {
  it('flags the one element of two that does not wait, even when the other one does', () => {
    const text = `
      <m.div initial={ready ? { opacity: 0 } : false} animate={{ opacity: 1 }} />
      <m.span onAnimationComplete={() => done()} initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
        text
      </m.span>`;
    expect(initialsWithoutReady(text)).toEqual(['{ opacity: 0 }']);
  });

  it('does not end a tag at the > of an arrow function before initial', () => {
    const text = '<m.div onDragEnd={(e, info) => end(info)} initial={hidden} />';
    expect(initialsWithoutReady(text)).toEqual(['hidden']);
  });

  it('does not take the initial of a later element for an earlier one', () => {
    const text = '<m.div animate={{ x: 0 }}>a</m.div>\n<div initial={{ opacity: 0 }} />';
    expect(initialsWithoutReady(text)).toEqual([]);
  });

  it.each([
    '<m.div initial={false} animate={{ opacity: 1 }} />',
    '<m.div initial={ready ? hidden : false} />',
    '<m.span initial={ready && grow && !reduced ? { scaleY: 0 } : false} />',
    '<m.div initial={reduced || !ready ? false : { opacity: 0 }} />',
    '<m.div animate={{ opacity: 1 }} />',
  ])('allows %s', (text) => {
    expect(initialsWithoutReady(text)).toEqual([]);
  });
});
