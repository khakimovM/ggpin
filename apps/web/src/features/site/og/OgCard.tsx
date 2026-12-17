import { BRAND } from '@repo/shared';
import { GLYPH_TINT } from '../product/glyph-tints';
import type { OgCardData } from './og-cards';
import { OG_GLYPHS } from './og-glyphs';
import { OG_SIZE } from './og-path';

const tokenOf = (className: string) => className.replace(/^(bg|text)-/, '');

function Glyph({ glyph, color }: { glyph: NonNullable<OgCardData['glyph']>; color: string }) {
  return (
    <svg
      width="150"
      height="150"
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {OG_GLYPHS[glyph].map((shape, index) => {
        if (shape[0] === 'path') return <path key={index} {...shape[1]} />;
        if (shape[0] === 'circle') return <circle key={index} {...shape[1]} />;
        return <line key={index} {...shape[1]} />;
      })}
    </svg>
  );
}

/**
 * The share picture: the brand's wordmark, what the page is about, how it is paid for, and the
 * product's glyph (on the site's own picture, the brand's mark). Dark theme, so it stands out on the
 * white of a chat and of a search page alike. Drawn by satori: inline styles and flex only.
 */
export function OgCard({ card, token }: { card: OgCardData; token: (name: string) => string }) {
  const tint = card.glyph === null ? null : GLYPH_TINT[card.glyph];

  return (
    <div
      style={{
        ...OG_SIZE,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        padding: 72,
        background: token('background'),
        color: token('text'),
        fontFamily: 'Manrope',
      }}
    >
      <div
        style={{
          display: 'flex',
          fontFamily: 'Unbounded',
          fontSize: 52,
          letterSpacing: '-0.045em',
        }}
      >
        <span style={{ color: token('primary-soft-foreground') }}>{BRAND.name.slice(0, 2)}</span>
        <span>{BRAND.name.slice(2)}</span>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div
          style={{
            display: 'flex',
            width: 730,
            fontFamily: 'Unbounded',
            fontSize: 64,
            lineHeight: 1.18,
            letterSpacing: '-0.015em',
          }}
        >
          {card.title}
        </div>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 270,
            height: 270,
            borderRadius: 78,
            background: token(tint === null ? 'primary' : tokenOf(tint.box)),
          }}
        >
          {card.glyph === null || tint === null ? (
            <span
              style={{
                fontFamily: 'Unbounded',
                fontSize: 124,
                letterSpacing: '-0.14em',
                paddingRight: 17,
                color: token('primary-foreground'),
              }}
            >
              {BRAND.name.slice(0, 2)}
            </span>
          ) : (
            <Glyph glyph={card.glyph} color={token(tokenOf(tint.glyph))} />
          )}
        </div>
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 34 }}>
        <span>{card.pay}</span>
        <span style={{ color: token('text-muted') }}>{BRAND.domain}</span>
      </div>
    </div>
  );
}
