'use client';

import { createContext, useContext, useEffect } from 'react';

/** Lets a popup inside the open dialog take Escape for itself; `claim` returns the release. */
export interface DialogEscapeClaims {
  claim: () => () => void;
}

/**
 * Radix closes a dialog from a capture-phase listener on the document, before the field's own
 * keydown runs, so `stopPropagation` in the field cannot keep it open: the dialog has to know
 * that a list inside is open (a combobox's results).
 */
export const DialogEscapeContext = createContext<DialogEscapeClaims | null>(null);

/**
 * While `active`, Escape inside the enclosing Dialog is left to the caller (it closes its list)
 * and does not close the dialog. Outside a Dialog it does nothing.
 */
export function useDialogEscapeClaim(active: boolean): void {
  const claims = useContext(DialogEscapeContext);
  useEffect(() => (active && claims !== null ? claims.claim() : undefined), [active, claims]);
}
