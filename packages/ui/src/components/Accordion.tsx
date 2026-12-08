'use client';

import { ChevronDown } from 'lucide-react';
import { AnimatePresence } from 'motion/react';
import * as m from 'motion/react-m';
import { Accordion as AccordionPrimitive } from 'radix-ui';
import { useState, type ReactNode } from 'react';
import { cn } from '../lib/cn';
import { DURATION, EASE, REDUCED_FADE, useReducedMotion } from '../lib/motion';
import { useMotionReady } from '../lib/motion-ready';
import { FOCUS_RING } from '../lib/styles';
import { Icon } from './Icon';

export interface AccordionItem {
  value: string;
  question: ReactNode;
  answer: ReactNode;
}

export interface AccordionProps {
  items: readonly AccordionItem[];
  /** Open item; omit for uncontrolled. One item is open at a time and it can be closed again. */
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  /** Heading level of each question (default 3); pick the one that follows the page's last heading. */
  headingLevel?: 2 | 3 | 4;
  className?: string;
}

// FAQ list. Height animates with motion (the design token durations); reduced motion only fades.
export function Accordion({
  items,
  value,
  defaultValue = '',
  onValueChange,
  headingLevel = 3,
  className,
}: AccordionProps) {
  const Heading = `h${headingLevel}` as const;
  const [inner, setInner] = useState(defaultValue);
  const open = value ?? inner;
  const reduced = useReducedMotion();
  const ready = useMotionReady();

  return (
    <AccordionPrimitive.Root
      type="single"
      collapsible
      value={open}
      onValueChange={(next) => {
        setInner(next);
        onValueChange?.(next);
      }}
      className={cn('overflow-hidden rounded-lg border border-border bg-card', className)}
    >
      {items.map((item) => {
        const expanded = open === item.value;
        return (
          <AccordionPrimitive.Item
            key={item.value}
            value={item.value}
            className="border-b border-border last:border-b-0"
          >
            <AccordionPrimitive.Header asChild>
              <Heading className="m-0">
                <AccordionPrimitive.Trigger
                  className={cn(
                    'flex min-h-14 w-full items-center justify-between gap-3 px-4 py-3 text-left text-sm leading-5 font-bold',
                    'transition-colors duration-fast ease-standard hover:bg-muted',
                    FOCUS_RING,
                    'focus-visible:ring-inset focus-visible:ring-offset-0',
                  )}
                >
                  <span className="min-w-0">{item.question}</span>
                  <Icon
                    icon={ChevronDown}
                    size={18}
                    className={cn(
                      'shrink-0 text-foreground-muted transition-transform duration-base ease-standard',
                      expanded && 'rotate-180',
                    )}
                  />
                </AccordionPrimitive.Trigger>
              </Heading>
            </AccordionPrimitive.Header>
            <AnimatePresence initial={false}>
              {expanded ? (
                <AccordionPrimitive.Content forceMount asChild>
                  <m.div
                    initial={ready ? (reduced ? { opacity: 0 } : { height: 0, opacity: 0 }) : false}
                    animate={reduced ? { opacity: 1 } : { height: 'auto', opacity: 1 }}
                    exit={reduced ? { opacity: 0 } : { height: 0, opacity: 0 }}
                    transition={
                      reduced ? REDUCED_FADE : { duration: DURATION.base, ease: EASE.standard }
                    }
                    className="overflow-hidden"
                  >
                    <div className="px-4 pb-4 text-sm leading-[21px] font-medium text-foreground-secondary">
                      {item.answer}
                    </div>
                  </m.div>
                </AccordionPrimitive.Content>
              ) : null}
            </AnimatePresence>
          </AccordionPrimitive.Item>
        );
      })}
    </AccordionPrimitive.Root>
  );
}
