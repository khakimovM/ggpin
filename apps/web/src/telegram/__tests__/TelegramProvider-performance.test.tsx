import { render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TelegramProvider } from '../TelegramProvider';
import { createFakeWebApp, installWebApp } from './fake-webapp';

// Telegram for Android's User-Agent suffix (core.telegram.org/bots/webapps, "User-Agent").
const android = (performanceClass: string) =>
  `Mozilla/5.0 (Linux; Android 14; K) Chrome/113.0 Mobile Safari/537.36 Telegram-Android/11.3.3 (Google sdk_gphone64_arm64; Android 14; SDK 34; ${performanceClass})`;

const root = document.documentElement;
let uninstall: (() => void) | undefined;

afterEach(() => {
  uninstall?.();
  uninstall = undefined;
  vi.restoreAllMocks();
  window.localStorage.clear();
  delete root.dataset.theme;
  delete root.dataset.reduced;
});

function mount(userAgent: string, inTelegram = true) {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent);
  if (inTelegram) uninstall = installWebApp(createFakeWebApp());
  return render(
    <TelegramProvider>
      <span />
    </TelegramProvider>,
  );
}

describe('TelegramProvider: low-end Android', () => {
  it('LOW performance class: reduced motion is on by default', () => {
    mount(android('LOW'));
    expect(root.dataset.reduced).toBe('true');
  });

  it('AVERAGE and HIGH keep full motion', () => {
    const view = mount(android('AVERAGE'));
    expect(root.dataset.reduced).toBeUndefined();
    view.unmount();
    vi.restoreAllMocks();
    mount(android('HIGH'));
    expect(root.dataset.reduced).toBeUndefined();
  });

  it('the profile switch wins: a stored "off" keeps full motion on a LOW device', () => {
    window.localStorage.setItem('ggpin-reduced-motion', 'false');
    mount(android('LOW'));
    expect(root.dataset.reduced).toBeUndefined();
  });

  it('outside Telegram the User-Agent is not consulted', () => {
    mount(android('LOW'), false);
    expect(root.dataset.reduced).toBeUndefined();
  });
});
