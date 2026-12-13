import type { AdminBroadcast, AdminRole } from '@repo/shared';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminContext } from '../../../app/admin-context';
import { ApiError } from '../../../lib/api/errors';
import { meFixture } from '../../../lib/api/mock/fixtures';
import { BROADCAST_FIXTURES } from '../../../lib/api/mock/fixtures-broadcasts';
import { renderAdmin } from '../../../test/render';
import { actionErrorKey } from '../../common/action-error-text';
import { BroadcastActions } from '../BroadcastActions';
import { BroadcastReport } from '../BroadcastReport';

const api = vi.hoisted(() => ({ broadcastStep: vi.fn(), getBroadcastAudience: vi.fn() }));
vi.mock('../../../lib/api/broadcasts', async (original) => ({
  ...(await original<typeof import('../../../lib/api/broadcasts')>()),
  ...api,
}));

const TESTED_AT = '2026-12-12T07:00:00.000Z';

function draft(patch: Partial<AdminBroadcast> = {}): AdminBroadcast {
  const found = BROADCAST_FIXTURES.find((one) => one.status === 'DRAFT');
  if (found === undefined) throw new Error('fixture');
  return { ...found, recipientCount: 18205, ...patch };
}

function renderActions(broadcast: AdminBroadcast, role: AdminRole = 'OWNER', dirty = false) {
  return renderAdmin(
    <MemoryRouter>
      <AdminContext.Provider value={meFixture(role, new Date())}>
        <BroadcastActions broadcast={broadcast} dirty={dirty} />
      </AdminContext.Provider>
    </MemoryRouter>,
  );
}

const refusal = (code: string) =>
  new ApiError({
    status: 400,
    code: 'VALIDATION_ERROR',
    details: { fields: [{ path: 'broadcast', code }] },
    fromServer: true,
  });

beforeEach(() => {
  window.sessionStorage.clear();
  api.broadcastStep.mockReset();
  api.getBroadcastAudience.mockReset();
  api.getBroadcastAudience.mockImplementation((audience: unknown) =>
    Promise.resolve({ audience, recipientCount: 12940 }),
  );
});

describe('broadcast actions', () => {
  it('keeps «Yuborish» disabled until a test of the saved text', () => {
    renderActions(draft());
    expect(screen.getByRole('button', { name: 'Yuborish' })).toBeDisabled();
    expect(screen.getByText('Yuborishdan oldin o‘zingizga test qiling')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'O‘zimga test' })).toBeEnabled();
  });

  it('disables the test and the send while the form has unsaved edits', () => {
    renderActions(draft({ testSentAt: TESTED_AT }), 'OWNER', true);
    expect(screen.getByRole('button', { name: 'Yuborish' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'O‘zimga test' })).toBeDisabled();
    expect(screen.getByText('Avval o‘zgarishlarni saqlang')).toBeInTheDocument();
  });

  it('sends the test and says to check Telegram', async () => {
    api.broadcastStep.mockResolvedValue({
      broadcast: draft({ testSentAt: TESTED_AT }),
      auditId: 'cmaudit00000000000000001',
      applied: true,
    });
    // The detail's refetch after the write, played by a parent that holds the broadcast.
    let refetched: (broadcast: AdminBroadcast) => void = () => undefined;
    function Live() {
      const [live, setLive] = useState(draft());
      refetched = setLive;
      return <BroadcastActions broadcast={live} dirty={false} />;
    }
    renderAdmin(
      <MemoryRouter>
        <AdminContext.Provider value={meFixture('OWNER', new Date())}>
          <Live />
        </AdminContext.Provider>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'O‘zimga test' }));
    const dialog = screen.getByRole('dialog', { name: 'O‘zimga test' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Testni yuborish' }));
    await waitFor(() => expect(api.broadcastStep).toHaveBeenCalledTimes(1));
    expect(api.broadcastStep.mock.calls[0]?.slice(0, 2)).toEqual([draft().id, 'test']);
    act(() => refetched(draft({ testSentAt: TESTED_AT })));
    // The toast's detail line and the panel's own status line.
    await waitFor(() =>
      expect(
        screen.getAllByText('Test yuborildi, Telegramʼingizni tekshiring').length,
      ).toBeGreaterThanOrEqual(2),
    );
    expect(screen.getByRole('button', { name: 'Yuborish' })).toBeEnabled();
  });

  it('confirms the send with the fresh recipient count and the audience', async () => {
    api.broadcastStep.mockRejectedValue(refusal('BROADCAST_QUIET_HOURS'));
    renderActions(draft({ testSentAt: TESTED_AT, audience: { kind: 'locale', locale: 'uz' } }));
    fireEvent.click(screen.getByRole('button', { name: 'Yuborish' }));
    const dialog = screen.getByRole('dialog', { name: 'Rassilkani yuborish' });
    expect(
      await within(dialog).findByText(
        /Xabar 12 940 kishiga yuboriladi. Auditoriya: Til: o‘zbekcha/,
      ),
    ).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Yuborish' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      /22:00–09:00 \(Toshkent vaqti\) oralig‘ida rassilka yuborilmaydi/,
    );
    expect(api.broadcastStep.mock.calls[0]?.slice(0, 2)).toEqual([draft().id, 'send']);
  });

  it('refuses to confirm a send to an empty audience', async () => {
    api.getBroadcastAudience.mockResolvedValue({ audience: { kind: 'all' }, recipientCount: 0 });
    renderActions(draft({ testSentAt: TESTED_AT }));
    fireEvent.click(screen.getByRole('button', { name: 'Yuborish' }));
    const dialog = screen.getByRole('dialog', { name: 'Rassilkani yuborish' });
    await within(dialog).findByText(/hech kim yo‘q: yuborib bo‘lmaydi/);
    expect(within(dialog).getByRole('button', { name: 'Yuborish' })).toBeDisabled();
  });

  it('cancels a SENDING broadcast after its own confirmation', async () => {
    api.broadcastStep.mockResolvedValue({
      broadcast: draft({ status: 'CANCELLED' }),
      auditId: 'cmaudit00000000000000002',
      applied: true,
    });
    renderActions(draft({ status: 'SENDING', testSentAt: TESTED_AT, startedAt: TESTED_AT }));
    expect(screen.queryByRole('button', { name: 'Yuborish' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Rassilkani bekor qilish' }));
    const dialog = screen.getByRole('dialog', { name: 'Rassilkani bekor qilish' });
    expect(dialog).toHaveTextContent(/Yuborish to‘xtatiladi/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Bekor qilish' }));
    await waitFor(() => expect(api.broadcastStep).toHaveBeenCalledTimes(1));
    expect(api.broadcastStep.mock.calls[0]?.[1]).toBe('cancel');
  });

  it.each(['OPERATOR', 'SUPPORT'] as const)('%s sees no write buttons', (role) => {
    renderActions(draft({ testSentAt: TESTED_AT }), role);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('has a text for every broadcast refusal code', () => {
    const codes = [
      'BROADCAST_NOT_DRAFT',
      'BROADCAST_FINISHED',
      'BROADCAST_TEST_REQUIRED',
      'BROADCAST_QUIET_HOURS',
      'BROADCAST_DAILY_LIMIT',
      'BROADCAST_ALREADY_SENDING',
      'BROADCAST_EMPTY_AUDIENCE',
      'CAPTION_TOO_LONG',
      'MEDIA_NOT_FOUND',
    ];
    for (const code of codes) {
      expect(actionErrorKey(refusal(code)), code).toMatch(
        /^admin\.fieldErrors\.(broadcast|caption|media)/,
      );
    }
  });
});

describe('broadcast report', () => {
  it('shows the progress and the quiet-hours pause of a SENDING broadcast', () => {
    renderAdmin(
      <BroadcastReport
        broadcast={draft({
          status: 'SENDING',
          testSentAt: TESTED_AT,
          startedAt: TESTED_AT,
          recipientCount: 1000,
          sentCount: 240,
          failCount: 2,
          blockedCount: 8,
          pausedUntil: '2026-12-13T04:00:00.000Z',
        })}
      />,
    );
    expect(screen.getByText('Tinch soatlar: 09:00 da davom etadi')).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '25');
    expect(screen.getByText('Yuborilmoqda… 250 / 1 000')).toBeInTheDocument();
    expect(screen.getByText('Holat har 3 soniyada yangilanadi')).toBeInTheDocument();
  });
});
