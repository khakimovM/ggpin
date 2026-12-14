import { Crown, Gamepad2, Gift, Star, Zap, type LucideIcon } from 'lucide-react';

// The store banner's look (Store.dc.html catalog banner), shared by the web strip and the admin
// panel's preview so both draw the same thing. Names mirror the shared `BANNER_THEMES` and
// `BANNER_ICONS` lists (packages/shared/src/catalog/banner-schemas.ts); this package does not
// depend on shared, so the web and the admin check the match with `satisfies` where they use it.

export type BannerLookTheme = 'primary' | 'premium' | 'accent' | 'soft';
export type BannerLookIcon = 'percent' | 'gift' | 'star' | 'crown' | 'gamepad' | 'zap';

export interface BannerThemeClasses {
  /** The banner's background and text. */
  surface: string;
  /** Its call-to-action button. */
  button: string;
  /** The round badge with the glyph or the picture. */
  glyphSurface: string;
}

/**
 * The banner colours: design-token pairs only (the admin picks a name, never CSS), each checked
 * for contrast in both themes. primary and premium are the design's two banners.
 */
export const BANNER_THEME_CLASSES: Readonly<Record<BannerLookTheme, BannerThemeClasses>> = {
  primary: {
    surface: 'bg-primary text-primary-foreground',
    button: 'bg-primary-foreground text-primary',
    glyphSurface: 'bg-accent text-accent-foreground',
  },
  // White (--primary-foreground, white in both themes) on --premium passes contrast in the light
  // theme only (the dark --premium is pale): the dark theme puts --background on it instead.
  premium: {
    surface: 'bg-premium text-primary-foreground dark:text-background',
    button: 'bg-primary-foreground text-premium dark:bg-background dark:text-premium',
    glyphSurface:
      'bg-primary-foreground/18 text-primary-foreground dark:bg-background/18 dark:text-background',
  },
  accent: {
    surface: 'bg-accent text-accent-foreground',
    button: 'bg-accent-foreground text-accent',
    glyphSurface: 'bg-primary text-primary-foreground',
  },
  soft: {
    surface: 'bg-primary-soft text-primary-soft-foreground',
    button: 'bg-primary text-primary-foreground',
    glyphSurface: 'bg-primary text-primary-foreground',
  },
};

/** The glyphs drawn as icons; `percent` is the referral banner's «1%» text, drawn by the caller. */
export const BANNER_ICON_GLYPHS: Readonly<Record<Exclude<BannerLookIcon, 'percent'>, LucideIcon>> =
  {
    gift: Gift,
    star: Star,
    crown: Crown,
    gamepad: Gamepad2,
    zap: Zap,
  };
