import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Package, ShoppingBag, Users } from 'lucide-react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { Dialog, DIALOG_BODY } from '../Dialog';
import { Select } from '../Select';
import { Sidebar } from '../Sidebar';

const OPTIONS = [
  { value: 'all', label: 'Hammasi' },
  { value: 'today', label: 'Bugun' },
  { value: '7d', label: '7 kun' },
] as const;

function SelectHarness() {
  const [value, setValue] = useState<string>('all');
  return (
    <>
      <Select prefix="Sana" value={value} onValueChange={setValue} options={OPTIONS} />
      <output>{value}</output>
    </>
  );
}

describe('Select', () => {
  it('is a named combobox that opens a listbox and picks with the keyboard', async () => {
    const user = userEvent.setup();
    render(<SelectHarness />);
    const box = screen.getByRole('combobox', { name: 'Sana' });
    expect(box).toHaveTextContent('Hammasi');
    box.focus();
    await user.keyboard('{Enter}');
    const list = await screen.findByRole('listbox');
    expect(list).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Hammasi' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await user.keyboard('{ArrowDown}{Enter}');
    expect(screen.getByRole('status', { hidden: true })).toHaveTextContent('today');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(box).toHaveTextContent('Bugun');
    expect(box).toHaveFocus();
  });

  it('closes on Escape without changing the value', async () => {
    const user = userEvent.setup();
    render(<SelectHarness />);
    const box = screen.getByRole('combobox', { name: 'Sana' });
    await user.click(box);
    await screen.findByRole('listbox');
    await user.keyboard('{ArrowDown}{Escape}');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(box).toHaveTextContent('Hammasi');
  });
});

describe('Sidebar groups', () => {
  const groups = [
    {
      id: 'main',
      title: 'Asosiy',
      items: [{ id: 'orders', label: 'Buyurtmalar', icon: ShoppingBag, href: '/orders' }],
    },
    {
      id: 'catalog',
      title: 'Katalog',
      items: [{ id: 'products', label: 'Mahsulotlar', icon: Package, href: '/products' }],
    },
  ];

  function Harness() {
    const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set(['catalog']));
    return (
      <Sidebar
        label="Admin menyu"
        header={<span>logo</span>}
        groups={groups}
        currentId="orders"
        collapsedGroups={collapsed}
        onToggleGroup={(id) =>
          setCollapsed((before) => {
            const next = new Set(before);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
          })
        }
        renderLink={({ children, ...props }) => <a {...props}>{children}</a>}
      />
    );
  }

  it('makes group titles disclosure buttons that fold their list (from 1024px)', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const catalog = screen.getByRole('button', { name: 'Katalog' });
    expect(catalog).toHaveAttribute('aria-expanded', 'false');
    const list = document.getElementById(catalog.getAttribute('aria-controls') ?? '');
    // Folded only from lg: the icon rail below 1024px still lists every item.
    expect(list).toHaveClass('lg:hidden');
    await user.click(catalog);
    expect(catalog).toHaveAttribute('aria-expanded', 'true');
    expect(list).not.toHaveClass('lg:hidden');
    expect(screen.getByRole('button', { name: 'Asosiy' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('keeps plain titles when the app does not fold groups', () => {
    render(
      <Sidebar
        label="Admin menyu"
        header={<span>logo</span>}
        groups={groups}
        currentId={null}
        renderLink={({ children, ...props }) => <a {...props}>{children}</a>}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Katalog' })).toBeNull();
    expect(screen.getByText('Katalog')).toBeInTheDocument();
  });
});

describe('Dialog layout', () => {
  it('scrolls only the body; the footer row stays outside the scroll area', () => {
    render(
      <Dialog
        open
        onOpenChange={() => {}}
        title="SKU tahrirlash"
        closeLabel="Yopish"
        icon={<Users />}
        footer={<button>Saqlash</button>}
      >
        <textarea aria-label="Sabab" />
      </Dialog>,
    );
    const body = screen.getByRole('textbox', { name: 'Sabab' }).parentElement;
    expect(body?.className).toBe(DIALOG_BODY);
    const save = screen.getByRole('button', { name: 'Saqlash' });
    expect(body?.contains(save)).toBe(false);
    expect(screen.getByRole('dialog').className).toContain('overflow-hidden');
  });
});
