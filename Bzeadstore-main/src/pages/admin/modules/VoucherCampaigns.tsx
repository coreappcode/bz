import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Download, FileText } from 'lucide-react';
import { TableSkeleton } from '../../../components/common/Skeleton';
import {
  adminListCampaigns,
  adminGetCampaignCodesCsv,
  adminGetCampaignRedemptionsCsv,
} from '../../../lib/voucher';

const formatMoney = (val: number | null | undefined) => {
  if (val == null) return '—';
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(val);
};

interface CampaignRow {
  campaign: string;
  total_codes: number;
  active_codes: number;
  inactive_codes: number;
  total_discount_amount: number;
}

export const buildCampaignCsv = (
  csv: string | undefined,
  type: 'codes' | 'redemptions'
): string => {
  const header =
    type === 'codes'
      ? 'code,status,usage_limit_total,usage_limit_per_user,expires_at,redemptions'
      : 'code,order_id,user_id,discount_amount_minor_units,currency,status,redeemed_at,released_at';
  const body = (csv ?? '').trimEnd();
  return body === '' ? `${header}\n` : `${header}\n${body}\n`;
};

export default function VoucherCampaigns() {
  const navigate = useNavigate();
  const [campaigns, setCampaigns] = useState<CampaignRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState<Set<string>>(new Set());

  const loadCampaigns = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await adminListCampaigns();
      if (result.error) {
        setError(result.error);
        setLoading(false);
        return;
      }
      setCampaigns((result.data?.campaigns ?? []) as CampaignRow[]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load campaigns');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadCampaigns();
  }, [loadCampaigns]);

  const downloadCsv = async (campaign: string, type: 'codes' | 'redemptions') => {
    setDownloading(prev => new Set([...prev, `${campaign}:${type}`]));
    try {
      const result = type === 'codes'
        ? await adminGetCampaignCodesCsv(campaign)
        : await adminGetCampaignRedemptionsCsv(campaign);
      if (result.error || !result.data?.ok) {
        setError(result.error || 'Failed to download CSV');
        return;
      }
      const csv = result.data.csv ?? '';
      const fullCsv = buildCampaignCsv(csv, type);
      const blob = new Blob([fullCsv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${campaign}-${type}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Download failed');
    } finally {
      setDownloading(prev => {
        const next = new Set(prev);
        next.delete(`${campaign}:${type}`);
        return next;
      });
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-screen bg-gray-100">
        <div className="flex-1 flex flex-col">
          <div className="border-b border-gray-100 bg-white">
            <div className="max-w-7xl mx-auto px-4 py-4 flex items-center gap-3">
              <span className="sr-only">Loading campaigns…</span>
            </div>
          </div>
          <main className="flex-1 overflow-x-hidden pt-20 pb-20 lg:pb-4">
            <div className="max-w-7xl mx-auto px-4 py-6"><TableSkeleton rows={6} columns={6} /></div>
          </main>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen bg-gray-100">
      <div className="flex-1 flex flex-col">
        <div className="border-b border-gray-100 bg-white">
          <div className="max-w-7xl mx-auto px-4 py-4 flex items-center justify-between">
            <div>
              <button
                onClick={() => navigate('/admin/vouchers')}
                className="flex items-center gap-1.5 text-sm font-medium text-gray-600 hover:text-gray-700"
              >
                <ArrowLeft className="w-4 h-4" /> Back to Vouchers
              </button>
              <h1 className="text-xl sm:text-2xl font-bold text-gray-900 mt-2">Campaigns</h1>
              <p className="text-xs sm:text-sm text-gray-500 mt-1">
                Voucher campaign summary. Download per-campaign code and redemption lists as CSV.
              </p>
            </div>
            <div className="text-right">{error && (
              <button onClick={() => setError(null)} className="text-xs font-medium text-amber-600 hover:text-amber-700">
                Dismiss
              </button>
            )}</div>
          </div>
        </div>
        <main className="flex-1 overflow-x-hidden pt-20 pb-20 lg:pb-4">
          <div className="max-w-7xl mx-auto px-4 py-6">
            {error && (
              <div className="bg-red-50 border border-red-200 rounded-lg px-4 py-2.5 text-red-700 text-sm mb-4 flex items-center justify-between">
                <span>{error}</span>
                <button onClick={() => setError(null)} className="text-red-400 hover:text-red-600"><FileText className="w-4 h-4" /></button>
              </div>
            )}
            <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
              <table className="w-full text-left text-sm">
                <thead className="bg-gray-50 border-b border-gray-200">
                  <tr>
                    <th className="px-4 py-3 font-semibold text-gray-600">Campaign</th>
                    <th className="px-4 py-3 font-semibold text-gray-600 text-right">Codes</th>
                    <th className="px-4 py-3 font-semibold text-gray-600 text-right">Redeemed</th>
                    <th className="px-4 py-3 font-semibold text-gray-600 text-right">Discount Given</th>
                    <th className="px-4 py-3 font-semibold text-gray-600 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                    {campaigns.length === 0 && (
                      <tr>
                        <td colSpan={5} className="px-4 py-10 text-center text-gray-400">
                          No campaigns yet. Set a Campaign name when creating or bulk generating vouchers.
                        </td>
                      </tr>
                    )}
                  {campaigns.map(c => (
                    <tr key={c.campaign} className="hover:bg-gray-50">
                      <td className="px-4 py-3 font-mono text-sm">{c.campaign ?? 'No campaign'}</td>
                      <td className="px-4 py-3 text-sm text-right">{c.total_codes}</td>
                      <td className="px-4 py-3 text-sm text-right">{c.active_codes}</td>
                      <td className="px-4 py-3 text-sm text-right">{formatMoney(c.total_discount_amount)}</td>
                      <td className="px-4 py-3 text-sm text-right">
                        {c.campaign ? (
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              onClick={() => downloadCsv(c.campaign, 'codes')}
                              disabled={downloading.has(`${c.campaign}:codes`)}
                              className="p-1.5 rounded hover:bg-blue-50 text-blue-600 disabled:opacity-50 flex flex-col items-center gap-0.5"
                              title="Download codes"
                              aria-label={`Download codes CSV for ${c.campaign}`}
                            >
                              <Download className="w-3 h-3" />
                              <span className="text-[10px]">Download codes</span>
                            </button>
                            <button
                              onClick={() => downloadCsv(c.campaign, 'redemptions')}
                              disabled={downloading.has(`${c.campaign}:redemptions`)}
                              className="p-1.5 rounded hover:bg-blue-50 text-blue-600 disabled:opacity-50 flex flex-col items-center gap-0.5"
                              title="Download redemptions"
                              aria-label={`Download redemptions CSV for ${c.campaign}`}
                            >
                              <FileText className="w-3 h-3" />
                              <span className="text-[10px]">Download redemptions</span>
                            </button>
                          </div>
                        ) : (
                          <span className="text-gray-400">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}
