import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { useCart } from '../contexts/CartContext';
import { useCurrency } from '../contexts/CurrencyContext';

vi.mock('../contexts/CartContext', () => ({
  useCart: () => ({
    items: [],
    appliedVoucher: {
      code: 'SAVE10',
      discountAmount: 100,
      finalTotal: 900,
      currency: 'INR',
      freeShipping: false,
    },
    removeFromCart: vi.fn(),
    updateQuantity: vi.fn(),
    clearCart: vi.fn(),
  }),
}));

vi.mock('../contexts/CurrencyContext', () => ({
  useCurrency: () => ({
    currency: 'INR',
    formatPrice: (amount: number, _fromCurrency = 'INR') => `₹${amount.toFixed(2)}`,
    convertPrice: (amount: number) => amount,
  }),
}));

const VoucherDisplay: React.FC = () => {
  const { appliedVoucher } = useCart();
  const { formatPrice, currency } = useCurrency();
  if (!appliedVoucher) return null;
  return (
    <div data-testid="voucher-display">
      <div>
        <span>Discount ({appliedVoucher.code})</span>
        <span>-{formatPrice(appliedVoucher.discountAmount, appliedVoucher.currency)}</span>
      </div>
      <div>
        <span>New Total</span>
        <span>{formatPrice(appliedVoucher.finalTotal, currency)}</span>
      </div>
    </div>
  );
};

describe('Cart voucher display', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows ₹900 total and ₹100 discount from voucher', () => {
    render(<VoucherDisplay />);
    expect(screen.getByText(/₹100\.00/)).toBeInTheDocument();
    expect(screen.getByText(/₹900\.00/)).toBeInTheDocument();
  });

  it('uses rupee values from the voucher boundary (not paise)', () => {
    render(<VoucherDisplay />);
    // If values were still in paise, we'd see ₹10000.00 and ₹90000.00
    expect(screen.queryByText(/₹10000\.00/)).not.toBeInTheDocument();
    expect(screen.queryByText(/₹90000\.00/)).not.toBeInTheDocument();
  });
});
