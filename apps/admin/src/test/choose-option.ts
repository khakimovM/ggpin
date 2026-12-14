import { screen } from '@testing-library/react';
import type userEvent from '@testing-library/user-event';

/** Picks an option of the shared listbox dropdown (the <Select> that replaced native selects). */
export async function chooseOption(
  user: ReturnType<typeof userEvent.setup>,
  combobox: HTMLElement,
  option: string,
) {
  await user.click(combobox);
  await user.click(await screen.findByRole('option', { name: option }));
}
