'use client';

import { Icon } from '@repo/ui';
import { CircleX, type LucideIcon } from 'lucide-react';

/** The one message under a game's fields (Product.dc.html `rsInvalid` / `rsNotFound`). */
export function RecipientFieldAlert({
  id,
  lines,
  icon = CircleX,
}: {
  /** The fields point here with `aria-describedby`. */
  id: string;
  lines: readonly string[];
  icon?: LucideIcon;
}) {
  return (
    <div
      id={id}
      role="alert"
      className="flex items-start gap-1.5 text-[13px] leading-[18px] font-bold text-danger-text"
    >
      <Icon icon={icon} size={15} className="mt-0.5 shrink-0" />
      <span className="flex min-w-0 flex-col gap-0.5">
        {lines.map((line) => (
          <span key={line}>{line}</span>
        ))}
      </span>
    </div>
  );
}
