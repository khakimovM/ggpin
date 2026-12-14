'use client';

import { X } from 'lucide-react';
import { AnimatePresence } from 'motion/react';
import * as m from 'motion/react-m';
import { Dialog as RadixDialog } from 'radix-ui';
import { useMemo, useRef, type ReactNode } from 'react';
import { cn } from '../lib/cn';
import { DialogEscapeContext, type DialogEscapeClaims } from '../lib/dialog-escape';
import { DURATION, EASE, REDUCED_FADE, useReducedMotion } from '../lib/motion';
import { useMotionReady } from '../lib/motion-ready';
import { FOCUS_RING } from '../lib/styles';
import { Icon } from './Icon';

export interface DialogProps {
  open: boolean;
  /** Called with false for Escape, an overlay press and the close button. */
  onOpenChange: (open: boolean) => void;
  title: string;
  /** The line under the title (what the action does, to which record). */
  description?: ReactNode;
  /** An <Icon> shown on the tone's soft square, left of the title. */
  icon?: ReactNode;
  /** danger: a destructive action (red accent line and icon); primary otherwise. */
  tone?: 'primary' | 'danger';
  /** Accessible name of the close button. */
  closeLabel: string;
  children?: ReactNode;
  /** The action row (cancel + confirm), right-aligned. */
  footer?: ReactNode;
  /** While true, Escape and an overlay press do not close it (a request is in flight). */
  dismissible?: boolean;
  className?: string;
}

const TONE = {
  primary: { accent: 'border-t-primary', icon: 'bg-primary-soft text-primary-soft-foreground' },
  danger: { accent: 'border-t-danger', icon: 'bg-danger-soft text-danger' },
} as const;

/**
 * The scrolling middle of a dialog: takes the room between the header and the action row and is
 * the only part that scrolls. `pt-1` keeps the first field's focus ring inside the clip.
 */
export const DIALOG_BODY =
  'flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto overscroll-contain px-5 pt-1 pb-4 *:flex-none';

/** The pinned action row (audit line + buttons) under DIALOG_BODY, always at the box's bottom. */
export const DIALOG_FOOTER =
  'flex flex-none flex-col gap-3 border-t border-border bg-elevated px-5 pt-3 pb-5';

/**
 * The desktop action dialog of the admin panel (Admin.dc.html dialogs): max 480 wide, a 4px accent
 * line on top, icon + title + description, body, and a right-aligned action row. Radix supplies
 * the focus trap, Escape, scroll lock and aria; motion the fade and scale (a fade alone under
 * reduced motion).
 */
export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  icon,
  tone = 'primary',
  closeLabel,
  children,
  footer,
  dismissible = true,
  className,
}: DialogProps) {
  const reduced = useReducedMotion();
  const ready = useMotionReady();
  const opener = useRef<HTMLElement | null>(null);
  const hidden = reduced ? { opacity: 0 } : { opacity: 0, scale: 0.96 };
  const shown = reduced ? { opacity: 1 } : { opacity: 1, scale: 1 };
  const guard = (event: Event) => {
    if (!dismissible) event.preventDefault();
  };
  // A list open inside (useDialogEscapeClaim) takes Escape: it closes the list, not the dialog.
  const escapeClaims = useRef(0);
  const claims = useMemo<DialogEscapeClaims>(
    () => ({
      claim: () => {
        escapeClaims.current += 1;
        return () => {
          escapeClaims.current -= 1;
        };
      },
    }),
    [],
  );
  const onEscape = (event: KeyboardEvent) => {
    if (escapeClaims.current > 0) event.preventDefault();
    guard(event);
  };

  return (
    <DialogEscapeContext.Provider value={claims}>
      <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
        <AnimatePresence>
          {open ? (
            <RadixDialog.Portal forceMount>
              <RadixDialog.Overlay forceMount asChild>
                <m.div
                  className="fixed inset-0 z-40 bg-overlay"
                  initial={ready ? { opacity: 0 } : false}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: reduced ? REDUCED_FADE.duration : DURATION.base }}
                />
              </RadixDialog.Overlay>
              <div className="pointer-events-none fixed inset-0 z-50 grid place-items-center p-4 md:p-6">
                <RadixDialog.Content
                  forceMount
                  asChild
                  onEscapeKeyDown={onEscape}
                  onPointerDownOutside={guard}
                  onInteractOutside={guard}
                  // Opened by app state, not by a Dialog.Trigger: the opener is remembered here and
                  // focused again on close.
                  onOpenAutoFocus={() => {
                    opener.current =
                      document.activeElement instanceof HTMLElement ? document.activeElement : null;
                  }}
                  onCloseAutoFocus={(event) => {
                    event.preventDefault();
                    opener.current?.focus();
                  }}
                  {...(description ? {} : { 'aria-describedby': undefined })}
                >
                  <m.div
                    initial={ready ? hidden : false}
                    animate={{
                      ...shown,
                      transition: reduced
                        ? REDUCED_FADE
                        : { duration: DURATION.base, ease: EASE.out },
                    }}
                    exit={{
                      ...hidden,
                      transition: reduced
                        ? REDUCED_FADE
                        : { duration: DURATION.fast, ease: EASE.in },
                    }}
                    className={cn(
                      // The box itself never scrolls: header and action row stay put, only the body
                      // between them scrolls, so nothing slides under the buttons.
                      'pointer-events-auto flex max-h-[min(90dvh,calc(100dvh-32px))] w-full max-w-[480px] flex-col overflow-hidden',
                      'rounded-[18px] border border-t-4 border-border bg-elevated text-foreground shadow-lg',
                      'focus-visible:outline-none',
                      TONE[tone].accent,
                      className,
                    )}
                  >
                    <div className="flex flex-none items-start gap-3 px-5 pt-5 pb-3.5">
                      {icon ? (
                        <span
                          className={cn(
                            'grid size-10 flex-none place-items-center rounded-control',
                            TONE[tone].icon,
                          )}
                        >
                          {icon}
                        </span>
                      ) : null}
                      <div className="flex min-w-0 flex-1 flex-col gap-1">
                        <RadixDialog.Title className="m-0 text-[17px] leading-[22px] font-extrabold">
                          {title}
                        </RadixDialog.Title>
                        {description ? (
                          <RadixDialog.Description className="m-0 text-[13px] leading-[19px] font-semibold text-foreground-secondary tabular-nums">
                            {description}
                          </RadixDialog.Description>
                        ) : null}
                      </div>
                      <RadixDialog.Close
                        aria-label={closeLabel}
                        disabled={!dismissible}
                        className={cn(
                          'grid size-8 flex-none place-items-center rounded-[9px] bg-muted text-foreground disabled:opacity-50',
                          FOCUS_RING,
                        )}
                      >
                        <Icon icon={X} size={16} />
                      </RadixDialog.Close>
                    </div>
                    {footer ? (
                      <>
                        <div className={DIALOG_BODY}>{children}</div>
                        <div className={cn(DIALOG_FOOTER, 'flex-row flex-wrap justify-end gap-2')}>
                          {footer}
                        </div>
                      </>
                    ) : (
                      // Without a footer the children lay out the rest: a form that owns its submit
                      // row puts DIALOG_BODY and DIALOG_FOOTER inside itself.
                      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
                    )}
                  </m.div>
                </RadixDialog.Content>
              </div>
            </RadixDialog.Portal>
          ) : null}
        </AnimatePresence>
      </RadixDialog.Root>
    </DialogEscapeContext.Provider>
  );
}
