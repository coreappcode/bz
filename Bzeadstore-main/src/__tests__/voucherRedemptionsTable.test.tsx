import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import VoucherRedemptionsTable from '../pages/admin/modules/VoucherRedemptionsTable';

const baseRedemptions = [
  {
    id: 'r1',
    order_id: 'o1',
    order_number: 'O1',
    user_id: 'u1',
    customer_name: 'John Doe',
    customer_email: 'john@example.com',
    discount_amount: 500,
    currency: 'INR',
    status: 'REDEEMED' as const,
    created_at: '2026-01-15T10:00:00Z',
    released_at: null,
  },
  {
    id: 'r2',
    order_id: 'o2',
    order_number: 'O2',
    user_id: 'u2',
    customer_name: null,
    customer_email: 'jane@example.com',
    discount_amount: 1000,
    currency: 'INR',
    status: 'RELEASED' as const,
    created_at: '2026-01-14T09:00:00Z',
    released_at: '2026-01-16T09:00:00Z',
  },
];

describe('VoucherRedemptionsTable', () => {
  it('renders redemption rows with customer name, discount, status, and date', () => {
    render(<VoucherRedemptionsTable redemptions={baseRedemptions} total={2} page={1} limit={20} />);

    expect(screen.getByText('o1')).toBeInTheDocument();
    expect(screen.getByText('John Doe')).toBeInTheDocument();
    expect(screen.getByText(/5\.00/)).toBeInTheDocument();
    expect(screen.getByText('REDEEMED')).toBeInTheDocument();

    expect(screen.getByText('o2')).toBeInTheDocument();
    expect(screen.getByText('jane@example.com')).toBeInTheDocument();
    expect(screen.getByText(/10\.00/)).toBeInTheDocument();
    expect(screen.getByText('RELEASED')).toBeInTheDocument();
  });

  it('shows empty state when no redemptions', () => {
    render(<VoucherRedemptionsTable redemptions={[]} total={0} page={1} limit={20} />);

    expect(screen.getByText('No redemptions found for this voucher.')).toBeInTheDocument();
  });

  it('shows total count in header', () => {
    render(<VoucherRedemptionsTable redemptions={baseRedemptions} total={42} page={1} limit={20} />);

    expect(screen.getByText('Showing 2 of 42')).toBeInTheDocument();
  });
});
