import type { AdminUserRow } from '@repo/shared';
import { FOCUS_RING, Icon, Spinner, cn, useDialogEscapeClaim } from '@repo/ui';
import { useQuery } from '@tanstack/react-query';
import { RotateCcw, UserRound, X } from 'lucide-react';
import { useId, useState, type KeyboardEvent } from 'react';
import { useTranslations } from 'use-intl';
import { listUsers } from '../../lib/api/people';
import { maskTelegramId } from '../../lib/format';
import { qk } from '../../lib/query-keys';
import { useDebounced } from '../../lib/use-debounced';

/** The chosen user as the dialog keeps it: the internal id is what the API gets. */
export interface PickedUser {
  id: string;
  /** Name line shown in the field (first name or @username). */
  name: string;
  /** "@username · 12****89", or the masked Telegram ID alone. */
  detail: string;
}

const RESULT_LIMIT = 8;

export function pickedOf(user: AdminUserRow, noName: string): PickedUser {
  const masked = maskTelegramId(user.telegramId);
  const handle = user.username === null ? null : `@${user.username}`;
  return {
    id: user.id,
    name: user.firstName ?? handle ?? noName,
    detail: handle !== null && user.firstName !== null ? `${handle} · ${masked}` : masked,
  };
}

interface Props {
  label: string;
  value: PickedUser | null;
  onChange: (user: PickedUser | null) => void;
}

const BOX =
  'h-11 w-full min-w-0 rounded-control border-[1.5px] border-input-border bg-input px-3 text-[13px] leading-none font-semibold text-foreground focus:border-ring focus:ring-[3px] focus:ring-primary-soft focus:outline-none';

/**
 * Finds the user a payment is credited to (WAI-ARIA combobox + listbox): the admin types a
 * Telegram ID, @username or internal id, the existing `GET /admin/users?q=` answers, and the
 * chosen row's internal id goes to the API. The name and the masked Telegram ID stay in view, so
 * the admin sees whom the money goes to before the code step.
 */
export function UserPickerField({ label, value, onChange }: Props) {
  const t = useTranslations();
  const baseId = useId();
  const listId = `${baseId}-list`;
  const hintId = `${baseId}-hint`;
  const [text, setText] = useState('');
  const [active, setActive] = useState(0);
  const [open, setOpen] = useState(false);
  const q = useDebounced(text.trim(), 300);
  const search = useQuery({
    queryKey: qk.users.list({ q, limit: RESULT_LIMIT, picker: 1 }),
    queryFn: ({ signal }) => listUsers({ q, page: 1, limit: RESULT_LIMIT }, signal),
    enabled: value === null && q.length > 0,
    staleTime: 30_000,
  });
  const rows = q.length > 0 && q === text.trim() ? (search.data?.items ?? []) : [];
  const pending = text.trim().length > 0 && (q !== text.trim() || search.isFetching);
  const expanded = open && rows.length > 0;
  // While the list is open (only while the input has focus: blur closes it), Escape closes the
  // list only and the dialog around stays (PR #71).
  useDialogEscapeClaim(value === null && expanded);
  const choose = (user: AdminUserRow) => {
    onChange(pickedOf(user, t('admin.payments.review.userPicker.noName')));
    setText('');
    setOpen(false);
  };

  if (value !== null) {
    return (
      <div className="flex flex-col gap-1.5">
        <span id={`${baseId}-label`} className="text-xs leading-4 font-extrabold">
          {label}
        </span>
        <div
          role="group"
          aria-labelledby={`${baseId}-label`}
          className="flex items-center gap-2.5 rounded-control border-[1.5px] border-ring bg-primary-soft/40 px-3 py-2"
        >
          <span className="grid size-8 flex-none place-items-center rounded-[9px] bg-primary-soft text-primary-soft-foreground">
            <Icon icon={UserRound} size={15} />
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="sr-only">{t('admin.payments.review.userPicker.selected')}: </span>
            <span className="truncate text-[13px] leading-4 font-extrabold">{value.name}</span>
            <span className="truncate text-[11px] leading-[14px] font-bold text-foreground-muted tabular-nums">
              {value.detail}
            </span>
          </span>
          <button
            type="button"
            onClick={() => onChange(null)}
            className={cn(
              'inline-flex h-8 flex-none items-center gap-1 rounded-[9px] bg-card px-2.5 text-[11px] font-extrabold',
              'transition-colors duration-fast ease-standard hover:bg-muted',
              FOCUS_RING,
            )}
          >
            <Icon icon={X} size={13} />
            {t('admin.payments.review.userPicker.change')}
          </button>
        </div>
      </div>
    );
  }

  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setOpen(true);
      if (rows.length === 0) return;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive((before) => (before + step + rows.length) % rows.length);
    } else if (event.key === 'Enter') {
      // Enter picks the highlighted row; it never submits the money form from this field.
      event.preventDefault();
      const row = expanded ? rows[Math.min(active, rows.length - 1)] : undefined;
      if (row !== undefined) choose(row);
    } else if (event.key === 'Escape' && expanded) {
      // Closes the list only; the dialog skips this Escape through useDialogEscapeClaim above.
      event.preventDefault();
      setOpen(false);
    }
  };

  const status = (() => {
    if (text.trim().length === 0) return t('admin.payments.review.userPicker.hint');
    if (pending) return t('admin.payments.review.userPicker.searching');
    if (search.isError) return t('admin.payments.review.userPicker.failed');
    if (rows.length === 0) return t('admin.payments.review.userPicker.empty');
    return null;
  })();

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={`${baseId}-input`} className="text-xs leading-4 font-extrabold">
        {label}
      </label>
      <div className="relative">
        <input
          id={`${baseId}-input`}
          role="combobox"
          aria-expanded={expanded}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-describedby={hintId}
          aria-activedescendant={
            expanded ? `${listId}-${Math.min(active, rows.length - 1)}` : undefined
          }
          value={text}
          placeholder={t('admin.payments.review.userPicker.placeholder')}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => {
            setText(event.target.value);
            setActive(0);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          // Leaving the field (Tab to a button, a click in the dialog) closes the list, which
          // also drops the Escape claim, so Escape closes the dialog again from anywhere.
          // Options keep focus on mouse down, so a click on a row never blurs first.
          onBlur={() => setOpen(false)}
          onKeyDown={onKey}
          className={cn(BOX, pending && 'pr-9')}
        />
        {pending ? (
          <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-foreground-muted">
            <Spinner size={14} />
          </span>
        ) : null}
      </div>
      <ul
        id={listId}
        role="listbox"
        aria-label={t('admin.payments.review.userPicker.results')}
        hidden={!expanded}
        className="m-0 flex list-none flex-col gap-px rounded-control border border-border bg-elevated p-1 shadow-md"
      >
        {rows.map((user, index) => {
          const picked = pickedOf(user, t('admin.payments.review.userPicker.noName'));
          const current = index === Math.min(active, rows.length - 1);
          return (
            <li
              key={user.id}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={current}
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setActive(index)}
              onClick={() => choose(user)}
              className={cn(
                'flex cursor-pointer flex-col gap-0.5 rounded-badge px-2.5 py-1.5',
                current ? 'bg-muted' : 'bg-transparent',
              )}
            >
              <span className="truncate text-[13px] leading-4 font-extrabold">{picked.name}</span>
              <span className="truncate text-[11px] leading-[14px] font-bold text-foreground-muted tabular-nums">
                {picked.detail}
              </span>
            </li>
          );
        })}
      </ul>
      <span
        id={hintId}
        role="status"
        className={cn(
          'flex items-center gap-1.5 text-[11px] leading-[15px] font-semibold',
          search.isError && !pending ? 'text-danger-text' : 'text-foreground-muted',
        )}
      >
        {status}
        {search.isError && !pending ? (
          <button
            type="button"
            onClick={() => void search.refetch()}
            className={cn(
              'inline-flex items-center gap-1 rounded-xs font-extrabold underline',
              FOCUS_RING,
            )}
          >
            <Icon icon={RotateCcw} size={12} />
            {t('admin.states.retry')}
          </button>
        ) : null}
      </span>
    </div>
  );
}
