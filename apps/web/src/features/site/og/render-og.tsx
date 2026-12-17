import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ImageResponse } from 'next/og';
import type { OgCardData } from './og-cards';
import { OgCard } from './OgCard';
import { OG_SIZE } from './og-path';
import { readTokens, tokenReader } from './og-tokens';

// Every file is read from the app's own folder: no font or picture is fetched from the network, at
// build time or later. The fonts are the design's (both under the SIL Open Font License, the texts
// lie next to them).
const FONTS = join(process.cwd(), 'src/features/site/og/fonts');
const TOKENS = join(process.cwd(), '../../packages/ui/tokens.css');

// A day, then the old picture while the new one is fetched: the address of a picture does not change
// when its drawing does, so it must not be kept for ever (the default of ImageResponse is a year,
// `immutable`).
const CACHE_CONTROL = 'public, max-age=86400, stale-while-revalidate=604800';

export async function renderOg(card: OgCardData): Promise<ImageResponse> {
  const [unbounded, manrope, css] = await Promise.all([
    readFile(join(FONTS, 'Unbounded-Bold.ttf')),
    readFile(join(FONTS, 'Manrope-Bold.ttf')),
    readFile(TOKENS, 'utf8'),
  ]);
  return new ImageResponse(<OgCard card={card} token={tokenReader(readTokens(css, 'dark'))} />, {
    ...OG_SIZE,
    headers: { 'Cache-Control': CACHE_CONTROL },
    fonts: [
      { name: 'Unbounded', data: unbounded, weight: 700, style: 'normal' },
      { name: 'Manrope', data: manrope, weight: 700, style: 'normal' },
    ],
  });
}
