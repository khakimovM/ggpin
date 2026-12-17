import {
  ChessKnight,
  Coins,
  Crosshair,
  Crown,
  Flame,
  Gem,
  Shield,
  Star,
  Swords,
  Ticket,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { GLYPH_TINT, type GlyphTint } from './glyph-tints';
import { SEO_PRODUCTS, type SeoGlyph } from './seo-products';

// A product without an uploaded picture (D-105) is drawn with a glyph on a tint of the design's own
// tokens, the same on its page, on the landing's tiles and on its share picture. No game logo or
// artwork is used: those belong to the games' publishers.

const ICONS: Record<SeoGlyph, LucideIcon> = {
  star: Star,
  crown: Crown,
  crosshair: Crosshair,
  gem: Gem,
  flame: Flame,
  coins: Coins,
  knight: ChessKnight,
  swords: Swords,
  zap: Zap,
  ticket: Ticket,
  shield: Shield,
};

export interface GlyphLook extends GlyphTint {
  icon: LucideIcon;
}

export const glyphLook = (glyph: SeoGlyph): GlyphLook => ({
  icon: ICONS[glyph],
  ...GLYPH_TINT[glyph],
});

const BY_SLUG = new Map<string, GlyphLook>(
  SEO_PRODUCTS.map((product) => [product.slug, glyphLook(product.glyph)]),
);

/** The look of a catalog product; undefined for one the site has no page for. */
export const glyphOf = (slug: string): GlyphLook | undefined => BY_SLUG.get(slug);
