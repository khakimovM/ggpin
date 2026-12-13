import { act, render } from '@testing-library/react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ENTRANCE_CLASS, useEntranceClass } from './use-entrance';

function Column() {
  return <main className={useEntranceClass()}>content</main>;
}

describe('useEntranceClass', () => {
  it('a column in the server HTML has no entrance (never transparent before JS)', () => {
    expect(renderToString(<Column />)).not.toContain(ENTRANCE_CLASS);
  });

  it('a column hydrated from the server HTML keeps none after hydration either', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    container.innerHTML = renderToString(<Column />);
    let root: ReturnType<typeof hydrateRoot> | undefined;
    await act(async () => {
      root = hydrateRoot(container, <Column />);
      await Promise.resolve();
    });
    expect(container.querySelector('main')?.className ?? '').not.toContain(ENTRANCE_CLASS);
    act(() => root?.unmount());
    container.remove();
  });

  it('a column mounted in the browser (after a gate, a move) gets the entrance', () => {
    const { container } = render(<Column />);
    expect(container.querySelector('main')).toHaveClass(ENTRANCE_CLASS);
  });
});
