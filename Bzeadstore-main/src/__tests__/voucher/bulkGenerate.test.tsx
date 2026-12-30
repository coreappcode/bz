import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../../lib/voucher', () => ({
  adminBulkGenerateVouchers: vi.fn(),
  VOUCHER_ENABLED: true,
  isVoucherEnabled: () => true,
}));

import { adminBulkGenerateVouchers } from '../../lib/voucher';
import { localToIso } from '../../pages/admin/modules/VoucherForm';
import BulkGenerateDialog from '../../pages/admin/modules/BulkGenerateDialog';

const mockAdminBulkGenerateVouchers = vi.mocked(adminBulkGenerateVouchers);

const renderDialog = () =>
  render(<BulkGenerateDialog open onClose={vi.fn()} />);

const mockSuccess = () =>
  mockAdminBulkGenerateVouchers.mockResolvedValue({
    ok: true,
    data: { ok: true, created: 3, duplicates: 0, requested: 3 },
    error: undefined,
  });

const changeInput = (container: HTMLElement, selector: string, value: string, index = 0) => {
  const input = container.querySelectorAll(selector)[index] as HTMLInputElement;
  fireEvent.change(input, { target: { value } });
};

const selectOption = (container: HTMLElement, index: number, value: string) => {
  const select = container.querySelectorAll('select')[index] as HTMLSelectElement;
  fireEvent.change(select, { target: { value } });
};

const clickGenerate = () =>
  fireEvent.click(screen.getByRole('button', { name: /Generate Codes/ }));

describe('BulkGenerateDialog validation', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockAdminBulkGenerateVouchers.mockReset();
    mockSuccess();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('blocks an empty name and sends nothing', async () => {
    renderDialog();
    clickGenerate();

    await waitFor(() =>
      expect(screen.getByText('Name is required')).toBeInTheDocument()
    );
    expect(mockAdminBulkGenerateVouchers).not.toHaveBeenCalled();
  });

  it('blocks a zero value', async () => {
    const { container } = renderDialog();
    changeInput(container, 'input[placeholder="e.g. BLACK_FRIDAY"]', 'Holiday Offer');
    selectOption(container, 1, 'FIXED_AMOUNT'); // Type
    changeInput(container, 'input[placeholder="0"]', '0'); // Value
    clickGenerate();

    await waitFor(() =>
      expect(screen.getByText('Value must be greater than 0')).toBeInTheDocument()
    );
    expect(mockAdminBulkGenerateVouchers).not.toHaveBeenCalled();
  });

  it('blocks a percentage value above 100', async () => {
    const { container } = renderDialog();
    changeInput(container, 'input[placeholder="e.g. BLACK_FRIDAY"]', 'Holiday Offer');
    changeInput(container, 'input[placeholder="1-100"]', '150'); // Value
    clickGenerate();

    await waitFor(() =>
      expect(
        screen.getByText('Value must be between 1 and 100 for a percentage voucher')
      ).toBeInTheDocument()
    );
    expect(mockAdminBulkGenerateVouchers).not.toHaveBeenCalled();
  });

  it('blocks an empty value', async () => {
    const { container } = renderDialog();
    changeInput(container, 'input[placeholder="e.g. BLACK_FRIDAY"]', 'Holiday Offer');
    changeInput(container, 'input[placeholder="1-100"]', '');
    clickGenerate();

    await waitFor(() =>
      expect(screen.getByText('Value is required')).toBeInTheDocument()
    );
    expect(mockAdminBulkGenerateVouchers).not.toHaveBeenCalled();
  });

  it('blocks invalid prefix characters', async () => {
    const { container } = renderDialog();
    changeInput(container, 'input[placeholder="e.g. BLACK_FRIDAY"]', 'Holiday Offer');
    changeInput(container, 'input[placeholder="1-100"]', '20');
    changeInput(container, 'input[placeholder="e.g. BLK"]', 'AB!C');
    clickGenerate();

    await waitFor(() =>
      expect(
        screen.getByText('Prefix can only contain uppercase letters (A-Z), numbers (0-9) and hyphens (-)')
      ).toBeInTheDocument()
    );
    expect(mockAdminBulkGenerateVouchers).not.toHaveBeenCalled();
  });

  it('blocks a prefix longer than 20 characters', async () => {
    const { container } = renderDialog();
    changeInput(container, 'input[placeholder="e.g. BLACK_FRIDAY"]', 'Holiday Offer');
    changeInput(container, 'input[placeholder="1-100"]', '20');
    changeInput(container, 'input[placeholder="e.g. BLK"]', 'A'.repeat(21));
    clickGenerate();

    await waitFor(() =>
      expect(screen.getByText('Prefix must be at most 20 characters')).toBeInTheDocument()
    );
    expect(mockAdminBulkGenerateVouchers).not.toHaveBeenCalled();
  });

  it('blocks an expiry before the start', async () => {
    const { container } = renderDialog();
    changeInput(container, 'input[placeholder="e.g. BLACK_FRIDAY"]', 'Holiday Offer');
    changeInput(container, 'input[placeholder="1-100"]', '20');
    changeInput(container, 'input[type="datetime-local"]', '2027-01-31T05:00', 0); // Starts At
    changeInput(container, 'input[type="datetime-local"]', '2026-12-31T05:00', 1); // Expires At
    clickGenerate();

    await waitFor(() =>
      expect(screen.getByText('Expiry must be after the start date')).toBeInTheDocument()
    );
    expect(mockAdminBulkGenerateVouchers).not.toHaveBeenCalled();
  });
});

describe('BulkGenerateDialog date conversion', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockAdminBulkGenerateVouchers.mockReset();
    mockSuccess();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('converts datetime-local values to ISO instants before sending', async () => {
    const { container } = renderDialog();
    changeInput(container, 'input[placeholder="e.g. BLACK_FRIDAY"]', 'Holiday Offer');
    changeInput(container, 'input[placeholder="1-100"]', '20');
    changeInput(container, 'input[type="datetime-local"]', '2026-12-31T05:00', 0); // Starts At
    changeInput(container, 'input[type="datetime-local"]', '2027-01-31T05:00', 1); // Expires At
    clickGenerate();

    await waitFor(() => expect(mockAdminBulkGenerateVouchers).toHaveBeenCalledTimes(1));

    const payload = mockAdminBulkGenerateVouchers.mock.calls[0][0];
    expect(payload.starts_at).toBe(localToIso('2026-12-31T05:00'));
    expect(payload.expires_at).toBe(localToIso('2027-01-31T05:00'));
    expect(new Date(payload.starts_at as string).getTime()).toBeLessThan(
      new Date(payload.expires_at as string).getTime()
    );
  });

  it('sends undefined dates when none are provided', async () => {
    const { container } = renderDialog();
    changeInput(container, 'input[placeholder="e.g. BLACK_FRIDAY"]', 'Holiday Offer');
    changeInput(container, 'input[placeholder="1-100"]', '20');
    clickGenerate();

    await waitFor(() => expect(mockAdminBulkGenerateVouchers).toHaveBeenCalledTimes(1));

    const payload = mockAdminBulkGenerateVouchers.mock.calls[0][0];
    expect(payload.starts_at).toBeUndefined();
    expect(payload.expires_at).toBeUndefined();
  });

  it('submits a valid form and shows the result', async () => {
    const { container } = renderDialog();
    changeInput(container, 'input[placeholder="e.g. BLACK_FRIDAY"]', 'Holiday Offer');
    changeInput(container, 'input[placeholder="1-100"]', '20');
    clickGenerate();

    await waitFor(() => expect(mockAdminBulkGenerateVouchers).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByText(/Bulk generate:/, { exact: false })).toBeInTheDocument()
    );
  });
});
