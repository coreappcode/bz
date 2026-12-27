import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Copy, CreditCard, X } from 'lucide-react';
import { TableSkeleton } from '../../../components/common/Skeleton';
import { adminGetVoucherDetails, adminGetVoucherRedemptions, buildCustomerVoucherLink, type VoucherRedemptionListItem } from '../../../lib/voucher';
import VoucherStats from './VoucherStats';
import VoucherRedemptionsTable from './VoucherRedemptionsTable';

const formatDate = (val: string | null | undefined) => (!val ? '—' : new Date(val).toLocaleString());
const formatMoney = (val: number | null | undefined, currency = 'GBP') => {
  if (val == null) return '—';
  return new Intl.NumberFormat('en-GB', { style: 'currency', currency, minimumFractionDigits: currency === 'JPY' ? 0 : 2, maximumFractionDigits: currency === 'JPY' ? 0 : 2 }).format(val / 100);
};

export default function VoucherDetails() {
  const navigate = useNavigate();
  const { id } = useParams();
  const [voucher, setVoucher] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [linkCopied, setLinkCopied] = useState(false);
  const [redemptions, setRedemptions] = useState<VoucherRedemptionListItem[]>([]);
  const [redemptionsTotal, setRedemptionsTotal] = useState(0);
  const [redemptionsPage, _setRedemptionsPage] = useState(1);
  const [redemptionsLimit] = useState(20);

  const loadDetails = useCallback(async () => {
    if (!id) return;
    setLoading(true); setError(null);
    try {
      const result = await adminGetVoucherDetails(id);
      if (result.error) { setError(result.error); setLoading(false); return; }
      if (!result.data || !result.data.ok) { setError(result.data?.error as string || 'Voucher not found'); setLoading(false); return; }
      setVoucher(result.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load voucher details');
    } finally { setLoading(false); }
  }, [id]);

  const loadRedemptions = useCallback(async () => {
    if (!id) return;
    const result = await adminGetVoucherRedemptions(id, redemptionsPage, redemptionsLimit);
    if (result.error) { setError(result.error); return; }
    if (result.data?.ok) {
      setRedemptions(result.data.data);
      setRedemptionsTotal(result.data.total);
    }
  }, [id, redemptionsPage, redemptionsLimit]);

  useEffect(() => { loadDetails(); }, [loadDetails]);
  useEffect(() => { loadRedemptions(); }, [loadRedemptions]);

  if (loading || !voucher) {
    return (
      <div className="flex min-h-screen bg-gray-100">
        <div className="flex-1 flex flex-col">
          <div className="border-b border-gray-100 bg-white">
            <div className="max-w-7xl mx-auto px-4 py-4 flex items-center gap-3">
              <span className="sr-only">Loading voucher details…</span>
            </div>
          </div>
          <main className="flex-1 overflow-x-hidden pt-20 pb-20 lg:pb-4">
            <div className="max-w-7xl mx-auto px-4 py-6"><TableSkeleton rows={6} columns={6} /></div>
          </main>
        </div>
      </div>
    );
  }

  const { code, name, type, value, maxDiscountAmount, minOrderAmount, startsAt, expiresAt, status, usageLimitTotal, currency, campaign, stackable, visibility, createdAt, stats } = voucher as any;

  const customerLink = buildCustomerVoucherLink(code);

  const handleCopyCode = () => {
    navigator.clipboard.writeText(code);
    setSuccessMsg('Code copied to clipboard');
    setLinkCopied(false);
    setTimeout(() => { setSuccessMsg(null); setLinkCopied(false); }, 2000);
  };

  const handleCopyLink = () => {
    navigator.clipboard.writeText(customerLink);
    setLinkCopied(true);
    setSuccessMsg('Customer link copied to clipboard');
    setTimeout(() => { setLinkCopied(false); setSuccessMsg(null); }, 2000);
  };

  return (
    <div className="flex min-h-screen bg-gray-100">
      <div className="flex-1 flex flex-col">
        <div className="border-b border-gray-100 bg-white">
          <div className="max-w-7xl mx-auto px-4 py-4 flex items-center justify-between">
            <div>
              <button onClick={() => navigate('/admin/vouchers')} className="flex items-center gap-1.5 text-sm font-medium text-gray-600 hover:text-gray-700">
                <ArrowLeft className="w-4 h-4" /> Back to Vouchers
              </button>
              <h1 className="text-xl sm:text-2xl font-bold text-gray-900 mt-2">{code}</h1>
              <p className="text-xs text-gray-500 mt-1">{name}</p>
            </div>
            <div className="text-right">{successMsg && <span className="text-xs font-medium text-green-700">{successMsg}</span>}</div>
          </div>
        </div>
        <main className="flex-1 overflow-x-hidden pt-20 pb-20 lg:pb-4">
          <div className="max-w-7xl mx-auto px-4 py-6">
            {error && (
              <div className="bg-red-50 border border-red-200 rounded-lg px-4 py-2.5 text-red-700 text-sm mb-4 flex items-center justify-between">
                <span>{error}</span>
                <button onClick={() => setError(null)} className="text-red-400 hover:text-red-600"><X className="w-4 h-4" /></button>
              </div>
            )}
            <VoucherStats stats={stats} currency={currency} usageLimitTotal={usageLimitTotal} status={status} />

            <div className="bg-white border border-gray-200 rounded-lg p-6 mb-6">
              <h2 className="text-sm font-semibold text-gray-900 mb-4 flex items-center gap-2">
                <CreditCard className="w-4 h-4" /> Voucher Details
              </h2>
              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-3 text-sm">
                <dt className="text-gray-500 font-medium">Code</dt>
                <dd className="font-mono font-semibold text-gray-900">
                  <div className="flex items-center gap-2">{code}<button onClick={handleCopyCode} className="ml-1 text-gray-400 hover:text-amber-600" title="Copy code"><Copy className="w-3 h-3" /></button></div>
                </dd>
                <dt className="text-gray-500 font-medium">Name</dt><dd className="text-gray-900">{name}</dd>
                <dt className="text-gray-500 font-medium">Type</dt><dd className="text-gray-900 capitalize">{type}</dd>
                <dt className="text-gray-500 font-medium">Value</dt>
                <dd className="text-gray-900">{type === 'PERCENTAGE' ? `${value}%` : type === 'FIXED_AMOUNT' ? formatMoney(value, currency) : 'Free shipping'}{maxDiscountAmount != null ? ` (max ${formatMoney(maxDiscountAmount, currency)})` : ''}</dd>
                <dt className="text-gray-500 font-medium">Min Order</dt><dd className="text-gray-900">{minOrderAmount > 0 ? formatMoney(minOrderAmount, currency) : 'None'}</dd>
                <dt className="text-gray-500 font-medium">Currency</dt><dd className="text-gray-900">{currency}</dd>
                <dt className="text-gray-500 font-medium">Campaign</dt><dd className="text-gray-900">{campaign || '—'}</dd>
                <dt className="text-gray-500 font-medium">Visibility</dt><dd className="text-gray-900 capitalize">{visibility}</dd>
                <dt className="text-gray-500 font-medium">Stackable</dt><dd className="text-gray-900">{stackable ? 'Yes' : 'No'}</dd>
                <dt className="text-gray-500 font-medium">Status</dt><dd className="text-gray-900 capitalize">{status}</dd>
                <dt className="text-gray-500 font-medium">Starts At</dt><dd className="text-gray-900">{formatDate(startsAt)}</dd>
                <dt className="text-gray-500 font-medium">Expires At</dt><dd className="text-gray-900">{formatDate(expiresAt)}</dd>
                <dt className="text-gray-500 font-medium">Created At</dt><dd className="text-gray-900">{formatDate(createdAt)}</dd>
              </dl>
            </div>

            {/* Customer link */}
            <div className="bg-white border border-gray-200 rounded-lg p-6 mb-6">
              <h2 className="text-sm font-semibold text-gray-900 mb-4 flex items-center gap-2">
                <Copy className="w-4 h-4" /> Customer Link
              </h2>
              <p className="text-xs text-gray-500 mb-3">
                Share this link with the customer. Only customers who open this link can redeem the voucher.
              </p>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={customerLink}
                  readOnly
                  className="flex-1 px-3 py-2 rounded border border-gray-300 text-sm font-mono focus:ring-1 focus:ring-amber-500 outline-none"
                />
                <button
                  onClick={handleCopyLink}
                  disabled={linkCopied}
                  className="px-4 py-2.5 bg-amber-600 text-white rounded-lg font-semibold text-sm hover:bg-amber-700 disabled:opacity-60 flex items-center gap-1.5"
                >
                  {linkCopied ? (
                    <>
                      <Copy className="w-4 h-4" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-4 h-4" />
                      <span>Copy link</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            <VoucherRedemptionsTable redemptions={redemptions} total={redemptionsTotal} page={redemptionsPage} limit={redemptionsLimit} />
          </div>
        </main>
      </div>
    </div>
  );
}
