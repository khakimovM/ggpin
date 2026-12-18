'use client';

import { Icon } from '@repo/ui';
import { ImageIcon } from 'lucide-react';
import Image from 'next/image';
import { useState } from 'react';

// Only a path of OUR site is ever loaded: the contract gives `/images/...`-style paths, and an
// absolute URL from the data would be a host the CSP (img-src) and next/image do not allow.
const PROBE = 'https://site.invalid';

export function isLocalImagePath(value: string): boolean {
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return false;
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return false;
  }
  try {
    return new URL(value, PROBE).origin === PROBE;
  } catch {
    return false;
  }
}

interface ProductImageProps {
  src: string;
  /** The product name: the picture's accessible name. */
  alt: string;
  sizes: string;
  className?: string;
  /** The picture adds nothing to the text next to it (the name is printed there): empty alt. */
  decorative?: boolean;
  /**
   * When there is no picture, or it fails: the design's empty slot, or nothing at all, so whatever
   * is behind the picture shows. A decorative picture never draws the slot.
   */
  fallback?: 'slot' | 'none';
  /** The largest picture of the first screen: preloaded, with a high fetch priority. */
  priority?: boolean;
}

/**
 * Loaded as it is, without the next/image optimiser: an SVG (the optimiser does not process it)
 * and an uploaded picture under `/media/` (D-105). The optimiser would fetch `/media/...` from the
 * web container itself, where it is not served: the site's proxy (Caddy) sends it to the API,
 * which already serves a small, immutable file.
 */
export function isUnoptimizedImagePath(value: string): boolean {
  const path = value.split('?')[0] ?? '';
  return path.toLowerCase().endsWith('.svg') || path.startsWith('/media/');
}

/**
 * The product picture, filling its (aspect-ratio) box. When there is no usable picture, or it
 * fails to load, the muted box with an image glyph shows instead (the design's empty slot).
 * SVGs and uploaded `/media/` pictures are served as they are (isUnoptimizedImagePath).
 */
export function ProductImage({
  src,
  alt,
  sizes,
  className,
  decorative = false,
  fallback = decorative ? 'none' : 'slot',
  priority = false,
}: ProductImageProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  // Per source, like `failedSrc`: a new picture is not "loaded" until it has loaded itself.
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
  const usable = isLocalImagePath(src) && failedSrc !== src;
  if (!usable) {
    if (fallback === 'none') return null;
    return (
      <span
        role="img"
        aria-label={alt}
        className="absolute inset-0 grid place-items-center bg-muted text-foreground-muted"
      >
        <Icon icon={ImageIcon} size={28} />
      </span>
    );
  }
  return (
    <Image
      src={src}
      alt={decorative ? '' : alt}
      fill
      sizes={sizes}
      priority={priority}
      fetchPriority={priority ? 'high' : undefined}
      unoptimized={isUnoptimizedImagePath(src)}
      // Read by HIDE_BACKDROP_WHEN_LOADED (picture-backdrop.ts) on the box behind the picture.
      onLoad={() => setLoadedSrc(src)}
      onError={() => setFailedSrc(src)}
      data-loaded={loadedSrc === src ? '' : undefined}
      className={className ?? 'object-cover'}
    />
  );
}
