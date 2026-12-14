import { cn } from '@repo/ui';

interface Props {
  label: string;
  text: string;
  /**
   * Show the whole text, wrapped, with no scroll box of its own (a bank message in a drawer: the
   * drawer is the one scroll). Without it a long block stops at 320px and scrolls inside.
   */
  fit?: boolean;
}

/**
 * A JSON or raw text block (request / response, audit state, bank message). Plain text nodes only:
 * whatever the content holds is never parsed as HTML.
 */
export function JsonBlock({ label, text, fit = false }: Props) {
  return (
    <pre
      aria-label={label}
      tabIndex={fit ? undefined : 0}
      className={cn(
        'm-0 rounded-[10px] border border-border bg-surface p-3 font-mono text-xs leading-5 whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]',
        fit ? 'overflow-visible' : 'max-h-80 overflow-auto',
      )}
    >
      {text}
    </pre>
  );
}
