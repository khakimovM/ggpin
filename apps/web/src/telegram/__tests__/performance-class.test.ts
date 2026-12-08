import { describe, expect, it } from 'vitest';
import { isLowEndTelegramAndroid, performanceClassOf } from '../performance-class';

// The format of https://core.telegram.org/bots/webapps#additional-data-in-user-agent, with the
// example given there.
const CHROME =
  'Mozilla/5.0 (Linux; Android 14; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/113.0.5672.136 Mobile Safari/537.36';
const ua = (performanceClass: string) =>
  `${CHROME} Telegram-Android/11.3.3 (Google sdk_gphone64_arm64; Android 14; SDK 34; ${performanceClass})`;

describe('performanceClassOf', () => {
  it('reads LOW, AVERAGE and HIGH from the Telegram-Android suffix', () => {
    expect(performanceClassOf(ua('LOW'))).toBe('LOW');
    expect(performanceClassOf(ua('AVERAGE'))).toBe('AVERAGE');
    expect(performanceClassOf(ua('HIGH'))).toBe('HIGH');
  });

  it('a model name with spaces still parses', () => {
    expect(
      performanceClassOf(
        `${CHROME} Telegram-Android/11.5.0 (Xiaomi Redmi Note 8 Pro; Android 11; SDK 30; LOW)`,
      ),
    ).toBe('LOW');
  });

  it('a model name with its own brackets or semicolons still parses', () => {
    expect(
      performanceClassOf(
        `${CHROME} Telegram-Android/11.5.0 (Xiaomi Redmi Note 8 (2021); Android 11; SDK 30; LOW)`,
      ),
    ).toBe('LOW');
    expect(
      performanceClassOf(
        `${CHROME} Telegram-Android/11.5.0 (Vendor Model; X; Android 12; SDK 31; HIGH)`,
      ),
    ).toBe('HIGH');
  });

  it('the class must end the User-Agent and come with the Telegram-Android marker', () => {
    expect(performanceClassOf(`${ua('LOW')} Extra/1.0`)).toBeNull();
    expect(performanceClassOf('Mozilla/5.0 (Linux; Android 14; SDK 34; LOW)')).toBeNull();
  });

  it('anything else is no class: other clients, unknown values, lower case', () => {
    expect(performanceClassOf(CHROME)).toBeNull();
    expect(
      performanceClassOf(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
      ),
    ).toBeNull();
    expect(performanceClassOf(ua('ULTRA'))).toBeNull();
    expect(performanceClassOf(ua('low'))).toBeNull();
    expect(performanceClassOf('')).toBeNull();
  });

  it('only LOW counts as low-end', () => {
    expect(isLowEndTelegramAndroid(ua('LOW'))).toBe(true);
    expect(isLowEndTelegramAndroid(ua('AVERAGE'))).toBe(false);
    expect(isLowEndTelegramAndroid(CHROME)).toBe(false);
  });
});
