import { fireEvent, render, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { isLocalImagePath, isUnoptimizedImagePath, ProductImage } from '../ProductImage';

describe('isLocalImagePath', () => {
  it('accepts a path of the site', () => {
    for (const ok of [
      '/images/stars.png',
      '/assets/products/telegram-stars.svg',
      '/a/b.webp?v=2',
    ]) {
      expect(isLocalImagePath(ok), ok).toBe(true);
    }
  });

  it('refuses everything that could load from another host', () => {
    for (const bad of [
      '',
      'images/stars.png',
      'https://evil.example/x.png',
      '//evil.example/x.png',
      '/\\evil.example/x.png',
      'javascript:alert(1)',
      'data:image/svg+xml,<svg/>',
      'blob:https://site.example/1',
      '/a\u0000b.png',
      '/a\nb.png',
    ]) {
      expect(isLocalImagePath(bad), bad).toBe(false);
    }
  });
});

describe('ProductImage', () => {
  const view = (src: string) =>
    render(
      <span style={{ position: 'relative' }}>
        <ProductImage src={src} alt="Steam" sizes="50vw" />
      </span>,
    );

  it('draws the picture with the product name as its text', () => {
    view('/assets/products/steam.svg');
    expect(document.querySelector('img')?.getAttribute('alt')).toBe('Steam');
  });

  it('loads an uploaded /media/ picture and an SVG as they are, a PNG through the optimiser', () => {
    const media = `/media/${'a'.repeat(64)}.png`;
    expect(isUnoptimizedImagePath(media)).toBe(true);
    expect(isUnoptimizedImagePath('/assets/products/steam.SVG')).toBe(true);
    expect(isUnoptimizedImagePath('/assets/products/steam.png')).toBe(false);
    // Only the path's start counts: a `/media/` segment deeper down is an ordinary asset.
    expect(isUnoptimizedImagePath('/assets/media/x.png')).toBe(false);
    const first = view(media);
    // Straight from the site path (no optimiser URL); the test DOM may resolve it to an absolute URL.
    const loaded = new URL(document.querySelector('img')?.getAttribute('src') ?? '', 'http://x');
    expect(loaded.pathname).toBe(media);
    first.unmount();
    view('/assets/products/steam.png');
    expect(document.querySelector('img')?.getAttribute('src')).toContain('/_next/image');
  });

  it('shows the empty slot, named after the product, for an unusable source', () => {
    const { getByRole } = view('https://evil.example/x.png');
    expect(document.querySelector('img')).toBeNull();
    expect(getByRole('img', { name: 'Steam' })).toBeInTheDocument();
  });

  it('falls back to the empty slot when the picture fails to load', () => {
    const { getByRole } = view('/assets/products/missing.png');
    const image = document.querySelector('img');
    expect(image).not.toBeNull();
    if (image) fireEvent.error(image);
    expect(document.querySelector('img')).toBeNull();
    expect(getByRole('img', { name: 'Steam' })).toBeInTheDocument();
  });

  it('fallback "none": a named picture, and nothing at all when it fails', () => {
    const { container } = render(
      <ProductImage src="/media/a.jpg" alt="Steam" sizes="50vw" fallback="none" priority />,
    );
    const image = container.querySelector('img');
    expect(image).toHaveAttribute('alt', 'Steam');
    expect(image).toHaveAttribute('fetchpriority', 'high');
    expect(image).not.toHaveAttribute('loading', 'lazy');
    if (image) fireEvent.error(image);
    expect(container).toBeEmptyDOMElement();
  });

  // Read by HIDE_BACKDROP_WHEN_LOADED: the glyph behind the picture goes only once it has loaded.
  it('marks the picture as loaded only after it has loaded, and per source', async () => {
    const { rerender } = render(<ProductImage src="/media/a.png" alt="Steam" sizes="50vw" />);
    const first = document.querySelector('img');
    expect(first).not.toHaveAttribute('data-loaded');
    if (first) fireEvent.load(first);
    // next/image reports the load after the picture has decoded, so a moment later.
    await waitFor(() => expect(document.querySelector('img')).toHaveAttribute('data-loaded', ''));
    // A new source is not "loaded" because the previous one was.
    rerender(<ProductImage src="/media/b.png" alt="Steam" sizes="50vw" />);
    expect(document.querySelector('img')).not.toHaveAttribute('data-loaded');
  });

  it('decorative: an empty alt with a picture, nothing at all without one', () => {
    const withPicture = render(
      <ProductImage src="/assets/a.svg" alt="Steam" sizes="64px" decorative />,
    );
    expect(document.querySelector('img')?.getAttribute('alt')).toBe('');
    withPicture.unmount();
    const without = render(
      <ProductImage src="https://evil.example/x.png" alt="Steam" sizes="64px" decorative />,
    );
    expect(document.querySelector('img')).toBeNull();
    expect(without.container).toBeEmptyDOMElement();
  });
});
