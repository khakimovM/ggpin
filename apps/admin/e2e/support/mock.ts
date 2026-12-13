import type { Locator, Page } from '@playwright/test';

// Mirrors src/lib/api/mock/mock-state.ts: the dev mock reads its state from sessionStorage, so a
// test chooses the starting point (signed in, role, failing login) before the page loads.
export const MOCK_STATE_KEY = 'ggpin-admin-mock';

export interface MockSeed {
  signedIn?: boolean;
  role?: 'OWNER' | 'OPERATOR' | 'SUPPORT';
  startFails?: boolean;
  deny?: boolean;
  pendingPolls?: number;
  /** How the read endpoints answer: the four view states of every screen. */
  scenario?: 'data' | 'empty' | 'error' | 'loading';
  /** How the next mock write answers (one-shot, mock-state.ts `writeScenario`). */
  writeScenario?: WriteScenario;
  /** How the next key void answers (one-shot, mock-state.ts `voidScenario`). */
  voidScenario?: VoidScenario;
  /** The broadcast quiet hours switched on (mock-state.ts `broadcastQuiet`). */
  broadcastQuiet?: boolean;
}

export type WriteScenario =
  | 'ok'
  | 'applyThen500'
  | 'fail500'
  | 'conflict'
  | 'applyThenCodeExpired'
  | 'deadline503'
  | 'applyThenHang';

export type VoidScenario = 'ok' | 'deadline503' | 'notFound';

/** Sets how the NEXT write answers, on a page that is already open (one-shot). */
export async function setWriteScenario(page: Page, writeScenario: WriteScenario): Promise<void> {
  await page.evaluate(
    ([key, value]) => {
      const current = JSON.parse(window.sessionStorage.getItem(key) ?? '{}') as object;
      window.sessionStorage.setItem(key, JSON.stringify({ ...current, writeScenario: value }));
    },
    [MOCK_STATE_KEY, writeScenario] as const,
  );
}

/** Sets how the NEXT key void answers, on a page that is already open (one-shot). */
export async function setVoidScenario(page: Page, voidScenario: VoidScenario): Promise<void> {
  await page.evaluate(
    ([key, value]) => {
      const current = JSON.parse(window.sessionStorage.getItem(key) ?? '{}') as object;
      window.sessionStorage.setItem(key, JSON.stringify({ ...current, voidScenario: value }));
    },
    [MOCK_STATE_KEY, voidScenario] as const,
  );
}

/** The code the mock sends to "Telegram": any six digits but 000000 (the wrong one). */
export const MOCK_CODE = '123456';

/** The step-up of a dialog like a real admin: ask for the code, then type the six digits. */
export async function typeStepUpCode(page: Page, dialog: Locator): Promise<void> {
  await dialog.getByRole('button', { name: /Kodni olish|Yangi kod olish/ }).click();
  await dialog.getByRole('textbox', { name: 'Kod, 1-raqam' }).click();
  await page.keyboard.type(MOCK_CODE);
}

/** Seeds the mock once per page (a reload keeps what the app wrote since, like a cookie). */
export async function seedMock(page: Page, seed: MockSeed): Promise<void> {
  await page.addInitScript(
    ([key, value]) => {
      if (window.sessionStorage.getItem(`${key}:seeded`) !== null) return;
      window.sessionStorage.setItem(key, value);
      window.sessionStorage.setItem(`${key}:seeded`, '1');
    },
    [MOCK_STATE_KEY, JSON.stringify(seed)] as const,
  );
}

export type ThemeName = 'light' | 'dark';

/** Chooses the theme the way the app stores it, before the page loads. */
export async function chooseTheme(page: Page, theme: ThemeName): Promise<void> {
  await page.addInitScript((value) => window.localStorage.setItem('ggpin-theme', value), theme);
}

/** Where screenshots for the owner go (copied to the session scratchpad after the run). */
export function shotPath(name: string): string {
  return `test-results/shots/${name}.png`;
}
