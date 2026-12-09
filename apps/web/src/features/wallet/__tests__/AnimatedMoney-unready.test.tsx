import { MotionProvider } from '@repo/ui';
import { describe, expect, it } from 'vitest';
import { renderApp } from '../../auth/__tests__/test-utils';
import { AnimatedMoney } from '../AnimatedMoney';

// The group separator of formatMoney is a narrow no-break space; any single character matches.
const amount = (text: string) => new RegExp(text.replace(' ', '.'));

// A features chunk that never arrives: the MotionProvider stays not ready.
const never = () => new Promise<never>(() => undefined);

describe('AnimatedMoney without Motion features: the server string, at once', () => {
  it('no MotionProvider: a new balance replaces the old one in the same render', () => {
    const { container, rerender } = renderApp(<AnimatedMoney tiyin="8540000" />, {
      motion: false,
    });
    expect(container).toHaveTextContent(amount('85 400'));
    rerender(<AnimatedMoney tiyin="9540012" />);
    expect(container).toHaveTextContent(amount('95 400,12'));
    expect(container).not.toHaveTextContent(amount('85 400'));
  });

  it('features still loading (or failed): the same, no frozen motion value', () => {
    const { container, rerender } = renderApp(
      <MotionProvider features={never}>
        <AnimatedMoney tiyin="8540000" />
      </MotionProvider>,
      { motion: false },
    );
    rerender(
      <MotionProvider features={never}>
        <AnimatedMoney tiyin="-120000" />
      </MotionProvider>,
    );
    expect(container).toHaveTextContent(/[−-]1.200/);
    expect(container).not.toHaveTextContent(amount('85 400'));
  });
});
