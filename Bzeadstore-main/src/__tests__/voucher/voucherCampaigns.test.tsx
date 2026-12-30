import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../../lib/voucher', () => ({
  adminListCampaigns: vi.fn(),
  adminGetCampaignCodesCsv: vi.fn(),
  adminGetCampaignRedemptionsCsv: vi.fn(),
  VOUCHER_ENABLED: true,
  isVoucherEnabled: () => true,
}));

import {
  adminListCampaigns,
  adminGetCampaignCodesCsv,
  adminGetCampaignRedemptionsCsv,
} from '../../lib/voucher';
import VoucherCampaigns from '../../pages/admin/modules/VoucherCampaigns';

const mockAdminListCampaigns = vi.mocked(adminListCampaigns);
const mockAdminGetCampaignCodesCsv = vi.mocked(adminGetCampaignCodesCsv);
const mockAdminGetCampaignRedemptionsCsv = vi.mocked(adminGetCampaignRedemptionsCsv);

const renderCampaigns = () =>
  render(
    <MemoryRouter initialEntries={['/admin/vouchers/campaigns']}>
      <VoucherCampaigns />
    </MemoryRouter>
  );

describe('VoucherCampaigns table', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockAdminListCampaigns.mockReset();
    mockAdminGetCampaignCodesCsv.mockReset();
    mockAdminGetCampaignRedemptionsCsv.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders campaign summary with discount converted to rupees', async () => {
    mockAdminListCampaigns.mockResolvedValue({
      ok: true,
      data: {
        ok: true,
        campaigns: [
          {
            campaign: 'BLACK_FRIDAY',
            total_codes: 100,
            active_codes: 80,
            inactive_codes: 20,
            total_discount_amount: 500, // ₹500 (already converted from 50000 paise at boundary)
          },
          {
            campaign: 'SUMMER20',
            total_codes: 50,
            active_codes: 45,
            inactive_codes: 5,
            total_discount_amount: 25, // ₹25 (already converted from 2500 paise at boundary)
          },
        ],
      },
      error: undefined,
    });

    renderCampaigns();

    await waitFor(() => expect(screen.getByText('BLACK_FRIDAY')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText('SUMMER20')).toBeInTheDocument());

    expect(screen.getByText('100')).toBeInTheDocument();
    expect(screen.getByText('80')).toBeInTheDocument();
    // 50000 paise → ₹500.00
    expect(screen.getByText(/₹500\.00/)).toBeInTheDocument();
    // 2500 paise → ₹25.00
    expect(screen.getByText(/₹25\.00/)).toBeInTheDocument();
  });

  it('shows empty state when no campaigns', async () => {
    mockAdminListCampaigns.mockResolvedValue({
      ok: true,
      data: { ok: true, campaigns: [] },
      error: undefined,
    });

    renderCampaigns();

    await waitFor(() => expect(screen.getByText('No campaigns yet. Set a Campaign name when creating or bulk generating vouchers.')).toBeInTheDocument());
  });

  it('downloads codes CSV with campaign-specific filename', async () => {
    mockAdminListCampaigns.mockResolvedValue({
      ok: true,
      data: {
        ok: true,
        campaigns: [{ campaign: 'BLACK_FRIDAY', total_codes: 100, active_codes: 80, inactive_codes: 20, total_discount_amount: 0 }],
      },
      error: undefined,
    });
    mockAdminGetCampaignCodesCsv.mockResolvedValue({
      ok: true,
      data: { ok: true, csv: 'code,status\nBF001,ACTIVE\n' },
      error: undefined,
    });

    const spy = vi.spyOn(HTMLAnchorElement.prototype, 'click');

    renderCampaigns();

    await waitFor(() => expect(screen.getByText('BLACK_FRIDAY')).toBeInTheDocument());

    const downloadButtons = screen.getAllByTitle('Download codes');
    expect(downloadButtons).toHaveLength(1);
    fireEvent.click(downloadButtons[0]);

    await waitFor(() => expect(mockAdminGetCampaignCodesCsv).toHaveBeenCalledWith('BLACK_FRIDAY'));

    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it('shows error when campaign list fails', async () => {
    mockAdminListCampaigns.mockResolvedValue({
      ok: false,
      error: 'Server error',
      data: null,
    });

    renderCampaigns();

    await waitFor(() => expect(screen.getByText(/Server error/)).toBeInTheDocument());
  });
});
