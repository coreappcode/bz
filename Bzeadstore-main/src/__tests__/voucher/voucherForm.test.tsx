import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

vi.mock('../../lib/voucher', () => ({
  adminCreateVoucher: vi.fn(),
  adminUpdateVoucher: vi.fn(),
  adminGetVoucherDetails: vi.fn(),
  VOUCHER_ENABLED: true,
  isVoucherEnabled: () => true,
}));

const navigateMock = vi.fn();

vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return {
    ...actual,
    useNavigate: vi.fn(() => navigateMock),
  };
});

import { adminCreateVoucher, adminUpdateVoucher, adminGetVoucherDetails } from '../../lib/voucher';
import VoucherForm, { isoToLocalDateTime, localToIso } from '../../pages/admin/modules/VoucherForm';

const mockAdminCreateVoucher = vi.mocked(adminCreateVoucher);
const mockAdminUpdateVoucher = vi.mocked(adminUpdateVoucher);
const mockAdminGetVoucherDetails = vi.mocked(adminGetVoucherDetails);

const baseDetails = {
  ok: true,
  code: 'TEST50',
  name: 'Test Voucher',
  description: '',
  type: 'FIXED_AMOUNT',
  value: 50000,
  maxDiscountAmount: null,
  minOrderAmount: 50000,
  startsAt: undefined,
  expiresAt: undefined,
  status: 'ACTIVE',
  usageLimitTotal: undefined,
  usageLimitPerUser: undefined,
  eligibility: {
    applicableProductIds: [],
    applicableCategoryIds: [],
    excludedProductIds: [],
    excludedCategoryIds: [],
    firstOrderOnly: false,
    allowedUserIds: [],
  },
  stackable: false,
  currency: 'INR',
  campaign: undefined,
  createdBy: 'admin',
};

const renderCreate = () =>
  render(
    <MemoryRouter initialEntries={['/admin/vouchers']}>
      <Routes>
        <Route path="/admin/vouchers" element={<VoucherForm />} />
      </Routes>
    </MemoryRouter>
  );

const renderEdit = () =>
  render(
    <MemoryRouter initialEntries={['/admin/vouchers/v1']}>
      <Routes>
        <Route path="/admin/vouchers/:id" element={<VoucherForm />} />
      </Routes>
    </MemoryRouter>
  );

describe('VoucherForm currency conversion', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockAdminCreateVoucher.mockReset();
    mockAdminUpdateVoucher.mockReset();
    mockAdminGetVoucherDetails.mockReset();
    navigateMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('submits 500 min order as 50000 paise on create', async () => {
    mockAdminCreateVoucher.mockResolvedValue({
      ok: true,
      data: { ok: true, id: 'v1', code: 'TEST50' },
      error: undefined,
    });

    renderCreate();

    // PERCENTAGE is the default type; set a valid percentage so validation passes.
    const valueInput = screen.getByPlaceholderText('1-100');
    fireEvent.change(valueInput, { target: { value: '50' } });

    // Name and code are required for a public create.
    const nameInput = screen.getByPlaceholderText('e.g. Summer Sale 20%');
    fireEvent.change(nameInput, { target: { value: 'Test Voucher' } });
    const codeInput = screen.getByPlaceholderText('e.g. SUMMER20');
    fireEvent.change(codeInput, { target: { value: 'TEST50' } });

    // Min order is a currency amount: 500 rupees -> 50000 paise.
    const minOrderInput = screen.getByPlaceholderText('0');
    fireEvent.change(minOrderInput, { target: { value: '500' } });

    fireEvent.click(screen.getByRole('button', { name: /Create Voucher/ }));

    await waitFor(() => expect(mockAdminCreateVoucher).toHaveBeenCalled());

    const payload = mockAdminCreateVoucher.mock.calls[0][0];
    expect(payload.type).toBe('PERCENTAGE');
    // Percentage value is not converted.
    expect(payload.value).toBe(50);
    // Min order converted to smallest currency unit.
    expect(payload.minOrderAmount).toBe(50000);
  });

  it('loads a voucher with 50000 paise showing 500 rupees', async () => {
    mockAdminGetVoucherDetails.mockResolvedValue({ ok: true, data: baseDetails, error: undefined });

    renderEdit();

    await waitFor(() =>
      expect(String((screen.getByPlaceholderText('0') as HTMLInputElement).value)).toBe('500')
    );
    await waitFor(() =>
      expect(String((screen.getByPlaceholderText('e.g. 500') as HTMLInputElement).value)).toBe('500')
    );
  });

  it('Value field keeps what the user typed ("20" shows "20", not "020")', async () => {
    mockAdminCreateVoucher.mockResolvedValue({
      ok: true,
      data: { ok: true, id: 'v1', code: 'TEST20' },
      error: undefined,
    });

    renderCreate();

    const valueInput = screen.getByPlaceholderText('1-100');
    fireEvent.change(valueInput, { target: { value: '20' } });

    expect(String((valueInput as HTMLInputElement).value)).toBe('20');
  });

  it('shows validation error when Value is empty on save', async () => {
    mockAdminCreateVoucher.mockResolvedValue({
      ok: true,
      data: { ok: true, id: 'v1', code: 'EMPTY' },
      error: undefined,
    });

    renderCreate();

    fireEvent.click(screen.getByRole('button', { name: /Create Voucher/ }));

    await waitFor(() => expect(screen.getByText(/Value must be between 1 and 100 for a percentage voucher/)).toBeInTheDocument());
    expect(mockAdminCreateVoucher).not.toHaveBeenCalled();
  });

  it('shows validation error when Value is out of range (150)', async () => {
    mockAdminCreateVoucher.mockResolvedValue({
      ok: true,
      data: { ok: true, id: 'v1', code: 'RANGE' },
      error: undefined,
    });

    renderCreate();

    const valueInput = screen.getByPlaceholderText('1-100');
    fireEvent.change(valueInput, { target: { value: '150' } });

    fireEvent.click(screen.getByRole('button', { name: /Create Voucher/ }));

    await waitFor(() => expect(screen.getByText(/Value must be between 1 and 100 for a percentage voucher/)).toBeInTheDocument());
    expect(mockAdminCreateVoucher).not.toHaveBeenCalled();
  });

  it('does not navigate to /admin/vouchers/undefined when create returns ok:false', async () => {
    mockAdminCreateVoucher.mockResolvedValue({
      ok: false,
      data: null,
      error: 'code is required',
    });

    renderCreate();

    const nameInput = screen.getByPlaceholderText('e.g. Summer Sale 20%');
    fireEvent.change(nameInput, { target: { value: 'Test Voucher' } });
    const codeInput = screen.getByPlaceholderText('e.g. SUMMER20');
    fireEvent.change(codeInput, { target: { value: 'TEST20' } });
    // Set a valid percentage value so client-side validation passes and the
    // request reaches the server, which then returns ok:false.
    const valueInput = screen.getByPlaceholderText('1-100');
    fireEvent.change(valueInput, { target: { value: '50' } });

    fireEvent.click(screen.getByRole('button', { name: /Create Voucher/ }));

    await waitFor(() => expect(screen.getByText(/code is required/i)).toBeInTheDocument());
    expect(navigateMock).not.toHaveBeenCalled();
    expect(mockAdminCreateVoucher).toHaveBeenCalled();
  });
});

describe('VoucherForm datetime conversion', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockAdminCreateVoucher.mockReset();
    mockAdminUpdateVoucher.mockReset();
    mockAdminGetVoucherDetails.mockReset();
    navigateMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('isoToLocalDateTime converts ISO with timezone to local datetime-local', () => {
    const iso = '2026-12-31T05:00:00+00:00';
    const local = isoToLocalDateTime(iso);
    expect(local).toBeDefined();
    // Round trip preserves the instant in any timezone.
    const converted = localToIso(local!);
    expect(converted).toBeDefined();
    expect(new Date(converted!).getTime()).toBe(new Date(iso).getTime());
  });

  it('isoToLocalDateTime returns undefined for empty or invalid input', () => {
    expect(isoToLocalDateTime(undefined)).toBeUndefined();
    expect(isoToLocalDateTime('')).toBeUndefined();
    expect(isoToLocalDateTime('not-a-date')).toBeUndefined();
  });

  it('localToIso converts local datetime-local to the same instant', () => {
    const input = '2026-12-31T05:00';
    const iso = localToIso(input);
    expect(iso).toBeDefined();
    expect(new Date(iso!).getTime()).toBe(new Date(input).getTime());
  });

  it('localToIso returns undefined for empty input', () => {
    expect(localToIso(undefined)).toBeUndefined();
    expect(localToIso('')).toBeUndefined();
  });

  it('round trip preserves the instant', () => {
    const iso = '2026-12-31T05:00:00+00:00';
    const local = isoToLocalDateTime(iso);
    expect(local).toBeDefined();
    const back = localToIso(local);
    expect(new Date(back!).getTime()).toBe(new Date(iso).getTime());
  });

  it('edit-and-save without touching dates keeps the expiry', async () => {
    mockAdminGetVoucherDetails.mockResolvedValue({
      ok: true,
      data: {
        ...baseDetails,
        type: 'PERCENTAGE',
        value: 20,
        startsAt: '2026-12-31T05:00:00+00:00',
        expiresAt: '2027-01-31T05:00:00+00:00',
      },
      error: undefined,
    });
    mockAdminUpdateVoucher.mockResolvedValue({ ok: true, data: { ok: true, id: 'v1' }, error: undefined });

    renderEdit();

    await waitFor(() => expect(screen.getByText('Edit Voucher')).toBeInTheDocument());

    // Change only the name.
    const nameInput = screen.getByPlaceholderText('e.g. Summer Sale 20%');
    fireEvent.change(nameInput, { target: { value: 'Renamed Voucher' } });

    fireEvent.click(screen.getByRole('button', { name: /Update Voucher/ }));

    await waitFor(() => expect(mockAdminUpdateVoucher).toHaveBeenCalled());

    const payload = mockAdminUpdateVoucher.mock.calls[0][1];
    expect(payload.startsAt).toBe('2026-12-31T05:00:00.000Z');
    expect(payload.expiresAt).toBe('2027-01-31T05:00:00.000Z');
    expect(payload.name).toBe('Renamed Voucher');
  });
});

