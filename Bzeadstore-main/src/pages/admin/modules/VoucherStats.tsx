const STATUS_COLORS: Record<string, string> = {
  RESERVED: 'bg-amber-100 text-amber-700',
  REDEEMED: 'bg-green-100 text-green-700',
  RELEASED: 'bg-gray-100 text-gray-700',
};

const formatMoney = (val: number | null | undefined, currency = 'GBP') => {
  if (val == null) return '—';
  return new Intl.NumberFormat('en-GB', {
    style: 'currency',
    currency,
    minimumFractionDigits: currency === 'JPY' ? 0 : 2,
    maximumFractionDigits: currency === 'JPY' ? 0 : 2,
  }).format(val / 100);
};

interface VoucherStatsProps {
  stats: { totalRedemptions?: number; totalDiscountAmount?: number } | null | undefined;
  currency: string;
  usageLimitTotal: number | null | undefined;
  status: string;
}

export default function VoucherStats({ stats, currency, usageLimitTotal, status }: VoucherStatsProps) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
      <div className="bg-white border border-gray-200 rounded-lg p-4">
        <p className="text-xs font-semibold text-gray-500 uppercase">Total Redemptions</p>
        <p className="text-2xl font-bold text-gray-900">{stats?.totalRedemptions ?? 0}</p>
      </div>
      <div className="bg-white border border-gray-200 rounded-lg p-4">
        <p className="text-xs font-semibold text-gray-500 uppercase">Total Discount</p>
        <p className="text-2xl font-bold text-gray-900">{formatMoney(stats?.totalDiscountAmount ?? 0, currency)}</p>
      </div>
      <div className="bg-white border border-gray-200 rounded-lg p-4">
        <p className="text-xs font-semibold text-gray-500 uppercase">Remaining Uses</p>
        <p className="text-2xl font-bold text-gray-900">
          {usageLimitTotal != null ? Math.max(0, usageLimitTotal - (stats?.totalRedemptions ?? 0)) : '∞'}
        </p>
      </div>
      <div className="bg-white border border-gray-200 rounded-lg p-4">
        <p className="text-xs font-semibold text-gray-500 uppercase">Status</p>
        <span className={`px-2 py-0.5 rounded text-xs font-medium ${STATUS_COLORS[status]}`}>
          {status}
        </span>
      </div>
    </div>
  );
}
