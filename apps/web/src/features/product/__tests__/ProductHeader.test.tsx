import { describe, expect, it } from 'vitest';
import { renderApp } from '../../auth/__tests__/test-utils';
import { ProductHeader } from '../ProductHeader';
import { STARS } from './product-test-kit';

// The picture an admin uploads (D-105) in the store's and the Mini App's product header.
describe('<ProductHeader>', () => {
  it.each(['compact', 'roomy'] as const)('%s: draws the uploaded picture', (size) => {
    const imageUrl = `/media/${'a'.repeat(64)}.jpg`;
    const { container } = renderApp(
      <ProductHeader product={{ ...STARS, imageUrl }} size={size} />,
      { locale: 'uz' },
    );
    const src = container.querySelector('img')?.getAttribute('src') ?? '';
    expect(new URL(src, 'http://x').pathname).toBe(imageUrl);
  });
});
