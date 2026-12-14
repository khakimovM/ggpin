'use client';

import { Check, ChevronDown } from 'lucide-react';
import { Select as RadixSelect } from 'radix-ui';
import { cn } from '../lib/cn';
import { FOCUS_RING } from '../lib/styles';
import { Icon } from './Icon';

export interface SelectOption<Value extends string = string> {
  value: Value;
  label: string;
}

export interface SelectProps<Value extends string = string> {
  value: Value;
  onValueChange: (value: Value) => void;
  options: readonly SelectOption<Value>[];
  /**
   * `filter`: the 34px "Key: Value ⌄" toolbar pill, `prefix` is its visible key and the
   * accessible name. `field`: a 44px form field named by an outer <label htmlFor={id}>.
   */
  variant?: 'filter' | 'field';
  /** The visible key of a filter ("Sana"), shown before the value. */
  prefix?: string;
  /** Accessible name when no <label htmlFor> names the trigger (a filter uses `prefix`). */
  ariaLabel?: string;
  id?: string;
  disabled?: boolean;
  className?: string;
}

const TRIGGER = {
  filter:
    'h-[34px] gap-1 rounded-[9px] border-[1.5px] border-border bg-card pr-2 pl-3 text-xs leading-none font-bold',
  field:
    'h-11 w-full gap-2 rounded-control border-[1.5px] border-input-border bg-input px-3 text-[13px] leading-none font-semibold',
} as const;

/**
 * The admin's dropdown (replaces the native <select>, whose open list the browser draws in its own
 * look): a combobox button and a listbox on the elevated surface, in both themes. Radix gives the
 * WAI-ARIA select pattern: arrows, Home/End, typeahead, Enter/Space, Escape, focus return.
 */
export function Select<Value extends string = string>({
  value,
  onValueChange,
  options,
  variant = 'filter',
  prefix,
  ariaLabel,
  id,
  disabled,
  className,
}: SelectProps<Value>) {
  // The key alone names the combobox; the chosen value is read as its value, after the name.
  const name = ariaLabel ?? prefix;
  return (
    <RadixSelect.Root
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        const option = options.find((one) => one.value === next);
        if (option !== undefined) onValueChange(option.value);
      }}
    >
      <RadixSelect.Trigger
        id={id}
        aria-label={name}
        className={cn(
          'inline-flex min-w-0 cursor-pointer items-center text-left text-foreground',
          'transition-colors duration-fast ease-standard hover:border-ring/60 disabled:cursor-not-allowed disabled:opacity-60',
          'data-[state=open]:border-ring',
          TRIGGER[variant],
          FOCUS_RING,
          className,
        )}
      >
        {prefix !== undefined ? (
          <span aria-hidden="true" className="whitespace-nowrap text-foreground-muted">
            {prefix}:
          </span>
        ) : null}
        <span className="min-w-0 flex-1 truncate whitespace-nowrap">
          <RadixSelect.Value />
        </span>
        <RadixSelect.Icon className="flex flex-none text-foreground-muted">
          <Icon icon={ChevronDown} size={14} />
        </RadixSelect.Icon>
      </RadixSelect.Trigger>
      <RadixSelect.Portal>
        <RadixSelect.Content
          position="popper"
          sideOffset={6}
          align="start"
          collisionPadding={8}
          className={cn(
            'z-[60] max-h-(--radix-select-content-available-height) min-w-(--radix-select-trigger-width) overflow-hidden',
            'rounded-control border border-border bg-elevated p-1 text-foreground shadow-lg',
          )}
        >
          <RadixSelect.Viewport className="flex flex-col gap-px">
            {options.map((option) => (
              <RadixSelect.Item
                key={option.value}
                value={option.value}
                className={cn(
                  'relative flex h-8 cursor-pointer items-center rounded-badge pr-8 pl-2.5 text-xs leading-none font-bold whitespace-nowrap outline-none select-none',
                  'text-foreground-secondary data-[highlighted]:bg-muted data-[highlighted]:text-foreground',
                  'data-[state=checked]:font-extrabold data-[state=checked]:text-primary-soft-foreground',
                )}
              >
                <RadixSelect.ItemText>{option.label}</RadixSelect.ItemText>
                <RadixSelect.ItemIndicator className="absolute right-2.5 inline-flex">
                  <Icon icon={Check} size={14} />
                </RadixSelect.ItemIndicator>
              </RadixSelect.Item>
            ))}
          </RadixSelect.Viewport>
        </RadixSelect.Content>
      </RadixSelect.Portal>
    </RadixSelect.Root>
  );
}
