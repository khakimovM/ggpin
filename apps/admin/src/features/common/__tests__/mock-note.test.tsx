import { screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isGroupMocked } from '../../../lib/api/client';
import { renderAdmin } from '../../../test/render';
import { MockNote } from '../MockNote';

vi.mock('../../../lib/api/client', () => ({ isGroupMocked: vi.fn() }));

afterEach(() => {
  vi.mocked(isGroupMocked).mockReset();
});

describe('MockNote', () => {
  it('stays away when the group talks to the real API (production shows real data)', () => {
    vi.mocked(isGroupMocked).mockReturnValue(false);
    renderAdmin(<MockNote group="orders" />);
    expect(screen.queryByText(/Namuna maʼlumotlar/)).toBeNull();
    expect(isGroupMocked).toHaveBeenCalledWith('orders');
  });

  it('says the data is a sample while the group is mocked', () => {
    vi.mocked(isGroupMocked).mockReturnValue(true);
    renderAdmin(<MockNote group="wallet" />);
    expect(screen.getByText(/Namuna maʼlumotlar/)).toBeInTheDocument();
  });
});
