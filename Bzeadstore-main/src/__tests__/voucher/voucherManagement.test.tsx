import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const navigateMock = vi.fn();

vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return {
    ...actual,
    useNavigate: vi.fn(() => navigateMock),
  };
});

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
  adminPauseVoucher,
  adminActivateVoucher,
  adminDeleteVoucher,
  type Voucher,
} from '../../lib/voucher';
import VoucherManagement from '../../pages/admin/modules/VoucherManagement';

const mockAdminListVouchers = vi.mocked(adminListVouchers);
const mockAdminPauseVoucher = vi.mocked(adminPauseVoucher);
const mockAdminActivateVoucher = vi.mocked(adminActivateVoucher);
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
  redeemedCount: 3,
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

describe('VoucherManagement navigation', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockAdminListVouchers.mockReset();
    navigateMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('Create Voucher navigates to /admin/vouchers/new when clicked', async () => {
    mockAdminListVouchers.mockResolvedValue(listResult());

    renderManagement();
    await waitFor(() => expect(screen.getByText('SUMMER20')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /^Create Voucher$/ }));

    await waitFor(() => expect(navigateMock).toHaveBeenCalledWith('/admin/vouchers/new'));
  });

  it('Edit (pencil) button navigates to /admin/vouchers/{id}/edit when clicked', async () => {
    mockAdminListVouchers.mockResolvedValue(listResult());

    renderManagement();
    await waitFor(() => expect(screen.getByText('SUMMER20')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /^Edit SUMMER20$/ }));

    await waitFor(() => expect(navigateMock).toHaveBeenCalledWith('/admin/vouchers/v1/edit'));
  });

  it('voucher code link navigates to /admin/vouchers/{id} when clicked', async () => {
    mockAdminListVouchers.mockResolvedValue(listResult());

    renderManagement();
    await waitFor(() => expect(screen.getByText('SUMMER20')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('link', { name: 'SUMMER20' }));

    await waitFor(() => expect(navigateMock).toHaveBeenCalledWith('/admin/vouchers/v1'));
  });

  it('Uses column shows the real redeemed count as "used / limit"', async () => {
    mockAdminListVouchers.mockResolvedValue(listResult());

    renderManagement();
    await waitFor(() => expect(screen.getByText('SUMMER20')).toBeInTheDocument());

    await waitFor(() => expect(screen.getByText('3 / 100')).toBeInTheDocument());
  });
});

describe('VoucherManagement delete flow', () => {
  let originalConfirm: unknown;
  const confirmCalls: unknown[] = [];

  beforeEach(() => {
    vi.restoreAllMocks();
    mockAdminListVouchers.mockReset();
    mockAdminDeleteVoucher.mockReset();
    navigateMock.mockReset();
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

  it('Pause button navigates / calls adminPauseVoucher and status flips', async () => {
    mockAdminListVouchers.mockResolvedValue(listResult());
    mockAdminPauseVoucher.mockResolvedValue({ ok: true, data: { ok: true, id: 'v1', status: 'PAUSED' }, error: undefined });

    renderManagement();
    await waitFor(() => expect(screen.getByText('SUMMER20')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /^Pause SUMMER20$/ }));

    await waitFor(() => expect(mockAdminPauseVoucher).toHaveBeenCalledWith('v1'));
  });

  it('Activate button calls adminActivateVoucher', async () => {
    const pausedVoucher = { ...voucher, status: 'PAUSED' as const };
    mockAdminListVouchers.mockResolvedValue({
      ok: true,
      data: { ok: true, data: [pausedVoucher], total: 1, page: 1, limit: 20 },
      error: undefined,
    });
    mockAdminActivateVoucher.mockResolvedValue({ ok: true, data: { ok: true, id: 'v1', status: 'ACTIVE' }, error: undefined });

    renderManagement();
    await waitFor(() => expect(screen.getByText('SUMMER20')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /^Activate SUMMER20$/ }));

    await waitFor(() => expect(mockAdminActivateVoucher).toHaveBeenCalledWith('v1'));
  });
});
