import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../../lib/voucher', () => ({
  adminBulkGenerateVouchers: vi.fn(),
  VOUCHER_ENABLED: true,
  isVoucherEnabled: () => true,
}));

import { adminBulkGenerateVouchers } from '../../lib/voucher';
import BulkGenerateDialog from '../../pages/admin/modules/BulkGenerateDialog';

const mockAdminBulkGenerateVouchers = vi.mocked(adminBulkGenerateVouchers);

const renderDialog = (open = true) =>
  render(
    <BulkGenerateDialog open={open} onClose={vi.fn()} />
  );

describe('BulkGenerateDialog currency conversion', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockAdminBulkGenerateVouchers.mockReset();
    mockAdminBulkGenerateVouchers.mockResolvedValue({
      ok: true,
      data: { ok: true, created: 3, duplicates: 0, requested: 3 },
      error: undefined,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('converts fixed-amount rupees to paise in the bulk generate call', async () => {
    renderDialog();

    fireEvent.change(screen.getByPlaceholderText('e.g. BLACK_FRIDAY'), {
      target: { value: 'Offer' },
    });

    // Switch type to FIXED_AMOUNT (Type is the second combobox; Currency is first)
    const typeSelect = screen.getAllByRole('combobox')[1];
    fireEvent.change(typeSelect, { target: { value: 'FIXED_AMOUNT' } });

    // Value input is the second number spinbutton (Count is first)
    const valueInput = screen.getAllByRole('spinbutton')[1];
    fireEvent.change(valueInput, { target: { value: '500' } });

    fireEvent.click(screen.getByRole('button', { name: /Generate Codes/ }));

    await waitFor(() => expect(mockAdminBulkGenerateVouchers).toHaveBeenCalled());

    const [template, count] = mockAdminBulkGenerateVouchers.mock.calls[0];
    expect(count).toBe(5);
    // Fixed amount 500 rupees converted to 50000 paise.
    expect(template.value).toBe(50000);
    expect(template.currency).toBe('INR');
  });

  it('does not convert percentage value', async () => {
    renderDialog();

    fireEvent.change(screen.getByPlaceholderText('e.g. BLACK_FRIDAY'), {
      target: { value: 'Offer' },
    });

    // Default type is PERCENTAGE; value input placeholder is '1-100'
    const valueInput = screen.getByPlaceholderText('1-100');
    fireEvent.change(valueInput, { target: { value: '50' } });

    fireEvent.click(screen.getByRole('button', { name: /Generate Codes/ }));

    await waitFor(() => expect(mockAdminBulkGenerateVouchers).toHaveBeenCalled());

    const [template] = mockAdminBulkGenerateVouchers.mock.calls[0];
    expect(template.value).toBe(50);
    expect(template.type).toBe('PERCENTAGE');
  });

  it('clamps count between 1 and 5000', async () => {
    renderDialog();

    const countInput = screen.getAllByRole('spinbutton')[0];
    fireEvent.change(countInput, { target: { value: '99999' } });

    // The input handler clamps to 5000
    expect((countInput as HTMLInputElement).value).toBe('5000');
  });
});
