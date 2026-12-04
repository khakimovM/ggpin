// A long session user agent (up to 512 characters from the API): one truncated table line with the
// full value as its title, a short form in the row's accessible name and the revoke dialog.
import type { AdminSessionListResponse } from '@repo/shared';
import { fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdminContext } from '../../../app/admin-context';
import { meFixture } from '../../../lib/api/mock/fixtures';
import { ADMINS, adminSessionsFixture } from '../../../lib/api/mock/fixtures-ops';
import { listAdminSessions } from '../../../lib/api/reads';
import { renderAdmin } from '../../../test/render';
import { AdminSessions, shortAgent } from '../AdminSessions';

vi.mock('../../../lib/api/reads', () => ({ listAdminSessions: vi.fn() }));
const sessions = vi.mocked(listAdminSessions);

const LONG = `Mozilla/5.0 ${'x'.repeat(500)}`.slice(0, 512);
const SHORT = `${Array.from(LONG).slice(0, 60).join('')}…`;

afterEach(() => {
  sessions.mockReset();
});

function renderWith(userAgent: string | null) {
  const owner = ADMINS[0];
  if (owner === undefined) throw new Error('fixture');
  sessions.mockImplementation((adminId: string): Promise<AdminSessionListResponse> => {
    return Promise.resolve(adminSessionsFixture(adminId).map((row) => ({ ...row, userAgent })));
  });
  return renderAdmin(
    <AdminContext.Provider value={meFixture('OWNER', new Date())}>
      <AdminSessions admins={[owner]} />
    </AdminContext.Provider>,
  );
}

describe('shortAgent', () => {
  it('cuts at 60 characters with an ellipsis, keeps short values, dashes null', () => {
    expect(LONG).toHaveLength(512);
    expect(shortAgent(LONG)).toBe(SHORT);
    expect(shortAgent('Chrome · Windows')).toBe('Chrome · Windows');
    expect(shortAgent(null)).toBe('—');
  });
});

describe('admin sessions: long user agent', () => {
  it('the cell keeps the full value in title, the name and the dialog are short', async () => {
    renderWith(LONG);
    const cell = (await screen.findAllByTitle(LONG))[0];
    if (cell === undefined) throw new Error('no cell');
    expect(cell).toHaveClass('truncate');
    expect(cell).toHaveTextContent(LONG);
    const end = screen.getAllByRole('button', { name: new RegExp(`${SHORT}$`) })[0];
    if (end === undefined) throw new Error('no end button');
    expect(end.getAttribute('aria-label')).not.toContain(LONG);
    fireEvent.click(end);
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent(SHORT);
    expect(dialog).not.toHaveTextContent(LONG);
  });

  it('a null user agent is a dash, with no title', async () => {
    renderWith(null);
    // Wait on a cheap text query (the skeleton has no dash), then query roles synchronously: a role
    // query is slow under a loaded full run and did not fit in findAllByRole's default 1 s window.
    expect((await screen.findAllByText('—')).length).toBeGreaterThan(0);
    const end = screen.getAllByRole('button', { name: /·\s*—$/ })[0];
    expect(end).toBeDefined();
    expect(screen.queryByTitle(/./)).toBeNull();
  });
});
