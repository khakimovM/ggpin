import type { SeoGlyph } from './seo-products';

/** The tint of a product's glyph: design tokens, as Tailwind classes. */
export interface GlyphTint {
  /** Background of the box. */
  box: `bg-${string}`;
  /** Colour of the glyph. */
  glyph: `text-${string}`;
}

export const GLYPH_TINT: Record<SeoGlyph, GlyphTint> = {
  star: { box: 'bg-star-soft', glyph: 'text-star' },
  crown: { box: 'bg-premium-soft', glyph: 'text-premium' },
  crosshair: { box: 'bg-accent-soft', glyph: 'text-accent-soft-foreground' },
  gem: { box: 'bg-info-soft', glyph: 'text-info' },
  flame: { box: 'bg-warning-soft', glyph: 'text-warning' },
  coins: { box: 'bg-star-soft', glyph: 'text-star' },
  knight: { box: 'bg-premium-soft', glyph: 'text-premium' },
  swords: { box: 'bg-primary-soft', glyph: 'text-primary-soft-foreground' },
  zap: { box: 'bg-danger-soft', glyph: 'text-danger' },
  ticket: { box: 'bg-info-soft', glyph: 'text-info' },
  shield: { box: 'bg-success-soft', glyph: 'text-success' },
};
