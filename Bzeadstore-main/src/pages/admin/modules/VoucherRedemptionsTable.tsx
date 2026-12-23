import type { VoucherRedemptionListItem } from '../../../lib/voucher';
import { FileText } from 'lucide-react';

const formatDate = (val: string | null | undefined) => {
  if (!val) return '—';
  return new Date(val).toLocaleString();
};

interface VoucherRedemptionsTableProps {
  redemptions: VoucherRedemptionListItem[];
  total?: number;
  page?: number;
  limit?: number;
}

export default function VoucherRedemptionsTable({ redemptions, total = 0, _page = 1, _limit = 20 }: VoucherRedemptionsTableProps) {
  return (
    <div className="bg-white border border-gray-200 rounded-lg">
      <div className="px-6 py-4 border-b border-gray-200 flex items-center justify-between">
        <h2 className="text-sm font-semibold text-gray-900 flex items-center gap-2">
          <FileText className="w-4 h-4" /> Redemptions
        </h2>
        {total > 0 && (
          <span className="text-xs text-gray-500">
            Showing {redemptions.length} of {total}
          </span>
        )}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="bg-gray-50 border-b border-gray-200">
            <tr>
              <th className="px-4 py-3 font-semibold text-gray-600">Order</th>
              <th className="px-4 py-3 font-semibold text-gray-600">Customer</th>
              <th className="px-4 py-3 font-semibold text-gray-600 text-right">Discount</th>
              <th className="px-4 py-3 font-semibold text-gray-600">Status</th>
              <th className="px-4 py-3 font-semibold text-gray-600">Created</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {redemptions.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-6 py-10 text-center text-gray-400">
                  No redemptions found for this voucher.
                </td>
              </tr>
            ) : (
              redemptions.map((r) => (
                <tr key={r.id} className="hover:bg-gray-50">
                  <td className="px-4 py-3 font-mono text-sm">{r.order_id}</td>
                  <td className="px-4 py-3 text-sm">
                    {r.customer_name || r.customer_email || r.user_id}
                  </td>
                  <td className="px-4 py-3 text-sm text-right">
                    -{(r.discount_amount / 100).toFixed(2)} {r.currency}
                  </td>
                  <td className="px-4 py-3 text-sm capitalize">{r.status}</td>
                  <td className="px-4 py-3 text-sm">{formatDate(r.created_at)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
