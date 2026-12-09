import type userEvent from '@testing-library/user-event';
import { expect } from 'vitest';

/**
 * Puts the text into the field with ONE input event (a paste). `user.type` fires five events and
 * re-renders the whole dialog per character: about 50 renders per long reason, which pushed these
 * cases past the 5 s default under the parallel turbo run. The cases test the dialog, not per-key
 * typing (the few that do keep `user.type`).
 */
export async function fill(
  user: ReturnType<typeof userEvent.setup>,
  field: HTMLElement,
  text: string,
) {
  await user.click(field);
  await user.paste(text);
  expect(field).toHaveValue(text);
}
