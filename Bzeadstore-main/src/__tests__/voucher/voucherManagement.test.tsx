import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../../lib/voucher', () => ({
  adminListVouchers: vi.fn(),
  adminPauseVoucher: vi.fn(),
  adminActivateVoucher: vi.fn(),
  adminDeleteVoucher: vi.fn(),
  VOUCHER_ENABLED: true,
  isVoucherEnabled: () => true,
}));

import {
  adminListVouchers,
  adminDeleteVoucher,
  type Voucher,
} from '../../lib/voucher';
import VoucherManagement from '../../pages/admin/modules/VoucherManagement';

const mockAdminListVouchers = vi.mocked(adminListVouchers);
const mockAdminDeleteVoucher = vi.mocked(adminDeleteVoucher);

const voucher = {
  id: 'v1',
  code: 'SUMMER20',
  name: 'Summer 20%',
  type: 'PERCENTAGE',
  currency: 'INR',
  status: 'ACTIVE',
  campaign: 'SUMMER',
  visibility: 'PUBLIC',
  usageLimitTotal: 100,
} as unknown as Voucher;

const listResult = () => ({
  ok: true,
  data: { ok: true, data: [voucher], total: 1, page: 1, limit: 20 },
  error: undefined,
});

const renderManagement = () =>
  render(
    <MemoryRouter initialEntries={['/admin/vouchers']}>
      <VoucherManagement />
    </MemoryRouter>
  );

describe('VoucherManagement delete flow', () => {
  let originalConfirm: unknown;
  const confirmCalls: unknown[] = [];

  beforeEach(() => {
    vi.restoreAllMocks();
    mockAdminListVouchers.mockReset();
    mockAdminDeleteVoucher.mockReset();
    confirmCalls.length = 0;
    originalConfirm = (window as any).confirm;
    (window as any).confirm = (...args: unknown[]) => {
      confirmCalls.push(args);
      return false;
    };
  });

  afterEach(() => {
    (window as any).confirm = originalConfirm;
    vi.unstubAllGlobals();
  });

  it('opens the in-page modal showing the voucher code and soft-delete text without a native confirm', async () => {
    mockAdminListVouchers.mockResolvedValue(listResult());

    renderManagement();

    await waitFor(() => expect(screen.getByText('SUMMER20')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /^Delete SUMMER20$/ }));

    await waitFor(() => expect(screen.getByText('Delete Voucher')).toBeInTheDocument());
    await waitFor(() =>
      expect(screen.getByText(/removed from the list and can no longer be used/)).toBeInTheDocument()
    );
    expect(screen.queryByText('This cannot be undone')).not.toBeInTheDocument();
    expect(confirmCalls).toHaveLength(0);
  });

  it('deletes through the in-page modal only, showing Deleting… while the request runs', async () => {
    mockAdminListVouchers.mockResolvedValue(listResult());
    let resolveDelete: ((value: unknown) => void) | undefined;
    mockAdminDeleteVoucher.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveDelete = resolve as (value: unknown) => void;
        })
    );

    renderManagement();

    await waitFor(() => expect(screen.getByText('SUMMER20')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /^Delete SUMMER20$/ }));
    await waitFor(() => expect(screen.getByText('Delete Voucher')).toBeInTheDocument());

    const deleteButton = screen.getByRole('button', { name: /^Delete$/ });
    const cancelButton = screen.getByRole('button', { name: /^Cancel$/ });

    fireEvent.click(deleteButton);

    // Request is in flight: modal stays open, shows Deleting…, both buttons disabled.
    expect(mockAdminDeleteVoucher).toHaveBeenCalledWith('v1');
    expect(confirmCalls).toHaveLength(0);
    expect(screen.getByText('Deleting…')).toBeInTheDocument();
    expect(deleteButton).toBeDisabled();
    expect(cancelButton).toBeDisabled();

    resolveDelete?.({ ok: true, data: { ok: true, id: 'v1' }, error: undefined });

    await waitFor(() =>
      expect(screen.queryByText('Delete Voucher')).not.toBeInTheDocument()
    );
    await waitFor(() =>
      expect(screen.getByText(/Voucher "SUMMER20" deleted/)).toBeInTheDocument()
    );
  });

  it('keeps the modal open and shows the error inside it when delete fails', async () => {
    mockAdminListVouchers.mockResolvedValue(listResult());
    mockAdminDeleteVoucher.mockResolvedValue({
      ok: false,
      data: null,
      error: 'Cannot delete voucher',
    });

    renderManagement();
    await waitFor(() => expect(screen.getByText('SUMMER20')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /^Delete SUMMER20$/ }));
    await waitFor(() => expect(screen.getByText('Delete Voucher')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /^Delete$/ }));

    await waitFor(() => expect(mockAdminDeleteVoucher).toHaveBeenCalledWith('v1'));

    await waitFor(() => expect(screen.getByText(/Cannot delete voucher/)).toBeInTheDocument());
    expect(screen.getByText('Delete Voucher')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Delete$/ })).not.toBeDisabled();
    expect(screen.getByRole('button', { name: /^Cancel$/ })).not.toBeDisabled();
    expect(confirmCalls).toHaveLength(0);
  });

  it('closes the modal on Cancel without calling delete', async () => {
    mockAdminListVouchers.mockResolvedValue(listResult());

    renderManagement();
    await waitFor(() => expect(screen.getByText('SUMMER20')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /^Delete SUMMER20$/ }));
    await waitFor(() => expect(screen.getByText('Delete Voucher')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/ }));

    await waitFor(() =>
      expect(screen.queryByText('Delete Voucher')).not.toBeInTheDocument()
    );
    expect(mockAdminDeleteVoucher).not.toHaveBeenCalled();
  });
});
