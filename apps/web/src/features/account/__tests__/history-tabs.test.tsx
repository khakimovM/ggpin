import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { HistoryTabs } from '../HistoryTabs';

function Harness() {
  const [value, setValue] = useState<'a' | 'b'>('a');
  return (
    <HistoryTabs
      size="web"
      idBase="h"
      ariaLabel="History"
      value={value}
      onValueChange={setValue}
      options={[
        { value: 'a', label: 'Orders' },
        { value: 'b', label: 'Money' },
      ]}
    />
  );
}

const pillOf = (tab: HTMLElement) => tab.querySelector('span[aria-hidden="true"]');

describe('HistoryTabs', () => {
  it('draws the sliding pill in the selected tab only, hidden from assistive technology', () => {
    render(<Harness />);
    const [orders, money] = screen.getAllByRole('tab');
    expect(orders && pillOf(orders)).not.toBeNull();
    expect(money && pillOf(money)).toBeNull();
    expect(screen.getByRole('tab', { name: 'Orders' })).toHaveAttribute('aria-selected', 'true');
  });

  it('moves the pill and the selection with the arrow keys', async () => {
    render(<Harness />);
    screen.getByRole('tab', { name: 'Orders' }).focus();
    await userEvent.keyboard('{ArrowRight}');
    const money = screen.getByRole('tab', { name: 'Money' });
    expect(money).toHaveAttribute('aria-selected', 'true');
    expect(money).toHaveFocus();
    expect(pillOf(money)).not.toBeNull();
    expect(pillOf(screen.getByRole('tab', { name: 'Orders' }))).toBeNull();
  });
});
