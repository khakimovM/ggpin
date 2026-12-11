import type { AdminMediaUploadResponse } from '@repo/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminContext } from '../../../app/admin-context';
import { env } from '../../../env';
import { ApiError } from '../../../lib/api/errors';
import { meFixture } from '../../../lib/api/mock/fixtures';
import { productDetailFixture } from '../../../lib/api/mock/fixtures-catalog';
import { renderAdmin } from '../../../test/render';
import { ProductEditForm } from '../ProductEditForm';
import { adminMediaSrc, fileIssue } from '../product-image-file';

const writes = vi.hoisted(() => ({ updateProduct: vi.fn(), uploadMedia: vi.fn() }));
vi.mock('../../../lib/api/writes-catalog', async (original) => ({
  ...(await original<typeof import('../../../lib/api/writes-catalog')>()),
  updateProduct: writes.updateProduct,
  uploadMedia: writes.uploadMedia,
}));

const SHA = 'ab'.repeat(32);
const MEDIA_URL = `/media/${SHA}.png`;

function fixture() {
  const found = productDetailFixture('mkprod000001');
  if (found === undefined) throw new Error('fixture');
  return found;
}

function renderForm(imageUrl?: string) {
  const product = imageUrl === undefined ? fixture() : { ...fixture(), imageUrl };
  const view = renderAdmin(
    <AdminContext.Provider value={meFixture('OWNER', new Date())}>
      <ProductEditForm product={product} />
    </AdminContext.Provider>,
  );
  const input = view.container.querySelector<HTMLInputElement>('input[type="file"]');
  if (input === null) throw new Error('file input');
  return { product, input };
}

const pngFile = (size = 64) =>
  new File([new Uint8Array(size).fill(1)], 'stars.png', { type: 'image/png' });

function uploaded(): AdminMediaUploadResponse {
  return {
    media: {
      sha256: SHA,
      mime: 'image/png',
      width: 256,
      height: 256,
      sizeBytes: 64,
      url: MEDIA_URL,
    },
    auditId: 'cmaudit00000000000000001',
    applied: true,
  };
}

async function chooseAndOpenUpload(input: HTMLInputElement) {
  fireEvent.change(input, { target: { files: [pngFile()] } });
  const upload = await screen.findByRole('button', { name: 'Yuklash' });
  expect(screen.getByRole('img', { name: 'Tanlangan rasm' })).toHaveAttribute(
    'src',
    expect.stringMatching(/^data:image\/png;base64,/),
  );
  fireEvent.click(upload);
  return screen.getByRole('dialog', { name: 'Rasmni yuklash' });
}

beforeEach(() => {
  writes.updateProduct.mockReset();
  writes.uploadMedia.mockReset();
  window.sessionStorage.clear();
});

describe('product picture upload (D-105)', () => {
  it('uploads a chosen PNG, puts its /media/ path in the draft, and Save sends it', async () => {
    writes.uploadMedia.mockResolvedValue(uploaded());
    writes.updateProduct.mockResolvedValue({
      auditId: 'cmaudit2',
      applied: true,
      product: fixture(),
    });
    const { input } = renderForm();
    expect(screen.getByText(/Sayt fayli/)).toBeInTheDocument();
    const dialog = await chooseAndOpenUpload(input);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Yuklash' }));
    await waitFor(() => expect(writes.uploadMedia).toHaveBeenCalledTimes(1));
    expect(writes.uploadMedia).toHaveBeenCalledWith(
      { fileBase64: btoa(String.fromCharCode(...new Uint8Array(64).fill(1))) },
      expect.any(String),
    );
    await screen.findByText(/hali saqlanmagan/);
    expect(screen.getByText(MEDIA_URL)).toBeInTheDocument();

    fireEvent.click(await screen.findByRole('button', { name: 'Saqlash' }));
    const save = screen.getByRole('dialog', { name: 'Mahsulotni saqlash' });
    fireEvent.change(within(save).getByRole('textbox'), {
      target: { value: 'Yangi rasm yuklandi: katalog' },
    });
    fireEvent.click(within(save).getByRole('button', { name: 'Saqlash' }));
    await waitFor(() => expect(writes.updateProduct).toHaveBeenCalledTimes(1));
    expect(writes.updateProduct.mock.calls[0]?.[1]).toEqual({
      imageUrl: MEDIA_URL,
      reason: 'Yangi rasm yuklandi: katalog',
    });
  });

  it('refuses an SVG and a too-large file before any request', () => {
    const { input } = renderForm();
    const svg = new File(['<svg/>'], 'x.svg', { type: 'image/svg+xml' });
    fireEvent.change(input, { target: { files: [svg] } });
    expect(screen.getByRole('alert')).toHaveTextContent(/Faqat PNG, JPEG yoki WEBP/);
    fireEvent.change(input, { target: { files: [pngFile(1_048_577)] } });
    expect(screen.getByRole('alert')).toHaveTextContent(/KB dan katta/);
    expect(screen.queryByRole('button', { name: 'Yuklash' })).toBeNull();
    expect(writes.uploadMedia).not.toHaveBeenCalled();
    expect(fileIssue({ type: 'image/webp', size: 1_048_576 })).toBeNull();
    expect(fileIssue({ type: '', size: 10 })).toBe('wrongType');
  });

  it('shows the server MEDIA_TYPE refusal in the dialog and keeps the draft', async () => {
    writes.uploadMedia.mockRejectedValue(
      new ApiError({
        status: 400,
        code: 'VALIDATION_ERROR',
        details: { fields: [{ path: 'fileBase64', code: 'MEDIA_TYPE' }] },
        fromServer: true,
      }),
    );
    const { input } = renderForm();
    const dialog = await chooseAndOpenUpload(input);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Yuklash' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Fayl PNG, JPEG yoki WEBP rasm emas',
    );
    expect(screen.queryByText(/hali saqlanmagan/)).toBeNull();
    expect(screen.getByText('stars.png · 1 KB')).toBeInTheDocument();
  });

  it('previews a stored /media/ picture from the API base; an /assets/ path as text', () => {
    renderForm(MEDIA_URL);
    expect(screen.getByRole('img', { name: 'Mahsulotning hozirgi rasmi' })).toHaveAttribute(
      'src',
      `${env.VITE_API_URL.replace(/\/+$/, '')}${MEDIA_URL}`,
    );
    expect(adminMediaSrc(MEDIA_URL, 'https://admin.example/api/v1/')).toBe(
      `https://admin.example/api/v1${MEDIA_URL}`,
    );
    expect(adminMediaSrc('/assets/products/steam.svg')).toBeNull();
  });
});
