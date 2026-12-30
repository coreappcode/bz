import {
  useCallback, useEffect, useMemo, useRef, useState,
} from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Plus, Search, Trash2, ChevronLeft, ChevronRight,
  Pause, Play, Edit, Download, Tag, X,
} from 'lucide-react';
import { TableSkeleton } from '../../../components/common/Skeleton';
import BulkGenerateDialog from './BulkGenerateDialog';
import {
  adminListVouchers, adminPauseVoucher, adminActivateVoucher,
  adminDeleteVoucher,
  type VoucherListFilters,
  type Voucher,
} from '../../../lib/voucher';

const STATUS_COLORS: Record<string, string> = {
  DRAFT: 'bg-gray-100 text-gray-700',
  ACTIVE: 'bg-green-100 text-green-700',
  PAUSED: 'bg-amber-100 text-amber-700',
  EXPIRED: 'bg-red-100 text-red-700',
};

const TYPE_LABELS: Record<string, string> = {
  PERCENTAGE: 'Percentage',
  FIXED_AMOUNT: 'Fixed Amount',
  FREE_SHIPPING: 'Free Shipping',
};

const STATUS_LABELS: Record<string, string> = {
  DRAFT: 'Draft',
  ACTIVE: 'Active',
  PAUSED: 'Paused',
  EXPIRED: 'Expired',
};

export default function VoucherManagement() {
  const navigate = useNavigate();
  const [vouchers, setVouchers] = useState<Voucher[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [limit] = useState(20);
  const [filters, setFilters] = useState<VoucherListFilters>({
    page: 1, limit: 20, sort: 'createdAt', order: 'desc',
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const searchTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [bulkDialogOpen, setBulkDialogOpen] = useState(false);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const loadVouchers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await adminListVouchers({ ...filters, page });
      if (result.error) {
        setError(result.error);
        return;
      }
      setVouchers(result.data?.data ?? []);
      setTotal(result.data?.total ?? 0);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load vouchers');
    } finally {
      setLoading(false);
    }
  }, [filters, page]);

  useEffect(() => {
    loadVouchers();
  }, [loadVouchers]);

  useEffect(() => {
    return () => { if (searchTimeoutRef.current) clearTimeout(searchTimeoutRef.current); };
  }, []);

  const handleFilterChange = (key: string, value: string) => {
    setPage(1);
    setFilters(prev => ({ ...prev, [key]: value, page: 1 }));
  };

  const handleSearchChange = (value: string) => {
    if (searchTimeoutRef.current) clearTimeout(searchTimeoutRef.current);
    searchTimeoutRef.current = setTimeout(() => {
      handleFilterChange('search', value);
    }, 300);
  };

  const handleSort = (sort: string) => {
    setFilters(prev => {
      const order = prev.sort === sort && prev.order === 'asc' ? 'desc' : 'asc';
      return { ...prev, sort, order, page: 1 };
    });
  };

  const handlePageChange = (newPage: number) => {
    setPage(newPage);
    setFilters(prev => ({ ...prev, page: newPage }));
  };

  const handlePause = async (id: string) => {
    setSaving(true);
    try {
      const result = await adminPauseVoucher(id);
      if (result.error) {
        setError(result.error);
        return;
      }
      setSuccessMsg(`Voucher paused`);
      await loadVouchers();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Pause failed');
    } finally {
      setSaving(false);
    }
  };

  const handleActivate = async (id: string) => {
    setSaving(true);
    try {
      const result = await adminActivateVoucher(id);
      if (result.error) {
        setError(result.error);
        return;
      }
      setSuccessMsg(`Voucher activated`);
      await loadVouchers();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Activate failed');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    setDeleteError(null);
    setSaving(true);
    try {
      const result = await adminDeleteVoucher(id);
      if (result.error) {
        setDeleteError(result.error);
        return;
      }
      const voucher = vouchers.find(v => v.id === id);
      setSuccessMsg(`Voucher "${voucher?.code ?? id}" deleted`);
      setDeleteConfirmId(null);
      await loadVouchers();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setSaving(false);
    }
  };

  const openBulkDialog = () => { setBulkDialogOpen(true); setDeleteConfirmId(null); setDeleteError(null); };
  const closeBulkDialog = () => setBulkDialogOpen(false);

  const handleBulkSuccess = (result: { created: number; duplicates: number; requested: number }) => {
    setSuccessMsg(`Generated ${result.created} codes${result.duplicates > 0 ? ` (${result.duplicates} duplicates skipped)` : ''}`);
    closeBulkDialog();
    void loadVouchers();
  };

  const clearSuccess = () => setSuccessMsg(null);
  const clearError = () => setError(null);

  const totalPages = Math.ceil(total / limit);

  const filteredVouchers = useMemo(() => vouchers, [vouchers]);

  const voucherToDelete = vouchers.find(v => v.id === deleteConfirmId);

  return (
    <div className="space-y-4 sm:space-y-6">
      {/* ── header ─────────────────────────────────────────── */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-gray-900 flex items-center gap-2">
            <Tag className="w-6 h-6 sm:w-7 sm:h-7 text-amber-600" />
            Vouchers
          </h1>
          <p className="text-xs sm:text-sm text-gray-500 mt-1">
            Manage discount codes. Hidden from customers when the voucher feature is disabled.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            onClick={openBulkDialog}
            disabled={bulkDialogOpen}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs sm:text-sm font-medium text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 disabled:opacity-60"
          >
            <Download className="w-4 h-4" /> Bulk Generate
          </button>
          <button
            onClick={() => navigate('/admin/vouchers/new')}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs sm:text-sm font-medium text-white bg-amber-600 rounded-lg hover:bg-amber-700"
          >
            <Plus className="w-4 h-4" /> Create Voucher
          </button>
        </div>
      </div>

      {/* ── success banner ─────────────────────────────────── */}
      {successMsg && (
        <div className="bg-green-50 border border-green-200 rounded-lg px-4 py-2.5 text-green-700 text-sm flex items-center justify-between">
          <span>{successMsg}</span>
          <button onClick={clearSuccess} className="text-green-400 hover:text-green-600"><X className="w-4 h-4" /></button>
        </div>
      )}

      {/* ── error banner ───────────────────────────────────── */}
      {error && (
        <div className="bg-red-50 border border-red-200 rounded-lg px-4 py-2.5 text-red-700 text-sm flex items-center justify-between">
          <span>{error}</span>
          <button onClick={clearError} className="text-red-400 hover:text-red-600"><X className="w-4 h-4" /></button>
        </div>
      )}

      {/* ── filters ────────────────────────────────────────── */}
      <div className="bg-white border border-gray-200 rounded-lg p-4 sm:p-5">
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3">
          <div className="flex items-center gap-2">
            <Search className="w-4 h-4 text-gray-400 shrink-0" />
            <input
              type="text"
              placeholder="Search code or name…"
              value={filters.search ?? ''}
              onChange={e => handleSearchChange(e.target.value)}
              className="flex-1 px-2 py-1.5 border border-gray-300 rounded text-sm focus:ring-1 focus:ring-amber-500 outline-none"
            />
          </div>
          <div className="flex items-center gap-2">
            <label className="text-xs font-medium text-gray-500 shrink-0">Status</label>
            <select
              value={filters.status?.[0] ?? ''}
              onChange={e => {
                const v = e.target.value;
                setFilters(prev => ({
                  ...prev,
                  status: v ? [v as any] : [],
                  page: 1,
                }));
              }}
              className="flex-1 px-2 py-1.5 border border-gray-300 rounded text-sm focus:ring-1 focus:ring-amber-500 outline-none"
            >
              <option value="">All statuses</option>
              <option value="DRAFT">Draft</option>
              <option value="ACTIVE">Active</option>
              <option value="PAUSED">Paused</option>
              <option value="EXPIRED">Expired</option>
            </select>
          </div>
          <div className="flex items-center gap-2">
            <label className="text-xs font-medium text-gray-500 shrink-0">Type</label>
            <select
              value={filters.type?.[0] ?? ''}
              onChange={e => {
                const v = e.target.value;
                setFilters(prev => ({
                  ...prev,
                  type: v ? [v as any] : [],
                  page: 1,
                }));
              }}
              className="flex-1 px-2 py-1.5 border border-gray-300 rounded text-sm focus:ring-1 focus:ring-amber-500 outline-none"
            >
              <option value="">All types</option>
              <option value="PERCENTAGE">Percentage</option>
              <option value="FIXED_AMOUNT">Fixed Amount</option>
              <option value="FREE_SHIPPING">Free Shipping</option>
            </select>
          </div>
          <div className="flex flex-col gap-1 w-full">
            <div className="flex items-center gap-2">
              <label className="text-xs font-medium text-gray-500 shrink-0">Campaign</label>
              <input
                type="text"
                placeholder="Campaign…"
                value={filters.campaign ?? ''}
                onChange={e => handleFilterChange('campaign', e.target.value)}
                className="flex-1 px-2 py-1.5 border border-gray-300 rounded text-sm focus:ring-1 focus:ring-amber-500 outline-none"
              />
            </div>
            <p className="text-[10px] text-gray-400">Shows only vouchers with this exact campaign label</p>
          </div>
        </div>
      </div>

      {/* ── table ──────────────────────────────────────────── */}
      <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="bg-gray-50 border-b border-gray-200">
            <tr>
              <th className="px-4 py-3 font-semibold text-gray-600 cursor-pointer hover:bg-gray-100" onClick={() => handleSort('code')}>
                Code <SortIndicator sort={filters.sort} order={filters.order} field="code" />
              </th>
              <th className="px-4 py-3 font-semibold text-gray-600 cursor-pointer hover:bg-gray-100" onClick={() => handleSort('name')}>
                Name <SortIndicator sort={filters.sort} order={filters.order} field="name" />
              </th>
              <th className="px-4 py-3 font-semibold text-gray-600 cursor-pointer hover:bg-gray-100" onClick={() => handleSort('type')}>
                Type <SortIndicator sort={filters.sort} order={filters.order} field="type" />
              </th>
              <th className="px-4 py-3 font-semibold text-gray-600 cursor-pointer hover:bg-gray-100" onClick={() => handleSort('currency')}>
                Currency <SortIndicator sort={filters.sort} order={filters.order} field="currency" />
              </th>
              <th className="px-4 py-3 font-semibold text-gray-600 cursor-pointer hover:bg-gray-100" onClick={() => handleSort('status')}>
                Status <SortIndicator sort={filters.sort} order={filters.order} field="status" />
              </th>
              <th className="px-4 py-3 font-semibold text-gray-600 cursor-pointer hover:bg-gray-100" onClick={() => handleSort('campaign')}>
                Campaign <SortIndicator sort={filters.sort} order={filters.order} field="campaign" />
              </th>
              <th className="px-4 py-3 font-semibold text-gray-600 text-left">Visibility</th>
              <th className="px-4 py-3 font-semibold text-gray-600 text-right">Uses</th>
              <th className="px-4 py-3 font-semibold text-gray-600 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {loading ? (
              <tr>
                <td colSpan={9}>
                  <TableSkeleton rows={6} columns={8} className="mt-4" />
                </td>
              </tr>
            ) : filteredVouchers.length === 0 ? (
              <tr>
                <td colSpan={9} className="px-4 py-10 text-center text-gray-400">
                  No vouchers found.
                </td>
              </tr>
            ) : (
              filteredVouchers.map(voucher => (
              <tr key={voucher.id} className="hover:bg-gray-50">
                <td className="px-4 py-3 font-mono text-sm">
                  <a
                    href={`/admin/vouchers/${voucher.id}`}
                    onClick={(e) => { e.preventDefault(); navigate(`/admin/vouchers/${voucher.id}`); }}
                    className="text-blue-600 hover:underline focus:outline-none focus:ring-1 focus:ring-blue-600 rounded"
                  >
                    {voucher.code}
                  </a>
                </td>
                <td className="px-4 py-3 text-sm">
                  {voucher.name || '—'}
                </td>
                <td className="px-4 py-3 text-sm">
                  <span className="text-xs font-medium text-gray-600">{TYPE_LABELS[voucher.type]}</span>
                </td>
                <td className="px-4 py-3 text-sm">
                  {voucher.currency}
                </td>
                <td className="px-4 py-3 text-sm">
                  <span className={`px-2 py-0.5 rounded text-xs font-medium ${STATUS_COLORS[voucher.status]}`}>
                    {STATUS_LABELS[voucher.status]}
                  </span>
                </td>
                <td className="px-4 py-3 text-sm">
                  {voucher.campaign || '—'}
                </td>
                <td className="px-4 py-3 text-sm">
                  <span className={`px-2 py-0.5 rounded text-xs font-medium ${voucher.visibility === 'LINK_ONLY' ? 'bg-amber-100 text-amber-700' : 'bg-blue-100 text-blue-700'}`}>
                    {voucher.visibility === 'LINK_ONLY' ? 'Link only' : 'Public'}
                  </span>
                </td>
                <td className="px-4 py-3 text-sm text-right">
                  {voucher.usageLimitTotal != null
                    ? `${voucher.redeemedCount ?? 0} / ${voucher.usageLimitTotal}`
                    : voucher.redeemedCount ?? 0}
                </td>
                <td className="px-4 py-3 text-sm text-right">
                  <div className="flex items-center justify-end gap-1.5">
                    {voucher.status === 'ACTIVE' ? (
                      <button
                        onClick={() => handlePause(voucher.id)}
                        disabled={saving}
                        className="p-1.5 rounded hover:bg-amber-50 text-amber-600 disabled:opacity-50"
                        title="Pause"
                        aria-label={`Pause ${voucher.code}`}
                      >
                        <Pause className="w-4 h-4" />
                      </button>
                    ) : (
                      <button
                        onClick={() => handleActivate(voucher.id)}
                        disabled={saving}
                        className="p-1.5 rounded hover:bg-green-50 text-green-600 disabled:opacity-50"
                        title="Activate"
                        aria-label={`Activate ${voucher.code}`}
                      >
                        <Play className="w-4 h-4" />
                      </button>
                    )}
                    <button
                      onClick={() => navigate(`/admin/vouchers/${voucher.id}/edit`)}
                      className="p-1.5 rounded hover:bg-blue-50 text-blue-600"
                      title="Edit"
                      aria-label={`Edit ${voucher.code}`}
                    >
                      <Edit className="w-4 h-4" />
                    </button>
                    <button
                      onClick={() => { setDeleteError(null); setDeleteConfirmId(voucher.id); setBulkDialogOpen(false); }}
                      className="p-1.5 rounded hover:bg-red-50 text-red-600"
                      title="Delete"
                      aria-label={`Delete ${voucher.code}`}
                      data-no-global-confirm="true"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </td>
              </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* ── pagination ─────────────────────────────────────── */}
      {totalPages > 1 && (
        <div className="flex items-center justify-between gap-2">
          <div className="text-xs text-gray-500">
            Showing <strong>{((page - 1) * limit) + 1}</strong> to{' '}
            <strong>{Math.min(page * limit, total)}</strong> of <strong>{total}</strong>
          </div>
          <div className="flex items-center gap-1">
            <button
              onClick={() => page > 1 && handlePageChange(page - 1)}
              disabled={page === 1}
              className="px-2.5 py-1.5 border border-gray-300 rounded text-sm disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              onClick={() => page < totalPages && handlePageChange(page + 1)}
              disabled={page === totalPages}
              className="px-2.5 py-1.5 border border-gray-300 rounded text-sm disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* ── delete confirmation ────────────────────────────── */}
      {deleteConfirmId && (
        <div className="fixed inset-0 z-[10001] bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-[12px] p-5 sm:p-6 max-w-sm w-full shadow-xl border border-gray-200">
            <h3 className="text-[17px] font-bold text-gray-900 mb-2">Delete Voucher</h3>
            <p className="text-[14px] text-gray-500 mb-6">
              Are you sure you want to delete <strong>{voucherToDelete?.code ?? deleteConfirmId}</strong>? The voucher will be removed from the list and can no longer be used. Past orders and redemption history are kept.
            </p>
            {deleteError && (
              <div className="bg-red-50 border border-red-200 rounded-lg px-4 py-2.5 text-red-700 text-sm mb-4 flex items-center justify-between">
                <span>{deleteError}</span>
                <button onClick={() => setDeleteError(null)} className="text-red-400 hover:text-red-600"><X className="w-4 h-4" /></button>
              </div>
            )}
            <div className="flex gap-3">
              <button
                onClick={() => { setDeleteConfirmId(null); setDeleteError(null); }}
                disabled={saving}
                data-no-global-confirm="true"
                className="flex-1 px-4 py-2.5 border border-gray-300 rounded-[10px] text-gray-700 text-[14px] font-semibold hover:bg-gray-100 transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
              >
                Cancel
              </button>
              <button
                onClick={() => { if (deleteConfirmId) void handleDelete(deleteConfirmId); }}
                disabled={saving || !deleteConfirmId}
                data-no-global-confirm="true"
                className="flex-1 px-4 py-2.5 bg-red-600 text-white rounded-[10px] text-[14px] font-semibold hover:bg-red-700 transition-colors disabled:opacity-60"
              >
                {saving ? 'Deleting…' : 'Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
      <BulkGenerateDialog
        open={bulkDialogOpen}
        onClose={closeBulkDialog}
        onSuccess={handleBulkSuccess}
      />
    </div>
  );
}

function SortIndicator({ sort, order, field }: { sort: string; order: string; field: string }) {
  if (sort !== field) return <></>;
  return (
    <span className="ml-1 text-xs">
      {order === 'asc' ? ' ▲' : ' ▼'}
    </span>
  );
}
