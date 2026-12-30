import { useCallback, useRef, useState } from 'react';
import { X, Save, RefreshCw } from 'lucide-react';
import { toStripeAmount } from '../../../lib/stripeService';
import { adminBulkGenerateVouchers } from '../../../lib/voucher';
import { toRpcAdminPayload } from '../../../lib/voucher/repository';
import { localToIso } from './VoucherForm';

interface BulkGenerateDialogProps {
  open: boolean;
  onClose: () => void;
  onSuccess?: (result: { created: number; duplicates: number; requested: number }) => void;
}

export default function BulkGenerateDialog({
  open,
  onClose,
  onSuccess,
}: BulkGenerateDialogProps) {
  const [form, setForm] = useState({
    campaign: '',
    count: 5,
    prefix: '',
    type: 'PERCENTAGE' as const,
    value: '',
    maxDiscount: '',
    minOrder: '',
    startsAt: '',
    expiresAt: '',
    usageLimitTotal: '',
    usageLimitPerUser: '',
    currency: 'INR' as const,
    status: 'ACTIVE',
    visibility: 'PUBLIC',
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [result, setResult] = useState<{ created: number; duplicates: number; requested: number } | null>(null);
  const formRef = useRef<HTMLFormElement>(null);

  const handleChange = useCallback((key: string, value: string) => {
    setForm(prev => ({ ...prev, [key]: value }));
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    setValidationError(null);
    setResult(null);
    try {
      // ----- validation: block before anything is sent -----
      const name = form.campaign.trim();
      if (!name) {
        setValidationError('Name is required');
        setLoading(false);
        return;
      }
      const valueNum = form.value ? parseFloat(form.value) : NaN;
      if (Number.isNaN(valueNum)) {
        setValidationError('Value is required');
        setLoading(false);
        return;
      }
      if (form.type === 'PERCENTAGE') {
        if (valueNum < 1 || valueNum > 100) {
          setValidationError('Value must be between 1 and 100 for a percentage voucher');
          setLoading(false);
          return;
        }
      } else if (valueNum <= 0) {
        setValidationError('Value must be greater than 0');
        setLoading(false);
        return;
      }
      const countNum = parseInt(form.count.toString(), 10);
      if (Number.isNaN(countNum) || countNum < 1 || countNum > 5000) {
        setValidationError('Count must be between 1 and 5000');
        setLoading(false);
        return;
      }
      const prefix = form.prefix.trim();
      if (prefix !== '') {
        if (!/^[A-Z0-9-]+$/.test(prefix)) {
          setValidationError('Prefix can only contain uppercase letters (A-Z), numbers (0-9) and hyphens (-)');
          setLoading(false);
          return;
        }
        if (prefix.length > 20) {
          setValidationError('Prefix must be at most 20 characters');
          setLoading(false);
          return;
        }
      }
      // startsAt / expiresAt come from datetime-local inputs; convert local time
      // to an ISO instant, exactly like VoucherForm does.
      const startsIso = localToIso(form.startsAt);
      const expiresIso = localToIso(form.expiresAt);
      if (startsIso && expiresIso && new Date(expiresIso) <= new Date(startsIso)) {
        setValidationError('Expiry must be after the start date');
        setLoading(false);
        return;
      }

      const currency = form.currency;
      const maxDiscountNum = form.maxDiscount ? parseFloat(form.maxDiscount) : undefined;
      const minOrderNum = form.minOrder ? parseFloat(form.minOrder) : undefined;

      const template: Record<string, unknown> = {
        prefix: prefix || undefined,
        name,
        type: form.type,
        currency,
        createdBy: '',
        // Money fields entered in rupees; converted to smallest unit (paise).
        // PERCENTAGE value is a percentage — not converted.
        value: form.type === 'PERCENTAGE' ? valueNum : toStripeAmount(valueNum, currency),
        maxDiscountAmount: maxDiscountNum != null ? toStripeAmount(maxDiscountNum, currency) : undefined,
        minOrderAmount: minOrderNum != null ? toStripeAmount(minOrderNum, currency) : undefined,
        startsAt: startsIso,
        expiresAt: expiresIso,
        usageLimitTotal: form.usageLimitTotal ? parseInt(form.usageLimitTotal, 10) : undefined,
        usageLimitPerUser: form.usageLimitPerUser ? parseInt(form.usageLimitPerUser, 10) : undefined,
        status: form.status,
        visibility: form.visibility,
      };

      const res = await adminBulkGenerateVouchers(toRpcAdminPayload(template), countNum);
      if (res.error) {
        setError(res.error);
        setLoading(false);
        return;
      }
      if (!res.data) {
        setError('No data returned');
        setLoading(false);
        return;
      }
      setResult(res.data);
      onSuccess?.(res.data);
      if (formRef.current) formRef.current.reset();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Bulk generate failed');
    } finally {
      setLoading(false);
    }
  };

  const isDisabled = !open || loading;

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={onClose}>
      <div className="bg-white w-full sm:max-w-2xl rounded-t-2xl sm:rounded-2xl shadow-xl max-h-[90vh] overflow-hidden flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100">
          <h3 className="text-base font-bold text-gray-900">Bulk Generate Vouchers</h3>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-700"><X size={18} /></button>
        </div>
        <div className="p-5 overflow-y-auto">
          {error && (
            <div className="bg-red-50 border border-red-200 rounded-lg px-4 py-2.5 text-red-700 text-sm mb-4 flex items-center justify-between">
              <span>{error}</span>
              <button onClick={() => setError(null)} className="text-red-400 hover:text-red-600"><X className="w-4 h-4" /></button>
            </div>
          )}
          {result && (
            <div className="bg-blue-50 border border-blue-200 rounded-lg px-4 py-2.5 text-blue-700 text-sm mb-4 flex items-center justify-between">
              <span>
                Bulk generate: <strong>{result.created}</strong> created,
                <strong>{result.duplicates}</strong> duplicates skipped
                {result.duplicates > 0 ? ` of <strong>{result.requested}</strong> requested` : ''}
              </span>
              <button onClick={() => setResult(null)} className="text-blue-400 hover:text-blue-600"><X className="w-4 h-4" /></button>
            </div>
          )}
          <form ref={formRef} onSubmit={handleSubmit} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <label className="text-sm font-semibold text-gray-700">Campaign Name</label>
                <input
                  type="text"
                  value={form.campaign}
                  onChange={e => handleChange('campaign', e.target.value)}
                  placeholder="e.g. BLACK_FRIDAY"
                  className="w-full px-3 py-2 rounded border border-gray-300 text-sm focus:ring-1 focus:ring-amber-500 outline-none"
                  maxLength={40}
                />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-semibold text-gray-700">Count (1–5000)</label>
                <input
                  type="number"
                  value={form.count}
                  onChange={e => {
                    const v = parseInt(e.target.value, 10) || 1;
                    handleChange('count', Math.max(1, Math.min(5000, v)).toString());
                  }}
                  min={1}
                  max={5000}
                  className="w-full px-3 py-2 rounded border border-gray-300 text-sm focus:ring-1 focus:ring-amber-500 outline-none"
                />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <label className="text-sm font-semibold text-gray-700">Code Prefix</label>
                <input
                  type="text"
                  value={form.prefix}
                  onChange={e => handleChange('prefix', e.target.value.toUpperCase())}
                  placeholder="e.g. BLK"
                  className="w-full px-3 py-2 rounded border border-gray-300 text-sm focus:ring-1 focus:ring-amber-500 outline-none"
                  maxLength={20}
                />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-semibold text-gray-700">Currency</label>
                <select
                  value={form.currency}
                  onChange={e => handleChange('currency', e.target.value as 'INR' | 'GBP' | 'USD' | 'EUR')}
                  className="w-full px-3 py-2 rounded border border-gray-300 text-sm focus:ring-1 focus:ring-amber-500 outline-none"
                >
                <option value="INR">INR</option>
                <option value="GBP">GBP</option>
                <option value="USD">USD</option>
                <option value="EUR">EUR</option>
              </select>
            </div>
          </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <label className="text-sm font-semibold text-gray-700">Type</label>
                <select
                  value={form.type}
                  onChange={e => handleChange('type', e.target.value as 'PERCENTAGE' | 'FIXED_AMOUNT' | 'FREE_SHIPPING')}
                  className="w-full px-3 py-2 rounded border border-gray-300 text-sm focus:ring-1 focus:ring-amber-500 outline-none"
                >
                  <option value="PERCENTAGE">Percentage (%)</option>
                  <option value="FIXED_AMOUNT">Fixed Amount</option>
                  <option value="FREE_SHIPPING">Free Shipping</option>
                </select>
                <p className="text-xs text-gray-500">
                  {form.type === 'PERCENTAGE' ? 'Value is a percentage (1–100), not converted.'
                   : form.type === 'FIXED_AMOUNT' ? 'Value is in rupees; converted to smallest unit (paise).'
                   : 'Value ignored for free shipping.'}
                </p>
              </div>
              <div className="space-y-2">
                <label className="text-sm font-semibold text-gray-700">Value (₹)</label>
                <input
                  type="number"
                  step="0.01"
                  value={form.value}
                  onChange={e => handleChange('value', e.target.value)}
                  placeholder={form.type === 'PERCENTAGE' ? '1-100' : '0'}
                  className="w-full px-3 py-2 rounded border border-gray-300 text-sm focus:ring-1 focus:ring-amber-500 outline-none"
                />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <label className="text-sm font-semibold text-gray-700">Status</label>
                <select
                  value={form.status}
                  onChange={e => handleChange('status', e.target.value as 'DRAFT' | 'ACTIVE')}
                  className="w-full px-3 py-2 rounded border border-gray-300 text-sm focus:ring-1 focus:ring-amber-500 outline-none"
                >
                  <option value="DRAFT">Draft</option>
                  <option value="ACTIVE">Active</option>
                </select>
                <p className="text-xs text-gray-500">Draft vouchers cannot be redeemed until activated.</p>
              </div>
              <div className="space-y-2">
                <label className="text-sm font-semibold text-gray-700">Visibility</label>
                <select
                  value={form.visibility}
                  onChange={e => handleChange('visibility', e.target.value as 'PUBLIC' | 'LINK_ONLY')}
                  className="w-full px-3 py-2 rounded border border-gray-300 text-sm focus:ring-1 focus:ring-amber-500 outline-none"
                >
                  <option value="PUBLIC">Public</option>
                  <option value="LINK_ONLY">Link only</option>
                </select>
                {form.visibility === 'LINK_ONLY' && (
                  <p className="text-xs text-gray-500">Customers only get the discount through the link.</p>
                )}
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <label className="text-sm font-semibold text-gray-700">Max Discount (₹)</label>
                <input
                  type="number"
                  step="0.01"
                  value={form.maxDiscount}
                  onChange={e => handleChange('maxDiscount', e.target.value)}
                  min={0}
                  placeholder="0"
                  className="w-full px-3 py-2 rounded border border-gray-300 text-sm focus:ring-1 focus:ring-amber-500 outline-none"
                />
                <p className="text-xs text-gray-500">Optional cap on discount amount.</p>
              </div>
              <div className="space-y-2">
                <label className="text-sm font-semibold text-gray-700">Min Order (₹)</label>
                <input
                  type="number"
                  step="0.01"
                  value={form.minOrder}
                  onChange={e => handleChange('minOrder', e.target.value)}
                  min={0}
                  placeholder="0"
                  className="w-full px-3 py-2 rounded border border-gray-300 text-sm focus:ring-1 focus:ring-amber-500 outline-none"
                />
                <p className="text-xs text-gray-500">Minimum eligible cart subtotal.</p>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <label className="text-sm font-semibold text-gray-700">Starts At</label>
                <input
                  type="datetime-local"
                  value={form.startsAt}
                  onChange={e => handleChange('startsAt', e.target.value)}
                  className="w-full px-3 py-2 rounded border border-gray-300 text-sm focus:ring-1 focus:ring-amber-500 outline-none"
                />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-semibold text-gray-700">Expires At</label>
                <input
                  type="datetime-local"
                  value={form.expiresAt}
                  onChange={e => handleChange('expiresAt', e.target.value)}
                  className="w-full px-3 py-2 rounded border border-gray-300 text-sm focus:ring-1 focus:ring-amber-500 outline-none"
                />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <label className="text-sm font-semibold text-gray-700">Per-Code Usage Limit</label>
                <input
                  type="number"
                  value={form.usageLimitTotal}
                  onChange={e => handleChange('usageLimitTotal', e.target.value)}
                  min={0}
                  placeholder="Unlimited"
                  className="w-full px-3 py-2 rounded border border-gray-300 text-sm focus:ring-1 focus:ring-amber-500 outline-none"
                />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-semibold text-gray-700">Per-User Limit</label>
                <input
                  type="number"
                  value={form.usageLimitPerUser}
                  onChange={e => handleChange('usageLimitPerUser', e.target.value)}
                  min={0}
                  placeholder="Unlimited"
                  className="w-full px-3 py-2 rounded border border-gray-300 text-sm focus:ring-1 focus:ring-amber-500 outline-none"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-4 border-t border-gray-100">
              <button
                type="button"
                onClick={onClose}
                disabled={isDisabled}
                className="px-4 py-2.5 border border-gray-300 rounded-lg text-gray-700 font-semibold text-sm hover:bg-gray-100 disabled:opacity-60"
              >
                Cancel
              </button>
              {validationError && (
                <span className="text-[10px] text-red-500 self-center whitespace-nowrap">{validationError}</span>
              )}
              <button
                type="submit"
                disabled={isDisabled}
                className="px-4 py-2.5 bg-amber-600 text-white rounded-lg font-semibold text-sm hover:bg-amber-700 disabled:opacity-60 flex items-center gap-1.5"
              >
                {loading ? <RefreshCw className="w-4 h-4" /> : <Save className="w-4 h-4" />}
                {loading ? 'Generating…' : 'Generate Codes'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
