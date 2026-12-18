// Not in ProductImage.tsx: that is a client module, and a value a server component imports from
// one is a client reference, not the value (SiteProductCard and ProductHero are server components).

/**
 * For the box a ProductImage is drawn over: hides its `data-picture-backdrop` children (the
 * product's glyph) once the picture has loaded (`data-loaded` on the img), so a picture with a
 * transparent background does not show the glyph through it. Until then, and when the picture fails
 * or there is none, the glyph stays. `visibility` only: nothing moves. Done in CSS (`:has`),
 * because the glyph and the picture may be drawn by different components (the hero's glyph is
 * outside the picture's Suspense boundary); a browser without `:has` keeps the glyph, as before.
 */
export const HIDE_BACKDROP_WHEN_LOADED =
  '[&:has(img[data-loaded])_[data-picture-backdrop]]:invisible';
