import { compile } from 'tailwindcss';
import { describe, expect, it } from 'vitest';
import { HIDE_BACKDROP_WHEN_LOADED } from '../picture-backdrop';

// The class is an arbitrary Tailwind variant: prove it compiles to the rule it is meant to be, so a
// typo cannot quietly leave the glyph showing through a transparent picture.
describe('HIDE_BACKDROP_WHEN_LOADED', () => {
  it('hides the marked children of the box once an img in it is marked loaded', async () => {
    const tailwind = await compile('@tailwind utilities;');
    const css = tailwind.build([HIDE_BACKDROP_WHEN_LOADED]).replace(/\s+/g, ' ');
    expect(css).toMatch(
      /:has\(img\[data-loaded\]\) \[data-picture-backdrop\] \{ visibility: hidden; \}/,
    );
  });
});
