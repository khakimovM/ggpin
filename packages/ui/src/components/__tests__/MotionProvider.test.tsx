import { render, screen, waitFor } from '@testing-library/react';
import { motion } from 'motion/react';
import * as m from 'motion/react-m';
import { describe, expect, it, vi } from 'vitest';
import { loadMotionFeatures } from '../../lib/load-motion-features';
import { motionFeatures } from '../../lib/motion-features';
import { useMotionReady } from '../../lib/motion-ready';
import { FadeIn } from '../FadeIn';
import { MotionProvider } from '../MotionProvider';
import { Sheet } from '../Sheet';

/** An element animated the way the components do it: `initial` only once the features are in. */
function Box({ id }: { id: string }) {
  const ready = useMotionReady();
  return (
    <m.div
      data-testid={id}
      data-ready={String(ready)}
      initial={ready ? { opacity: 0 } : false}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.05 }}
    />
  );
}

function OpenSheet() {
  return (
    <Sheet open onOpenChange={() => undefined} title="Sheet" closeLabel="Yopish">
      <p data-testid="sheet-body">body</p>
    </Sheet>
  );
}

/** The opacity of the nearest element with an inline opacity, from this one up. */
function opacityAround(element: HTMLElement): string {
  let node: HTMLElement | null = element;
  while (node && node.style.opacity === '') node = node.parentElement;
  return node?.style.opacity ?? '';
}

describe('MotionProvider: a strict LazyMotion with lazily loaded features (D-88 M3)', () => {
  it('loads the features after the first render; an element mounted then animates in', async () => {
    const view = render(
      <MotionProvider>
        <Box id="early" />
      </MotionProvider>,
    );
    // Before the features nothing waits hidden.
    expect(screen.getByTestId('early')).toHaveAttribute('data-ready', 'false');
    expect(screen.getByTestId('early').style.opacity).not.toBe('0');
    await waitFor(() => expect(screen.getByTestId('early')).toHaveAttribute('data-ready', 'true'));
    expect(screen.getByTestId('early').style.opacity).not.toBe('0');

    view.rerender(
      <MotionProvider>
        <Box id="early" />
        <Box id="later" />
      </MotionProvider>,
    );
    expect(screen.getByTestId('later').style.opacity).toBe('0');
    await waitFor(() => expect(screen.getByTestId('later').style.opacity).toBe('1'));
  });

  it('a chunk that never arrives leaves content shown, never at opacity 0 or off screen', () => {
    const never = () => new Promise<typeof motionFeatures>(() => undefined);
    render(
      <MotionProvider features={never}>
        <Box id="box" />
        <FadeIn>
          <p data-testid="faded">rows</p>
        </FadeIn>
        <OpenSheet />
      </MotionProvider>,
    );
    expect(screen.getByTestId('box').style.opacity).not.toBe('0');
    expect(opacityAround(screen.getByTestId('faded'))).not.toBe('0');
    expect(opacityAround(screen.getByTestId('sheet-body'))).not.toBe('0');
    expect(screen.getByRole('dialog').style.transform).not.toContain('100%');
  });

  it('a chunk that fails: one warning without the error, no rejection, never ready', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const failing = () =>
        loadMotionFeatures(() => Promise.reject(new Error('ChunkLoadError: /_next/x.js')));
      render(
        <MotionProvider features={failing}>
          <Box id="box" />
        </MotionProvider>,
      );
      await waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
      expect(warn.mock.calls[0]).toHaveLength(1);
      expect(String(warn.mock.calls[0]?.[0])).not.toContain('ChunkLoadError');
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(screen.getByTestId('box')).toHaveAttribute('data-ready', 'false');
      expect(screen.getByTestId('box').style.opacity).not.toBe('0');
      expect(document.documentElement).not.toHaveAttribute('data-motion-ready');
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
      warn.mockRestore();
    }
  });

  it('marks <html data-motion-ready="1"> once ready, and clears it on unmount', async () => {
    expect(document.documentElement).not.toHaveAttribute('data-motion-ready');
    const view = render(
      <MotionProvider>
        <Box id="box" />
      </MotionProvider>,
    );
    expect(document.documentElement).not.toHaveAttribute('data-motion-ready');
    await waitFor(() => expect(document.documentElement).toHaveAttribute('data-motion-ready', '1'));
    expect(screen.getByTestId('box')).toHaveAttribute('data-ready', 'true');
    view.unmount();
    expect(document.documentElement).not.toHaveAttribute('data-motion-ready');
  });

  // A guard, not a regression test: React 19 is silent about a state update on an unmounted
  // component, so this cannot tell the fix apart; it proves a late chunk leaves no trace.
  it('a chunk that arrives after unmount leaves no motion-ready mark and no error', async () => {
    let arrive: (bundle: typeof motionFeatures) => void = () => undefined;
    const late = () =>
      new Promise<typeof motionFeatures>((resolve) => {
        arrive = resolve;
      });
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const view = render(
        <MotionProvider features={late}>
          <Box id="box" />
        </MotionProvider>,
      );
      view.unmount();
      arrive(motionFeatures);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(document.documentElement).not.toHaveAttribute('data-motion-ready');
      expect(error).not.toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
  });

  it('without a MotionProvider (the marketing pages) components render shown', () => {
    render(<OpenSheet />);
    expect(opacityAround(screen.getByTestId('sheet-body'))).not.toBe('0');
    expect(screen.getByRole('dialog').style.transform).not.toContain('100%');
  });

  it('is strict: a motion element (the full bundle) inside it throws', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(() =>
        render(
          <MotionProvider features={motionFeatures}>
            <motion.div />
          </MotionProvider>,
        ),
      ).toThrow(/LazyMotion/);
    } finally {
      errors.mockRestore();
    }
  });
});
