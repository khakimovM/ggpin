// Telegram for Android appends the device's performance class to the Mini App's User-Agent
// (Bot API 8.0, https://core.telegram.org/bots/webapps#additional-data-in-user-agent):
//   Telegram-Android/{app_version} ({manufacturer} {model}; Android {android_version};
//   SDK {sdk_version}; {performance_class})
// where {performance_class} is LOW, AVERAGE or HIGH. Other clients do not add it.

export type TelegramPerformanceClass = 'LOW' | 'AVERAGE' | 'HIGH';

// The class is the last field of the User-Agent, matched at its very end, so a model name with its
// own brackets or semicolons cannot be taken for it; the Telegram-Android marker is checked apart.
const TELEGRAM_ANDROID = 'Telegram-Android/';
const PERFORMANCE_CLASS = /;\s*(LOW|AVERAGE|HIGH)\)\s*$/;

/** The performance class Telegram for Android reports in this User-Agent, or null. */
export function performanceClassOf(userAgent: string): TelegramPerformanceClass | null {
  if (!userAgent.includes(TELEGRAM_ANDROID)) return null;
  const value = PERFORMANCE_CLASS.exec(userAgent)?.[1];
  return value === 'LOW' || value === 'AVERAGE' || value === 'HIGH' ? value : null;
}

/** Design guidelines: "minimizing animations and visual effects on low-performance devices". */
export function isLowEndTelegramAndroid(userAgent: string): boolean {
  return performanceClassOf(userAgent) === 'LOW';
}
