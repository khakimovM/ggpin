// The share pictures are drawn without CSS, so the colours are read from the design's token file
// (packages/ui/tokens.css) instead of being written down a second time.

/** The tokens of one theme: `--star-soft` is under `star-soft`. */
export function readTokens(css: string, theme: 'light' | 'dark'): ReadonlyMap<string, string> {
  const start = css.indexOf(`[data-theme="${theme}"]{`);
  if (start === -1) throw new Error(`no ${theme} theme in the design tokens`);
  const block = css.slice(start, css.indexOf('}', start));
  return new Map(
    [...block.matchAll(/--([\w-]+):([^;]+);/g)].map((match) => [match[1] ?? '', match[2] ?? '']),
  );
}

/** The value of a token; one that does not exist stops the build instead of drawing nothing. */
export function tokenReader(tokens: ReadonlyMap<string, string>) {
  return (name: string): string => {
    const value = tokens.get(name);
    if (value === undefined) throw new Error(`no design token --${name}`);
    return value;
  };
}
