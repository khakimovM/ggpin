/** Basis points as a percent with up to two decimals, no float: 1500 → "15", 1525 → "15.25". */
export function bpsPercent(bps: number): string {
  const whole = Math.trunc(bps / 100);
  const cents = bps % 100;
  if (cents === 0) return String(whole);
  return `${String(whole)}.${String(cents).padStart(2, '0').replace(/0$/, '')}`;
}
