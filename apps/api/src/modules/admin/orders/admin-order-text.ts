import { TRUNCATED, scrubSecretsInText } from '@repo/shared';

/**
 * Free text of an order as the panel shows it (SA #4): an attempt's `error` and `externalRef`,
 * an event's `note` and `actor` were written by adapters, the worker and admins, so a secret an
 * adapter echoed in an error message must not reach the page. Secrets are scrubbed, then the text
 * is cut to `max` characters, the `[Truncated]` mark included (the response schema's `.max`).
 */
export function shownText(value: string, max: number): string {
  const scrubbed = scrubSecretsInText(value, max - TRUNCATED.length);
  if (scrubbed.length <= max) return scrubbed;
  // A replacement mark may make the scrubbed text longer than its source: cut what is already
  // scrubbed, never the raw text.
  return `${scrubbed.slice(0, max - TRUNCATED.length)}${TRUNCATED}`;
}

export function shownTextOrNull(value: string | null, max: number): string | null {
  return value === null ? null : shownText(value, max);
}
